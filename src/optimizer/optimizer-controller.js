'use strict';

// Modular PC Calibration & Model/Backend Manager Controller for main-companion.js.
// Keeps hardware scanning, model/Vulkan downloads, live throttling, and UI events clean.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const hardwareProfiler = require('./hardware-profiler');
const modelManager = require('./model-manager');

function resolveFlauiExe(resourcesPath) {
  const exeCandidates = [
    resourcesPath && path.join(resourcesPath, 'flaui-reader', 'Nexus.FlaUIReader.exe'),
    path.join(__dirname, '..', '..', 'resources', 'flaui-reader', 'publish', 'Nexus.FlaUIReader.exe')
  ].filter(Boolean);
  return exeCandidates.find((p) => fs.existsSync(p)) || null;
}

async function runVoiceAndEmbedProbe(profile, { resourcesPath, userData }) {
  const t0 = Date.now();
  const baseRes = resourcesPath || path.join(__dirname, '..', '..', 'resources');
  const whisperBins = [
    path.join(baseRes, 'whisper', 'whisper-server.exe'),
    path.join(baseRes, 'whisper', 'whisper-cli.exe'),
    path.join(__dirname, '..', '..', 'resources', 'whisper', 'whisper-server.exe')
  ];
  const whisperBin = whisperBins.find((p) => fs.existsSync(p)) || null;
  const whisperModelsDir = [
    path.join(baseRes, 'whisper-models'),
    path.join(userData || '', 'whisper-models'),
    path.join(__dirname, '..', '..', 'resources', 'whisper-models')
  ].find((d) => d && fs.existsSync(d)) || null;

  let embedMs = null;
  let embedReady = false;
  try {
    const { createEmbedder } = require('../../companion/src/recall/embed');
    const embedDir = [
      path.join(baseRes, 'embed-models', 'all-MiniLM-L6-v2'),
      path.join(__dirname, '..', '..', 'resources', 'embed-models', 'all-MiniLM-L6-v2')
    ].find((d) => fs.existsSync(path.join(d, 'model_quantized.onnx')));
    if (embedDir) {
      const emb = createEmbedder({ modelDir: embedDir, threads: Math.min(4, (profile && profile.whisperThreads) || 2) });
      if (emb.available()) {
        const te = Date.now();
        await emb.embed(['NEXUS hardware probe']);
        embedMs = Date.now() - te;
        embedReady = true;
      }
    }
  } catch (_) {}

  return {
    whisperReady: Boolean(whisperBin && whisperModelsDir),
    whisperModel: profile && profile.whisperModel,
    whisperThreads: profile && profile.whisperThreads,
    embedReady,
    embedMs,
    probeMs: Date.now() - t0
  };
}

async function runUiSubsystemProbe(profile, { resourcesPath, screen }) {
  const t0 = Date.now();
  const exe = resolveFlauiExe(resourcesPath);
  let flauiLatencyMs = null;
  if (exe) {
    flauiLatencyMs = await new Promise((resolve) => {
      const tp = Date.now();
      execFile(exe, ['theme', 'get'], { windowsHide: true, timeout: 2500, encoding: 'utf8' }, (err) => {
        resolve(err ? null : (Date.now() - tp));
      });
    });
  }
  let primaryScale = 1;
  try {
    const prim = screen && typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
    if (prim && prim.scaleFactor) primaryScale = prim.scaleFactor;
  } catch (_) {}
  return {
    flauiAvailable: Boolean(exe),
    flauiLatencyMs,
    primaryScaleFactor: primaryScale,
    captureMaxWidth: profile && profile.captureMaxWidth,
    omniParserMode: profile && profile.omniParserMode,
    probeMs: Date.now() - t0
  };
}

function createOptimizerController({
  userData,
  resourcesPath,
  screen,
  powerMonitor,
  store,
  llamaServer,
  send,
  bootLog = () => {}
} = {}) {
  let calibratingPromise = null;
  let installingPromise = null;
  let optimizerState = { running: false, pct: 0, stage: 'idle', detail: '', installing: false, profile: null };

  function applyProfile(profile) {
    if (!profile) return null;
    llamaServer.setDeviceProfile(profile, userData);
    process.env.NEXUS_CAPTURE_MAXSIDE = String(profile.captureMaxWidth || 1280);
    process.env.NEXUS_OMNIPARSER_MODE = String(profile.omniParserMode || 'cpu-lazy');
    process.env.NEXUS_OMNIPARSER_DEVICE = profile.omniParserMode === 'cuda' ? 'cuda' : 'cpu';
    process.env.NEXUS_WHISPER_THREADS = String(profile.whisperThreads || 4);
    process.env.NEXUS_PREFER_TEMPLATES = profile.preferTemplatesAndCloud ? '1' : '0';
    optimizerState.profile = profile;
    return profile;
  }

  function status() {
    if (!optimizerState.profile) {
      const saved = hardwareProfiler.loadProfile(userData);
      if (saved) applyProfile(saved);
    }
    return Object.assign({}, optimizerState);
  }

  function queryNativeDxgiGpus() {
    return new Promise((resolve) => {
      const exe = resolveFlauiExe(resourcesPath);
      if (!exe) { resolve([]); return; }
      execFile(exe, ['gpu'], { windowsHide: true, timeout: 3000, encoding: 'utf8' }, (err, stdout) => {
        if (err || !stdout) { resolve([]); return; }
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve(parsed && parsed.ok && Array.isArray(parsed.gpus) ? parsed.gpus : []);
        } catch (_) { resolve([]); }
      });
    });
  }

  function resolveModelDirs() {
    if (__dirname.includes('app.asar')) return [path.join(resourcesPath, 'Local LLM')];
    return [
      process.env.NEXUS_LOCAL_MODEL_DIR,
      resourcesPath && path.join(resourcesPath, 'Local LLM'),
      path.join(userData, 'models', 'local'),
      path.join(__dirname, '..', '..', 'Local LLM')
    ].filter(Boolean);
  }

  async function calibrate(reason = 'manual', minDurationMs = 11000) {
    if (calibratingPromise) return calibratingPromise;
    const t0 = Date.now();
    optimizerState = Object.assign({}, optimizerState, { running: true, pct: 2, stage: 'starting', detail: 'Preparing 15s PC hardware scan...' });
    send('home:optimizer', optimizerState);
    bootLog(`[optimizer] (${reason}) starting deep calibration...`);

    calibratingPromise = (async () => {
      try {
        const s = store.getSettings();
        const displays = screen.getAllDisplays().map((d) => ({
          id: d.id,
          width: d.size && d.size.width,
          height: d.size && d.size.height,
          scaleFactor: d.scaleFactor || 1
        }));
        const localModels = (s.models && s.models.local) || {};
        const preferredAlias = (s.smart ? localModels.smart : localModels.fast) || '';
        const localEnabled = !s.enabledProviders || s.enabledProviders.local !== false;

        const profile = await hardwareProfiler.runCalibration({
          userDataPath: userData,
          resourcesPath: resourcesPath || path.join(__dirname, '..', '..', 'resources'),
          modelDirs: resolveModelDirs(),
          displays,
          preferredAlias,
          minDurationMs,
          nativeHardwareFn: queryNativeDxgiGpus,
          liveBenchmarkFn: localEnabled ? async (candProfile, sig) => {
            applyProfile(candProfile);
            const f = llamaServer.findModelFiles(candProfile.modelAlias);
            if (!f || !f.modelPath || !f.mmprojPath) return { ok: true, skipped: true, reason: 'no local GGUF installed' };
            return llamaServer.runBenchmark(candProfile.modelAlias, sig);
          } : null,
          voiceProbeFn: (candProfile) => runVoiceAndEmbedProbe(candProfile, { resourcesPath, userData }),
          uiProbeFn: (candProfile) => runUiSubsystemProbe(candProfile, { resourcesPath, screen }),
          onProgress: (ev) => {
            optimizerState = Object.assign({}, optimizerState, { running: true, pct: ev.pct, stage: ev.stage, detail: ev.detail });
            send('home:optimizer', optimizerState);
          }
        });
        applyProfile(profile);
        optimizerState = Object.assign({}, optimizerState, { running: false, pct: 100, stage: 'done', detail: `Ready · ${profile.tierName}`, profile });
        send('home:optimizer', optimizerState);
        send('home:local-ai', await llamaServer.getStatus());
        bootLog(`[optimizer] (${reason}) calibrated in ${Date.now() - t0} ms: tier=${profile.tier} (${profile.tierName}), backend=${profile.backend}, ctx=${profile.context}, gpu=${profile.primaryGpuName}`);
        return status();
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        optimizerState = Object.assign({}, optimizerState, { running: false, stage: 'error', detail: msg });
        send('home:optimizer', optimizerState);
        bootLog(`[optimizer] (${reason}) calibration error:`, msg);
        return status();
      } finally {
        calibratingPromise = null;
      }
    })();
    return calibratingPromise;
  }

  async function installRecommended(alias = '') {
    if (installingPromise) return installingPromise;
    const cur = status().profile || await calibrate('pre-install', 0).then((r) => r.profile);
    if ((!alias || alias === 'qwen3.5:4b') && cur?.modelAlias === 'qwen3.5:4b') {
      return { ok: true, profile: cur, alreadyInstalled: true };
    }
    const targetAlias = alias || (cur && cur.tier <= 1 ? 'qwen3-vl:2b' : cur && cur.tier >= 4 ? 'qwen3-vl:8b' : 'qwen3-vl:4b');
    const targetDir = path.join(userData, 'models', 'local');
    optimizerState = Object.assign({}, optimizerState, { installing: true, running: true, pct: 1, stage: 'download', detail: `Preparing download for ${targetAlias}...` });
    send('home:optimizer', optimizerState);

    installingPromise = (async () => {
      try {
        const installed = await modelManager.installModelTier(targetAlias, {
          targetDir,
          onProgress: (p) => {
            optimizerState = Object.assign({}, optimizerState, {
              installing: true,
              running: true,
              pct: p.pct || 0,
              stage: 'download',
              detail: `Downloading ${p.file} (${p.gotMB || 0} / ${p.totalMB || '?'} MB · ${p.pct || 0}%)`
            });
            send('home:optimizer', optimizerState);
          }
        });
        optimizerState = Object.assign({}, optimizerState, { installing: false, running: false, pct: 100, stage: 'done', detail: `Installed ${targetAlias}. Re-calibrating...` });
        send('home:optimizer', optimizerState);
        return await calibrate('post-install', 3000);
      } catch (e) {
        optimizerState = Object.assign({}, optimizerState, { installing: false, running: false, stage: 'error', detail: e && e.message ? e.message : String(e) });
        send('home:optimizer', optimizerState);
        return status();
      } finally {
        installingPromise = null;
      }
    })();
    return installingPromise;
  }

  async function installVulkan() {
    if (installingPromise) return installingPromise;
    const targetLlamaDir = path.join(resourcesPath || path.join(__dirname, '..', '..', 'resources'), 'vendor', 'llama');
    const fallbackDir = path.join(__dirname, '..', '..', 'vendor', 'llama');
    const dir = fs.existsSync(fallbackDir) ? fallbackDir : targetLlamaDir;
    optimizerState = Object.assign({}, optimizerState, { installing: true, running: true, pct: 1, stage: 'download', detail: 'Fetching Windows Vulkan backend...' });
    send('home:optimizer', optimizerState);

    installingPromise = (async () => {
      try {
        await modelManager.installVulkanBackend({
          targetLlamaDir: dir,
          onProgress: (p) => {
            optimizerState = Object.assign({}, optimizerState, {
              installing: true,
              running: true,
              pct: p.pct || 0,
              stage: 'download',
              detail: `Downloading ${p.file} (${p.pct || 0}%)`
            });
            send('home:optimizer', optimizerState);
          }
        });
        optimizerState = Object.assign({}, optimizerState, { installing: false, running: false, pct: 100, stage: 'done', detail: 'Vulkan backend ready.' });
        send('home:optimizer', optimizerState);
        return await calibrate('post-vulkan', 2000);
      } catch (e) {
        optimizerState = Object.assign({}, optimizerState, { installing: false, running: false, stage: 'error', detail: e && e.message ? e.message : String(e) });
        send('home:optimizer', optimizerState);
        return status();
      } finally {
        installingPromise = null;
      }
    })();
    return installingPromise;
  }

  function wirePowerEvents() {
    try {
      powerMonitor.on('on-battery', () => {
        const cur = llamaServer.getDeviceProfile();
        if (cur && !cur.onBattery) {
          const next = Object.assign({}, cur, { onBattery: true, idleUnloadMs: 4 * 60 * 1000 });
          applyProfile(next);
          hardwareProfiler.saveProfile(userData, next);
          send('home:optimizer', status());
        }
      });
      powerMonitor.on('on-ac', () => {
        const cur = llamaServer.getDeviceProfile();
        if (cur && cur.onBattery) {
          const next = Object.assign({}, cur, { onBattery: false, idleUnloadMs: cur.tier <= 1 ? 10 * 60 * 1000 : 0 });
          applyProfile(next);
          hardwareProfiler.saveProfile(userData, next);
          send('home:optimizer', status());
        }
      });
    } catch (_) {}
  }

  return { applyProfile, status, calibrate, installRecommended, installVulkan, wirePowerEvents };
}

module.exports = { createOptimizerController };
