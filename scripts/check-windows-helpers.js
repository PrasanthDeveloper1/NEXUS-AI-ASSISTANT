'use strict';
// A healthy model does not prove that Windows can start the input helper.
// Parse all helpers with the same PowerShell used by the desktop app.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const helpers = ['reflex/hands.ps1', 'win/probe.ps1', 'win/ocr.ps1', 'reflex/desktop.ps1'];
function verifyHelpers(root, packaged = false) {
  if (process.platform !== 'win32') throw Error('Windows is required to verify the desktop helpers.');
  const files = helpers.map(rel => path.join(root, rel));
  for (const file of files) {
    if (!fs.statSync(file).size) throw Error('Empty helper ' + file);
    if (packaged) {
      const fallback = path.resolve(root, '../../../win', path.basename(file));
      if (!fs.readFileSync(file).equals(fs.readFileSync(fallback))) throw Error('Inconsistent packaged helper ' + file);
    }
  }
  const ps = (args, options = {}) => {
    const r = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass', ...args], {
      encoding:'utf8', timeout:20000, windowsHide:true, ...options
    });
    if (r.error || r.status !== 0 || r.stderr.trim()) throw Error('Windows helper check failed. ' + (r.error || r.stderr || r.status));
    return r.stdout.trim();
  };
  ps(['-Command', '$ErrorActionPreference="Stop"; foreach($file in ($env:NEXUS_PS_CHECK | ConvertFrom-Json)) { $errs=$null; $t=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($file,[ref]$t,[ref]$errs); if ($errs.Count) { throw "$file line $($errs[0].Extent.StartLineNumber) $($errs[0].Message)" } }'],
     {env:{...process.env,NEXUS_PS_CHECK:JSON.stringify(files)}});
  const lines=ps(['-File',files[0]],{input:'{"id":1,"op":"ping"}\n'}).split(/\r?\n/).map(x=>JSON.parse(x));
  if (lines.length!==2 || lines[0].ev!=='ready' || lines[1].id!==1 || !lines[1].ok) throw Error('Hands did not answer a single ping.');
  console.log('Windows helper syntax and Hands startup passed.');
}
if (require.main===module) verifyHelpers(path.resolve(__dirname,'../companion/src'));
module.exports = {verifyHelpers};
