'use strict';
const {execFile}=require('node:child_process');
// Look only at shortcut metadata. Never launch a link or read its target.
function recentFiles(signal) {
  const script=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$recent=[Environment]::GetFolderPath('Recent')
if(!$recent){throw 'No Recent folder'}
$ws=New-Object -ComObject WScript.Shell
Get-ChildItem -LiteralPath $recent -File -Filter '*.lnk' | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 300 | ForEach-Object {
  try {
    $p=$ws.CreateShortcut($_.FullName).TargetPath
    if($p -match '^[A-Za-z]:\\'){[pscustomobject]@{file=$p;at=([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeMilliseconds()} | ConvertTo-Json -Compress}
  } catch {}
}`;
  return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:5000,signal,maxBuffer:512*1024},(error,out)=>{
      if(error) return reject(error);
      try {resolve(out.trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)));}
      catch(e){reject(e);}
    }));
}
module.exports={recentFiles};
