'use strict';
// What Hands can do, one action per entry: resolve the target from the screen
// map (or the screenshot), fly the thread to it so the person sees where the
// click lands, then act through the sidecar (hands.ps1). Every action returns
// { ok, report, refused?, error?, settle?, lookAfter? } and never throws for
// an ordinary failure: the report goes back to the model, which tries another
// way or stops and says so.
//
// Dependencies are injected (probe, hands, shell, screen conversions, the
// thread, file search, app launch) so the registry runs in tests with fakes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { chooseElement, overlap } = require('../guide/chooser');
const { sensitiveTarget } = require('../guide/sensitive');
const { similarity } = require('../reflex/soundslike');
const { isAddressBarControl } = require('./observation-policy');
const {
  HOME_FOLDERS,
  BROWSERS,
  cleanFileQuery,
  createFileSearch,
  createBrowserLaunch,
  createDefaultBrowser
} = require('../tools/desktop-helpers');

const VK = { enter: 0x0D, return: 0x0D, escape: 0x1B, esc: 0x1B, tab: 0x09, backspace: 0x08, delete: 0x2E, del: 0x2E, space: 0x20, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, up: 0x26, down: 0x28, left: 0x25, right: 0x27, ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5B, insert: 0x2D };
for (let i = 1; i <= 12; i++) VK['f' + i] = 0x6F + i;
for (let c = 0; c < 26; c++) VK[String.fromCharCode(97 + c)] = 0x41 + c;
for (let d = 0; d < 10; d++) VK[String(d)] = 0x30 + d;
Object.assign(VK, { '=': 0xBB, '-': 0xBD, ',': 0xBC, '.': 0xBE, '/': 0xBF, '`': 0xC0, '[': 0xDB, '\\': 0xDC, ']': 0xDD, "'": 0xDE, plus: 0xBB, minus: 0xBD });

const PAGE_TICKS = 8;            // wheel ticks per "page"
const MAX_PAGES = 5;
const MAX_WAIT_S = 10;
const MAX_TEXT = 30000;          // one type action; the sidecar sends it as one clipboard paste burst
const NOT_A_FIELD = /^(?:tab ?item|tab|button|menu ?item|menu ?bar|menu|hyperlink|list ?item|tree ?item|header ?item|check ?box|radio ?button|split ?button|title ?bar|scroll ?bar|slider|image|separator|text)$/i;

function clip(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function centre(rect) { return { x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) }; }

// "ctrl+s" -> [0x11, 0x53]; unknown names -> null.
function parseKeys(keys) {
  const parts = String(keys || '').toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  const vks = parts.map((p) => VK[p]);
  if (vks.some((v) => v == null)) return null;
  if (vks.length === 1 && vks[0] === VK.win) return null;
  return vks;
}

// The element the model meant: prioritized by element_id/id across native+OCR FIRST, then by text (with "near").
function findElement(args, elements, ocrElements) {
  if (!args) return null;
  const targetId = args.element_id != null ? args.element_id : args.id;
  if (targetId != null) {
    const idNum = Number(targetId);
    if (Number.isFinite(idNum)) {
      const nat = Array.isArray(elements) ? elements.find((e) => Number(e.id) === idNum) : null;
      if (nat) return nat;
      const ocrHit = Array.isArray(ocrElements) ? ocrElements.find((e) => Number(e.id) === idNum) : null;
      if (ocrHit) return ocrHit;
    }
  }
  const searchPool = (els) => {
    if (!Array.isArray(els) || !els.length) return null;
    const text = String(args.text || '').trim();
    if (!text) return null;
    let named = els.filter((e) => overlap(text, e.name) >= 0.5);
    if (!named.length) {
      const re = new RegExp('(?:^|[^a-z0-9])' + text.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])', 'i');
      const loose = els.filter((e) => re.test(String(e.name || '')));
      if (loose.length === 1 || (loose.length > 1 && args.near)) named = loose;
    }
    if (!named.length) return null;
    if (named.length === 1 || !args.near) return named[0];
    const anchor = els.find((e) => overlap(String(args.near), e.name) >= 0.5);
    if (!anchor) return named[0];
    const ac = centre(anchor.rect);
    return named.slice().sort((a, b) => Math.hypot(centre(a.rect).x - ac.x, centre(a.rect).y - ac.y) - Math.hypot(centre(b.rect).x - ac.x, centre(b.rect).y - ac.y))[0];
  };
  return searchPool(elements) || searchPool(ocrElements);
}

// Convert screenshot coordinates (0..1 fractions OR Qwen3-VL 0..1000 relative grid OR screenshot/physical pixels) to physical screen pixels.
function fractionToPhys(args, cap, originPhys) {
  if (!args || !cap || args.x == null || args.y == null) return null;
  let x = Number(args.x), y = Number(args.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return null;
  const ox = originPhys ? originPhys.x : 0;
  const oy = originPhys ? originPhys.y : 0;
  const scale = (cap.display && cap.display.scaleFactor) ? Number(cap.display.scaleFactor) : 1;
  const w = cap.pxWidth || (cap.display?.bounds?.width ? Math.round(cap.display.bounds.width * scale) : 1920);
  const h = cap.pxHeight || (cap.display?.bounds?.height ? Math.round(cap.display.bounds.height * scale) : 1080);
  const iw = cap.width || w;
  const ih = cap.height || h;
  if (x <= 1 && y <= 1) {
    // [0..1] fraction (note: avoid misclassifying {1, 1} etc. unless both small normalized values)
    x = Math.max(0, Math.min(1, x));
    y = Math.max(0, Math.min(1, y));
  } else if (x <= 1.05 && y <= 1.05) {
    // Minor normalized overshoot on one axis: clamp safely instead of dividing the other axis by 1000.
    x = Math.max(0, Math.min(1, x));
    y = Math.max(0, Math.min(1, y));
  } else if (x <= 1000 && y <= 1000) {
    // Qwen3-VL outputs [0, 1000] normalized coordinates by default.
    x = x / 1000;
    y = y / 1000;
  } else if (x <= iw && y <= ih) {
    x = x / iw;
    y = y / ih;
  } else if (x <= w && y <= h) {
    x = x / w;
    y = y / h;
  } else {
    return null;
  }
  return { x: Math.round(ox + x * w), y: Math.round(oy + y * h) };
}

// Where keys went, from the sidecar's answer: 'into "Text editor" in "Untitled - Notepad"'.
function landed(r) {
  if (!r) return '';
  const field = r.focus ? '"' + clip(r.focus, 40) + '"' : r.focusType ? 'the ' + clip(r.focusType, 30) : '';
  const win = r.window ? '"' + clip(r.window, 60) + '"' : '';
  if (!field && !win) return '';
  return (field ? ' into ' + field : '') + (win ? ' in ' + win : '') + (field ? '' : ', with no field focused');
}

function browserFor(name) { const s = String(name || ''); return s ? BROWSERS.find((b) => b.match.test(s)) || null : null; }

const { APP_PROCESS_ALIASES, appOf, appMatchesName } = require('./app-identity');
const { contentWindow } = require('./desktop-probe');

function matchesAppAlias(proc, title, aliases) {
  if (!Array.isArray(aliases) || !aliases.length) return false;
  if (!aliases.includes(proc)) return false;
  if (proc === 'applicationframehost' && aliases.includes('systemsettings')) {
    return /^settings$/i.test(String(title || '').trim());
  }
  return true;
}

// Does the front window belong to this app? The process name and the title
// are both tried, loosely ("Google Chrome" / chrome, "Word" / WINWORD).
function frontIs(fg, app) {
  if (!fg || !app) return false;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = norm(app.name);
  if (appOf(fg) === 'msedgewebview2') return false;
  const proc = norm(appOf(fg));
  const title = norm(fg.title);
  const nameKey = String(app.name || '').toLowerCase().trim();
  const namedAliases = APP_PROCESS_ALIASES[nameKey];
  if (namedAliases) return appMatchesName(fg, nameKey);
  if (app.process) {
    const exp = norm(app.process);
    if (proc === exp) return true;
    if (exp === 'systemsettings' && proc === 'applicationframehost' && /^settings$/i.test(String(fg.title || '').trim())) return true;
    if (namedAliases && matchesAppAlias(proc, fg.title, namedAliases.map(norm))) return true;
    for (const group of Object.values(APP_PROCESS_ALIASES)) {
      const normedGroup = group.map(norm);
      if (normedGroup.includes(exp) && matchesAppAlias(proc, fg.title, normedGroup)) return true;
    }
    return false;
  }
  if (app.anyBrowser && BROWSERS.some((b) => proc === b.process)) return true;
  if (!want) return false;
  // Windows Settings must strictly be systemsettings or ApplicationFrameHost with "Settings" title
  if (want === 'settings') {
    if (proc === 'systemsettings') return true;
    if (proc === 'applicationframehost' && /^settings$/i.test(String(fg.title || '').trim())) return true;
    if (title === 'settings' && !/^(?:code|antigravity|electron|nexus|chrome|msedge|firefox|brave|opera)$/i.test(proc)) return true;
    return false;
  }
  if (proc && (proc.includes(want) || want.includes(proc)) && proc.length >= 3) return true;
  const words = String(app.name).toLowerCase().split(/\s+/).filter((w) => w.length >= 3 && !['google', 'microsoft', 'the', 'app'].includes(w));
  if (words.some((w) => proc.includes(norm(w)))) return true;
  const isHostApp = /^(?:code|antigravity|electron|nexus|chrome|msedge|firefox|brave|opera)$/i.test(proc);
  if (!isHostApp && title && title.endsWith(want)) return true;
  if (!isHostApp && words.length && words.every((w) => title.includes(norm(w)))) return true;
  return false;
}

const APP_FRONT_MS = 8000;       // a cold start of Word, Excel or a browser

function createActions({ probe, hands, shell, pointAt, settleThread, launchApp, launchBrowser, defaultBrowser, apps, searchFiles, openPath, browserAct, clipboardApi, nativeBridge = null, extensionBridge = null, workingMemory = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), selfPid = -1, refuseSite }) {
  const say = log;
  // Keys only ever go to the app the task opened (ctx.target). Live 2026-10-12:
  // a browser stayed behind a full-screen window, the next look landed on the
  // chat app that came to the front, and an email body was pasted into it.
  function wrongWindow(ctx) {
    if (!ctx || !ctx.target) return null;
    if (!ctx.fg) return 'no window is in front';
    if (frontIs(ctx.fg, ctx.target)) return null;
    return '"' + clip(ctx.fg.title || ctx.fg.process, 50) + '" is in front, not ' + ctx.target.name + '; nothing typed. Bring ' + ctx.target.name + ' to the front first (open_app), then type';
  }
  // The control with keyboard focus, read-only (name, type, rect, isPassword).
  async function focusedField() {
    if (!probe) return null;
    try { const r = await probe.request('uia.focused', { ignorePid: selfPid }, 900); return r && r.element ? r.element : null; } catch (_) { return null; }
  }
  // The Knot flies to every target, including a window that just came up.
  async function pointWindow(fg, label) {
    if (!pointAt || !fg || !fg.rect) return;
    try { pointAt(fg.rect, { instruction: label }); await sleep(settleThread || 250); } catch (_) { /* courtesy */ }
  }
  // After a web address: the browser that should now hold it.
  async function browserTarget(named) {
    if (named) return { name: named.label, process: named.process };
    let d = null;
    try { d = typeof defaultBrowser === 'function' ? await defaultBrowser() : null; } catch (_) { d = null; }
    return d ? { name: d.label, process: d.process } : { name: 'the browser', anyBrowser: true };
  }
  const waitSleep = (ms, sig) => {
    if (sig && sig.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const onDone = () => { if (!done) { done = true; if (sig) { try { sig.removeEventListener('abort', onAb); } catch (_) {} } resolve(); } };
      const onAb = () => onDone();
      if (sig) { try { sig.addEventListener('abort', onAb, { once: true }); } catch (_) {} }
      Promise.resolve(sleep(ms)).then(onDone, onDone);
    });
  };
  // A loose process substring can activate msedgewebview2 for "msedge".
  // Prefer the topmost verified handle. No match means a cold launch.
  async function activateApp(app, timeout, signal) {
    if (signal?.aborted) return {ok:false};
    const key = String(app.name || '').trim().toLowerCase();
    if (nativeBridge?.winList && nativeBridge?.winActivate && Object.hasOwn(APP_PROCESS_ALIASES,key)) {
      const listing = await nativeBridge.winList(selfPid, timeout).catch(()=>null);
      if (Array.isArray(listing?.windows)) {
        const target = listing.windows.find(w=>w.hwnd && w.pid !== selfPid && appMatchesName(w,key));
        if (!target || signal?.aborted) return {ok:false};
        const content = await contentWindow(target,listing.windows);
        if (signal?.aborted) return {ok:false};
        return nativeBridge.winActivate({hwnd:content.hwnd},timeout);
      }
    }
    if (signal?.aborted) return {ok:false};
    return hands.request('win.activate',{name:app.activationName || app.name},timeout);
  }
  // Poll the front window until it belongs to the app, up to ms. -> fg or null.
  async function awaitFront(app, ms, ctx) {
    if (!probe) return null;
    const sig = ctx && ctx.signal;
    const t0 = Date.now();
    let fg = null, nudgedAt = 0;
    while (Date.now() - t0 < ms) {
      if (sig && sig.aborted) return null;
      try { const r = await probe.request('fg', { ignorePid: selfPid }, 1500); fg = r && r.hwnd ? r : null; } catch (_) { fg = null; }
      if (sig && sig.aborted) return null;
      if (frontIs(fg, app)) { await waitSleep(250, sig); return fg; }
      // Started minimized or behind: after a second, bring it forward by name
      // (the sidecar restores a minimized window and takes the foreground).
      if (Date.now() - t0 > 1000 && Date.now() - nudgedAt > 1500) {
        nudgedAt = Date.now();
        try { await activateApp(app,2000,sig); } catch (_) { /* keep waiting */ }
      }
      await waitSleep(200, sig);
    }
    return null;
  }
  // Keys carry the window Hands last read and our own pid: the sidecar puts
  // that window back in front if the Companion has taken it, and never types
  // into the Companion itself.
  const keyTarget = (ctx) => ({ hwnd: ctx && ctx.fg && ctx.fg.hwnd ? ctx.fg.hwnd : undefined, selfPid: selfPid > 0 ? selfPid : undefined });

  function coordsFromBox(rawBox) {
    let nums = null;
    if (Array.isArray(rawBox) && rawBox.length >= 4) nums = rawBox.slice(0, 4).map(Number);
    else if (typeof rawBox === 'string') {
      const m = rawBox.match(/-?\d+(?:\.\d+)?/g);
      if (m && m.length >= 4) nums = m.slice(0, 4).map(Number);
    }
    if (!nums || nums.some((n) => !Number.isFinite(n))) return null;
    return { x: (nums[0] + nums[2]) / 2, y: (nums[1] + nums[3]) / 2 };
  }

  // The point to act on, from a native/OCR element (its centre) or a fraction/grid of the screen.
  async function resolvePoint(args, ctx) {
    const el = findElement(args, ctx.elements, ctx.ocrElements);
    if (el && el.rect) {
      const w = el.rect.w != null ? el.rect.w : el.rect.width;
      const h = el.rect.h != null ? el.rect.h : el.rect.height;
      const norm = { x: el.rect.x, y: el.rect.y, w: Number(w) || 8, h: Number(h) || 8 };
      return { point: centre(norm), rect: norm, name: el.name || '', type: el.type || '', element: el };
    }
    const xyArgs = (args && args.x != null && args.y != null) ? args : (args && (args.bounding_box || args.bbox) ? coordsFromBox(args.bounding_box || args.bbox) : null);
    const p = fractionToPhys(xyArgs, ctx.cap, ctx.originPhys);
    if (!p) return null;
    // A point on the screenshot: ask Windows what sits there, so the report (and the card) can name it.
    let under = null;
    if (probe) { try { const r = await probe.request('uia.frompoint', { x: p.x, y: p.y, ignorePid: selfPid }, 1200); under = r && r.element; } catch (_) { under = null; } }
    const urect = under && under.rect ? { x: under.rect.x, y: under.rect.y, w: under.rect.w != null ? under.rect.w : under.rect.width, h: under.rect.h != null ? under.rect.h : under.rect.height } : null;
    return { point: p, rect: urect || { x: p.x - 4, y: p.y - 4, w: 8, h: 8 }, name: under ? under.name || '' : '', type: under ? under.type || '' : '', element: under };
  }

  const actions = {
    async click(args, ctx) {
      const t = await resolvePoint(args, ctx);
      // Live 2026-10-22: a YouTube result was asked for by text four times in a
      // row (the page listed 20 controls, none of them the video) before the
      // model tried x,y. The report now says what to do instead.
      if (!t) {
        const n = (ctx.elements || []).length;
        const asked = args.text ? 'a control called "' + clip(String(args.text), 50) + '"' : args.id != null ? 'control ' + args.id : 'that control';
        return { ok: false, report: 'could not find ' + asked + ' among the ' + n + ' listed; this app lists few of its controls, so do not ask for it by text again: click by x and y from the screenshot instead' };
      }
      if (sensitiveTarget(t.element) || sensitiveTarget({ name: t.name, type: t.type || 'edit' })) return { ok: false, refused: 'password', report: 'that is a private field; the user fills it in' };
      const arrowRect = (t.rect && t.rect.w <= 140 && t.rect.h <= 90)
        ? t.rect
        : { x: t.point.x - 6, y: t.point.y - 6, w: 12, h: 12 };
      if (pointAt) { try { pointAt(arrowRect, { instruction: 'Clicking ' + (t.name ? '"' + clip(t.name, 40) + '"' : 'here') }); await waitSleep(settleThread || 250, ctx && ctx.signal); } catch (_) { /* the thread is a courtesy */ } }
      if (ctx && ctx.signal && ctx.signal.aborted) return { ok: false, report: 'stopped' };
      const btn = args.button === 'right' ? 'right' : args.button === 'middle' ? 'middle' : 'left';
      const dbl = Boolean(args.double || args.button === 'double');
      if (ctx.guardPoint && (ctx.approvedButton || /(?:msedge|chrome|brave|firefox|opera)/i.test(ctx.fg?.process || ''))) {
        const hit = await probe?.request('uia.frompoint', {x:t.point.x,y:t.point.y,ignorePid:selfPid,requireWindow:true}, 1600);
        const live = hit?.element;
        const risky = require('./consent').riskyLabel(live?.name || '');
        if (ctx.signal?.aborted || !live?.name || !ctx.fg?.hwnd || Number(hit.hwnd) !== Number(ctx.fg.hwnd) ||
            hit.window?.title !== ctx.fg.title || live.name !== t.name || live.type !== t.type ||
            (risky && (ctx.approvedButton !== live.name || dbl || btn !== 'left'))) {
          return {ok:false,blocked:true,report:'The control under the pointer could not be verified. No click sent.'};
        }
      }
      let r = null;
      if (nativeBridge && typeof nativeBridge.available === 'function' && nativeBridge.available() && btn !== 'middle' && process.env.NEXUS_NATIVE_INPUT !== '0') {
        r = await nativeBridge.inputClick({ x: t.point.x, y: t.point.y, button: btn, double: dbl }).catch(() => null);
        if (ctx.approvedButton && !r?.ok) return {ok:false,blocked:true,report:'The click outcome is uncertain. I stopped before retrying.'};
        if (r && r.refused) return { ok: false, refused: r.refused, report: 'that field is private; not clicked' };
      }
      if (!r || !r.ok) {
        r = await hands.request('mouse.click', { x: t.point.x, y: t.point.y, button: btn, double: dbl }, 4000);
      }
      if (r && r.refused) return { ok: false, refused: r.refused, report: 'that field is private; not clicked' };
      if (!r || !r.ok) return { ok: false, report: 'the click did not go through' + (r && r.error ? ': ' + r.error : '') };
      // The click itself is the generic action; app-specific follow-up scripts
      // do not run here. The next screen observation tells the agent if it worked.
      return { ok: true, report: 'clicked ' + (t.name ? '"' + clip(t.name, 60) + '"' : 'at that spot'), target: t, lookAfter: 150, settle: 1500, giveUp: 600 };
    },

    async type(args, ctx) {
      const text = String(args.text || '');
      if (!text) return { ok: false, report: 'nothing to type' };
      const wrong = wrongWindow(ctx);
      if (wrong) return { ok: false, refused: 'window', report: wrong };
      let target = null;
      const explicitTarget = args.id != null || args.element_id != null || args.text_target || (args.x != null && args.y != null && Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) || Boolean(args.bounding_box || args.bbox);
      let currentFocus = null;
      if (!explicitTarget) {
        currentFocus = (ctx && ctx.focused) || await focusedField();
      }
      const inSiteSearch = Boolean(ctx && ctx.contract && ctx.contract.type === 'browser' && ctx.contract.action === 'search_site');
      const isUrl = /^(?:https?:\/\/|www\.|[a-z0-9-]+\.(?:com|org|net|io|ai|dev|edu|gov|co|app)\b)/i.test(text.trim());
      if (!explicitTarget && inSiteSearch && !isUrl && currentFocus && isAddressBarControl(currentFocus)) {
        const site = (ctx.contract.target && ctx.contract.target.value) || 'the website';
        return {
          ok: false,
          blocked: true,
          report: 'Focus is on the browser "' + clip(currentFocus.name, 40) + '", NOT on ' + site + '\'s page search box. Click inside the webpage viewport (y > 0.11, or press "/") before typing "' + clip(text, 40) + '".'
        };
      }
      // Never steal focus away to a single native Chrome/Edge toolbar Edit box when
      // another field (such as an in-page search box just clicked) may already hold focus.
      // Exclude plain static "text" nodes from automatic inference so NOT_A_FIELD never rejects our own pick.
      const editable = (ctx.elements || []).filter((e) => {
        const type = String(e && e.type || '');
        return /(?:edit|document|combobox|search)/i.test(type) && !sensitiveTarget(e) && !isAddressBarControl(e);
      });
      const canInferSingle = !explicitTarget && !currentFocus && editable.length === 1
        && (!ctx.fg || !/^(?:msedge|chrome|brave|opera|firefox)(?:\.exe)?$/i.test(String(ctx.fg.process || '')));
      const inferredId = canInferSingle ? editable[0].id : null;
      if (explicitTarget || inferredId != null) {
        target = await resolvePoint({ id: args.id != null ? args.id : (args.element_id != null ? args.element_id : inferredId), text: args.text_target, x: args.x, y: args.y, bounding_box: args.bounding_box, bbox: args.bbox }, ctx);
        if (!target) return { ok: false, report: 'could not find that field; click by x,y coordinates or use a listed OCR/control id' };
        if (sensitiveTarget(target.element) || sensitiveTarget({ name: target.name, type: 'edit' })) return { ok: false, refused: 'password', report: 'that is a private field; the user fills it in' };
        if (inSiteSearch && !isUrl && isAddressBarControl(target)) {
          const site = (ctx.contract.target && ctx.contract.target.value) || 'the website';
          return {
            ok: false,
            blocked: true,
            report: 'Refused to type "' + clip(text, 40) + '" into browser Address bar during ' + site + ' search. Click the webpage Search box below y=0.11 (or press "/") first.'
          };
        }
        // A tab label, a button or a menu item is never where text goes (except OCR regions or named composer inputs).
        const namedInputPlaceholder = /^text$/i.test(String(target.type || '').trim()) && /\b(?:type|enter|search|message|write|composer|input|chat|reply)\b/i.test(String(target.name || ''));
        if (target.type !== 'ocr_text' && !namedInputPlaceholder && NOT_A_FIELD.test(target.type || '')) return { ok: false, report: '"' + clip(target.name || target.type, 40) + '" is a ' + String(target.type).toLowerCase() + ', not a text field; type into the editor or click by x,y' };
        if (pointAt) { try { pointAt(target.rect, { instruction: 'Typing into ' + (target.name ? '"' + clip(target.name, 40) + '"' : 'this box') }); await sleep(settleThread || 250); } catch (_) { /* courtesy */ } }
        if (ctx.signal?.aborted) return { ok: false, aborted: true };
        let c = null;
        if (nativeBridge && typeof nativeBridge.available === 'function' && nativeBridge.available() && process.env.NEXUS_NATIVE_INPUT !== '0') {
          c = await nativeBridge.inputClick({ x: target.point.x, y: target.point.y, button: 'left', double: false }).catch(() => null);
          if (c && c.refused) return { ok: false, refused: c.refused, report: 'that field is private; not typed' };
        }
        if (!c || !c.ok) {
          c = await hands.request('mouse.click', { x: target.point.x, y: target.point.y, button: 'left' }, 4000);
        }
        if (c && c.refused) return { ok: false, refused: c.refused, report: 'that field is private; not typed' };
        if (!c?.ok) return { ok: false, report: 'The field could not be focused. Nothing typed.' };
        await sleep(160);
        const postClickFocus = await focusedField();
        if (postClickFocus && postClickFocus.isPassword) return { ok: false, refused: 'password', report: 'the focused field is private; not typed' };
        if (ctx.contract?.type !== "communication" && args.clear && (!postClickFocus || !/^(?:tab ?item|title ?bar|menu ?bar)$/i.test(String(postClickFocus.type || '')))) {
          await hands.request('keys.press', Object.assign({ keys: [VK.ctrl, VK.a] }, keyTarget(ctx)), 2000);
          await sleep(40);
        }
      } else {
        // Typing into whatever currently has focus: reuse focusedField check and guard private fields.
        const f = currentFocus || await focusedField();
        if (f && f.isPassword) return { ok: false, refused: 'password', report: 'the focused field is private; the user fills it in' };
        if (f && f.rect && pointAt) { try { pointAt(f.rect, { instruction: 'Typing into ' + (f.name ? '"' + clip(f.name, 40) + '"' : 'this box') }); await sleep(settleThread || 250); } catch (_) { /* courtesy */ } }
        if (ctx.contract?.type !== "communication" && args.clear) { await hands.request('keys.press', Object.assign({ keys: [VK.ctrl, VK.a] }, keyTarget(ctx)), 2000); await sleep(40); }
      }
      if (ctx.signal?.aborted) return { ok: false, aborted: true };
      const strict = ctx.contract?.type === 'communication';
      const focus = strict && await focusedField();
      if (strict && (!ctx.expectedField || !focus || focus.isPassword || focus.name !== ctx.expectedField || !await ctx.validateField?.(focus))) {
        return { ok: false, guarded: true, report: 'The field or conversation changed. I stopped before typing.' };
      }
      if (ctx.signal?.aborted) return { ok: false, aborted: true };
      const r = await hands.request('keys.text', Object.assign({ strictField: strict ? focus.name : null, replaceSearch: strict && ctx.replaceSearch, text: text.slice(0, MAX_TEXT), max: MAX_TEXT, enter: Boolean(args.submit), preservePopup: Boolean(explicitTarget || inferredId != null) }, keyTarget(ctx)), 15000);
      if (r && r.refused) return { ok: false, refused: r.refused, report: 'the focused field is private; nothing typed' };
      if (!r || !r.ok) return { ok: false, report: 'typing did not go through' + (r && r.error ? ': ' + r.error : '') };
      const where = landed(r) || (target && target.name ? ' into "' + clip(target.name, 40) + '"' : '');
      const opaque = r.verified == null;
      const check = r.verified === true ? '; the box shows it' : r.verified === false ? '; the box does not show it' + (args.submit ? ', so Enter was not pressed' : '') : '; UIA cannot read this custom field back — check screenshot/OCR to confirm';
      const unverified = r.verified !== true;
      return { ok: true, report: 'typed ' + Math.min(text.length, MAX_TEXT) + ' characters' + where + (args.submit && r.submitted === true ? ' and pressed Enter' : '') + check, target, focus: r.focus || (target && target.name) || (currentFocus && currentFocus.name) || '', focusType: r.focusType || (target && target.type) || (currentFocus && currentFocus.type) || '', unverified, opaque, verified: r.verified === true, submitted: Boolean(args.submit && r.submitted === true), lookAfter: 350, settle: args.submit ? 2200 : 900, giveUp: args.submit ? 900 : 600 };
    },

    async press(args, ctx) {
      const vks = parseKeys(args.keys);
      if (!vks) return { ok: false, report: 'unknown key "' + clip(args.keys, 30) + '"' };
      const wrong = wrongWindow(ctx);
      if (wrong) return { ok: false, refused: 'window', report: wrong };
      { const f = await focusedField(); if (f && f.rect && pointAt) { try { pointAt(f.rect, { instruction: 'Pressing ' + clip(args.keys, 20) }); await sleep(settleThread || 250); } catch (_) { /* courtesy */ } } }
      if (ctx.signal?.aborted) return { ok: false, aborted: true };
      if (ctx.contract?.type === 'communication' && /enter/i.test(args.keys) &&
          (!ctx.confirmedDraft || !await ctx.validateSend?.() || ctx.signal?.aborted)) {
        return { ok: false, guarded: true, report: 'Draft or destination changed.' };
      }
      const r = await hands.request('keys.press', Object.assign({ keys: vks, confirmedDraft: ctx.confirmedDraft }, keyTarget(ctx)), 3000);
      if (!r || !r.ok) return { ok: false, report: 'that key did not go through' + (r && r.error ? ': ' + r.error : '') };
      return { ok: true, report: 'pressed ' + clip(args.keys, 30) + (r.window ? ' in "' + clip(r.window, 60) + '"' : ''), lookAfter: 150, settle: 1500, giveUp: 600 };
    },

    async scroll(args, ctx) {
      const pages = Math.max(1, Math.min(MAX_PAGES, Number(args.amount) || 1));
      const dir = String(args.direction || 'down').toLowerCase();
      let at = null;
      if (args.id != null || args.element_id != null || args.text) { const t = await resolvePoint(args, ctx); if (t) at = t.point; }
      if (!at && args.x != null && args.y != null && Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) at = fractionToPhys(args, ctx.cap, ctx.originPhys);
      if (!at && ctx.fg && ctx.fg.rect) at = centre(ctx.fg.rect);
      if (!at) return { ok: false, report: 'nowhere to scroll' };
      const ticks = pages * PAGE_TICKS;
      const dy = dir === 'down' ? -ticks : dir === 'up' ? ticks : 0;
      const dx = dir === 'right' ? -ticks : dir === 'left' ? ticks : 0;
      const r = await hands.request('mouse.scroll', { x: at.x, y: at.y, dy, dx }, 3000);
      if (!r || !r.ok) return { ok: false, report: 'the scroll did not go through' };
      return { ok: true, report: 'scrolled ' + dir + ' ' + pages + (pages === 1 ? ' page' : ' pages'), lookAfter: 250, settle: 1200 };
    },

    async drag(args, ctx) {
      const from = await resolvePoint({ id: args.from_id, text: args.from_text, x: args.from_x, y: args.from_y }, ctx);
      const to = await resolvePoint({ id: args.to_id, text: args.to_text, x: args.to_x, y: args.to_y }, ctx);
      if (!from || !to) return { ok: false, report: 'could not find both ends of the drag' };
      if (pointAt) { try { pointAt(to.rect, { instruction: 'Dragging to ' + (to.name ? '"' + clip(to.name, 40) + '"' : 'here') }); await sleep(settleThread || 250); } catch (_) { /* courtesy */ } }
      const r = await hands.request('mouse.drag', { x0: from.point.x, y0: from.point.y, x1: to.point.x, y1: to.point.y }, 6000);
      if (!r || !r.ok) return { ok: false, report: 'the drag did not go through' };
      return { ok: true, report: 'dragged ' + (from.name ? '"' + clip(from.name, 30) + '"' : 'it') + ' to ' + (to.name ? '"' + clip(to.name, 30) + '"' : 'the spot'), toName: to.name, lookAfter: 200, settle: 2000 };
    },

    async open_app(args, ctx) {
      const name = String(args.name || '').trim();
      if (!name) return { ok: false, report: 'which app?' };
      { const line = refuseSite && refuseSite(name); if (line) return { ok: false, guarded: true, report: line }; }
      const lower = name.toLowerCase().replace(/\s+/g, ' ');
      const settingsUris = {
        'wifi settings': 'ms-settings:network-wifi', 'wi-fi settings': 'ms-settings:network-wifi',
        'bluetooth settings': 'ms-settings:bluetooth', 'display settings': 'ms-settings:display',
        'sound settings': 'ms-settings:sound', 'audio settings': 'ms-settings:sound',
        'theme settings': 'ms-settings:personalization-colors', 'dark mode': 'ms-settings:personalization-colors',
        'light mode': 'ms-settings:personalization-colors', 'windows update': 'ms-settings:windowsupdate'
      };
      if (settingsUris[lower]) return actions.open_url({ url: settingsUris[lower] }, ctx);

      const aliasMap = {
        edge: 'microsoft edge', msedge: 'microsoft edge',
        vscode: 'visual studio code', 'vs code': 'visual studio code', code: 'visual studio code',
        whatapp: 'whatsapp', 'what app': 'whatsapp', 'watch up': 'whatsapp', wa: 'whatsapp',
        calc: 'calculator', cmd: 'command prompt', powershell: 'windows powershell',
        terminal: 'windows terminal', explorer: 'file explorer', files: 'file explorer'
      };
      const lookup = Object.hasOwn(aliasMap,lower) ? aliasMap[lower] : name;
      const list = typeof apps === 'function' ? await apps() : apps || [];
      if (ctx.signal?.aborted) return { ok: false, report: 'stopped' };
      if (!list?.length) return { ok: false, report: 'Windows did not return the installed app list. Please retry.' };
      const exact = list.filter(a => a.name.toLowerCase() === lookup.toLowerCase());
      const matches = exact.length ? exact : list.filter(a => {
        const aliases = String(a.describe || '').match(/\(([^()]*)\)$/)?.[1] || '';
        return a.name.toLowerCase() === lower ||
          aliases.split(',').some(alias => alias.trim().toLowerCase() === lookup.toLowerCase());
      });
      if (matches.length > 1) return {ok:false,guarded:true,report:'Several apps match. Use the full app name.'};
      let hit = matches[0];
      if (!hit && list.length) {
        const fuzzy = list.map((a) => ({ a, s: Math.max(similarity(lookup, a.name), similarity(name, a.name)) }))
          .sort((x, y) => y.s - x.s);
        if (fuzzy[0] && fuzzy[0].s >= 0.62) return {ok:false,guarded:true,report:'Did you mean ' + clip(fuzzy[0].a.name,60) + '? Please use its full name.'};
      }
      if (!hit) return { ok: false, report: 'I could not find "' + clip(name, 40) + '" in the Windows Start menu' };
      hit = { ...hit };
      if (hit.name.toLowerCase() === 'settings') hit.process = 'systemsettings';
      const procMatch = APP_PROCESS_ALIASES[hit.name.toLowerCase()] || APP_PROCESS_ALIASES[lookup.toLowerCase()];
      if (procMatch?.length === 1) hit.activationName = procMatch[0];
      const expectedProc = hit.process || (Array.isArray(procMatch) ? procMatch[0] : procMatch) || (/^[a-z0-9._-]+$/i.test(hit.name) ? hit.name.toLowerCase() : undefined);
      const browser = browserFor(hit.name);
      if (browser) ctx.browser = browser;
      let how = 'opened';
      let activated = false;
      let elevationNote = '';
      try {
        const a = await activateApp(hit,3000,ctx.signal);
        if (a && a.ok) { activated = true; how = 'brought to the front'; }
        else if (a && a.blockedByElevation) { elevationNote = 'Blocked behind elevated ' + (a.fgProcess || 'Administrator') + ' window; '; }
      } catch (_) { /* launch instead */ }
      if (ctx.signal?.aborted) return { ok: false, report: 'stopped' };
      if (!activated) { try { launchApp(hit.appId); } catch (e) { return { ok: false, report: 'could not start ' + hit.name + ': ' + clip(e.message, 80) }; } }
      const fg = await awaitFront(hit, activated ? 2500 : APP_FRONT_MS, ctx);
      ctx.target = { name: hit.name, process: expectedProc };
      if (fg) { ctx.fg = fg; await pointWindow(fg, hit.name); return { ok: true, verified: true, report: hit.name + ' is in front' + (fg.title ? ' ("' + clip(fg.title, 50) + '")' : ''), lookAfter: 150, settle: activated ? 600 : 1500, giveUp: 500 }; }
      return { ok: true, unverified: true, report: elevationNote + how + ' ' + hit.name + ', but its window is not in front yet; ' + (elevationNote ? 'minimize/close that Administrator window or click ' + hit.name : 'take a look before typing into it'), lookAfter: 400, settle: 2500, giveUp: 1500 };
    },

    async open_url(args, ctx) {
      let url = String(args.url || '').trim();
      // ms-settings: URIs open Windows Settings pages directly (e.g. ms-settings:colors)
      if (/^ms-settings:/i.test(url)) {
        try { await shell.openExternal(url); } catch (e) { return { ok: false, report: 'could not open ' + url + ': ' + clip(e.message, 80) }; }
        const target = { name: 'Settings', process: 'systemsettings' };
        ctx.target = target;
        const fg = await awaitFront(target, APP_FRONT_MS, ctx);
        if (fg) { ctx.fg = fg; await pointWindow(fg, 'Settings'); return { ok: true, report: 'opened ' + url + ' in Settings; it is in front', lookAfter: 500, settle: 2200, giveUp: 900 }; }
        return { ok: true, report: 'opened ' + url + ' in Settings, but the window is not in front yet; take a look', lookAfter: 400, settle: 2500, giveUp: 1500 };
      }
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
      try { const u = new URL(url); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw new Error('not a web address'); url = u.toString(); } catch (_) { return { ok: false, report: 'that is not a web address' }; }
      // The focus guard is on and this is what it keeps the person off (live
      // 2026-11-03: Hands reopened what the guard closed, in a second browser).
      { const line = refuseSite && refuseSite(url); if (line) return { ok: false, guarded: true, report: line }; }
      // A browser the user named, or one Hands opened in this task, gets the
      // address; otherwise the default browser (live 2026-10-11: "open Chrome
      // and search YouTube" opened Chrome and then YouTube in Firefox).
      const browser = browserFor(args.in || args.browser) || ctx.browser || null;
      let named = null, where = 'the default browser';
      if (browser && typeof launchBrowser === 'function') {
        try {
          let existingWindow = false;
          if (probe) {
            try {
              const foundWin = await probe.request('win.find', { name: browser.label }, 900);
              existingWindow = Boolean(foundWin && foundWin.found);
            } catch (_) { existingWindow = false; }
          }
          await launchBrowser(browser, url, { reuseExisting: existingWindow });
          named = browser;
          where = browser.label;
        }
        catch (e) { log('[hands] ' + browser.label + ' launch failed, default browser instead: ' + e.message); }
      }
      if (!named) await shell.openExternal(url);
      // Opened is not in front: wait for the browser window, and make it the
      // only window the next keys may go to.
      const target = await browserTarget(named);
      ctx.target = target;
      const fg = await awaitFront(target, APP_FRONT_MS, ctx);
      if (fg) { ctx.fg = fg; await pointWindow(fg, target.name); return { ok: true, report: 'opened ' + clip(url, 80) + ' in ' + where + '; ' + (fg.title ? '"' + clip(fg.title, 50) + '" is in front' : 'it is in front'), lookAfter: 500, settle: 2200, giveUp: 900 }; }
      return { ok: true, report: 'opened ' + clip(url, 80) + ' in ' + where + ', but the browser window is not in front; do not type yet: take a look, or open_app the browser', lookAfter: 400, settle: 2500, giveUp: 1500 };
    },

    async web_search(args, ctx) {
      const q = String(args.query || '').trim();
      if (!q) return { ok: false, report: 'search for what?' };
      return actions.open_url({ url: 'https://www.google.com/search?q=' + encodeURIComponent(q), in: args.in }, ctx).then((r) => Object.assign(r, { report: r.ok ? 'searched the web for "' + clip(q, 60) + '"; ' + r.report.replace(/^opened [^;]*;\s*/, '') : r.report }));
    },

    async find_files(args, ctx) {
      const q = cleanFileQuery(args.query);
      if (!q) return { ok: false, report: 'find what?' };
      const hits = await searchFiles(q, { kind: args.kind ? String(args.kind) : null, max: 8, signal:ctx.signal });
      ctx.files = hits;
      if (!hits.length) return { ok: true, report: (hits.partial?'Partial index. ':'')+'No indexed match for "' + clip(q, 50) + '"' };
      return { ok:true, report:(hits.partial?'Partial index. ':'')+'Found '+hits.length+': '+hits.map((h,i)=>(i+1)+'. '+h.path+' ('+h.when+')').join('; '),noLook:true };
    },

    async open_file(args, ctx) {
      if (args.path) {
        const home = os.homedir();
        const p = path.resolve(String(args.path).replace(/^~(?=[\\/]|$)/, home));
        const err = await openPath(p);
        if (err) return { ok: false, report: 'could not open it: ' + clip(err, 80) };
        const fg = await awaitFront({ name: path.basename(p) }, 3500, ctx);
        if (fg && fg.process) ctx.target = { name: path.basename(p), process: fg.process };
        return { ok: true, report: 'opened ' + path.basename(p), lookAfter: 600, settle: 2500 };
      }
      const i = Number(args.index) - 1;
      const hit = ctx.files && ctx.files[i];
      if (!hit) return { ok: false, report: 'no file number ' + args.index + ' in the last search' };
      if (hit.fuzzy) return {ok:false,report:'Only an approximate match. Ask for the exact name.'};
      const err = await openPath(hit.path,hit);
      if (err) return { ok: false, report: 'could not open it: ' + clip(err, 80) };
      const fg = await awaitFront({ name: hit.name }, 3500, ctx);
      if (fg && fg.process) ctx.target = { name: hit.name, process: fg.process };
      return { ok: true, report: 'opened ' + hit.name, lookAfter: 600, settle: 3000 };
    },

    async list_dir(args) {
      const home = os.homedir();
      const raw = String(args.path || 'Desktop').trim();
      const mapAlias = { desktop: path.join(home, 'Desktop'), documents: path.join(home, 'Documents'), downloads: path.join(home, 'Downloads'), home };
      const dir = mapAlias[raw.toLowerCase()] || path.resolve(raw.replace(/^~(?=[\\/]|$)/, home));
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { ok: false, report: 'folder not found: ' + clip(dir, 100) };
      const items = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 80).map((d) => {
        let size = '';
        if (!d.isDirectory()) { try { size = ' (' + Math.round(fs.statSync(path.join(dir, d.name)).size / 1024) + ' KB)'; } catch (_) {} }
        return (d.isDirectory() ? '[DIR] ' : '') + d.name + size;
      });
      return { ok: true, report: dir + ': ' + (items.length ? items.join(', ') : '(empty)'), noLook: true };
    },

    async read_file(args) {
      const home = os.homedir();
      const raw = String(args.path || '').trim();
      if (!raw) return { ok: false, report: 'which file path?' };
      const file = path.resolve(raw.replace(/^~(?=[\\/]|$)/, home));
      if (/\.(env|pem|key|pfx|p12)$/i.test(file) || /\bid_rsa\b/i.test(path.basename(file))) {
        return { ok: false, refused: 'password', report: 'that looks like a credential/key file; not read' };
      }
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { ok: false, report: 'file not found: ' + clip(file, 100) };
      const maxChars = Math.max(200, Math.min(12000, Number(args.max_chars) || 4000));
      const ext = path.extname(file).toLowerCase();
      let content = '';
      if (ext === '.docx') {
        const mammoth = require('mammoth');
        const out = await mammoth.extractRawText({ path: file });
        content = out && out.value ? out.value : '';
      } else if (ext === '.pdf') {
        const pdfParse = require('pdf-parse');
        const out = await pdfParse(fs.readFileSync(file));
        content = out && out.text ? out.text : '';
      } else {
        content = fs.readFileSync(file, 'utf8');
      }
      return { ok: true, report: 'read ' + path.basename(file) + ':\n' + String(content || '').slice(0, maxChars), noLook: true };
    },

    async write_file(args) {
      const home = os.homedir();
      const raw = String(args.path || '').trim();
      if (!raw) return { ok: false, report: 'missing file path' };
      let file = raw.replace(/^~(?=[\\/]|$)/, home);
      if (!path.isAbsolute(file)) file = path.join(home, 'Desktop', file);
      file = path.resolve(file);
      const rel = path.relative(home, file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return { ok: false, report: 'write_file only writes inside your home directory for safety' };
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const data = String(args.content || '');
      if (args.append) fs.appendFileSync(file, data, 'utf8'); else fs.writeFileSync(file, data, 'utf8');
      return { ok: true, report: (args.append ? 'appended ' : 'wrote ') + data.length + ' chars to ' + file, noLook: true };
    },

    async clipboard(args) {
      const act = String(args.action || 'read').toLowerCase();
      if (act === 'write') {
        const text = String(args.text || '');
        if (clipboardApi && typeof clipboardApi.writeText === 'function') clipboardApi.writeText(text);
        else await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value $env:NUS_CLIP'], { windowsHide: true, timeout: 4000, env: Object.assign({}, process.env, { NUS_CLIP: text }) }, (e) => e ? reject(e) : resolve()));
        return { ok: true, report: 'copied ' + text.length + ' chars to clipboard', noLook: true };
      }
      let out = '';
      if (clipboardApi && typeof clipboardApi.readText === 'function') out = clipboardApi.readText() || '';
      else out = await new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'], { windowsHide: true, timeout: 4000, encoding: 'utf8' }, (_e, s) => resolve(s || '')));
      return { ok: true, report: out ? 'clipboard: ' + clip(out, 1000) : 'clipboard is empty', noLook: true };
    },

    async window_control(args,ctx) {
      const act=String(args.action||'list').toLowerCase().replace(/^snap_(left|right)$/,'$1');
      if (!['list','focus','minimize','maximize','restore','close','left','right'].includes(act)) {
        return {ok:false,report:'Unsupported window action.'};
      }
      const request=(op,p)=>hands.request(op,{...p,selfPid,deadline:Date.now()+9000},12000);
      const desktop=require('../workflows/desktop-control').createDesktopControl({request,guard:refuseSite});
      const allowed=()=>!ctx.signal?.aborted;
      const plan=await desktop.prepare({op:act,name:String(args.name||'').trim().toLowerCase()},{fg:ctx.fg},allowed);
      if (act==='close') {
        const w=plan.slots[0].w;
        if (!ctx.validateField || w.hwnd!==ctx.fg?.hwnd || w.pid!==ctx.fg.pid || w.title!==ctx.fg.title) {
          return {ok:false,blocked:true,report:'Focus the intended window before approving a close.'};
        }
      }
      const r=await desktop.execute(plan,allowed,ctx.signal);
      return {ok:r.ok,verified:r.ok,report:r.message,noLook:act==='list',lookAfter:250,settle:900};
    },

    async system_info(_args, ctx) {
      const sig = ctx && ctx.signal;
      if (sig && sig.aborted) return { ok: false, report: 'stopped', noLook: true };
      const script = '$os=Get-CimInstance Win32_OperatingSystem; $cpu=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; $bat=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 EstimatedChargeRemaining; $d=Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { $_.DeviceID + " " + [math]::Round($_.FreeSpace/1GB,1) + "/" + [math]::Round($_.Size/1GB,1) + "GB" }; "CPU:" + [int]$cpu + "% RAM_free:" + [math]::Round($os.FreePhysicalMemory/1MB,2) + "/" + [math]::Round($os.TotalVisibleMemorySize/1MB,2) + "GB Disk:[" + ($d -join ", ") + "]" + $(if($bat){" Battery:" + $bat.EstimatedChargeRemaining + "%"}else{""})';
      const out = await new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 6000, encoding: 'utf8', ...(sig ? { signal: sig } : {}) }, (_e, s) => resolve(String(s || '').trim())));
      return { ok: Boolean(out), report: out || 'could not read system info', noLook: true };
    },

    async run_command(args, ctx) {
      const sig = ctx && ctx.signal;
      if (sig && sig.aborted) return { ok: false, report: 'stopped', noLook: true };
      const cmd = String(args.command || '').trim();
      if (!cmd) return { ok: false, report: 'missing command' };
      const encoded = Buffer.from(cmd, 'utf16le').toString('base64');
      return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8', ...(sig ? { signal: sig } : {}) }, (err, stdout, stderr) => {
          const text = String((stdout || '') + (stderr ? '\n' + stderr : '')).trim();
          if (err) resolve({ ok: false, report: sig && sig.aborted ? 'stopped' : 'command error: ' + clip(text || err.message, 600), noLook: true });
          else resolve({ ok: true, report: text ? clip(text, 2000) : 'command completed with no output', noLook: true });
        });
      });
    },

    async double_click(args, ctx) {
      return actions.click({ ...(args || {}), button: 'left', double: true }, ctx);
    },

    async right_click(args, ctx) {
      return actions.click({ ...(args || {}), button: 'right', double: false }, ctx);
    },

    async uia_act(args, ctx) {
      if (!nativeBridge || !nativeBridge.available()) {
        return { ok: false, report: 'native UIA action sidecar is unavailable; click by coordinates instead' };
      }
      const hwnd = (ctx && ctx.fg && ctx.fg.hwnd) || 0;
      const r = await nativeBridge.uiaAct(hwnd, {
        action: args.action || 'invoke',
        name: args.name || '',
        automationId: args.automationId || args.automation_id || '',
        value: args.value || ''
      }).catch(() => null);
      if (r && /password/i.test(String(r.error || ''))) return { ok: false, refused: 'password', report: 'that control is a private password field' };
      if (!r || !r.ok) return { ok: false, report: clip((r && r.error) || 'UIA control action failed', 120) };
      return { ok: true, report: `${r.acted || 'acted'} UIA control "${clip(r.name || args.name || args.automationId, 50)}"`, lookAfter: 200, settle: 1200 };
    },

    async dom_click(args, ctx) {
      const ext = (ctx && ctx.extensionBridge) || extensionBridge;
      const hasBridge = Boolean((ext && typeof ext.isConnected === 'function' && ext.isConnected()) || (ctx && ctx.browserEndpoint));
      if (typeof browserAct !== 'function' || !hasBridge) return { ok: false, report: 'browser CDP not attached on this window; click by x,y coordinates instead' };
      const res = await browserAct(ctx.browserEndpoint, { activeTitle: ctx.fg && ctx.fg.title, extensionBridge: ext, action: 'click', expectedName:ctx.domTarget?.name, expectedUrl:ctx.domUrl, controlId: args.control_id != null ? args.control_id : args.id, text: args.text });
      if (!res || !res.ok) return { ok: false, report: clip((res && (res.error || res.reason)) || 'dom click failed', 120) };
      return { ok: true, report: 'clicked DOM control "' + clip(res.label || args.control_id || args.text, 50) + '"', lookAfter: 200, settle: 1500 };
    },

    async dom_type(args, ctx) {
      const ext = (ctx && ctx.extensionBridge) || extensionBridge;
      const hasBridge = Boolean((ext && typeof ext.isConnected === 'function' && ext.isConnected()) || (ctx && ctx.browserEndpoint));
      if (typeof browserAct !== 'function' || !hasBridge) return { ok: false, report: 'browser CDP not attached on this window; click/type by x,y coordinates instead' };
      const res = await browserAct(ctx.browserEndpoint, { activeTitle: ctx.fg && ctx.fg.title, extensionBridge: ext, action: 'type', controlId: args.control_id != null ? args.control_id : args.id, text: String(args.text || ''), clear: Boolean(args.clear), submit: Boolean(args.submit) });
      if (res && res.refused) return { ok: false, refused: res.refused, report: 'private field refused' };
      if (!res || !res.ok) return { ok: false, report: clip((res && (res.error || res.reason)) || 'dom type failed', 120) };
      return { ok: true, report: 'typed into DOM "' + clip(res.label || args.control_id, 50) + '"' + (res.submitted ? ' and submitted' : ''), lookAfter: 250, settle: args.submit ? 2000 : 800 };
    },

    async dom_select(args, ctx) {
      const ext = (ctx && ctx.extensionBridge) || extensionBridge;
      const hasBridge = Boolean((ext && typeof ext.isConnected === 'function' && ext.isConnected()) || (ctx && ctx.browserEndpoint));
      if (typeof browserAct !== 'function' || !hasBridge) return { ok: false, report: 'browser CDP/extension unavailable for dom_select' };
      const res = await browserAct(ctx.browserEndpoint, { activeTitle: ctx.fg && ctx.fg.title, extensionBridge: ext, action: 'select', controlId: args.control_id != null ? args.control_id : args.id, text: String(args.option || args.text || '') });
      if (!res || !res.ok) return { ok: false, report: clip((res && (res.error || res.reason)) || 'dom select failed', 120) };
      return { ok: true, report: 'selected DOM option "' + clip(res.label || args.option || args.text, 50) + '"', lookAfter: 200, settle: 1200 };
    },

    async dom_scroll(args, ctx) {
      const ext = (ctx && ctx.extensionBridge) || extensionBridge;
      const hasBridge = Boolean((ext && typeof ext.isConnected === 'function' && ext.isConnected()) || (ctx && ctx.browserEndpoint));
      if (typeof browserAct !== 'function' || !hasBridge) return { ok: false, report: 'browser CDP/extension unavailable for dom_scroll' };
      const res = await browserAct(ctx.browserEndpoint, { activeTitle: ctx.fg && ctx.fg.title, extensionBridge: ext, action: 'scroll', text: String(args.direction || 'down') });
      if (!res || !res.ok) return { ok: false, report: clip((res && (res.error || res.reason)) || 'dom scroll failed', 120) };
      return { ok: true, report: res.label || 'scrolled page', lookAfter: 180, settle: 900 };
    },

    async browser_tab(args, ctx) {
      const ext = (ctx && ctx.extensionBridge) || extensionBridge;
      if (!ext || typeof ext.isConnected !== 'function' || !ext.isConnected()) {
        return { ok: false, report: 'NEXUS Chrome Extension is not connected' };
      }
      const act = String(args.action || 'list').toLowerCase();
      if (act === 'list') {
        const r = await ext.tabsList();
        const tabs = Array.isArray(r?.tabs) ? r.tabs.slice(0, 15).map((t) => `[${t.active ? '*' : ' '}] ${clip(t.title, 45)}`) : [];
        return { ok: !!(r && r.ok), report: tabs.length ? tabs.join(' | ') : 'no open tabs', noLook: true };
      }
      if (act === 'bookmarks') {
        const r = await ext.bookmarksSearch(args.query || '');
        return { ok: !!(r && r.ok), report: JSON.stringify((r?.items || []).slice(0, 8)), noLook: true };
      }
      if (act === 'history') {
        const r = await ext.historySearch(args.query || '');
        return { ok: !!(r && r.ok), report: JSON.stringify((r?.items || []).slice(0, 8)), noLook: true };
      }
      const r = await ext.tabsAct({ action: act, query: args.query || '', url: args.url || '', activeTitle: ctx.fg && ctx.fg.title });
      return r && r.ok ? { ok: true, report: `browser tab ${act}: ${clip(r.title || r.url || 'ok', 60)}`, lookAfter: 250, settle: 1000 } : { ok: false, report: (r && r.error) || 'browser tab action failed' };
    },

    async wait(args, ctx) {
      const ms = Math.max(0, Math.min(MAX_WAIT_S * 1000, Number(args.ms) || (Number(args.seconds) ? args.seconds * 1000 : 1000)));
      await waitSleep(ms, ctx && ctx.signal);
      return { ok: !(ctx && ctx.signal && ctx.signal.aborted), report: (ctx && ctx.signal && ctx.signal.aborted) ? 'stopped' : 'waited ' + (ms / 1000) + ' s', lookAfter: 0, settle: 500 };
    },

    async look() { return { ok: true, report: 'took a fresh look', lookAfter: 0, settle: 0 }; },
  };

  // Support canonical tool naming
  actions.type_text = actions.type;
  actions.press_keys = actions.press;

  async function run(name, args, ctx) {
    const fn = actions[name];
    if (!fn) return { ok: false, report: 'no such action "' + clip(name, 30) + '"' };
    try { return await fn(args || {}, ctx || {}); }
    catch (e) { say('[hands] ' + name + ' failed: ' + e.message); return { ok: false, report: name + ' failed: ' + clip(e.message, 100) }; }
  }

  return { run, names: Object.keys(actions), findElement, parseKeys };
}

module.exports = { createActions, createFileSearch, cleanFileQuery, createBrowserLaunch, createDefaultBrowser, browserFor, frontIs, parseKeys, findElement, fractionToPhys, HOME_FOLDERS, VK, MAX_TEXT, BROWSERS, APP_FRONT_MS };
