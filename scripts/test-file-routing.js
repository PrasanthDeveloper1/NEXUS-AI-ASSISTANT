'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createWorkflowRouter} = require('../companion/src/app/router');
const {createWorkflowRunner} = require('../companion/src/workflows/windows-templates');

test('drive navigation is a single read-only operation and shell errors are surfaced',async()=>{
  const opened=[];
  const runner=createWorkflowRunner({shell:{openPath:async p=>{opened.push(p);return 'Access denied';}}});
  const match=runner.matchWorkflow('open this pc and open IGC folder on d drive');
  assert.equal(match.id,'open_drive_folder');
  assert.deepEqual(match.params,{drive:'D',leaf:'IGC'});
  assert.equal(runner.matchWorkflow('open this PC').id,'open_this_pc');
  assert.equal(runner.matchWorkflow('open drive D').params.drive,'D');
  assert.equal((await runner.runWorkflow({...match,params:{drive:'D',leaf:'..'}})).ok,false);
  assert.equal(opened.length,0);
  const result=await runner.runWorkflow(runner.matchWorkflow('open file explorer'));
  assert.equal(result.ok,false);
  assert.match(result.message,/Access denied/);
  assert.equal(opened.length,1);
});

test('compound transfers on real temporary files require approval and preserve collisions', async () => {
  const homedir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-transfer-'));
  const at = name => path.join(homedir, name);
  for (const folder of ['Downloads','Documents','Desktop']) fs.mkdirSync(at(folder));
  const runner = createWorkflowRunner({homedir});
  let yes = false, asks = 0;
  const router = createWorkflowRouter({
    getWorkflowRunner: () => runner,
    workflowPending: {ask: async () => { asks++; return {answered:true, yes}; }}
  });
  const run = text => router.tryRouteWorkflow(text, 'typed');
  const pdf = 'Find the latest PDF in my Downloads folder, rename it to Final Report, and move it to Documents.';
  fs.writeFileSync(at('Downloads/test.pdf'), 'first');
  await run(pdf);
  assert.ok(fs.existsSync(at('Downloads/test.pdf')));
  yes = true;
  await run(pdf);
  fs.writeFileSync(at('Downloads/other.pdf'), 'second');
  await run(pdf);
  assert.equal(fs.readFileSync(at('Documents/Final Report.pdf'),'utf8'), 'first');
  assert.equal(fs.readFileSync(at('Downloads/other.pdf'),'utf8'), 'second');
  await run('Find the latest PDF in Downloads, rename it to Project Documentation, and move it to my AI Projects folder.');
  assert.equal(fs.readFileSync(at('Desktop/AI Projects/Project Documentation.pdf'),'utf8'), 'second');
  fs.writeFileSync(at('Downloads/sample.png'), 'image');
  await run('Find all images in Downloads, create a folder named Downloaded Images, and move them into it.');
  assert.equal(fs.readFileSync(at('Downloaded Images/sample.png'),'utf8'), 'image');
  assert.equal(fs.readdirSync(at('Downloads')).length, 0);
  assert.equal(asks, 5);
});
