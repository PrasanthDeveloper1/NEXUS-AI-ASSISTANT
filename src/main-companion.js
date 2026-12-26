// Guard against IDEs/terminals (e.g. VS Code / Antigravity) leaking ELECTRON_RUN_AS_NODE=1,
// which forces Electron into plain Node.js mode and breaks app startup.
if (typeof require('electron') === 'string' || process.env.ELECTRON_RUN_AS_NODE) {
  const { spawn } = require('child_process');
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  try {
    const child = spawn(process.execPath, process.argv.slice(1), {
      env: cleanEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
  } catch (_) { }
  process.exit(0);
}

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

// Ignore broken stdout/stderr pipes when a detached app outlives its parent shell.
for (const stream of [process.stdout, process.stderr]) {
  try { stream?.on?.('error', (err) => { if (err?.code === 'EPIPE') return; }); } catch (_) { }
}

const logFile = path.join(process.env.USERPROFILE || 'C:\\Users\\p1917', 'nus-boot.log');
function bootLog(...args) {
  try { fs.appendFileSync(logFile, new Date().toISOString() + ' ' + args.join(' ') + '\n'); } catch (_) { }
}
bootLog('=== NEXUS Starting ===', 'argv:', process.argv.join(' '));
process.on('uncaughtException', err => {
  if (err?.code === 'EPIPE' && err?.syscall === 'write') return;
  bootLog('UNCAUGHT EXCEPTION:', err?.stack || err?.message);
});
process.on('unhandledRejection', err => bootLog('UNHANDLED REJECTION:', err?.stack || err?.message));
process.on('exit', code => bootLog('process exit event fired, code:', code));

const worker = process.argv.find(a => /capture-worker\.js$/i.test(a));
if (worker) { require(worker); return; }

const { app, BrowserWindow, ipcMain, dialog, shell, screen, powerMonitor, net } = require('electron');
const { dataDirFromArgv, createInstanceManager } = require('./core/instance-manager');
const { registerHomeIpc: mountHomeIpc } = require('./core/home-ipc');
// Only scripts/update-test/ builds carry this block; a test asserts the release config does not.
const testBuild = (() => { try { return require('../package.json').nusBuild || {}; } catch { return {}; } })();
app.setName('NEXUS');
if (process.platform === 'win32') app.setAppUserModelId('NEXUS');
const dir = dataDirFromArgv(process.argv, process.env, testBuild);
const defaultNexusData = path.join(app.getPath('appData'), 'NEXUS');
const legacyNusData = path.join(app.getPath('appData'), 'Nus Companion');
if (!dir && !fs.existsSync(defaultNexusData) && fs.existsSync(legacyNusData)) {
  try { fs.cpSync(legacyNusData, defaultNexusData, { recursive: true }); } catch (_) { }
}
app.setPath('userData', dir ? path.resolve(dir) : defaultNexusData);
const userDataPath = app.getPath('userData');
let home = null, companion = null, folders = null, databaseReady = false;
let homeTopmostTimer = null;
let resolveStartupReady = null;
const startupReadyPromise = new Promise((resolve) => { resolveStartupReady = resolve; });

async function bringToFront(reason = 'wake') {
  bootLog('bringToFront:', reason, 'ready=', app.isReady(), 'db=', databaseReady, 'desktop=', instanceManager.getDesktopName());
  if (!app.isReady()) return false;
  if (!databaseReady) {
    await Promise.race([startupReadyPromise, new Promise((r) => setTimeout(r, 5000))]);
  }
  if (!databaseReady) return false;
  const w = openHome();
  try { companion?.show?.(); } catch (_) { }
  return Boolean(w && !w.isDestroyed() && w.isVisible());
}

const instanceManager = createInstanceManager({ app, screen, userDataPath, bootLog, bringToFront });
if (!instanceManager.acquireOrExit()) return;
const crashHandlers = require('./crash').installCrashHandlers(app, dialog);
const { createQuitGuard } = require('./quit-guard');
const companionApp = require('../companion');
const store = require('../companion/src/store');
store.setStandalone(true);
const ai = require('./ai');
const secrets = require('./secrets');
const sttLocal = require('./stt-local');
const { open, api, setSaveStateListener } = require('./db');
const { createLLM } = require('../companion/src/llm');
const llamaServer = require('./providers/local-engine');
const { createOptimizerController } = require('./optimizer/optimizer-controller');
const routines = require('../companion/src/reflex/routines');
const { INTENTS } = require('../companion/src/reflex/router');
const { normalizeFeeds } = require('../companion/src/reflex/focus-guard');
const { createFolders, inside } = require('../companion/home/folders');
const solveBudget = require('../companion/src/guide/solve-budget');
const getStarted = require('../companion/src/get-started');
const tourMod = require('../companion/src/tour');
const userData = app.getPath('userData');
const routinesFile = path.join(userData, 'reflex-routines.json');
const notesFile = path.join(userData, 'companion', 'notes.md');
const homeFile = path.join(__dirname, '..', 'companion', 'home', 'index.html');
const SMOKE = process.argv.includes('--smoke');
const ALLOWED_EXTERNAL = new Set(['https://typesafe.ai', 'https://aistudio.google.com/apikey', 'https://console.anthropic.com', 'https://build.nvidia.com/settings/api-keys', 'https://platform.openai.com/api-keys']);
function send(channel, value) { if (home && !home.isDestroyed()) home.webContents.send(channel, value); }
function companionVersion() {
  if (app.isPackaged) return app.getVersion();
  try { return require('../package.json').version + '-dev'; } catch { return app.getVersion(); }
}
function notes() { try { return fs.readFileSync(notesFile, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } }
function lifestyleSnapshot() {
  const keeps = companion ? companion.keeps() : [];
  const grouped = new Map();
  for (const item of keeps) { const name = item.app.process; if (!grouped.has(name)) grouped.set(name, []); grouped.get(name).push(item.task); }
  return {
    schema_version: 1, generated_at: new Date().toISOString(), product: 'NEXUS',
    folders: (folders ? folders.list() : []).map(f => ({ label: f.label, files: f.files, enabled: f.enabled })),
    routines: routines.load(routinesFile).map(r => ({ name: r.name, steps: r.steps.length })),
    keeps: [...grouped].map(([app, tasks]) => ({ app, tasks })),
    sessions_today: api.listCompanionSessions().filter(s => new Date(s.started_at).toDateString() === new Date().toDateString()).length,
    notes: notes().length, next_moves: []
  };
}
function focusHomeWindow(w) {
  if (!w || w.isDestroyed()) return;
  if (w.isMinimized()) w.restore();
  try { w.setSkipTaskbar(false); } catch (_) { }
  instanceManager.ensureOnScreenBounds(w, 1100, 720);
  w.show();
  try { w.moveTop(); } catch (_) { }
  try { if (typeof app.focus === 'function') app.focus({ steal: true }); } catch (_) { }
  w.focus();
  if (homeTopmostTimer) { clearTimeout(homeTopmostTimer); homeTopmostTimer = null; }
  try {
    w.setAlwaysOnTop(true);
    w.focus();
    homeTopmostTimer = setTimeout(() => {
      homeTopmostTimer = null;
      try { if (w && !w.isDestroyed()) w.setAlwaysOnTop(false); } catch (_) { }
    }, 450);
    if (typeof homeTopmostTimer.unref === 'function') homeTopmostTimer.unref();
  } catch (_) { }
}

function openHome() {
  bootLog('inside openHome()');
  if (home && !home.isDestroyed()) {
    bootLog('home already exists, bringing to front');
    focusHomeWindow(home);
    return home;
  }
  bootLog('creating new BrowserWindow for home...');
  const area = (screen.getPrimaryDisplay() && screen.getPrimaryDisplay().workArea) || { x: 0, y: 0, width: 1280, height: 800 };
  const initW = Math.min(1100, Math.max(800, area.width - 48));
  const initH = Math.min(720, Math.max(560, area.height - 48));
  const initX = area.x + Math.max(0, Math.round((area.width - initW) / 2));
  const initY = area.y + Math.max(0, Math.round((area.height - initH) / 2));
  home = new BrowserWindow({
    x: initX,
    y: initY,
    width: initW,
    height: initH,
    minWidth: 800,
    minHeight: 560,
    backgroundColor: '#0b0d12',
    title: 'NEXUS Dashboard',
    icon: path.join(__dirname, '..', 'companion', 'tray-icon.png'),
    skipTaskbar: false,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'companion', 'home', 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  bootLog('home BrowserWindow created, loadFile:', homeFile);
  home.setMenuBarVisibility(false);
  home.setContentProtection(false);
  home.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  home.webContents.on('will-navigate', e => e.preventDefault());
  let homeReloadAttempts = 0;
  home.webContents.on('did-fail-load', (_e, code, desc) => {
    bootLog('home did-fail-load:', code, desc);
    if (homeReloadAttempts < 2 && home && !home.isDestroyed()) {
      homeReloadAttempts += 1;
      setTimeout(() => { if (home && !home.isDestroyed()) home.loadFile(homeFile); }, 300);
    }
  });
  home.webContents.on('render-process-gone', (_e, details) => {
    bootLog('home render-process-gone:', JSON.stringify(details || {}));
    if (homeReloadAttempts < 2 && home && !home.isDestroyed()) {
      homeReloadAttempts += 1;
      setTimeout(() => { if (home && !home.isDestroyed()) home.loadFile(homeFile); }, 400);
    }
  });
  home.webContents.on('did-finish-load', async () => {
    bootLog('home did-finish-load');
    homeReloadAttempts = 0;
    try { send('home:local-ai', await llamaServer.getStatus()); } catch (_) { }
    try { send('home:optimizer', optimizer.status()); } catch (_) { }
    try { if (companion) send('home:state', companion.status()); } catch (_) { }
  });
  for (const [key, value] of Object.entries(tourMod.onFirstWindow(api.getPreferences()))) api.setPreference(key, value);
  home.on('closed', () => {
    bootLog('home closed event fired');
    if (homeTopmostTimer) { clearTimeout(homeTopmostTimer); homeTopmostTimer = null; }
    home = null;
  });
  home.loadFile(homeFile);
  focusHomeWindow(home);
  bootLog('openHome() finished, home.isVisible=', home.isVisible(), 'bounds=', JSON.stringify(home.getBounds()));
  api.setPreference('home_seen', true);
  return home;
}
function publicSettings() {
  const s = store.getSettings();
  const { apiKeys, ...rest } = s;
  return {
    ...rest,
    keys: Object.fromEntries(Object.entries(apiKeys || {}).map(([k, v]) => [k, !!v])),
    enabledProviders: s.enabledProviders || {
      typesafe: true, groq: true, gemini: true, openai: true, nvidia: true, anthropic: true, cli: true, local: true
    },
    openMic: s.openMic ?? (process.env.NUS_REFLEX_OPENMIC === '1')
  };
}
// One key store. The Companion's settings (companion/src/store.js, encrypted)
// hold every key; the desktop-side Claude client (src/ai.js, shared with the
// student app) reads its Anthropic key from secrets.js, so that copy is kept
// as a mirror of the store, written here and only here.
function mirrorAnthropicKey(value) {
  const key = String(value || '').trim();
  try { if (key) ai.setApiKey(key); else ai.clearApiKey(); } catch (e) { console.log('[nexus] anthropic key mirror failed:', e.message); }
}
// 0.1.1 profiles saved the Anthropic key only in secrets.js; carry it into
// the store once so the checklist and the provider switch can see it.
function adoptLegacyAnthropicKey() {
  const s = store.getSettings();
  if (s.apiKeys && s.apiKeys.anthropic) { mirrorAnthropicKey(s.apiKeys.anthropic); return; }
  const legacy = secrets.getSecret('anthropic_api_key');
  if (legacy) store.setSettings({ apiKeys: { anthropic: legacy } });
}
function settingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid settings.');
  const clean = {};
  if (typeof patch.englishCommands==='boolean') clean.englishCommands=patch.englishCommands;
  for (const key of ['openMic', 'persistTranscripts', 'saveAudio', 'speakReplies', 'smart', 'proactive', 'hideFromCapture', 'sounds', 'focusGuard', 'tasks', 'hands', 'safetyChecks', 'knotIsland', 'stealth', 'assignmentAutoStart']) if (typeof patch[key] === 'boolean') clean[key] = patch[key];
  // The feed titles the focus guard closes: short words, at most 20, deduplicated.
  if (Array.isArray(patch.focusGuardFeeds) || typeof patch.focusGuardFeeds === 'string') clean.focusGuardFeeds = normalizeFeeds(patch.focusGuardFeeds);
  // The Knot's voice: the system one, or a named local voice (companion/src/voice).
  if (patch.voice === 'system' || patch.voice === 'fable') clean.voice = patch.voice;
  if (['local', 'groq', 'gemini', 'openai', 'anthropic', 'nvidia'].includes(patch.provider)) clean.provider = patch.provider;
  if (patch.enabledProviders && typeof patch.enabledProviders === 'object' && !Array.isArray(patch.enabledProviders)) {
    const cur = store.getSettings().enabledProviders || {};
    const next = { ...cur };
    for (const k of ['typesafe', 'groq', 'gemini', 'openai', 'nvidia', 'anthropic', 'cli', 'local']) {
      if (typeof patch.enabledProviders[k] === 'boolean') {
        next[k] = patch.enabledProviders[k];
      }
    }
    clean.enabledProviders = next;

  }
  if (patch.models && typeof patch.models === 'object' && !Array.isArray(patch.models)) {
    const curModels = store.getSettings().models || {};
    const nextModels = {};
    for (const p of ['local', 'groq', 'gemini', 'openai', 'anthropic', 'nvidia']) {
      if (patch.models[p] && typeof patch.models[p] === 'object') {
        nextModels[p] = {
          fast: typeof patch.models[p].fast === 'string' && patch.models[p].fast.trim() ? patch.models[p].fast.trim().slice(0, 120) : (curModels[p] && curModels[p].fast) || '',
          smart: typeof patch.models[p].smart === 'string' && patch.models[p].smart.trim() ? patch.models[p].smart.trim().slice(0, 120) : (curModels[p] && curModels[p].smart) || ''
        };
      }
    }
    if (Object.keys(nextModels).length) clean.models = nextModels;
  }
  if (typeof patch.resumeContext === 'string') clean.resumeContext = patch.resumeContext.slice(0, 12000);
  if (typeof patch.packPath === 'string') clean.packPath = patch.packPath.trim().slice(0, 1024);
  if (typeof patch.sparPath === 'string') clean.sparPath = patch.sparPath.trim().slice(0, 1024);
  if (patch.apiKeys && typeof patch.apiKeys === 'object') {
    clean.apiKeys = {};
    for (const key of ['local', 'typesafe', 'groq', 'gemini', 'anthropic', 'openai', 'nvidia']) if (typeof patch.apiKeys[key] === 'string' && patch.apiKeys[key].length <= 4096) clean.apiKeys[key] = patch.apiKeys[key].trim();

  }
  if (Number.isFinite(patch.audioRetentionDays)) clean.audioRetentionDays = Math.max(1, Math.min(365, Math.round(patch.audioRetentionDays)));
  if (['tl', 'tr', 'bl', 'br'].includes(patch.knotCorner)) clean.knotCorner = patch.knotCorner;
  if (patch.knotDisplayId === null || screen.getAllDisplays().some(d => d.id === patch.knotDisplayId)) clean.knotDisplayId = patch.knotDisplayId;
  companion.setSettings(clean);
  if (clean.apiKeys && Object.prototype.hasOwnProperty.call(clean.apiKeys, 'anthropic')) mirrorAnthropicKey(clean.apiKeys.anthropic);
  if (clean.enabledProviders || clean.provider || clean.models || Object.prototype.hasOwnProperty.call(clean, 'smart')) {
    syncLocalAiRuntime('settings').catch(e => bootLog('[llama-server] settings sync error:', e.message));
  }
  return publicSettings();
}
// The checklist: one short call per key, so a person knows which one is
// wrong before the Knot has to fail in front of them. Errors are clipped and
// never echo the key.
function registerHomeIpc() {
    mountHomeIpc({
      ipcMain, dialog, shell, screen,
      getHome: () => home,
      getCompanion: () => companion,
      getFolders: () => folders,
      homeFile, userData, routinesFile, routines, INTENTS, ALLOWED_EXTERNAL,
      store, api, ai, llamaServer, optimizer, syncLocalAiRuntime, createLLM,
      solveBudget, getStarted, inside, companionVersion, publicSettings, settingsPatch,
      notes, send, bootLog
    });
  }
const guardQuit = createQuitGuard({
    flush: () => databaseReady ? api.flushPersist() : { ok: true },
    ask: async outcome => { const result = await dialog.showMessageBox({ type: 'warning', title: 'NEXUS could not save', message: 'Your latest changes have not been saved.', detail: outcome.message || 'Keep the app open and check available disk space.', buttons: ['Keep open', 'Quit without saving'], defaultId: 0, cancelId: 0 }); return result.response === 1 ? 'quit_without_saving' : 'stay'; },
    retryQuit: () => setImmediate(() => app.quit())
  });

  let localStatusSubscribed = false;
  const optimizer = createOptimizerController({
    userData,
    resourcesPath: process.resourcesPath,
    screen,
    powerMonitor,
    store,
    llamaServer,
    send,
    bootLog
  });

  async function syncLocalAiRuntime(reason = 'startup') {
    try {
      if (!localStatusSubscribed && typeof llamaServer.onStatusChange === 'function') {
        localStatusSubscribed = true;
        llamaServer.onStatusChange(status => {
          send('home:local-ai', status);
        });
      }
      const s = store.getSettings();
      const localEnabled = !s.enabledProviders || s.enabledProviders.local !== false;
      if (!localEnabled) {
        llamaServer.stop();
        send('home:local-ai', await llamaServer.getStatus());
        return { ok: false, disabled: true };
      }
      const localModels = (s.models && s.models.local) || {};
      const alias = (s.smart ? localModels.smart : localModels.fast) || llamaServer.DEFAULT_MODEL_ALIAS || 'qwen3.5:4b';
      const currentStatus = await llamaServer.getStatus();
      if (!llamaServer.isAvailable() && !currentStatus.externalReady) {
        bootLog(`[llama-server] (${reason}) unavailable:`, currentStatus.error || 'missing local model/runtime');
        send('home:local-ai', currentStatus);
        return { ok: false, error: currentStatus.error || 'Local model unavailable.' };
      }
      bootLog(`[llama-server] (${reason}) auto-loading and verifying local LLM (${alias})...`);
      // Start the server without blocking on the full verification probe.
      // The verification (a test completion call) used to block the main thread
      // for up to 20s, starving the renderer and showing "(Not Responding)".
      // Now: start the server, then verify in the background.
      const started = await llamaServer.ensureRunning(alias);
      send('home:local-ai', await llamaServer.getStatus());
      if (companion) send('home:state', companion.status());
      if (!started) {
        bootLog(`[llama-server] (${reason}) server failed to start`);
        return { ok: false, error: llamaServer.getLastError() || 'Server failed to start.' };
      }
      // Run verification in background — does NOT block the main thread or
      // the dashboard renderer. Status updates arrive via onStatusChange.
      llamaServer.ensureAndVerify(alias).then(async res => {
        if (res.ok) {
          bootLog(`[llama-server] (${reason}) verified ready on port ${res.port} (${res.model}) in ${res.verifyMs} ms`);
        } else {
          bootLog(`[llama-server] (${reason}) verification failed:`, res.error || 'unknown error');
        }
        send('home:local-ai', await llamaServer.getStatus());
      }).catch(e => {
        bootLog(`[llama-server] (${reason}) background verify error:`, e.message);
      });
      return { ok: true, port: llamaServer.PORT };
    } catch (e) {
      bootLog(`[llama-server] (${reason}) error:`, e.message);
      return { ok: false, error: e.message };
    }
  }
  app.on('before-quit', event => {
    bootLog('before-quit event fired');
    if (companion?.isCapturing()) companion.setCapturing(false);
    guardQuit(event);
  });
  app.on('will-quit', () => {
    bootLog('will-quit event fired');
    instanceManager.stopWakeServer();
    companion?.unregisterShortcuts();
  });
  app.on('window-all-closed', () => { });
  app.on('activate', () => { if (databaseReady) openHome(); });
  app.whenReady().then(async () => {
    instanceManager.startWakeServer();
    bootLog('app.whenReady firing...');
    bootLog('opening database at:', path.join(userData, 'data'));
    const database = await open(path.join(userData, 'data'));
    bootLog('database opened successfully');
    databaseReady = true;
    secrets.init(userData); sttLocal.init({ userData });
    bootLog('initializing companionApp...');
    folders = createFolders({ api, database, userData, onProgress: value => send('home:indexing', value) });
    companion = companionApp.initCompanion({
      standalone: true, desktopComplete: (p, o) => ai.complete(p, o), desktopWarm: o => ai.warm(o),
      audioRoot: () => path.join(userData, 'companion', 'audio'), showDesktop: openHome,
      onHandsActive: active => { if (active && home && !home.isDestroyed()) { try { if (homeTopmostTimer) { clearTimeout(homeTopmostTimer); homeTopmostTimer = null; } home.setAlwaysOnTop(false); home.blur(); } catch (_) { } } },
      showSettings: section => { const w = openHome(); const go = () => send('home:view', { view: 'settings', section: String(section || '') }); if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go(); },
      onCapturePolicy: () => { /* the dashboard stays visible to shares; the Knot alone follows the switch */ },
      onVoiceState: s => send('home:voice', s),
      onReminders: rows => send('home:reminders', rows),
      onRecall: panel => send('home:recall', panel),
      onStateChange: s => send('home:state', s), getDesktopState: lifestyleSnapshot, folderContext: q => folders.context(q),
      // The dashboard's live view: a setting changed anywhere, a task moved, the pill's word.
      onSettingsChanged: () => {
        send('home:settings', publicSettings());
        syncLocalAiRuntime('settings-sync').catch(e => bootLog('[llama-server] overlay sync error:', e.message));
      },
      onTaskEvent: p => send('home:tasks', p),
      onKnotWord: w => send('home:knot', w),
      // The tour (companion/src/tour.js): its preferences, its state for Home, and
      // the Home window's own Settings button for the guide demo with no AI set up.
      tourPrefs: { get: () => api.getPreferences(), set: (k, v) => api.setPreference(k, v) },
      onTourState: s => send('home:tour', s),
      tourHomeTarget: async () => {
        const w = openHome();
        if (w.webContents.isLoading()) await new Promise(r => w.webContents.once('did-finish-load', r));
        await new Promise(r => setTimeout(r, 400));
        const r = await w.webContents.executeJavaScript('(() => { const q = s => { const b = document.querySelector(s); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }; return { button: q("nav button[data-view=\\"settings\\"]"), rail: q("aside.rail") }; })()', true);
        if (!r || !r.button) return null;
        const cb = w.getContentBounds(), off = o => ({ x: cb.x + o.x, y: cb.y + o.y, w: o.w, h: o.h });
        return { button: off(r.button), rail: off(r.rail || r.button) };
      },
      // Card 7: who answers, as this process knows it (Claude Code on the path,
      // or a saved key that createLLM accepts), and the same one-word key check
      // the dashboard's Keys card runs.
      tourAi: async () => ({ cli: !!(await ai.status()).cli, key: createLLM(store.getSettings()).ready }),
      tourTestKey: which => testKeys(String(which || '')),
      tourSaveKey: (kind, key) => settingsPatch({ apiKeys: { [kind]: String(key || '') } }),
      // Card 10: the dashboard on the far side of the screen from the Knot, and
      // where its rail buttons are, in screen pixels, so the Knot can point.
      tourDashboard: async ({ side, narrow, views } = {}) => {
        const w = openHome();
        const area = screen.getDisplayMatching(w.getBounds()).workArea;
        const width = narrow ? 800 : Math.max(800, Math.min(1100, area.width - 520)), height = Math.max(560, Math.min(720, area.height - 80));
        const x = side === 'right' ? area.x + area.width - width - 24 : area.x + 24, y = area.y + Math.max(0, Math.round((area.height - height) / 2));
        w.setBounds({ x, y, width, height });
        if (w.webContents.isLoading()) await new Promise(r => w.webContents.once('did-finish-load', r));
        await new Promise(r => setTimeout(r, 450));
        const names = Array.isArray(views) && views.length ? views : ['saved', 'map', 'folders', 'settings'];
        const r = await w.webContents.executeJavaScript('(' + ((list) => { const q = (s) => { const b = document.querySelector(s); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }; const out = {}; for (const v of list) out[v] = q('nav button[data-view="' + v + '"]'); return { targets: out, rail: q('aside.rail') }; }).toString() + ')(' + JSON.stringify(names) + ')', true);
        if (!r || !r.targets) return null;
        const cb = w.getContentBounds(), off = o => (o ? { x: cb.x + o.x, y: cb.y + o.y, w: o.w, h: o.h } : null);
        const targets = {}; for (const [k, v] of Object.entries(r.targets)) if (v) targets[k] = off(v);
        return { targets, rail: off(r.rail) };
      },
      onSessionStart: meta => store.getSettings().persistTranscripts === false ? null : api.addCompanionSession(meta),
      onSessionEnd: (id, meta) => { const first = api.listCompanionMessages(id)[0]; api.updateCompanionSession(id, { ended_at: meta.ended_at, audio_path: meta.audio_path || '', title: first ? first.text.slice(0, 80) : 'Silent session' }); api.flushPersist(); send('home:state', companion.status()); },
      onMessage: (id, turn) => { if (store.getSettings().persistTranscripts !== false) api.addCompanionMessage(id, turn); send('home:state', companion.status()); }
    });
    bootLog('companionApp.initCompanion returned successfully');
    adoptLegacyAnthropicKey();
    registerHomeIpc();
    bootLog('registerHomeIpc done');

    // Apply cached PC optimizer profile before booting local inference
    const existingProfile = optimizer.status().profile;
    if (existingProfile) {
      bootLog(`[optimizer] loaded cached profile: tier=${existingProfile.tier} (${existingProfile.tierName}), backend=${existingProfile.backend}, ctx=${existingProfile.context}`);
    } else if (process.platform === 'win32') {
      llamaServer.setDeviceProfile(null, userData);
    }

    // Auto-load and automatically verify embedded C++ / CUDA inference engine when Local AI is enabled
    syncLocalAiRuntime('startup').catch(e => bootLog('[llama-server] init error:', e.message));
    if (!existingProfile && !SMOKE && process.env.NEXUS_SKIP_FIRST_CALIBRATION !== '1') {
      setTimeout(() => { optimizer.calibrate('first-run', 11000).catch(e => bootLog('[optimizer] first-run error:', e.message)); }, 1500);
    }
    optimizer.wirePowerEvents();
    app.on('before-quit', () => { llamaServer.stop(); });

    setSaveStateListener(s => send('home:save-state', s));
    // Open Home dashboard on launch so the user sees the interface, unless launched with --silent or --background.
    const silentLaunch = process.argv.includes('--silent') || process.argv.includes('--background');
    bootLog('launch mode:', silentLaunch ? 'silent' : 'interactive');
    if (!silentLaunch) {
      try {
        bootLog('calling openHome() from whenReady');
        openHome();
      } catch (e) {
        bootLog('openHome ERROR:', e?.stack || e?.message);
      }
    }
    resolveStartupReady?.();
    if (SMOKE && process.env.NEXUS_VISION_SMOKE === '1') {
      try {
        const llm = createLLM(store.getSettings());
        if (llm.provider !== 'local' || llm.model !== 'qwen3.5:4b') throw new Error('Unexpected provider or model');
        const reply = await llm.complete({ system: 'Read all text in the image.', turns: [{role:'user',text:'Give the project number at top left and the right button label. Include both.'}],
          imageDataUrl: 'data:image/png;base64,' + process.env.FIXTURE, temperature: 0, maxTokens: 100 });
        const status = await llamaServer.getStatus();
        const overlay = !!companion?.status?.()?.running;
        let switches = null;
        // Exercise the dashboard and IPC only in an explicitly isolated smoke profile.
        if (process.env.NEXUS_SWITCH_SMOKE === '1') {
          if (!dir || path.resolve(dir) === path.resolve(defaultNexusData) || !/^nexus-app-[0-9a-f-]+$/i.test(path.basename(dir))) throw Error('Use a temporary test profile.');
          switches = await home.webContents.executeJavaScript('(' + (async function checkSwitches() {
            const checked = [];
            for (const name of ['hands','safetyChecks']) {
              const button = document.querySelector('[data-option="' + name + '"]');
              if (!button) throw Error('Missing dashboard switch ' + name);
              const initial = button.getAttribute('aria-pressed') === 'true';
              for (const next of [!initial, initial]) {
                button.click();
                let synced = false;
                for (let i=0; i<40 && !synced; i++) {
                  await new Promise(resolve=>setTimeout(resolve,50));
                  synced = (await window.home.settingsGet())[name] === next && button.getAttribute('aria-pressed') === String(next);
                }
                if (!synced) throw Error('Dashboard switch did not sync ' + name);
              }
              checked.push(name);
            }
            return checked;
          }).toString() + ')()');
        }
        const expected = process.env.NEXUS_SMOKE_PROJECT || '7284';
        const pass = /^\d{4}$/.test(expected) && status.verified && overlay && String(reply).match(/\b\d{4}\b/g)?.includes(expected) && /Export/i.test(String(reply));
        bootLog('VISION_SMOKE', JSON.stringify({pass, alias:status.alias, model:status.model, provider:llm.provider, verified:status.verified, overlay, switches}));
        process.exitCode = pass ? 0 : 1;
      } catch (err) { bootLog('VISION_SMOKE failed', err.message); process.exitCode = 1; }
      llamaServer.stop(); app.quit();
    } else if (SMOKE && process.env.NUS_HANDS_SMOKE) {
      // Hands smoke: the agent builds and one screen read comes back. It never acts.
      setTimeout(() => companion.handsCheck().then(r => console.log('[nexus] hands smoke ' + JSON.stringify(r))).catch(e => console.log('[nexus] hands smoke FAILED: ' + e.message)).finally(() => app.quit()), Number(process.env.NUS_HANDS_SMOKE_MS) || 5000);
    } else if (SMOKE) {
      setTimeout(() => {
        const homeVisible = Boolean(home && !home.isDestroyed() && home.isVisible());
        const homeBounds = (home && !home.isDestroyed()) ? home.getBounds() : null;
        const overlay = companion?.status?.() || {};
        console.log('[nexus] smoke ok: ' + JSON.stringify({
          homeVisible,
          homeBounds,
          overlayRunning: Boolean(overlay.running),
          overlayVisible: Boolean(overlay.visible),
          tray: Boolean(overlay.tray),
        desktop: instanceManager.getDesktopName()
        }));
        app.quit();
      }, 1600);
    }
  }).catch(error => {
    bootLog('STARTUP FAILED:', error?.stack || error?.message);
    console.error('[nexus] startup failed:', error?.message);
    try { dialog.showErrorBox('NEXUS could not start', String(error?.message || error) + '\n\nDetails were logged to:\n' + logFile); } catch (_) { }
    app.exit(1);
  });
