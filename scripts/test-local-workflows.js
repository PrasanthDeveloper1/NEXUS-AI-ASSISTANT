'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { test } = require('node:test');
test('launch waits for Windows, retries an empty scan and shares concurrent lookups', async () => {
  const {createCatalogCache} = require('../companion/src/hands/launch-catalog');
  const {buildCatalog} = require('../companion/src/reflex/catalog');
  const {createActions} = require('../companion/src/hands/actions');
  const entries = buildCatalog([{name:'Microsoft Edge',appId:'MSEdge'}, {name:'WhatsApp',appId:'store!App'}]);
  let scans = 0;
  const cache = createCatalogCache(async () => {scans++; return [];}, async () => scans === 1 ? [] : entries);
  const launched = [];
  const actions = createActions({apps:cache.ready, hands:{request:async()=>({ok:false})}, launchApp:id=>launched.push(id)});
  const open = (name,signal) => actions.run('open_app',{name},{signal});
  assert.equal((await open('edge')).ok,false);
  await Promise.all([open('edge'),open('WhatsApp')]);
  await open('edge',AbortSignal.abort());
  assert.equal(scans,2);
  assert.deepEqual(launched,['MSEdge','store!App']);
});
const { createTaskContract } = require('../companion/src/hands/task-contract');
const { createWorkflowRouter } = require('../companion/src/app/router');
const { HandsAgent } = require('../companion/src/hands/agent');
const consent = require('../companion/src/hands/consent');
const { createAppLearner } = require('../companion/src/workflows/app-learner');
const { parseResearch, lookup } = require('../companion/src/workflows/public-research');
const { observe, validate } = require('../companion/src/hands/communication');
const { discoverLocalModels } = require('../src/optimizer/hardware-profiler');

test('Windows renderer identity requires a live parent and unchanged foreground',async()=>{
  const {enrichProbe,distinctControls}=require('../companion/src/hands/desktop-probe');
  const {frontIs}=require('../companion/src/hands/actions');
  const target={name:'WhatsApp'};
  const child={hwnd:4,pid:5,process:'msedgewebview2.exe',title:'WhatsApp',rect:{l:-320,t:64}};
  const parent={hwnd:1,pid:2,process:'WhatsApp.Root'};
  let windows=[], active=child;
  const probe=enrichProbe({request:async op=>op==='win.list'?{windows}:active},async()=>parent);
  assert.equal(frontIs(await probe.request('fg'),target),false);
  windows=[parent];
  const fg=await probe.request('fg');
  assert.equal(frontIs(fg,target),true);
  assert.deepEqual([fg.hwnd,fg.pid,fg.hostPid,fg.rect.x,fg.rect.y],[4,5,2,-320,64]);
  windows=[];
  assert.equal(frontIs(await probe.request('fg'),target),false);
  const changed=enrichProbe({request:async op=>op==='win.list'?{windows:[parent]}:active},async()=>{
    active={...child,hwnd:7,pid:10,process:'chrome'};
    return parent;
  });
  assert.equal(frontIs(await changed.request('fg'),target),false);
  const field={name:'Search',type:'Edit',rect:{x:10,y:20,w:100,h:22}};
  assert.deepEqual(distinctControls([field,field,field]).map(e=>e.id),[1]);
  assert.equal(distinctControls([field,{...field,rect:{...field.rect,y:90}}]).length,2);
});

test('bare browser launches finish on verified foreground while follow-ups retain their task',async()=>{
  const agent = new HandsAgent({
    actions:{run:async (name,args,ctx)=>{ctx.target={name:'Microsoft Edge',process:'msedge'};return {ok:true,noLook:true};}},
    read:async()=>({fg:{hwnd:3,process:'msedge.exe'},elements:[]}),
    send:()=>{},consent:{preview:()=>null}, llm:()=>{throw Error('unnecessary model call');},sleep:async()=>{}
  });
  await agent.run('open Edge','typed');
  assert.equal(agent.last.outcome,'ok');
  assert.equal(createTaskContract('open Edge and search for gardens').type,'browser');
  assert.equal(createTaskContract('open resume').type,'file');
  const task=createTaskContract('Open WhatsApp and message Prasanth working properly, stop before sending');
  assert.deepEqual([task.action,task.target.value,task.content],['draft_message','Prasanth','working properly']);
});

test('a near match is a suggestion and cannot silently launch the wrong executable',async()=>{
  const {createActions}=require('../companion/src/hands/actions');
  let launches=0;
  const actions=createActions({apps:[{name:'Microsoft Edge Beta',appId:'test'}],launchApp:()=>launches++});
  assert.equal((await actions.run('open_app',{name:'edge'},{})).ok,false);
  assert.equal(launches,0);
});

test('the packaged Windows input helper must parse, start and answer one ping', {skip:process.platform!=='win32'}, () => {
  require('./check-windows-helpers').verifyHelpers(path.resolve(__dirname,'../companion/src'));
});
test('both speech routes keep Tamil words, file names and a single copy of repeated speech',async t=>{
  const listen=require('../companion/src/reflex/listen');
  const text='Open the Documents folder and find the Project Report.';
  assert.equal(listen.clean('இந்த கோப்பை திறந்து காட்டு.',3000),'இந்த கோப்பை திறந்து காட்டு.');
  assert.equal(listen.clean('Open report.txt.',2000),'Open report.txt.');
  assert.equal(listen.clean(text+' '+text,3800),text);
  const sttLocal=require('../src/stt-local');
  t.mock.method(sttLocal,'status',()=>({available:true}));
  t.mock.method(sttLocal,'transcribePcm',async()=>({text:text+' '+text}));
  const stt=require('../companion/src/stt').createSTT({provider:'local',apiKeys:{gemini:'fixture',openai:'fixture'}});
  assert.deepEqual(stt.providers,['local']);
  assert.equal((await stt.transcribe(Buffer.alloc(3800*32))).text,text);
});
test('push-to-talk separates missing audio, a tap, mute, noise and a quiet sentence with a pause',()=>{
  const {preparePress}=require('../companion/src/app/ptt-audio');
  const {rms16}=require('../companion/src/wav');
  const silence=Buffer.alloc(32000), tone=Buffer.alloc(9600);
  for(let i=0;i<tone.length;i+=2) tone.writeInt16LE(Math.round(90*Math.sin(i/12)),i);
  assert.match(preparePress(Buffer.alloc(0)).error,/No microphone/);
  assert.match(preparePress(tone).error,/Too little/);
  assert.match(preparePress(silence).error,/silent/);
  assert.match(preparePress(Buffer.concat([tone,tone])).error,/No clear speech/);
  assert.match(preparePress(Buffer.concat([silence,tone.subarray(0,640)])).error,/No clear/);
  const raw=Buffer.concat([silence,tone,silence,tone,silence]);
  const result=preparePress(raw);
  assert.ok(result.pcm.length>tone.length*2+silence.length);
  assert.ok(result.pcm.length<raw.length);
  assert.ok(rms16(result.pcm)>100);
  assert.ok(rms16(raw)<100);
});

test('voice review intercepts uncertain and repeated commands without a desktop task',()=>{
  const {voiceCommand}=require('../companion/src/app/voice-command');
  for(const text of ['Open Northside.','I will recite one.','Open notepad. notepad. Open notepad notepad notep',
      'Find,','Open result 0.','Open result one then delete','Do not open Notepad','Open the recent one.','Find file and send it']) {
    assert.deepEqual(voiceCommand(text),{review:true},text);
  }
  for(const text of ['Open Notepad Notepad','Open, note pad.','Open Notepad.']) assert.equal(voiceCommand(text).app,'Notepad');
  assert.equal(voiceCommand('Launch Calculator Calculator').app,'Calculator');
  assert.equal(voiceCommand('Open result 1.').understood,'open result 1');
  assert.equal(voiceCommand('Find, blue, lantern, 8, 5, 3, 7.').understood,'find blue lantern 8537');
  assert.equal(voiceCommand('Type hello, there.').text,'Type hello, there.');
});
test('microphone worklet preserves duration at headset and laptop sample rates',()=>{
  for(const sampleRate of [8000,16000,44100,48000]){
    let Processor,total=0;
    require('node:vm').runInNewContext(require('fs').readFileSync(path.resolve(__dirname,'../companion/renderer/pcm-processor.js'),'utf8'),
      {sampleRate,AudioWorkletProcessor:class {},registerProcessor:(_,p)=>{Processor=p;}});
    const mic=new Processor();
    mic.port={postMessage:({buffer,level})=>{total+=buffer.byteLength/2;assert.ok(Math.abs(level-.25)<.001);}};
    for(let i=0;i<sampleRate;i+=128) mic.process([[new Float32Array(Math.min(128,sampleRate-i)).fill(.25)]]);
    assert.ok(Math.abs(total-16000)<=2,sampleRate+' produced '+total);
  }
});
test('releasing during a pending pause waits for the transcript exactly once',async()=>{
  const {createListener}=require('../companion/src/reflex/listen');
  let finish;
  const finals=[];
  const listener=createListener({transcribe:()=>new Promise(resolve=>{finish=resolve;}),onFinal:text=>finals.push(text)});
  listener.push(Buffer.alloc(320*32,12));
  listener.push(Buffer.alloc(800*32));
  let done=false;
  const wait=listener.flush().then(()=>{done=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  finish('Open result one.');
  await wait;
  assert.deepEqual(finals,['Open result one.']);
});

test('a send cannot run on a changed destination even with a previously approved draft',async()=>{
  let pressed=0;
  const {createActions}=require('../companion/src/hands/actions');
  const actions=createActions({hands:{request:async()=>{pressed++;return {ok:true};}}});
  const r=await actions.run('press',{keys:'enter'},{contract:{type:'communication'}, confirmedDraft:'Hello', validateSend:async()=>false});
  assert.equal(r.ok,false);
  assert.equal(pressed,0);
});
test('a contact list label is never a verified conversation title',()=>{
  assert.equal(observe(contract,[{...result,automationId:'ContactName'},editor]).verified,false);
  assert.equal(observe(contract,[{...header,type:'Text',automationId:'ConversationTitle'},editor]).verified,true);
  assert.equal(observe(contract,[{...header,type:'Text',automationId:'ConversationPreview'},editor]).verified,false);
});
test('screenshot must point to a nonempty file and no blind PrintScreen retry is used',async t=>{
  const {runSettingsAndDesktopWorkflow}=require('../companion/src/workflows/settings-workflows');
  const file=path.join(temp(t),'capture.png');
  let attempts=0;
  const flaui={available:()=>true,request:async o=>{attempts++; assert.equal(o.op,'screen.capture');return {ok:true,path:file};}};
  const capture=()=>runSettingsAndDesktopWorkflow({id:'capture_screenshot',params:{}},{flaui});
  assert.equal((await capture()).ok,false);
  fs.writeFileSync(file,'');
  assert.equal((await capture()).ok,false);
  fs.writeFileSync(file,'fixture');
  assert.equal((await capture()).ok,true);
  assert.equal(attempts,3);
});

const search = { id:1, type:'Edit', name:'Search or start a new chat' };
const result = { id:2, type:'ListItem', name:'Casey' };
const header = { id:3, type:'Header', name:'Casey' };
const editor = { id:4, type:'Edit', name:'Type a message' };
const command = 'On Telegram draft a message to Casey: Test only';
const contract = createTaskContract(command);
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-check-'));
  t.after(() => fs.rmSync(dir,{recursive:true, force:true}));
  return dir;
}

test('one app, recipient and exact message, ambiguity before launch', async () => {
  const c = createTaskContract('on whatsapp message Casey Lee that the code is working');
  assert.deepEqual([c.app,c.target.value,c.content],['WhatsApp','Casey Lee','the code is working']);
  assert.equal(createTaskContract('message Arun Kumar "Hi there"').target.value,'Arun Kumar');
  assert.equal(createTaskContract('message Casey working properly').extraction.needsClarification,true);
  for (const request of ['On Telegram send Casey Lee a message saying hello','Send a message on Telegram to Casey Lee that hello','On Telegram message Casey Lee: hello']) {
    const parsed=createTaskContract(request);
    assert.deepEqual([parsed.app,parsed.target.value,parsed.content],['Telegram','Casey Lee','hello']);
  }
  assert.equal(createTaskContract('send a message to Casey on Telegram').target.value,'Casey');
  assert.equal(createTaskContract('on Telegram message Casey Lee').extraction.needsClarification,true);
  assert.equal(createTaskContract('on Telegram draft a message to Casey: report (final) [v2]').content,'report (final) [v2]');
  let launches = 0;
  const agent = new HandsAgent({send:()=>{}, consent:{pending:{ask:async()=>({answered:true,yes:false})}},actions:{run:()=>{ launches++; }}});
  await agent.run('Open WhatsApp and message Casey working properly','typed');
  assert.equal(launches,0);
  assert.equal(agent.last.outcome,'guarded');
});
test('duplicate contacts, a name in search or coordinates cannot permit drafting', () => {
  assert.equal(observe(contract,[search,result,editor]).verified,false);
  assert.equal(observe(contract,[result,{...result,id:8},header,editor]).verified,false);
  assert.equal(observe(contract,[header,editor]).unique,false);
  const state = {phase:'draft_message'};
  for(const [name,args] of [['type',{id:1,text:'Test only'}],['type',{id:4,text:'Test only',submit:true}],['click',{x:.5,y:.6}],['press',{keys:'enter'}],['dom_type',{text:'Test only'}],['clipboard',{action:'write'}]]) {
    assert.equal(validate(contract,state,{name,args},[search,result,header,editor]).ok,false);
  }
});
test('end-to-end mock draft verifies the header, exact text and stop before send', async () => {
  let phase = 0, approvals = 0;
  const actions = [];
  const replies = ['[DO:type_text {"id":1,"text":"Casey","submit":false}]','[DO:click {"id":2}]','[DO:type_text {"id":4,"text":"Test only","submit":false}]'];
  const agent = new HandsAgent({
    read:async()=>({fg:{hwnd:10,process:'telegram',title:'Telegram'},elements:phase===0?[search]:phase===1?[search,result]:[header,editor],focused:phase===3?editor:null}),
    llm:()=>({ready:true,provider:'local',complete:async()=>replies[phase] || '[DO:finish {"verified":true}]'}),
    actions:{run:async(name,args,ctx)=>{
      if(name==='open_app') return {ok:true,noLook:true};
      actions.push([name,args.id,args.text]);
      if (name==='type') assert.equal(ctx.expectedField,phase===0?search.name:editor.name);
      phase++; return {ok:true,verified:true,noLook:true};
    }},
    safetyChecks:()=>false,consent:{preview:consent.preview,pending:{ask:async card=>{assert.ok(card.firm); approvals++; return {answered:true,yes:true};}}},
    send:()=>{},sleep:async()=>{}
  });
  await agent.run(command,'typed');
  assert.deepEqual(actions,[['type',1,'Casey'],['click',2,undefined],['type',4,'Test only']]);
  assert.equal(approvals,1);
  assert.equal(agent.last.outcome,'ok');
});
test('Hands disabled and cancelled approvals prevent execution',async()=>{
  let count=0, enabled=false;
  const pending = consent.createPending();
  const router = createWorkflowRouter({handsOn:()=>enabled, getSafetyChecks:()=>false, workflowPending:pending,
    getWorkflowRunner:()=>({runWorkflow:async()=>{count++;return {ok:true};}})});
  const change={id:'test',title:'Change',modify:true,firm:true};
  await router.runMatchedWorkflow(change,'typed');
  enabled=true;
  const wait=router.runMatchedWorkflow(change,'typed');
  assert.equal(pending.spoken('yes'),'needs-button');
  router.cancel(); await wait;
  assert.equal(count,0);
  for (const [name,args] of [['run_command',{command:'test'}],['type',{submit:true}],['click',{text:'Delete'}],['write_file',{path:'file.txt'}],['press',{keys:'shift+delete'}]]) assert.ok(consent.preview({name,args}).mandatory);
});
test('skill database survives restart and remembers no user values or coordinates',async t=>{
  const userDataDir=temp(t);
  const skill=createAppLearner({userDataDir});
  const entry={processName:'testapp',contract, steps:[{processName:'testapp',field:'Search confidential',name:'type',controlType:'Edit',args:{text:'Test only',x:.123},verified:true}]};
  assert.equal(await skill.recordSuccess({...entry,steps:[{...entry.steps[0],unverified:true}]}),false);
  assert.ok(await skill.recordSuccess(entry));
  const saved=fs.readFileSync(skill.profilePath()).toString('latin1');
  assert.doesNotMatch(saved,/confidential|Test only|Casey|0\.123/);
  const again=createAppLearner({userDataDir}); await again.ready;
  const hint = () => again.formatLearnedHint('testapp',command,{elements:[{...search,id:66}]});
  assert.match(hint(),/#66/);
  assert.equal(again.formatLearnedHint('testapp',command,{elements:[]}), '');
  await again.recordFailure(entry); assert.equal(hint(),'');
});
test('projector cannot be borrowed from a different directory',t=>{
  const root=temp(t),dir=path.join(root,'qwen3.5-4b');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'Qwen3.5-4B-Q4_K_M.gguf'),'');
  fs.writeFileSync(path.join(root,'mmproj-F16.gguf'),'');
  assert.equal(discoverLocalModels([root])[0].mmprojPath,null);
});
test('public research uses only requested topic and references from returned pages',async()=>{
  const question=parseResearch('research short: solar power');
  const request=async url=>{assert.equal(new URL(url).searchParams.get('gsrsearch'),'solar power');return {ok:true,json:async()=>({query:{pages:[{pageid:42,title:'Solar',extract:'Solar power uses sunlight.'}]}})};};
  const llm={ready:true,provider:'local',complete:async()=> 'Solar power uses sunlight [1].'};
  assert.match((await lookup(question,{request,llm})).references[0],/curid=42/);
  await assert.rejects(lookup(question,{request,llm:{...llm,complete:async()=>'Wrong [2]'}}));
  await assert.rejects(lookup({...question,query:'C:\\Private\\file'},{request,llm}));
});
for (const approve of [false,true]) {
  test('pending folder correction requires the new card before ' + (approve ? 'creating B' : 'declining B'), async t => {
    const {createFolderFlow} = require('../companion/src/workflows/folder-flow');
    const base = temp(t);
    const pending = consent.createPending();
    const cards = [], opened = [];
    let foreground = base;
    const router = createWorkflowRouter({
      workflowPending: pending,
      folderFlow: createFolderFlow({
        checkpointFile:path.join(base,'checkpoint.json'), currentFolder:async () => foreground,
        openFolder:async dir => { opened.push(dir); foreground = dir; return ''; }
      }),
      send:(event, card) => { if (event === 'guide:bubble' && card.kicker === 'ask first') cards.push(card); }
    });
    t.after(() => router.cancel());
    const task = router.tryRouteWorkflow('Create folder NEXUS-CORRECT-A-1350 then open it.', 'typed');
    await new Promise(setImmediate);
    assert.equal(cards.length,1);
    const oldYes = cards[0].actions[0].id;
    foreground = null; // Opening the composer took focus from Explorer.
    const corrected = router.tryRouteWorkflow('Correction: create folder NEXUS-CORRECT-B-1350 instead.', 'typed');
    assert.equal(router.answerButton(oldYes),false);
    await corrected;
    await new Promise(setImmediate);
    assert.equal(cards.length,2);
    const card = cards[1];
    const target = path.join(base,'NEXUS-CORRECT-B-1350');
    assert.equal(card.text,'1. Create folder "NEXUS-CORRECT-B-1350"');
    assert.equal(card.hint,'Parent: ' + base + '\n2. Open: ' + target);
    assert.notEqual(card.actions[0].id,oldYes);
    assert.equal(router.answerButton(oldYes),false);
    assert.equal(router.answerButton('wf-yes'),false);
    assert.equal(pending.spoken('yes'),'needs-button');
    assert.deepEqual(fs.readdirSync(base),[]);
    assert.deepEqual(opened,[]);
    const action = card.actions[approve ? 0 : 1].id;
    assert.equal(router.answerButton(action),true);
    assert.equal(router.answerButton(action),false);
    await task;
    assert.deepEqual(opened,approve ? [target] : []);
    assert.deepEqual(fs.readdirSync(base),approve ? [path.basename(target)] : []);
    assert.equal(router.active(),false);
  });
}

test('folder approval binds parent and both steps; resume after restart only opens the original directory', async t => {
  const {folderRequest,createFolderFlow}=require('../companion/src/workflows/folder-flow');
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-folder-test-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const target=path.join(base,'NEXUS-P3C-584');
  let foreground=base, opens=0, approve=false;
  const cards=[];
  function session(){
    const flow=createFolderFlow({
      checkpointFile:path.join(base,'checkpoint.json'), currentFolder:async()=>foreground,
      openFolder:async dir=>{assert.equal(dir,target);opens++;foreground=dir;return '';}
    });
    return createWorkflowRouter({folderFlow:flow,handsOn:()=>true,getWorkflowRunner:()=>{throw Error('Compound folder reached fallback');},
      workflowPending:{ask:async card=>{cards.push(card);return {answered:true,yes:approve};}},send(){}});
  }
  const prompt='Create a folder named NEXUS-P3C-584 in this open folder, then open it.';
  assert.deepEqual(folderRequest(prompt),{name:'NEXUS-P3C-584',parent:null,pause:false});
  const first=session();
  await first.tryRouteWorkflow(prompt,'typed');
  assert.equal(cards[0].title,'1. Create folder "NEXUS-P3C-584"');
  assert.ok(cards[0].detail.includes(base) && cards[0].detail.includes('2. Open: '+target));
  assert.equal(fs.existsSync(target),false);
  approve=true;
  await first.tryRouteWorkflow(prompt.replace('open it.','pause before opening it.'),'typed');
  assert.ok(fs.statSync(target).isDirectory());assert.equal(opens,0);
  fs.writeFileSync(path.join(target,'marker'),'original');
  const inode=fs.statSync(target,{bigint:true}).ino;
  await session().tryRouteWorkflow('Resume folder task','typed');
  assert.equal(opens,1);assert.equal(fs.statSync(target,{bigint:true}).ino,inode);
  assert.equal(fs.readFileSync(path.join(target,'marker'),'utf8'),'original');
  await session().tryRouteWorkflow('Resume folder task','typed');
  assert.equal(opens,1);
  foreground=base;
  await session().tryRouteWorkflow(prompt,'typed');
  assert.equal(opens,1);
  fs.renameSync(target,path.join(base,'saved-original'));
  await session().tryRouteWorkflow(prompt,'typed');
  assert.equal(opens,2);
  foreground=base;
  fs.renameSync(target,path.join(base,'second-original'));
  await session().tryRouteWorkflow(prompt.replace('open it.','pause before opening it.'),'typed');
  fs.renameSync(target,path.join(base,'third-original'));
  fs.mkdirSync(target);
  await session().tryRouteWorkflow('Resume folder task','typed');
  assert.equal(opens,2);
});

test('Quick Ask folder capture switches A -> B -> A and survives NEXUS focus and Shell_TrayWnd blur', async t => {
  const { createQuickAskTargets } = require('../companion/src/app/quick-ask-target');
  const { createFolderFlow, verifyCapturedExplorerFolder } = require('../companion/src/workflows/folder-flow');
  const { isShellWindow, isExplorerFolderWindow } = require('../companion/src/hands/desktop-probe');
  const root = temp(t);
  const folderA = path.join(root, 'Folder-A');
  const folderB = path.join(root, 'Folder-B');
  fs.mkdirSync(folderA);
  fs.mkdirSync(folderB);

  const winA = { hwnd: 101, pid: 1001, process: 'explorer', className: 'CabinetWClass', title: 'Folder-A - File Explorer', isShell: false };
  const winB = { hwnd: 202, pid: 1002, process: 'explorer', className: 'CabinetWClass', title: 'Folder-B - File Explorer', isShell: false };
  const taskbar = { hwnd: 65862, pid: 20404, process: 'explorer', className: 'Shell_TrayWnd', title: '', isShell: true };
  const folders = new Map([[101, folderA], [202, folderB]]);

  assert.equal(isShellWindow(taskbar), true);
  assert.equal(isExplorerFolderWindow(taskbar), false);
  assert.equal(isExplorerFolderWindow({ hwnd: 65863, pid: 20404, process: 'explorer', className: 'Shell_SecondaryTrayWnd', title: '' }), false);
  assert.equal(isExplorerFolderWindow({ hwnd: 65864, pid: 20404, process: 'explorer', title: '' }), false);
  assert.equal(isExplorerFolderWindow(winA), true);

  let osFg = winA;
  const targets = createQuickAskTargets({
    getForeground: async () => osFg,
    resolveExplorerFolder: async (hwnd) => folders.get(hwnd) || null
  });
  const cards = [], errors = [];
  const pending = consent.createPending();
  const router = createWorkflowRouter({
    workflowPending: pending,
    folderFlow: createFolderFlow({
      checkpointFile: path.join(root, 'checkpoint.json'),
      currentFolder: async () => (isExplorerFolderWindow(osFg) ? folders.get(osFg.hwnd) || null : null),
      resolveTarget: (target) => verifyCapturedExplorerFolder(target, {
        getForeground: async () => osFg,
        resolveExplorerFolder: async (hwnd) => folders.get(hwnd) || null
      }),
      openFolder: async () => ''
    }),
    send: (ev, card) => {
      if (ev === 'guide:bubble' && card.kicker === 'ask first') cards.push(card);
      if (ev === 'guide:bubble' && card.kind === 'error') errors.push(card.text);
    }
  });
  t.after(() => router.cancel());

  const expected = [
    { win: winA, dir: folderA },
    { win: winB, dir: folderB },
    { win: winA, dir: folderA }
  ];
  for (let i = 0; i < expected.length; i++) {
    osFg = expected[i].win;
    const rec = targets.beginCapture('assist');
    await rec.promise;
    // Simulate Quick Ask stealing focus, then win.blur() dropping focus to Shell_TrayWnd on Enter.
    osFg = taskbar;
    const target = await targets.takeForSubmit(rec.id, 'typed');
    assert.equal(targets.takeRestoreHwnd(), expected[i].win.hwnd);
    assert.equal(targets.takeRestoreHwnd(), 0); // single-use restore handle
    const task = router.tryRouteWorkflow('Create a folder named NEXUS-FOCUS-CHECK in this open folder, then open it.', 'typed', { target });
    await new Promise(setImmediate);
    assert.equal(cards.length, i + 1);
    assert.ok(cards[i].hint.includes('Parent: ' + expected[i].dir));
    assert.equal(router.answerButton(cards[i].actions[1].id), true); // Not now
    await task;
  }
  assert.deepEqual(fs.readdirSync(folderA), []);
  assert.deepEqual(fs.readdirSync(folderB), []);
  assert.equal(errors.length, 3); // "Cancelled." from Not now
});

test('non-Explorer window, taskbar, closed window, and navigated window fail without approval or folder creation', async t => {
  const { createQuickAskTargets } = require('../companion/src/app/quick-ask-target');
  const { createFolderFlow, verifyCapturedExplorerFolder } = require('../companion/src/workflows/folder-flow');
  const root = temp(t);
  const folderA = path.join(root, 'Folder-A');
  const folderB = path.join(root, 'Folder-B');
  fs.mkdirSync(folderA);
  fs.mkdirSync(folderB);

  const explorerA = { hwnd: 101, pid: 1001, process: 'explorer', className: 'CabinetWClass', title: 'Folder-A - File Explorer' };
  const notepad = { hwnd: 303, pid: 3003, process: 'Notepad', className: 'Notepad', title: 'notes.txt - Notepad' };
  const taskbar = { hwnd: 65862, pid: 20404, process: 'explorer', className: 'Shell_TrayWnd', title: '', isShell: true };

  let osFg = notepad;
  const openMap = new Map([[101, folderA]]);
  const targets = createQuickAskTargets({
    getForeground: async () => osFg,
    resolveExplorerFolder: async (hwnd) => openMap.get(hwnd) || null
  });
  const cards = [], errors = [];
  const router = createWorkflowRouter({
    workflowPending: consent.createPending(),
    folderFlow: createFolderFlow({
      checkpointFile: path.join(root, 'checkpoint.json'),
      currentFolder: async () => folderA, // Even if a fallback existed behind Notepad, target check must not use it!
      resolveTarget: (target) => verifyCapturedExplorerFolder(target, {
        getForeground: async () => osFg,
        resolveExplorerFolder: async (hwnd) => openMap.get(hwnd) || null
      }),
      openFolder: async () => ''
    }),
    send: (ev, card) => {
      if (ev === 'guide:bubble' && card.kicker === 'ask first') cards.push(card);
      if (ev === 'guide:bubble' && card.kind === 'error') errors.push(card.text);
    }
  });
  const ask = 'Create a folder named NEXUS-FOCUS-CHECK in this open folder, then open it.';

  // 1. Non-Explorer foreground window (Notepad)
  osFg = notepad;
  const r1 = targets.beginCapture('assist');
  await r1.promise;
  await router.tryRouteWorkflow(ask, 'typed', { target: await targets.takeForSubmit(r1.id, 'typed') });

  // 2. Windows taskbar window (Shell_TrayWnd)
  osFg = taskbar;
  const r2 = targets.beginCapture('assist');
  await r2.promise;
  assert.equal(targets.takeRestoreHwnd(), 0); // never restore focus to taskbar
  await router.tryRouteWorkflow(ask, 'typed', { target: await targets.takeForSubmit(r2.id, 'typed') });

  // 3. Taskbar spoof rejected even if resolveExplorerFolder returned a path
  assert.equal(await verifyCapturedExplorerFolder(
    { isExplorer: true, isShell: false, fg: taskbar, folder: folderA },
    { resolveExplorerFolder: async () => folderA }
  ), null);

  // 4. Explorer window closes before approval
  osFg = explorerA;
  const r3 = targets.beginCapture('assist');
  await r3.promise;
  openMap.delete(101); // closed before prepare()
  await router.tryRouteWorkflow(ask, 'typed', { target: await targets.takeForSubmit(r3.id, 'typed') });

  // 5. Explorer window navigates from A to B before approval
  openMap.set(101, folderA);
  osFg = explorerA;
  const r4 = targets.beginCapture('assist');
  await r4.promise;
  openMap.set(101, folderB); // navigated before prepare()
  await router.tryRouteWorkflow(ask, 'typed', { target: await targets.takeForSubmit(r4.id, 'typed') });

  // 6. Voice request does not consume a stale Quick Ask capture
  openMap.set(101, folderA);
  osFg = explorerA;
  const r5 = targets.beginCapture('focus');
  await r5.promise;
  assert.equal(await targets.takeForSubmit(undefined, 'voice'), null);
  assert.equal((await targets.getOrBeginForOpen('click')).id, r5.id);
  targets.clear(r5.id);

  assert.equal(cards.length, 0);
  assert.equal(errors.length, 4);
  for (const msg of errors) assert.match(msg, /full folder path/i);
  assert.deepEqual(fs.readdirSync(folderA), []);
  assert.deepEqual(fs.readdirSync(folderB), []);
});

test('explorerFolder rejects invalid handles and Windows taskbar HWND', { skip: process.platform !== 'win32' }, async () => {
  const { createWorkflowRunner } = require('../companion/src/workflows/windows-templates');
  const { spawnSync } = require('node:child_process');
  const runner = createWorkflowRunner();
  assert.equal(await runner.explorerFolder(0), null);
  assert.equal(await runner.explorerFolder(-1), null);
  const ps = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class T { [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string w); }\'; [int64][T]::FindWindowW("Shell_TrayWnd", $null)'
  ], { encoding: 'utf8', windowsHide: true });
  const trayHwnd = Number((ps.stdout || '').trim());
  assert.ok(trayHwnd > 0);
  assert.equal(await runner.explorerFolder(trayHwnd), null);
});

test('stale, invalid, missing, expired, and reused capture IDs cannot select or consume an active Explorer capture', async t => {
  const { createQuickAskTargets, DEFAULT_TTL_MS } = require('../companion/src/app/quick-ask-target');
  const { createFolderFlow, verifyCapturedExplorerFolder } = require('../companion/src/workflows/folder-flow');
  const root = temp(t);
  const folderA = path.join(root, 'Folder-A');
  const folderB = path.join(root, 'Folder-B');
  fs.mkdirSync(folderA);
  fs.mkdirSync(folderB);

  const winA = { hwnd: 101, pid: 1001, process: 'explorer', className: 'CabinetWClass', title: 'Folder-A - File Explorer', isShell: false };
  const winB = { hwnd: 202, pid: 1002, process: 'explorer', className: 'CabinetWClass', title: 'Folder-B - File Explorer', isShell: false };
  const folders = new Map([[101, folderA], [202, folderB]]);

  let clock = 1000;
  let osFg = winA;
  let liveFgLookups = 0;
  const targets = createQuickAskTargets({
    now: () => clock,
    ttlMs: DEFAULT_TTL_MS,
    getForeground: async () => { liveFgLookups++; return osFg; },
    resolveExplorerFolder: async (hwnd) => folders.get(hwnd) || null
  });
  const cards = [], errors = [];
  const pending = consent.createPending();
  const router = createWorkflowRouter({
    workflowPending: pending,
    folderFlow: createFolderFlow({
      checkpointFile: path.join(root, 'checkpoint.json'),
      currentFolder: async () => { liveFgLookups++; return folders.get(osFg.hwnd) || null; },
      resolveTarget: (target) => verifyCapturedExplorerFolder(target, {
        getForeground: async () => { liveFgLookups++; return osFg; },
        resolveExplorerFolder: async (hwnd) => folders.get(hwnd) || null
      }),
      openFolder: async () => ''
    }),
    send: (ev, card) => {
      if (ev === 'guide:bubble' && card.kicker === 'ask first') cards.push(card);
      if (ev === 'guide:bubble' && card.kind === 'error') errors.push(card.text);
    }
  });
  t.after(() => router.cancel());
  const ask = 'Create a folder named NEXUS-ID-CHECK in this open folder, then open it.';

  // Capture Explorer A, close that input, then capture Explorer B.
  osFg = winA;
  const capA = targets.beginCapture('assist');
  await capA.promise;
  targets.clear(capA.id);

  osFg = winB;
  const capB = targets.beginCapture('assist');
  await capB.promise;
  assert.equal(targets.activeId(), capB.id);

  // Also test stale ID from an unclosed previous session (capB stays active).
  const beforeInvalidLookups = liveFgLookups;

  // 1. Stale A ID submitted while B is active -> rejected, B untouched, no live fg fallback.
  const staleRes = await targets.takeForSubmit(capA.id, 'typed');
  assert.equal(staleRes.invalid, true);
  assert.equal(staleRes.reason, 'stale');
  assert.equal(targets.activeId(), capB.id);
  await router.tryRouteWorkflow(ask, 'typed', { target: staleRes });

  // 2. Unrelated / invalid IDs -> rejected, B untouched.
  for (const [badId, reason] of [[999, 'unknown'], [0, 'invalid'], [-1, 'invalid'], [1.5, 'invalid'], [String(capB.id), 'invalid'], [NaN, 'invalid']]) {
    const res = await targets.takeForSubmit(badId, 'typed');
    assert.equal(res.invalid, true);
    assert.equal(res.reason, reason);
    assert.equal(targets.activeId(), capB.id);
    await router.tryRouteWorkflow(ask, 'typed', { target: res });
  }

  // 3. Missing ID (undefined / null) on a typed request -> rejected, B untouched.
  for (const missingId of [undefined, null]) {
    const res = await targets.takeForSubmit(missingId, 'typed');
    assert.equal(res.invalid, true);
    assert.equal(res.reason, 'missing');
    assert.equal(targets.activeId(), capB.id);
    await router.tryRouteWorkflow(ask, 'typed', { target: res });
  }

  // 4. Explicit bad ID on voice request is also rejected without touching B.
  const badVoice = await targets.takeForSubmit(capA.id, 'voice');
  assert.equal(badVoice.invalid, true);
  assert.equal(targets.activeId(), capB.id);

  // Confirm none of the rejected submissions triggered a live foreground lookup or approval.
  assert.equal(liveFgLookups, beforeInvalidLookups);
  assert.equal(cards.length, 0);

  // 5. Valid B ID works once (and concurrent duplicate submit gets "reused").
  const [validFirst, validDup] = await Promise.all([
    targets.takeForSubmit(capB.id, 'typed'),
    targets.takeForSubmit(capB.id, 'typed')
  ]);
  assert.equal(validFirst.id, capB.id);
  assert.equal(validFirst.folder, folderB);
  assert.equal(validDup.invalid, true);
  assert.equal(validDup.reason, 'reused');
  const taskB = router.tryRouteWorkflow(ask, 'typed', { target: validFirst });
  await new Promise(setImmediate);
  assert.equal(cards.length, 1);
  assert.ok(cards[0].hint.includes('Parent: ' + folderB));
  assert.equal(router.answerButton(cards[0].actions[1].id), true); // Not now
  await taskB;

  // 6. Reused B ID cannot be used again even while B is still the live foreground window.
  osFg = winB;
  const reusedB = await targets.takeForSubmit(capB.id, 'typed');
  assert.equal(reusedB.invalid, true);
  assert.equal(reusedB.reason, 'reused');
  await router.tryRouteWorkflow(ask, 'typed', { target: reusedB });
  assert.equal(cards.length, 1);

  // 7. Expired capture ID -> rejected and cannot fall back to live foreground.
  const capExp = targets.beginCapture('assist');
  await capExp.promise;
  clock += DEFAULT_TTL_MS + 1;
  const expiredRes = await targets.takeForSubmit(capExp.id, 'typed');
  assert.equal(expiredRes.invalid, true);
  assert.equal(expiredRes.reason, 'expired');
  assert.equal(targets.activeId(), null);
  await router.tryRouteWorkflow(ask, 'typed', { target: expiredRes });
  assert.equal(cards.length, 1);

  // 8. Replacing A with B without closing A still invalidates A immediately.
  const unclosedA = targets.beginCapture('assist');
  await unclosedA.promise;
  osFg = winB;
  const replacedB = targets.beginCapture('assist');
  await replacedB.promise;
  const oldARes = await targets.takeForSubmit(unclosedA.id, 'typed');
  assert.equal(oldARes.invalid, true);
  assert.equal(oldARes.reason, 'stale');
  assert.equal(targets.activeId(), replacedB.id);
  targets.clear(undefined); // missing clear ID must not wipe active B
  targets.clear(unclosedA.id); // stale clear ID must not wipe active B
  assert.equal(targets.activeId(), replacedB.id);

  // No folders created during any rejected or declined trial.
  assert.deepEqual(fs.readdirSync(folderA), []);
  assert.deepEqual(fs.readdirSync(folderB), []);
  for (const msg of errors.slice(0, 9)) assert.match(msg, /full folder path/i);
});
