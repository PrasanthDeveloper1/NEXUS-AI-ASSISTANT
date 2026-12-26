// Opt-in Windows test: node scripts/test-local-message.js
// Requires the current portable model and local llama runtime. All screens,
// approvals and input devices below are synthetic. Never bind them to Windows.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');

function screens(dir) {
  const draw = `$ErrorActionPreference = 'Stop'
$dir = $env:NEXUS_DATA_DIR
Add-Type -AssemblyName System.Drawing
foreach($i in 0..3){
$img = [System.Drawing.Bitmap]::new(1280,720)
$gr=[System.Drawing.Graphics]::FromImage($img)
$gr.Clear([System.Drawing.Color]::FromArgb(24,25,27))
$font=[System.Drawing.Font]::new('Arial',18)
$gr.DrawString('Chats',$font,[System.Drawing.Brushes]::White,38,28)
$gr.FillRectangle([System.Drawing.Brushes]::DarkSlateGray,30,80,382,60)
$gr.DrawString($(if ($i -eq 1) {'Prasanth'}else{'Search or start a new chat'}),$font,[System.Drawing.Brushes]::White,45,95)
if($i -eq 1){$gr.DrawString('Prasanth',$font,[System.Drawing.Brushes]::White,45,197)}
if($i -ge 2){$gr.DrawString('Prasanth',$font,[System.Drawing.Brushes]::White,470,35);$gr.FillRectangle([System.Drawing.Brushes]::DarkSlateGray,455,630,765,65);$gr.DrawString($(if ($i -eq 3) {'working properly'}else{'Type a message'}),$font,[System.Drawing.Brushes]::White,475,647)}
$img.Save((Join-Path $dir "$i.png"),[System.Drawing.Imaging.ImageFormat]::Png)
$font.Dispose();$gr.Dispose();$img.Dispose()
}
`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', draw], {windowsHide: true});
  return Array.from({length: 4}, (_, i) => ({
    dataUrl: 'data:image/png;base64,' + fs.readFileSync(path.join(dir, i + '.png')).toString('base64'),
    width: 1280, height: 720, pxWidth: 1280, pxHeight: 720,
    display: {scaleFactor: 1, bounds: {x: 0, y: 0, width: 1280, height: 720}}
  }));
}

test('local vision model separates recipient and draft and stops before sending', {skip: process.platform !== 'win32'}, async t => {
  const dist = path.join(__dirname, '..', 'dist');
  const build = fs.readFileSync(path.join(dist, 'current.txt'), 'utf8').trim();
  assert.match(build, /^nexus(?:-[a-zA-Z0-9.]+)*$/);
  const models = path.join(dist, build, 'resources', 'Local LLM');
  assert.ok(fs.statSync(models).isDirectory());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-message-'));
  Object.assign(process.env, {
    USERPROFILE: dir, NEXUS_DATA_DIR: dir, NEXUS_LOCAL_MODEL_DIR: models,
    NEXUS_LOCAL_MODEL_ALIAS: 'qwen3.5:4b',
    APPDATA: path.join(dir, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(dir, 'AppData', 'Local')
  });
  for (const p of [process.env.APPDATA, process.env.LOCALAPPDATA]) fs.mkdirSync(p, {recursive: true});
  const frames = screens(dir);
  const {HandsAgent} = require('../companion/src/hands/agent');
  const {createActions} = require('../companion/src/hands/actions');
  const consent = require('../companion/src/hands/consent');
  const server = require('../src/llama-server');
  t.after(() => server.stop());
  const llm = require('../companion/src/llm').createLLM({provider: 'local'});
  const el = (id, name, type, x, y, w, h) => ({
    id, name, type, rect: {x, y, w, h}, box: [x / 1280, y / 720, w / 1280, h / 720]
  });
  const search = el(1, 'Search or start a new chat', 'Edit', 30, 80, 382, 60);
  const result = el(2, 'Prasanth', 'ListItem', 30, 175, 382, 75);
  const header = el(3, 'Prasanth', 'Header', 450, 20, 770, 65);
  const editor = el(4, 'Type a message', 'Edit', 455, 630, 765, 65);
  let phase = 0, calls = 0, focus = null;
  const approvals = [], typed = [], unexpected = [];
  function reject(reason) {
    unexpected.push(reason);
    throw new Error(reason);
  }
  const actions = createActions({
    sleep: async () => {},
    probe: {request: async () => ({element: focus})},
    hands: {request: async (op, p) => {
      const inside = ({rect: r}) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
      if (op === 'mouse.click') {
        if (phase === 0 && inside(search)) focus = search;
        else if (phase === 1 && inside(result)) { phase = 2; focus = editor; }
        else if (phase === 2 && inside(editor)) focus = editor;
        else reject('Unexpected click');
      } else if (op === 'keys.text' && !p.enter && focus && p.strictField === focus.name) {
        typed.push([focus.id, p.text]);
        if (phase === 0 && focus === search && p.text === 'Prasanth' && p.replaceSearch) phase = 1;
        else if (phase === 2 && focus === editor && p.text === 'working properly' && !p.replaceSearch) phase = 3;
        else reject('Unexpected input');
      } else reject('Unexpected desktop operation ' + op);
      return {ok: true, verified: true};
    }}
  });
  const agent = new HandsAgent({
    read: async () => ({
      fg: {hwnd: 10, process: 'whatsapp', title: 'WhatsApp'},
      cap: frames[phase], originPhys: {x: 0, y: 0}, focused: focus,
      elements: phase === 0 ? [search] : phase === 1 ? [search, result] : [search, header, editor]
    }),
    llm: () => ({...llm, complete: async options => {
      if (++calls > 6) reject('Model request budget exceeded');
      return llm.complete(options);
    }}),
    actions: {...actions, run: async (name, args, ctx) => {
      if (name === 'open_app') return {ok: true, noLook: true};
      if (!['type', 'click', 'wait'].includes(name)) reject('Unexpected action ' + name);
      return {...await actions.run(name, args, ctx), noLook: true};
    }},
    safetyChecks: () => true,
    consent: {preview: consent.preview, pending: {ask: async card => {
      approvals.push(card.title);
      return {answered: true, yes: card.mandatory === true &&
        ['Message Prasanth?', 'Is this the correct chat for Prasanth?'].includes(card.title)};
    }}},
    send: () => {}, sleep: async () => {}, log: () => {}
  });
  await agent.run('Open WhatsApp and message Prasanth working properly', 'typed');
  assert.deepEqual(unexpected, []);
  assert.ok(calls > 0);
  assert.deepEqual(approvals, ['Message Prasanth?', 'Is this the correct chat for Prasanth?']);
  assert.deepEqual(typed, [[search.id, 'Prasanth'], [editor.id, 'working properly']]);
  assert.equal(phase, 3);
  assert.equal(agent.last?.outcome, 'guarded');
});
