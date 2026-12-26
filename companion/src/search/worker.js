'use strict';
const { Catalog }=require('./catalog');
const channel=process.parentPort || require('worker_threads').parentPort;
const jobs=new Map();
let catalog,ready;
async function handle({id,type,options,spec,file}) {
  if (type==='cancel') { jobs.get(id)?.abort();return; }
  const job=new AbortController();
  jobs.set(id,job);
  try {
    let value;
    if (type==='start') {
      catalog=new Catalog(options);
      ready=catalog.start();
      await ready;
      value=catalog.status();
    } else if (type==='remember') {
      catalog.remember(file);
    } else if (type==='status') value=catalog.status();
    else if (type==='search') {
      // Give a cold start a short head start. Longer scans show partial results.
      if (!catalog.count && catalog.scanning) await Promise.race([ready,new Promise(r=>setTimeout(r,1200))]);
      job.signal.throwIfAborted();
      value=await catalog.search(spec,job.signal);
    }
    channel.postMessage({id,value});
  } catch(e) {channel.postMessage({id,error:e.name==='AbortError'?'Search stopped.':'Local search unavailable.'});}
  finally {jobs.delete(id);}
}
channel.on('message',m=>handle(process.parentPort?m.data:m));
