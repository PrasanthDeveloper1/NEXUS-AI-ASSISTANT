'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {catalogue,capability,describe}=require('../companion/src/context/capabilities');
const up={hands:true,index:true,screen:true,windows:true,recent:true,files:true};
test('1. Every capability declares permission, dependency, mode and verification',()=>{
  for(const [id,c] of Object.entries(catalogue)){
    assert.ok(c.approval && c.requires && c.verification && c.label);
    assert.ok(capability(id,up).available);
    if(c.mode==='Act') assert.equal(capability(id,{...up,hands:false}).available,false);
    if(c.requires!=='none') assert.equal(capability(id,{}).available,false);
  }
  assert.throws(()=>capability('__proto__',up));
  assert.match(describe({...up,hands:false}),/Hands is off/);
  assert.ok(!catalogue.search.screen && catalogue.locate.screen);
});

const {route}=require('../companion/src/context/route');
for(const [text,id] of Object.entries({
  'Find file named Export':'search','Find the Export button':'locate','Show me where the export button is.':'locate',
  'Click the Save As option.':'control','Open Notepad':'windows','Which app is active?':'windowInfo',
  'What can you do?':'help','Open result one':'result','Find PDFs on D drive':'search',
  'Search D drive for PDFs':'search','Identify files in D drive':'search','What files did I use yesterday?':'recent',
  'Open the presentation I worked on yesterday':'recent','Find files modified yesterday':'search',
  'Create a folder named Delta in this open folder, then open it.':'files','Search online for PDFs':undefined,
  'Explain what is displayed on my screen.':'screen','What does this error mean?':'error','What should I do next?':'guide'
})) test('2. '+text,()=>assert.equal(route(text)?.id,id));
test('2. Recent activity uses indexed paths and shortcut dates independent of mtime',async t=>{
  const fs=require('fs'),path=require('path'),root=fs.mkdtempSync(path.join(require('os').tmpdir(),'nx4-'));
  const c=new (require('../companion/src/search/catalog').Catalog)({roots:[root],watch:false});
  t.after(()=>{c.stop();fs.rmSync(root,{recursive:true,force:true});});
  const file=path.join(root,'test.pptx');
  fs.writeFileSync(file,'data');fs.writeFileSync(path.join(root,'other.pptx'),'other');
  await c.start();
  const spec=route('Open the presentation I used yesterday').spec;
  assert.equal(spec.action,'find');assert.equal(spec.query,'');
  assert.deepEqual((await c.search({...spec,activity:[{file,at:spec.from}]})).hits.map(x=>x.path),[file]);
  assert.equal((await c.search({...spec,activity:[{file,at:spec.until}]})).hits.length,0);
  assert.equal(route('Search D drive for PDFs').spec.drive,'D');
});

const {dispatch}=require('../companion/src/context/dispatch');
function mode(raw,ctx={}) {
  let seen='';
  dispatch(raw,{state:up,...ctx},{act:()=>seen='Act',guide:()=>seen='Guide',observe:()=>seen='Observe',refuse:()=>seen='Denied'});
  return seen;
}
for (const [text,expected] of [['show me where Save is','Guide'],['click Save button','Act'],['Explain my screen and click save','Observe'],['find a PDF','Observe'],['do not open Notepad','Denied'],['Open result 1','Act']])
  test('3. '+text,()=>assert.equal(mode(text),expected));
test('3. Hands, active task and open mic enforced',()=>{
  for(const ctx of [{busy:true},{voice:true,room:true},{state:{...up,hands:false}}]) assert.equal(mode('click the Save button',ctx),'Denied');
  assert.equal(mode('find files',{state:{...up,hands:false}}),'Observe');
});

const {scope,sameWindow,resolveWindow,describeWindow,selection}=require('../companion/src/context/window');
const fg={hwnd:11,pid:123,title:'Project',process:'chrome',rect:{x:0,y:0,w:800,h:600}},signal=new AbortController().signal;
const host={foreground:async()=>fg,explorer:()=>false,probe:async()=>null};
for(const diff of [{hwnd:1},{pid:2},{title:'Other tab'},{process:'Other'}])
  test('4. Reject changed '+Object.keys(diff)[0],async()=>assert.rejects(resolveWindow(host,{fg:{...fg,...diff}},signal)));
test('4. Capture identity and browser context',async()=>{
  assert.match(describeWindow(await resolveWindow(host,{fg},signal)),/chrome.*Project.*browser/);
  await assert.rejects(resolveWindow(host,{invalid:true},signal));
});
test('4. Explorer navigation and stale selection',async()=>{
  await assert.rejects(resolveWindow({...host,explorer:()=>true,folder:()=> 'B'},{fg,folder:'A'},signal));
  assert.equal(await selection({selected:()=>({folder:'B',items:['bad']})},{...fg,explorer:true,folder:'A'}),'');
  assert.equal(await selection({probe:()=>({refused:true,text:'bad'})},fg),'');
});

const {read,clean,hidden}=require('../companion/src/context/read');
const ui=(entries={},extra={})=>({...host,probe:async op=>entries[op]||null,...extra});
const scr={id:'screen'};
test('5. Accessible labels precede visual fallback',async()=>{
  let n=0;
  const x=await read(ui({'uia.text':{text:'Export'}},{ocr:()=>n++}),fg,scr,signal);
  assert.equal(x.text,'Export');assert.equal(n,0);
});
test('5. OCR fills missing text',async()=>assert.equal((await read(ui({'uia.list':{}},{ocr:()=>'Hi'}),fg,scr,signal)).source,'Window OCR'));
test('5. Location requests never capture pixels',async()=>{
  let calls=[];await read({...host,probe:op=>calls.push(op),ocr:()=>calls.push('ocr')},fg,{id:'locate'},signal);
  assert.deepEqual(calls,['uia.focused','uia.list']);
});
test('5. Sparse window uses secondary reader',async()=>assert.equal((await read(ui({},{fallback:()=>[{}]}),fg,scr,signal)).elements.length,1));
test('5. Selection only',async()=>assert.equal((await read(ui({'uia.selection':{text:'only'},'uia.text':{text:'extra'}}),fg,{...scr,selection:true},signal)).text,'only'));
test('5. Reject cross-window responses',async()=>assert.rejects(read(ui({'uia.list':{hwnd:12}}),fg,scr,signal)));

const {controls,locate}=require('../companion/src/context/controls');
const save={type:'Button',name:'&Save…',rect:{x:80,y:40,w:64,h:30}};
const other={...save,rect:{...save.rect,x:250}};
for(const [name,elements,label,found] of [
  ['deduplicate',[save,save],'save button',true],['distinct controls',[save,other],'save',false],
  ['static label',[{...save,type:'Text'}],'save',false],['disabled',[{...save,isEnabled:false}],'save',false],
  ['private',[{...save,isPassword:true}],'save',false],['menu',[{...save,type:'MenuItem'}],'save option',true],
  ['field',[{...save,type:'Edit',name:'Search'}],'search text box',true],['no substring',[save],'sav',false]
]) test('6. '+name,()=>assert.equal(!!locate(label,controls(elements)).target,found));

const {verifyPoint}=require('../companion/src/context/point');
const target=controls([save])[0];
const pointHost={...host,toOverlay:r=>({...r,x:r.x/2,y:r.y/2}),probe:async()=>({hwnd:11,element:save})};
for(const [name,element,hwnd] of [['valid',save,11],['covered',save,13],['moved',other,11],['changed',{...save,name:'Delete'},11],['fallback',{...save,fallback:true},11]])
  test('7. '+name,async()=>assert.equal((await verifyPoint({...pointHost,probe:()=>({hwnd,element})},fg,target,signal))?.x,name==='valid'?40:undefined));
test('7. Negative monitor coordinates remain valid',async()=>{
  const el={...save,rect:{...save.rect,x:-200}};
  assert.equal((await verifyPoint({...pointHost,probe:()=>({hwnd:11,element:el})},{...fg,rect:{...fg.rect,x:-400}},controls([el])[0],signal)).x,-100);
});

const {diagnostic}=require('../companion/src/context/error');
for(const [text,re] of [['Error 0x80070005',/permission/],['Error 404 not found',/location/],['Connection timed out',/connection/],['Disk full',/storage/],['Unhandled exception',/unclear/],['No errors',null]])
  test('8. '+text,()=>{const e=diagnostic({text,elements:[],app:'Editor'});if(re)assert.match(e.hint,re);else assert.equal(e,null);});

const {advise}=require('../companion/src/context/advice');
const data={app:'Editor',text:'Document',elements:[save],source:'Window labels'};
const advice=(req,d={},previous)=>advise(d,req,data,[target],previous,signal);
const model=(answer,provider='local')=>({model:()=>({ready:true,provider,complete:async()=>JSON.stringify(answer)})});
const walk={id:'guide',text:'export to PDF'};
test('9. Next needs goal',async()=>assert.match((await advice({...walk,next:true})).message,/trying/));
test('9. Explicit visible name',async()=>assert.equal((await advice({...walk,text:'save'})).target,target));
test('9. Model can only select an existing verified item',async()=>{
  assert.equal((await advice(walk,model({answer:'Use Save',target:1}))).target,target);
  assert.equal((await advice(walk,model({answer:'Use Save',target:2}))).target,undefined);
});
test('9. Unsafe model step refused',async()=>assert.equal((await advice(walk,model({answer:'Run as administrator then Save',target:1}))).target,undefined));
test('9. Observe cannot point or run an action',async()=>assert.equal((await advice({id:'screen',text:'explain'},model({answer:'Save',target:1,action:'click'}))).target,undefined));
test('9. Read returns direct evidence',async()=>assert.match((await advice({...scr,text:'read this'})).message,/Document/));

const {createSession,stamp,changes}=require('../companion/src/context/session');
test('10. Text, layout and focus changes differentiated',()=>{
  const a=stamp(data,[target]);
  for(const [key,updated] of [['text',stamp({...data,text:'changed'},[target])],['layout',stamp(data,[])],['focus',stamp({...data,focus:'Changed'},[target])]])
    assert.match(changes(a,updated),new RegExp(key));
  assert.match(changes(a,a),/No change/);
});
const mockHost={...pointHost,hide:()=>{},probe:async op=>({'uia.list':{elements:[save]},'uia.frompoint':{hwnd:11,element:save},'uia.text':{text:'Body'}})[op]};
test('10. Next token expires and rotates on re-read',async()=>{
  let now=0;
  const sess=createSession(mockHost,()=>now);
  const {bbox,token}=await sess.run({...walk,text:'save'},{fg},signal);
  assert.ok(bbox && sess.valid(token));
  const next=await sess.run({...walk,next:true,token},{fg},signal);
  assert.match(next.message,/cannot see a change/);assert.ok(!sess.valid(token));
  now=90001;assert.ok(!sess.valid(next.token));sess.reset();
});
test('10. Reject stale window after a read',async()=>{
  let calls=0;
  await assert.rejects(createSession({...mockHost,foreground:()=>calls++?other:fg}).run(scr,{fg},signal));
});
test('10. Reject stale model response even with identical window handle',async()=>{
  let now=0;
  const sess=createSession({...mockHost,probe:op=>op==='uia.text'?{text:String(now)}:mockHost.probe(op),
    model:()=>({provider:'local',ready:true,complete:()=>{now=500;return '{"answer":"old"}';}})},()=>now);
  assert.match((await sess.run({...scr,text:'explain'},{fg},signal)).message,/changed/);
});
test('10. Reject a covered target',async()=>{
  const sess=createSession({...mockHost,probe:op=>op==='uia.frompoint'?{}:mockHost.probe(op)});
  assert.match((await sess.run({id:'locate',label:'save'},{fg},signal)).message,/covered/);
});
