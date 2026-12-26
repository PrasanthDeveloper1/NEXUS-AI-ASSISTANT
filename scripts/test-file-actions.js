'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createFileActions}=require('../companion/src/workflows/file-actions');
const {fileRequest}=require('../companion/src/workflows/file-request');
const {createWorkflowRouter}=require('../companion/src/app/router');
const {createWorkflowRunner}=require('../companion/src/workflows/windows-templates');
const {Catalog,identify}=require('../companion/src/search/catalog');
const {parse}=require('../companion/src/search/query');

function fixture(t) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-actions-'));
  const at=(...p)=>path.join(home,...p);
  const known={downloads:at('Downloads'),documents:at('Documents'),desktop:at('Desktop')};
  Object.values(known).forEach(p=>fs.mkdirSync(p));
  const index=new Catalog({roots:[home],home,watch:false});
  t.after(()=>{index.stop();fs.rmSync(home,{recursive:true,force:true,maxRetries:3});});
  const opened=[],trash=[],cards=[];
  let live={folder:known.downloads,items:[]},yes=true,approve=()=>{};
  const shell={openPath:async p=>{opened.push(p);return '';},trashItem:async p=>{
    trash.push(p);fs.renameSync(p,at('recycled-'+trash.length));
  }};
  const move=process.platform==='win32'?createWorkflowRunner({homedir:home}).moveExclusive:fs.promises.rename;
  const actions=createFileActions({home,known,context:async()=>live,index,shell,move,
    result:i=>i===1?{path:at('Downloads/x.txt'),...identify(at('Downloads/x.txt'))}:null});
  const router=createWorkflowRouter({fileActions:actions,send:(k,c)=>{if(k==='guide:bubble') cards.push(c);},
    workflowPending:{cancel(){},ask:async card=>{assert.ok(card.firm);approve();return {answered:true,yes};}}});
  async function run(text,source='typed') {
    const params=fileRequest(text);
    assert.ok(params,text);
    await router.runMatchedWorkflow({id:'file_plan',params,title:'Files'},source);
    return cards.at(-1).text;
  }
  return {at,known,opened,trash,cards,actions,run,index,router,
    select:items=>{live={...live,items};},yes:v=>{yes=v;},approve:fn=>{approve=fn;}};
}
test('approval, selected rename, correct extension, changed context and undo',async t=>{
  const x=fixture(t),p=x.at('Downloads/x.txt');
  fs.writeFileSync(p,'one');x.select([p]);
  const request='Rename the selected file to Final Report';
  x.yes(false); assert.match(await x.run(request),/Cancelled/);
  assert.ok(x.cards[0].text.includes(p));
  x.yes(true);x.approve(()=>x.select([]));
  assert.match(await x.run(request),/selection changed/);
  x.approve(()=>{});x.select([p]);
  assert.match(await x.run(request,'voice'),/Verified/);
  assert.equal(fs.readFileSync(x.at('Downloads/Final Report.txt'),'utf8'),'one');
  assert.match(await x.run('Undo the last file operation'),/Undid/);
  assert.equal(fs.readFileSync(p,'utf8'),'one');
});
test('bulk preflight collision, exclusive moves, organization and recovery',async t=>{
  const x=fixture(t),a=x.at('Downloads/a.pdf'),b=x.at('Downloads/b.pdf');
  fs.writeFileSync(a,'a');fs.writeFileSync(b,'b');
  fs.writeFileSync(x.at('Documents/b.pdf'),'old');
  assert.match(await x.run('Move all PDF files from Downloads into Documents'),/Already exists/);
  assert.equal(x.cards.length,1);assert.ok(fs.existsSync(a));
  assert.match(await x.run('Organize my Downloads folder by file type'),/Verified 3/);
  assert.equal(fs.readFileSync(x.at('Downloads/PDF/a.pdf'),'utf8'),'a');
  assert.match(await x.run('Undo last file operation'),/Undid 3/);
  assert.ok(fs.existsSync(a) && fs.existsSync(b));
  assert.match(await x.run('Copy all PDF files from Downloads into a new folder named Reports'),/Verified 3/);
  assert.equal(fs.readFileSync(x.at('Downloads/Reports/b.pdf'),'utf8'),'b');
  assert.equal(fs.readFileSync(x.at('Documents/b.pdf'),'utf8'),'old');
});
test('create, copy tree, protect changed copies, recycle only after approval',async t=>{
  const x=fixture(t);
  assert.match(await x.run('Create a folder named Project Alpha on my desktop'),/Verified/);
  assert.match(await x.run('Create a text file named Sample in Documents'),/Verified/);
  assert.equal(fs.statSync(x.at('Documents/Sample.txt')).size,0);
  fs.writeFileSync(x.at('Desktop/Project Alpha/a.txt'),'abc');
  assert.match(await x.run('Copy folder Project Alpha from Desktop to Downloads'),/Verified/);
  fs.writeFileSync(x.at('Downloads/Project Alpha/a.txt'),'changed');
  assert.match(await x.run('Undo last file operation'),/changed/);
  assert.equal(x.trash.length,0);
  x.yes(false);await x.run('Delete folder Project Alpha in Downloads');
  assert.equal(x.trash.length,0);
  x.yes(true);assert.match(await x.run('Delete folder Project Alpha in Downloads'),/Verified/);
  assert.deepEqual(x.trash,[x.at('Downloads/Project Alpha')]);
  assert.match(await x.run('Permanently delete the selected file'),/disabled/);
});
test('stale paths, cancellation and changed source cannot execute approved plan',async t=>{
  const x=fixture(t),p=x.at('Downloads/x.txt');
  fs.writeFileSync(p,'before');
  x.approve(()=>fs.writeFileSync(p,'changed'));
  assert.match(await x.run('Copy result one to Documents'),/Source changed/);
  x.approve(()=>x.router.cancel());
  assert.match(await x.run('Move file x.txt from Downloads to Documents'),/stopped/i);
  assert.ok(fs.existsSync(p) && !fs.existsSync(x.at('Documents/x.txt')));
  assert.match(await x.run('Create a file named ..\\escape.txt in Documents'),/valid Windows/);
  assert.match(await x.run('Create a file named CON.txt in Documents'),/valid Windows/);
});
test('compound indexed search creates, copies, verifies and opens only after consent',async t=>{
  const x=fixture(t);
  fs.writeFileSync(x.at('Downloads/Day 4.pptx'),'test');
  await x.index.start();
  const request='Find my Day 4 PPT, create a folder named Training Materials, copy it into it and open the folder.';
  assert.match(await x.run(request,'voice'),/Verified 2/);
  assert.deepEqual(x.opened,[x.at('Downloads/Training Materials')]);
  assert.equal(fs.readFileSync(x.at('Downloads/Training Materials/Day 4.pptx'),'utf8'),'test');
  await x.index.scan();
  assert.match(await x.run(request),/unique verified/);
  assert.equal(x.opened.length,1);
});
test('extension, date and size filters combine',async t=>{
  const x=fixture(t);
  fs.writeFileSync(x.at('Downloads/Alpha.csv'),'x'.repeat(2000));
  fs.writeFileSync(x.at('Downloads/Alpha.csv.txt'),'x'.repeat(2000));
  await x.index.start();
  const d=new Date(),date=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  const spec=parse('Find files with extension csv in Downloads larger than 1 KB modified on '+date);
  assert.deepEqual((await x.index.search(spec)).hits.map(h=>h.name),['Alpha.csv']);
});

test('folder move and undo preserve nested items and decline collisions after approval',async t=>{
  const x=fixture(t),src=x.at('Downloads/Blue'),dst=x.at('Documents/Blue');
  fs.mkdirSync(src);fs.writeFileSync(path.join(src,'a.txt'),'blue');
  const req='Move folder Blue from Downloads to Documents';
  assert.match(await x.run(req),/Verified/);
  assert.equal(fs.readFileSync(path.join(dst,'a.txt'),'utf8'),'blue');
  assert.match(await x.run('Undo last file operation'),/Undid/);
  x.approve(()=>fs.mkdirSync(dst));
  assert.match(await x.run(req),/Already exists/);
  assert.equal(fs.readFileSync(path.join(src,'a.txt'),'utf8'),'blue');
});
test('firm file approval ignores speech and stale button tokens',async t=>{
  const x=fixture(t);
  const pending=require('../companion/src/hands/consent').createPending();
  const router=createWorkflowRouter({fileActions:x.actions,workflowPending:pending,send:(key,card)=>{
    if (key!=='guide:bubble'||card.kicker!=='ask first') return;
    assert.equal(pending.spoken('yes'),'needs-button');
    assert.equal(router.answerButton('wf-yes-stale'),false);
    assert.equal(router.answerButton(card.actions[1].id),true);
  }});
  await router.runMatchedWorkflow({id:'file_plan',params:fileRequest('Create file Blue.txt in Desktop')},'voice');
  assert.equal(fs.existsSync(x.at('Desktop/Blue.txt')),false);
  assert.equal(pending.current(),null);
});
test('voice search can be edited without opening stale suggestions',async t=>{
  const x=fixture(t),edited=[];
  fs.mkdirSync(x.at('Documents/Silver-Meadow-8537'));await x.index.start();
  const owner=require('../companion/src/tasks/foreground-owner').createForegroundOwner();
  let actions;
  const ui=require('../companion/src/search/controller').createController({
    owner,client:x.index,edit:s=>edited.push(s),show:(s,a)=>{actions=a;},busy:()=>false,handsOn:()=>true,
    roomMic:()=>false,begin(){},end(){},flash:assert.fail});
  const wait=async()=>{while(owner.active()) await new Promise(r=>setImmediate(r));};
  const query='Find folder Silver Metao A537';
  ui.route(query,'voice');await wait();
  const edit=actions.find(a=>a.label==='Edit search').id;
  ui.button(edit);await wait();
  assert.deepEqual(edited,[query]);assert.equal(ui.visible(1),null);
  ui.button(edit);await wait();assert.equal(edited.length,1);
});

test('natural language drive, extension and size qualifiers stay out of filename terms',()=>{
  const dup=parse('Find duplicate files on my D drive');
  assert.ok(dup.duplicates && dup.drive==='D' && !dup.query);
  const s=parse('Find files with extension .csv in my Downloads folder by size over 2 megabytes');
  assert.equal(s.kind,'file');assert.equal(s.location,'downloads');assert.equal(s.query,'');
  assert.equal(s.extension,'csv');assert.equal(s.above,2097152);
});
test('undo refuses a folder with new files, and singular commands reject multi-selection',async t=>{
  const x=fixture(t);
  await x.run('Create folder named Green in Downloads');
  fs.writeFileSync(x.at('Downloads/Green/keep.txt'),'keep');
  assert.match(await x.run('Undo last file operation'),/new items/);
  const files=['first.txt','second.txt'].map(n=>x.at('Downloads',n));
  files.forEach(p=>fs.writeFileSync(p,'keep'));
  x.select(files);
  assert.match(await x.run('Delete the selected file'),/Select one/);
  assert.equal(x.trash.length,0);
});
