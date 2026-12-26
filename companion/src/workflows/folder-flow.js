'use strict';
const fs = require('node:fs');
const path = require('node:path');

function validFolderName(name) {
  return !!name && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

function folderRequest(text) {
  const ask = String(text || '').trim().replace(/^please\s+/i,'').replace(/[.!?]$/, '');
  if (/^(?:resume|continue)(?: the)? folder task$/i.test(ask)) return {resume:true};
  if (/^discard (?:the )?folder checkpoint$/i.test(ask)) return {discard:true};
  const end = ask.match(/\s*,?\s*(?:and\s+then|and|then)\s+(?:(pause)\s+before\s+opening|open)\s+it$/i);
  if (!end) return null;
  let head = ask.slice(0,end.index);
  const prefix = head.match(/^in (?:this|the) open (?:file explorer )?folder,?\s+/i);
  if (prefix) head = head.slice(prefix[0].length);
  const match = head.match(/^(?:create|make)\s+(?:a\s+)?(?:new\s+)?folder\s+(?:(?:named|called)\s+)?(.+)$/i);
  if (!match) return null;
  const target = match[1].replace(/\s+(?:in|inside)\s+(?:this|the|the current|the open|this open|the current open)\s+folder$/i,'').trim().replace(/^"([^"]+)"$/,'$1');
  const explicit = /^[a-z]:[\\/]/i.test(target);
  const name = explicit ? path.basename(target) : target;
  if (!validFolderName(name)) return {error:'Use one valid Windows folder name.'};
  return {name,parent:explicit ? path.dirname(target) : null,pause:!!end[1]};
}

// A correction changes only the leaf name of the pending create/open plan.
function folderCorrection(text) {
  const prefix = /^\s*correction\b[\s:,–-]*/i;
  if (!prefix.test(text)) return null;
  const command = text.replace(prefix, '').trim().replace(/[.!?]$/, '').replace(/\s+instead$/i, '');
  const match = /^(?:create|make)\s+(?:a\s+)?(?:new\s+)?folder\s+(?:(?:named|called)\s+)?(?:"([^"]+)"|([^"]+))$/i.exec(command);
  const name = (match?.[1] || match?.[2] || '').trim();
  if (!validFolderName(name) || (!match[1] && /\s+(?:and|then)\s+(?:open|create|delete)\b/i.test(name))) {
    return {error:'Original approval cancelled. Give the new folder name in a fresh create-and-open request.'};
  }
  return {name};
}

function identity(dir) {
  const st = fs.lstatSync(dir,{bigint:true});
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error('Expected an ordinary folder.');
  return [st.dev,st.ino,st.birthtimeNs].join(':');
}

const { isExplorerFolderWindow, isShellWindow } = require('../hands/desktop-probe');

function normalizeFolderPath(dir) {
  try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); }
}

function sameFolderPath(a, b) {
  if (!a || !b) return false;
  const na = normalizeFolderPath(a);
  const nb = normalizeFolderPath(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

async function verifyCapturedExplorerFolder(target, { getForeground, resolveExplorerFolder }) {
  if (typeof resolveExplorerFolder !== 'function') return null;
  if (target && target.invalid) return null;
  if (target) {
    if (!Number.isSafeInteger(target.id) || target.id <= 0) return null;
    if (!target.isExplorer || target.isShell || isShellWindow(target.fg) || !target.fg?.hwnd) return null;
    if (!target.folder || !path.isAbsolute(target.folder)) return null;
    const live = await resolveExplorerFolder(target.fg.hwnd);
    if (!live || !path.isAbsolute(live)) return null;
    return sameFolderPath(live, target.folder) ? live : null;
  }
  if (typeof getForeground !== 'function') return null;
  const fg = await getForeground();
  if (!isExplorerFolderWindow(fg)) return null;
  const live = await resolveExplorerFolder(fg.hwnd);
  return live && path.isAbsolute(live) ? live : null;
}

function createFolderFlow({checkpointFile,currentFolder,resolveTarget,openFolder}) {
  const load = () => fs.existsSync(checkpointFile) ? JSON.parse(fs.readFileSync(checkpointFile,'utf8')) : null;
  function save(value) {
    const tmp = checkpointFile + '.tmp';
    fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600});
    fs.renameSync(tmp,checkpointFile);
  }
  async function prepare(spec, { target = null } = {}) {
    if (spec.error) throw Error(spec.error);
    const saved = load();
    if (spec.discard || spec.resume) {
      if (!saved) throw Error('There is no pending folder to resume.');
      return {title:spec.discard?'Discard the saved folder task?':'Open the previously created folder?',detail:saved.target,params:{...spec,saved}};
    }
    if (saved) throw Error('A folder is waiting to open. Say “Resume folder task” or “Discard folder checkpoint”.');
    const parent = spec.parent || (typeof resolveTarget === 'function' ? await resolveTarget(target) : await currentFolder());
    if (!parent || !path.isAbsolute(parent)) throw Error('Could not verify the open File Explorer folder. Please give the full folder path instead. Nothing was created.');
    const base = fs.realpathSync.native(parent);
    const targetDir = path.join(base,spec.name);
    if (fs.existsSync(targetDir)) throw Error('That name already exists. Nothing was created.');
    return {title:'1. Create folder "'+spec.name+'"',detail:'Parent: '+base+'\n2. '+(spec.pause?'Pause, then open on resume: ':'Open: ')+targetDir,params:{...spec,base,target:targetDir,parentId:identity(base)}};
  }
  async function execute(plan,allowed) {
    if (!allowed()) return {ok:false,message:'Folder task stopped.'};
    const p=plan.params;
    let saved=load();
    if (p.resume || p.discard) {
      if (!saved || saved.target!==p.saved.target || saved.id!==p.saved.id) throw Error('The saved folder task changed.');
      if (p.discard) {fs.unlinkSync(checkpointFile);return {ok:true,message:'Checkpoint discarded. The folder was kept.'};}
    } else {
      if (saved || identity(p.base)!==p.parentId || fs.realpathSync.native(p.base)!==p.base) throw Error('The destination changed. Nothing created.');
      fs.mkdirSync(p.target); // exclusive: an existing directory is a collision
      saved={target:p.target,id:identity(p.target)};
      save(saved);
      if (p.pause) return {ok:true,message:'Folder created. Say “Resume folder task” to open it.'};
    }
    if (!allowed()) return {ok:false,message:'Folder saved for resume.'};
    if (!fs.existsSync(saved.target) || identity(saved.target)!==saved.id || fs.realpathSync.native(saved.target)!==saved.target) throw Error('The created folder is missing or was replaced. Opening stopped.');
    const error=await openFolder(saved.target);
    if (error) throw Error('Could not open the created folder. Say “Resume folder task” to retry opening.');
    for (let i=0;i<8 && allowed();i++) {
      const seen=await currentFolder();
      if (seen && allowed() && path.resolve(seen).toLowerCase()===saved.target.toLowerCase() && identity(saved.target)===saved.id) {
        fs.unlinkSync(checkpointFile);
        return {ok:true,message:'Opened '+saved.target,entity:{folder:saved.target}};
      }
      if(i<7) await new Promise(r=>setTimeout(r,200));
    }
    return {ok:false,message:'Folder created. Opening was not verified. Say “Resume folder task” to retry opening.'};
  }
  return {prepare,execute};
}
module.exports={folderRequest,folderCorrection,createFolderFlow,verifyCapturedExplorerFolder,sameFolderPath};
