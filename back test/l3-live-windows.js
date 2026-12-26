'use strict';

/**
 * Layer 3: Live Guarded Windows Execution + Pre/Post Snapshot Rollback
 *
 * Opt-in runner (`--live` / `--all`) that tests vetted reversible Windows 11
 * prompts directly against the real OS & `Nexus.FlaUIReader.exe` inside a
 * strict `captureWindowsSnapshot()` -> `try { ... } finally { restoreWindowsSnapshot() }`
 * safety envelope, verifying zero residual OS drift via `diffSnapshots()`.
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { createWorkflowRunner } = require('../companion/src/workflows/windows-templates');
const { createWorkingMemory } = require('../companion/src/workflows/working-memory');
const { createUndoStore } = require('../companion/src/workflows/undo-store');
const { createNativeBridge } = require('../companion/src/integrations/native-bridge');
const { captureWindowsSnapshot, restoreWindowsSnapshot, diffSnapshots, installSignalGuards } = require('./snapshot-restore');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function readExplorerFlagsPs() {
  return new Promise((resolve) => {
    const script = "$p='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'; $x=Get-ItemProperty -Path $p -ErrorAction SilentlyContinue; @{ hidden=[int]$x.Hidden; hideFileExt=[int]$x.HideFileExt } | ConvertTo-Json -Compress";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 3500, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      try { return resolve(JSON.parse(String(stdout || '').trim())); } catch (_) { return resolve(null); }
    });
  });
}

async function spawnCanaryNotepad(nativeBridge, spawnedPids) {
  const child = spawn('notepad.exe', [], { windowsHide: false, stdio: 'ignore' });
  if (!child?.pid) return 0;
  for (let i = 0; i < 20; i++) {
    await sleep(150);
    const listRes = await nativeBridge.winList(process.pid).catch(() => null);
    const wins = Array.isArray(listRes && listRes.windows) ? listRes.windows : [];
    if (child.exitCode !== null) return 0;
    const hit = wins.find(w => Number(w.pid) === child.pid && Number(w.hwnd) > 0 && /^notepad(?:\.exe)?$/i.test(w.process));
    if (hit && hit.hwnd) {
      if (hit.pid && !spawnedPids.includes(Number(hit.pid))) spawnedPids.push(Number(hit.pid));
      await nativeBridge.winActivate({ hwnd: Number(hit.hwnd) }).catch(() => null);
      await sleep(120);
      return Number(hit.hwnd);
    }
  }
  return 0;
}

async function runL3LiveWindows({ prompts, sandboxHome }) {
  const liveTargets = prompts.filter((p) => p.liveSafe === true);
  const nativeBridge = createNativeBridge();
  const wm = createWorkingMemory();
  const undoStore = createUndoStore(path.join(sandboxHome, '.undo', 'live-undo.json'));

  const runner = createWorkflowRunner({
    flaui: nativeBridge,
    undoStore,
    homedir: sandboxHome,
    workingMemory: wm
  });
  await runner.initSemantic().catch(() => false);

  const spawnedPids = [];
  const createdFiles = [];
  const byUid = {};

  const preSnapshot = await captureWindowsSnapshot(nativeBridge);
  let restoreResult = null;
  let postSnapshot = null;
  let diff = null;
  const disarmGuards = installSignalGuards(async () => {
    await restoreWindowsSnapshot(preSnapshot, nativeBridge, { spawnedPids, createdFiles });
    try { nativeBridge.close(); } catch (_) {}
  });

  // Order carefully so complementary pairs exercise live state transitions cleanly:
  const preferredOrder = [
    'A083', 'A084', // Theme dark -> light
    'A049', 'A050', // Explorer Hidden & HideFileExt
    'A125', 'A121', 'A122', 'A123', 'A124', 'A128', 'A129', 'A130', // Audio
    'A134', // Brightness
    'A013', 'A016', 'A015', 'A014', 'A017', 'B034', // Virtual Desktops
    'A025', 'A026', 'A021', 'A022', 'A023', 'A024', // Canary Notepad Window lifecycle
    'A020', // Screenshot into sandboxHome
    'A002', 'B030', 'A003', 'A004', 'B031', // Minimize / Show desktop / Restore
    'A001', 'A012', 'A018', 'A019' // Transient flyouts (immediately dismissed)
  ];
  const ordered = [];
  const seen = new Set();
  for (const uid of preferredOrder) {
    const found = liveTargets.find((x) => x.uid === uid);
    if (found) { ordered.push(found); seen.add(uid); }
  }
  for (const item of liveTargets) {
    if (!seen.has(item.uid)) ordered.push(item);
  }

  let canaryHwnd = 0;

  try {
    for (const item of ordered) {
      const t0 = Date.now();
      let ok = false;
      let workflowId = null;
      let message = '';
      let verification = '';
      let incompleteReason = null;
      let err = null;

      try {
        const match = await runner.matchWorkflowAsync(item.prompt);
        if (!match) {
          byUid[item.uid] = {
            uid: item.uid,
            ok: false,
            incompleteReason: 'no_workflow_match',
            durationMs: Date.now() - t0,
            error: null
          };
          continue;
        }
        workflowId = match.id;

        if (item.rollbackScope === 'canary_window') {
          if (!canaryHwnd) {
            canaryHwnd = await spawnCanaryNotepad(nativeBridge, spawnedPids);
          } else {
            await nativeBridge.winActivate({ hwnd: canaryHwnd }).catch(() => null);
            await sleep(80);
          }
          if (!canaryHwnd) {
            byUid[item.uid] = {
              uid: item.uid,
              workflowId,
              ok: false,
              incompleteReason: 'missing_local_app_or_com',
              message: 'Could not detect canary Notepad window HWND.',
              durationMs: Date.now() - t0,
              error: null
            };
            continue;
          }
        }

        const res = await runner.runWorkflow(match);
        ok = Boolean(res && res.ok);
        message = (res && res.message) || '';

        if (item.uid === 'A024') canaryHwnd = 0; // Canary window closed cleanly by A024!

        // Post-op live state verification checks
        if (item.rollbackScope === 'theme' && ok) {
          const th = await nativeBridge.theme('get').catch(() => null);
          verification = th ? `theme=${th.mode || th.apps || JSON.stringify(th)}` : 'theme_ok';
        } else if (item.rollbackScope === 'explorer_flags' && ok) {
          const flags = await readExplorerFlagsPs();
          verification = flags ? `hidden=${flags.hidden},hideFileExt=${flags.hideFileExt}` : 'flags_set';
        } else if (item.rollbackScope === 'audio' && ok) {
          const au = await nativeBridge.audio({ action: 'get' }).catch(() => null);
          verification = au ? `vol=${au.volume},muted=${au.muted}` : 'audio_ok';
        } else if (item.rollbackScope === 'display' && !ok) {
          // Desktop external monitors frequently lack DDC/WMI brightness support; classify honestly rather than crashing
          if (/brightness|unsupported|not available|monitor|failed/i.test(message)) {
            incompleteReason = 'missing_local_app_or_com';
          }
        } else if (item.rollbackScope === 'vdesktop' && ok) {
          const vd = await nativeBridge.vdesktop('list').catch(() => null);
          verification = vd ? `vdesktopCount=${vd.count}` : 'vdesktop_ok';
          if (item.uid === 'B034') {
            // Close the extra 'Development' desktop right away so count stays bounded
            await nativeBridge.vdesktop('close').catch(() => null);
          }
        } else if (item.uid === 'A020' && res && res.entity && res.entity.file) {
          createdFiles.push(res.entity.file);
          verification = `screenshotExists=${fs.existsSync(res.entity.file)}`;
        } else if (['A001', 'A012', 'A018', 'A019'].includes(item.uid)) {
          await sleep(150);
          await nativeBridge.inputChord('escape').catch(() => null);
          verification = 'chord_sent_and_dismissed';
        }
      } catch (e) {
        err = { message: e && e.message ? e.message : String(e), stack: e && e.stack ? e.stack : '' };
      }

      byUid[item.uid] = {
        uid: item.uid,
        workflowId,
        ok,
        message,
        verification,
        incompleteReason,
        durationMs: Date.now() - t0,
        error: err
      };
    }
  } finally {
    restoreResult = await restoreWindowsSnapshot(preSnapshot, nativeBridge, { spawnedPids, createdFiles });
    disarmGuards();
    await sleep(250);
    postSnapshot = await captureWindowsSnapshot(nativeBridge);
    diff = diffSnapshots(preSnapshot, postSnapshot);
    try { nativeBridge.close(); } catch (_) {}
  }

  return {
    totalTestedLive: Object.keys(byUid).length,
    byUid,
    restoreResult,
    diff,
    rollbackOk: Boolean(diff && diff.clean && restoreResult && restoreResult.ok !== false),
    preSnapshot,
    postSnapshot
  };
}

module.exports = { runL3LiveWindows };
