const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const dir = process.argv[2];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
app.setPath('userData', path.join(dir, 'pdf-profile'));
app.whenReady().then(async () => {
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8').replace(/^\uFEFF/, ''));
  const counts = Object.fromEntries(['PASS','FAIL','INCONCLUSIVE','NOT TESTED'].map(v => [v, report.cases.filter(c => c.verdict === v).length]));
  const html = `<!DOCTYPE html><meta charset="utf-8"><style>
  @page {size:A4;margin:16mm} body{font:11pt Arial;color:#18252e} h1{font-size:25pt;color:#123f55} h2{color:#123f55} table{width:100%;border-collapse:collapse} th,td{padding:7px 5px;border-bottom:1px solid #ccd7dd;text-align:left;vertical-align:top} th{background:#e3eef2} tr{break-inside:avoid} pre{white-space:pre-wrap;overflow-wrap:anywhere;font:10pt Arial} p{overflow-wrap:anywhere} .event{margin:0 0 12px} .meta{font-size:9pt;color:#475661} .summary{background:#edf4f7;padding:12px}
  </style><h1>NEXUS Search v3 — Live QA</h1><p>${esc(report.date)}<br>${esc(report.build)}<br>${esc(report.directory)}</p><p>Setup: ${esc(report.setupError || 'Completed')}<br>Initial switches: ${esc(JSON.stringify(report.settings))}</p><p class="summary">${Object.entries(counts).map(([k,v])=>esc(k)+': '+v).join(' &nbsp; | &nbsp; ')}</p>
  <h2>Test results</h2><table><thead><tr><th>ID</th><th>Test</th><th>Verdict</th><th>Reason</th><th>Seconds</th></tr></thead><tbody>${report.cases.map(c=>`<tr><td>${c.id}</td><td>${esc(c.name)}</td><td>${esc(c.verdict)}</td><td>${esc(c.reason)}</td><td>${c.seconds}</td></tr>`).join('')}</tbody></table><h2>Evidence and timings</h2>
  ${report.events.map(e=>`<div class="event"><div class="meta">${esc(e.case)} · ${esc(e.time)} · ${esc(e.kind)} · ${e.ms} ms · ${esc(e.screenshot)}</div><pre>${esc(e.text)}</pre></div>`).join('')}`;
  const file = path.join(dir,'report.html');
  fs.writeFileSync(file, html);
  const win = new BrowserWindow({show:false, webPreferences:{sandbox:true}});
  await win.loadFile(file);
  fs.writeFileSync(path.join(dir,'report.pdf'), await win.webContents.printToPDF({printBackground:true,preferCSSPageSize:true}));
  win.destroy();
  app.exit(0);
}).catch(err => {console.error(err);app.exit(1)});
