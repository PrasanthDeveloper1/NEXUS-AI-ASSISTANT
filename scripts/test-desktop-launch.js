// Explicit opt-in. Activates real windows, but no clicks, typing, sends or
// private chat contents are passed to the model or stored in test output.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createNativeBridge} = require('../companion/src/integrations/native-bridge');
const {createProbe} = require('../companion/src/win/probe');
const {createDesktopProbe,distinctControls} = require('../companion/src/hands/desktop-probe');
const {HandsAgent} = require('../companion/src/hands/agent');
const {createCatalogCache} = require('../companion/src/hands/launch-catalog');
const {loadCatalog} = require('../companion/src/reflex/catalog');
const {createActions} = require('../companion/src/hands/actions');
const consent = require('../companion/src/hands/consent');
const {search} = require('../companion/src/hands/communication');

test('real Windows foreground and agent routing up to the first search input', {
  skip:process.platform!=='win32' || process.env.NEXUS_TEST_ACTIVATION!=='1'
},async t=>{
  const native=createNativeBridge();
  const probe=createDesktopProbe({nativeReadOnly:native.readOnlyView()});
  const hands=createProbe({script:path.resolve(__dirname,'../companion/src/reflex/hands.ps1')});
  t.after(()=>{hands.stop();probe.stop();native.close();});
  probe.start(); hands.start();
  for(let i=0; (!probe.available || !hands.available) && i<160; i++) await new Promise(r=>setTimeout(r,100));
  assert.ok(probe.available);
  const cache=createCatalogCache(()=>loadCatalog(probe));
  const allowed=new Set(['microsoft edge','whatsapp']);
  const catalog=(await cache.ready()).filter(a=>allowed.has(a.name.toLowerCase()));
  const real=createActions({
    probe, selfPid:process.pid, apps:catalog, nativeBridge:{winList:native.winList,winActivate:native.winActivate},
    launchApp:id=>{
      assert.ok(catalog.some(a=>a.appId===id));
      spawn('explorer.exe',['shell:AppsFolder\\'+id],{windowsHide:true,stdio:'ignore'}).unref();
    },
    hands:{request:(op,params,ms)=>{
      assert.equal(op,'win.activate');
      return hands.request(op,params,ms);
    }}
  });
  let proposed, requested, observed, field, split=false;
  const agent=new HandsAgent({
    send:()=>{},log:m=>{if(m.startsWith('loop failed:')) t.diagnostic(m);},safetyChecks:()=>true,
    consent:{preview:consent.preview,pending:{ask:async card=>{
      split=card.mandatory && card.title==='Message Prasanth?' && card.detail==='working properly';
      return {answered:true,yes:split};
    }}},
    read:async()=>{
      const fg=await probe.request('fg',{ignorePid:process.pid},2500);
      observed=fg?.process;
      t.diagnostic('foreground '+[observed,fg?.hwnd,fg?.pid,fg?.hostPid].join('/'));
      const elements=[];
      if (split && /^whatsapp(?:\.root)?(?:\.exe)?$/i.test(observed)) {
        const primary=await probe.request('uia.list',{hwnd:fg.hwnd,ignorePid:process.pid,max:150,budgetMs:1200},3000);
        let rows=primary?.elements || [];
        if(!rows.some(search)) rows=await native.uiaList(fg.hwnd,4500) || [];
        elements.push(...distinctControls(rows.filter(search)));
        field=elements.length===1 ? elements[0] : null;
      }
      return {fg,elements,originPhys:{x:0,y:0}};
    },
    // Deterministic proposal to isolate OS delivery from model performance.
    // scripts/test-local-message.js tests actual GPU inference on a mock chat.
    llm:()=>({provider:'local',ready:true,complete:async()=>{
      if(!field) throw Error('Expected exactly one search control');
      return '[DO:type_text '+JSON.stringify({id:field.id,text:'Prasanth',submit:false})+']';
    }}),
    actions:{run:async(name,args,ctx)=>{
      if(name==='open_app' && args.name.toLowerCase()===requested)
        return {...await real.run(name,args,ctx),noLook:true};
      proposed={name,text:args.text,field:ctx.expectedField,replace:ctx.replaceSearch};
      return {ok:false,guarded:true,report:'Test stopped before input'};
    }}
  });
  for(const app of ['edge','whatsapp']){
    requested=app;
    await agent.run('open '+app,'typed');
    assert.equal(agent.last?.outcome,'ok',app+' foreground: '+observed);
    assert.equal(proposed,undefined);
    t.diagnostic(app+' verified as '+observed);
  }
  await agent.run('Open WhatsApp and message Prasanth working properly, stop before sending','typed');
  assert.equal(split,true);
  assert.ok(field,'single accessible search field in '+observed);
  assert.deepEqual(proposed,{name:'type',text:'Prasanth',field:field.name,replace:true});
  assert.equal(agent.last?.outcome,'guarded');
});
