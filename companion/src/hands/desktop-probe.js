'use strict';

const {execFile} = require('node:child_process');
const {createProbe} = require('../win/probe');
const {appOf} = require('./app-identity');

// Windows can report a separate WebView2 top-level window. Use the OS
// process relationship for identity, but never substitute the parent's
// window handle for mouse, keyboard, accessibility or read-back checks.
function readHost(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(null);
  const script = [
    "$ErrorActionPreference='Stop'",
    "$child=Get-CimInstance Win32_Process -Filter 'ProcessId=" + pid + "'",
    "if ($child.Name -ne 'msedgewebview2.exe') { exit 1 }",
    "$parent=Get-Process -Id $child.ParentProcessId",
    "if ($parent.StartTime -gt $child.CreationDate -or !$parent.MainWindowHandle.ToInt64()) { exit 1 }",
    "@{pid=$parent.Id;process=$parent.ProcessName;hwnd=$parent.MainWindowHandle.ToInt64()} | ConvertTo-Json -Compress"
  ].join(';');
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true, timeout:3500}, (err, out) => {
        try { resolve(err ? null : JSON.parse(out)); } catch { resolve(null); }
      });
  });
}

function normalizeWindow(w) {
  if (!w?.rect) return w;
  const r = w.rect;
  return {...w, rect:{...r, x:r.x ?? r.l, y:r.y ?? r.t}};
}

// Activating the outer frame of a hybrid app can leave its WebView behind
// other windows. Prefer its single, visible, content-sized child only if the
// system confirms the exact parent process AND window.
async function contentWindow(frame, windows, lookup = readHost) {
  const host = normalizeWindow(frame);
  const r = host?.rect;
  if (!host?.pid || !r?.w || !r.h || host.minimized) return frame;
  const candidates = windows.map(normalizeWindow).filter(w=>{
    const b=w.rect;
    return appOf(w)==='msedgewebview2' && !w.minimized && w.hwnd && w.pid &&
      b?.w >= r.w*0.75 && b.h >= r.h*0.65 && b.x >= r.x-2 && b.y >= r.y-2 &&
      b.x+b.w <= r.x+r.w+2 && b.y+b.h <= r.y+r.h+2;
  });
  if (candidates.length !== 1) return frame;
  const owner=await lookup(candidates[0].pid);
  return owner?.pid===host.pid && owner.hwnd===host.hwnd && appOf(owner)===appOf(host)
    ? candidates[0] : frame;
}

function enrichProbe(probe, findHost = readHost) {
  const request = probe.request.bind(probe);
  let cached;
  probe.request = async (op, params = {}, ms) => {
    const value = await request(op, params, ms);
    if (op === 'win.list' && value?.windows) return {...value, windows:value.windows.map(normalizeWindow)};
    if (op !== 'fg') return value;
    let fg = normalizeWindow(value);
    if (!fg?.hwnd || appOf(fg) !== 'msedgewebview2') return fg;
    const key = fg.pid + ':' + fg.hwnd;
    try {
      const hit = cached?.key === key && cached.expires > Date.now();
      const host = hit ? cached.host : await findHost(fg.pid);
      if (!host?.hwnd || !host.pid || !host.process || host.pid === params.ignorePid) return fg;
      const list = await request('win.list', {ignorePid:params.ignorePid || 0}, ms);
      if (!list?.windows?.some(w => w.pid === host.pid && w.hwnd === host.hwnd && appOf(w) === appOf(host))) {
        cached = null;
        return fg;
      }
      const current = normalizeWindow(await request('fg', params, ms));
      if (current?.hwnd !== fg.hwnd || current.pid !== fg.pid || appOf(current) !== appOf(fg)) return current;
      if (!hit) cached = {key, host, expires:Date.now()+15000};
      return {...current, rendererProcess:current.process, process:host.process, hostPid:host.pid, hostHwnd:host.hwnd};
    } catch { return fg; }
  };
  return probe;
}

function isShellWindow(fg) {
  if (!fg) return false;
  if (fg.isShell === true) return true;
  const cls = String(fg.className || '').trim();
  if (/^(?:Shell_TrayWnd|Shell_SecondaryTrayWnd|Progman|WorkerW)$/i.test(cls)) return true;
  const proc = String(fg.process || '').trim();
  const title = String(fg.title || '').trim();
  return /^explorer(?:\.exe)?$/i.test(proc) && !title;
}

function isExplorerFolderWindow(fg) {
  if (!fg?.hwnd) return false;
  if (isShellWindow(fg)) return false;
  const proc = String(fg.process || '').trim();
  if (!/^explorer(?:\.exe)?$/i.test(proc)) return false;
  const cls = String(fg.className || '').trim();
  return !cls || /^(?:CabinetWClass|ExploreWClass)$/i.test(cls);
}

function createDesktopProbe(opts) {
  const native = opts.nativeReadOnly;
  // Native foreground lookup doesn't accept ignorePid or return window class names.
  // Have the PowerShell probe look behind our own overlay and classify shell/taskbar windows.
  const view = native && {...native, fg: async ms => {
    const fg = await native.fg(ms);
    return fg?.pid === process.pid || fg?.minimized || isShellWindow(fg) ? null : fg;
  }};
  return enrichProbe(createProbe({...opts, nativeReadOnly:view}));
}

function distinctControls(rows) {
  const seen = new Set();
  return rows.filter(e => {
    if (!e?.rect) return false;
    const {x,y,w,h,width,height} = e.rect;
    if (![x,y,w ?? width,h ?? height].every(Number.isFinite)) return false;
    const key = JSON.stringify([e.type,e.name,e.automationId || '',x,y,w ?? width,h ?? height]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((e,i) => ({...e,id:i+1}));
}
module.exports = { createDesktopProbe, enrichProbe, distinctControls, contentWindow, isShellWindow, isExplorerFolderWindow };
