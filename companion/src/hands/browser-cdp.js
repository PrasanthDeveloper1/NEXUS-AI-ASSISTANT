'use strict';

// Read-only local CDP observation inspired by browser-use. NEXUS still owns
// every click and keystroke through Hands, so CDP cannot bypass its guards.
function localEndpoint(value) {
  try {
    const url = new URL(String(value || ''));
    if (!/^https?:$/.test(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname)) return null;
    return url;
  } catch (_) { return null; }
}

function safeUrl(value) {
  try { const url = new URL(String(value || '')); return url.origin + url.pathname; } catch (_) { return ''; }
}

function cdpSession(wsUrl, fn, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    let socket, timer, nextId = 0, settled = false;
    const pending = new Map();
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const p of pending.values()) p.reject(error || new Error('CDP session closed'));
      pending.clear();
      try { if (socket && socket.readyState < 2) socket.close(); } catch (_) { /* best effort */ }
      if (error) reject(error); else resolve(value);
    };
    const call = (method, params = {}) => new Promise((res, rej) => {
      if (settled || !socket || socket.readyState !== 1) { rej(new Error('CDP socket not open')); return; }
      const id = ++nextId;
      pending.set(id, { resolve: res, reject: rej });
      socket.send(JSON.stringify({ id, method, params }));
    });
    try { socket = new WebSocket(wsUrl); } catch (error) { finish(error); return; }
    timer = setTimeout(() => finish(new Error('CDP timeout')), timeoutMs);
    socket.addEventListener('open', async () => {
      try {
        const result = await fn(call);
        finish(null, result);
      } catch (e) {
        finish(e);
      }
    }, { once: true });
    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch (_) { return; }
      if (!message || message.id == null || !pending.has(message.id)) return;
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message || 'CDP method error'));
      else item.resolve(message.result || {});
    });
    socket.addEventListener('error', () => finish(new Error('CDP socket error')), { once: true });
    socket.addEventListener('close', () => { if (!settled) finish(new Error('CDP socket closed')); }, { once: true });
  });
}

function cdpEvaluate(wsUrl, expression, timeoutMs) {
  return cdpSession(wsUrl, async (call) => {
    const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false });
    const remote = res && res.result;
    if (remote && remote.exceptionDetails) throw new Error('CDP evaluation failed');
    return remote && remote.value;
  }, timeoutMs);
}

const AX_INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio',
  'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'slider', 'spinbutton'
]);

function normalizeAxNodes(nodes = []) {
  const out = [];
  for (const n of nodes) {
    if (!n || n.ignored) continue;
    const role = String(n.role && n.role.value || '').toLowerCase();
    const name = String(n.name && n.name.value || '').trim().slice(0, 100);
    if (!AX_INTERACTIVE_ROLES.has(role) || !name) continue;
    if (/password|passcode|cvv|cvc|ssn|card.?number/i.test(name)) continue;
    if (!n.backendDOMNodeId) continue;
    out.push({
      axNodeId: n.nodeId,
      backendNodeId: n.backendDOMNodeId,
      role,
      name
    });
    if (out.length >= 60) break;
  }
  return out;
}

const PAGE_SUMMARY = `(() => {
  const vw = window.innerWidth || 1, vh = window.innerHeight || 1;
  const visible = e => { const r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>2 && r.height>2 && r.bottom>0 && r.right>0 && r.top<vh && r.left<vw && s.visibility!=='hidden' && s.display!=='none'; };
  const q = 'button,[role=button],a[href],input:not([type=password]),textarea,select,[role=textbox],[role=searchbox],[contenteditable="true"]';
  const controls = Array.from(document.querySelectorAll(q))
    .filter(visible).slice(0,80).map((e,i) => {
      const r = e.getBoundingClientRect();
      return {
        id:i+1,
        role:e.getAttribute('role')||e.tagName.toLowerCase(),
        name:String(e.getAttribute('aria-label')||e.innerText||e.getAttribute('placeholder')||e.getAttribute('title')||'').trim().slice(0,100),
        type:String(e.getAttribute('type')||''),
        value:e.tagName==='SELECT'?(e.options&&e.selectedIndex>=0?e.options[e.selectedIndex].text:''):'',
        checked:Boolean(e.checked),
        disabled:!!e.disabled,
        box:[+(r.left/vw).toFixed(3), +(r.top/vh).toFixed(3), +(r.width/vw).toFixed(3), +(r.height/vh).toFixed(3)]
      };
    });
  return {title:document.title, text:(document.body?.innerText||'').slice(0,3500), controls};
})()`;

async function findMatchingTabWs(endpoint, { timeoutMs = 1800, activeTitle = '' } = {}) {
  const root = localEndpoint(endpoint);
  if (!root) return { ok: false, reason: 'No local CDP endpoint is configured.' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(new URL('/json/list', root).href, { signal: controller.signal });
    if (!response.ok) return { ok: false, reason: 'The local browser endpoint returned ' + response.status + '.' };
    const raw = await response.json();
    const pages = (Array.isArray(raw) ? raw : []).filter((tab) => tab && tab.type === 'page' && tab.webSocketDebuggerUrl && !/^devtools:/i.test(tab.url || ''));
    const titleKey = String(activeTitle || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const matched = titleKey ? pages.filter((tab) => {
      const pageKey = String(tab.title || '').replace(/\s+/g, ' ').trim().toLowerCase();
      return pageKey && (titleKey.includes(pageKey) || pageKey.includes(titleKey));
    }).slice(0, 1) : pages.slice(0, 1);
    if (!matched.length) return { ok: false, reason: 'No CDP tab matched the current foreground window; no background tabs were read.' };
    const tab = matched[0];
    const ws = new URL(tab.webSocketDebuggerUrl);
    if (ws.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(ws.hostname)) {
      return { ok: false, reason: 'Non-local CDP websocket rejected.' };
    }
    return { ok: true, tab, wsUrl: ws.href };
  } catch (error) {
    return { ok: false, reason: error && error.name === 'AbortError' ? 'The local browser endpoint timed out.' : 'The local browser endpoint is unavailable.' };
  } finally { clearTimeout(timer); }
}

async function observeBrowser(endpoint, { timeoutMs = 1800, activeTitle = '', extensionBridge = null } = {}) {
  let tabMeta = null;
  let page = null;
  let axNodes = [];

  if (extensionBridge && typeof extensionBridge.isConnected === 'function' && extensionBridge.isConnected()) {
    try {
      const ev = await extensionBridge.callRpc('page.read', {activeTitle}, Math.min(timeoutMs, 1800));
      if (ev && ev.ok && ev.result && ev.result.result) {
        tabMeta = ev.tab || {};
        page = ev.result.result.value || null;
        try {
          await extensionBridge.cdpCall('Accessibility.enable', {}, { activeTitle, tabId: tabMeta.id }, 900);
          const ax = await extensionBridge.cdpCall('Accessibility.getFullAXTree', { depth: 6 }, { activeTitle, tabId: tabMeta.id }, 1200);
          if (ax && ax.ok && ax.result && Array.isArray(ax.result.nodes)) axNodes = normalizeAxNodes(ax.result.nodes);
        } catch (_) {}
      }
    } catch (_) {}
  }

  if (!tabMeta) {
    const found = await findMatchingTabWs(endpoint, { timeoutMs, activeTitle });
    if (!found.ok) return found;
    tabMeta = found.tab;
    try {
      await cdpSession(found.wsUrl, async (call) => {
        const ev = await call('Runtime.evaluate', { expression: PAGE_SUMMARY, returnByValue: true, awaitPromise: false });
        page = ev && ev.result && ev.result.value ? ev.result.value : null;
        try {
          await call('Accessibility.enable', {});
          const ax = await call('Accessibility.getFullAXTree', { depth: 6 });
          if (ax && Array.isArray(ax.nodes)) axNodes = normalizeAxNodes(ax.nodes);
        } catch (_) { /* optional AX tree when browser builds omit it */ }
      }, Math.min(timeoutMs, 1500));
    } catch (_) { /* the title remains useful */ }
  }

  const domControls = Array.isArray(page && page.controls) ? page.controls.slice() : [];
  const seenKeys = new Set(domControls.map((c) => (String(c.role || '') + ':' + String(c.name || '').toLowerCase()).trim()));
  for (const ax of axNodes) {
    const key = (ax.role + ':' + ax.name.toLowerCase()).trim();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    domControls.push({
      id: domControls.length + 1,
      ref: 'ax-' + ax.backendNodeId,
      backendNodeId: ax.backendNodeId,
      role: ax.role,
      name: ax.name,
      type: '',
      value: '',
      checked: false,
      disabled: false,
      box: [0, 0, 0, 0]
    });
    if (domControls.length >= 100) break;
  }

  return {
    ok: true,
    viaExtension: Boolean(extensionBridge && extensionBridge.isConnected()),
    tabs: [{
      id: tabMeta.id || null,
      title: String((page && page.title) || tabMeta.title || '').slice(0, 160),
      url: safeUrl(tabMeta.url),
      text: String(page && page.text || '').slice(0, 3500),
      controls: domControls,
      axNodes
    }]
  };
}

// Stagehand/Playwright-style accessible DOM + CDP AXTree interaction (password fields strictly blocked).
async function actBrowserControl(endpoint, { activeTitle = '', extensionBridge = null, action = 'click', expectedName, expectedUrl, controlId = null, backendNodeId = null, text = '', clear = false, submit = false, timeoutMs = 2500 } = {}) {
  const useExt = Boolean(extensionBridge && typeof extensionBridge.isConnected === 'function' && extensionBridge.isConnected());
  let found = null;
  if (!useExt) {
    found = await findMatchingTabWs(endpoint, { timeoutMs, activeTitle });
    if (!found.ok) return { ok: false, reason: found.reason };
  }
  const runCdpCall = async (fn) => {
    if (useExt) {
      return await fn((method, cdpParams = {}) => extensionBridge.cdpCall(method, cdpParams, { activeTitle }, timeoutMs).then((r) => {
        if (!r || !r.ok) throw new Error((r && r.error) || 'Extension CDP error');
        return r.result || {};
      }));
    }
    return await cdpSession(found.wsUrl, fn, timeoutMs);
  };
  const resolvedBackendId = backendNodeId || (typeof controlId === 'string' && /^ax-(\d+)$/i.test(controlId) ? Number(RegExp.$1) : null);
  const payload = JSON.stringify({ action, controlId, text, clear, submit, expectedName, expectedUrl });
  if (!useExt && resolvedBackendId) {
    try {
      const res = await runCdpCall(async (call) => {
        const node = await call('DOM.resolveNode', { backendNodeId: Number(resolvedBackendId) });
        const objectId = node && node.object && node.object.objectId;
        if (!objectId) return { ok: false, error: 'AX control could not be resolved' };
        const fn = await call('Runtime.callFunctionOn', {
          objectId,
          arguments: [{ value: { action, text, clear, submit } }],
          returnByValue: true,
          functionDeclaration: `function(p) {
            const el = this;
            const t = String(el.getAttribute && el.getAttribute('type') || '').toLowerCase();
            const nm = String((el.getAttribute && (el.getAttribute('name') || el.getAttribute('aria-label') || el.getAttribute('autocomplete'))) || '').toLowerCase();
            if (t === 'password' || /password|passcode|cvv|cvc|ssn|card.?number/.test(nm)) return { ok: false, refused: 'password', error: 'Refused private credential field' };
            if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' });
            const label = String((el.getAttribute && el.getAttribute('aria-label')) || el.innerText || (el.getAttribute && el.getAttribute('placeholder')) || '').trim().slice(0, 60);
            if (p.action === 'click') { if (el.focus) el.focus(); el.click(); return { ok: true, label }; }
            if (p.action === 'type') {
              if (el.focus) el.focus();
              const val = String(p.text || '');
              if (el.isContentEditable) { el.textContent = (p.clear ? '' : (el.textContent || '')) + val; }
              else {
                const nextVal = p.clear ? val : ((el.value || '') + val);
                const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) setter.call(el, nextVal); else el.value = nextVal;
              }
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return { ok: true, label, submitted: !!p.submit };
            }
            return { ok: false, error: 'Unsupported AX action' };
          }`
        });
        return fn && fn.result && fn.result.value ? fn.result.value : { ok: false, error: 'Empty AX action result' };
      }, timeoutMs);
      if (res && (res.ok || res.refused)) return res;
    } catch (_) { /* fall back to DOM selector execution below */ }
  }
  const expr = `(() => {
    const p = ${payload};
    const vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    const visible = e => { const r=e.getBoundingClientRect(), s=getComputedStyle(e); return r.width>2 && r.height>2 && r.bottom>0 && r.right>0 && r.top<vh && r.left<vw && s.visibility!=='hidden' && s.display!=='none'; };
    const q = 'button,[role=button],a[href],input:not([type=password]),textarea,select,[role=textbox],[role=searchbox],[contenteditable="true"]';
    const els = Array.from(document.querySelectorAll(q)).filter(visible).slice(0,80);
    let el = null;
    if (p.controlId != null && Number(p.controlId) >= 1 && Number(p.controlId) <= els.length) el = els[Number(p.controlId) - 1];
    if (!el && p.text && p.action === 'click') {
      const want = String(p.text).toLowerCase().trim();
      el = els.find(e => String(e.getAttribute('aria-label')||e.innerText||e.getAttribute('placeholder')||'').toLowerCase().includes(want)) || null;
    }
    if (p.action === 'scroll') {
      const amt = Math.round((window.innerHeight || 720) * 0.75) * (/up/i.test(String(p.text || '')) ? -1 : 1);
      window.scrollBy({ top: amt, behavior: 'instant' });
      return { ok: true, label: 'scrolled ' + (amt < 0 ? 'up' : 'down') };
    }
    if (!el) return { ok: false, error: 'DOM control not found on current viewport' };
    const t = String(el.getAttribute('type') || '').toLowerCase();
    const nm = String(el.getAttribute('name') || el.getAttribute('aria-label') || el.getAttribute('autocomplete') || '').toLowerCase();
    if (t === 'password' || /password|passcode|cvv|cvc|ssn|card.?number/.test(nm)) return { ok: false, refused: 'password', error: 'Refused private credential field' };
    if (p.action === 'click' && (!p.expectedName || String(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.title || '').trim() !== p.expectedName ||
        !p.expectedUrl || location.href.split(/[?#]/)[0] !== p.expectedUrl.split(/[?#]/)[0])) return {ok:false,error:'Browser target changed'};
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const label = String(el.getAttribute('aria-label')||el.innerText||el.getAttribute('placeholder')||'').trim().slice(0,60);
    if (p.action === 'click') { el.focus(); el.click(); return { ok: true, label }; }
    if (p.action === 'select' && el.tagName === 'SELECT') {
      const want = String(p.text || '').toLowerCase().trim();
      const opt = Array.from(el.options || []).find(o => String(o.text || o.value || '').toLowerCase().includes(want));
      if (!opt) return { ok: false, error: 'Option not found in dropdown' };
      el.value = opt.value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, label: opt.text || opt.value };
    }
    if (p.action === 'type') {
      el.focus();
      const val = String(p.text || '');
      if (el.isContentEditable) {
        if (p.clear) el.textContent = '';
        el.textContent = (p.clear ? '' : (el.textContent || '')) + val;
      } else {
        const nextVal = p.clear ? val : ((el.value || '') + val);
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, nextVal); else el.value = nextVal;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (p.submit) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        if (el.form && typeof el.form.requestSubmit === 'function') { try { el.form.requestSubmit(); } catch(_) {} }
      }
      return { ok: true, label, submitted: !!p.submit };
    }
    return { ok: false, error: 'Unsupported DOM action' };
  })()`;
  try {
    if (useExt) {
      const response = await extensionBridge.callRpc('page.act', {activeTitle,action,controlId,text,clear,submit,expectedName,expectedUrl}, timeoutMs);
      if (!response.ok) return response;
      const remote = response.result?.result;
      return (remote && remote.value) || { ok: false, error: 'Empty extension DOM response' };
    }
    const res = await cdpEvaluate(found.wsUrl, expr, timeoutMs);
    return res || { ok: false, error: 'Empty CDP response' };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : 'CDP action failed' };
  }
}

module.exports = { observeBrowser, actBrowserControl, localEndpoint };
