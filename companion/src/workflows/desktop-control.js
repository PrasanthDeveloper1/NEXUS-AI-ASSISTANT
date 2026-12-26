'use strict';

const {appMatchesName,appOf,APP_PROCESS_ALIASES}=require('../hands/app-identity');
const {knownApp,shortcutFor}=require('./desktop-request');
const {preview}=require('../hands/consent');
const fail=message=>({ok:false,message});
const done=message=>({ok:true,message});
const describe=w=>w.process+' — '+w.title;
const same=(w,f)=>w.hwnd===f?.hwnd && w.pid===f.pid && appOf(w)===appOf(f);
const current=name=>!name || /^(?:window|app|application|this|it|current|active|(?:this|current|active|currently active|focused) (?:window|app|application))$/.test(name);
function matches(w,name) {
  if (Object.hasOwn(APP_PROCESS_ALIASES,name)) return appMatchesName(w,name);
  return appMatchesName(w,name) || w.title.toLowerCase()===name ||
    w.title.toLowerCase().endsWith(' - '+name) && appOf(w).replace(/[^a-z0-9]/g,'')===name.replace(/[^a-z0-9]/g,'');
}
function choose(windows,name,fg) {
  if (current(name)) {
    const w=windows.find(w=>same(w,fg));
    if (!w || w.minimized || w.title!==fg.title) throw Error('The active window changed or could not be identified. Focus it and try again.');
    return w;
  }
  const hits=windows.filter(w=>matches(w,name));
  if (hits.length>1) throw Error('Several windows match '+name+'. Focus the intended one and say “this window”.');
  return hits[0];
}
function createDesktopControl({request,launch,appNames=()=>[],guard=()=>null}) {
  // Session only. No window titles, paths or content go into the switch history.
  let recent=[];
  function remember(w) {
    if (!w?.hwnd || !w.pid || w.pid===process.pid || w.isShell || !w.process) return;
    recent=[{hwnd:w.hwnd,pid:w.pid,process:w.process},...recent.filter(x=>!same(x,w))].slice(0,16);
  }
  async function list() {
    const r=await request('desktop.list',{});
    if (!r?.ok || !Array.isArray(r.windows)) throw Error('Windows did not return a window list.');
    return r.windows.filter(w=>w.hwnd && w.pid && w.process && w.title && w.pid!==process.pid && !/^(nexus|electron|msedgewebview2)$/i.test(appOf(w)));
  }
  async function prepare(p,target,allowed) {
    const plan={params:p,slots:[]};
    if (p.op==='media') return plan;
    const windows=await list();
    let fg=target?.invalid || target?.isShell ? null : target?.fg;
    if (fg?.hostHwnd && fg.hostPid) {
      // Use the verified host frame only for window management. Never retarget content input.
      if (['control','shortcut'].includes(p.op) && current(p.name)) throw Error('Cannot identify the active content window securely.');
      fg=windows.find(w=>w.hwnd===fg.hostHwnd && w.pid===fg.hostPid && appOf(w)===appOf(fg));
    }
    if (!allowed()) throw Error('Stopped.');
    if (p.op==='list') return {...plan,windows};
    if (p.op==='previous') {
      const front=choose(windows,'',fg);
      const eligible=w=>w && w.hwnd!==front.hwnd && (p.window || appOf(w)!==appOf(front));
      const other=recent.map(x=>windows.find(w=>same(w,x))).find(eligible) ||
        windows.find(w=>!w.minimized && !w.topmost && eligible(w));
      if (!other) throw Error('No previous application window is available.');
      remember(front);
      plan.slots.push({w:other});
    } else if (p.op==='minimizeAll') {
      const keep=p.except ? current(p.except) ? [choose(windows,'',fg)] : windows.filter(w=>matches(w,p.except)) : [];
      if (p.except && !keep.length) throw Error('Cannot identify '+p.except+'. No windows minimized.');
      if (keep.length && keep.every(w=>w.minimized)) throw Error('The window to keep is already minimized. Restore it first.');
      plan.keep=keep;
      plan.slots=windows.filter(w=>!w.minimized && !keep.includes(w)).map(w=>({w}));
      if (plan.slots.length) {
        plan.firm=true;
        plan.title='Minimize these '+plan.slots.length+' windows'+(p.except?' except '+p.except:'')+'?\n'+plan.slots.map(s=>describe(s.w)).join('\n');
      }
    } else {
      for (const name of p.names||[p.name]) {
        const w=choose(windows,name,fg);
        if (!w && !((p.launch || p.op==='open') && knownApp(name,appNames()))) throw Error('No open window matches '+name+'.');
        if (name && !['minimize','close'].includes(p.op) && guard(name)) throw Error('Focus guard blocks this application.');
        if (!w && preview({name:'open_app',args:{name}})) plan.firm=true;
        plan.slots.push({w,name});
      }
    }
    const [a,b]=plan.slots;
    if (b && p.op==='pair' && (a.name===b.name || (a.w && same(a.w,b.w)) ||
      (Object.hasOwn(APP_PROCESS_ALIASES,a.name) && Object.hasOwn(APP_PROCESS_ALIASES,b.name) &&
        APP_PROCESS_ALIASES[a.name].some(proc=>APP_PROCESS_ALIASES[b.name].includes(proc))))) throw Error('Choose two different application windows.');
    if (p.op==='control') {
      const info=await request('desktop.inspect',{target:a.w,label:p.label,type:p.type});
      if (!info.ok || !info.identity) throw Error(info.message||'No unique accessible control matched.');
      plan.identity=info.identity;
      plan.title='Use '+p.type+' “'+p.label+'” in '+describe(a.w)+'?';
      plan.firm=true;
    } else if (p.op==='shortcut') {
      const binding=shortcutFor(a.w,p.key);
      if (!binding) throw Error('That shortcut is not supported in '+a.w.process+'.');
      plan.key=binding[0];
      plan.title='Use '+plan.key+' ('+binding[1]+') in '+describe(a.w)+'?';
      plan.firm=true;
    } else if (p.op==='close') {
      plan.title='Close '+describe(a.w)+'?\nWindows may ask you to save changes.';
      plan.firm=true;
    } else if (p.op==='pair') {
      plan.title='Arrange side by side?\n'+[a,b].map((s,i)=>(i?'Right':'Left')+' — '+(s.w?describe(s.w):'Launch '+s.name)).join('\n');
      plan.firm=true;
    } else if (plan.firm && !plan.title) plan.title='Open '+p.name+'?';
    return plan;
  }
  async function execute(plan,allowed,signal) {
    const {params:p,slots}=plan;
    const progress=[];
    const stop=message=>fail([...progress,message].join('\n'));
    try {
      if (!allowed()) return stop('Stopped.');
      if (p.op==='list') return done(plan.windows.map(w=>describe(w)+(w.minimized?' (minimized)':'')).join('\n') || 'No application windows found.');
      if (p.op==='active') return done('Active window: '+describe(slots[0].w));
      if (p.op==='media') {
        const r=await request('desktop.media',{action:p.action});
        return r?.verified ? done(r.message) : stop(r?.message||'Playback change could not be verified.');
      }
      if (p.op==='minimizeAll' && !slots.length) return done('No other windows need minimizing.');
      const check=async ()=>{
        const live=await list();
        for (const w of [...slots.map(s=>s.w).filter(Boolean),...(plan.keep||[])]) {
          if (!live.some(l=>same(l,w) && l.title===w.title)) throw Error('A target window changed. Please repeat the request.');
        }
      };
      if (plan.firm) await check();
      for (const slot of slots) {
        if (!allowed()) return stop('Stopped.');
        if (!slot.w) {
          if (guard(slot.name)) return stop('Focus guard blocks this application.');
          const r=await launch(slot.name,signal);
          if (!r?.verified) return stop(r?.report||'Application launch could not be verified.');
          if (p.op==='open') return done(r.report);
          progress.push('Opened '+slot.name+'.');
          slot.w=choose(await list(),slot.name,null);
          if (!slot.w) return stop('Cannot identify the newly opened window.');
        }
      }
      if (p.op==='pair' && same(slots[0].w,slots[1].w)) return stop('The same window matched twice.');
      const steps=[];
      for (const [i,s] of slots.entries()) {
        if (!['minimize','minimizeAll','close'].includes(p.op) && (guard(s.w.process) || guard(s.w.title))) return stop('Focus guard blocks this application.');
        const action=p.op==='pair'?(i?'right':'left'):p.op==='minimizeAll'?'minimize':
          ['open','previous'].includes(p.op)?'focus':p.op;
        const args={target:s.w,action,key:plan.key,identity:plan.identity,label:p.label,type:p.type,
          anchor:p.op==='pair'?slots[0].w:undefined,keep:plan.keep};
        if (!allowed()) return stop('Stopped.');
        const r=await request('desktop.apply',args);
        if (!r?.verified) return stop(r?.message||'Could not verify '+action+' for '+s.w.process+'.');
        progress.push(r.message||action+' — '+s.w.process);
        steps.push(args);
      }
      if (steps.length>1 || p.op==='minimizeAll') {
        if (!allowed()) return stop('Stopped before the final check.');
        const r=await request('desktop.verify',{steps:steps.map(({action,target,anchor})=>({action,target,anchor})),keep:plan.keep});
        if (!r?.verified) return stop('The final layout changed or could not be verified.');
        return done(p.op==='pair'?'Arranged '+slots.map(s=>s.w.process).join(' and ')+' side by side.':'Minimized '+slots.length+' windows'+(p.except?', keeping '+p.except:'')+'.');
      }
      return done(progress.join('\n'));
    } catch(e) { return stop(e.message||'Could not verify the last step.'); }
  }
  return {prepare,execute,remember};
}
module.exports={createDesktopControl};
