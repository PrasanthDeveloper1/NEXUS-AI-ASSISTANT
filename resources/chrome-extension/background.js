'use strict';
importScripts('page-tools.js');

// NEXUS Chrome MV3 Extension Bridge
// Connects over loopback WebSocket to the local NEXUS companion process and
// executes read-only AXTree inspection, DOM interactions, and tab commands on
// your already-authenticated Chrome tabs using chrome.debugger.

const BRIDGE_URLS = ['ws://127.0.0.1:41937', 'ws://127.0.0.1:41938'];
let ws = null;
let bridgeIdx = 0;
let attachedTabs = new Set();

chrome.debugger.onDetach.addListener((source) => {
  if (source && typeof source.tabId === 'number') {
    attachedTabs.delete(source.tabId);
  }
});

async function ensureAttached(tabId) {
  if (attachedTabs.has(tabId)) return true;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attachedTabs.add(tabId);
    return true;
  } catch (err) {
    const msg = String(err && err.message || err);
    if (/already attached/i.test(msg)) {
      attachedTabs.add(tabId);
      return true;
    }
    throw err;
  }
}

async function resolveTargetTab(activeTitle = '', explicitTabId = null) {
  const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
  if (!tab || !/^https?:\/\//i.test(tab.url || '') || (explicitTabId && tab.id !== explicitTabId)) return null;
  const want = activeTitle.toLowerCase().replace(/\s+[-–]\s+(google chrome|microsoft edge).*$/i,'').trim();
  return !want || want === String(tab.title || '').toLowerCase().trim() ? tab : null;
}

async function handleRpc(msg) {
  const { op, params = {} } = msg;

  if (op === 'ping') {
    return { ok: true, pong: true };
  }

  const scope = op.split('.')[0];
  if (['tabs', 'history', 'bookmarks'].includes(scope) && !(await chrome.storage.local.get(scope))[scope]) return {ok:false,error:'Enable this permission in extension options.'};
  if (op === 'tabs.list') {
    const tabs = await chrome.tabs.query({});
    return {
      ok: true,
      tabs: tabs.map((t) => ({ id: t.id, windowId: t.windowId, title: t.title || '', url: t.url || '', active: !!t.active, pinned: !!t.pinned }))
    };
  }

  if (op === 'tabs.act') {
    const act = String(params.action || '').toLowerCase();
    if (act === 'open' && /^https?:\/\//i.test(params.url)) {
      const created = await chrome.tabs.create({ url: params.url, active: true });
      return { ok: true, tab: { id: created.id, url: created.url } };
    }
    if (act === 'reopen_closed') {
      const restored = await chrome.sessions.restore();
      return { ok: !!restored, action: 'reopen_closed' };
    }
    if (act === 'switch') {
      const q = String(params.query || '').toLowerCase();
      const tabs = await chrome.tabs.query({});
      const target = (params.tabId ? tabs.find((t) => t.id === params.tabId) : null)
        || (q && tabs.filter(t => (t.title || '').toLowerCase() === q || (t.url || '').toLowerCase() === q).length === 1 && tabs.find(t => (t.title || '').toLowerCase() === q || (t.url || '').toLowerCase() === q));
      if (!target) return { ok: false, error: 'Matching browser tab not found' };
      await chrome.tabs.update(target.id, { active: true });
      await chrome.windows.update(target.windowId, { focused: true });
      return { ok: true, id: target.id, title: target.title };
    }
    if (act === 'close') {
      const target = await resolveTargetTab(params.activeTitle || '', params.tabId);
      if (!target) return { ok: false, error: 'No tab to close' };
      await chrome.tabs.remove(target.id);
      return { ok: true, closed: target.title };
    }
    if (act === 'pin' || act === 'unpin') {
      const target = await resolveTargetTab(params.activeTitle || '', params.tabId);
      if (!target) return { ok: false, error: 'No tab to pin/unpin' };
      await chrome.tabs.update(target.id, { pinned: act === 'pin' });
      return { ok: true, pinned: act === 'pin', title: target.title };
    }
    return { ok: false, error: `Unknown tabs.act action: ${act}` };
  }

  if (op === 'bookmarks.search') {
    const res = await chrome.bookmarks.search(String(params.query || ''));
    return { ok: true, items: res.slice(0, 15).map((b) => ({ title: b.title, url: b.url || '' })) };
  }

  if (op === 'history.search') {
    const res = await chrome.history.search({ text: String(params.query || ''), maxResults: 15 });
    return { ok: true, items: res.map((h) => ({ title: h.title || '', url: h.url || '' })) };
  }

  if (['cdp.call','page.read','page.act'].includes(op)) {
    if (op === 'cdp.call' && !['Accessibility.enable','Accessibility.getFullAXTree'].includes(params.method)) return {ok:false,error:'Method unavailable'};

    const tab = await resolveTargetTab(params.activeTitle || '', params.tabId || null);
    if (!tab || !tab.id) return { ok: false, error: 'No matching open Chrome tab' };
    if (/^(?:chrome|devtools|edge|about):/i.test(tab.url || '')) {
      return { ok: false, error: 'Protected internal browser page' };
    }
    await ensureAttached(tab.id);
    const method = op === 'cdp.call' ? params.method : 'Runtime.evaluate';
    const args = op === 'cdp.call' ? (method === 'Accessibility.enable' ? {} : {depth:6}) :
      {expression: op === 'page.read' ? PAGE_SUMMARY : pageAction(params), returnByValue:true};
    const result = await chrome.debugger.sendCommand({tabId:tab.id}, method, args);
    return { ok: true, tab: { id: tab.id, title: tab.title || '', url: tab.url || '' }, result };
  }

  return { ok: false, error: `Unknown op: ${op}` };
}

async function connectBridge() {
  const {pairingKey} = await chrome.storage.local.get('pairingKey');
  if (!/^[a-f0-9]{64}$/.test(pairingKey || '')) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const url = BRIDGE_URLS[bridgeIdx % BRIDGE_URLS.length];
  bridgeIdx++;
  try {
    const sock = new WebSocket(url);
    ws = sock;
    const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
    const client = hex(crypto.getRandomValues(new Uint8Array(32)));
    const key = crypto.subtle.importKey('raw', Uint8Array.from(pairingKey.match(/../g), x=>parseInt(x,16)), {name:'HMAC',hash:'SHA-256'},false,['sign']);
    let authenticated = false, answered = false;
    sock.onopen = () => sock.send(JSON.stringify({client}));
    sock.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { sock.close(); return; }
      if (!authenticated) {
        if (answered && msg.ready === true) { authenticated = true; return; }
        if (answered || !/^[a-f0-9]{64}$/.test(msg.challenge)) { sock.close(); return; }
        const proof = async role => hex(await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode([role,client,msg.challenge,'chrome-extension://' + chrome.runtime.id].join('|'))));
        if (await proof('server') !== msg.proof) { sock.close(); return; }
        answered = true;
        sock.send(JSON.stringify({proof: await proof('client')}));
        return;
      }
      if (!msg || msg.id == null) return;
      try {
        const res = await handleRpc(msg);
        sock.send(JSON.stringify({ id: msg.id, ...res }));
      } catch (err) {
        sock.send(JSON.stringify({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err) }));
      }
    };
    sock.onclose = () => {
      if (ws === sock || !ws) {
        ws = null;
        for (const tabId of attachedTabs) chrome.debugger.detach({tabId}).catch(() => {});
        attachedTabs.clear();
      }
    };
    sock.onerror = () => { try { sock.close(); } catch (_) {} };
  } catch (_) {}
}

chrome.alarms.create('nexus-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => connectBridge());
chrome.runtime.onStartup.addListener(() => connectBridge());
chrome.runtime.onInstalled.addListener(() => connectBridge());
connectBridge();

chrome.storage.onChanged.addListener(() => { if (ws) { ws.close(); ws = null; } connectBridge(); });
