'use strict';

// Application-owned guardrails for structured tasks.  The LLM may choose the
// next visible action, but it cannot merge separately parsed task fields back
// into one unsafe text entry.

const { isAddressBarControl } = require('./observation-policy');

function words(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

function boundedEditDistance(a, b, maxDist) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      curr.push(val);
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j < curr.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenMatches(w, other) {
  if (w === other) return true;
  if (w.length >= 5 && other.length >= 5) {
    if (Math.abs(w.length - other.length) <= 3 && (w.includes(other) || other.includes(w))) return true;
    const sqW = w.replace(/(.)\1+/g, '$1');
    const sqO = other.replace(/(.)\1+/g, '$1');
    if (sqW.length >= 5 && sqO.length >= 5 && Math.abs(sqW.length - sqO.length) <= 3 && (sqW.includes(sqO) || sqO.includes(sqW))) return true;
    const maxD = Math.min(w.length, other.length) >= 8 ? 2 : 1;
    if (boundedEditDistance(w, other, maxD) <= maxD) return true;
  }
  return false;
}

function similar(a, b) {
  const left = words(a), right = words(b);
  if (!left.length || !right.length) return false;
  return left.every((w) => right.some((r) => tokenMatches(w, r)))
    || right.every((r) => left.some((w) => tokenMatches(w, r)));
}

function elementFor(action, elements, ocrElements) {
  const args = action && action.args || {};
  const id = args.id == null ? args.element_id : args.id;
  if (id != null) {
    const found = (elements || []).find((e) => Number(e.id) === Number(id))
      || (ocrElements || []).find((e) => Number(e.id) === Number(id));
    if (found) return found;
  }
  const label = args.text_target || args.text || '';
  return (elements || []).find((e) => similar(label, e.name))
    || (ocrElements || []).find((e) => similar(label, e.name))
    || null;
}

function isSearchOrRecipient(el) {
  return /\b(search|find|new chat|start a new chat|recipient|contact|to:|to\b)\b/i.test(String(el && el.name || ''));
}

function hasCoords(args) {
  return Boolean(args && args.x != null && args.y != null && Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y)));
}

function initialState(contract) {
  if (!contract) return { phase: 'general' };
  if (contract.type === 'document') return { phase: contract.action === 'edit_document' ? 'edit_document' : 'clean_tab' };
  if (contract.type !== 'communication') return { phase: 'general' };
  if (!contract.target || !contract.target.value) return { phase: 'general' };
  return { phase: 'locate_recipient' };
}

function guidance(contract, state, screen = null) {
  if (!contract) return '';
  if (contract.type === 'document') {
    const title = String(screen && screen.fg && screen.fg.title || '');
    const proc = String(screen && screen.fg && screen.fg.process || '').toLowerCase();
    const wantProc = contract.app ? String(contract.app).toLowerCase() : '';
    const isDocWindow = !proc || !wantProc || proc.includes('notepad') || proc.includes('word') || proc.includes('onenote') || proc.includes(wantProc);
    if (!isDocWindow) {
      return 'Task guard: "' + (title || proc) + '" is currently in front instead of ' + (contract.app || 'the editor') + '. Bring ' + (contract.app || 'the editor') + ' to the front first with [DO:open_app {"name":"' + (contract.app || 'Notepad') + '"}]' + (/^(?:taskmgr|regedit|mmc)$/i.test(proc) ? ' (or ask the user to minimize Administrator window ' + (title || proc) + ' if blocked)' : '') + '.';
    }
    if (contract.action === 'edit_document') {
      return 'Task guard: inspect and edit the existing content in "' + (title || contract.app || 'the editor') + '" directly (keep the current document open). Verify the requested edit visually before calling [DO:finish].';
    }
    const isDirty = title.startsWith('*') || (/\bnotepad\b/i.test(title) && !/^\*?untitled\b/i.test(title) && !/^notepad$/i.test(title));
    const ed = ((screen && screen.elements) || []).find((e) => /(?:document|edit)/i.test(String(e && e.type || '')) && !isAddressBarControl(e));
    if (state && state.phase === 'verify_document') {
      return 'Task guard: verify the generated text is visible in the editor, then call [DO:finish {"summary":"...","verified":true}].';
    }
    if (isDirty && (!state || state.phase === 'clean_tab')) {
      return 'Task guard: "' + title + '" has existing content. Press [DO:press_keys {"keys":"ctrl+n"}] once to open a blank Untitled tab.';
    }
    return 'Task guard: A clean editor is ready (' + (title || 'Untitled') + '). DO NOT press ctrl+n again — generate the full requested text now and call ' + (ed ? '[DO:type_text {"id":' + ed.id + ',"text":"<generated text>","submit":false}]' : '[DO:type_text {"text":"<generated text>","submit":false}]') + '.';
  }
  if (contract.type !== 'communication') return '';
  const recipient = contract.target && contract.target.value;
  if (!recipient) return '';
  return require('./communication').guidance(contract, state);
}

function looksLikeUrlOrDomain(value) {
  return /^(?:https?:\/\/|www\.|[a-z0-9-]+\.(?:com|org|net|io|ai|dev|edu|gov|co|app)\b)/i.test(String(value || '').trim());
}

function titleMatchesSite(title, siteName) {
  if (!title || !siteName) return false;
  return String(title).toLowerCase().includes(String(siteName).toLowerCase());
}

function isSearchEngineTitle(title, expectedSite) {
  const t = String(title || '').toLowerCase();
  if (!t || (expectedSite && t.includes(expectedSite.toLowerCase()))) return false;
  return /\s-\s*search\b|\bbing\b|\bgoogle\s+search\b|\bduckduckgo\b/i.test(t);
}

function validateAction(contract, state, action, elements, ocrElements, focused = null) {
  if (!contract) return { ok: true };
  const args = action && action.args || {};
  const name = String(action && action.name || '');

  // Browser site-search guard: stop omnibox/ctrl+k hijacking before it leaves the target website.
  if (contract.type === 'browser' && contract.action === 'search_site') {
    const site = contract.target && contract.target.value;
    const siteUrl = (contract.target && contract.target.url) || '';
    const el = elementFor(action, elements, ocrElements);
    if (name === 'press' && /^(?:ctrl|control)\+[kl]$/i.test(String(args.keys || '').replace(/\s+/g, ''))) {
      return {
        ok: false,
        reason: 'Ctrl+K / Ctrl+L focuses the browser Address bar and leaves ' + (site || 'the website') + '. Use ' + (siteUrl ? 'open_url ' + siteUrl + ' if needed, or ' : '') + 'click ' + (site || 'the webpage') + ' Search inside the page viewport (y > 0.11, or press "/").'
      };
    }
    if (name === 'type') {
      const typed = String(args.text || '').trim();
      const targetEl = el || (!args.id && !hasCoords(args) ? focused : null);
      if (!looksLikeUrlOrDomain(typed) && targetEl && isAddressBarControl(targetEl)) {
        return {
          ok: false,
          reason: 'Do NOT type "' + typed.slice(0, 40) + '" into the browser Address and search bar (that searches Bing/Google instead of ' + (site || 'the website') + '). Click the ' + (site || 'webpage') + ' Search box below y=0.11 first (or press "/" on YouTube), then type.'
        };
      }
      if (!looksLikeUrlOrDomain(typed) && hasCoords(args) && Number(args.y) <= 1 && Number(args.y) < 0.10) {
        return {
          ok: false,
          reason: 'Coordinates y=' + args.y + ' are in the top browser toolbar/Address bar. Click the webpage Search box inside the page (y > 0.11).'
        };
      }
    }
    if (name === 'click') {
      if (el && isAddressBarControl(el)) {
        return {
          ok: false,
          reason: 'Do not click the browser Address and search bar for an in-site search on ' + (site || 'this website') + '. ' + (siteUrl ? 'Use open_url "' + siteUrl + '" to open the site directly, or click ' : 'Click ') + 'the Search box inside the webpage below y=0.11.'
        };
      }
    }
    return { ok: true };
  }

  if (contract.type === 'document') {
    if (name === 'press' && /ctrl\+n/i.test(String(args.keys || '')) && state && state.phase && state.phase !== 'clean_tab') {
      const ed = (elements || []).find((e) => /(?:document|edit)/i.test(String(e && e.type || '')) && !isAddressBarControl(e));
      return {
        ok: false,
        reason: 'A clean editor tab is already open. Do not press ctrl+n again — call ' + (ed ? '[DO:type_text {"id":' + ed.id + ',"text":"<generated text>","submit":false}]' : '[DO:type_text {"text":"<generated text>","submit":false}]') + '.'
      };
    }
    return { ok: true };
  }

  if (contract.type !== 'communication') return { ok: true };
  return require('./communication').validate(contract, state, action, elements, focused);
}

function advance(contract, state, action, result, elements, ocrElements) {
  const next = Object.assign({}, state || initialState(contract));
  if (!contract || !result || !result.ok) return next;
  const name = String(action && action.name || '');
  const args = (action && action.args) || {};
  if (contract.type === 'document') {
    if (name === 'press' && /ctrl\+n/i.test(String(args.keys || ''))) next.phase = 'type_document';
    else if (name === 'type') next.phase = 'verify_document';
    return next;
  }
  if (contract.type !== 'communication') return next;
  if (name === 'type') next.phase = next.phase === 'draft_message' ? 'check_draft' : 'choose_recipient';
  if (name === 'click' && !isSearchOrRecipient(elementFor(action, elements, []))) next.phase = 'check_header';
  return next;
}

function detectActionMistake({ contract, prevScreen, nextScreen, action, result } = {}) {
  const name = String(action && action.name || '');
  if (!result || !result.ok) return null;
  const prevTitle = String(prevScreen && prevScreen.fg && prevScreen.fg.title || '');
  const nextTitle = String(nextScreen && nextScreen.fg && nextScreen.fg.title || '');
  const nextFocusName = String((nextScreen && nextScreen.focused && nextScreen.focused.name) || result.focus || '');
  const nextFocusType = String((nextScreen && nextScreen.focused && nextScreen.focused.type) || result.focusType || '');

  // 1. Goal drift in browser/site tasks: navigated off the target site onto Bing/Google/New Tab or outside the browser.
  if (contract && contract.type === 'browser' && contract.action === 'search_site' && contract.target && contract.target.value) {
    const site = contract.target.value;
    const siteUrl = contract.target.url || '';
    const nextProc = String(nextScreen && nextScreen.fg && nextScreen.fg.process || '').toLowerCase();
    const browserApp = contract.app || 'the browser';
    const nextIsBrowser = /^(?:chrome|msedge|brave|firefox|opera)(?:\.exe)?$/i.test(nextProc);
    if (titleMatchesSite(prevTitle, site) && !titleMatchesSite(nextTitle, site) && nextTitle) {
      if (nextProc && !nextIsBrowser) {
        return {
          kind: 'goal_drift',
          effective: false,
          recover: 'open_app',
          message: 'MISTAKE DETECTED: Focus left ' + browserApp + ' ("' + nextTitle + '" is in front). Bring ' + browserApp + ' back to the front first with [DO:open_app {"name":"' + browserApp + '"}] or [DO:open_url {"url":"' + siteUrl + '"}].'
        };
      }
      return {
        kind: 'goal_drift',
        effective: false,
        recover: 'alt+left',
        message: 'MISTAKE DETECTED: Your action navigated away from ' + site + ' to "' + nextTitle + '". Recover immediately with [DO:press_keys {"keys":"alt+left"}] (Go Back) or [DO:open_url {"url":"' + siteUrl + '"}], then use ' + site + '\'s own page Search box (y > 0.11 or "/").'
      };
    }
    if (isSearchEngineTitle(nextTitle, site)) {
      return {
        kind: 'goal_drift',
        effective: false,
        recover: siteUrl ? 'open_url' : 'alt+left',
        message: 'MISTAKE DETECTED: Browser is on search engine "' + nextTitle + '" instead of ' + site + '. Go back ([DO:press_keys {"keys":"alt+left"}]) or call [DO:open_url {"url":"' + siteUrl + '"}] immediately.'
      };
    }
    if ((name === 'click' || name === 'type' || name === 'press') && isAddressBarControl({ name: nextFocusName })) {
      return {
        kind: 'wrong_focus',
        effective: false,
        message: 'MISTAKE DETECTED: Focus landed on the browser "' + nextFocusName + '", NOT on ' + site + '\'s page search box. Click inside the webpage viewport below y=0.11 (or press "/").'
      };
    }
  }

  // 2. Generic wrong-focus / no-op detection across ALL desktop apps.
  const prevFocus = prevScreen && prevScreen.focused ? (prevScreen.focused.name + '|' + prevScreen.focused.type) : '';
  const nextFocus = nextScreen && nextScreen.focused ? (nextScreen.focused.name + '|' + nextScreen.focused.type) : '';
  const targetLabel = String((action && action.args && action.args.text) || '').trim();
  const explicitNewTab = /\bnew\s+tab\b/i.test(nextFocusName) || (targetLabel && /\btab\b/i.test(targetLabel));
  if (name === 'click' && nextFocusType && /^(?:tab ?item|title ?bar|menu ?bar)$/i.test(nextFocusType) && !explicitNewTab && contract && (contract.action === 'search_site' || contract.type === 'document' || contract.type === 'communication')) {
    const recoveryCmd = contract.type === 'document' ? 'or press [DO:press_keys {"keys":"ctrl+n"}]' : 'or use a search/OCR id inside the work area';
    return {
      kind: 'wrong_focus',
      effective: false,
      message: 'MISTAKE DETECTED: Focus landed on window chrome (' + nextFocusType + ': "' + nextFocusName + '"), not inside the editor/page content. Use an editable control id, click inside the content canvas, ' + recoveryCmd + '.'
    };
  }
  const clickedEditable = result && result.target && /(?:edit|document|combobox|search)/i.test(String(result.target.type || ''));
  if (name === 'click' && !clickedEditable && result.changed === false && prevTitle === nextTitle && prevFocus === nextFocus && !result.refocused) {
    return {
      kind: 'no_effect',
      effective: false,
      message: 'That click did not change focus or the visible screen. Pick a different element (listed control/OCR id, shifted x,y coordinates, or keyboard shortcut).'
    };
  }
  return null;
}

module.exports = { initialState, guidance, validateAction, advance, detectActionMistake, similar, elementFor };
