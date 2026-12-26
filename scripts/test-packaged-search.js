'use strict';
// Run with node_modules/electron/dist/electron.exe scripts/test-packaged-search.js
const {app}=require('electron');
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const build=fs.readFileSync(path.join(root,'dist/current.txt'),'utf8').trim();
assert.match(build,/^nexus[-\w.]+$/);
const base=path.join(root,'dist',build,'resources','app.asar','companion','src','search');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-packed-search-'));
app.setPath('userData',temp);
app.on('window-all-closed',()=>{}); // Continue to the Explorer check after the layout window closes.
app.whenReady().then(async()=>{
  const {createClient}=require(path.join(base,'client'));
  const {parse}=require(path.join(base,'query'));
  async function checkUpdates(client,dir,scanning) {
    const prefix='NX-'+Date.now();
    const a=path.join(dir,'A'),b=path.join(dir,'B');
    fs.mkdirSync(a);fs.mkdirSync(b);
    const src=path.join(a,prefix+'-NEW-01.txt');
    const renamed=path.join(a,prefix+'-RENAMED-01.txt');
    const dest=path.join(b,path.basename(renamed));
    async function measure(label,change,expected) {
      const started=Date.now();
      change();
      const observations=[];
      do {
        const r=await client.search(parse('Find '+prefix));
        const ok=r.matches===expected.length && r.hits.length===expected.length &&
          r.hits.every(h=>expected.includes(h.path));
        observations.push({ms:Date.now()-started,ok,scanning:r.scanning,matches:r.matches});
        if(ok) {
          console.log(label,JSON.stringify(observations));
          assert.equal(r.scanning,scanning);
          return;
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      } while(Date.now()-started<5000);
      assert.fail(label+' timed out '+JSON.stringify(observations));
    }
    await measure('create',()=>fs.writeFileSync(src,'example',{flag:'wx'}),[src]);
    await measure('rename',()=>fs.renameSync(src,renamed),[renamed]);
    await measure('move',()=>fs.renameSync(renamed,dest),[dest]);
    await measure('delete',()=>fs.unlinkSync(dest),[]);
  }
  if (process.argv.includes('--during-refresh')) {
    // Exercise the real Windows roots under load with an isolated snapshot.
    const snapshot=path.join(temp,'snapshot','index.jsonl');
    fs.mkdirSync(path.dirname(snapshot));
    fs.copyFileSync(path.join(process.env.APPDATA,'NEXUS','companion','file-search','index.jsonl'),
      snapshot,fs.constants.COPYFILE_EXCL);
    const real=createClient({cache:snapshot});
    try {
      real.start();
      const deadline=Date.now()+90000;
      for (;;) {
        const s=await real.status();
        if (s.cached && s.scanning && s.visited>0) {
          console.log('Refresh in progress',s.count,'items',s.visited,'folders');
          break;
        }
        assert.ok(s.scanning && Date.now()<deadline,'No active snapshot refresh');
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      const qa=fs.mkdtempSync(path.join(app.getPath('downloads'),'NEXUS-search-check-'));
      try {await checkUpdates(real,qa,true);}
      finally {
        for (const sub of ['A','B','']) {
          try {fs.rmdirSync(path.join(qa,sub));} catch {} // Only remove empty test directories.
        }
      }
    } finally {real.close();fs.unlinkSync(snapshot);}
  }
  if (process.argv.includes('--benchmark')) {
    const real=createClient({watch:process.argv.includes('--watch')});
    const monitor=setInterval(async()=>{
      try {const s=await real.status();console.log('Progress',s.visited,s.count,s.elapsedMs);} catch {}
    },30000);
    try {
      const started=Date.now();
      const status=await real.start();
      console.log('Indexed',status.count,'in',Date.now()-started,'ms. Limited:',status.limited,'Skipped:',status.missed);
      for (const q of ['find my resume','find all PDFs on D drive','show videos larger than 1 GB','find folder project']) {
        const timings=[];
        for(let n=0;n<3;n++) {
          const start=Date.now();
          await real.search(parse(q));
          timings.push(Date.now()-start);
        }
        console.log(q,timings.join(', '),'ms');
      }
    } finally {clearInterval(monitor);real.close();}
  }
  const folder=path.join(temp,'data');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'Project notes.txt'),'An overview of artificial intelligence and machine learning.');
  fs.writeFileSync(path.join(folder,'Recipe.txt'),'Chocolate cupcakes with buttercream frosting.');
  const client=createClient({roots:[folder],cache:path.join(temp,'index','data.jsonl')});
  try {
    assert.equal((await client.start()).count,2);
    await checkUpdates(client,folder,false);
    const r=await client.search(parse('find my project'));
    assert.equal(r.hits[0].name,'Project notes.txt');
    console.log('PASS packaged search process and named file');
    const content=await client.search(parse('find a document containing artificial intelligence'));
    assert.equal(content.hits.length,1);
    console.log('PASS text search');
    const semantic=await client.search(parse('find documents about machine learning algorithms'));
    console.log('Topic search:',semantic.note);
    assert.deepEqual(semantic.hits.map(r=>r.name),['Project notes.txt']);
    assert.match(semantic.note,/Meaning from/);
    const {createController}=require(path.join(base,'controller'));
    const {createForegroundOwner}=require(path.join(base,'../tasks/foreground-owner'));
    const owner=createForegroundOwner(),opened=[];
    let card;
    const ui=createController({client,owner,shell:{openPath:p=>{opened.push(p);return '';}},
      handsOn:()=>true,roomMic:()=>false,show:(text,actions)=>{card={text,actions};},
      busy:()=>false,begin(){},end(){},flash:assert.fail});
    async function ask(prompt,source='typed'){
      card=null;
      assert.equal(prompt.startsWith('search-')?ui.button(prompt):ui.route(prompt,source),true);
      for(let n=0;owner.active() && n<200;n++) await new Promise(r=>setTimeout(r,25));
      assert.ok(card,prompt);
      return card;
    }
    const original=path.join(folder,'NEXUS-IDX-NEW-01.txt');
    const renamed=path.join(folder,'NEXUS-IDX-RENAMED-01.txt');
    fs.writeFileSync(original,'initial');
    async function waitFor(prompt,p){
      const start=Date.now();
      while(Date.now()-start<5000){
        const response=await ask(prompt);
        if(response.text.includes(p)) return response;
        await new Promise(r=>setTimeout(r,50));
      }
      assert.fail('No match for '+prompt);
    }
    const selected=await waitFor('Find NEXUS-IDX-NEW-01',original);
    fs.writeFileSync(original,'new version');
    assert.match((await ask(selected.actions[0].id)).text,/moved or changed/);
    assert.equal(opened.length,0);
    fs.renameSync(original,renamed);
    await waitFor('Find NEXUS-IDX-RENAMED-01',renamed);
    assert.match((await ask('Find NEXUS-IDX-NEW-01')).text,/No verified/);
    assert.ok((await ask('Find nexus idx renamed zero one','voice')).text.includes(renamed));
    assert.match((await ask('File search status')).text,/Indexed.*Last completed/);
    console.log('PASS packaged routing, stale refusal, rename, voice transcript and completed status');
    const {BrowserWindow}=require('electron');
    const win=new BrowserWindow({show:false,width:1366,height:768,useContentSize:true});
    try {
      const css=fs.readFileSync(path.join(base,'../../renderer/styles.css'),'utf8');
      await win.loadURL('data:text/html,'+encodeURIComponent('<div id="guide-bubble" data-style="file-search"><div class="gb-text"></div><div class="gb-actions"><button>Open 1</button></div></div>'));
      await win.webContents.insertCSS(css);
      const sizes=await win.webContents.executeJavaScript('(()=>{const t=document.querySelector(".gb-text");t.textContent=("1. File\\n"+"W".repeat(250)+"\\n").repeat(3);return [t.clientWidth,t.scrollWidth,t.scrollHeight,t.clientHeight,getComputedStyle(t).overflowY,document.querySelector("button").getBoundingClientRect().bottom,innerHeight]})()');
      const [w,sw,sh,h,overflow,bottom,screenHeight]=sizes;
      assert.ok(w>0 && sw<=w && sh>h && overflow==="auto" && bottom<screenHeight,JSON.stringify(sizes));
      console.log('PASS long paths wrap and scroll with buttons visible at 1366 x 768');
    } finally {win.destroy();}
    fs.mkdirSync(path.join(folder,'Fresh folder'));
    for (let i=0;i<25;i++) {
      await new Promise(r=>setTimeout(r,100));
      if ((await client.search(parse('find folder Fresh'))).hits.length===1) {
        console.log('PASS packaged watcher');
        if(process.argv.includes('--explorer')) {
          const {createController}=require(path.join(base,'controller'));
          const {createForegroundOwner}=require(path.join(base,'../tasks/foreground-owner'));
          const owner=createForegroundOwner();
          let response;
          const ui=createController({client,owner,shell:require('electron').shell,busy:()=>false,
            handsOn:()=>true,roomMic:()=>false,show:text=>{response=text;},begin(){},end(){},flash:assert.fail});
          assert.equal(ui.route('open folder Fresh','typed'),true);
          while(owner.active()) await new Promise(r=>setTimeout(r,50));
          const expected=path.join(folder,'Fresh folder');
          assert.equal(response,'Opened '+expected);
          const check=require('child_process').execFileSync('powershell.exe',['-NoProfile','-Command',
            '$s=New-Object -ComObject Shell.Application; for($i=0;$i -lt 32;$i++){foreach($w in $s.Windows()){if($w.Document.Folder.Self.Path -eq $env:NEXUS_EXPECTED){Write-Output "matched";exit}};Start-Sleep -Milliseconds 250}'],
            {env:{...process.env,NEXUS_EXPECTED:expected},windowsHide:true,encoding:'utf8',timeout:15000});
          assert.equal(check.trim(),'matched');
          console.log('PASS verified temporary folder in Explorer');
        }
        return;
      }
    }
    assert.fail('no directory update');
  } finally {client.close();}
}).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});
