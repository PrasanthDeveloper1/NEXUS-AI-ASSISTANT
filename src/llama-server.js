'use strict';
// Embedded C++ / CUDA inference server for NEXUS.
// Spawns llama-server.exe with GPU offloading to NVIDIA RTX 3050 (CUDA 12).
// Provides an OpenAI-compatible endpoint at http://127.0.0.1:11435/v1.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const profiler = require('./optimizer/hardware-profiler');

const PORT = 11435;
const HOST = '127.0.0.1';
// Main-process only. The bundled server receives this in its environment,
// never in the command line, renderer settings or saved profile.
const sessionKey = require('node:crypto').randomBytes(32).toString('hex');
// Qwen3-VL screen turns can exceed 4K once the system prompt, UI controls,
// recent actions, and screenshot are combined. Keep the default large enough
// for a normal desktop observation; this remains configurable for lower-memory
// machines with NEXUS_LOCAL_CONTEXT or device-profile.json.
const DEFAULT_CONTEXT = 8192;
const DEFAULT_MODEL_ALIAS = 'qwen3.5:4b';
const VERIFY_TIMEOUT_MS = 20000;

let serverProcess = null;
let starting = null;
let verifyingPromise = null;
let verifying = false;
let verified = false;
let verifiedAt = null;
let verifyMs = null;
let verifiedAlias = '';
let verifiedPort = null;
let lastError = '';
let activeAlias = '';
let activeProfile = null;
let profileUserData = null;
let idleTimer = null;
let lastInferenceAt = 0;
let stopGen = 0;

function setDeviceProfile(profile, userDataPath = null) {
  activeProfile = profile || null;
  if (userDataPath) profileUserData = userDataPath;
  emitStatus();
  return activeProfile;
}

function getDeviceProfile() {
  if (!activeProfile && (profileUserData || process.env.NEXUS_DATA_DIR || process.env.APPDATA)) {
    const dir = profileUserData || process.env.NEXUS_DATA_DIR || path.join(process.env.APPDATA, 'NEXUS');
    activeProfile = profiler.loadProfile(dir);
  }
  return activeProfile;
}

const listeners = new Set();

function configuredNumber(name, fallback, min, max) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function findBinary() {
  if (__dirname.includes('app.asar')) {
    const bin = path.join(process.resourcesPath, 'vendor', 'llama', 'llama-server.exe');
    return fs.existsSync(bin) ? bin : null;
  }
  const candidates = [
    path.join(__dirname, '..', 'vendor', 'llama', 'llama-server.exe'),
    process.resourcesPath && path.join(process.resourcesPath, 'llama', 'llama-server.exe'),
    process.resourcesPath && path.join(process.resourcesPath, 'vendor', 'llama', 'llama-server.exe'),
    process.resourcesPath && path.join(process.resourcesPath, 'app.asar.unpacked', 'vendor', 'llama', 'llama-server.exe'),
    path.join(process.cwd(), 'vendor', 'llama', 'llama-server.exe'),
    'D:\\NEXUS\\vendor\\llama\\llama-server.exe'
  ].filter(Boolean);

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function modelSearchDirs() {
  if (__dirname.includes('app.asar')) return [path.join(process.resourcesPath, 'Local LLM')];
  const userDataModels = process.env.APPDATA && path.join(process.env.APPDATA, 'NEXUS', 'models', 'local');
  const dataDirModels = profileUserData && path.join(profileUserData, 'models', 'local');
  return [
    process.env.NEXUS_LOCAL_MODEL_DIR,
    process.resourcesPath && path.join(process.resourcesPath, 'Local LLM'),
    dataDirModels,
    userDataModels,
    path.join(__dirname, '..', 'Local LLM'),
    'D:\\NEXUS\\Local LLM',
    path.join(process.cwd(), 'Local LLM'),
    process.resourcesPath && path.join(process.resourcesPath, '..', 'Local LLM'),
    process.execPath && path.join(path.dirname(process.execPath), 'Local LLM')
  ].filter(Boolean);
}

function findModelFiles(preferredAlias = '') {
  const allModels = profiler.discoverLocalModels(modelSearchDirs());
  const want = preferredAlias || process.env.NEXUS_LOCAL_MODEL_ALIAS || activeProfile?.modelAlias || DEFAULT_MODEL_ALIAS;
  const picked = allModels.find(m => m.alias === want && m.mmprojPath) || allModels.find(m => m.alias === want);
  return { modelPath: picked?.modelPath || null, mmprojPath: picked?.mmprojPath || null,
    matchedAlias: picked?.alias || '', allModels };
}

function httpRequestJson(port, urlPath, { method = 'GET', body = null, timeout = 2000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); return; }
    const payload = body != null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const headers = port === PORT && serverProcess ? { Authorization: 'Bearer ' + sessionKey } : {};
    if (payload != null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    let settled = false;
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
      fn(v);
    };
    const req = http.request({ host: HOST, port, path: urlPath, method, headers, timeout }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (_) {}
        finish(resolve, { statusCode: res.statusCode, text: data, json });
      });
    });
    const onAbort = () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      try { req.destroy(e); } catch (_) {}
      finish(reject, e);
    };
    if (signal) { try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {} }
    req.on('error', (err) => finish(reject, err));
    req.on('timeout', () => { req.destroy(new Error(`Request to ${HOST}:${port}${urlPath} timed out after ${timeout} ms`)); });
    if (payload != null) req.write(payload);
    req.end();
  });
}

function checkHealthAt(port = PORT) {
  return new Promise((resolve) => {
    const req = http.get(`http://${HOST}:${port}/health`, { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
function checkHealth() { return checkHealthAt(PORT); }

function resetVerification() {
  verifying = false;
  verified = false;
  verifiedAt = null;
  verifyMs = null;
  verifiedAlias = '';
  verifiedPort = null;
}

function emitStatus() {
  if (!listeners.size) return;
  getStatus().then((st) => {
    for (const cb of listeners) {
      try { cb(st); } catch (_) {}
    }
  }).catch(() => {});
}

function onStatusChange(cb) {
  if (typeof cb !== 'function') return () => {};
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function spawnAttempt(binary, args, env, binaryDir, myStopGen) {
  return new Promise((resolve) => {
    let spawnError = null;
    try {
      serverProcess = spawn(binary, args, {
        cwd: binaryDir, env, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      emitStatus();
      serverProcess.stdout?.on('data', b => console.log('[llama-server]', String(b).trimEnd()));
      serverProcess.stderr?.on('data', b => console.error('[llama-server]', String(b).trimEnd()));
      serverProcess.on('error', e => { spawnError = e; lastError = e.message; resetVerification(); emitStatus(); });
      const child = serverProcess;
      child.on('exit', code => {
        if (child !== serverProcess) return;
        console.log('[llama-server] process exited with code', code);
        if (code !== 0 && stopGen === myStopGen && !lastError) lastError = 'Local inference server exited with code ' + code + '.';
        serverProcess = null;
        resetVerification();
        emitStatus();
      });
      const timeoutMs = configuredNumber('NEXUS_LOCAL_START_TIMEOUT_MS', 120000, 15000, 300000);
      const deadline = Date.now() + timeoutMs;
      (async () => {
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 500));
          if (stopGen !== myStopGen) {
            resolve({ ok: false, stopped: true });
            return;
          }
          if (await checkHealth()) {
            lastError = '';
            resolve({ ok: true });
            return;
          }
          if (stopGen !== myStopGen) {
            resolve({ ok: false, stopped: true });
            return;
          }
          if (spawnError || !serverProcess) break;
        }
        if (stopGen !== myStopGen) {
          resolve({ ok: false, stopped: true });
          return;
        }
        if (!lastError) lastError = 'Local inference server did not become healthy within ' + Math.round(timeoutMs / 1000) + ' seconds.';
        resolve({ ok: false, error: lastError });
      })();
    } catch (e) {
      lastError = e.message;
      resolve({ ok: false, error: lastError });
    }
  });
}

function buildServerArgs({ modelPath, mmprojPath, alias, cfg }) {
  const gpuLayers = configuredNumber('NEXUS_LOCAL_GPU_LAYERS', Number.isInteger(cfg.gpuLayers) ? cfg.gpuLayers : 99, 0, 256);
  const flashAttn = String(process.env.NEXUS_LOCAL_FLASH_ATTN || cfg.flashAttn || 'on').trim() || 'on';
  const kvType = String(process.env.NEXUS_LOCAL_KV_TYPE || cfg.kvType || 'q8_0').trim() || 'q8_0';
  const ctxSize = configuredNumber('NEXUS_LOCAL_CONTEXT', Number(cfg.context) || DEFAULT_CONTEXT, 2048, 32768);
  const imgMin = configuredNumber('NEXUS_LOCAL_IMAGE_MIN_TOKENS', Number(cfg.imageMinTokens) || 1024, 256, 4096);
  const imgMax = configuredNumber('NEXUS_LOCAL_IMAGE_MAX_TOKENS', Number(cfg.imageMaxTokens) || 1536, 512, 4096);
  const args = [
    '-m', modelPath,
    '-ngl', String(cfg.backend === 'cpu' ? 0 : gpuLayers),
    '-fa', cfg.backend === 'cpu' ? 'off' : flashAttn,
    '-ctk', kvType,
    '-ctv', kvType,
    '-c', String(ctxSize),
    '-np', '1',
    '--temp', String(process.env.NEXUS_LOCAL_TEMP || '0.2'),
    '--top-p', '0.9',
    '--repeat-penalty', '1.05',
    '--image-min-tokens', String(imgMin),
    '--image-max-tokens', String(Math.max(imgMin, imgMax)),
    '-a', alias,
    '--port', String(PORT),
    '--host', HOST
  ];
  if (cfg.threads && Number.isInteger(cfg.threads) && cfg.threads >= 2) {
    args.push('-t', String(cfg.threads));
  }
  if (cfg.offloadMmproj === false || process.env.NEXUS_LOCAL_MMPROJ_OFFLOAD === '0') {
    args.push('--no-mmproj-offload');
  }
  if (process.env.NEXUS_LOCAL_FIT === '1') args.push('--fit', 'on');
  args.push('--mmproj', mmprojPath);
  return args;
}

async function ensureRunning(modelAlias) {
  const prof = getDeviceProfile();
  const alias = String(modelAlias || process.env.NEXUS_LOCAL_MODEL_ALIAS || (prof && prof.modelAlias) || DEFAULT_MODEL_ALIAS).trim() || DEFAULT_MODEL_ALIAS;
  const healthy = await checkHealth();
  if (healthy && !serverProcess) {
    lastError = 'Local AI port is in use. Close the other NEXUS instance and retry.';
    return false;
  }
  if (healthy && activeAlias === alias) {
    if (!activeAlias) activeAlias = alias;
    return true;
  }
  // If our own server is running under a different API alias, restart it so
  // the model name sent by the OpenAI-compatible client is accepted.
  if (healthy && serverProcess && activeAlias !== alias) {
    stop();
    for (let i = 0; i < 30 && await checkHealth(); i++) await new Promise(r => setTimeout(r, 200));
  }
  if (starting) return starting;

  const binary = findBinary();
  const { modelPath, mmprojPath } = findModelFiles(alias);

  if (!binary || !modelPath) {
    lastError = !binary ? 'Local inference runtime is missing.' : 'Local model file is missing. Set NEXUS_LOCAL_MODEL_DIR or install the model under the app resources.';
    resetVerification();
    console.log('[llama-server]', lastError, { binary, modelPath });
    emitStatus();
    return false;
  }
  if (!mmprojPath || !fs.existsSync(mmprojPath)) {
    lastError = 'The local vision projector is missing; desktop screenshot tasks will not work with local AI.';
    resetVerification();
    console.log('[llama-server]', lastError);
    emitStatus();
    return false;
  }

  const binaryDir = path.dirname(binary);
  const cudaDir = path.join(binaryDir, 'cuda_v12');
  const backends = profiler.inspectBackendBinaries({ llamaDir: binaryDir });

  lastError = '';
  activeAlias = alias;
  resetVerification();

  let attemptCfg = Object.assign({
    backend: 'cuda',
    gpuLayers: 99,
    flashAttn: 'on',
    kvType: 'q8_0',
    context: DEFAULT_CONTEXT,
    offloadMmproj: true,
    imageMinTokens: 1024,
    imageMaxTokens: 1280,
    vulkanFallbackAvailable: backends.vulkanDll
  }, prof || {});

  const myStopGen = stopGen;
  starting = (async () => {
    for (let attempt = 0; attempt < 4 && attemptCfg; attempt++) {
      if (stopGen !== myStopGen) return false;
      const env = Object.assign({}, process.env, { LLAMA_API_KEY: sessionKey });
      if (attemptCfg.backend === 'cuda' && backends.cudaDll) {
        env.PATH = cudaDir + ';' + binaryDir + ';' + (env.PATH || '');
      } else {
        env.PATH = binaryDir + ';' + (env.PATH || '');
        if (attemptCfg.backend === 'cpu') env.CUDA_VISIBLE_DEVICES = '-1';
      }
      const args = buildServerArgs({ modelPath, mmprojPath, alias, cfg: attemptCfg });
      console.log(`[llama-server] Starting engine (attempt ${attempt + 1}, backend=${attemptCfg.backend}, ctx=${attemptCfg.context}, kv=${attemptCfg.kvType}, mmprojGpu=${attemptCfg.offloadMmproj !== false}):`, binary);
      const res = await spawnAttempt(binary, args, env, binaryDir, myStopGen);
      if (res.stopped || stopGen !== myStopGen) return false;
      if (res.ok) {
        console.log(`[llama-server] Server is HEALTHY on port ${PORT} (${attemptCfg.backend})`);
        if (attempt > 0 && prof) {
          activeProfile = Object.assign({}, attemptCfg);
          if (profileUserData) profiler.saveProfile(profileUserData, activeProfile);
        }
        armIdleUnload();
        return true;
      }
      if (serverProcess) { try { serverProcess.kill(); } catch (_) {} serverProcess = null; }
      const next = profiler.nextFallbackProfile(attemptCfg, res.error || lastError);
      if (!next) break;
      console.log(`[llama-server] Startup failed (${res.error}); stepping down via fallback ladder (ctx=${next.context}, kv=${next.kvType}, backend=${next.backend}, ngl=${next.gpuLayers})`);
      attemptCfg = next;
      lastError = '';
    }
    return false;
  })().finally(() => { starting = null; emitStatus(); });

  return starting;
}

function armIdleUnload() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const prof = getDeviceProfile();
  const idleMs = prof && Number(prof.idleUnloadMs) > 0 ? Number(prof.idleUnloadMs) : 0;
  if (!idleMs || !serverProcess) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!serverProcess || verifying) return;
    if (Date.now() - lastInferenceAt >= idleMs - 1000) {
      console.log('[llama-server] Unloading idle local model to save battery/VRAM.');
      stop();
    } else {
      armIdleUnload();
    }
  }, idleMs);
  if (idleTimer.unref) idleTimer.unref();
}

async function runBenchmark(modelAlias, signal = null) {
  const t0 = Date.now();
  const healthy = await checkHealthAt(PORT);
  if (!healthy) {
    const started = await ensureRunning(modelAlias);
    if (!started) return { ok: false, error: lastError || 'Server failed to start for benchmark.' };
  }
  const alias = String(modelAlias || activeAlias || DEFAULT_MODEL_ALIAS).trim() || DEFAULT_MODEL_ALIAS;
  const req0 = Date.now();
  try {
    const completionRes = await httpRequestJson(PORT, '/v1/chat/completions', {
      method: 'POST',
      timeout: VERIFY_TIMEOUT_MS,
      signal,
      body: {
        model: alias,
        messages: [{ role: 'user', content: 'List 6 short words for nature separated by spaces.' }],
        chat_template_kwargs: { enable_thinking: false },
        max_tokens: 24,
        temperature: 0
      }
    });
    const genMs = Math.max(1, Date.now() - req0);
    if (completionRes.statusCode !== 200 || !completionRes.json) {
      return { ok: false, prefillMs: genMs, error: `HTTP ${completionRes.statusCode}` };
    }
    const usage = completionRes.json.usage || {};
    const timings = completionRes.json.timings || {};
    const outToks = Number(usage.completion_tokens) || 12;
    const tokPerSec = Number(timings.predicted_per_second) || +((outToks / (genMs / 1000)).toFixed(1));
    const prefillMs = Number(timings.prompt_ms) ? Math.round(timings.prompt_ms) : Math.round(genMs * 0.35);
    const prof = getDeviceProfile();
    const smiBeforeZero = prof && prof.totalVramMB >= 3400 && prof.backend !== 'cpu' && tokPerSec < 8;
    markInferenceSucceeded(alias, genMs, PORT);
    return {
      ok: true,
      ms: Date.now() - t0,
      prefillMs,
      tokensPerSec: Number(tokPerSec.toFixed(1)),
      spilloverDetected: smiBeforeZero
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e), prefillMs: Date.now() - req0 };
  }
}

async function verifyLoaded(modelAlias, { port, signal = null } = {}) {
  if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
  const requestedAlias = String(modelAlias || activeAlias || process.env.NEXUS_LOCAL_MODEL_ALIAS || DEFAULT_MODEL_ALIAS).trim() || DEFAULT_MODEL_ALIAS;
  const targetPort = port || PORT;
  if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }

  if (verified && verifiedPort === targetPort && verifiedAlias === requestedAlias) {
    const alive = await checkHealthAt(targetPort);
    if (alive) {
      return { ok: true, port: targetPort, model: verifiedAlias, ms: verifyMs || 0, cached: true };
    }
    resetVerification();
  }

  verifying = true;
  emitStatus();
  const t0 = Date.now();
  try {
    const modelsRes = await httpRequestJson(targetPort, '/v1/models', { method: 'GET', timeout: 3000, signal });
    if (modelsRes.statusCode !== 200 || !modelsRes.json) {
      throw new Error(`Model list probe returned HTTP ${modelsRes.statusCode || 'error'}`);
    }
    const listed = Array.isArray(modelsRes.json.data)
      ? modelsRes.json.data.map(m => m && (m.id || m.name)).filter(Boolean)
      : (Array.isArray(modelsRes.json.models) ? modelsRes.json.models.map(m => m && (m.model || m.name)).filter(Boolean) : []);
    if (!listed.length) {
      throw new Error('Local inference server is up but no model is loaded.');
    }
    if (!listed.includes(requestedAlias)) throw new Error('Local model mismatch. Expected ' + requestedAlias);
    const probeModel = requestedAlias;

    const completionRes = await httpRequestJson(targetPort, '/v1/chat/completions', {
      method: 'POST',
      timeout: VERIFY_TIMEOUT_MS,
      signal,
      body: {
        model: probeModel,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        chat_template_kwargs: { enable_thinking: false },
        max_tokens: 16,
        temperature: 0
      }
    });
    if (completionRes.statusCode !== 200 || !completionRes.json) {
      const msg = completionRes.json?.error?.message || `HTTP ${completionRes.statusCode}`;
      throw new Error(`Model verification inference failed: ${msg}`);
    }
    const msg = completionRes.json.choices && completionRes.json.choices[0] && completionRes.json.choices[0].message;
    const text = msg
      ? String(msg.content || msg.reasoning_content || msg.reasoning || '').trim()
      : '';
    if (!text) {
      throw new Error('Local model returned an empty verification response.');
    }

    const elapsed = Date.now() - t0;
    verified = true;
    verifiedAt = Date.now();
    verifyMs = elapsed;
    verifiedAlias = requestedAlias;
    verifiedPort = targetPort;
    lastError = '';
    verifying = false;
    console.log(`[llama-server] Automatic verification passed on port ${targetPort} (${probeModel}) in ${elapsed} ms: "${text.slice(0, 40)}"`);
    emitStatus();
    return { ok: true, port: targetPort, model: probeModel, reply: text, ms: elapsed };
  } catch (e) {
    // If a real task or chat completion already succeeded on this healthy server
    // while verifyLoaded waited behind the single inference slot (-np 1), keep
    // the verified state instead of regressing to a false verification error.
    if (verified && await checkHealthAt(targetPort)) {
      verifying = false;
      emitStatus();
      return { ok: true, port: targetPort, model: verifiedAlias || requestedAlias, ms: verifyMs || (Date.now() - t0), cached: true };
    }
    const errText = String((e && e.message) || e);
    lastError = errText;
    resetVerification();
    console.log('[llama-server] Automatic verification FAILED:', errText);
    emitStatus();
    return { ok: false, port: targetPort, error: errText, ms: Date.now() - t0 };
  }
}

function markInferenceSucceeded(modelAlias, elapsedMs = 0, port = PORT) {
  const alias = String(modelAlias || activeAlias || process.env.NEXUS_LOCAL_MODEL_ALIAS || DEFAULT_MODEL_ALIAS).trim() || DEFAULT_MODEL_ALIAS;
  const changed = !verified || Boolean(lastError) || verifiedAlias !== alias || verifiedPort !== port;
  verified = true;
  verifiedAt = Date.now();
  lastInferenceAt = Date.now();
  if ((!verifyMs || changed) && elapsedMs > 0) verifyMs = elapsedMs;
  verifiedAlias = alias;
  verifiedPort = port;
  lastError = '';
  verifying = false;
  armIdleUnload();
  if (changed) emitStatus();
}

async function ensureAndVerify(modelAlias, opts = {}) {
  const signal = opts && opts.signal ? opts.signal : null;
  if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
  const alias = String(modelAlias || process.env.NEXUS_LOCAL_MODEL_ALIAS || DEFAULT_MODEL_ALIAS).trim() || DEFAULT_MODEL_ALIAS;
  if (serverProcess && verified && verifiedAlias === alias && verifiedPort && await checkHealthAt(verifiedPort)) {
    return { ok: true, port: verifiedPort, model: verifiedAlias, verified: true, verifyMs: verifyMs || 0, error: '' };
  }
  const runWait = () => {
    if (verifyingPromise) return verifyingPromise;
    verifyingPromise = (async () => {
      const targetPort = await ensureRunning(alias) ? PORT : null;
      if (!targetPort) {
        const msg = lastError || 'Local AI server is not running and could not be started.';
        return { ok: false, port: PORT, verified: false, error: msg };
      }

      const v = await verifyLoaded(alias, { port: targetPort });
      return {
        ok: Boolean(v.ok),
        port: targetPort,
        model: v.model || alias,
        verified: Boolean(v.ok),
        verifyMs: v.ms,
        error: v.error || ''
      };
    })().finally(() => { verifyingPromise = null; });
    return verifyingPromise;
  };
  if (!signal) return runWait();
  return new Promise((resolve, reject) => {
    if (signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); return; }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const e = new Error('aborted'); e.name = 'AbortError';
      reject(e);
    };
    try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {}
    runWait().then((res) => {
      try { signal.removeEventListener('abort', onAbort); } catch (_) {}
      if (!settled) { settled = true; resolve(res); }
    }, (err) => {
      try { signal.removeEventListener('abort', onAbort); } catch (_) {}
      if (!settled) { settled = true; reject(err); }
    });
  });
}

function stop() {
  stopGen++;
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (serverProcess) {
    try {
      console.log('[llama-server] Stopping embedded inference engine...');
      serverProcess.kill();
      serverProcess = null;
    } catch (_) {}
  }
  resetVerification();
  emitStatus();
}

async function getStatus() {
  const healthy = Boolean(serverProcess && await checkHealth()), externalReady = false;
  const { modelPath, mmprojPath, matchedAlias } = findModelFiles(activeAlias);
  const prof = getDeviceProfile();
  const available = Boolean(findBinary() && modelPath && mmprojPath);
  const ready = healthy && verified && verifiedAlias === activeAlias;
  if (!ready && verified) resetVerification();
  return {
    ready,
    externalReady,
    backend: healthy ? 'NEXUS llama.cpp' : '',
    starting: Boolean(starting || (serverProcess && !healthy)),
    verifying: Boolean(verifying || (verifyingPromise && !verified)),
    verified: Boolean(ready && verified),
    verifiedAt,
    verifyMs,
    available,
    model: modelPath ? path.basename(modelPath) : '',
    alias: activeAlias || matchedAlias || (prof && prof.modelAlias) || process.env.NEXUS_LOCAL_MODEL_ALIAS || DEFAULT_MODEL_ALIAS,
    profile: prof ? {
      tier: prof.tier,
      tierName: prof.tierName,
      backend: prof.backend,
      context: prof.context,
      kvType: prof.kvType,
      offloadMmproj: prof.offloadMmproj,
      gpu: prof.primaryGpuName,
      vramGB: prof.hardwareSummary ? prof.hardwareSummary.vramGB : 0,
      tokensPerSec: prof.benchmark && prof.benchmark.tokensPerSec ? prof.benchmark.tokensPerSec : null
    } : null,
    error: lastError || (!available && !externalReady ? 'Local model, vision projector, or inference runtime is missing.' : '')
  };
}

function getLastError() {
  return lastError;
}

function isAvailable() {
  const f = findModelFiles();
  return Boolean(findBinary() && f.modelPath && f.mmprojPath);
}

process.on('exit', stop);

module.exports = {
  inferenceKey() {
    if (!serverProcess || !verified || verifiedPort !== PORT) throw new Error('Local AI is not verified.');
    return sessionKey;
  },
  PORT,
  HOST,
  DEFAULT_CONTEXT,
  DEFAULT_MODEL_ALIAS,
  ensureRunning,
  ensureAndVerify,
  verifyLoaded,
  markInferenceSucceeded,
  setDeviceProfile,
  getDeviceProfile,
  runBenchmark,
  findModelFiles,
  checkHealth,
  getStatus,
  getLastError,
  onStatusChange,
  stop,
  async restart(modelAlias) {
    stop();
    for (let i = 0; i < 50; i++) {
      if (!await checkHealth()) break;
      await new Promise(r => setTimeout(r, 200));
    }
    return ensureAndVerify(modelAlias);
  },
  isAvailable
};
