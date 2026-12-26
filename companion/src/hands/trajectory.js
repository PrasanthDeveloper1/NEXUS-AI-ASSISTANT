'use strict';

// Derived from Agent-S3's trajectory reflection: retains compact action history,
// detects repeating/alternating loops or unchanged-screen stalls, and injects concrete pivots.

function signature(screen) {
  const fg = screen && screen.fg || {};
  const focused = screen && screen.focused ? (screen.focused.name + ':' + screen.focused.type) : '';
  const browser = screen && screen.browser && screen.browser.ok && Array.isArray(screen.browser.tabs) && screen.browser.tabs[0]
    ? (screen.browser.tabs[0].url + ':' + screen.browser.tabs[0].title)
    : '';
  const controls = (screen && screen.elements || []).slice(0, 24).map((e) => [e.id, e.type, e.name].join(':')).join('|');
  const ocrSig = String(screen && screen.ocrText || '').slice(0, 320);
  return String(fg.process || '') + '|' + String(fg.title || '') + '|' + focused + '|' + browser + '|' + controls + '|' + ocrSig;
}

function createTrajectory() {
  const entries = [];
  let same = 0;
  let last = '';
  function observe(screen) {
    const now = signature(screen);
    same = now && now === last ? same + 1 : 0;
    last = now;
  }
  function record(action, result) {
    const argsKey = JSON.stringify((action && action.args) || {}).slice(0, 80);
    entries.push({
      name: String(action && action.name || ''),
      argsKey,
      blocked: Boolean(result && result.blocked),
      ok: Boolean(result && result.ok),
      changed: result && result.changed,
      mistake: result && result.mistake ? String(result.mistake) : '',
      effective: result && result.effective === false ? false : Boolean(result && result.ok)
    });
    if (entries.length > 10) entries.shift();
  }
  function updateLastMistake(kind) {
    const lastEntry = entries[entries.length - 1];
    if (!lastEntry) return;
    lastEntry.mistake = String(kind || '');
    lastEntry.effective = false;
  }
  function hasRepeatedIneffective(name, argsKey) {
    return entries.some((e) => e.name === name && e.argsKey === argsKey && (e.blocked || !e.ok || e.effective === false));
  }
  function reflection(contract = null) {
    const recent = entries.slice(-4);
    const latest = recent[recent.length - 1];
    const ctype = String((contract && contract.type) || '');
    const hintAlt = ctype === 'system'
      ? '[DO:system_info {}] or [DO:open_url {"url":"ms-settings:personalization-colors"}]'
      : ctype === 'document'
        ? 'an editable control id or [DO:press_keys {"keys":"ctrl+n"}]'
        : ctype === 'browser'
          ? 'a listed page/OCR id, shifted x,y inside the page viewport (y > 0.11), or [DO:open_url ...]'
          : 'a different listed control/OCR id, shifted x,y coordinates, or keyboard shortcut';
    if (latest && latest.mistake === 'goal_drift') {
      return 'Recovery note: your last action drifted off the intended website/app. Bring the target app forward with [DO:open_app ...] or return using [DO:press_keys {"keys":"alt+left"}] / [DO:open_url ...].';
    }
    if (latest && latest.mistake === 'wrong_focus') {
      return 'Recovery note: focus landed in the wrong control (toolbar/tab/address bar). Switch to ' + hintAlt + '.';
    }
    if (recent.length >= 2 && recent.slice(-2).every((entry) => entry.blocked)) {
      return 'Recovery note: the last two attempts were blocked by task rules or cooldowns. Switch strategy: use ' + hintAlt + '.';
    }
    if (recent.length >= 2 && recent.slice(-2).every((entry) => entry.ok === false || entry.effective === false)) {
      return 'Recovery note: two recent actions failed or had no effect. Stop repeating that action; pick a different listed control/OCR id or shortcut.';
    }
    if (same >= 2 && recent.some((entry) => entry.ok && (entry.changed === false || entry.effective === false))) {
      return 'Recovery note: the screen stayed unchanged after recent actions. Focus the target control inside the work area or try ' + hintAlt + '.';
    }
    const names = recent.slice(-3).map((entry) => entry.name).filter(Boolean);
    if (names.length >= 3 && names.every((name) => name === names[0]) && recent.slice(-3).every((e) => e.changed === false || e.effective === false || !e.ok)) {
      return 'Recovery note: the same action is repeating without progress. Pick a completely different tool, control id, shortcut, or stop.';
    }
    if (recent.length === 4 && recent[0].name === recent[2].name && recent[0].argsKey === recent[2].argsKey && recent[1].name === recent[3].name && recent[1].argsKey === recent[3].argsKey) {
      return 'Recovery note: alternating loop detected between two unsuccessful actions. Break the loop with [DO:press_keys {"keys":"esc"}], a listed control id, or an x,y click inside the work area.';
    }
    return '';
  }
  return { observe, record, updateLastMistake, hasRepeatedIneffective, reflection, entries: () => entries.slice() };
}

module.exports = { createTrajectory, signature };
