'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const {Catalog,current}=require('../companion/src/search/catalog');
const {parse}=require('../companion/src/search/query');
const {createClient}=require('../companion/src/search/client');
const {createController}=require('../companion/src/search/controller');
const {createForegroundOwner}=require('../companion/src/tasks/foreground-owner');
const {createFileSearch}=require('../companion/src/tools/desktop-helpers');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(t) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-search-'));
  const root=path.join(tmp,'data'),cache=path.join(tmp,'cache','index.jsonl');
  fs.mkdirSync(root);
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4}));
  function file(rel,data='example') {
    const p=path.join(root,rel);
    fs.mkdirSync(path.dirname(p),{recursive:true});
    fs.writeFileSync(p,data);
    return p;
  }
  const c=new Catalog({roots:[root],cache,watch:false});
  t.after(()=>c.stop());
  return {c,root,cache,file};
}
test('direct search prompts leave app, browser, creation and multi-step commands alone',()=>{
  for(const text of ['open Edge','open file explorer','open WhatsApp','open Downloads','search YouTube for videos','find videos online','create a folder named Test then open it','find my resume and send it','open C:\\Documents\\A.pdf']) assert.equal(parse(text),null,text);
  assert.equal(parse('open my latest resume PDF').query,'resume');
  assert.equal(parse('find all PDFs on D drive').drive,'D');
  assert.equal(parse('show videos larger than 1 GB').above,1073741824);
  assert.equal(parse('find my final year project').query,'final year project');
  assert.equal(parse('open the folder containing my resume').action,'reveal');
  assert.equal(parse('find my project.pdf').query,'project.pdf');
  assert.equal(parse('open result 2').pick,2);
  assert.equal(parse('open that file').pick,0);
  const week=parse('find the presentation I edited last week',new Date(2026,11,23));
  assert.equal(week.kind,'slides');
  assert.equal(week.from,+new Date(2026,11,14));
  assert.equal(week.until,+new Date(2026,11,21));
});
test('deep path, type, date, folder, accent, partial and typo matches',async t=>{
  const {c,file}=fixture(t);
  const pdf=file('Downloads/a/b/c/d/e/Final Year Project/Résumé.pdf');
  file('Documents/Resume.txt');
  file('node_modules/Resume.pdf');
  file('Documents/தமிழ்.txt');
  const yesterday=file('Pictures/Screenshot 01.png');
  const d=new Date();d.setDate(d.getDate()-1);
  fs.utimesSync(yesterday,d,d);
  await c.start();
  assert.equal((await c.search(parse('find resume PDF in Downloads'))).hits[0].path,pdf);
  assert.equal((await c.search(parse('find my resume'))).hits.length,2);
  assert.equal((await c.search(parse('find resme PDF'))).hits[0].fuzzy,true);
  assert.equal((await c.search(parse('find folder final year project'))).hits[0].dir,true);
  assert.equal((await c.search(parse("find yesterday's screenshots"))).hits[0].path,yesterday);
  assert.equal((await c.search(parse('find file தமிழ்'))).hits.length,1);
  const ac=new AbortController();ac.abort();
  await assert.rejects(c.search({query:'resume'},ac.signal),{name:'AbortError'});
});
test('local document content, equal sizes and duplicate hashes',async t=>{
  const {c,file}=fixture(t);
  file('a.txt','Artificial intelligence');file('b.md','Artificial intelligence');
  file('c.txt','x'.repeat(23));file('d.txt','other');
  await c.start();
  assert.equal((await c.search(parse('find a document containing artificial intelligence'))).hits.length,2);
  const dup=await c.search(parse('find duplicate documents'));
  assert.deepEqual(dup.hits.map(h=>h.name).sort(),['a.txt','b.md']);
  assert.ok(dup.hits.every(h=>h.group===1));
});
test('snapshot keeps names only, restores choices and drops deleted results',async t=>{
  const {c,root,cache,file}=fixture(t);
  const a=file('a/report.txt','private text');file('b/report.txt');
  await c.start();c.remember(a);await c.save();
  assert.ok(!fs.readFileSync(cache,'utf8').includes('private text'));
  const restored=new Catalog({roots:[root],cache,watch:false});
  t.after(()=>restored.stop());
  await restored.load();
  const hit=(await restored.search({query:'report'})).hits[0];
  assert.equal(hit.path,a);assert.ok(current(hit));
  fs.renameSync(a,a+'.old');file('a/report.txt','different');
  assert.ok(!current(hit));
  fs.unlinkSync(a);
  await restored.scan();
  const paths=(await restored.search({query:'report.txt'})).hits.map(h=>h.path);
  assert.equal(paths.includes(a),false);
  assert.deepEqual(paths.sort(),[a+'.old',path.join(root,'b/report.txt')].sort());
});
test('worker and Hands share live create, rename and delete updates',async t=>{
  const {root,file}=fixture(t);
  const client=createClient({roots:[root]});
  t.after(()=>client.close());
  await client.start();
  const search=createFileSearch({index:client});
  async function until(name,n) {
    for(let i=0;i<40;i++) {
      if ((await search(name)).length===n) return;
      await wait(100);
    }
    assert.fail('watch timeout '+name);
  }
  const a=file('TempAlpha.txt');
  await until('TempAlpha',1);
  const b=path.join(root,'NewReport.txt');
  fs.renameSync(a,b);await until('TempAlpha',0);await until('NewReport',1);
  fs.unlinkSync(b);await until('NewReport',0);
});
test('create, rename, move and delete reach search while the saved index is still refreshing',async t=>{
  const {c,root,cache,file}=fixture(t);
  file('A/seed.txt');
  await c.start();
  await c.save();
  // B was created while the app was closed and is absent from the snapshot.
  fs.mkdirSync(path.join(root,'B'));
  const restored=new Catalog({roots:[root],cache,watch:false});
  t.after(()=>restored.stop());
  let release,started;
  const paused=new Promise(resolve=>{started=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const read=restored.read.bind(restored);
  restored.read=async(dir,force)=>{
    if (dir===root && force) {started();await gate;}
    return read(dir,force);
  };
  const refresh=restored.start();
  async function verify(query,paths) {
    const r=await restored.search(parse('Find '+query));
    assert.equal(r.scanning,true);
    assert.deepEqual(r.hits.map(h=>h.path),paths);
    assert.equal(r.matches,paths.length,'no stale index rows for '+query);
  }
  try {
    await paused;
    const a=file('A/NX-7213-NEW-01.txt');
    restored.dirty.add(a);
    await verify('NX-7213-NEW-01',[a]);
    const b=path.join(root,'A','NX-7213-RENAMED-01.txt');
    fs.renameSync(a,b);
    restored.dirty.add(a);restored.dirty.add(b);
    await verify('NX-7213-NEW-01',[]);
    await verify('NX-7213-RENAMED-01',[b]);
    const dest=path.join(root,'B',path.basename(b));
    fs.renameSync(b,dest);
    restored.dirty.add(b);restored.dirty.add(dest);
    await verify('NX-7213-RENAMED-01',[dest]);
    fs.unlinkSync(dest);restored.dirty.add(dest);
    await verify('NX-7213-RENAMED-01',[]);
  } finally {release();await refresh;}
  assert.equal(restored.count,3);
});

test('a nested file event can arrive before the parent notification',async t=>{
  const {c,file}=fixture(t);
  await c.start();
  const p=file('new/deep/NX-7213-NEW-01.txt');
  c.dirty.add(p);
  await c.flush();
  assert.deepEqual((await c.search(parse('Find NX-7213-NEW-01'))).hits.map(h=>h.path),[p]);
  assert.equal(c.count,3);
});

test('a scan cannot overwrite newer changes in the directory being read',async t=>{
  const {c,root,file}=fixture(t);
  const old=file('old-7213.txt');
  await c.start();
  const original=fs.promises.readdir;
  let fresh;
  t.mock.method(fs.promises,'readdir',async(dir,options)=>{
    const entries=await original(dir,options);
    if (dir===root && !fresh) {
      fresh=file('fresh-7213.txt');
      fs.unlinkSync(old);
      c.dirty.add(fresh);c.dirty.add(old);
      await c.flush();
    }
    return entries;
  });
  await c.scan();
  const r=await c.search({query:'7213'});
  assert.equal(r.matches,1);
  assert.deepEqual(r.hits.map(h=>h.path),[fresh]);
  assert.equal(c.count,1);
});

test('a query racing the move notification returns the verified destination on its first response',async t=>{
  const {c,root,file}=fixture(t);
  const src=file('A/NX-7302.txt');
  await c.start();
  const dst=path.join(root,'NX-7302.txt');
  fs.renameSync(src,dst);
  c.watchers.push({close(){}});
  setImmediate(()=>{c.dirty.add(src);c.dirty.add(dst);});
  const response=await c.search(parse('Find NX-7302'));
  assert.equal(response.matches,1);
  assert.deepEqual(response.hits.map(h=>h.path),[dst]);
  assert.equal(response.updating,true);
});

test('Windows recursive notifications update nested files before and after scan completion',
  {skip:process.platform!=='win32'},async t=>{
  const {root,file}=fixture(t);
  const c=new Catalog({roots:[root]});
  t.after(()=>c.stop());
  const barrier=path.join(root,'barrier');
  fs.mkdirSync(barrier);
  let release,started;
  const paused=new Promise(resolve=>{started=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const read=c.read.bind(c);
  c.read=async(dir,force)=>{
    if (dir===barrier && force) {started();await gate;}
    return read(dir,force);
  };
  const refresh=c.start();
  async function check(expected) {
    const start=Date.now();
    let r;
    do {
      r=await c.search({query:'7213'});
      if (r.matches===expected.length && r.hits.length===expected.length &&
          r.hits.every(h=>expected.includes(h.path))) return;
      await wait(25);
    } while(Date.now()-start<3000);
    assert.fail('Expected '+expected+' but found '+r.hits.map(h=>h.path)+' matches='+r.matches);
  }
  let p;
  try {
    await paused;
    p=file('A/inner/new-7213.txt');
    await check([p]);
    assert.equal(c.status().scanning,true);
  } finally {release();await refresh;}
  await check([p]);
  const renamed=path.join(root,'A','inner','renamed-7213.txt');
  fs.renameSync(p,renamed);await check([renamed]);
  const moved=path.join(barrier,path.basename(renamed));
  fs.renameSync(renamed,moved);await check([moved]);
  fs.unlinkSync(moved);await check([]);
  assert.equal(c.count,3);
});

test('selection binds to result set, blocks replacement and reveals programs without running',async t=>{
  const {c,file}=fixture(t);
  const a=file('a/Resume.pdf');file('b/Resume.pdf');file('test.exe');
  await c.start();
  let card,allowed=true,room=false;
  const owner=createForegroundOwner(),opened=[],revealed=[];
  const ui=createController({client:c,owner,shell:{openPath:p=>{opened.push(p);return '';},showItemInFolder:p=>revealed.push(p)},
    busy:()=>false,handsOn:()=>allowed,roomMic:()=>room,begin(){},end(){},flash:text=>{card={text};},show:(text,actions)=>{card={text,actions};}});
  async function run(text,source='typed') {
    assert.equal(text.startsWith('search-')?ui.button(text):ui.route(text,source),true);
    while(owner.active()) await wait(5);
    return card;
  }
  const first=await run('open my resume PDF');
  assert.equal(opened.length,0);
  await run('find my resume');
  assert.match((await run(first.actions[0].id)).text,/again/);
  await run('find my resume');
  await run('open result 2');assert.equal(opened.length,1);
  await run('open test.exe');assert.equal(opened.length,1);assert.equal(revealed.length,1);
  allowed=false;await run('open test.exe');assert.equal(revealed.length,1);
  allowed=true;room=true;await run('open test.exe','voice');assert.equal(revealed.length,1);
  room=false;await run('find my resume','voice');
  const num=card.text.includes('1. File\n'+a)?1:2;
  assert.ok(card.text.includes(num+'. File\n'+a));
  fs.renameSync(a,a+'.old');file('a/Resume.pdf','changed');
  assert.match((await run('open result '+num)).text,/changed/);
  assert.equal(opened.length,1);
});

test('ARC Reactor and voice route literal names locally, including digits and mixed separators',async t=>{
  const {c,file,root}=fixture(t);
  const a=file('NEXUS-IDX-NEW-01.txt');
  file('NEXUS-SEARCH-PROJECT-01.txt');
  file('NEXUS-IDX-RENAMED-01.txt');
  const dir=path.join(root,'NEXUS-SEARCH-OPEN-01');
  fs.mkdirSync(dir);
  await c.start();
  const owner=createForegroundOwner(),opened=[];
  let card;
  const ui=createController({client:c,owner,shell:{openPath:p=>{opened.push(p);return '';}},
    busy:()=>false,handsOn:()=>true,roomMic:()=>false,begin(){},end(){},flash:assert.fail,
    show:(text,actions)=>{card={text,actions};}});
  async function ask(text,source='typed') {
    card=null;
    assert.equal(ui.route(text,source),true,text);
    while(owner.active()) await wait(5);
    return card.text;
  }
  assert.match(await ask('Find NEXUS-SEARCH-RENAMED-01'),/No verified/);
  assert.ok((await ask('Find NEXUS-IDX-RENAMED-01')).includes('RENAMED-01.txt'));
  assert.ok((await ask('Find NEXUS-IDX-NEW-01')).includes(a));
  const old=card.actions[0].id;
  fs.writeFileSync(a,'updated contents');
  assert.equal(ui.button(old),true);
  while(owner.active()) await wait(5);
  assert.match(card.text,/moved or changed/);
  assert.equal(opened.length,0);
  assert.ok((await ask('Find NEXUS SEARCH PROJECT zero one.','voice')).includes('PROJECT-01.txt'));
  assert.ok((await ask('Find folder NEXUS SEARCH OPEN zero one.','voice')).includes('Folder\n'+dir));
  await ask('Open result one','voice');
  assert.deepEqual(opened,[dir]);
});

test('voice suggests close names with exact digits, never auto-opens a corrected name',async t=>{
  const {c,file}=fixture(t);
  const wanted=file('Blue-Lantern-8537.txt');
  file('Blue-Lantern-8538.txt');
  file('Blue-Lantern-18537.txt');
  await c.start();
  const owner=createForegroundOwner(),opened=[];
  let card;
  const ui=createController({client:c,owner,shell:{openPath:p=>{opened.push(p);return '';}},
    busy:()=>false,handsOn:()=>true,roomMic:()=>false,begin(){},end(){},flash:assert.fail,
    show:text=>{card=text;}});
  for (const text of ['Find Blue Lantarn, eight five three seven.','Open file Blue Lantren 8 5 3 7.',
      'Find Blue Lantrn 8 five 3 seven.','Find Blue Lanttern 8,537.']) {
    assert.equal(ui.route(text,'voice'),true);
    while(owner.active()) await wait(5);
    assert.match(card,/Similar names/);
    assert.ok(card.includes(wanted),card);
    assert.doesNotMatch(card,/18537|8538/);
  }
  assert.equal(opened.length,0);
  assert.equal(ui.route('Open result one.','voice'),true);
  while(owner.active()) await wait(5);
  assert.deepEqual(opened,[wanted]);
  assert.equal((await c.search(parse('Find Blue Lantern 8539',new Date(),true))).hits.length,0);
  assert.equal((await c.search(parse('Find Blue Lantarn 8537'))).hits.length,0);
});

test('speech punctuation, uncertain identifiers and exact number boundaries',async t=>{
  const {c,file,root}=fixture(t);
  const wanted=file('Blue-Lantern-8537.txt');
  file('Blue-Lantern-18537.txt');
  file('Blue-Lantern-8538.txt');
  fs.mkdirSync(path.join(root,'Silver-Meadow-8537'));
  await c.start();
  const {voiceCommand}=require('../companion/src/app/voice-command');
  const owner=createForegroundOwner(),opened=[];
  let card;
  const ui=createController({client:c,owner,shell:{openPath:p=>{opened.push(p);return '';}},
    busy:()=>false,handsOn:()=>true,roomMic:()=>false,begin(){},end(){},flash:assert.fail,
    show:text=>{card=text;}});
  async function ask(s){
    const plan=voiceCommand(s);
    assert.ok(plan.local,s);
    assert.equal(ui.route(plan.text,'voice'),true);
    while(owner.active()) await wait(5);
    return card;
  }
  assert.ok((await ask('Find, blue, lantern, 8, 5, 3, 7.')).includes(wanted));
  assert.doesNotMatch(card,/Number matches/);
  for (const s of ['Find, ford, silver, silver, middle, 85, 3, 7.','Find folder silver, middle 8537.']) {
    assert.match(await ask(s),/Number matches only/);
    assert.match(card,/1\. Folder[\s\S]*Silver-Meadow-8537/);
    assert.doesNotMatch(card,/18537|8538/);
  }
  assert.doesNotMatch(card,/Lantern/);
  assert.match(await ask('Find new ladder 8 5 3 7'),/Number matches only/);
  for (const [retry,expected] of [['Open result 1','Number matches only'],['Find Blue Lantern 8538','Number matches only'],
      ['Find Silver Meadow 8537','Possible voice match · Silver Meadow'],['Find Blue Lantern, 8, 5, 3, 7.','Possible voice match · Blue Lantern']]) {
    let hint;
    assert.ok(ui.route('Find new ladder 8537','voice',async h=>{hint=h;return retry;}));
    while(owner.active()) await wait(5);
    assert.match(hint,/Blue Lantern/);
    assert.doesNotMatch(hint,/[\\\/\d]/);
    assert.ok(card.startsWith(expected),card);
    if (expected.endsWith('Meadow')) assert.ok(card.includes('1. Folder'));
    if (expected.endsWith('Lantern')) assert.ok(card.includes('1. File'));
  }
  assert.deepEqual(opened,[]);
  assert.equal((await c.search(parse('find new ladder 8537'))).matches,0);
  assert.equal((await c.search(parse('open file new ladder 8537',new Date(),true))).matches,0);
  await ask('Find Blue Lantern 8537.');
  await ask('Open, result won.');
  assert.deepEqual(opened,[wanted]);
});

test('voice-only recovery of misheard names and IDs requires an explicit visible choice',async t=>{
  const {c,root,file}=fixture(t);
  const wanted=path.join(root,'Silver-Meadow-8537');
  for (const dir of ['Silver-Meadow-8537','Silver-Meadow-18537','Silver-Meadow-8538',
    'Silver-Mountain-8537','Unrelated-8537','Copper-Valley-1062','Copper-Valley-2024',
    'Silver-Meadow-8-by-39','Silver-Meadow-A539']) fs.mkdirSync(path.join(root,dir));
  file('Silver-Meadow-8537.txt');
  await c.start();
  const {voiceCommand}=require('../companion/src/app/voice-command');
  const owner=createForegroundOwner(),opened=[];
  let card;
  const ui=createController({client:c,owner,shell:{openPath:p=>{opened.push(p);return '';}},
    busy:()=>false,handsOn:()=>true,roomMic:()=>false,begin(){},end(){},flash:assert.fail,
    show:text=>{card=text;}});
  async function ask(s) {
    const cmd=voiceCommand(s);
    assert.ok(cmd.local,s);
    assert.ok(ui.route(cmd.text,'voice'));
    while(owner.active()) await wait(5);
    return card;
  }
  for (const s of ['Find folder, silver, metao, A537.','Find folder, silver, meadow 8 by 37.',
      'Find folder Silver Meadow eight by three seven','Find folder Silver Metao']) {
    assert.match(await ask(s),/^Possible voice match/);
    assert.ok(card.includes(wanted),card);
    if (s.endsWith('Metao')) continue;
    assert.doesNotMatch(card,/18537|8538|Mountain|Unrelated|\.txt|2\. Folder/);
    await ask('Open it');
    assert.deepEqual(opened,[]);
  }
  assert.match(await ask('Find folder Copper Valley 1 oh 62'),/Copper-Valley-1062/);
  assert.match(await ask('Find folder Copper Valley 20 24'),/Copper-Valley-2024/);
  assert.match(await ask('Find folder Silver Meadow A539'),/^1 found[\s\S]*A539/);
  assert.match(await ask('Find folder Silver Meadow 8 by 39'),/^1 found[\s\S]*8-by-39/);
  for (const s of ['Find folder Silver Meadow 8 by 37 in Downloads','Find folder Silver Meadow B537',
    'Find folder Silver Meadow 8539','Open folder Silver Metao A537']) {
    const spec=parse(s,new Date(),true);
    assert.equal((await c.search(spec)).hits.length,0,s);
  }
  assert.equal((await c.search(parse('Find folder Silver Metao A537'))).hits.length,0);
  await ask('Find folder Silver Metao A537');
  assert.deepEqual(opened,[]);
  await ask('Open result one');
  assert.deepEqual(opened,[wanted]);
});

test('reject same-size edit and changed file after a watcher refresh',async t=>{
  const {c,file}=fixture(t);
  const a=file('sample.txt','first');
  await c.start();
  const hit=(await c.search(parse('Find sample'))).hits[0];
  fs.writeFileSync(a,'other');
  fs.utimesSync(a,new Date(),new Date(Date.now()-5000));
  c.dirty.add(a);await c.flush();
  assert.equal(current(hit),false);
  assert.ok(current((await c.search(parse('Find sample'))).hits[0]));
});

test('older document batches use a stable tie-breaker and stop at the last page',async t=>{
  const {c,file}=fixture(t);
  const stamp=new Date(2025,1,1);
  for(let i=0;i<131;i++){
    const p=file(String(i).padStart(3,'0')+'.txt',i===130?'unique phrase':'unrelated');
    fs.utimesSync(p,stamp,stamp);
  }
  await c.start();
  const spec=parse('Find a document containing unique phrase');
  const first=await c.search(spec);
  assert.equal(first.hits.length,0);assert.ok(first.cursor);
  const last=await c.search({...spec,cursor:first.cursor});
  assert.equal(last.hits[0].name,'130.txt');assert.equal(last.cursor,null);
});

test('watch bursts reconcile affected folders and finish without a permanent indexing state',async t=>{
  const {c,root,file}=fixture(t);
  await c.start();
  file('fresh/child/A.txt');
  c.pendingDirs.add(root);
  await c.flush();
  assert.equal((await c.search({query:'A.txt'})).hits.length,1);
  assert.equal(c.status().scanning,false);
  assert.ok(c.status().completedAt);
  c.reconcileSoon();
  const retry=c.retry;
  c.reconcileSoon();assert.equal(c.retry,retry);
});
