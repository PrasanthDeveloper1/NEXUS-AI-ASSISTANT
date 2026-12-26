'use strict';

/**
 * Layer 2: Isolated Sandbox Execution & Spy Verification Runner
 *
 * Drives the real NEXUS `createWorkflowRouter` + `createWorkflowRunner` +
 * `createUndoStore` + `WorkingMemory` pipeline against an isolated
 * `sandbox-home\` folder, real read-only C# FlaUI hardware/OS probes, and
 * non-destructive OS/COM/Chrome Extension spies.
 */

const fs = require('fs');
const path = require('path');
const { createWorkflowRunner } = require('../companion/src/workflows/windows-templates');
const { createWorkflowRouter } = require('../companion/src/app/router');
const { createWorkingMemory } = require('../companion/src/workflows/working-memory');
const { createUndoStore } = require('../companion/src/workflows/undo-store');
const { createNativeBridge } = require('../companion/src/integrations/native-bridge');
const { seedSandboxHome, createBacktestSpies, buildMinimalZipBuffer, createSamplePdfBuffer } = require('./mock-bridges');
const { seedMemoryForSetup } = require('./l1-routing-audit');

function ensureEssentialSeedFixtures(sandboxHome) {
  const dl = path.join(sandboxHome, 'Downloads');
  const doc = path.join(sandboxHome, 'Documents');
  fs.mkdirSync(dl, { recursive: true });
  fs.mkdirSync(doc, { recursive: true });
  if (!fs.existsSync(path.join(dl, 'report.pdf'))) {
    fs.writeFileSync(path.join(dl, 'report.pdf'), createSamplePdfBuffer('Quarterly Project Report Summary'));
  }
  if (!fs.existsSync(path.join(dl, 'Prasanth_Resume.pdf'))) {
    fs.writeFileSync(path.join(dl, 'Prasanth_Resume.pdf'), createSamplePdfBuffer('Prasanth Resume Experience AI Systems'));
  }
  if (!fs.existsSync(path.join(dl, 'AI_Archive.zip'))) {
    fs.writeFileSync(path.join(dl, 'AI_Archive.zip'), buildMinimalZipBuffer('readme_inside.txt', 'Extracted OK\n'));
  }
  if (!fs.existsSync(path.join(doc, 'Proposal.docx'))) {
    fs.writeFileSync(path.join(doc, 'Proposal.docx'), Buffer.from('PK\x03\x04NEXUS-DOCX-STUB'));
  }
}

async function runL2SandboxExec({ prompts, sandboxHome }) {
  await seedSandboxHome(sandboxHome);
  const undoFile = path.join(sandboxHome, '.undo', 'undo.json');
  const undoStore = createUndoStore(undoFile);
  const wm = createWorkingMemory();
  const realBridge = createNativeBridge();
  const sandboxState = { selectedFile: path.join(sandboxHome, 'Downloads', 'report.pdf') };
  const spies = createBacktestSpies({ sandboxHome, realFlaui: realBridge, sandboxState });

  const runner = createWorkflowRunner({
    flaui: spies.safeReadFlauiProxy,
    undoStore,
    shell: spies.spyShell,
    execFn: spies.sandboxExecFn,
    homedir: sandboxHome,
    workingMemory: wm,
    extensionBridge: spies.mockExtensionBridge
  });
  await runner.initSemantic().catch(() => false);

  const byUid = {};

  try {
    for (const item of prompts) {
      ensureEssentialSeedFixtures(sandboxHome);
      seedMemoryForSetup(wm, item.setupKey, sandboxHome);
      sandboxState.selectedFile = item.setupKey === 'selected_zip'
        ? path.join(sandboxHome, 'Downloads', 'AI_Archive.zip')
        : path.join(sandboxHome, 'Downloads', 'report.pdf');

      // Snapshot call counters for this individual prompt
      const idxShell = spies.calls.shell.length;
      const idxExec = spies.calls.exec.length;
      const idxFlaui = spies.calls.flaui.length;
      const idxExt = spies.calls.ext.length;
      const idxConfirm = spies.calls.confirms.length;
      const idxBlocked = spies.calls.blockedMutations.length;

      const bubbles = [];
      const routeLogs = [];
      const flashes = [];

      const router = createWorkflowRouter({
        getWorkflowRunner: () => runner,
        workingMemory: wm,
        routeLog: (m) => routeLogs.push(String(m)),
        flash: (m) => flashes.push(String(m)),
        send: (ch, payload) => {
          if (ch === 'guide:bubble') bubbles.push(payload);
        },
        workflowPending: spies.mockWorkflowPending,
        handsOn: () => true,
        isOpenMic: () => false,
        getSafetyChecks: () => true
      });

      const t0 = Date.now();
      let handled = false;
      let err = null;
      try {
        const res = await router.tryRouteWorkflow(item.prompt, 'typed');
        handled = Boolean(res && res.handled);
      } catch (e) {
        err = { message: e && e.message ? e.message : String(e), stack: e && e.stack ? e.stack : '' };
      }

      const shellDelta = spies.calls.shell.slice(idxShell);
      const execDelta = spies.calls.exec.slice(idxExec);
      const flauiDelta = spies.calls.flaui.slice(idxFlaui);
      const extDelta = spies.calls.ext.slice(idxExt);
      const confirmDelta = spies.calls.confirms.slice(idxConfirm);
      const blockedDelta = spies.calls.blockedMutations.slice(idxBlocked);

      const finalBubble = [...bubbles].reverse().find((b) => b && (b.kicker === 'done' || b.kicker === 'error')) || bubbles[bubbles.length - 1] || null;
      const partialCompound = Boolean(finalBubble && typeof finalBubble.text === 'string' && finalBubble.text.includes('stopped before un-matched step'));
      const bubbleOk = Boolean(finalBubble && finalBubble.kicker === 'done' && !partialCompound);

      // Audit shell writes/paths so nothing unexpectedly points to real user Desktop/Documents/Downloads outside sandbox
      const userHome = require('os').homedir().toLowerCase();
      const sbLower = path.resolve(sandboxHome).toLowerCase();
      const escapedSandbox = shellDelta.some((c) => {
        if (c.op !== 'openPath' && c.op !== 'trashItem') return false;
        const tp = String(c.targetPath || '').toLowerCase();
        return tp.startsWith(userHome) && !tp.startsWith(sbLower) && !tp.includes('\\appdata\\local\\programs\\');
      });

      byUid[item.uid] = {
        uid: item.uid,
        handled,
        bubbleOk,
        partialCompound,
        finalKicker: finalBubble ? finalBubble.kicker : null,
        finalText: finalBubble ? String(finalBubble.text || '').slice(0, 400) : '',
        flashes,
        routeLogs,
        confirmedGuarded: confirmDelta.length > 0,
        blockedMutationsCount: blockedDelta.length,
        simulatedBySpy: blockedDelta.length > 0 || extDelta.length > 0 || execDelta.some((x) => /Shell\.Application/i.test(x.decodedPs || '')),
        usedExtBridge: extDelta.length > 0,
        usedFlaui: flauiDelta.length > 0,
        usedShell: shellDelta.length > 0,
        escapedSandbox,
        durationMs: Date.now() - t0,
        error: err
      };
    }
  } finally {
    try { realBridge.close(); } catch (_) {}
  }

  return {
    total: Object.keys(byUid).length,
    flauiAvailable: spies.safeReadFlauiProxy.available(),
    byUid
  };
}

module.exports = { runL2SandboxExec };
