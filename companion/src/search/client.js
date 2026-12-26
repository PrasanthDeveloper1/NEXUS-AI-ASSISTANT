'use strict';
const path=require('path');
const fs=require('fs');

function createClient(options) {
  let child,seq=0,ready;
  const pending=new Map();
  function close() {
    const old=child;
    child=null;
    for (const p of pending.values()) p.finish(null,'Local search stopped.');
    if (old) old.kill ? old.kill() : old.terminate();
  }
  function request(data,signal) {
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const cancel=()=>{
        child?.postMessage({type:'cancel',id});
        finish(null,'Search stopped.');
      };
      const finish=(value,error)=>{
        clearTimeout(timer);
        signal?.removeEventListener('abort',cancel);
        pending.delete(id);
        if (error) reject(Error(error)); else resolve(value);
      };
      // A scan can exceed ten minutes on a busy disk. Keep serving the
      // snapshot while progress is being reported instead of killing the index.
      const timer=data.type==='start'?null:setTimeout(cancel,120000);
      if (signal?.aborted) {finish(null,'Search stopped.');return;}
      signal?.addEventListener('abort',cancel,{once:true});
      pending.set(id,{finish});
      try { child.postMessage({...data,id}); } catch {finish(null,'Local search unavailable.');}
    });
  }
  function start() {
    if (child) return ready;
    const worker=path.join(__dirname,'worker.js');
    const proc=child=process.versions.electron
      ? require('electron').utilityProcess.fork(worker,[],{serviceName:'NEXUS file search'})
      : new (require('worker_threads').Worker)(worker);
    proc.on('message',({id,value,error})=>{if (child===proc) pending.get(id)?.finish(value,error);});
    proc.once('exit',()=>{if(child===proc) close();});
    proc.on('error',()=>{if(child===proc) close();});
    ready=request({type:'start',options});
    ready.catch(()=>{if(child===proc) close();});
    return ready;
  }
  return {start,close,
    search(spec,signal) {start();return request({type:'search',spec},signal);},
    status() {start();return request({type:'status'});},
    remember(file) {if(child) request({type:'remember',file}).catch(()=>{});},
    reset() {
      close();
      if (options.cache) fs.rmSync(options.cache,{force:true});
    }
  };
}
module.exports={createClient};
