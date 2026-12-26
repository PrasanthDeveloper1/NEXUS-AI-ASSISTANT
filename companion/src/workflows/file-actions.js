'use strict';
const path=require('node:path');
const fs=process.versions.electron?require('original-fs'):require('node:fs');
const f=fs.promises;
const {createHash}=require('node:crypto');
const {identify,current,within}=require('../search/catalog');
const {parse}=require('../search/query');
const {EXT_ALIASES}=require('./explorer-workflows');

function check(ok,msg) { if (!ok) throw Error(msg); }
function clean(s) {return String(s||'').trim().replace(/^"([^"]+)"$/,'$1');}
function leaf(s) {
  const n=clean(s);
  check(n && n.length<=255 && !/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/.test(n) &&
    !/^(?:con|aux|prn|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(n) &&
    !/\b(?:and|then)\s+(?:delete|remove|copy|move|rename|open|run|send|create)\b/i.test(n),'Use a single valid Windows name.');
  return n;
}
function absent(p) {
  try {fs.lstatSync(p);} catch(e) {if(e.code==='ENOENT') return;throw e;}
  throw Error('Already exists. Choose a different name. '+p);
}
function guard(ok) {check(ok(),'Stopped.');}
function directory(p) {
  const d=identify(p);
  check(d?.dir,'Missing or linked folder. '+p);
  return d.identity;
}
// Bind approval and undo to the entire tree, including file versions.
async function snapshot(p,ok) {
  const hash=createHash('sha256');
  let count=0;
  async function walk(file) {
    guard(ok);
    check(++count<=20000,'Folder too large for one operation. Split it into smaller groups.');
    const st=identify(file);
    check(st,'Missing or linked item. '+file);
    hash.update(JSON.stringify([path.relative(p,file),st.identity,st.version]));
    if (st.dir) for (const n of (await f.readdir(file)).sort()) await walk(path.join(file,n));
    else if (count%64===0) await new Promise(r=>setImmediate(r));
  }
  await walk(p);
  return hash.digest('hex');
}
async function copyTree(src,dst,ok) {
  guard(ok);
  const st=identify(src);
  check(st,'Source changed. '+src);
  if (st.dir) {
    await f.mkdir(dst);
    const id=directory(dst);
    const entries=(await f.readdir(src)).sort();
    for (const n of entries) {
      check(directory(dst)===id,'Copy destination changed.');
      await copyTree(path.join(src,n),path.join(dst,n),ok);
    }
    check(directory(dst)===id && JSON.stringify((await f.readdir(dst)).sort())===JSON.stringify(entries),
      'Copy contents changed. Inspect the destination.');
  } else {
    await f.copyFile(src,dst,fs.constants.COPYFILE_EXCL);
    check(current({...st,path:src}) && identify(dst)?.size===st.size,'Could not verify copy. '+dst);
  }
}

function createFileActions({home,known,context,index,result,shell,move}) {
  const history=[];
  const protectedDirs=new Set([home,...Object.values(known)].map(p=>p.toLowerCase()));
  function safe(p,item=false) {
    check(path.isAbsolute(p) && within(home,p) &&
      !path.relative(home,p).split(path.sep).some(w=>/^(\.|appdata$)|[:\x00-\x1f\u202a-\u202e\u2066-\u2069]/i.test(w)) &&
      (!item || !protectedDirs.has(p.toLowerCase())),
      'Choose an ordinary item inside your user folders, outside hidden or system folders. '+p);
    return p;
  }
  function full(s) {
    check(!/(?:^|[\\/])\.\.?(?:[\\/]|$)|^[\\/]{2}/.test(s),'Give a full local path without parent shortcuts.');
    return safe(path.resolve(s));
  }
  async function prepare(req,target,ok,source) {
    if (req.error) throw Error(req.error);
    const steps=[],parents=new Map(),created=new Set(),outputs=new Set();
    let live,openDir,undo;
    function remember(p) {
      if (created.has(p)) return;
      const id=directory(safe(p));
      check(!parents.has(p) || parents.get(p)===id,'Parent changed during planning.');
      parents.set(p,id);
    }
    async function here() {
      if (!live) live=await context(target);
      check(live?.folder,'Focus one Explorer folder or supply a full path.');
      return safe(live.folder);
    }
    function reserve(p) {
      safe(p,true);leaf(path.basename(p));
      remember(path.dirname(p));
      if (!created.has(path.dirname(p))) absent(p);
      check(!outputs.has(p.toLowerCase()),'Duplicate destination. '+p);
      outputs.add(p.toLowerCase());
    }
    function makeDir(p) {
      reserve(p); created.add(p); steps.push({op:'mkdir',dst:p});
    }
    async function folder(raw,base,canCreate=false) {
      const s=clean(raw).replace(/^(?:my|the) /i,'');
      if (!s || /^(?:this|current|open|this open|current open) folder$/i.test(s)) return here();
      if (path.isAbsolute(s)) return full(s);
      const key=s.toLowerCase().replace(/ folder$/,'');
      if (Object.hasOwn(known,key)) return safe(known[key]);
      const isNew=/^(?:a )?new folder (?:named|called) /i.test(s);
      const name=leaf(isNew?s.replace(/^(?:a )?new folder (?:named|called) /i,''):s.replace(/ folder$/i,''));
      const p=safe(path.join(base||await here(),name),true);
      if (canCreate && (isNew || !fs.existsSync(p))) makeDir(p);
      return p;
    }
    async function add(op,src,dst) {
      guard(ok);
      if (src) {
        safe(src,true);remember(path.dirname(src));
        check(!dst || !within(src,dst),'Source and destination overlap.');
      }
      if (dst) reserve(dst);
      steps.push({op,src,dst,before:src?await snapshot(src,ok):undefined});
    }
    async function resolveSources() {
      if (req.from) {
        const from=await folder(req.from);
        remember(from);
        const filter=req.filter?.toLowerCase().replace(/^\./,'');
        const types=!filter||filter==='*'?null:Object.hasOwn(EXT_ALIASES,filter)?EXT_ALIASES[filter]:['.'+leaf(filter)];
        const files=(await f.readdir(from,{withFileTypes:true})).filter(e=>e.isFile() && !e.name.startsWith('.') &&
          (!types || types.includes(path.extname(e.name).toLowerCase()))).map(e=>path.join(from,e.name));
        if (req.latest) {
          const ranked=files.map(p=>({p,time:identify(p)?.mtime})).sort((a,b)=>b.time-a.time);
          check(ranked.length && ranked[0].time!==ranked[1]?.time,'No unique latest file.');
          return [ranked[0].p];
        }
        return files;
      }
      const s=clean(req.source).replace(/^(?:the|my) /i,'');
      if (/^selected (?:file|folder|item)s?$/i.test(s)) {
        const dir=await here();
        check(live.items?.length && live.items.every(p=>path.dirname(p)===dir),'Select items in a single verified Explorer window.');
        return live.items;
      }
      const pick=s.match(/^result (one|two|three|\d+)$/i);
      if (pick) {
        const hit=result(({one:1,two:2,three:3})[pick[1].toLowerCase()]||Number(pick[1]));
        check(hit && current(hit),'Choose a visible, current search result.');
        return [hit.path];
      }
      const literal=clean(s.replace(/^(?:file|folder|item) /i,''));
      if (path.isAbsolute(literal)) return [full(literal)];
      const rel=literal.match(/^(.+?) (?:in|from) (.+)$/i);
      if (rel) return [path.join(await folder(rel[2]),leaf(rel[1]))];
      if (!req.search && target?.isExplorer && !target.invalid) return [path.join(await here(),leaf(literal))];
      if (!req.search && target?.invalid) throw Error('Open Quick Ask again or give the full file path.');
      const spec=parse('Find '+(req.search||s),new Date(),source==='voice');
      check(spec?.action==='find' && spec.query && !spec.content && !spec.duplicates,'Give an exact path or search first.');
      const r=await index.search(spec);
      check(r.matches===1 && r.hits.length===1 && !r.hits[0].fuzzy && !r.scanning && !r.limited &&
        !r.updating && !r.watchError && current(r.hits[0]),'No unique verified result. Search first and specify a result number or full path.');
      return [r.hits[0].path];
    }
    if (req.op==='undo') {
      undo=history.at(-1);
      check(undo?.length,'No supported file operation to undo in this session. Restore recycled items from the Recycle Bin.');
      for (const step of [...undo].reverse()) {
        safe(step.src,true);remember(path.dirname(step.src));
        if (step.dst) reserve(step.dst);
        if (step.op==='rmdir') {
          check(directory(step.src)===step.id,'Created folder changed.');
          const children=(await f.readdir(step.src)).map(n=>path.join(step.src,n));
          check(children.every(p=>steps.some(s=>s.src===p)),'Created folder contains new items. Undo stopped.');
        }
        else check(await snapshot(step.src,ok)===step.before,'Item changed since the operation. Undo stopped.');
        steps.push(step);
      }
    } else if (req.op==='create') {
      const raw=clean(req.name);
      const absolute=path.isAbsolute(raw);
      check(!(absolute && req.dest),'Specify only one destination.');
      const dir=absolute?path.dirname(full(raw)):await folder(req.dest);
      let name=leaf(absolute?path.basename(raw):raw);
      if (req.kind==='text file' && !path.extname(name)) name+='.txt';
      const dst=path.join(dir,name);
      if (req.kind==='folder') makeDir(dst);
      else await add('create',null,dst);
    } else {
      const items=await resolveSources();
      check(items.length && items.length<=250,'Choose between 1 and 250 matching items per batch.');
      const base=path.dirname(items[0]);
      if (req.op==='rename') check(items.length===1,'Rename one item at a time.');
      if (/^(?:the |my )?selected (?:file|folder|item)$/i.test(req.source||''))
        check(items.length===1,'Select one item or request the selected items.');
      if (req.op==='organize') check(base.toLowerCase()!==home.toLowerCase(),'Choose a specific folder to organize.');
      if (req.op==='recycle') check(!req.dest || /^(?:the )?recycle bin$/i.test(req.dest),'Use the Recycle Bin only.');
      if (['move','copy'].includes(req.op)) {
        check(req.dest,'Specify the destination folder.');
        openDir=await folder(req.dest,base,true);
        check(!items.some(p=>within(p,openDir)),'Cannot transfer a folder inside itself.');
      }
      for (const src of items) {
        const st=identify(src);
        check(st,'Missing or unsupported source. '+src);
        if (/^(?:the |my )?(?:selected )?files?\b/i.test(req.source||'')) check(!st.dir,'Expected a file.');
        if (/^(?:the |my )?(?:selected )?folders?\b/i.test(req.source||'')) check(st.dir,'Expected a folder.');
        let name=path.basename(src),dir=openDir;
        if (req.op==='organize') {
          const ext=path.extname(src).slice(1).toUpperCase();
          dir=path.join(base,leaf(ext||'No extension'));
          if (!created.has(dir) && !fs.existsSync(dir)) makeDir(dir);
        }
        if (req.op==='rename' || req.rename) {
          if (req.op==='rename') dir=base;
          name=leaf(req.rename||req.dest);
          if (!st.dir && !path.extname(name)) name+=path.extname(src);
        }
        const op=['rename','organize'].includes(req.op)?'move':req.op;
        check(['move','copy','recycle'].includes(op),'Unsupported file action.');
        await add(op,src,dir?path.join(dir,name):null);
      }
    }
    const lines=steps.map(({op,src,dst},i)=>(i+1)+'. '+({mkdir:'Create folder',rmdir:'Remove empty folder',create:'Create empty file',move:'Move',copy:'Copy',recycle:'Recycle'})[op]+' '+(src||dst)+(src&&dst?'\n→ '+dst:''));
    if (req.open && openDir) lines.push('Open '+openDir);
    if (steps.some(s=>s.op==='recycle')) lines.push('Restore recycled items through the Windows Recycle Bin.');
    return {title:(undo?'Undo file operation':'Review file operation')+'\n'+lines.join('\n'),
      detail:'No overwrites. Check every path before pressing Yes.',confirm:true,firm:true,
      params:{steps,parents,live,undo,openDir:req.open?openDir:null}};
  }
  async function execute(plan,ok) {
    const {steps,parents,live,undo,openDir}=plan.params;
    const inverse=[];
    let done=0,active='';
    function verifyParent(p) {
      const dir=path.dirname(p);
      check(directory(dir)===parents.get(dir),'Parent folder changed. '+dir);
    }
    async function verify(step) {
      const {src,dst,before,id}=step;
      if (src) {
        verifyParent(src);
        check(id?directory(src)===id:await snapshot(src,ok)===before,'Source changed. '+src);
      }
      if (dst && parents.has(path.dirname(dst))) {verifyParent(dst);absent(dst);}
      guard(ok);
    }
    try {
      guard(ok);
      if (live) {
        const now=await context(live.target);
        check(now?.folder===live.folder && JSON.stringify(now.items)===JSON.stringify(live.items),'Explorer selection changed. Request the operation again.');
      }
      if (undo) check(undo===history.at(-1),'Undo changed.');
      for (const step of steps) await verify(step);
      for (const step of steps) {
        const {op,src,dst}=step;
        await verify(step);
        if (dst) {verifyParent(dst);absent(dst);}
        active=dst||src;
        if (op==='mkdir') {
          await f.mkdir(dst);
          const id=directory(dst);
          parents.set(dst,id);
          inverse.push({op:'rmdir',src:dst,id});
        } else if (op==='rmdir') {
          await f.rmdir(src); // exclusive to empty folders created by the plan
          absent(src);
        } else if (op==='recycle') {
          await shell.trashItem(src);
          absent(src);
        } else {
          if (op==='move') {
            const id=identify(src)?.identity;
            await move(src,dst);
            absent(src);
            check(id && identify(dst)?.identity===id,'Moved identity could not be verified.');
          } else if (op==='create') {
            await f.writeFile(dst,'',{flag:'wx'});
            const st=identify(dst);
            check(st && !st.dir && !st.size,'Could not verify empty file.');
          }
          else if (op==='copy') {
            await copyTree(src,dst,ok);
            check(await snapshot(src,()=>true)===step.before,'Source changed while copying.');
          } else throw Error('Unknown file operation.');
          if (!undo) inverse.push({op:op==='move'?'move':'recycle',src:dst,dst:op==='move'?src:null,before:await snapshot(dst,()=>true)});
        }
        if (undo) undo.pop();
        done++;
        active='';
      }
      if (openDir) {
        guard(ok);
        check(directory(openDir)===parents.get(openDir),'Destination changed before opening.');
        const error=await shell.openPath(openDir);
        check(!error,'Could not open '+openDir);
      }
      const last=steps.at(-1);
      const entity=last.dst?(identify(last.dst)?.dir?{folder:last.dst}:{file:last.dst}):{};
      return {ok:true,message:(undo?'Undid ':'Verified ')+done+' file step(s).\n'+(openDir||last.dst||last.src)+
        (last.op==='recycle' && !undo?'\nRestore using the Recycle Bin.':''),entity};
    } catch(e) {
      return {ok:false,message:done+' of '+steps.length+' steps verified. '+e.message+
        (active?'\nCheck for partial changes at '+active:'')+(inverse.length?'\nUndo last file operation is available for verified steps.':'')};
    } finally {
      if (undo && !undo.length) history.pop();
      if (!undo && (done || inverse.length)) {
        history.push(inverse);
        if (history.length>20) history.shift();
      }
    }
  }
  return {prepare,execute,clear(){history.length=0;}};
}
module.exports={createFileActions};
