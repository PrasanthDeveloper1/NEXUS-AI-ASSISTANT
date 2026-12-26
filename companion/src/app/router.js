'use strict';

/**
 * Modular Workflow, Working Memory & Decomposer Router Coordinator (Stage 7)
 *
 * Extracted from companion/index.js so `routeAnswer` cleanly chains:
 * 1. Working Memory anaphora resolution ("it", "that file", "the PDF one")
 * 2. Multi-step Host Task Decomposer ("create excel ... and summarize it")
 * 3. Offline all-MiniLM-L6-v2 Semantic Router + deterministic workflows
 * 4. Visual HandsAgent / Q&A fallback
 */

const { runCompoundPlan } = require('../workflows/task-decomposer');
const { folderCorrection } = require('../workflows/folder-flow');
const { randomUUID } = require('node:crypto');

function createWorkflowRouter({
  foregroundOwner, folderFlow, fileActions, desktopControl,
  getWorkflowRunner,
  workingMemory,
  routeLog = () => {},
  noteAsk = () => {},
  askModeFor = () => 'typed',
  flash = () => {},
  restoreKnotState = () => {},
  send = () => {},
  workflowPending = null,
  handsOn = () => true,
  isOpenMic = () => false,
  getSafetyChecks = () => true
} = {}) {
  let generation = 0;
  let busy = false;
  let activeSignal;
  function cancel() { generation++; workflowPending?.cancel('stopped'); }
  function answerButton(action) {
    const id = workflowPending?.current()?.ctx?.approvalId;
    if (!id || (action !== 'wf-yes-' + id && action !== 'wf-no-' + id)) return false;
    return workflowPending.answer(action === 'wf-yes-' + id, 'button');
  }
  function correctFolder(text, source) {
    const pending = workflowPending?.current?.();
    if (!pending?.ctx?.correctable) return false;
    const replacement = folderCorrection(text);
    if (!replacement) return false;
    if (source === 'voice' && isOpenMic()) {
      flash('Use push-to-talk or type the correction.', 3000);
      return true;
    }
    pending.ctx.replacement = replacement;
    workflowPending.cancel('corrected');
    return true;
  }
  function syncEntityToMemory(res, wf) {
    if (!workingMemory || !res?.ok) return;
    const patch = {};
    if (res.entity) {
      if (res.entity.file) patch.lastFile = res.entity.file;
      if (Array.isArray(res.entity.files) && res.entity.files.length) {
        patch.lastFiles = res.entity.files.map((x) => (typeof x === 'string' ? x : x.path)).filter(Boolean);
      }
      if (res.entity.folder) patch.lastFolder = res.entity.folder;
      if (res.entity.contact) patch.lastContact = res.entity.contact;
    }
    if (wf && wf.id) patch.lastAction = wf.id;
    if (Object.keys(patch).length) workingMemory.record(patch);
  }

  async function execute(wf, source, run) {
    const allowed = () => run === generation && !activeSignal?.aborted && handsOn() && !(source === 'voice' && isOpenMic());
    if (!allowed()) return { ok: false, message: 'Workflow stopped. Enable Hands and use push-to-talk or text.' };
    if (wf.id==='desktop_control') {
      const target=await wf.target;
      if (!allowed()) return {ok:false,message:'Desktop command stopped.'};
      wf={...wf,...await desktopControl.prepare(wf.params,target,allowed)};
      if (!allowed()) return {ok:false,message:'Desktop command stopped.'};
    }
    if (wf.id==='file_plan') {
      const target=await wf.target;
      if (!allowed()) return {ok:false,message:'File operation stopped.'};
      wf={...wf,...await fileActions.prepare(wf.params,target,allowed,source)};
      if (!allowed()) return {ok:false,message:'File operation stopped.'};
    }
    if (wf.id === 'folder_create_open') {
      wf = {...wf, ...await folderFlow.prepare(wf.params, { target: wf.target })};
      if (!allowed()) return {ok:false,message:'Folder task stopped.'};
    }
    while (wf.confirm || wf.firm || wf.modify) {
      if (!workflowPending) return { ok: false, message: 'Approval unavailable. No change made.' };
      const approvalId = randomUUID();
      const ctx = {approvalId, correctable: wf.id === 'folder_create_open' && !!wf.params?.name};
      const answer = workflowPending.ask({ title: wf.title, detail: wf.detail || '', firm: Boolean(wf.firm) }, { name: 'workflow', args: wf.params }, ctx);
      send('guide:bubble', {
        text: wf.title,
        style: ['file_plan','desktop_control'].includes(wf.id)?'file-search':undefined,
        hint: wf.detail || '',
        kicker: 'ask first',
        anchor: 'knot',
        task: 'hands',
        actions: [{ id: 'wf-yes-' + approvalId, label: 'Yes', primary: true }, { id: 'wf-no-' + approvalId, label: 'Not now' }],
        sessionId: null,
        speak: source!=='voice'?undefined:wf.id==='desktop_control'?'Review the window and action. Press Yes to proceed.':wf.id==='file_plan'?'Review the file paths and press Yes to proceed.':
          wf.title+(wf.firm?'. Press Yes to go ahead.':'. Say yes to go ahead.')
      });
      const ans = await answer;
      if (ans.reason === 'corrected' && allowed()) {
        if (ctx.replacement.error) return {ok:false, message:ctx.replacement.error};
        const {base, parentId, pause} = wf.params;
        const revised = await folderFlow.prepare({name:ctx.replacement.name, parent:base, pause});
        if (!allowed() || revised.params.base !== base || revised.params.parentId !== parentId) {
          return {ok:false, message:'Folder correction stopped. Check the destination and try again.'};
        }
        wf = {...wf, ...revised, firm:true};
        continue;
      }
      if (!ans.answered || !ans.yes) {
        return { ok: false, message: 'Cancelled.' };
      }
      break;
    }
    if (!allowed()) return { ok: false, message: 'Workflow stopped.' };
    send('guide:state', { state: 'working', task: 'hands' });
    if (wf.id==='file_plan') return fileActions.execute(wf,allowed);
    if (wf.id==='desktop_control') return desktopControl.execute(wf,allowed,activeSignal);
    const result = wf.id === 'folder_create_open' ? await folderFlow.execute(wf,allowed) : await getWorkflowRunner().runWorkflow(wf,allowed);
    return run === generation ? result : { ok: false, message: 'Stopped. Check the last operation before retrying.' };
  }
  async function runMatchedWorkflow(wf, source, run = generation) {
    try {
      const res = await execute(wf, source, run);
      syncEntityToMemory(res, wf);
      routeLog('workflow ' + wf.id + ': ' + (res && res.ok ? 'ok' : 'failed') + ' -> ' + (res && res.message || ''));
      noteAsk(askModeFor(source), 'workflow');
      const msg = (res && res.message) || 'Done.';
      send('guide:bubble', {
        text: msg,
        style: wf.id==='desktop_control'?'file-search':undefined,
        anchor: 'knot',
        task: 'ask',
        kicker: res && res.ok ? 'done' : 'error',
        kind: res && !res.ok ? 'error' : '',
        actions: [{ id: 'dismiss', label: 'OK' }],
        sessionId: null,
        speak: source === 'voice' ? (wf.id==='desktop_control' && wf.params.op==='list'?'Here are the open windows.':msg) : undefined
      });
    } catch (e) {
      routeLog('workflow ' + wf.id + ' error: ' + e.message);
      send('guide:bubble', { text: 'Workflow failed: ' + e.message, anchor: 'knot', task: 'ask', kind: 'error', actions: [{ id: 'dismiss', label: 'OK' }], sessionId: null });
    } finally {
      restoreKnotState();
    }
  }

  async function route(rawText, source, run, opts = {}) {
    if (process.env.NEXUS_WORKFLOWS === '0') return { handled: false, text: rawText };
    const folder = require('../workflows/folder-flow').folderRequest(rawText);
    if (folder && folderFlow) {
      await runMatchedWorkflow({id:'folder_create_open',title:'Folder task',params:folder,target:opts?.target ?? null,confirm:true},source,run);
      return {handled:true};
    }
    const runner = getWorkflowRunner();
    const resolvedText = workingMemory ? workingMemory.resolveCommand(rawText) : rawText;

    // 1. Multi-step Compound Plan Pipeline
    if (typeof runner.matchWorkflowAsync === 'function') {
      // These anchored intents already consume every clause, including "move it".
      // Splitting first can bind "it" to a previous command's working memory.
      const whole = runner.matchWorkflow?.(rawText);
      if (whole && ['latest_transfer', 'organize_images', 'open_drive_folder'].includes(whole.id)) {
        if (run === generation) await runMatchedWorkflow(whole, source, run);
        return { handled: true, text: rawText };
      }
      const compound = await runCompoundPlan({
        rawText,
        matchWorkflowAsync: runner.matchWorkflowAsync,
        runWorkflow: (step) => execute(step, source, run),
        workingMemory
      });
      if (run !== generation) return { handled: true };
      if (compound) {
        routeLog('-> compound workflow (' + (compound.steps || '?') + ' steps): "' + resolvedText.slice(0, 80) + '"');
        noteAsk(askModeFor(source), 'workflow');
        send('guide:bubble', {
          text: compound.message,
          anchor: 'knot',
          task: 'ask',
          kicker: compound.ok ? 'done' : 'error',
          kind: !compound.ok ? 'error' : '',
          actions: [{ id: 'dismiss', label: 'OK' }],
          sessionId: null,
          speak: source === 'voice' ? compound.message : undefined
        });
        restoreKnotState();
        return { handled: true, text: resolvedText };
      }

      // 2. Semantic + Deterministic Single Intent
      const wfAsync = await runner.matchWorkflowAsync(resolvedText).catch(() => null);
      if (wfAsync) {
        routeLog('-> workflow (' + wfAsync.id + ', ' + (wfAsync.routedBy || 'sync') + '): "' + resolvedText.slice(0, 80) + '"');
        await runMatchedWorkflow(wfAsync, source, run);
        return { handled: true, text: resolvedText };
      }
    }

    return { handled: false, text: resolvedText };
  }

  async function own(fn, goal) {
    if (busy) { flash('A workflow is still active.', 2500); return { handled: true }; }
    const lease = foregroundOwner?.acquire('workflow', goal);
    if (foregroundOwner && !lease) { flash('Another task is active.', 2500); return { handled: true }; }
    busy = true;
    activeSignal=lease?.signal;
    const run = ++generation;
    try {
      const out = await fn(run);
      return run === generation ? out : { handled: true };
    } catch {
      flash('Workflow interrupted. Check the last step before retrying.', 4000);
      restoreKnotState();
      return { handled: true };
    } finally { busy = false; activeSignal=undefined; lease?.release(); }
  }
  return { cancel, correctFolder, answerButton, active: () => busy, syncEntityToMemory,
    runMatchedWorkflow: (wf, source) => own(run => runMatchedWorkflow(wf, source, run), wf.title),
    tryRouteWorkflow: (text, source, opts) => correctFolder(text, source)
      ? Promise.resolve({handled:true}) : own(run => route(text, source, run, opts), text) };
}

module.exports = { createWorkflowRouter };
