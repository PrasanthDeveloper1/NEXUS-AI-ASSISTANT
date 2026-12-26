'use strict';
const {randomUUID}=require('crypto');
const {parse}=require('./query');
const {current}=require('./catalog');

// Only rank existing hits. A second decode cannot supply a path, selection,
// new action or approval. Never include folders above a hit in the prompt.
async function rankSpokenNames(r,spec,refine,signal) {
  if (!r.numberOnly || !refine || !spec.spoken || spec.action!=='find') return;
  const id=spec.query.match(/\b\d{4,}\b/)?.[0];
  if (!id) return;
  const stem=hit=>(hit.dir?hit.name:hit.name.replace(/\.[a-z0-9]{1,8}$/i,''))
    .replace(/[^a-zA-Z]+/g,' ').trim();
  const names=r.hits.slice(0,4).map(stem).filter(name=>name.length>=3 && name.length<=48);
  if (!names.length) return;
  const retry=await refine('Filenames: '+[...new Set(names)].join(', ')+'.',signal);
  if (signal.aborted || !retry || !/^find\b/i.test(retry)) return;
  const next=parse(retry,new Date(),true);
  if (next?.action!=='find' || next.content || !next.query?.split(' ').includes(id)) return;
  const label=next.query.replace(/\b\d{4,}\b/,'').trim();
  if (!names.some(n=>n.toLowerCase()===label)) return;
  const matching=r.hits.filter(hit=>stem(hit).toLowerCase()===label);
  if (matching.length!==1) return;
  r.hits=[matching[0],...r.hits.filter(hit=>hit!==matching[0])];
  r.hinted=stem(matching[0]);
}

function canOpen(hit) {
  return hit.dir || /\.(?:pdf|txt|md|docx|pptx|xlsx|odt|png|jpe?g|gif|webp|bmp|mp4|mkv|avi|mov|webm|mp3|wav|flac|m4a)$/i.test(hit.name);
}

function createController({client,shell,owner,busy,handsOn,roomMic,show,begin,end,flash,diagnostics=()=>'',edit}) {
  let results=null;
  let lastSearch='';
  function display(offset=0) {
    const r=results;
    const page=r.hits.slice(offset,offset+3);
    r.token=randomUUID();
    const lines=page.map((h,i)=>(offset+i+1)+'. '+(h.group?'Group '+h.group+' · ':'')+(h.dir?'Folder':'File')+'\n'+h.path);
    const actions=page.map((h,i)=>({id:'search-'+r.token+'-'+(offset+i+1),label:(r.action==='reveal'||!canOpen(h)?'Show ':'Open ')+(offset+i+1)}));
    if(offset+3<r.hits.length) actions.push({id:'search-'+r.token+'-next',label:'Next'});
    if(offset) actions.push({id:'search-'+r.token+'-first',label:'First'});
    if (r.cursor) actions.push({id:'search-'+r.token+'-older',label:'Search older'});
    if (edit && r.spec.transcript && (!page.length || page[0].fuzzy))
      actions.push({id:'search-'+r.token+'-edit',label:'Edit search'});
    r.offset=offset;
    const heading=!page.length?(r.cursor?'No matches in this batch.':'No verified matches.'):page[0].fuzzy?'Similar names · choose a result':
      r.matches>r.hits.length?'Top '+r.hits.length+' of '+r.matches+' matches':r.hits.length+' found';
    const notes=[r.scanning?(r.cached?'Refreshing saved index':'Indexing · partial results'):null,r.limited?'Index limit reached':null,
      r.homeOnly?'Home only':null,r.watchError?'Updates delayed':null,r.note].filter(Boolean);
    const title=r.hinted && !offset?'Possible voice match · '+r.hinted:'Number matches only · verify the name';
    const suggestion=r.voiceSuggestion && page.length?'Possible voice match · verify before opening':null;
    show([suggestion || (r.numberOnly && page.length ? title : heading),...lines,...notes].join('\n'),actions);
  }
  async function open(hit,reveal,signal) {
    if (!handsOn()) return show('Turn Hands on to open a result.');
    if (signal.aborted) return;
    if (!current(hit)) return show('That result moved or changed. Search again.');
    if (reveal || !canOpen(hit)) {
      shell.showItemInFolder(hit.path);
      show('Requested in Explorer · '+hit.path);
    } else {
      const error=await shell.openPath(hit.path);
      if (signal.aborted) return;
      if (error) return show('Could not open '+hit.name+'.');
      show('Opened '+hit.path);
    }
    client.remember(hit.path);
  }
  async function execute(spec,signal,refine) {
    if (spec.status) {
      const s=await client.status();
      if (!signal.aborted) show([s.scanning?(s.cached?'Refreshing saved index':'Indexing'):'Indexed',s.count+' items',s.roots?.join(', '),
        s.scanning?(s.visited||0)+' folders scanned in '+Math.round((s.elapsedMs||0)/1000)+'s':
          'Last completed '+new Date(s.completedAt).toLocaleTimeString(),
        lastSearch,Number.isFinite(s.heapMB)?'Index JS heap '+s.heapMB+' MiB':null,diagnostics(),
        s.limited?'Limit reached':null,s.missed?s.missed+' inaccessible entries':null,
        s.watchError?'Updates delayed':null,s.cacheError?'Cache unavailable':null].filter(Boolean).join(' · '));
      return;
    }
    if (spec.pick!=null) {
      if (!results || Date.now()-results.at>120000 || (spec.token && results.token!==spec.token)) return show('Search again to select a current result.');
      if (spec.pick==='edit' && spec.token && edit && results.spec.transcript) {
        const draft=results.spec.transcript;
        results=null;
        return edit(draft);
      }
      if (spec.pick==='next' && results.offset+3<results.hits.length) return display(results.offset+3);
      if (spec.pick==='first') return display();
      if (spec.pick==='older' && results.cursor) return execute({...results.spec,cursor:results.cursor},signal);
      const index=spec.pick || (results.hits.length===1 && results.matches===1 ? 1:0);
      const hit=results.hits[index-1];
      if (!hit) return display();
      if (!spec.token && (results.numberOnly || results.voiceSuggestion || hit.fuzzy) &&
          (index<=results.offset || index>results.offset+3 || !spec.pick)) return display(results.offset);
      const reveal=spec.action==='reveal'||(spec.token && results.action==='reveal');
      results=null;
      return open(hit,reveal,signal);
    }
    results=null;
    const started=performance.now();
    const {transcript,...lookup}=spec;
    if (spec.recent) {
      try {lookup.activity=await require('../context/recent').recentFiles(signal);}
      catch {if(!signal.aborted) show('Windows Recent Items is unavailable. Try searching by file name or modification date.');return;}
      if(signal.aborted) return;
    }
    const r=await client.search(lookup,signal);
    if (spec.recent) r.note='Based on the latest 300 Windows Recent shortcuts and indexed paths. Activity dates are estimates. Choose a result to open it.';
    if (signal.aborted) return;
    try {await rankSpokenNames(r,spec,refine,signal);} catch { /* Keep the original suggestions. */ }
    if (signal.aborted) return;
    const best=r.hits[0];
    lastSearch='Last search '+Math.round(performance.now()-started)+' ms (lookup '+r.ms+' ms)';
    const single=r.matches===1 || (spec.latest && r.hits.length>=2 && best.mtime>r.hits[1].mtime);
    if (spec.action!=='find' && single && best && !best.fuzzy && !r.scanning && !r.updating && !r.limited && !r.watchError && !spec.content && !spec.duplicates) {
      return open(best,spec.action==='reveal',signal);
    }
    results={...r,spec,action:spec.action,at:Date.now()};
    display();
  }
  function run(spec,source,refine) {
    if (source!=='typed' && roomMic()) {flash('Turn Open mic off for push-to-talk, or type your file search.');return true;}
    if (busy() || owner.active()) {flash('Another task is active.');return true;}
    const lease=owner.acquire('file search','Local files');
    begin();
    execute(spec,lease.signal,refine).catch(()=>{if(!lease.signal.aborted) show('Local search unavailable. Try again.');})
      .finally(()=>{lease.release();end();});
    return true;
  }
  return {
    runSpec:run,
    clear(){results=null;},
    visible(i) {
      if (!results || Date.now()-results.at>120000 || i<=results.offset || i>results.offset+3) return null;
      return results.hits[i-1];
    },
    route(text,source,refine) {
      const spec=/^(?:file search status|search index status)[.?!]?$/i.test(text.trim())?{status:true}:parse(text,new Date(),source==='voice');
      if (!spec || (spec.pick===0 && !results)) return false;
      if (spec.spoken && spec.action==='find') spec.transcript=text;
      return run(spec,source,refine);
    },
    button(id) {
      const m=/^search-([a-f0-9-]{36})-(\d+|next|first|older|edit)$/.exec(id);
      if (m) return run({token:m[1],pick:Number(m[2])||m[2]},'typed');
    }
  };
}
module.exports={createController,canOpen};
