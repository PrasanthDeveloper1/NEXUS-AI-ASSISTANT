'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {scope,resolveWindow,sameWindow}=require('./window');
const {controls}=require('./controls');
const {read,clean}=require('./read');
const {advise}=require('./advice');
const {verifyPoint}=require('./point');
const digest=value=>createHash('sha256').update(JSON.stringify(value??null)).digest('hex');
function stamp(data,items) {
  return {text:digest([data.source,data.text,data.restricted]),layout:digest(items.map(i=>[i.name,i.type,i.rect,i.disabled])),focus:digest(data.focus)};
}
function changes(a,b){
  if(!a) return 'No previous view for this window. Ask again after a change.';
  const parts=['text','layout','focus'].filter(k=>a[k]!==b[k]);
  return parts.length?'Changed · '+parts.join(', '):'No change detected in the available text, controls or focus.';
}
function createSession(d,now=Date.now) {
  let last,watch,timer,expiry;
  function clearPointer(){
    clearInterval(watch); clearTimeout(timer);
    if(watch) d.hide();
    watch=null;
  }
  function reset() {
    clearPointer();clearTimeout(expiry);last=null;
  }
  function current(){if(last && now()-last.at>=90000) reset();return last;}
  function monitor(fg,target) {
    let checking=false;
    const id=watch=setInterval(async()=>{
      if(checking || watch!==id) return;
      checking=true;
      try {
        const live=await d.foreground();
        if(!sameWindow(fg,live) || !await verifyPoint(d,live,target,AbortSignal.timeout(2600))) {
          if(watch===id) clearPointer();
        }
      } catch {if(watch===id) clearPointer();}
      finally {checking=false;}
    },1250);
    watch.unref?.();
    timer=setTimeout(clearPointer,18000);timer.unref?.();
  }
  async function run(req,target,signal) {
    clearPointer();
    const prior=current();
    const fg=await resolveWindow(d,target,signal);
    const key=digest(scope(fg));
    const previous=prior?.key===key?prior:null;
    if(!previous) reset();
    if(req.next && (!previous?.goal || (req.token && req.token!==previous.token)))
      return {message:'Start a guide with a goal in this window.'};
    const load=async()=>{
      const data=await read(d,fg,req,signal);
      const items=controls(data.elements);
      const state=stamp(data,items);
      await resolveWindow(d,{fg,folder:fg.folder},signal);
      return {data,items,state};
    };
    const {data,items,state}=await load();
    let result;
    if(req.change) result={message:changes(previous?.state,state)};
    else if(req.next && digest(previous.state)===digest(state))
      result={message:'I cannot see a change yet. Complete the indicated step or describe what happened.',goal:previous.goal};
    else {
      const start=now();
      result=await advise(d,req,data,items,previous,signal);
      signal.throwIfAborted();
      if(now()-start>400) {
        const fresh=await load();
        if(digest(state)!==digest(fresh.state)) {reset();return {message:'The screen changed while I was reading. Please ask again.'};}
      }
    }
    let bbox;
    if(result.target) {
      bbox=await verifyPoint(d,fg,result.target,signal);
      if(!bbox) {reset();return {message:'That control moved or is covered. Bring it into view and ask again.'};}
    }
    await resolveWindow(d,{fg,folder:fg.folder},signal);
    signal.throwIfAborted();
    if(req.next && current()!==prior) return {message:'That guide expired. Start again.'};
    const token=result.goal?randomUUID():null;
    last={key,state,at:now(),goal:clean(result.goal,400),step:result.goal?clean(result.message,240):'',token,fg:{hwnd:fg.hwnd,pid:fg.pid}};
    clearTimeout(expiry);expiry=setTimeout(reset,90000);expiry.unref?.();
    if(bbox) monitor(fg,result.target);
    return {bbox,message:result.message,token};
  }
  return {run,reset,clearPointer,guided:()=>!!current()?.token,valid:t=>!!t && current()?.token===t,pointing:()=>!!watch};
}
module.exports={createSession,stamp,changes};
