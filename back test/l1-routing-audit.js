'use strict';

/**
 * Layer 1: Deterministic, Semantic (MiniLM-L6-v2), Compound & Reflex Routing Audit
 *
 * Exercises all 400 Set A + Set B prompts across NEXUS's offline routing and
 * cognitive layers without mutating Windows or writing personal files.
 */

const path = require('path');
const { createWorkflowRunner } = require('../companion/src/workflows/windows-templates');
const { normalizeSpokenQuery } = require('../companion/src/workflows/semantic-router');
const { createWorkingMemory } = require('../companion/src/workflows/working-memory');
const { splitCompoundClauses } = require('../companion/src/workflows/task-decomposer');
const { ruleAnswers, isTask, needsScreen } = require('../companion/src/reflex/rules');
const { createTaskContract } = require('../companion/src/hands/task-contract');
const { DESKTOP_TOOLS } = require('../companion/src/hands/tools');

const TOOL_NAMES = new Set(DESKTOP_TOOLS.map((t) => t.name));

function seedMemoryForSetup(wm, setupKey, sandboxHome) {
  wm.clear();
  if (!setupKey) return;
  const home = sandboxHome || path.join(__dirname, 'sandbox-home');
  if (setupKey === 'latest_pdf_downloads' || setupKey === 'chain_pdf_yesterday_folder') {
    wm.record({
      lastFile: path.join(home, 'Downloads', 'report.pdf'),
      lastFiles: [path.join(home, 'Downloads', 'report.pdf'), path.join(home, 'Downloads', 'Prasanth_Resume.pdf')],
      lastFolder: path.join(home, 'Desktop', 'AI Projects')
    });
  } else if (setupKey === 'selected_file' || setupKey === 'clipboard_file') {
    wm.record({
      lastFile: path.join(home, 'Downloads', 'report.pdf'),
      lastFolder: path.join(home, 'Downloads')
    });
  } else if (setupKey === 'selected_zip' || setupKey === 'sandbox_zip') {
    wm.record({
      lastFile: path.join(home, 'Downloads', 'AI_Archive.zip'),
      lastFolder: path.join(home, 'Downloads')
    });
  } else if (setupKey === 'latest_docx_documents' || setupKey === 'active_doc') {
    wm.record({
      lastFile: path.join(home, 'Documents', 'Proposal.docx'),
      lastFolder: path.join(home, 'Documents')
    });
  } else if (setupKey === 'latest_xlsx_downloads' || setupKey === 'active_xlsx') {
    wm.record({
      lastFile: path.join(home, 'Downloads', 'sample_data.xlsx'),
      lastFolder: path.join(home, 'Downloads')
    });
  } else if (setupKey === 'chain_browser_error') {
    wm.record({
      lastApp: 'chrome.exe',
      lastTabTitle: 'StackOverflow - TypeError NoneType',
      lastAction: 'vscode_run'
    });
  } else if (setupKey === 'chain_folder_index') {
    wm.record({
      lastFolder: path.join(home, 'Desktop', 'Test Project')
    });
  }
}

async function runL1RoutingAudit({ prompts, sandboxHome }) {
  const wm = createWorkingMemory();
  const runner = createWorkflowRunner({ homedir: sandboxHome, workingMemory: wm });
  const semOk = await runner.initSemantic().catch(() => false);
  const results = [];

  for (const item of prompts) {
    const t0 = Date.now();
    try {
      seedMemoryForSetup(wm, item.setupKey, sandboxHome);
      const normalized = normalizeSpokenQuery(item.prompt);
      const resolvedPrompt = wm.resolveCommand(normalized);
      const clauses = splitCompoundClauses(resolvedPrompt);
      const isCompound = clauses.length > 1;

      const clauseResults = [];
      for (const cl of clauses) {
        const resCl = wm.resolveCommand(cl);
        const mCl = await runner.matchWorkflowAsync(resCl);
        clauseResults.push({
          clause: cl,
          matchedId: mCl ? mCl.id : null,
          routedBy: mCl ? (mCl.routedBy || 'lexical') : null,
          confirm: Boolean(mCl && mCl.confirm)
        });
      }

      const singleMatch = await runner.matchWorkflowAsync(resolvedPrompt);
      const reflex = ruleAnswers(item.prompt);
      const taskFlag = Boolean(isTask(item.prompt));
      const screenFlag = Boolean(needsScreen(item.prompt));
      const contract = createTaskContract(item.prompt);

      const matchedClauseCount = clauseResults.filter((c) => Boolean(c.matchedId)).length;
      results.push({
        uid: item.uid,
        normalized,
        resolvedPrompt,
        isCompound,
        clauseCount: clauses.length,
        matchedClauseCount,
        clauseResults,
        workflowMatch: singleMatch ? {
          id: singleMatch.id,
          category: singleMatch.category || '',
          title: singleMatch.title || '',
          routedBy: singleMatch.routedBy || 'lexical',
          modify: Boolean(singleMatch.modify),
          confirm: Boolean(singleMatch.confirm),
          firm: Boolean(singleMatch.firm)
        } : null,
        reflexIntent: reflex && reflex.intent ? reflex.intent.choice : 'none',
        isTask: taskFlag,
        needsScreen: screenFlag,
        hasTaskContract: Boolean(contract && (contract.app || contract.site || contract.recipient || contract.content || contract.url)),
        toolSurfaceReady: TOOL_NAMES.has('dom_click') && TOOL_NAMES.has('dom_select') && TOOL_NAMES.has('dom_scroll') && TOOL_NAMES.has('browser_tab'),
        durationMs: Date.now() - t0,
        error: null
      });
    } catch (err) {
      results.push({
        uid: item.uid,
        durationMs: Date.now() - t0,
        error: { message: err && err.message ? err.message : String(err), stack: err && err.stack ? err.stack : '' }
      });
    }
  }

  return {
    semanticInitialized: semOk,
    total: results.length,
    byUid: Object.fromEntries(results.map((r) => [r.uid, r]))
  };
}

module.exports = { runL1RoutingAudit, seedMemoryForSetup };
