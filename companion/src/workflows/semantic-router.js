'use strict';

/**
 * Local Semantic + Lexical Hybrid Intent Router (Stage 3)
 *
 * Uses NEXUS's bundled offline all-MiniLM-L6-v2 ONNX embedder (`recall/embed.js`)
 * to classify paraphrased & voice-transcribed requests into deterministic playbooks
 * in ~5-15 ms without needing cloud API keys or waking the 4B/7B VLM unnecessarily.
 */

const { createEmbedder, dot } = require('../recall/embed');
const { resolveWingetPackageFromCatalog } = require('./hardware-workflows');

// Common Whisper STT phonetic slips mapped cleanly before intent matching.
const WHISPER_FIXES = [
  [/\b(light|dark|night)\s+team\b/gi, '$1 theme'],
  [/\bnord\s*pad\b/gi, 'notepad'],
  [/\bnote\s+path\b/gi, 'notepad'],
  [/\bwhy\s+fi\b/gi, 'wifi'],
  [/\bblue\s+tooth\b/gi, 'bluetooth'],
  [/\bclip\s+board\b/gi, 'clipboard'],
  [/\bvirtual\s+desk\s*top\b/gi, 'virtual desktop'],
  [/\brecycle\s+been\b/gi, 'recycle bin'],
  [/\bcheck\s+cpu\s+and\s+gpu\s+status\b/gi, 'check cpu and gpu status'],
  [/\bmagnify\s*her\b/gi, 'magnifier'],
  [/\bv\s*s\s*code\b/gi, 'vscode']
];

function normalizeSpokenQuery(text) {
  let out = String(text || '').trim().replace(/\s+/g, ' ');
  for (const [re, rep] of WHISPER_FIXES) out = out.replace(re, rep);
  return out;
}

// Prototype utterances keyed to deterministic workflow definitions.
const INTENT_PROTOTYPES = [
  { id: 'set_theme_dark', phrase: 'switch windows to dark mode enable dark theme', build: () => ({ id: 'set_theme', category: 'appearance', title: 'Switch Windows to dark theme', modify: true, confirm: false, firm: false, params: { mode: 'dark' } }) },
  { id: 'set_theme_light', phrase: 'switch windows to light mode enable light theme', build: () => ({ id: 'set_theme', category: 'appearance', title: 'Switch Windows to light theme', modify: true, confirm: false, firm: false, params: { mode: 'light' } }) },
  { id: 'hardware_status', phrase: 'check cpu gpu temperature vram memory ram disk usage system specs', build: () => ({ id: 'hardware_status', category: 'diagnostics', title: 'Read GPU, VRAM, CPU, and thermal status', modify: false, confirm: false, firm: false, params: {} }) },
  { id: 'battery_health', phrase: 'check battery level charge percentage plugged in power health', build: () => ({ id: 'battery_health', category: 'diagnostics', title: 'Check battery status & health', modify: false, confirm: false, firm: false, params: {} }) },
  { id: 'network_status', phrase: 'check internet connection wifi speed network adapter status', build: () => ({ id: 'network_status', category: 'network', title: 'Check network & Wi-Fi status', modify: false, confirm: false, firm: false, params: { repair: false } }) },
  { id: 'network_repair', phrase: 'flush dns cache fix my internet connection repair wifi', build: () => ({ id: 'network_repair', category: 'network', title: 'Flush DNS & test network connection', modify: true, confirm: false, firm: false, params: { repair: true } }) },
  { id: 'radio_wifi_on', phrase: 'turn on wifi enable wireless network radio', build: () => ({ id: 'radio_toggle', category: 'devices', title: 'Turn Wi-Fi on', modify: true, confirm: false, firm: false, params: { kind: 'wifi', action: 'on' } }) },
  { id: 'radio_wifi_off', phrase: 'turn off wifi disable wireless network radio', build: () => ({ id: 'radio_toggle', category: 'devices', title: 'Turn Wi-Fi off', modify: true, confirm: false, firm: false, params: { kind: 'wifi', action: 'off' } }) },
  { id: 'radio_bt_on', phrase: 'turn on bluetooth enable bluetooth radio', build: () => ({ id: 'radio_toggle', category: 'devices', title: 'Turn Bluetooth on', modify: true, confirm: false, firm: false, params: { kind: 'bluetooth', action: 'on' } }) },
  { id: 'radio_bt_off', phrase: 'turn off bluetooth disable bluetooth radio', build: () => ({ id: 'radio_toggle', category: 'devices', title: 'Turn Bluetooth off', modify: true, confirm: false, firm: false, params: { kind: 'bluetooth', action: 'off' } }) },
  { id: 'bt_connect', phrase: 'connect my bluetooth headphones earbuds speakers audio device', build: () => ({ id: 'bt_audio_connect', category: 'devices', title: 'Connect Bluetooth audio device', modify: true, confirm: false, firm: false, params: { action: 'connect', target: '' } }) },
  { id: 'usb_eject', phrase: 'safely eject remove unplug disconnect kick out pull out usb flash thumb pen external drive', build: () => ({ id: 'usb_control', category: 'devices', title: 'Safely eject USB drive', modify: true, confirm: false, firm: false, params: { action: 'eject', drive: '' } }) },
  { id: 'capture_screen', phrase: 'take a full screen screenshot and save picture', build: () => ({ id: 'capture_screenshot', category: 'desktop', title: 'Take and save screenshot', modify: false, confirm: false, firm: false, params: {} }) },
  { id: 'vdesktop_create', phrase: 'create add open a new virtual desktop workspace', build: () => ({ id: 'vdesktop_op', category: 'desktop', title: 'Create new virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'create' } }) },
  { id: 'vdesktop_next', phrase: 'switch go to next virtual desktop', build: () => ({ id: 'vdesktop_op', category: 'desktop', title: 'Switch to next virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'next' } }) },
  { id: 'vdesktop_prev', phrase: 'switch go back to previous virtual desktop', build: () => ({ id: 'vdesktop_op', category: 'desktop', title: 'Switch to previous virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'prev' } }) },
  { id: 'show_desktop', phrase: 'show the desktop minimize everything hide all windows', build: () => ({ id: 'chord_action', category: 'desktop', title: 'Show desktop', modify: false, confirm: false, firm: false, params: { keys: 'win+d', message: 'Show desktop.' } }) },
  { id: 'clipboard_hist', phrase: 'open clipboard history paste copied history', build: () => ({ id: 'chord_action', category: 'desktop', title: 'Open clipboard history', modify: false, confirm: false, firm: false, params: { keys: 'win+v', message: 'Opened clipboard history.' } }) },
  { id: 'emoji_picker', phrase: 'open windows emoji panel picker', build: () => ({ id: 'chord_action', category: 'desktop', title: 'Open Windows emoji panel', modify: false, confirm: false, firm: false, params: { keys: 'win+oem_period', message: 'Opened emoji panel.' } }) },
  { id: 'open_downloads', phrase: 'open my downloads folder show downloaded files', build: () => ({ id: 'open_folder', category: 'files', title: 'Open downloads folder', modify: false, confirm: false, firm: false, params: { folder: 'downloads' } }) },
  { id: 'open_documents', phrase: 'open my documents folder', build: () => ({ id: 'open_folder', category: 'files', title: 'Open documents folder', modify: false, confirm: false, firm: false, params: { folder: 'documents' } }) },
  { id: 'show_extensions', phrase: 'show file name extensions in file explorer', build: () => ({ id: 'explorer_toggle', category: 'files', title: 'Show file name extensions', modify: true, confirm: false, firm: false, params: { setting: 'extensions', enable: true } }) },
  { id: 'show_hidden', phrase: 'show hidden files and folders in explorer', build: () => ({ id: 'explorer_toggle', category: 'files', title: 'Show hidden files', modify: true, confirm: false, firm: false, params: { setting: 'hidden', enable: true } }) },
  { id: 'restore_recycle', phrase: 'restore undelete recover last deleted file from recycle bin', build: () => ({ id: 'recycle_restore', category: 'files', title: 'Restore most recently deleted item', modify: true, confirm: false, firm: false, params: {} }) },
  { id: 'audio_list', phrase: 'list show playback speakers audio output devices', build: () => ({ id: 'audio_switch', category: 'audio', title: 'List audio output devices', modify: false, confirm: false, firm: false, params: { action: 'list', flow: 'render' } }) },
  { id: 'snap_left', phrase: 'snap move current window to left half of screen', build: () => ({ id: 'window_snap', category: 'display', title: 'Snap window left', modify: true, confirm: false, firm: false, params: { layout: 'left' } }) },
  { id: 'snap_right', phrase: 'snap move current window to right half of screen', build: () => ({ id: 'window_snap', category: 'display', title: 'Snap window right', modify: true, confirm: false, firm: false, params: { layout: 'right' } }) },
  { id: 'snap_maximize', phrase: 'maximize expand full screen active window', build: () => ({ id: 'window_snap', category: 'display', title: 'Maximize active window', modify: true, confirm: false, firm: false, params: { layout: 'maximize' } }) },
  { id: 'night_light_on', phrase: 'turn on night light blue light filter warm screen', build: () => ({ id: 'night_light', category: 'appearance', title: 'Turn on Night Light', modify: true, confirm: false, firm: false, params: { mode: 'on' } }) },
  { id: 'night_light_off', phrase: 'turn off night light disable blue light filter', build: () => ({ id: 'night_light', category: 'appearance', title: 'Turn off Night Light', modify: true, confirm: false, firm: false, params: { mode: 'off' } }) },
  { id: 'dev_ports', phrase: 'check open listening tcp ports running processes', build: () => ({ id: 'dev_ports', category: 'diagnostics', title: 'List listening ports', modify: false, confirm: false, firm: false, params: {} }) },
  { id: 'startup_apps', phrase: 'list startup applications programs running on boot', build: () => ({ id: 'startup_apps', category: 'diagnostics', title: 'List startup apps', modify: false, confirm: false, firm: false, params: {} }) },
  { id: 'undo_last', phrase: 'undo revert undo my last windows change action', build: () => ({ id: 'undo_last', category: 'undo', title: 'Undo last NEXUS action', modify: true, confirm: false, firm: false, params: {} }) }
];

function lexicalOverlapScore(query, phrase) {
  const tok = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{2,}/g) || []);
  const a = tok(query);
  const b = tok(phrase);
  if (!a.size || !b.size) return 0;
  let hits = 0;
  for (const w of a) if (b.has(w)) hits++;
  return hits / Math.sqrt(a.size * b.size);
}

function createSemanticRouter({ embedder = createEmbedder(), minScore = 0.52, margin = 0.04 } = {}) {
  let vectors = null;
  let loading = null;

  async function init() {
    if (vectors) return true;
    if (!embedder || !embedder.available()) return false;
    if (!loading) {
      loading = (async () => {
        const phrases = INTENT_PROTOTYPES.map((p) => p.phrase);
        const embedded = await embedder.embed(phrases, { batch: 32 });
        vectors = INTENT_PROTOTYPES.map((proto, i) => ({ proto, vec: embedded[i] }));
        return true;
      })().catch(() => {
        loading = null;
        return false;
      });
    }
    return loading;
  }

  async function routeSemantic(rawText, { matchDeterministic = null } = {}) {
    const clean = normalizeSpokenQuery(rawText);
    if (!clean) return null;

    // 1. Deterministic slot/regex match always wins (< 0.2 ms)
    if (typeof matchDeterministic === 'function') {
      const exact = matchDeterministic(clean);
      if (exact) return { ...exact, normalizedQuery: clean, routedBy: 'deterministic' };
    }

    // 2. Imported WinGet install/search shortcut resolver
    const installAsk = clean.match(/^(?:please\s+)?(install|uninstall|remove)\s+([a-z0-9 .+_-]{2,40})$/i);
    if (installAsk) {
      const appEntry = resolveWingetPackageFromCatalog(installAsk[2]);
      if (appEntry) {
        const op = /^un|remove/i.test(installAsk[1]) ? 'uninstall' : 'install';
        return {
          id: 'winget_pkg',
          category: 'apps',
          title: `${op} ${appEntry.name} (${appEntry.wingetId})`,
          modify: true,
          confirm: true,
          firm: op === 'uninstall',
          detail: `Runs Windows Package Manager: winget ${op} --id ${appEntry.wingetId}`,
          params: { op, query: appEntry.wingetId, exactId: true, displayName: appEntry.name },
          normalizedQuery: clean,
          routedBy: 'winutil_catalog'
        };
      }
    }

    // 3. Semantic + Lexical hybrid vector matching using bundled all-MiniLM-L6-v2
    const wordCount = clean.split(/\s+/).length;
    if (wordCount > 16) return null; // Long complex instructions go straight to Host Decomposer / HandsAgent

    const ready = await init();
    let best = null;
    let second = 0;

    if (ready && vectors) {
      const [qVec] = await embedder.embed([clean]);
      for (const item of vectors) {
        const cos = dot(qVec, item.vec);
        const lex = lexicalOverlapScore(clean, item.proto.phrase);
        const score = 0.85 * cos + 0.15 * lex;
        if (!best || score > best.score) {
          second = best ? best.score : 0;
          best = { proto: item.proto, score };
        } else if (score > second) {
          second = score;
        }
      }
    } else {
      for (const proto of INTENT_PROTOTYPES) {
        const score = lexicalOverlapScore(clean, proto.phrase);
        if (!best || score > best.score) {
          second = best ? best.score : 0;
          best = { proto, score };
        } else if (score > second) {
          second = score;
        }
      }
    }

    if (best && best.score >= minScore && (best.score - second) >= margin) {
      const built = best.proto.build();
      return {
        ...built,
        normalizedQuery: clean,
        routedBy: ready ? 'semantic_minilm' : 'lexical',
        confidence: Number(best.score.toFixed(3))
      };
    }
    return null;
  }

  return { init, routeSemantic, normalizeSpokenQuery };
}

module.exports = {
  INTENT_PROTOTYPES,
  WHISPER_FIXES,
  normalizeSpokenQuery,
  createSemanticRouter
};
