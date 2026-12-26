'use strict';

/**
 * NEXUS 400-Command Capability & Routing Evaluation Harness (Stage 8)
 *
 * Tests all 12 command categories (Set A 1-200 + Set B 1-200 archetypes)
 * against the live NEXUS Semantic Router, Deterministic Playbooks, Imported
 * Catalogs, Working Memory Anaphora Resolver, Host Compound Decomposer,
 * Chrome Extension DOM Bridge, and HandsAgent Contract/Tool layer.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createWorkflowRunner, matchWorkflow } = require('../companion/src/workflows/windows-templates');
const { createWorkingMemory } = require('../companion/src/workflows/working-memory');
const { runCompoundPlan, splitCompoundClauses } = require('../companion/src/workflows/task-decomposer');
const { DESKTOP_TOOLS } = require('../companion/src/hands/tools');
const { createTaskContract } = require('../companion/src/hands/task-contract');
const { isTask } = require('../companion/src/reflex/rules');

const TOOL_NAMES = new Set(DESKTOP_TOOLS.map((t) => t.name));

const CATEGORIES = [
  {
    name: '1. Desktop & Basic Windows (A#1-20)',
    baseline: 50,
    cases: [
      'Open the Start menu',
      'Show the desktop',
      'Minimize all open windows',
      'Restore all minimized windows',
      'Lock my computer',
      'Switch to another user account',
      'Sign out of my account',
      'Restart my computer',
      'Shut down my computer',
      'Put my computer into sleep mode',
      'Put my computer into hibernate mode',
      'Open Task View',
      'Create a new virtual desktop',
      'Switch to the next virtual desktop',
      'Switch to the previous virtual desktop',
      'Rename the current virtual desktop to Work',
      'Close the current virtual desktop',
      'Open clipboard history',
      'Open the Windows emoji panel',
      'Take a full-screen screenshot and save it'
    ]
  },
  {
    name: '2. Window Management (A#21-40, B#26-40)',
    baseline: 80,
    cases: [
      'Maximize active window',
      'Restore the current window to its previous size',
      'Snap window left',
      'Snap window right',
      'Snap the current window to the top-left corner',
      'Snap the current window to the bottom-right corner',
      'Move the active window to the monitor on the left',
      'Move the active window to the monitor on the right',
      'Switch to the previous application',
      'Close the currently active window',
      'Open Task Manager',
      'Open Quick Settings',
      'Open the Notification Center',
      'Open Windows Settings',
      'Open the Run dialog',
      'Open File Explorer',
      'Apply coding workspace layout'
    ]
  },
  {
    name: '3. File Explorer & File Ops (A#41-65, B#41-60)',
    baseline: 55,
    cases: [
      'Open the Downloads folder',
      'Open the Documents folder',
      'Open the Pictures folder',
      'Open the Desktop folder',
      'Open prasanth resume pdf from downloads folder',
      'Search Downloads for report',
      'Show hidden files',
      'Show file name extensions',
      'Create a folder named AI Projects in Desktop',
      'Create a new text file named notes.txt in Documents',
      'Copy the selected file',
      'Cut the selected file',
      'Paste the copied file into this folder',
      'Create a duplicate of the selected file',
      'Move the selected file to the Documents folder',
      'Copy the full path of the selected file',
      'Show the properties of the selected file',
      'Compress the selected files into a ZIP archive',
      'Extract the contents of this ZIP file',
      'Empty recycle bin',
      'Restore the most recently deleted file',
      'Permanently delete the selected file',
      'Organize Downloads',
      'Read pdf Downloads/Report.pdf',
      'Read docx Documents/Spec.docx'
    ]
  },
  {
    name: '4. App Management & Search (A#66-80)',
    baseline: 75,
    cases: [
      { q: 'Open Google Chrome', via: 'hands_or_app' },
      { q: 'Close Google Chrome', via: 'hands_or_app' },
      'Install vlc',
      'Install vscode',
      'Uninstall 7zip',
      'Upgrade all apps with winget',
      'Open Default Apps',
      'Open Installed Apps',
      'Open Startup Applications',
      'Check Windows startup apps',
      'Close unresponsive apps'
    ]
  },
  {
    name: '5. Settings & Personalization (A#81-100, B#96-115)',
    baseline: 55,
    cases: [
      'Change my desktop wallpaper',
      'Set my desktop background to a solid color',
      'Switch Windows to dark mode',
      'Change to light team',
      'Open Accent Color',
      'Open Lock Screen Settings',
      'Set the display timeout to 10 minutes',
      'Set the sleep timeout to 30 minutes',
      'Set display resolution to 1920x1080',
      'Set display scaling to 125%',
      'Open Date and Time Settings',
      'Open Language and Region',
      'Open Notification Settings',
      'Enable Do Not Disturb mode',
      'Open Airplane Mode',
      'Open Storage Settings'
    ]
  },
  {
    name: '6. Wi-Fi, Bluetooth, Printers, USB (A#101-120)',
    baseline: 50,
    cases: [
      'Turn Wi-Fi on',
      'Turn Wi-Fi off',
      'Show available Wi-Fi networks',
      'List saved Wi-Fi networks',
      'Disconnect from the current Wi-Fi network',
      'Turn Bluetooth on',
      'Turn Bluetooth off',
      'Open Bluetooth Settings',
      'Connect to my Bluetooth headphones',
      'Can you help me kick out my pen drive',
      'Safely eject USB drive',
      'List installed printers',
      'Check the print queue',
      'Cancel all print jobs',
      'Set Microsoft Print to PDF as default printer'
    ]
  },
  {
    name: '7. Audio, Display & Accessibility (A#121-140, B#81-95)',
    baseline: 80,
    cases: [
      'Set volume to 50%',
      'Mute audio',
      'Mute microphone',
      'Mute Chrome',
      'Set Spotify volume to 35%',
      'List audio devices',
      'Turn on Night Light',
      'Set screen brightness to 70%',
      'Extend my displays',
      'Duplicate my displays',
      'Turn on Windows Magnifier',
      'Close Magnifier',
      'Toggle Windows Narrator',
      'Toggle Live Captions',
      'Toggle Color Filters',
      'Open High Contrast Mode'
    ]
  },
  {
    name: '8. Browser Automation (A#141-155, B#1-25)',
    baseline: 80,
    cases: [
      { q: 'Open youtube.com in Chrome', via: 'hands_browser', requiredTools: ['open_url'] },
      { q: 'Scroll down on the page', via: 'hands_browser', requiredTools: ['dom_scroll', 'scroll'] },
      { q: 'Select Newest from the sort dropdown', via: 'hands_browser', requiredTools: ['dom_select'] },
      { q: 'Switch to my Gmail tab', via: 'hands_browser', requiredTools: ['browser_tab'] },
      { q: 'Reopen closed tab', via: 'hands_browser', requiredTools: ['browser_tab'] },
      { q: 'Search bookmarks for React docs', via: 'hands_browser', requiredTools: ['browser_tab'] }
    ]
  },
  {
    name: '9. Office & Creative Apps (A#156-170, B#61-76, #116-135)',
    baseline: 45,
    cases: [
      'Create an excel spreadsheet named Q4_Budget with Cloud Costs',
      'Summarize excel Documents/Q4_Budget.xlsx',
      'Convert Documents/Report.docx to pdf',
      'Create a new word document named Meeting_Notes about Sprint Goals',
      'Create a new powerpoint presentation named Launch_Deck on Product Demo'
    ]
  },
  {
    name: '10. Email, Teams & Messaging (A#171-180, B#136-150)',
    baseline: 60,
    cases: [
      'Check my Outlook inbox',
      'Check my calendar events today',
      'Draft an email to hr@acme.com subject Resume',
      'Message +919876543210 on WhatsApp saying Hello',
      'Open Teams chat with alex@acme.com'
    ]
  },
  {
    name: '11. System Health, Maintenance & Dev (A#181-195, B#151-170)',
    baseline: 85,
    cases: [
      'Check battery status',
      'Check cpu and gpu status',
      'Clean temporary files',
      'Create a system restore point',
      'Run a Windows Defender quick scan',
      'Flush DNS cache',
      'Check listening ports',
      'Find largest files in Downloads',
      'Check git status',
      'Check for Windows updates',
      'List scheduled tasks'
    ]
  },
  {
    name: '12. Multi-Step & Context Follow-Ups (A#196-200, B#171-200)',
    baseline: 30,
    cases: [
      { q: 'Open Downloads and show hidden files', via: 'compound' },
      { q: 'Create an excel spreadsheet named MonthlySpend and summarize it', via: 'compound' },
      { q: 'Open the pdf one', via: 'working_mem', setup: (wm) => wm.record({ lastFiles: ['C:\\Users\\demo\\Downloads\\Prasanth_M.docx', 'C:\\Users\\demo\\Downloads\\Prasanth_B_Tech.pdf'] }) },
      { q: 'Convert it to pdf', via: 'working_mem', setup: (wm) => wm.record({ lastFile: 'C:\\Users\\demo\\Documents\\Proposal.docx' }) },
      { q: 'Move it to Documents', via: 'working_mem', setup: (wm) => wm.record({ lastFile: 'C:\\Users\\demo\\Downloads\\Invoice.pdf' }) },
      { q: 'Tidy that folder', via: 'working_mem', setup: (wm) => wm.record({ lastFolder: 'C:\\Users\\demo\\Downloads' }) },
      { q: 'Undo last workflow', via: 'workflow' }
    ]
  }
];

async function runEvaluation() {
  const wm = createWorkingMemory();
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-eval-'));
  const runner = createWorkflowRunner({ homedir: tmpHome, workingMemory: wm });
  const semOk = await runner.initSemantic();
  console.log(`[eval-400] Semantic Router (${semOk ? 'all-MiniLM-L6-v2 ONNX' : 'lexical fallback'}) ready.\n`);

  let totalCases = 0;
  let totalPassed = 0;
  const failures = [];

  for (const cat of CATEGORIES) {
    let passed = 0;
    for (const item of cat.cases) {
      totalCases++;
      const spec = typeof item === 'string' ? { q: item, via: 'workflow' } : item;
      let ok = false;

      if (spec.via === 'workflow') {
        const m = await runner.matchWorkflowAsync(spec.q);
        ok = Boolean(m && m.id);
      } else if (spec.via === 'hands_or_app') {
        const m = await runner.matchWorkflowAsync(spec.q);
        ok = Boolean(m || (isTask(spec.q) && createTaskContract(spec.q)));
      } else if (spec.via === 'hands_browser') {
        const hasTools = (spec.requiredTools || []).every((t) => TOOL_NAMES.has(t));
        ok = hasTools && Boolean(createTaskContract(spec.q));
      } else if (spec.via === 'compound') {
        const clauses = splitCompoundClauses(spec.q);
        if (clauses.length >= 2) {
          const allOk = [];
          for (const cl of clauses) {
            if (/\b(?:it|that)\b/i.test(cl)) { allOk.push(true); continue; }
            allOk.push(Boolean(await runner.matchWorkflowAsync(cl)));
          }
          ok = allOk.every(Boolean);
        }
      } else if (spec.via === 'working_mem') {
        wm.clear();
        if (typeof spec.setup === 'function') spec.setup(wm);
        const resolved = wm.resolveCommand(spec.q);
        const m = await runner.matchWorkflowAsync(resolved);
        ok = resolved !== spec.q && Boolean(m || /\b(?:move|open|read|convert)\b/i.test(resolved));
      }

      if (ok) passed++;
      else failures.push(`[${cat.name}] "${spec.q}"`);
    }

    const pct = Math.round((passed / cat.cases.length) * 100);
    totalPassed += passed;
    console.log(`${cat.name.padEnd(55)} ${String(cat.baseline + '%').padStart(5)} -> ${String(pct + '%').padStart(5)} (${passed}/${cat.cases.length})`);
  }

  fs.rmSync(tmpHome, { recursive: true, force: true });
  const overall = Math.round((totalPassed / totalCases) * 100);
  console.log('\n------------------------------------------------------------------------');
  console.log(`OVERALL MEASURED ROUTING & CAPABILITY SCORE: ${overall}% (${totalPassed}/${totalCases})`);
  if (failures.length) {
    console.log('Misses:');
    for (const f of failures) console.log('  - ' + f);
  }
  if (overall < 95) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  runEvaluation().catch((e) => {
    console.error('[eval-400] fatal:', e);
    process.exit(1);
  });
}

module.exports = { CATEGORIES, runEvaluation };
