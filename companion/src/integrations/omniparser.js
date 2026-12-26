'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function resolveRuntime(env = process.env, resourcesPath = process.resourcesPath) {
  const resourceRoot = resourcesPath || path.resolve(__dirname, '../../../resources');
  const sourceRoot = path.resolve(__dirname, '../../../resources');
  const repoRoot = env.NEXUS_REPOSITORIES_DIR || path.join(env.USERPROFILE || '', 'Downloads', 'NEXUS-Git-Repositories');
  const hasDetector = (dir) => Boolean(dir && fs.existsSync(path.join(dir, 'util', 'yolov9.py')));
  const repoCandidates = [
    path.join(resourceRoot, 'omniparser'),
    path.join(sourceRoot, 'omniparser'),
    path.join(repoRoot, 'OmniParser')
  ].filter(Boolean);
  const resolvedRepo = repoCandidates.find((dir) => hasDetector(dir)) || repoCandidates.find((dir) => fs.existsSync(dir)) || path.join(repoRoot, 'OmniParser');
  const candidates = {
    python: [env.NEXUS_OMNI_PYTHON, path.join(resourceRoot, 'omniparser-venv', 'Scripts', 'python.exe'), path.join(sourceRoot, 'omniparser-venv', 'Scripts', 'python.exe')].filter(Boolean),
    worker: [path.join(resourceRoot, 'omniparser', 'worker.py'), path.join(sourceRoot, 'omniparser', 'worker.py')],
    model: [env.NEXUS_OMNIPARSER_MODEL, path.join(resourceRoot, 'omniparser', 'weights', 'icon_detect_v3', 'model.pt'), path.join(sourceRoot, 'omniparser', 'weights', 'icon_detect_v3', 'model.pt'), path.join(repoRoot, 'OmniParser', 'weights', 'icon_detect_v3', 'model.pt')].filter(Boolean),
    repo: resolvedRepo
  };
  return {
    python: candidates.python.find((file) => fs.existsSync(file)) || candidates.python[0] || null,
    worker: candidates.worker.find((file) => fs.existsSync(file)) || candidates.worker[0],
    model: candidates.model.find((file) => fs.existsSync(file)) || candidates.model[0],
    repo: candidates.repo,
    ready: Boolean(candidates.python.some((file) => fs.existsSync(file)) && candidates.worker.some((file) => fs.existsSync(file)) && candidates.model.some((file) => fs.existsSync(file)) && hasDetector(resolvedRepo))
  };
}

function createOmniParser({ env = process.env, resourcesPath = process.resourcesPath, spawnProcess = spawn, timeoutMs = 90000 } = {}) {
  const runtime = resolveRuntime(env, resourcesPath);
  const disabledByProfile = () => String((env && env.NEXUS_OMNIPARSER_MODE) || process.env.NEXUS_OMNIPARSER_MODE || '').toLowerCase() === 'disabled';
  let child = null, readyPromise = null, requestId = 0;
  const pending = new Map();
  let lineBuffer = '';
  function stop(reason) {
    if (child) { try { child.kill(); } catch (_) { } child = null; }
    for (const item of pending.values()) { clearTimeout(item.timer); item.resolve(null); }
    pending.clear();
    readyPromise = null;
    return reason;
  }
  function start() {
    if (readyPromise) return readyPromise;
    if (!runtime.ready) return Promise.resolve(false);
    readyPromise = new Promise((resolve) => {
      try {
        child = spawnProcess(runtime.python, ['-u', runtime.worker, runtime.repo, runtime.model], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
        const timer = setTimeout(() => { stop('OmniParser startup timed out'); resolve(false); }, timeoutMs);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          lineBuffer += chunk;
          let newline;
          while ((newline = lineBuffer.indexOf('\n')) >= 0) {
            const line = lineBuffer.slice(0, newline).trim(); lineBuffer = lineBuffer.slice(newline + 1);
            let message; try { message = JSON.parse(line); } catch (_) { continue; }
            if (message.ready !== undefined) { clearTimeout(timer); resolve(Boolean(message.ready)); continue; }
            const job = pending.get(message.id);
            if (job) { clearTimeout(job.timer); pending.delete(message.id); job.resolve(message.ok ? message.boxes : null); }
          }
        });
        child.on('error', () => { clearTimeout(timer); stop(); resolve(false); });
        child.on('exit', () => { clearTimeout(timer); stop(); resolve(false); });
      } catch (_) { stop(); resolve(false); }
    });
    return readyPromise;
  }
  return {
    available: () => runtime.ready && !disabledByProfile(),
    async observe(jpeg, { signal } = {}) {
      if (disabledByProfile()) return null;
      if (signal && signal.aborted) return null;
      if (!runtime.ready || !jpeg) return null;
      const bootOk = await new Promise((resolve) => {
        if (signal && signal.aborted) return resolve(false);
        let done = false;
        const onAbort = () => { if (!done) { done = true; resolve(false); } };
        if (signal) { try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {} }
        start().then((ok) => {
          if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
          if (!done) { done = true; resolve(ok); }
        }, () => { if (!done) { done = true; resolve(false); } });
      });
      if (!bootOk || (signal && signal.aborted) || !child || !child.stdin.writable) return null;
      const id = ++requestId;
      return new Promise((resolve) => {
        let settled = false;
        const cleanup = () => {
          if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
        };
        const finish = (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pending.delete(id);
          cleanup();
          resolve(val);
        };
        const onAbort = () => finish(null);
        if (signal) { try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {} }
        const timer = setTimeout(() => finish(null), timeoutMs);
        pending.set(id, { resolve: finish, timer });
        child.stdin.write(JSON.stringify({ id, jpeg: Buffer.from(jpeg).toString('base64') }) + '\n', (error) => {
          if (error) finish(null);
        });
      });
    },
    close: () => stop()
  };
}

module.exports = { createOmniParser, resolveRuntime };
