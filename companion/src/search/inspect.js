'use strict';
// These operations are opt-in per query. Never put document contents in the catalog.
const fs=require('fs');
const crypto=require('crypto');
const path=require('path');
const {identify}=require('./catalog');
const {fold}=require('./query');

function unchanged(item) {
  const st=identify(item.path);
  return st && !st.dir && st.size===item.size && st.mtime===item.mtime && st;
}
async function duplicates(rows,signal,total) {
  const sizes=new Map(), candidates=[];
  let bytes=0, checked=0, skipped=0, group=0;
  for (const r of rows) {
    if (!sizes.has(r.size)) sizes.set(r.size,[]);
    sizes.get(r.size).push(r);
  }
  for (const [size,items] of sizes) {
    if (items.length<2) continue;
    const digests=new Map(), seen=new Set();
    for (const item of items) {
      signal?.throwIfAborted();
      const id=unchanged(item);
      if (!id || bytes+size>8*1024**3 || checked>=500) {skipped++;continue;}
      if (seen.has(id.identity)) continue; // hard links share storage
      seen.add(id.identity);bytes+=size;checked++;
      const hash=crypto.createHash('sha256');
      try {
        for await (const data of fs.createReadStream(item.path,{signal})) hash.update(data);
        const after=unchanged(item);
        if (after?.identity!==id.identity || after.version!==id.version) {skipped++;continue;}
        const digest=hash.digest('hex');
        if (!digests.has(digest)) digests.set(digest,[]);
        digests.get(digest).push({...item,checkedVersion:id.version,checkedIdentity:id.identity});
      } catch {signal?.throwIfAborted();skipped++;}
    }
    for (const matches of digests.values()) if (matches.length>1) {
      group++;
      for (const item of matches) candidates.push({...item,group});
    }
  }
  return {candidates,note:'Compared equal sizes by SHA-256. '+rows.length+' of '+total+' candidates, '+checked+' hash attempts, '+skipped+' skipped.'};
}
async function inspect(rows,spec,signal,total) {
  if (spec.duplicates) return duplicates(rows,signal,total);
  const {readSourceText}=require('../../home/folders');
  const {createEmbedder,dot}=require('../recall/embed');
  let model,query;
  if (spec.semantic) {
    const packaged=path.resolve(__dirname,'../../../..','embed-models','all-MiniLM-L6-v2');
    model=createEmbedder({threads:2,modelDir:fs.existsSync(path.join(packaged,'model_quantized.onnx'))?packaged:undefined});
    if (model.available()) try { [query]=await model.embed([spec.content]); } catch { query=null; }
  }
  const candidates=[];
  let checked=0;
  const words=[...new Set(spec.content.match(/[\p{L}\p{N}]{3,}/gu)||[])];
  for (const row of rows) {
    signal?.throwIfAborted();
    const id=unchanged(row);
    if (!id) continue;
    try {
      const text=fold(await readSourceText(row.folder,row.path));
      const after=unchanged(row);
      if (after?.identity!==id.identity || after.version!==id.version) continue;
      let score=text.includes(spec.content)?1:0;
      if (!score && query && text.trim()) {
        const vectors=await model.embed([text.slice(0,900),text.slice(900,1800)].filter(Boolean));
        const similarity=Math.max(...vectors.map(v=>dot(v,query)));
        // Reward shared words in addition to passage similarity. Do not rank
        // unrelated passages on the strength of a single common word.
        const shared=words.filter(w=>text.includes(w)).length;
        score=similarity+(shared>=2?0.12*shared/words.length:0);
      }
      if (score>=0.4) candidates.push({...row,score,checkedVersion:id.version,checkedIdentity:id.identity});
      checked++;
    } catch { /* encrypted, locked or malformed document */ }
  }
  candidates.sort((a,b)=>b.score-a.score);
  const mode=query?'Meaning from opening passages + text':spec.semantic?'Text only (model unavailable)':'Text';
  return {candidates,note:mode+' · checked '+checked+' of '+rows.length+' in this batch. '+(total-rows.length)+' older eligible documents. ≤8 MiB, first 750k characters.'};
}
module.exports={inspect};
