'use strict';

// Pre-prepared, parameterized Windows System Workflow Templates for NEXUS.
// Runs verified deterministic Windows controls (C# FlaUI/CoreAudio/Registry
// sidecar, ms-settings URIs, winget, powercfg, net diagnostics, Task Scheduler)
// in ~50ms-2s with safety gates and Undo checkpoints before falling back to GUI VLM.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { PLAYBOOK_SPECS } = require('./playbook-specs');
const { matchExplorerIntent, runExplorerWorkflow } = require('./explorer-workflows');
const { matchSettingsAndDesktopIntent, runSettingsAndDesktopWorkflow } = require('./settings-workflows');
const { matchHardwareIntent, runHardwareWorkflow, resolveWingetPackageFromCatalog } = require('./hardware-workflows');
const { matchOfficeIntent, runOfficeWorkflow } = require('./office-codeact');
const { matchCommsIntent, runCommsWorkflow } = require('./comms-workflows');
const { normalizeSpokenQuery, createSemanticRouter } = require('./semantic-router');

let importedUrisCache = null;
function loadImportedMsSettingsUris() {
  if (importedUrisCache) return importedUrisCache;
  try {
    const p = path.join(__dirname, 'imported', 'ms-settings-uris.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      importedUrisCache = Array.isArray(parsed.uris) ? parsed.uris : [];
      return importedUrisCache;
    }
  } catch (_) {}
  importedUrisCache = [];
  return importedUrisCache;
}

const TIDY_CATEGORY_MAP = {
  Images: new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico']),
  Documents: new Set(['.pdf', '.doc', '.docx', '.txt', '.md', '.rtf', '.xlsx', '.xls', '.csv', '.pptx', '.ppt', '.odt']),
  Archives: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz']),
  Installers: new Set(['.exe', '.msi', '.msix', '.appx']),
  Audio: new Set(['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a']),
  Video: new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.wmv']),
  Code: new Set(['.js', '.ts', '.py', '.cs', '.cpp', '.c', '.h', '.json', '.html', '.css', '.ps1', '.sh'])
};

function tidyCategoryForExt(ext) {
  const low = String(ext || '').toLowerCase();
  for (const [cat, set] of Object.entries(TIDY_CATEGORY_MAP)) {
    if (set.has(low)) return cat;
  }
  return 'Other';
}

const POWER_SCHEMES = {
  saver: { guid: 'a1841308-3541-4fab-bc81-f71556f20b4a', label: 'Power Saver' },
  balanced: { guid: '381b4222-f694-41f0-9685-ff5bb260df2e', label: 'Balanced' },
  performance: { guid: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', label: 'High Performance' }
};

const SETTINGS_URI_TEMPLATES = [
  { id: 'open_display_settings', re: /^(?:open|show|go to)\s+(?:the\s+)?display\s+settings\b/i, uri: 'ms-settings:display', label: 'Display settings' },
  { id: 'open_bluetooth_settings', re: /^(?:open|show|go to|pair)\s+(?:a\s+)?bluetooth(?:\s+(?:settings|devices?))?\b/i, uri: 'ms-settings:bluetooth', label: 'Bluetooth settings' },
  { id: 'open_wifi_settings', re: /^(?:open|show|go to)\s+(?:the\s+)?wi-?fi\s+settings\b/i, uri: 'ms-settings:network-wifi', label: 'Wi-Fi settings' },
  { id: 'open_sound_settings', re: /^(?:open|show|go to)\s+(?:the\s+)?(?:sound|audio)\s+settings\b/i, uri: 'ms-settings:sound', label: 'Sound settings' },
  { id: 'open_privacy_cam_mic', re: /^(?:check|show|open)\s+(?:the\s+)?(?:camera|mic|microphone)\s+(?:privacy|permissions?)\b/i, uri: 'ms-settings:privacy-microphone', label: 'Microphone & Privacy settings' },
  { id: 'open_windows_update', re: /^(?:check|open|show)\s+(?:for\s+)?windows\s+updates?\b/i, uri: 'ms-settings:windowsupdate', label: 'Windows Update' },
  { id: 'open_night_light', re: /^(?:open|show|go to)\s+(?:the\s+)?night\s+light\s+settings\b/i, uri: 'ms-settings:nightlight', label: 'Night Light settings' },
  { id: 'open_hotspot', re: /^(?:turn\s+(?:on|off)|open|enable|disable)\s+(?:mobile\s+)?hotspot\b/i, uri: 'ms-settings:network-mobilehotspot', label: 'Mobile Hotspot settings' },
  { id: 'open_focus_assist', re: /^(?:turn\s+(?:on|off)|enable|disable|open)\s+(?:do\s+not\s+disturb|dnd|focus\s+assist)\b/i, uri: 'ms-settings:quiethours', label: 'Do Not Disturb / Focus settings' }
];

const LEAD_NOISE = /^\s*(?:(?:hey|hi|hello|ok|okay|so|please|nexus|nus|can you|could you|would you|just)[\s,]+)+/i;
const CLEAN_ID = /^[a-z0-9._+-]{2,80}$/i;

function stripLead(text) {
  return String(text || '').trim().replace(LEAD_NOISE, '').replace(/[.!?]+$/g, '').trim();
}

function defaultExec(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 15000, encoding: 'utf8', ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err && err.code ? err.code : 0, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim(), error: err ? err.message : '' });
    });
  });
}

function defaultPs(script, envExtra = {}, timeoutMs = 15000, execFn = defaultExec) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    timeout: timeoutMs,
    env: Object.assign({}, process.env, envExtra)
  });
}

function sanitizeSafeQuery(raw) {
  return String(raw || '').replace(/[^\w .+-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function safeHomePath(rawPath, homedir = os.homedir()) {
  const home = path.resolve(homedir);
  const cleaned = String(rawPath || '').trim().replace(/^["']|["']$/g, '').replace(/^~(?=[\\/]|$)/, home);
  if (!cleaned) return null;
  const resolved = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(home, cleaned);
  const rel = path.relative(home, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

// Match a natural request against deterministic pre-prepared Windows workflows.
// Returns { id, category, title, modify, confirm, firm, detail, params } or null.
function matchWorkflow(text) {
  const raw = String(text || '').trim();
  const clean = normalizeSpokenQuery(stripLead(raw));
  if (!clean || clean.length > 220) return null;

  // 0. Undo last workflow
  if (/^(?:undo(?:\s+(?:that|last(?:\s+(?:change|action|workflow))?))?|revert\s+last(?:\s+(?:change|action))?)$/i.test(clean)) {
    return { id: 'undo_last', category: 'undo', title: 'Undo last workflow', modify: true, confirm: false, firm: false, params: {} };
  }

  // 1. Light / Dark theme (fast native Windows Registry + broadcast, reversible)
  const themeMatch = clean.match(/^(?:(?:change|switch|set|turn|enable|make)\s+(?:my\s+|the\s+|windows\s+|system\s+)?(?:to\s+)?)?(light|dark)\s+(?:theme|mode)$/i)
    || clean.match(/^(?:enable|use)\s+(light|dark)\s+(?:theme|mode)$/i);
  if (themeMatch) {
    const mode = themeMatch[1].toLowerCase();
    return {
      id: 'set_theme',
      category: 'appearance',
      title: `Switch Windows to ${mode} theme`,
      modify: true,
      confirm: false,
      firm: false,
      params: { mode }
    };
  }

  // 2. Volume / Microphone exact CoreAudio controls
  const volSet = clean.match(/^(?:set|change|turn|adjust)\s+(?:the\s+|my\s+)?(?:(?:system|master|pc|computer|speaker)\s+)?(?:audio|volume|sound)\s+(?:level\s+)?(?:to\s+)?(\d{1,3})\s*%?$/i)
    || clean.match(/^(?:system\s+)?volume\s+(?:to\s+)?(\d{1,3})\s*%?$/i);
  if (volSet) {
    const level = Math.max(0, Math.min(100, parseInt(volSet[1], 10)));
    return { id: 'audio_control', category: 'audio', title: `Set volume to ${level}%`, modify: true, confirm: false, firm: false, params: { action: 'set', volume: level, flow: 'render' } };
  }
  const micVol = clean.match(/^(?:set|change|turn|adjust)\s+(?:the\s+|my\s+)?(?:mic|microphone)\s+(?:volume|level)\s+(?:to\s+)?(\d{1,3})\s*%?$/i);
  if (micVol) {
    const level = Math.max(0, Math.min(100, parseInt(micVol[1], 10)));
    return { id: 'audio_control', category: 'audio', title: `Set microphone volume to ${level}%`, modify: true, confirm: false, firm: false, params: { action: 'set', volume: level, flow: 'capture' } };
  }
  const volDelta = clean.match(/^(increase|raise|turn\s+up|decrease|lower|reduce|turn\s+down)\s+(?:the\s+|my\s+)?(?:(?:system|master|speaker)\s+)?(?:audio|volume|sound)(?:\s+(?:to\s+(\d{1,3})\s*%?|by\s+(\d{1,3})\s*%?))?$/i);
  if (volDelta) {
    const isDown = /^(?:decrease|lower|reduce|turn\s+down)/i.test(volDelta[1]);
    if (volDelta[2] != null) {
      const level = Math.max(0, Math.min(100, parseInt(volDelta[2], 10)));
      return { id: 'audio_control', category: 'audio', title: `Set volume to ${level}%`, modify: true, confirm: false, firm: false, params: { action: 'set', volume: level, flow: 'render' } };
    }
    const step = volDelta[3] != null ? parseInt(volDelta[3], 10) : 10;
    const delta = isDown ? -Math.max(1, step) : Math.max(1, step);
    return { id: 'audio_control', category: 'audio', title: `${isDown ? 'Decrease' : 'Increase'} volume by ${Math.abs(delta)}%`, modify: true, confirm: false, firm: false, params: { action: 'delta', delta, flow: 'render' } };
  }
  const muteMatch = clean.match(/^(mute|unmute)\s+(?:(?:the|my)\s+)?(?:system\s+|master\s+)?(mic|microphone|audio|sound|speakers?|volume)?$/i);
  if (muteMatch) {
    const act = muteMatch[1].toLowerCase();
    const flow = /mic/i.test(muteMatch[2] || '') ? 'capture' : 'render';
    return { id: 'audio_control', category: 'audio', title: `${act === 'mute' ? 'Mute' : 'Unmute'} ${flow === 'capture' ? 'microphone' : 'speakers'}`, modify: true, confirm: false, firm: false, params: { action: act, flow } };
  }

  // 3. Direct Settings URIs (display, bluetooth, wifi, privacy, update, night light, focus)
  for (const tpl of SETTINGS_URI_TEMPLATES) {
    if (tpl.re.test(clean)) {
      return { id: tpl.id, category: 'settings_uri', title: `Open ${tpl.label}`, modify: false, confirm: false, firm: false, params: { uri: tpl.uri, label: tpl.label } };
    }
  }

  // 4. Network repair & DNS flush
  if (/^(?:flush\s+dns|clear\s+dns\s+cache|fix\s+(?:my\s+)?(?:internet|network|wi-?fi)(?:\s+connection)?|repair\s+network|check\s+(?:internet|network|wi-?fi)\s+(?:status|connection))$/i.test(clean)) {
    const repair = /\b(?:flush|fix|repair|clear)\b/i.test(clean);
    return {
      id: repair ? 'network_repair' : 'network_status',
      category: 'network',
      title: repair ? 'Flush DNS & test network connection' : 'Check network & Wi-Fi status',
      modify: repair,
      confirm: false,
      firm: false,
      params: { repair }
    };
  }

  // 5. Power plans, Lock, Sleep, Restart, Shutdown
  const powerMode = clean.match(/^(?:switch|set|change)\s+(?:to\s+)?(?:power\s+(?:mode|plan)\s+(?:to\s+)?|(?:the\s+)?)?(power\s+saver|best\s+power\s+efficiency|balanced|high\s+performance|best\s+performance)(?:\s+power\s+(?:mode|plan))?$/i);
  if (powerMode) {
    const rawMode = powerMode[1].toLowerCase();
    const key = /saver|efficiency/.test(rawMode) ? 'saver' : /high|best\s+performance/.test(rawMode) ? 'performance' : 'balanced';
    return { id: 'set_power_plan', category: 'power', title: `Set power plan to ${POWER_SCHEMES[key].label}`, modify: true, confirm: false, firm: false, params: { plan: key } };
  }
  if (/^(?:lock\s+(?:my\s+|the\s+)?(?:pc|computer|screen|workstation)|sleep(?:\s+(?:my\s+|the\s+)?(?:pc|computer))?|put\s+(?:my\s+|the\s+)?(?:pc|computer)\s+(?:to|into)\s+sleep(?:\s+mode)?|restart\s+(?:my\s+|the\s+)?(?:pc|computer)|shut\s*down\s+(?:my\s+|the\s+)?(?:pc|computer))$/i.test(clean)) {
    const action = /lock/i.test(clean) ? 'lock' : /restart/i.test(clean) ? 'restart' : /shut/i.test(clean) ? 'shutdown' : 'sleep';
    return {
      id: 'power_action',
      category: 'power',
      title: `${action.charAt(0).toUpperCase() + action.slice(1)} this PC`,
      modify: true,
      confirm: action !== 'lock',
      firm: action === 'restart' || action === 'shutdown',
      detail: `This will ${action} your Windows session immediately.`,
      params: { action }
    };
  }

  // 6. System diagnostics: Battery health, GPU/CPU health, Startup apps
  if (/^(?:check|show|get|generate)\s+(?:my\s+)?(?:laptop\s+)?battery\s+(?:health|report|status|percentage|level)$/i.test(clean)) {
    return { id: 'battery_health', category: 'diagnostics', title: 'Check battery status & health', modify: false, confirm: false, firm: false, params: {} };
  }
  const batCond = clean.match(/^(?:check\s+(?:my\s+)?(?:laptop\s+)?battery\s+(?:level|percentage)\s*(?:and\s+(?:automatically\s+)?|\.\s*if\s+(?:it\s+is\s+)?)?(?:if\s+(?:it\s+is\s+)?)?(?:below|under)\s+(\d{1,2})\s*%?[,\s]+enable\s+battery\s+saver(?:\s+(?:if\s+(?:it\s+is\s+)?(?:below|under)\s+(\d{1,2})\s*%?|and\s+reduce\s+screen\s+brightness\s+to\s+(\d{1,3})\s*%?))?|check\s+(?:my\s+)?(?:laptop\s+)?battery\s+(?:percentage|level)\s+and\s+(?:automatically\s+)?enable\s+battery\s+saver\s+if\s+(?:it\s+is\s+)?below\s+(\d{1,2})\s*%?)$/i)
    || clean.match(/^check\s+(?:my\s+)?(?:laptop\s+)?battery\s+(?:percentage|level)\s+and\s+enable\s+battery\s+saver\s+if\s+needed$/i);
  if (batCond) {
    const threshold = parseInt((batCond && (batCond[1] || batCond[2] || batCond[4])) || '20', 10);
    const bri = batCond && batCond[3] ? parseInt(batCond[3], 10) : null;
    return { id: 'battery_health', category: 'diagnostics', title: 'Check battery & Battery Saver threshold', modify: false, confirm: false, firm: false, params: { threshold, targetBrightness: bri } };
  }
  if (/^(?:check|show|list)\s+(?:my\s+)?(?:heavy\s+)?startup\s+apps$/i.test(clean)) {
    return { id: 'startup_apps', category: 'diagnostics', title: 'List Windows startup apps', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:check|show|get|list|monitor|run\s+nvidia-smi\s+and\s+show)\s+(?:my\s+)?(?:(?:cpu|processor)\s+(?:and\s+|&\s+)?(?:gpu|graphics)|gpu(?:\s+usage)?|vram|system\s+hardware|pc\s+specs?|(?:cpu\s+|gpu\s+)?temp(?:erature)?|thermal\s+(?:status|sensors?))(?:\s+status)?$/i.test(clean)
    || /^run\s+nvidia-smi(?:\s+and\s+show\s+(?:my\s+)?gpu\s+usage)?$/i.test(clean)) {
    return { id: 'hardware_status', category: 'diagnostics', title: 'Read GPU, VRAM, CPU, and thermal status', modify: false, confirm: false, firm: false, params: {} };
  }

  // 7. Cleanup (%TEMP% / Recycle Bin)
  if (/^(?:clean|clear|empty|delete)\s+(?:the\s+|my\s+)?(?:temp(?:\s+files)?|temporary\s+files|junk\s+files|recycle\s+bin)$/i.test(clean)) {
    const recycle = /recycle\s+bin/i.test(clean);
    return {
      id: 'cleanup_files',
      category: 'maintenance',
      title: recycle ? 'Empty Recycle Bin' : 'Clean temporary Windows files',
      modify: true,
      confirm: true,
      firm: recycle,
      detail: recycle ? 'Permanently deletes items inside Recycle Bin.' : 'Safely clears expired user %TEMP% files without touching Documents/Downloads.',
      params: { target: recycle ? 'recycle' : 'temp' }
    };
  }

  // 8. WinGet app management
  const wingetMatch = clean.match(/^(?:winget\s+)?(install|uninstall|remove|upgrade|update|search(?:\s+for)?)\s+([a-z0-9 ._+@-]{2,60}?)(?:\s+(?:with|using|via)\s+winget)?$/i);
  if (wingetMatch && (/\bwinget\b/i.test(clean) || /^(?:upgrade|update)\s+(?:all\s+apps|apps)$/i.test(clean) || /^install\s+/i.test(clean))) {
    const verbRaw = wingetMatch[1].toLowerCase();
    const pkg = sanitizeSafeQuery(wingetMatch[2]);
    const isUpdateAll = /^(?:all|all apps|apps|everything)$/i.test(pkg);
    const op = verbRaw.startsWith('search') ? 'search' : (verbRaw.startsWith('up') ? 'upgrade' : verbRaw.startsWith('un') || verbRaw === 'remove' ? 'uninstall' : 'install');
    if (pkg) {
      const catEntry = resolveWingetPackageFromCatalog(pkg);
      const exactPkg = catEntry ? catEntry.wingetId : pkg;
      return {
        id: 'winget_pkg',
        category: 'apps',
        title: `${op} ${isUpdateAll ? 'all apps' : (catEntry ? catEntry.name : pkg)} via winget`,
        modify: op !== 'search',
        confirm: op !== 'search',
        firm: op === 'uninstall',
        detail: `Runs Windows Package Manager (winget ${op}${isUpdateAll ? ' --all' : (catEntry ? ` --id ${exactPkg}` : ' ' + pkg)}).`,
        params: { op, query: isUpdateAll ? pkg : exactPkg, exactId: !!catEntry, displayName: catEntry ? catEntry.name : pkg, all: isUpdateAll }
      };
    }
  }

  // 9. Defender quick scan & Archive zip/unzip
  if (/^(?:run|start)\s+(?:a\s+)?(?:windows\s+)?(?:defender|antivirus|virus)\s+(?:quick\s+)?scan$/i.test(clean)) {
    return {
      id: 'defender_scan',
      category: 'security',
      title: 'Run Windows Defender quick scan',
      modify: true,
      confirm: true,
      firm: false,
      detail: 'Starts a background Windows Security Quick Scan.',
      params: {}
    };
  }
  const zipMatch = clean.match(/^(zip|compress|unzip|extract)\s+(?:the\s+)?(?:folder|file\s+)?(.+)$/i);
  if (zipMatch) {
    const rawTarget = zipMatch[2].trim();
    const deferToExplorer = /^(?:selected\b|the\s+selected\b|contents\s+of\b|this\s+zip\b|the\s+zip\b|them\b)/i.test(rawTarget)
      || /\binto\s+(?:a\s+zip(?:\s+archive)?|separate\s+folders)\b/i.test(clean);
    if (!deferToExplorer) {
      const op = /unzip|extract/i.test(zipMatch[1]) ? 'unzip' : 'zip';
      return {
        id: 'archive_op',
        category: 'files',
        title: `${op === 'zip' ? 'Compress' : 'Extract'} "${rawTarget.slice(0, 45)}"`,
        modify: true,
        confirm: true,
        firm: false,
        detail: `Safely ${op === 'zip' ? 'creates a .zip archive beside' : 'extracts archive contents inside'} your home folder.`,
        params: { op, rawPath: rawTarget }
      };
    }
  }

  // 10. Audio playback / capture device list & switch (via native COM IPolicyConfig)
  if (/^(?:list|show|what\s+are)\s+(?:my\s+|the\s+)?(?:(?:audio|sound|playback|output|recording|input|microphone|mic)\s+devices?|speakers?|microphones?)$/i.test(clean)) {
    const flow = /\b(?:mic|microphone|recording|input)\b/i.test(clean) ? 'capture' : 'render';
    return { id: 'audio_switch', category: 'audio', title: `List ${flow === 'capture' ? 'microphone' : 'audio output'} devices`, modify: false, confirm: false, firm: false, params: { action: 'list', flow } };
  }
  const audioSwMatch = clean.match(/^(?:switch|change|set)\s+(?:my\s+|the\s+)?(audio|sound|output(?:\s+device)?|playback(?:\s+device)?|speakers?|headphones?|mic|microphone|input(?:\s+device)?)\s+(?:device\s+)?to\s+(.+)$/i);
  if (audioSwMatch) {
    const flow = /\b(?:mic|microphone|input)\b/i.test(audioSwMatch[1]) ? 'capture' : 'render';
    const target = audioSwMatch[2].trim();
    return { id: 'audio_switch', category: 'audio', title: `Switch ${flow === 'capture' ? 'microphone' : 'audio output'} to "${target.slice(0, 40)}"`, modify: true, confirm: false, firm: false, params: { action: 'switch', flow, target } };
  }

  // 11. Multi-monitor DisplaySwitch modes
  if (/^(?:extend\s+(?:my\s+|the\s+)?(?:displays?|screens?|monitors?)|use\s+extended\s+display)$/i.test(clean)) {
    return { id: 'display_mode', category: 'display', title: 'Extend displays', modify: true, confirm: false, firm: false, params: { mode: 'extend' } };
  }
  if (/^(?:duplicate|mirror|clone)\s+(?:my\s+|the\s+)?(?:displays?|screens?|monitors?)$/i.test(clean)) {
    return { id: 'display_mode', category: 'display', title: 'Duplicate display', modify: true, confirm: false, firm: false, params: { mode: 'clone' } };
  }
  if (/^(?:second\s+screen\s+only|external\s+(?:display|screen|monitor)\s+only|use\s+external\s+monitor\s+only)$/i.test(clean)) {
    return { id: 'display_mode', category: 'display', title: 'Switch to second screen only', modify: true, confirm: false, firm: false, params: { mode: 'external' } };
  }
  if (/^(?:pc\s+screen\s+only|laptop\s+screen\s+only|internal\s+(?:display|screen)\s+only|main\s+screen\s+only)$/i.test(clean)) {
    return { id: 'display_mode', category: 'display', title: 'Switch to PC screen only', modify: true, confirm: false, firm: false, params: { mode: 'internal' } };
  }

  // 12. Windows Task Scheduler (\NEXUS folder via Schedule.Service COM)
  if (/^(?:list|show)\s+(?:my\s+)?(?:scheduled\s+tasks|nexus\s+tasks)$/i.test(clean)) {
    return { id: 'schedule_task', category: 'scheduler', title: 'List scheduled tasks', modify: false, confirm: false, firm: false, params: { action: 'list' } };
  }
  const schedDel = clean.match(/^(?:delete|remove|cancel)\s+(?:the\s+)?scheduled\s+task\s+["']?([a-z0-9 ._-]{2,64})["']?$/i);
  if (schedDel) {
    const taskName = schedDel[1].trim();
    return { id: 'schedule_task', category: 'scheduler', title: `Delete scheduled task "${taskName}"`, modify: true, confirm: true, firm: false, detail: 'Deletes the Windows scheduled task inside the \\NEXUS folder.', params: { action: 'delete', name: taskName } };
  }
  const schedAdd = clean.match(/^schedule\s+(?:(daily|weekly|once)\s+)?(?:task\s+)?("[^"]{2,48}"|[a-z0-9._-]{2,48})\s+at\s+(\d{1,2}:\d{2})\s+(?:to\s+run|running|run)\s+(.+)$/i);
  if (schedAdd) {
    const frequency = (schedAdd[1] || 'daily').toLowerCase();
    const taskName = schedAdd[2].replace(/^["']|["']$/g, '').trim();
    const time = schedAdd[3].trim();
    const cmdRaw = schedAdd[4].trim();
    const cmdParts = cmdRaw.match(/^("[^"]+"|\S+)(?:\s+(.*))?$/);
    const command = cmdParts ? cmdParts[1].replace(/^"|"$/g, '') : cmdRaw;
    const args = cmdParts && cmdParts[2] ? cmdParts[2].trim() : '';
    return {
      id: 'schedule_task',
      category: 'scheduler',
      title: `Schedule ${frequency} task "${taskName}" at ${time}`,
      modify: true,
      confirm: true,
      firm: false,
      detail: `Registers "${command}${args ? ' ' + args : ''}" in Windows Task Scheduler under \\NEXUS.`,
      params: { action: 'create', frequency, name: taskName, time, command, args }
    };
  }

  // 13. System Restore Point
  const rpMatch = clean.match(/^(?:create|make)\s+(?:a\s+)?(?:windows\s+)?(?:system\s+)?restore\s+point(?:\s+(?:called|named|for)\s+(.+))?$/i);
  if (rpMatch) {
    const desc = sanitizeSafeQuery(rpMatch[1] || 'NEXUS Restore Point') || 'NEXUS Restore Point';
    return {
      id: 'restore_point',
      category: 'maintenance',
      title: 'Create System Restore Point',
      modify: true,
      confirm: true,
      firm: true,
      detail: `Creates a Windows System Restore checkpoint "${desc}" (requires Administrator permissions).`,
      params: { description: desc }
    };
  }

  // 14. Batch Rename inside user's home folder (with full Undo)
  const brReplace = clean.match(/^(?:batch\s+)?rename\s+files\s+in\s+("[^"]+"|\S+)\s+(?:from|replacing)\s+("[^"]+"|\S+)\s+(?:to|with)\s+("[^"]+"|\S+)$/i);
  if (brReplace) {
    const unq = (s) => String(s || '').replace(/^["']|["']$/g, '');
    return {
      id: 'batch_rename',
      category: 'files',
      title: `Batch rename files in "${unq(brReplace[1]).slice(0, 40)}"`,
      modify: true,
      confirm: true,
      firm: true,
      detail: `Replaces "${unq(brReplace[2])}" with "${unq(brReplace[3])}" in filenames inside your home folder (reversible via Undo).`,
      params: { mode: 'replace', rawDir: unq(brReplace[1]), find: unq(brReplace[2]), replace: unq(brReplace[3]) }
    };
  }
  const brPrefix = clean.match(/^(?:batch\s+)?rename\s+files\s+in\s+("[^"]+"|\S+)\s+(?:with\s+)?prefix\s+("[^"]+"|\S+)$/i);
  if (brPrefix) {
    const unq = (s) => String(s || '').replace(/^["']|["']$/g, '');
    return {
      id: 'batch_rename',
      category: 'files',
      title: `Prefix files in "${unq(brPrefix[1]).slice(0, 40)}"`,
      modify: true,
      confirm: true,
      firm: true,
      detail: `Prepends "${unq(brPrefix[2])}" to filenames inside your home folder (reversible via Undo).`,
      params: { mode: 'prefix', rawDir: unq(brPrefix[1]), prefix: unq(brPrefix[2]) }
    };
  }

  // 15. PDF & DOCX text extraction inside user's home folder
  const pdfMatch = clean.match(/^(?:read|extract(?:\s+text\s+from)?)\s+(?:the\s+)?pdf\s+(.+)$/i);
  if (pdfMatch) {
    const rawPath = pdfMatch[1].trim().replace(/^["']|["']$/g, '');
    if (rawPath) {
      return {
        id: 'read_pdf',
        category: 'files',
        title: `Extract text from "${path.basename(rawPath)}"`,
        modify: false,
        confirm: false,
        firm: false,
        params: { rawPath }
      };
    }
  }
  const docxMatch = clean.match(/^(?:read|extract(?:\s+text\s+from)?)\s+(?:the\s+)?(?:docx|word\s+(?:file|doc|document))\s+(.+)$/i);
  if (docxMatch) {
    const rawPath = docxMatch[1].trim().replace(/^["']|["']$/g, '');
    if (rawPath) {
      return {
        id: 'read_docx',
        category: 'files',
        title: `Extract text from "${path.basename(rawPath)}"`,
        modify: false,
        confirm: false,
        firm: false,
        params: { rawPath }
      };
    }
  }

  // 16. Programmatic Night Light, Brightness, and Snap Layouts
  const nlMatch = clean.match(/^(?:turn\s+(on|off)|enable|disable|toggle)\s+night\s+light$/i);
  if (nlMatch) {
    const mode = /on|enable/i.test(clean) ? 'on' : /off|disable/i.test(clean) ? 'off' : 'toggle';
    return { id: 'night_light', category: 'appearance', title: `Night Light (${mode})`, modify: true, confirm: false, firm: false, params: { mode } };
  }

  const brSet = clean.match(/^(?:set|change|turn|adjust|increase|decrease|raise|lower|reduce)\s+(?:my\s+|the\s+)?(?:screen\s+|display\s+)?brightness\s+(?:to\s+)?(\d{1,3})\s*%?$/i)
    || clean.match(/^brightness\s+(?:to\s+)?(\d{1,3})\s*%?$/i);
  if (brSet) {
    const level = Math.max(5, Math.min(100, parseInt(brSet[1], 10)));
    return { id: 'brightness_control', category: 'display', title: `Set brightness to ${level}%`, modify: true, confirm: false, firm: false, params: { action: 'set', level } };
  }
  const changeBrightness=clean.match(/^(?:dim (?:the )?screen|(?:lower|reduce|decrease|increase|raise|turn up|turn down) (?:the )?(?:screen |display )?brightness|brightness (?:down|up))(?: by (\d{1,3})\s*%?)?$/i);
  if (changeBrightness) {
    const delta = (/dim|lower|down|reduce|decrease/i.test(clean) ? -1 : 1)*Math.min(100,Number(changeBrightness[1]??15));
    return { id: 'brightness_control', category: 'display', title: (delta < 0 ? 'Lower' : 'Increase')+' screen brightness by '+Math.abs(delta)+'%', modify: true, confirm: false, firm: false, params: { action: 'step', delta } };
  }

  const snapMatch = clean.match(/^(?:snap\s+(?:active\s+)?(?:window\s+)?(left|right|maximize|minimize)|apply\s+(coding|study|research)\s+(?:snap\s+|window\s+|workspace\s+)?layout|(coding|study|research)\s+(?:workspace|snap)\s+layout)$/i);
  if (snapMatch) {
    const layout = (snapMatch[1] || snapMatch[2] || snapMatch[3]).toLowerCase();
    return { id: 'window_snap', category: 'display', title: `Arrange window layout (${layout})`, modify: true, confirm: false, firm: false, params: { layout } };
  }

  // 17. Saved Wi-Fi profiles list / connect
  if (/^(?:list|show)\s+(?:my\s+)?(?:saved\s+)?wi-?fi(?:\s+(?:profiles|networks))?$/i.test(clean)) {
    return { id: 'wifi_profile', category: 'network', title: 'List saved Wi-Fi networks', modify: false, confirm: false, firm: false, params: { action: 'list' } };
  }
  const wifiConn = clean.match(/^connect\s+(?:to\s+)?wi-?fi\s+(?:network\s+)?["']?([a-z0-9 ._+-]{1,64})["']?$/i);
  if (wifiConn) {
    return { id: 'wifi_profile', category: 'network', title: `Connect to Wi-Fi "${wifiConn[1].trim()}"`, modify: true, confirm: false, firm: false, params: { action: 'connect', ssid: wifiConn[1].trim() } };
  }

  // 18. Folder Tidy organizer (home-scoped, confirm-gated + Undo)
  const tidyMatch = clean.match(/^(?:tidy(?:\s+up)?|organize)\s+(?:my\s+|the\s+)?(?:folder\s+)?(.+)$/i);
  if (tidyMatch) {
    const rawDir = tidyMatch[1].trim().replace(/^["']|["']$/g, '');
    if (rawDir && !/^(?:my\s+)?(?:pc|computer|system|drive)$/i.test(rawDir)) {
      return {
        id: 'tidy_folder',
        category: 'files',
        title: `Organize files in "${path.basename(rawDir) || rawDir}"`,
        modify: true,
        confirm: true,
        firm: false,
        detail: `Groups top-level files inside your home subfolder "${rawDir}" by type (reversible via Undo).`,
        params: { rawDir }
      };
    }
  }

  // 19. Close unresponsive non-elevated apps (confirm-gated)
  if (/^(?:close|end|kill)\s+(?:all\s+)?(?:unresponsive|frozen|not\s+responding|hung)\s+apps?$/i.test(clean)) {
    return {
      id: 'close_unresponsive',
      category: 'apps',
      title: 'Close unresponsive applications',
      modify: true,
      confirm: true,
      firm: false,
      detail: 'Stops user-owned GUI windows that Windows reports as Not Responding.',
      params: {}
    };
  }

  // 20. Native Toast notification
  const toastMatch = clean.match(/^(?:send|show)\s+(?:a\s+)?(?:windows\s+)?(?:toast|notification)\s+(?:saying\s+)?["']?(.{2,140}?)["']?$/i);
  if (toastMatch) {
    return { id: 'toast_notify', category: 'notifications', title: 'Show Windows notification', modify: false, confirm: false, firm: false, params: { title: 'NEXUS', body: toastMatch[1].trim() } };
  }

  // 21. Modular Explorer, Settings/Desktop, Hardware & Imported URI playbooks
  const expMatch = matchExplorerIntent(clean);
  if (expMatch) return expMatch;

  const setMatch = matchSettingsAndDesktopIntent(clean);
  if (setMatch) return setMatch;

  const hwMatch = matchHardwareIntent(clean);
  if (hwMatch) return hwMatch;

  const offMatch = matchOfficeIntent(clean);
  if (offMatch) return offMatch;

  const commMatch = matchCommsIntent(clean);
  if (commMatch) return commMatch;

  // Imported 46-entry Windows 11 ms-settings URI catalog fallback
  const openUriAsk = clean.match(/^(?:open|show|go\s+to)\s+(?:the\s+)?(.{3,48})$/i);
  if (openUriAsk) {
    const phrase = openUriAsk[1].trim().toLowerCase();
    for (const item of loadImportedMsSettingsUris()) {
      if (item.aliases && item.aliases.some((a) => a === phrase)) {
        return { id: `uri_${item.id}`, category: 'settings_uri', title: `Open ${phrase}`, modify: false, confirm: false, firm: false, params: { uri: item.uri, label: phrase } };
      }
    }
  }

  // Imported WinUtil WinGet package name resolution ("install vlc", "install vscode", ...)
  const catPkg = clean.match(/^(install|uninstall|remove|upgrade|update)\s+([a-z0-9 .+_-]{2,40})$/i);
  if (catPkg) {
    const entry = resolveWingetPackageFromCatalog(catPkg[2]);
    if (entry) {
      const op = /^un|remove/i.test(catPkg[1]) ? 'uninstall' : /^up/i.test(catPkg[1]) ? 'upgrade' : 'install';
      return {
        id: 'winget_pkg',
        category: 'apps',
        title: `${op} ${entry.name} via winget`,
        modify: true,
        confirm: true,
        firm: op === 'uninstall',
        detail: `Runs Windows Package Manager (winget ${op} --id ${entry.wingetId}).`,
        params: { op, query: entry.wingetId, exactId: true, displayName: entry.name }
      };
    }
  }

  return null;
}

function createWorkflowRunner({ flaui = null, undoStore = null, shell = null, execFn = defaultExec, homedir = os.homedir(), pdfParseFn = null, mammothFn = null, workingMemory = null, extensionBridge = null } = {}) {
  async function execTheme(mode) {
    let res = null;
    if (flaui && typeof flaui.call === 'function' && flaui.available()) {
      res = await flaui.call(['theme', mode]);
    }
    if (!res || !res.ok) {
      const val = mode === 'light' ? '1' : '0';
      const cur = await defaultPs(
        "$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'; " +
        "$prev=(Get-ItemProperty -Path $k -Name AppsUseLightTheme -ErrorAction SilentlyContinue).AppsUseLightTheme; " +
        "New-Item -Path $k -Force | Out-Null; " +
        "Set-ItemProperty -Path $k -Name AppsUseLightTheme -Value ([int]$env:NUS_THEME) -Type DWord; " +
        "Set-ItemProperty -Path $k -Name SystemUsesLightTheme -Value ([int]$env:NUS_THEME) -Type DWord; " +
        "Write-Output $(if($prev -eq 1){'light'}else{'dark'})",
        { NUS_THEME: val }, 8000, execFn
      );
      if (!cur.ok) return { ok: false, message: 'Could not switch theme: ' + (cur.stderr || cur.error) };
      res = { ok: true, previous: cur.stdout || 'dark', mode };
    }
    if (undoStore && res.previous && res.previous !== res.mode) {
      undoStore.push({ kind: 'theme', title: `Switched to ${res.mode} theme`, previous: { mode: res.previous } });
    }
    return { ok: true, message: `Switched Windows to ${res.mode} theme.` };
  }

  async function execAudio({ action, delta = 0, volume, flow = 'render' }, allowed, remember=true) {
    if (!flaui || typeof flaui.available !== 'function' || !flaui.available()) {
      return { ok: false, message: 'Audio helper is unavailable.' };
    }
    const callAudio = async (act, vol) => {
      if (typeof flaui.request === 'function') {
        return flaui.request({ op: 'audio', action: act, volume: vol, flow });
      }
      const args = ['audio', act, act === 'set' ? String(vol) : '-1', flow];
      return flaui.call(args);
    };
    let effAction = action;
    let effVol = volume;
    if (action === 'delta') {
      const cur = await callAudio('get');
      if (!cur?.ok || !Number.isFinite(cur.volume)) return {ok:false,message:'Could not read the current volume.'};
      const curVol = cur.volume;
      effAction = 'set';
      effVol = Math.max(0, Math.min(100, curVol + Number(delta || 0)));
    }
    if (!allowed()) return {ok:false,message:'Audio change cancelled.'};
    const res = await callAudio(effAction, effVol);
    if (!res || !res.ok) return { ok: false, message: (res && res.error) || 'Could not change audio state.' };
    const check=await callAudio('get');
    if (!check?.ok || (effAction==='set'? check.volume!==effVol : check.muted!==(effAction==='mute'))) {
      return {ok:false,message:'Windows did not confirm the requested audio setting. Check the device.'};
    }
    if (undoStore && remember) {
      undoStore.push({
        kind: 'audio',
        title: `Audio ${effAction}`,
        previous: { volume: res.previousVolume, muted: res.previousMuted, flow }
      });
    }
    const what = flow === 'capture' ? 'Microphone' : 'Volume';
    if (effAction === 'set') return { ok: true, message: what+' set to '+check.volume+'%.' };
    return { ok: true, message: what+(check.muted?' muted':' unmuted')+' ('+check.volume+'%).' };
  }

  async function runWorkflow(match,allowed=()=>true) {
    if (!match) return null;
    const p = match.params || {};

    if (match.id === 'undo_last') {
      const item = undoStore ? undoStore.pop() : null;
      if (!item) return { ok: true, message: 'Nothing recent to undo.' };
      if (item.kind === 'theme' && item.previous && item.previous.mode) {
        const prevRes = await execTheme(item.previous.mode);
        // Remove the auto-pushed inverse entry from undo stack so undo does not push twice
        if (undoStore) undoStore.pop();
        return prevRes.ok ? { ok: true, message: `Undid "${item.title}": restored ${item.previous.mode} theme.` } : prevRes;
      }
      if (item.kind === 'audio' && item.previous) {
        const {volume,muted,flow}=item.previous;
        if (!Number.isFinite(volume) || typeof muted!=='boolean') return {ok:false,message:'Previous audio state is unavailable.'};
        const volumeResult=await execAudio({action:'set',volume,flow},allowed,false);
        if (!volumeResult.ok) return volumeResult;
        return execAudio({action:muted?'mute':'unmute',flow},allowed,false);
      }
      if (item.kind === 'power_plan' && item.previous && item.previous.guid) {
        await execFn('powercfg', ['/setactive', item.previous.guid]);
        return { ok: true, message: `Restored previous power plan (${item.previous.label || item.previous.guid}).` };
      }
      if (item.kind === 'archive' && item.createdPath && fs.existsSync(item.createdPath)) {
        fs.rmSync(item.createdPath, { recursive: true, force: true });
        return { ok: true, message: `Removed created archive/output: ${path.basename(item.createdPath)}.` };
      }
      if (item.kind === 'audio_switch' && item.previous && item.previous.id) {
        let res = null;
        const flow = item.previous.flow || 'render';
        if (flaui && typeof flaui.request === 'function' && flaui.available()) {
          res = await flaui.request({ op: 'audio-devices', action: 'switch', flow, target: item.previous.id });
        } else if (flaui && typeof flaui.call === 'function' && flaui.available()) {
          res = await flaui.call(['audio-devices', 'switch', flow, item.previous.id]);
        }
        return res && res.ok
          ? { ok: true, message: `Undid "${item.title}": restored ${item.previous.name || item.previous.id}.` }
          : { ok: false, message: (res && res.error) || 'Could not restore previous audio device.' };
      }
      if (item.kind === 'schedule_task' && item.taskName) {
        let res = null;
        if (flaui && typeof flaui.request === 'function' && flaui.available()) {
          res = await flaui.request({ op: 'schedule', action: 'delete', name: item.taskName });
        } else if (flaui && typeof flaui.call === 'function' && flaui.available()) {
          res = await flaui.call(['schedule', 'delete', item.taskName]);
        }
        return res && res.ok
          ? { ok: true, message: `Removed scheduled task "${item.taskName}".` }
          : { ok: false, message: (res && res.error) || 'Could not delete scheduled task.' };
      }
      if (item.kind === 'batch_rename' && Array.isArray(item.renames)) {
        let reverted = 0;
        for (const r of item.renames.slice().reverse()) {
          try {
            if (r && r.to && r.from && fs.existsSync(r.to) && !fs.existsSync(r.from)) {
              fs.renameSync(r.to, r.from);
              reverted += 1;
            }
          } catch (_) {}
        }
        return { ok: reverted > 0, message: `Reverted ${reverted} renamed file${reverted === 1 ? '' : 's'}.` };
      }
      if (item.kind === 'tidy_folder' && Array.isArray(item.moves)) {
        let reverted = 0;
        for (const m of item.moves.slice().reverse()) {
          try {
            if (m && m.to && m.from && fs.existsSync(m.to) && !fs.existsSync(m.from)) {
              fs.renameSync(m.to, m.from);
              reverted += 1;
            }
          } catch (_) {}
        }
        return { ok: reverted > 0, message: `Restored ${reverted} moved file${reverted === 1 ? '' : 's'} to original locations.` };
      }
      if (item.kind === 'brightness' && item.previous != null) {
        return runWorkflow({id:'brightness_control',params:{action:'set',level:item.previous,device:item.device},_skipUndo:true},allowed);
      }
      if (item.kind === 'night_light' && item.previousMode) {
        return await runWorkflow({ id: 'night_light', params: { mode: item.previousMode }, _skipUndo: true });
      }
      return { ok: false, message: `This workflow (${item.title}) cannot be automatically reversed.` };
    }

    if (match.id === 'set_theme') return execTheme(p.mode);
    if (match.id === 'audio_control') return execAudio(p,allowed);

    if (match.category === 'settings_uri') {
      if (shell && typeof shell.openExternal === 'function') {
        await shell.openExternal(p.uri);
        return { ok: true, message: `Opened ${p.label}.` };
      }
      return { ok: false, message: 'Cannot open Windows Settings URI.' };
    }

    if (match.id === 'network_status' || match.id === 'network_repair') {
      if (p.repair) {
        const dns = await execFn('ipconfig', ['/flushdns']);
        const ping = await defaultPs(
          "$r = Test-Connection -ComputerName 1.1.1.1 -Count 1 -Quiet -ErrorAction SilentlyContinue; " +
          "$net = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Select-Object -First 1 Name,IPv4Connectivity; " +
          "@{ ping=$r; profile=$net } | ConvertTo-Json -Compress",
          {}, 8000, execFn
        );
        let parsed = {};
        try { parsed = JSON.parse(ping.stdout || '{}'); } catch (_) {}
        const status = parsed.ping ? 'Internet reachable' : 'No external ping response';
        const profName = parsed.profile && parsed.profile.Name ? ` on ${parsed.profile.Name}` : '';
        return { ok: dns.ok, message: `DNS cache flushed. ${status}${profName}.` };
      }
      const st = await defaultPs(
        "Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 3 Name,LinkSpeed | ConvertTo-Json -Compress",
        {}, 6000, execFn
      );
      let adapters = [];
      try { const j = JSON.parse(st.stdout || '[]'); adapters = Array.isArray(j) ? j : [j]; } catch (_) {}
      if (!adapters.length) return { ok: true, message: 'No active network adapter is currently connected.' };
      return { ok: true, message: 'Connected: ' + adapters.map((a) => `${a.Name} (${a.LinkSpeed})`).join(', ') + '.' };
    }

    if (match.id === 'set_power_plan') {
      const target = POWER_SCHEMES[p.plan] || POWER_SCHEMES.balanced;
      const cur = await execFn('powercfg', ['/getactivescheme']);
      const curMatch = String(cur.stdout || '').match(/([0-9a-f-]{36})\s+\(([^)]+)\)/i);
      const setRes = await execFn('powercfg', ['/setactive', target.guid]);
      if (!setRes.ok) return { ok: false, message: 'Could not switch power plan: ' + (setRes.stderr || setRes.error) };
      if (undoStore && curMatch) {
        undoStore.push({ kind: 'power_plan', title: `Switched to ${target.label}`, previous: { guid: curMatch[1], label: curMatch[2] } });
      }
      return { ok: true, message: `Power plan switched to ${target.label}.` };
    }

    if (match.id === 'power_action') {
      if (p.action === 'lock') {
        const res = await execFn('rundll32.exe', ['user32.dll,LockWorkStation']);
        return { ok: res.ok, message: res.ok ? 'Workstation locked.' : 'Failed to lock workstation.' };
      }
      if (p.action === 'sleep') {
        const res = await defaultPs('Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false)', {}, 5000, execFn);
        return { ok: res.ok, message: res.ok ? 'Putting PC to sleep.' : 'Failed to enter sleep mode.' };
      }
      if (p.action === 'restart') {
        const res = await execFn('shutdown.exe', ['/r', '/t', '5', '/c', 'NEXUS requested restart']);
        return { ok: res.ok, message: res.ok ? 'Restarting PC in 5 seconds.' : 'Failed to schedule restart.' };
      }
      if (p.action === 'shutdown') {
        const res = await execFn('shutdown.exe', ['/s', '/t', '5', '/c', 'NEXUS requested shutdown']);
        return { ok: res.ok, message: res.ok ? 'Shutting down PC in 5 seconds.' : 'Failed to schedule shutdown.' };
      }
    }

    if (match.id === 'battery_health') {
      const b = await defaultPs(
        "$bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus,EstimatedRunTime; " +
        "if (-not $bat) { 'NO_BATTERY' } else { @{ pct=[int]$bat.EstimatedChargeRemaining; status=$bat.BatteryStatus } | ConvertTo-Json -Compress }",
        {}, 6000, execFn
      );
      if (b.stdout === 'NO_BATTERY') {
        const suffix = p.threshold != null ? ` (Battery Saver threshold ${p.threshold}% not applicable on desktop/AC PC).` : ' (desktop or AC-only PC).';
        return { ok: true, message: 'No battery detected' + suffix };
      }
      try {
        const info = JSON.parse(b.stdout || '{}');
        if (info.pct != null) {
          const st = info.status === 2 ? 'Plugged in' : 'On battery';
          const cond = p.threshold != null ? (info.pct < p.threshold ? ` — below ${p.threshold}% threshold` : ` — above ${p.threshold}%, Battery Saver not needed`) : '';
          return { ok: true, message: `Charge: ${info.pct}%, Status: ${st}${cond}.` };
        }
      } catch (_) {}
      return { ok: Boolean(b.stdout), message: b.stdout || 'Could not read battery status.' };
    }

    if (match.id === 'startup_apps') {
      const r = await defaultPs(
        "Get-CimInstance Win32_StartupCommand -ErrorAction SilentlyContinue | Select-Object -First 8 Name | ForEach-Object { $_.Name }",
        {}, 6000, execFn
      );
      const list = (r.stdout || '').split(/\r?\n/).filter(Boolean);
      return { ok: true, message: list.length ? 'Startup apps: ' + list.join(', ') + '.' : 'No user startup apps found.' };
    }

    if (match.id === 'hardware_status') {
      let gpuLine = '';
      if (flaui && flaui.available()) {
        const g = typeof flaui.request === 'function' ? await flaui.request({ op: 'gpu' }) : await flaui.call(['gpu']);
        if (g && g.ok && Array.isArray(g.liveNvidia) && g.liveNvidia.length) {
          gpuLine = g.liveNvidia.map((nv) => `${nv.name} (${nv.tempC} C, ${nv.utilizationPct}% load, ${nv.memUsedMB}/${nv.memTotalMB} MB VRAM)`).join(', ');
        } else if (g && g.ok && Array.isArray(g.gpus) && g.gpus.length) {
          gpuLine = g.gpus.map((x) => `${x.name} (${Math.round(x.dedicatedVramMB / 1024 * 10) / 10} GB)`).join(', ');
        }
      }
      const sys = await defaultPs(
        "$os=Get-CimInstance Win32_OperatingSystem; $cpu=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; " +
        "$tz=Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1 CurrentTemperature; " +
        "$tempStr=if($tz -and $tz.CurrentTemperature){' · Temp: ' + [math]::Round(($tz.CurrentTemperature - 2732)/10, 1) + ' C'}else{''}; " +
        "\"CPU: $([int]$cpu)% · Free RAM: $([math]::Round($os.FreePhysicalMemory/1MB,1))/$([math]::Round($os.TotalVisibleMemorySize/1MB,1)) GB$tempStr\"",
        {}, 6000, execFn
      );
      const parts = [sys.stdout, gpuLine ? 'GPU: ' + gpuLine : ''].filter(Boolean);
      return { ok: true, message: parts.join(' · ') || 'Hardware status unavailable.' };
    }

    if (match.id === 'cleanup_files') {
      if (p.target === 'recycle') {
        const r = await defaultPs('Clear-RecycleBin -Force -ErrorAction SilentlyContinue; "Recycle Bin cleared."', {}, 15000, execFn);
        return { ok: r.ok, message: r.stdout || 'Recycle Bin cleared.' };
      }
      const r = await defaultPs(
        "$before = (Get-ChildItem -Path $env:TEMP -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum; " +
        "Get-ChildItem -Path $env:TEMP -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue; " +
        "$after = (Get-ChildItem -Path $env:TEMP -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum; " +
        "$freedMB = [math]::Round([math]::Max(0, ($before - $after)) / 1MB, 1); " +
        "\"Temp cleaned (freed $freedMB MB).\"",
        {}, 20000, execFn
      );
      return { ok: true, message: r.stdout || 'Temporary files cleaned.' };
    }

    if (match.id === 'winget_pkg') {
      const checkWg = await execFn('winget', ['--version'], { timeout: 4000 });
      if (!checkWg.ok) return { ok: false, message: 'Windows Package Manager (winget) is not installed on this PC.' };
      let q = p.query;
      let resolvedEntry = p.exactId ? { wingetId: q, name: p.displayName || q } : resolveWingetPackageFromCatalog(q);
      if (resolvedEntry && resolvedEntry.wingetId) q = resolvedEntry.wingetId;
      if (p.op === 'search') {
        const res = await execFn('winget', ['search', '--accept-source-agreements', '-n', '5', p.query], { timeout: 15000 });
        const lines = (res.stdout || '').split(/\r?\n/).filter((l) => l.trim()).slice(-6);
        return { ok: res.ok, message: lines.length ? lines.join('\n') : `No winget packages matched "${p.query}".` };
      }
      if (p.op === 'upgrade' && p.all) {
        const res = await execFn('winget', ['upgrade', '--all', '--accept-source-agreements', '--accept-package-agreements'], { timeout: 60000 });
        return { ok: res.ok, message: res.ok ? 'Apps upgraded via winget.' : 'winget upgrade failed: ' + (res.stderr || res.error).slice(0, 140) };
      }
      const args = [p.op, q, '--accept-source-agreements'];
      if (p.op !== 'uninstall') args.push('--accept-package-agreements');
      if (CLEAN_ID.test(q) && q.includes('.')) args.splice(1, 0, '--id', '--exact');
      const res = await execFn('winget', args, { timeout: 60000 });
      return { ok: res.ok, message: res.ok ? `winget ${p.op} completed for ${resolvedEntry ? resolvedEntry.name : q}.` : `winget ${p.op} failed: ${(res.stderr || res.stdout || res.error).slice(0, 160)}` };
    }

    if (match.id === 'defender_scan') {
      const r = await defaultPs('Start-MpScan -ScanType QuickScan; "Windows Defender quick scan finished."', {}, 120000, execFn);
      return { ok: r.ok, message: r.ok ? (r.stdout || 'Defender quick scan finished.') : 'Defender scan could not start without Admin permission.' };
    }

    if (match.id === 'archive_op') {
      const target = safeHomePath(p.rawPath, homedir);
      if (!target || !fs.existsSync(target)) return { ok: false, message: 'Path not found inside your home folder.' };
      if (p.op === 'zip') {
        const outZip = target + '.zip';
        const r = await defaultPs('Compress-Archive -LiteralPath $env:NUS_ARC_SRC -DestinationPath $env:NUS_ARC_DST -Force', { NUS_ARC_SRC: target, NUS_ARC_DST: outZip }, 30000, execFn);
        if (!r.ok) return { ok: false, message: 'Could not compress archive: ' + (r.stderr || r.error) };
        if (undoStore) undoStore.push({ kind: 'archive', title: 'Created zip', createdPath: outZip });
        return { ok: true, message: `Compressed into ${path.basename(outZip)}.` };
      }
      let outDir = path.join(path.dirname(target), path.basename(target, '.zip'));
      if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) {
        outDir = `${outDir}_extracted`;
      }
      const r = await defaultPs('Expand-Archive -LiteralPath $env:NUS_ARC_SRC -DestinationPath $env:NUS_ARC_DST -Force', { NUS_ARC_SRC: target, NUS_ARC_DST: outDir }, 30000, execFn);
      if (!r.ok) return { ok: false, message: 'Could not extract archive: ' + (r.stderr || r.error) };
      if (undoStore) undoStore.push({ kind: 'archive', title: 'Extracted archive', createdPath: outDir });
      return { ok: true, message: `Extracted into ${path.basename(outDir)}.` };
    }

    if (match.id === 'audio_switch') {
      if (!flaui || !flaui.available()) return { ok: false, message: 'Audio helper is unavailable.' };
      const flow = p.flow || 'render';
      const opPayload = { op: 'audio-devices', action: p.action || 'list', flow, target: p.target || null };
      const res = typeof flaui.request === 'function'
        ? await flaui.request(opPayload)
        : await flaui.call(p.action === 'switch' ? ['audio-devices', 'switch', flow, p.target || ''] : ['audio-devices', 'list', flow]);
      if (!res || !res.ok) return { ok: false, message: (res && res.error) || 'Could not query audio devices.' };
      if (p.action === 'switch') {
        if (undoStore && res.previousId) {
          undoStore.push({ kind: 'audio_switch', title: `Switched ${flow === 'capture' ? 'mic' : 'audio'} to ${res.currentName}`, previous: { id: res.previousId, name: res.previousName, flow } });
        }
        return { ok: true, message: `Switched ${flow === 'capture' ? 'microphone' : 'audio output'} to ${res.currentName}.` };
      }
      const devs = Array.isArray(res.devices) ? res.devices : [];
      if (!devs.length) return { ok: true, message: `No active ${flow === 'capture' ? 'microphones' : 'audio output devices'} found.` };
      return { ok: true, message: devs.map((d) => `${d.isDefault ? '[Default] ' : ''}${d.name}`).join(', ') };
    }

    if (match.id === 'display_mode') {
      const modeMap = { extend: '/extend', clone: '/clone', external: '/external', internal: '/internal' };
      const flag = modeMap[p.mode];
      if (!flag) return { ok: false, message: 'Unknown display mode.' };
      const res = await execFn('DisplaySwitch.exe', [flag]);
      return res.ok ? { ok: true, message: `Display mode switched (${p.mode}).` } : { ok: false, message: 'Could not switch display mode: ' + (res.stderr || res.error) };
    }

    if (match.id === 'schedule_task') {
      if (!flaui || !flaui.available()) return { ok: false, message: 'Windows Task Scheduler helper is unavailable.' };
      const opPayload = Object.assign({ op: 'schedule' }, p);
      const res = typeof flaui.request === 'function'
        ? await flaui.request(opPayload)
        : await flaui.call(['schedule', p.action || 'list', p.name || '', p.command || '']);
      if (!res || !res.ok) return { ok: false, message: (res && res.error) || 'Scheduled task operation failed.' };
      if (p.action === 'create') {
        if (undoStore) undoStore.push({ kind: 'schedule_task', title: `Scheduled "${res.created}"`, taskName: res.created });
        return { ok: true, message: `Scheduled ${res.frequency} task "${res.created}" (${res.startBoundary}).` };
      }
      if (p.action === 'delete') return { ok: true, message: `Deleted scheduled task "${res.deleted}".` };
      const list = Array.isArray(res.tasks) ? res.tasks : [];
      return { ok: true, message: list.length ? 'NEXUS tasks: ' + list.map((t) => `${t.name}${t.enabled ? '' : ' (paused)'}`).join(', ') : 'No scheduled tasks in \\NEXUS.' };
    }

    if (match.id === 'restore_point') {
      const res = await defaultPs('Checkpoint-Computer -Description $env:NUS_RP_DESC -RestorePointType MODIFY_SETTINGS; "Restore point created."', { NUS_RP_DESC: p.description || 'NEXUS Restore Point' }, 60000, execFn);
      return res.ok
        ? { ok: true, message: res.stdout || 'System Restore point created.' }
        : { ok: false, message: 'Could not create Restore Point (requires Administrator / System Protection enabled): ' + (res.stderr || res.error).slice(0, 160) };
    }

    if (match.id === 'batch_rename') {
      const dir = safeHomePath(p.rawDir, homedir);
      if (!dir || dir === path.resolve(homedir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return { ok: false, message: 'Folder must be a subfolder inside your home directory.' };
      }
      const badSep = (s) => !s || /[\\/]/.test(s);
      if (p.mode === 'replace' && (badSep(p.find) || /[\\/]/.test(p.replace || ''))) {
        return { ok: false, message: 'Invalid filename pattern.' };
      }
      if (p.mode === 'prefix' && badSep(p.prefix)) {
        return { ok: false, message: 'Invalid prefix pattern.' };
      }
      const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && !d.name.startsWith('.'));
      const planned = [];
      for (const d of entries) {
        const nextName = p.mode === 'prefix' ? (p.prefix + d.name) : d.name.split(p.find).join(p.replace || '');
        if (!nextName || nextName === d.name || /[\\/]/.test(nextName)) continue;
        const from = path.join(dir, d.name);
        const to = path.join(dir, nextName);
        if (!fs.existsSync(to)) planned.push({ from, to });
      }
      if (!planned.length) return { ok: true, message: 'No matching files needed renaming.' };
      const renames = [];
      for (const item of planned) {
        if (!fs.existsSync(item.to)) {
          fs.renameSync(item.from, item.to);
          renames.push(item);
        }
      }
      if (undoStore && renames.length) {
        undoStore.push({ kind: 'batch_rename', title: `Renamed ${renames.length} file(s)`, renames });
      }
      return { ok: true, message: `Renamed ${renames.length} file${renames.length === 1 ? '' : 's'} in ${path.basename(dir)}.` };
    }

    if (match.id === 'read_pdf') {
      const target = safeHomePath(p.rawPath, homedir);
      if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { ok: false, message: 'PDF file not found inside your home folder.' };
      }
      try {
        const parsePdf = pdfParseFn || require('pdf-parse');
        const buf = fs.readFileSync(target);
        const parsed = await parsePdf(buf);
        const text = String(parsed && parsed.text ? parsed.text : '').replace(/\s+\n/g, '\n').trim();
        if (!text) return { ok: true, message: `${path.basename(target)} (${parsed?.numpages || '?'} pages) has no extractable text.` };
        const preview = text.length > 2400 ? text.slice(0, 2400) + '…' : text;
        return { ok: true, message: `${path.basename(target)} (${parsed?.numpages || '?'} pages):\n${preview}` };
      } catch (e) {
        return { ok: false, message: 'Could not read PDF: ' + (e && e.message ? e.message : String(e)) };
      }
    }

    if (match.id === 'read_docx') {
      const target = safeHomePath(p.rawPath, homedir);
      if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { ok: false, message: 'DOCX file not found inside your home folder.' };
      }
      try {
        const mammoth = mammothFn || require('mammoth');
        const extracted = await mammoth.extractRawText({ path: target });
        const text = String(extracted && extracted.value ? extracted.value : '').replace(/\s+\n/g, '\n').trim();
        if (!text) return { ok: true, message: `${path.basename(target)} contains no readable text.` };
        const preview = text.length > 2400 ? text.slice(0, 2400) + '…' : text;
        return { ok: true, message: `${path.basename(target)}:\n${preview}` };
      } catch (e) {
        return { ok: false, message: 'Could not read DOCX: ' + (e && e.message ? e.message : String(e)) };
      }
    }

    if (match.id === 'night_light') {
      const res = await defaultPs(
        "$path='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\default$windows.data.bluelightreduction.bluelightreductionstate\\windows.data.bluelightreduction.bluelightreductionstate'; " +
        "$item = Get-ItemProperty -Path $path -Name Data -ErrorAction SilentlyContinue; " +
        "if (-not $item -or -not $item.Data -or $item.Data.Length -lt 25) { 'UNAVAILABLE'; exit 0 } " +
        "$data = [byte[]]$item.Data; $wasOn = ($data[18] -eq 0x15); " +
        "$wantOn = if ($env:NUS_NL_MODE -eq 'on') { $true } elseif ($env:NUS_NL_MODE -eq 'off') { $false } else { -not $wasOn }; " +
        "if ($wantOn) { $data[18]=0x15; if ($data.Length -gt 24) { $data[23]=0x10; $data[24]=0x00 } } else { $data[18]=0x13 } " +
        "Set-ItemProperty -Path $path -Name Data -Value $data; " +
        "@{ prev=$(if($wasOn){'on'}else{'off'}); now=$(if($wantOn){'on'}else{'off'}) } | ConvertTo-Json -Compress",
        { NUS_NL_MODE: p.mode || 'toggle' }, 6000, execFn
      );
      if (res.stdout && res.stdout !== 'UNAVAILABLE') {
        try {
          const j = JSON.parse(res.stdout);
          if (undoStore && !match._skipUndo && j.prev && j.prev !== j.now) {
            undoStore.push({ kind: 'night_light', title: `Night Light ${j.now}`, previousMode: j.prev });
          }
          return { ok: true, message: `Night Light turned ${j.now}.` };
        } catch (_) {}
      }
      if (shell && typeof shell.openExternal === 'function') {
        await shell.openExternal('ms-settings:nightlight');
        return { ok: true, message: 'Opened Night Light settings.' };
      }
      return { ok: false, message: 'Night Light control unavailable on this PC.' };
    }

    if (match.id === 'brightness_control') {
      const fail=message=>({ok:false,message});
      const panel=await defaultPs(
        "$ErrorActionPreference='Stop'; $p=@(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Where-Object Active); "+
        "if (!$p.Count) { 'UNSUPPORTED'; exit 0 }; if ($p.Count -ne 1) { throw 'Multiple displays' }; "+
        "@{ level=[int]$p[0].CurrentBrightness; name=$p[0].InstanceName } | ConvertTo-Json -Compress",
        {},6000,execFn);
      if (!panel.ok || !panel.stdout) return fail('Could not identify the display.');
      const external=panel.stdout==='UNSUPPORTED';
      const readExternal=async()=>{
        if (!flaui?.available() || !flaui.request) return null;
        const r=await flaui.request({op:'display.brightness',action:'get'});
        if (!r?.ok || r.monitors?.length!==1) return null;
        return {name:r.monitors[0].monitor,level:r.monitors[0].percent};
      };
      let before;
      try { before=external?await readExternal():JSON.parse(panel.stdout); } catch { return fail('Could not read the current brightness.'); }
      if (!Number.isFinite(before?.level) || !before.name) return fail('Brightness needs one supported laptop panel or a single DDC/CI display.');
      const device=(external?'ddc:':'panel:')+before.name;
      if (p.device && p.device!==device) return fail('The display changed.');
      const goal=Math.max(match._skipUndo?0:5,Math.min(100,p.action==='step'?before.level+p.delta:p.level));
      if (!allowed() || !Number.isInteger(goal)) return fail('Brightness change cancelled.');
      let actual;
      if (external) {
        const changed=await flaui.request({op:'display.brightness',action:'set',level:goal});
        if (!changed?.ok) return fail('Monitor did not accept the brightness change.');
        const check=await readExternal();
        if (check?.name===before.name) actual=check.level;
      } else {
        const res=await defaultPs(
          "$ErrorActionPreference='Stop'; $m=@(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods | Where-Object { $_.InstanceName -eq $env:NUS_PANEL }); "+
          "if ($m.Count -ne 1) { throw 'Display changed' }; $null=$m[0].WmiSetBrightness(1,[byte]$env:NUS_BRI); "+
          "for($i=0;$i -lt 6;$i++){ Start-Sleep -Milliseconds 220; $c=Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Where-Object { $_.InstanceName -eq $env:NUS_PANEL }; if ($c.CurrentBrightness -eq [int]$env:NUS_BRI){ break } }; "+
          "if ($null -ne $c.CurrentBrightness) { [int]$c.CurrentBrightness }",
          {NUS_BRI:String(goal),NUS_PANEL:before.name},7000,execFn);
        if (res.ok && /^\d+$/.test(res.stdout)) actual=Number(res.stdout);
      }
      if (actual!==goal) return fail('Could not verify '+goal+'% brightness.'+(actual==null?'':' Windows reports '+actual+'%.'));
      if (undoStore && !match._skipUndo && before.level!==actual) undoStore.push({kind:'brightness',title:'Brightness '+actual+'%',previous:before.level,device});
      return {ok:true,message:'Screen brightness set to '+actual+'%.'};
    }

    if (match.id === 'window_snap') {
      if (flaui && typeof flaui.request === 'function' && flaui.available()) {
        const r = await flaui.request({ op: 'win.snap', layout: p.layout || 'left' });
        if (r && r.ok) return { ok: true, message: `Applied window layout: ${p.layout} (${r.count || 1} window${r.count === 1 ? '' : 's'}).` };
        if (r && r.error) return { ok: false, message: r.error };
      }
      return { ok: false, message: 'Window snap sidecar unavailable.' };
    }

    if (match.id === 'wifi_profile') {
      if (p.action === 'list') {
        const r = await execFn('netsh', ['wlan', 'show', 'profiles'], { timeout: 6000 });
        const profiles = String(r.stdout || '').split(/\r?\n/).map((l) => l.match(/All User Profile\s*:\s*(.+)$/i)?.[1]?.trim()).filter(Boolean);
        return { ok: r.ok, message: profiles.length ? 'Saved Wi-Fi profiles: ' + profiles.join(', ') + '.' : 'No saved Wi-Fi profiles found (or no Wi-Fi adapter).' };
      }
      const ssid = String(p.ssid || '').replace(/["`$&|;<>]/g, '').trim();
      if (!ssid) return { ok: false, message: 'Invalid Wi-Fi SSID.' };
      const r = await execFn('netsh', ['wlan', 'connect', `name=${ssid}`], { timeout: 10000 });
      return r.ok ? { ok: true, message: `Connecting to Wi-Fi "${ssid}".` } : { ok: false, message: 'Could not connect to Wi-Fi: ' + (r.stdout || r.stderr || r.error).slice(0, 140) };
    }

    if (match.id === 'tidy_folder') {
      const dir = safeHomePath(p.rawDir, homedir);
      if (!dir || dir === path.resolve(homedir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        return { ok: false, message: 'Folder must be a subfolder inside your home directory.' };
      }
      const files = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && !d.name.startsWith('.') && !/^desktop\.ini$/i.test(d.name));
      if (!files.length) return { ok: true, message: `Nothing to organize in ${path.basename(dir)}.` };
      const moves = [];
      for (const f of files) {
        const cat = tidyCategoryForExt(path.extname(f.name));
        const catDir = path.join(dir, cat);
        fs.mkdirSync(catDir, { recursive: true });
        const from = path.join(dir, f.name);
        const to = path.join(catDir, f.name);
        if (!fs.existsSync(to)) {
          fs.renameSync(from, to);
          moves.push({ from, to });
        }
      }
      if (undoStore && moves.length) {
        undoStore.push({ kind: 'tidy_folder', title: `Organized ${moves.length} files in ${path.basename(dir)}`, moves });
      }
      return { ok: true, message: `Organized ${moves.length} file${moves.length === 1 ? '' : 's'} inside ${path.basename(dir)}.` };
    }

    if (match.id === 'close_unresponsive') {
      const r = await defaultPs(
        "$hung = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and -not $_.Responding -and $_.ProcessName -notin @('explorer','dwm','SearchHost') }; " +
        "if (-not $hung) { 'NONE'; exit 0 } " +
        "$names = @(); foreach($p in $hung) { try { $p.CloseMainWindow() | Out-Null; if (-not $p.WaitForExit(1500)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }; $names += $p.ProcessName } catch {} } " +
        "($names -join ', ')",
        {}, 10000, execFn
      );
      if (r.stdout === 'NONE') return { ok: true, message: 'No unresponsive apps detected.' };
      return { ok: r.ok, message: r.stdout ? `Closed unresponsive apps: ${r.stdout}.` : 'Checked unresponsive applications.' };
    }

    if (match.id === 'toast_notify') {
      const r = await defaultPs(
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; " +
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null; " +
        "$t = [System.Security.SecurityElement]::Escape($env:NUS_TOAST_TITLE); " +
        "$b = [System.Security.SecurityElement]::Escape($env:NUS_TOAST_BODY); " +
        "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument; $xml.LoadXml(\"<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual></toast>\"); " +
        "$toast = New-Object Windows.UI.Notifications.ToastNotification $xml; " +
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('NEXUS').Show($toast); 'OK'",
        { NUS_TOAST_TITLE: p.title || 'NEXUS', NUS_TOAST_BODY: p.body || 'Notification' }, 6000, execFn
      );
      return r.ok ? { ok: true, message: `Notification shown: "${p.body}".` } : { ok: false, message: 'Could not display Windows notification.' };
    }

    const wfCtx = { homedir, shell, safeHomePath, defaultPs, execFn, flaui, workingMemory, extensionBridge };
    const expRes = await runExplorerWorkflow(match, wfCtx);
    if (expRes) return expRes;

    const setRes = await runSettingsAndDesktopWorkflow(match, wfCtx);
    if (setRes) return setRes;

    const hwRes = await runHardwareWorkflow(match, wfCtx);
    if (hwRes) return hwRes;

    const offRes = await runOfficeWorkflow(match, wfCtx);
    if (offRes) return offRes;

    const commRes = await runCommsWorkflow(match, wfCtx);
    if (commRes) return commRes;

    return null;
  }

  const semanticRouter = createSemanticRouter();
  async function matchWorkflowAsync(text) {
    return semanticRouter.routeSemantic(text, { matchDeterministic: matchWorkflow });
  }

  async function explorerFolder(hwnd) {
    const n = Number(hwnd);
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    const res = await defaultPs(
      "$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " +
      "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; public static class NexusExpChk { [DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr h); [DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n); public static string Cls(IntPtr h) { var sb=new StringBuilder(256); GetClassNameW(h, sb, 256); return sb.ToString(); } }'; " +
      "$h=[IntPtr][int64]$env:NEXUS_FOLDER_HWND; " +
      "if (-not [NexusExpChk]::IsWindow($h)) { exit 0 }; " +
      "$cls=[NexusExpChk]::Cls($h); " +
      "if ($cls -notin @('CabinetWClass','ExploreWClass')) { exit 0 }; " +
      "$s=New-Object -ComObject Shell.Application; " +
      "$dirs=@($s.Windows() | Where-Object { $_.FullName -like '*explorer.exe' -and [long]$_.HWND -eq [long]$env:NEXUS_FOLDER_HWND } | ForEach-Object { $_.Document.Folder.Self.Path } | Select-Object -Unique); " +
      "if ($dirs.Count -eq 1) { Write-Output $dirs[0] }",
      { NEXUS_FOLDER_HWND: String(n) }, 4000, execFn);
    const out = res.ok ? String(res.stdout || '').trim() : '';
    return out && path.isAbsolute(out) ? out : null;
  }
  async function explorerSelection(hwnd) {
    if (!Number.isSafeInteger(Number(hwnd)) || Number(hwnd)<=0) return null;
    const r=await defaultPs(
      "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "+
      "$s=New-Object -ComObject Shell.Application; "+
      "$w=@($s.Windows() | Where-Object { $_.FullName -like '*explorer.exe' -and [long]$_.HWND -eq [long]$env:NX_HWND }); "+
      "if ($w.Count -ne 1) {exit 1}; $d=$w[0].Document; "+
      "@{folder=$d.Folder.Self.Path; items=@($d.SelectedItems() | ForEach-Object {$_.Path})} | ConvertTo-Json -Compress",
      {NX_HWND:String(hwnd)},5000,execFn);
    return r.ok ? JSON.parse(r.stdout) : null;
  }
  async function moveExclusive(src,dst) {
    // fs.rename may replace an existing destination on Windows.
    if (path.parse(src).root.toLowerCase()!==path.parse(dst).root.toLowerCase()) throw Error('Move requires the same drive.');
    const r=await defaultPs("$ErrorActionPreference='Stop'; if ([IO.Directory]::Exists($env:NX_SOURCE)) { [IO.Directory]::Move($env:NX_SOURCE,$env:NX_TARGET) } else { [IO.File]::Move($env:NX_SOURCE,$env:NX_TARGET) }",
      {NX_SOURCE:src,NX_TARGET:dst},15000,execFn);
    if (!r.ok) throw Error('Move failed. Check permissions, name conflicts and drive boundaries.');
  }
  return { explorerFolder, explorerSelection, moveExclusive, matchWorkflow, matchWorkflowAsync, runWorkflow, initSemantic: () => semanticRouter.init() };
}

module.exports = { PLAYBOOK_SPECS, matchWorkflow, createWorkflowRunner, createSemanticRouter, POWER_SCHEMES, SETTINGS_URI_TEMPLATES };
