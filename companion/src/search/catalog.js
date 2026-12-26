'use strict';
// Only the search child owns this catalog. Store the parent once per directory.
// Catalog paths always reference real files. Treat .asar archives as ordinary
// files and avoid Electron's archive resolution on every metadata lookup.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { fold, extensions, near } = require('./query');
const { similarity } = require('../reflex/soundslike');
const { spokenAlternative } = require('./spoken-alternative');
function suggestionScore(terms,name) {
  const words=name.split(/[^\p{L}\d]+/u).filter(w=>w.length>=3 && !/\d/.test(w));
  let score=0;
  for (const term of new Set(terms)) {
    if (!/^\p{L}{3,}$/u.test(term)) continue;
    if (words.includes(term)) score+=50;
    else if (term.length>=4 && term.length<=40 && words.some(w=>w.length<=40 &&
      w[0]===term[0] && similarity(term,w)>=.4)) score+=16;
  }
  return score;
}
const tick = () => new Promise(resolve=>setImmediate(resolve));
const skip = /^(?:\.|~\$|\$|Windows$|WindowsApps$|ProgramData$|Program Files(?: \(x86\))?$|AppData$|Recovery$|System Volume Information$|PerfLogs$|node_modules$|__pycache__$|hiberfil\.sys$|pagefile\.sys$|swapfile\.sys$)/i;
const key = p => process.platform==='win32'?p.toLowerCase():p;
const within = (base,p) => key(p)===key(base) || key(p).startsWith(key(base.endsWith(path.sep)?base:base+path.sep));
function fixedDrives() {
  if (process.platform!=='win32') return Promise.resolve([]);
  return new Promise(resolve=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq "Fixed" -and $_.IsReady } | ForEach-Object { $_.Name }'],
    {windowsHide:true,timeout:6000}, (err,out)=>resolve(err?[]:out.split(/\r?\n/).filter(d=>/^[a-z]:\\$/i.test(d)))));
}
function identify(file) {
  try {
    const s=fs.lstatSync(file,{bigint:true});
    if ((!s.isFile() && !s.isDirectory()) || !s.ino || key(fs.realpathSync.native(file))!==key(file)) return null;
    return { identity:[s.dev,s.ino,s.birthtimeNs].join(':'), dir:s.isDirectory(), size:Number(s.size),
      version:[s.size,s.mtimeNs,s.ctimeNs].join(':'), mtime:Number(s.mtimeMs) };
  } catch { return null; }
}
function current(hit) {
  const st=identify(hit.path);
  return Boolean(st && st.identity===hit.identity && st.dir===hit.dir &&
    (st.dir || (st.size===hit.size && st.mtime===hit.mtime && st.version===hit.version)));
}

class Catalog {
  constructor({roots,cache,limit=1200000,watch=true,home=os.homedir()}={}) {
    this.roots=roots;
    this.home=home;
    this.cache=cache;
    this.limit=limit;
    this.watch=watch;
    this.dirs=new Map();
    this.recent=new Map();
    this.count=0;
    this.scanning=true;
    this.cached=false;
    this.watchers=[];
    this.dirty=new Set();
    this.pendingDirs=new Set();
    this.reads=new Map();
    this.completedAt=0;
    this.visited=0;
    this.revision=0;
  }
  allowed(p) {
    if (!path.isAbsolute(p) || path.normalize(p)!==p || (this.cache && within(path.dirname(this.cache),p))) return false;
    return this.roots.some(root=>{
      if (!within(root,p)) return false;
      const parts=path.relative(root,p).split(path.sep);
      if (/^users$/i.test(parts[0]) && !within(this.home,p)) return false;
      return !parts.some(part=>skip.test(part) || part.includes(':'));
    });
  }
  status() {
    return {count:this.count,heapMB:Math.round(process.memoryUsage().heapUsed/1048576),scanning:this.scanning,limited:this.limited,missed:this.missed,
      watchError:this.watchError,cacheError:this.cacheError,roots:this.roots||[],cached:this.cached,
      visited:this.visited,completedAt:this.completedAt,elapsedMs:this.scanning && this.startedAt?Date.now()-this.startedAt:this.duration};
  }
  async start() {
    if (!this.roots) {
      const volumes=await fixedDrives();
      this.roots=[this.home,...volumes.filter(v=>!within(this.home,v))];
      this.homeOnly=!volumes.length;
    }
    this.roots=this.roots.map(r=>path.resolve(r));
    this.loading=!!this.cache;
    if (this.watch) for (const root of this.roots) {
      try {
        const watcher=fs.watch(root,{recursive:process.platform==='win32'||process.platform==='darwin'},(event,name)=>{
          if (!name) { this.reconcileSoon(); return; }
          const file=path.resolve(root,name);
          if (root!==this.home && this.homeWatched && within(this.home,file)) return;
          if (!this.allowed(file)) return;
          this.dirty.add(file);
          if (this.dirty.size>1024) {
            for (const item of this.dirty) this.pendingDirs.add(path.dirname(item));
            this.dirty.clear();
          }
          this.scheduleFlush();
        });
        if (root===this.home) this.homeWatched=true;
        watcher.on('error',()=>{
          if (root===this.home) this.homeWatched=false;
          this.watchError=true; this.reconcileSoon();
        });
        this.watchers.push(watcher);
      } catch { this.watchError=true; }
    }
    // Watch before restoring the snapshot. Replay queued changes after loading
    // so a cached row cannot overwrite a more recent notification.
    if (this.cache) {
      await this.load();
      this.cached=!!this.count;
      this.loading=false;
      if (this.dirty.size || this.pendingDirs.size) this.scheduleFlush();
    }
    await this.scan();
    if (this.watch && !this.stopped) this.timer=setInterval(()=>this.scan().catch(()=>{this.watchError=true;}),6*60*60*1000);
  }
  reconcileSoon() {
    // Coalesce watcher overflows. Repeated notifications must not put the
    // million-entry catalog into a continuous rescan loop.
    if (this.retry || this.stopped) return;
    const delay=Math.max(30000,(this.completedAt||Date.now())+15*60000-Date.now());
    this.retry=setTimeout(()=>{
      this.retry=null;
      if (this.running || Date.now()-this.completedAt<15*60000) return this.reconcileSoon();
      this.scan().catch(()=>{this.watchError=true;});
    },delay);
  }
  set(dir,rows) {
    this.unvisited?.delete(dir);
    const prev=this.dirs.get(dir);
    this.count+=rows.length-(prev?.length||0);
    this.dirs.set(dir,rows);
  }
  drop(dir) {
    const reading=this.reads.get(dir);
    if (reading) reading.removed=true;
    const rows=this.dirs.get(dir);
    if (!rows) return;
    this.dirs.delete(dir); this.count-=rows.length;
    for (const r of rows) if (r.dir) this.drop(path.join(dir,r.name));
  }
  async read(dir,force=false) {
    // A scan and a notification can request the same directory. Share the
    // enumeration, but let the full scan visit every child afterwards.
    const active=this.reads.get(dir);
    if (active) {
      await active.done;
      return force ? (this.dirs.get(dir)||[]).filter(r=>r.dir).map(r=>path.join(dir,r.name)) : [];
    }
    const state={changed:new Set()};
    this.reads.set(dir,state);
    try {
      state.done=this.enumerate(dir,force,state);
      return await state.done;
    } finally {this.reads.delete(dir);}
  }
  async enumerate(dir,force,state) {
    if (!this.allowed(dir) || !identify(dir)?.dir) {this.drop(dir);return [];}
    let entries;
    try {entries=await fs.promises.readdir(dir,{withFileTypes:true});}
    catch {this.missed++;this.drop(dir);return [];}
    const old=this.dirs.get(dir)||[];
    let rows=[];
    const sub=[], children=new Set();
    for (let i=0;i<entries.length;i++) {
      if (i>0 && i%128===0) { await tick(); if (this.stopped) return []; }
      const ent=entries[i];
      if (skip.test(ent.name) || (!ent.isDirectory() && !ent.isFile())) continue;
      const file=dir.endsWith(path.sep)?dir+ent.name:dir+path.sep+ent.name;
      if (ent.isDirectory() && !this.allowed(file)) continue;
      if (this.count-old.length+rows.length>=this.limit) {this.limited=true;break;}
      let st;
      try {st=fs.lstatSync(file);} catch {this.missed++;continue;}
      if (!st.isFile() && !st.isDirectory()) continue;
      if (st.isDirectory()) {
        children.add(ent.name);
        if (force || !this.dirs.has(file)) sub.push(file);
      }
      const lower=fold(ent.name);
      const previous=old[i];
      rows.push(previous && previous.name===ent.name && previous.dir===st.isDirectory() &&
        previous.size===st.size && previous.mtime===Math.trunc(st.mtimeMs) ? previous :
        {name:ent.name,lower:lower===ent.name?ent.name:lower,dir:st.isDirectory(),size:st.size,mtime:Math.trunc(st.mtimeMs)});
    }
    if (state.removed || this.stopped) return [];
    // Directory enumeration yields to the watcher. Preserve any newer rows
    // (including removals) instead of committing an out-of-date listing.
    if (state.changed.size) {
      const latest=this.dirs.get(dir)||[];
      const merged=rows.filter(r=>!state.changed.has(r.name));
      for (const row of latest) if (state.changed.has(row.name)) merged.push(row);
      rows=merged;
      children.clear();sub.length=0;
      for (const row of rows) {
        if (!row.dir) continue;
        children.add(row.name);
        const child=path.join(dir,row.name);
        if (force || !this.dirs.has(child)) sub.push(child);
      }
    }
    const available=this.limit-this.count+(this.dirs.get(dir)?.length||0);
    if (rows.length>available) {
      this.limited=true;
      rows.length=Math.max(0,available);
    }
    for (const r of old) if (r.dir && !children.has(r.name)) this.drop(path.join(dir,r.name));
    this.set(dir,rows);
    return sub;
  }
  async scan() {
    if (this.running || this.stopped) return;
    this.startedAt=Date.now();this.visited=0;
    this.running=this.scanning=true;this.missed=0;this.limited=false;
    this.unvisited=new Set(this.dirs.keys());
    try {
      const queue=[...this.roots], seen=new Set();
      for (let i=0;i<queue.length && !this.stopped;i++) {
        const dir=queue[i];
        queue[i]=null; // Release traversed paths during large scans.
        if (seen.has(key(dir))) continue;
        seen.add(key(dir));
        this.visited++;
        for (const child of await this.read(dir,true)) queue.push(child);
        if (this.limited) break;
      }
      // Only prune old snapshot entries. New subtrees may have appeared
      // after the scan had already visited their parent.
      for (const dir of this.unvisited) this.drop(dir);
      this.completedAt=Date.now();
      this.duration=this.completedAt-this.startedAt;
    } finally {
      this.unvisited=null;
      this.running=this.scanning=this.cached=false;
      this.scheduleSave();
      if (this.flushing || this.dirty.size || this.pendingDirs.size) await this.flush();
    }
  }
  scheduleFlush() {
    if (this.loading || this.flushing || this.flushTimer || this.stopped) return;
    this.flushTimer=setTimeout(()=>this.flush().catch(()=>this.reconcileSoon()),50);
  }
  // A recursive watcher can report a child first, or a change in a directory
  // created while NEXUS was closed. Link it to the nearest indexed ancestor.
  ensureParent(dir) {
    if (this.dirs.has(dir)) return true;
    if (!this.allowed(dir) || !identify(dir)?.dir) return false;
    if (!this.roots.some(root=>key(root)===key(dir))) {
      if (!this.ensureParent(path.dirname(dir)) || !this.update(dir)) return false;
    }
    this.set(dir,[]);
    this.pendingDirs.add(dir);
    return true;
  }
  update(file) {
    const parent=path.dirname(file), name=path.basename(file);
    const st=identify(file);
    if (!this.dirs.has(parent) && (!st || !this.ensureParent(parent))) return false;
    const rows=this.dirs.get(parent);
    const index=rows.findIndex(r=>r.name===name);
    this.reads.get(parent)?.changed.add(name);
    this.unvisited?.delete(parent);
    this.revision++;
    if (index!==-1 && rows[index].dir && !st?.dir) this.drop(file);
    if (!st) {
      if (index!==-1) {rows.splice(index,1);this.count--;}
      return false;
    }
    const item={name,lower:fold(name),dir:st.dir,size:st.size,mtime:st.mtime};
    if (index!==-1) rows[index]=item;
    else if (this.count<this.limit) {rows.push(item);this.count++;}
    else {this.limited=true;return false;}
    if (st.dir && !this.dirs.has(file)) this.pendingDirs.add(file);
    return true;
  }
  applyChanges(max) {
    while (this.dirty.size && max-->0 && !this.stopped) {
      const file=this.dirty.values().next().value;
      this.dirty.delete(file);
      this.update(file);
    }
  }
  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer=null;
    if (this.loading || this.stopped) return;
    if (!this.flushing) {
      this.flushing=this.drain().finally(()=>{
        this.flushing=null;
        if (!this.scanning) this.scheduleSave();
        if (this.dirty.size || this.pendingDirs.size) this.scheduleFlush();
      });
    }
    return this.flushing;
  }
  async drain() {
    while ((this.dirty.size || this.pendingDirs.size) && !this.stopped) {
      this.applyChanges(64);
      if (this.pendingDirs.size) {
        const dir=this.pendingDirs.values().next().value;
        this.pendingDirs.delete(dir);
        for (const child of await this.read(dir)) this.pendingDirs.add(child);
        this.revision++;
      }
      await tick();
    }
  }
  async load() {
    try {
      const lines=require('readline').createInterface({input:fs.createReadStream(this.cache),crlfDelay:Infinity});
      let header=true;
      for await (const line of lines) {
        const data=JSON.parse(line);
        if (header) {
          if (data.version!==1 || JSON.stringify(data.roots)!==JSON.stringify(this.roots)) break;
          this.recent=new Map(data.recent);header=false;continue;
        }
        const [dir,items]=data;
        if (!this.allowed(dir) || this.count+items.length>this.limit) continue;
        const rows=[];
        for (const [name,isDir,size,mtime] of items) {
          if (!name || skip.test(name) || /[:\\/]/.test(name)) continue;
          const lower=fold(name);
          rows.push({name,lower:lower===name?name:lower,dir:isDir,size,mtime});
        }
        this.set(dir,rows);
      }
    } catch (e) { if(e.code!=='ENOENT') {this.dirs.clear();this.count=0;this.recent.clear();} }
  }
  scheduleSave() {
    if (!this.cache || this.saveTimer || this.stopped) return;
    this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.save().catch(()=>{this.cacheError=true;});},this.saved?600000:5000);
  }
  async save() {
    if (this.saving) {this.scheduleSave();return;}
    this.saving=true;
    const tmp=this.cache+'.'+process.pid+'.tmp';
    let handle;
    try {
      await fs.promises.mkdir(path.dirname(this.cache),{recursive:true,mode:0o700});
      handle=await fs.promises.open(tmp,'w',0o600);
      let buf=JSON.stringify({version:1,roots:this.roots,recent:[...this.recent]})+'\n';
      for (const [dir,rows] of this.dirs) {
        buf+=JSON.stringify([dir,rows.map(r=>[r.name,r.dir,r.size,r.mtime])])+'\n';
        if (buf.length>128000) {await handle.writeFile(buf);buf='';}
      }
      await handle.writeFile(buf);
      await handle.close();handle=null;
      await fs.promises.rename(tmp,this.cache);
      this.cacheError=false; this.saved=true;
    } finally {await handle?.close();this.saving=false;}
  }
  stop() {
    this.stopped=true;
    for (const w of this.watchers) w.close();
    for (const t of [this.timer,this.retry,this.flushTimer,this.saveTimer]) clearTimeout(t);
  }
  remember(file) {
    this.recent.delete(file);
    this.recent.set(file,Date.now());
    if (this.recent.size>100) this.recent.delete(this.recent.keys().next().value);
    this.scheduleSave();
  }
  async search(spec,signal,start=performance.now(),retry=true) {
    signal?.throwIfAborted();
    if (!this.loading && (this.dirty.size || this.pendingDirs.size || this.flushing)) {
      // Prioritize recent file changes without blocking a query on a large
      // folder import. Unfinished updates must disable automatic opening.
      this.applyChanges(64);
      const pending=this.flush();
      await Promise.race([pending,new Promise(resolve=>setTimeout(resolve,100))]);
      signal?.throwIfAborted();
    }
    const revision=this.revision;
    const terms=fold(String(spec.query||'')).split(spec.spoken?/[\s_-]+/:/\s+/).filter(Boolean);
    const numeric=spec.spoken?terms.filter(t=>/^\d+$/.test(t)):[];
    const preferred=new Set([...this.recent.keys()].map(p=>path.dirname(p)));
    const ext=extensions[spec.kind];
    const top=[],max=spec.content?128:Math.min(50,Math.max(1,spec.max||12));
    const deep=spec.duplicates||spec.content;
    const cap=spec.duplicates?5000:spec.content?128:max+10;
    const activity=spec.recent?new Map():null;
    if (activity) for (const {file,at} of spec.activity||[]) {
      if (at>=spec.from && at<spec.until) activity.set(file.toLowerCase(),Math.max(at,activity.get(file.toLowerCase())||0));
    }
    const compare=(a,b)=>(activity?b.activity-a.activity:spec.latest || deep? b.mtime-a.mtime:0) ||
      (spec.content ? (a.path<b.path?-1:a.path>b.path?1:0) : b.score-a.score || b.mtime-a.mtime || a.name.localeCompare(b.name));
    let matches=0,checked=0;
    const partial=this.scanning;
    const cached=this.cached;
    const collect=async (fuzzy,digitsOnly=false,alternative=null)=>{
      for (const [dir,rows] of this.dirs) {
        if (++checked%8192===0) {await tick();signal?.throwIfAborted();}
        if (spec.drive && dir[0].toUpperCase()!==spec.drive) continue;
        if (spec.location && !dir.toLowerCase().split(path.sep).includes(spec.location)) continue;
        for (const r of rows) {
          if (++checked%8192===0) {await tick();signal?.throwIfAborted();}
          if (r.dir ? (spec.kind && spec.kind!=='folder') || deep || spec.above!=null || spec.below!=null : spec.kind==='folder') continue;
          if (ext && (!r.lower.includes('.') || !ext.has(r.lower.slice(r.lower.lastIndexOf('.')+1)))) continue;
          if (spec.extension && (r.dir || !r.lower.endsWith('.'+spec.extension))) continue;
          const used=activity?.get(path.join(dir,r.name).toLowerCase());
          if ((activity?!used:r.mtime<spec.from || r.mtime>=spec.until) || r.size<=spec.above || r.size>=spec.below) continue;
          if (spec.content && (!/\.(txt|md|pdf|docx)$/.test(r.lower) || r.size>8*1024*1024)) continue;
          const alternativeScore=alternative?.score(r.lower,r.dir);
          if (alternative && !alternativeScore) continue;
          if (!alternative && numeric.length && !numeric.every(t=>r.lower.includes(t) && r.lower.match(/\d+/g)?.includes(t))) continue;
          if (!alternative && !digitsOnly && terms.length && !terms.every(t=>r.lower.includes(t) || (fuzzy && t.length>=4 && !/\d/.test(t) &&
            r.lower.split(/[^\p{L}\d]+/u).some(w=>!/\d/.test(w) && near(t,w))))) continue;
          if (spec.content && spec.cursor && (r.mtime>spec.cursor.mtime ||
            (r.mtime===spec.cursor.mtime && path.join(dir,r.name)<=spec.cursor.path))) continue;
          matches++;
          const score=alternativeScore ?? (digitsOnly ? suggestionScore(terms,r.lower) :
            (r.lower===spec.query?100:terms.length && r.lower.startsWith(terms[0])?50:20));
          if (top.length>=cap && (deep||spec.latest) && r.mtime<top.at(-1).mtime) continue;
          if (!activity && top.length>=cap && !deep && !spec.latest && !preferred.has(dir)) {
            const last=top.at(-1);
            if (score<last.score || (score===last.score && r.mtime<last.mtime)) continue;
          }
          const file=path.join(dir,r.name);
          const item={...r,path:file,folder:dir,score:score+(this.recent.has(file)?12:0),fuzzy};
          if(activity) item.activity=used;
          if (top.length>=cap && compare(item,top.at(-1))>=0) continue;
          let lo=0,hi=top.length;
          while (lo<hi) {const mid=(lo+hi)>>1;if(compare(item,top[mid])<0) hi=mid;else lo=mid+1;}
          top.splice(lo,0,item);
          if (top.length>cap) top.pop();
        }
      }
    };
    await collect(false);
    if (!matches && !deep && terms.some(t=>t.length>=4 && !/\d/.test(t)) &&
        !terms.some(t=>/\d/.test(t) && !(spec.spoken && /^\d+$/.test(t)))) await collect(true);
    let note='',numberOnly=false,voiceSuggestion=false;
    if (!matches && !deep && spec.spoken && spec.action==='find') {
      const alternative=spokenAlternative(terms);
      if (alternative) {
        await collect(true,false,alternative);
        voiceSuggestion=matches>0;
      }
    }
    // A spoken identifier can survive even when both name words were lost.
    // Keep all filters and exact digit boundaries. Never auto-open a suggestion.
    if (!matches && !deep && spec.action==='find' && numeric.length===1 &&
        numeric[0].length>=4 && terms.every(t=>t===numeric[0] || /^\p{L}+$/u.test(t)) &&
        terms.some(t=>/^\p{L}{3,}$/u.test(t))) {
      await collect(true,true);
      numberOnly=matches>0;
    }
    let candidates=top;
    if (deep) ({candidates,note}=await require('./inspect').inspect(top,spec,signal,matches));
    const hits=[];
    for (const item of candidates) {
      const st=identify(item.path);
      if (!st || st.dir!==item.dir || (!st.dir && (st.mtime!==item.mtime || st.size!==item.size)) ||
        (item.checkedVersion && (item.checkedVersion!==st.version || item.checkedIdentity!==st.identity))) continue;
      hits.push({...item,...st,when:new Date(st.mtime).toISOString().slice(0,10)});
      if (hits.length>=max) break;
    }
    // An IPC query may beat Windows' notification for a just-completed move.
    // Give notifications one short turn on a miss or stale candidate. Only
    // repeat the name lookup if the catalog actually changed or has queued work.
    if (retry && !deep && this.watchers.length && (!hits.length || hits.length<Math.min(max,matches))) {
      await new Promise(resolve=>setTimeout(resolve,15));
      signal?.throwIfAborted();
      if (revision!==this.revision || this.dirty.size || this.pendingDirs.size || this.flushing) {
        const refreshed=await this.search(spec,signal,start,false);
        refreshed.scanning ||= partial;
        refreshed.updating=true;
        return refreshed;
      }
    }
    const last=top.at(-1);
    const cursor=spec.content && matches>top.length && last ? {path:last.path,mtime:last.mtime}:null;
    return {hits,cursor,numberOnly,voiceSuggestion,updating:revision!==this.revision||!!this.flushing||this.dirty.size>0||this.pendingDirs.size>0,
      matches:deep?candidates.length:matches,ms:Math.round(performance.now()-start),note,
      ...this.status(),scanning:partial||this.scanning,cached,homeOnly:this.homeOnly};
  }
}
module.exports={Catalog,identify,current,within,fixedDrives};
