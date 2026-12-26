'use strict';

// Dashboard Home IPC & API Key Connectivity Testing Module.
// Extracted from src/main-companion.js into src/core/ with frame-origin enforcement.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

function scrubSecrets(text, keys) {
  let out = String(text || '').slice(0, 400);
  for (const k of keys) if (k && k.length > 6) out = out.split(k).join('[key]');
  return out;
}

async function timedCall(fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    return { ok: r === true || (r && r.ok !== false && !r.error), ms: Date.now() - t0, error: r && r.error ? String(r.error) : '' };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String((e && e.message) || e) };
  }
}

function registerHomeIpc({
  ipcMain,
  dialog,
  shell,
  screen,
  getHome,
  getCompanion,
  getFolders,
  homeFile,
  userData,
  routinesFile,
  routines,
  INTENTS,
  ALLOWED_EXTERNAL,
  store,
  api,
  ai,
  llamaServer,
  optimizer,
  syncLocalAiRuntime,
  createLLM,
  solveBudget,
  getStarted,
  inside,
  companionVersion,
  publicSettings,
  settingsPatch,
  notes,
  send,
  bootLog = () => {}
}) {
  async function testKeys(which) {
    const s = store.getSettings();
    const keys = Object.values(s.apiKeys || {});
    const jev = require('../../companion/src/reflex/jev');
    const ping = (provider) => async () => {
      const llm = createLLM({ ...s, provider, smart: false });
      if (!llm.ready) return { error: 'no key' };
      const text = await llm.complete({ system: 'Reply with exactly the word OK.', turns: [{ role: 'user', text: 'ping' }], maxTokens: 8 });
      return /^\s*OK[.!]?\s*$/i.test(String(text)) ? { ok: true } : { ok: false, error: 'The model did not return the expected test response.' };
    };
    const tests = {
      typesafe: () => jev.ready() ? timedCall(() => jev.systemOne({ state: { ping: 'ping' }, questions: { ok: jev.noul('Is the state a ping?') }, timeoutMs: 4000, retries: 0 })) : { ok: false, ms: 0, error: 'no key' },
      local: () => timedCall(ping('local')),
      groq: () => s.apiKeys.groq ? timedCall(ping('groq')) : { ok: false, ms: 0, error: 'no key' },
      gemini: () => s.apiKeys.gemini ? timedCall(ping('gemini')) : { ok: false, ms: 0, error: 'no key' },
      openai: () => s.apiKeys.openai ? timedCall(ping('openai')) : { ok: false, ms: 0, error: 'no key' },
      nvidia: () => s.apiKeys.nvidia ? timedCall(ping('nvidia')) : { ok: false, ms: 0, error: 'no key' },
      anthropic: () => s.apiKeys.anthropic ? timedCall(ping('anthropic')) : { ok: false, ms: 0, error: 'no key' },
      cli: async () => (await ai.status()).cli ? timedCall(() => ai.testConnection()) : { ok: false, ms: 0, error: 'not installed' }
    };
    const names = tests[which] ? [which] : Object.keys(tests);
    const out = {};
    for (const k of names) {
      out[k] = await tests[k]();
      out[k].error = scrubSecrets(out[k].error, keys);
      if (!out[k].ok && out[k].error) out[k].message = getStarted.plainKeyError(k, out[k].error);
    }
    if (names.includes('local')) send('home:local-ai', await llamaServer.getStatus());
    return out;
  }

  function handle(channel, fn) {
    ipcMain.handle(channel, (event, ...args) => {
      const home = getHome();
      if (!home || home.isDestroyed() || event.sender !== home.webContents || event.senderFrame !== home.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(homeFile).href) {
        throw new Error('Untrusted home caller.');
      }
      return fn(...args);
    });
  }

  handle('home:status', async () => {
    const companion = getCompanion();
    const st = companion.status();
    return {
      ...st,
      ai: await ai.status(),
      llmReady: createLLM(store.getSettings()).ready,
      localAI: typeof llamaServer.getStatusWithProfiles === 'function'
        ? await llamaServer.getStatusWithProfiles(((store.getSettings().models && store.getSettings().models.local) || {}).fast)
        : await llamaServer.getStatus(),
      version: companionVersion(),
      hotkeys: { ptt: st.ptt.accelerator, assist: store.getSettings().shortcuts.assist, select: 'Ctrl+Shift+T', leetcode: 'Ctrl+H', toggle: 'Ctrl+Shift+Space', panic: 'Ctrl+Shift+X' },
      displays: screen.getAllDisplays().map(d => ({ id: d.id, label: d.label || d.size.width + ' × ' + d.size.height })),
      contentProtection: st.captureHidden !== false,
      captureForcedOff: Boolean(process.env.JARVIS_NO_PROTECT || process.env.NUS_NO_PROTECT),
      usage: companion.usage ? companion.usage(1) : null,
      voice: { ...(st.voice || {}), ...(companion.voiceStatus ? companion.voiceStatus() : {}) },
      assignmentSpend: solveBudget.summary(process.env.NUS_ASSIGNMENT_BUDGET_FILE || path.join(userData, 'companion', 'assignment-budget.json'))
    };
  });
  handle('home:settings:get', publicSettings);
  handle('home:settings:set', settingsPatch);
  handle('home:keys:test', which => testKeys(String(which || '')));
  handle('home:tasks:list', () => getCompanion().tasksHome());
  handle('home:task:action', p => getCompanion().taskAction(p));
  handle('home:project:continue', id => getCompanion().projectContinue(id));
  handle('home:knot:word', () => getCompanion().knotWord());
  handle('home:tour:state', () => getCompanion().tourState());
  handle('home:tour:start', () => { getCompanion().startTour('home'); return getCompanion().tourState(); });
  handle('home:tour:skip', () => { api.setPreference('tour_done', true); return getCompanion().tourState(); });
  handle('home:sessions', () => api.listCompanionSessions());
  handle('home:messages', id => api.listCompanionMessages(Number(id)));
  handle('home:search', q => api.searchCompanionMessages(String(q || '').trim().slice(0, 500)));
  handle('home:session:export', async id => {
    const session = api.listCompanionSessions().find(s => s.id === Number(id));
    if (!session) throw new Error('Session not found.');
    const picked = await dialog.showOpenDialog(getHome(), { properties: ['openDirectory'] });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
    const root = fs.realpathSync(picked.filePaths[0]);
    const file = path.resolve(root, 'nexus-session-' + session.id + '-' + Date.now() + '.md');
    if (!inside(root, file) || path.dirname(file) !== root) throw new Error('Export is outside the chosen folder.');
    const text = '# ' + (session.title || 'NEXUS session') + '\n\n' + session.started_at + '\n\n' + api.listCompanionMessages(session.id).map(m => '**' + m.channel + '** (' + m.ts + ')\n\n' + m.text).join('\n\n');
    fs.writeFileSync(file, text + '\n', { encoding: 'utf8', flag: 'wx' });
    return { ok: true, path: file };
  });
  handle('home:keeps:list', () => getCompanion().keeps());
  handle('home:keeps:forget', key => { getCompanion().forgetKeep(String(key)); return getCompanion().keeps(); });
  handle('home:tasks:delete', () => getCompanion().deleteTaskData());
  handle('home:memory:panel', () => getCompanion().memoryPanel());
  handle('home:memory:add', (key, value) => { getCompanion().memoryAdd(String(key || 'note').slice(0, 40), String(value || '').slice(0, 500)); return getCompanion().memoryPanel(); });
  handle('home:memory:remove', id => { getCompanion().memoryRemove(String(id || '')); return getCompanion().memoryPanel(); });
  handle('home:memory:import', (source, text) => { if (!['chatgpt', 'claude', 'gemini', 'ai'].includes(source)) throw new Error('Unknown source.'); getCompanion().memoryImport(source, String(text || '').slice(0, 40000)); return getCompanion().memoryPanel(); });
  handle('home:memory:forget-source', source => { getCompanion().memoryForgetSource(String(source || '')); return getCompanion().memoryPanel(); });
  handle('home:memory:prompt', () => getCompanion().memoryPrompt());
  handle('home:recall:panel', () => getCompanion().recallPanel());
  handle('home:recall:vault', async () => { const picked = await dialog.showOpenDialog(getHome(), { title: 'Choose your notes folder', properties: ['openDirectory'] }); return picked.canceled || !picked.filePaths[0] ? { canceled: true } : getCompanion().recallSetVault(fs.realpathSync(picked.filePaths[0])); });
  handle('home:recall:vault-clear', () => getCompanion().recallSetVault(''));
  handle('home:recall:import-folder', () => getCompanion().recallImportFolder());
  handle('home:recall:import-file', async () => { const picked = await dialog.showOpenDialog(getHome(), { title: 'Import an export (ChatGPT, Claude, Google Takeout, Apple Notes)', properties: ['openFile'], filters: [{ name: 'Export', extensions: ['zip', 'json', 'md'] }] }); return picked.canceled || !picked.filePaths[0] ? { canceled: true } : getCompanion().recallImportFile(picked.filePaths[0]); });
  handle('home:recall:topics', () => getCompanion().recallTopics());
  handle('home:recall:watch', on => getCompanion().recallSetWatch({ watchImports: Boolean(on) }));
  handle('home:recall:watch-folder', async clear => { if (clear) return getCompanion().recallSetWatch({ watchFolder: '' }); const picked = await dialog.showOpenDialog(getHome(), { title: 'Also watch this folder for exports', properties: ['openDirectory'] }); return picked.canceled || !picked.filePaths[0] ? { canceled: true } : getCompanion().recallSetWatch({ watchFolder: fs.realpathSync(picked.filePaths[0]) }); });
  handle('home:recall:forget', () => getCompanion().recallForgetChats());
  handle('home:voice:status', () => getCompanion().voiceStatus());
  handle('home:voice:install', name => getCompanion().voiceInstall(String(name || 'fable')));
  handle('home:optimizer:status', () => optimizer.status());
  handle('home:optimizer:profiles', () => (typeof llamaServer.getModelProfiles === 'function' ? llamaServer.getModelProfiles() : []));
  handle('home:optimizer:calibrate', () => optimizer.calibrate('manual', 11000));
  handle('home:optimizer:install-model', async (alias) => {
    const res = await optimizer.installRecommended(String(alias || ''));
    if (res && res.stage !== 'error') syncLocalAiRuntime('install-model').catch((e) => bootLog('[llama-server] post-install:', e.message));
    return res;
  });
  handle('home:optimizer:install-vulkan', async () => {
    const res = await optimizer.installVulkan();
    if (res && res.stage !== 'error') syncLocalAiRuntime('install-vulkan').catch((e) => bootLog('[llama-server] post-vulkan:', e.message));
    return res;
  });
  handle('home:activity', () => getCompanion().activity());
  handle('home:reminders:list', () => getCompanion().reminders());
  handle('home:reminders:remove', id => getCompanion().reminderRemove(String(id || '')));
  handle('home:routines:list', () => routines.load(routinesFile));
  handle('home:routines:delete', savedAt => {
    const rows = routines.load(routinesFile).filter(r => r.savedAt !== savedAt);
    fs.writeFileSync(routinesFile + '.tmp', JSON.stringify({ routines: rows }, null, 2));
    fs.renameSync(routinesFile + '.tmp', routinesFile); return rows;
  });
  handle('home:notes:list', notes);
  handle('home:folders:list', () => getFolders().list().map(f => ({ ...f, topFiles: getFolders().files(f.id) })));
  handle('home:folders:add', async () => { const picked = await dialog.showOpenDialog(getHome(), { properties: ['openDirectory'] }); return picked.canceled || !picked.filePaths[0] ? { canceled: true } : getFolders().add(picked.filePaths[0]); });
  handle('home:folders:remove', id => getFolders().remove(String(id)));
  handle('home:folders:toggle', (id, enabled) => getFolders().toggle(String(id), enabled));
  handle('home:folders:reindex', id => getFolders().reindex(String(id)));
  handle('home:intents', () => INTENTS);
  handle('home:ptt:set', value => getCompanion().setPttShortcut(value));
  handle('home:open-external', url => { if (!ALLOWED_EXTERNAL.has(url)) throw new Error('Link is not allowed.'); return shell.openExternal(url); });
  handle('home:map:get', () => { const p = api.getPreferences(); return { layout: p.companion_map_layout || {}, viewport: p.companion_map_viewport || null }; });
  handle('home:map:set', (key, value) => {
    if (!['companion_map_layout', 'companion_map_viewport'].includes(key) || !value || typeof value !== 'object' || JSON.stringify(value).length > 150000) throw new Error('Invalid map preference.');
    const finite = v => Number.isFinite(v) && Math.abs(v) <= 100000;
    if (key.endsWith('viewport') ? !(finite(value.offsetX) && finite(value.offsetY) && value.scale >= .2 && value.scale <= 2) : !Object.values(value).every(p => p && finite(p.x) && finite(p.y))) throw new Error('Invalid map coordinates.');
    api.setPreference(key, value); return { ok: true };
  });
  handle('home:control', action => {
    const companion = getCompanion();
    const actions = {
      show: () => companion.show(),
      hide: () => companion.hide(),
      tutorial: () => companion.startTour(),
      capture: () => { companion.setCapturing(!companion.isCapturing()); return companion.status(); }
    };
    for (const corner of ['tl', 'tr', 'bl', 'br']) actions['move-' + corner] = () => { companion.moveKnot({ corner }); return companion.status(); };
    if (!actions[action]) throw new Error('Unknown control.'); return actions[action]();
  });
}

module.exports = { registerHomeIpc };
