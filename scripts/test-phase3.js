'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {desktopRequest:parse,shortcutFor}=require('../companion/src/workflows/desktop-request');
const {createDesktopControl}=require('../companion/src/workflows/desktop-control');
const {createWorkflowRouter}=require('../companion/src/app/router');
const {createPending,preview}=require('../companion/src/hands/consent');
const {createWorkflowRunner}=require('../companion/src/workflows/windows-templates');
const {createActions}=require('../companion/src/hands/actions');
const win=(process,n,title=process)=>({process,title,pid:n+500,hwnd:n,minimized:false});
const chrome=win('chrome',1,'Tab - Google Chrome'), note=win('Notepad',2,'Untitled - Notepad'), ppt=win('POWERPNT',3);
const yes=()=>true;
function setup(rows=[chrome,note,ppt],mock=()=>null) {
  const log=[];
  async function request(op,args) {
    log.push({op,args});
    return mock(op,args) || (op==='desktop.list'?{ok:true,windows:rows}:op==='desktop.inspect'?{ok:true,identity:'id'}:{verified:true,message:'verified'});
  }
  const desktop=createDesktopControl({request,launch:async name=>{
    log.push({op:'launch',name});
    rows.push(name==='chrome'?chrome:note);
    return {verified:true,report:'Verified '+name};
  }});
  const plan=(t,fg=note)=>desktop.prepare(parse(t),{fg},yes);
  return {desktop,log,plan,run:async t=>desktop.execute(await plan(t),yes)};
}
test('routes roadmap commands and leaves file search, messaging and negation alone',()=>{
  for (const [text,op] of Object.entries({
    'Open Chrome and Notepad side by side.':'pair','Minimize everything except PowerPoint.':'minimizeAll',
    'Switch back to my previous application.':'previous','Pause the video.':'media',
    'Open, Notepad.':'open','Close this window':'close','Maximise Word':'maximize',
    'Which application is currently active?':'active','List all open windows':'list',
    'Snap Chrome to the right':'right','Press control plus shift plus P in VS Code':'shortcut',
    'Open the File menu in Notepad':'control','Click button Save in Word':'control',
    'Start slide show in PowerPoint':'shortcut','Resume playback':'media','Previous song':'media',
    'Set volume to 43 percent':'setting','Lower screen brightness by 12%':'setting'
  })) assert.equal(parse(text)?.op,op,text);
  for (const text of ['Open result 1','Open the Downloads folder','Find files on D drive','Open File Explorer',
    'Do not close Word','Find folder Silver Meadow 8537','Send a message to John','Create a folder named left',
    'Move the selected file to right','stop','open this pc and open IGC folder on d drive']) assert.equal(parse(text),null,text);
});
test('two cold starts, both placements and a joint layout check',async()=>{
  const {run,log}=setup([]);
  assert.ok((await run('Open Chrome and Notepad side by side')).ok);
  assert.deepEqual(log.filter(l=>l.op==='launch').map(l=>l.name),['chrome','notepad']);
  const steps=log.filter(l=>l.op==='desktop.apply').map(l=>l.args);
  assert.deepEqual(steps.map(s=>s.action),['left','right']);
  assert.equal(steps[1].anchor,chrome);
  assert.equal(log.at(-1).op,'desktop.verify');
});
test('failure after first placement stops the plan and reports partial progress',async()=>{
  const {run}=setup(undefined,(op,p)=>p.action==='right'?{verified:false,message:'cannot resize'}:null);
  const r=await run('arrange Chrome and Notepad side by side');
  assert.equal(r.ok,false);assert.match(r.message,/verified\ncannot resize/);
});
test('missing exception, aliases of the same app and ambiguous names never mutate',async()=>{
  const {plan,log}=setup([chrome,note,win('notepad',4)]);
  await assert.rejects(plan('Minimize everything except PowerPoint'),/Cannot identify/);
  await assert.rejects(plan('Close Notepad'),/Several/);
  await assert.rejects(plan('Open Chrome and Google Chrome side by side'),/different/);
  assert.ok(log.every(l=>l.op==='desktop.list'));
});
test('except keeps every matching window, skipping already minimized windows',async()=>{
  const {run,log}=setup([ppt,win('powerpnt',5),{...note,minimized:true},chrome]);
  assert.ok((await run('Minimize everything except PowerPoint')).ok);
  assert.deepEqual(log.filter(l=>l.op==='desktop.apply').map(l=>l.args.target),[chrome]);
  assert.equal(log.at(-1).args.keep.length,2);
});
test('active window is bound to captured identity, including title',async()=>{
  const {run,desktop,plan}=setup();
  assert.match((await run('Which app is active?')).message,/Untitled/);
  await assert.rejects(desktop.prepare(parse('Close this window'),{invalid:true,fg:note},yes),/active window/);
  await assert.rejects(plan('minimize this window',{...note,pid:44}),/active window/);
  await assert.rejects(plan('close this window',{...note,title:'another document'}),/active window/);
});
test('switch prefers recent non-current app over stacking order and ignores disappeared windows',async()=>{
  const {plan,desktop}=setup();
  desktop.remember(ppt);desktop.remember(win('skype',7));desktop.remember(note);
  assert.equal((await plan('Switch back')).slots[0].w,ppt);
});
test('shortcuts respect the app-specific allowlist and control identity carries through',async()=>{
  const {plan,run,log}=setup();
  assert.equal((await plan('Press Ctrl+T in Chrome')).key,'ctrl+t');
  assert.equal(shortcutFor(win('firefox',5),'downloads')[0],'ctrl+shift+y');
  assert.equal(shortcutFor(win('code',7),'command palette')[0],'ctrl+shift+p');
  assert.equal(shortcutFor(ppt,'slide show')[0],'f5');
  await assert.rejects(plan('Press Ctrl+L in Notepad'),/not supported/);
  await assert.rejects(plan('Press Alt+F4 in Chrome'),/not supported/);
  assert.ok((await run('Open File menu in Notepad')).ok);
  assert.equal(log.at(-1).args.identity,'id');
});
test('stale close approval and lost focus cannot target a replacement',async()=>{
  const rows=[note]; const {plan,desktop,log}=setup(rows);
  const close=await plan('Close Notepad');
  assert.equal(close.firm,true);
  rows[0]={...note,title:'Different'};
  assert.equal((await desktop.execute(close,yes)).ok,false);
  assert.ok(!log.some(l=>l.op==='desktop.apply'));
});
test('decline, stale approval, spoken yes, Esc and disabled Hands all fail closed',async()=>{
  for (const choice of ['decline','cancel','off','room','yes']) {
    const {desktop,log}=setup();
    const pending=createPending();
    const bubbles=[];
    const router=createWorkflowRouter({desktopControl:desktop,workflowPending:pending,handsOn:()=>choice!=='off',
      isOpenMic:()=>choice==='room',send:(event,p)=>{if(event==='guide:bubble') bubbles.push(p);}});
    const job=router.runMatchedWorkflow({id:'desktop_control',target:{fg:note},params:parse('Close this window')},'voice');
    await new Promise(resolve=>setImmediate(resolve));
    if (choice==='off'||choice==='room') assert.equal(pending.current(),null);
    else {
      assert.match(bubbles[0].text,/Untitled/);
      assert.equal(router.answerButton('wf-yes-expired'),false);
      assert.equal(pending.spoken('yes'),'needs-button');
      if (choice==='cancel') router.cancel();
      else assert.equal(router.answerButton(bubbles[0].actions[choice==='yes'?0:1].id),true);
    }
    await job;
    assert.equal(log.filter(l=>l.op==='desktop.apply').length,choice==='yes'?1:0);
  }
});
test('stop during layout prevents the next step',async()=>{
  let active=true;
  const {plan,desktop,log}=setup(undefined,op=>{if(op==='desktop.apply')active=false;});
  const result=await desktop.execute(await plan('Arrange Chrome and Notepad side by side'),()=>active);
  assert.equal(result.ok,false);assert.equal(log.filter(x=>x.op==='desktop.apply').length,1);
});
test('no media session and unconfirmed changes are failures',async()=>{
  const {run,log}=setup([],()=>({message:'no session',ok:true}));
  for (const s of ['Pause the video','resume music','stop playback','next track','previous song']) assert.equal((await run(s)).ok,false);
  assert.deepEqual(log.map(l=>l.args.action),['pause','play','stop','next','previous']);
});
test('agent fallback cannot silently close another window',async()=>{
  const {run}=createActions({hands:{request:async()=>({ok:true,windows:[note]})}});
  const r=await run('window_control',{action:'close',name:'notepad'},{fg:chrome});
  assert.equal(r.ok,false);
  const card=preview({name:'window_control',args:{action:'close'}});
  assert.ok(card.mandatory && card.firm);
});
test('volume delta uses the live level, reads it back and refuses failed reads',async()=>{
  let level=42, mute=false, broken=false, writes=0;
  const runner=createWorkflowRunner({flaui:{available:yes,request:async p=>{
    if (p.action==='get') return broken?null:{ok:true,volume:level,muted:mute};
    writes++;
    if (p.action==='set') level=p.volume;
    else mute=p.action==='mute';
    return {ok:true};
  }}});
  const exec=t=>runner.runWorkflow(parse(t).wf);
  assert.ok((await exec('volume up by 12%')).ok);assert.equal(level,54);
  assert.ok((await exec('mute')).ok);assert.equal(mute,true);
  broken=true;
  assert.equal((await exec('lower volume')).ok,false);assert.equal(writes,2);
  assert.equal((await exec('set volume to 30%')).ok,false);
});
test('brightness reads the panel after setting, never assumes success',async()=>{
  let actual=60;
  const runner=createWorkflowRunner({execFn:async(_,__,o)=>({ok:true,stdout:o.env.NUS_PANEL?String(actual):JSON.stringify({name:'screen',level:50})})});
  const wf=parse('increase brightness by 10%').wf;
  assert.ok((await runner.runWorkflow(wf)).ok);
  actual=55;assert.equal((await runner.runWorkflow(wf)).ok,false);
  actual='invalid';assert.equal((await runner.runWorkflow(wf)).ok,false);
});
test('external brightness uses actual monitor level, refuses ambiguous devices and mismatched readback',async()=>{
  let level=35,sets=0,multiple=false,stuck=false;
  const runner=createWorkflowRunner({execFn:async()=>({ok:true,stdout:'UNSUPPORTED'}),flaui:{available:yes,request:async p=>{
    if(p.action==='set'){sets++;if(!stuck)level=p.level;}
    const m={monitor:'panel',percent:level};
    return {ok:true,monitors:multiple?[m,m]:[m]};
  }}});
  const wf=parse('increase brightness by 10%').wf;
  assert.ok((await runner.runWorkflow(wf)).ok);assert.equal(level,45);
  multiple=true;assert.equal((await runner.runWorkflow(wf)).ok,false);assert.equal(sets,1);
  multiple=false;stuck=true;assert.equal((await runner.runWorkflow(wf)).ok,false);
});
