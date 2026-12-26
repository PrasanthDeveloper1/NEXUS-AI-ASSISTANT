'use strict';
const path=require('node:path');
function sameWindow(a,b) {
  return !!(a?.hwnd && a.pid && Number(a.hwnd)===Number(b?.hwnd) && Number(a.pid)===Number(b.pid) &&
    a.process===b.process && a.title===b.title);
}
function scope(fg) {
  return [fg.pid,fg.hwnd,fg.process,fg.title,fg.folder].join('\0');
}
function describeWindow(fg) {
  const app=String(fg.process||'Application').replace(/\.exe$/i,'');
  const browser=/^(chrome|msedge|brave|firefox|opera|vivaldi)$/i.test(app);
  return [app,fg.title,fg.folder?'Folder '+fg.folder:'',browser?'Active browser window':''].filter(Boolean).join(' · ');
}
async function resolveWindow(d,target,signal) {
  signal.throwIfAborted();
  if(target?.invalid || target?.isShell || (target && !target.fg)) throw Error('Reopen input from the intended window.');
  const fg=await d.foreground();
  if(!sameWindow(fg,fg) || (target && !sameWindow(target.fg,fg))) throw Error('The active window changed. Ask again.');
  const explorer=d.explorer(fg);
  const folder=explorer?await d.folder(fg.hwnd):null;
  if(explorer && (!folder || (target && folder!==target.folder))) throw Error('Select a single Explorer folder in its own window.');
  signal.throwIfAborted();
  return {...fg,folder,explorer};
}
async function selection(d,fg) {
  if(fg.explorer) {
    const s=await d.selected(fg.hwnd);
    if (!s || s.folder!==fg.folder || !Array.isArray(s.items)) return '';
    return s.items.slice(0,10).map(item=>path.win32.basename(String(item.path||item))).join('\n');
  }
  const s=await d.probe('uia.selection',{max:2000},1800);
  return s && !s.refused && (!s.pid || s.pid===fg.pid) && (!s.hwnd || s.hwnd===fg.hwnd)?s.text||'':'';
}
module.exports={scope,sameWindow,resolveWindow,describeWindow,selection};
