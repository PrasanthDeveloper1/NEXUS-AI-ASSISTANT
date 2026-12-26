'use strict';

/**
 * Active Application Playbook Provider (Stage 1 / Stage 6)
 *
 * Indexes imported `app-shortcuts.json` & `winutil-apps.json` and emits concise
 * shortcut hints into `userTurn` for whichever process holds Windows foreground focus.
 */

const fs = require('fs');
const path = require('path');

let shortcutsCache = null;

function loadAppShortcuts() {
  if (shortcutsCache) return shortcutsCache;
  try {
    const p = path.join(__dirname, 'imported', 'app-shortcuts.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      shortcutsCache = (parsed && parsed.apps) || {};
      return shortcutsCache;
    }
  } catch (_) {}
  shortcutsCache = {};
  return shortcutsCache;
}

function getPlaybookForProcess(processName) {
  const proc = String(processName || '').trim().toLowerCase();
  if (!proc) return null;
  const key = proc.endsWith('.exe') ? proc : proc + '.exe';
  const map = loadAppShortcuts();
  if (map[key]) return map[key];
  if (key === 'explorer.exe' && map.windows_shell) return map.windows_shell;
  if (key === 'applicationframehost.exe' && map['systemsettings.exe']) return map['systemsettings.exe'];
  return null;
}

function formatPlaybookHint(processName, maxItems = 20) {
  const pb = getPlaybookForProcess(processName);
  if (!pb || !pb.actions) return '';
  const pairs = Object.entries(pb.actions).slice(0, maxItems).map(([name, spec]) => `${name}=${spec.keys}`);
  return pairs.length ? `App shortcuts for ${pb.title}: ${pairs.join(', ')}` : '';
}

module.exports = { loadAppShortcuts, getPlaybookForProcess, formatPlaybookHint };
