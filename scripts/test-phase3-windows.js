'use strict';
// Opt-in integration check. Only address the two temporary forms created by this child.
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createProbe}=require('../companion/src/win/probe');
const {createDesktopControl}=require('../companion/src/workflows/desktop-control');
const {desktopRequest}=require('../companion/src/workflows/desktop-request');
test('isolated Windows forms: inspect, arrange, minimize, restore, maximize and close', {skip:process.platform!=='win32',timeout:40000},async t=>{
  const name='Phase3-'+randomUUID();
  const fixture=String.raw`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName PresentationFramework
    $app=New-Object System.Windows.Application
    $a=New-Object System.Windows.Window
    $b=New-Object System.Windows.Window
    $a.Title=$env:QA_NAME+'-A'
    $b.Title=$env:QA_NAME+'-B'
    $a.Width=$b.Width=480
    $a.Height=$b.Height=320
    $button=New-Object System.Windows.Controls.Button
    $button.Content='Test button'
    $button.Add_Click({$b.Close()})
    $b.Content=$button
    $menu=New-Object System.Windows.Controls.Menu
    $item=New-Object System.Windows.Controls.MenuItem
    $item.Header='Test menu'
    $null=$item.Items.Add('Test item')
    $null=$menu.Items.Add($item)
    $a.Content=$menu
    $a.Show()
    $b.Show()
    $timeout=New-Object System.Windows.Threading.DispatcherTimer
    $timeout.Interval=[TimeSpan]::FromSeconds(30)
    $timeout.Add_Tick({$a.Close();$b.Close()})
    $timeout.Start()
    [Console]::WriteLine('ready')
    $null=$app.Run($a)
  `;
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',fixture],
    {env:{...process.env,QA_NAME:name},windowsHide:true});
  const root=process.env.NEXUS_QA_HANDS_DIR||path.resolve(__dirname,'../companion/src/reflex');
  const h=createProbe({script:path.join(root,'hands.ps1')});
  t.after(()=>{h.stop();if(child.exitCode===null)child.kill();});
  h.start();
  await new Promise((resolve,reject)=>{
    child.stdout.once('data',resolve);
    child.once('exit',()=>reject(Error('Fixture ended early')));
    child.once('error',reject);
    child.stderr.on('data',s=>{t.diagnostic(String(s));reject(Error(String(s)));});
  });
  const request=async (op,p)=>{
    for (const w of [p.target,p.anchor,...(p.steps||[]).map(x=>x.target)].filter(Boolean)) {
      assert.equal(w.pid,child.pid);
      assert.ok(w.title.startsWith(name));
    }
    const r=await h.request(op,{...p,selfPid:process.pid,deadline:Date.now()+10000},12000);
    if (op==='desktop.list') r.windows=r.windows.filter(w=>w.pid===child.pid && w.title.startsWith(name));
    return r;
  };
  const controller=createDesktopControl({request});
  const [a,b]= (await request('desktop.list',{})).windows.sort((x,y)=>x.title.localeCompare(y.title));
  assert.equal(a.title,name+'-A');
  assert.equal(b.title,name+'-B');
  const run=async (cmd,fg=a)=>{
    const plan=await controller.prepare(desktopRequest(cmd),{fg},()=>true);
    const r=await controller.execute(plan,()=>true);
    assert.equal(r.ok,true,cmd+': '+r.message);
    t.diagnostic(r.message);
  };
  await assert.rejects(request('desktop.apply',{target:{...a,title:name+'-stale'},action:'minimize'}),/changed/);
  await run('Arrange '+a.title+' and '+b.title+' side by side');
  await run('Minimize everything except '+a.title);
  await run('Restore '+b.title);
  await run('Maximize '+a.title);
  await run('Restore '+a.title);
  await run('Switch to '+b.title);
  await run('Switch to '+a.title);
  await run('Open the Test menu menu');
  await run('Click the Test button button',b);
  await run('Close this window');
});



