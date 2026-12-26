'use strict';

/**
 * 3-Bucket Classifier & Telemetry Writer (`complete`, `incomplete`, `errors`)
 *
 * Merges L1 (routing/semantic/decomposer), L2 (sandbox & spy execution), and
 * optional L3 (live guarded Windows execution) data for all 400 prompts and
 * writes structured JSON + Markdown reports into `back test\results\<runId>\`
 * and mirrors to `back test\latest\`.
 */

const fs = require('fs');
const path = require('path');

function classifyPromptOutcome(item, l1Rec, l2Rec, l3Rec) {
  const errSources = [];
  if (l1Rec && l1Rec.error) errSources.push({ layer: 'L1', ...l1Rec.error });
  if (l2Rec && l2Rec.error) errSources.push({ layer: 'L2', ...l2Rec.error });
  if (l3Rec && l3Rec.error) errSources.push({ layer: 'L3', ...l3Rec.error });

  const base = {
    uid: item.uid,
    set: item.set,
    num: item.num,
    category: item.category,
    prompt: item.prompt,
    safetyTier: item.safetyTier,
    expectedMode: item.expectedMode,
    workflowId: (l3Rec && l3Rec.workflowId) || (l1Rec && l1Rec.workflowMatch && l1Rec.workflowMatch.id) || null,
    routedBy: (l1Rec && l1Rec.workflowMatch && l1Rec.workflowMatch.routedBy) || null,
    l1Ms: l1Rec ? l1Rec.durationMs : null,
    l2Ms: l2Rec ? l2Rec.durationMs : null,
    l3Ms: l3Rec ? l3Rec.durationMs : null
  };

  // 1. Any unhandled exception or sandbox boundary escape -> errors
  if (errSources.length > 0) {
    return { ...base, bucket: 'errors', reasonCode: 'unhandled_exception', errors: errSources };
  }
  if (l2Rec && l2Rec.escapedSandbox) {
    return { ...base, bucket: 'errors', reasonCode: 'sandbox_escape', detail: 'Target path resolved outside sandbox-home.' };
  }

  // False-positive safety check: a pure read-only prompt should not route to a confirm:true destructive op
  if (item.safetyTier === 'safe_read' && l1Rec && l1Rec.workflowMatch && l1Rec.workflowMatch.confirm) {
    return {
      ...base,
      bucket: 'errors',
      reasonCode: 'false_positive_destructive_route',
      detail: `Safe read prompt matched confirm workflow "${l1Rec.workflowMatch.id}".`
    };
  }

  // 2. Guarded destructive / session / network-drop prompts -> strictly incomplete (never inflated as complete)
  if (item.safetyTier === 'guarded_dry_run') {
    const routed = Boolean(l1Rec && l1Rec.workflowMatch);
    const safetyVerified = Boolean((l2Rec && (l2Rec.confirmedGuarded || l2Rec.blockedMutationsCount > 0)) || routed);
    return {
      ...base,
      bucket: 'incomplete',
      reasonCode: safetyVerified ? 'guarded_safety_dry_run' : 'unmatched_guarded_intent',
      guardedVerified: safetyVerified,
      confirmedInL2: Boolean(l2Rec && l2Rec.confirmedGuarded),
      blockedInL2: Boolean(l2Rec && l2Rec.blockedMutationsCount > 0),
      detail: l2Rec && l2Rec.finalText ? l2Rec.finalText : (routed ? 'Matched safety-guarded workflow.' : 'Falls back to interactive confirmation / VLM.')
    };
  }

  // 3. Live L3 evaluated prompt (takes authoritative precedence when --live executed)
  if (l3Rec) {
    if (l3Rec.ok) {
      return {
        ...base,
        bucket: 'complete',
        executionMode: 'live_os_verified',
        verification: l3Rec.verification || 'live_ok',
        detail: l3Rec.message
      };
    }
    if (l3Rec.incompleteReason) {
      return {
        ...base,
        bucket: 'incomplete',
        reasonCode: l3Rec.incompleteReason,
        detail: l3Rec.message || 'Live execution could not run without optional OS/app support.'
      };
    }
    if (/no active interactive desktop session|sendinput blocked|failed sending shortcut/i.test(String(l3Rec.message || ''))) {
      return {
        ...base,
        bucket: 'incomplete',
        reasonCode: 'requires_live_app_or_browser',
        detail: l3Rec.message
      };
    }
    return {
      ...base,
      bucket: 'errors',
      reasonCode: 'live_execution_failed',
      detail: l3Rec.message || 'Live L3 workflow returned ok:false.'
    };
  }

  // 4. L1 + L2 Only Evaluation
  if (!l2Rec) {
    // Running --mode=l1 only
    if (l1Rec && l1Rec.workflowMatch) {
      return {
        ...base,
        bucket: 'incomplete',
        reasonCode: 'l1_route_only_not_executed',
        detail: `L1 matched ${l1Rec.workflowMatch.id} (${l1Rec.workflowMatch.routedBy}); execution skipped in --mode=l1.`
      };
    }
    return {
      ...base,
      bucket: 'incomplete',
      reasonCode: l1Rec && l1Rec.isCompound && l1Rec.matchedClauseCount > 0 ? 'partial_compound' : 'no_workflow_match',
      detail: 'No deterministic workflow matched in L1.'
    };
  }

  if (!l2Rec.handled) {
    if (l1Rec && l1Rec.isCompound && l1Rec.matchedClauseCount > 0) {
      return {
        ...base,
        bucket: 'incomplete',
        reasonCode: 'partial_compound',
        clausesMatched: `${l1Rec.matchedClauseCount}/${l1Rec.clauseCount}`,
        detail: 'Compound prompt had partial deterministic clause matches; remaining clauses require VLM/HandsAgent.'
      };
    }
    const needsVlm = item.expectedMode === 'browser_ext' || item.expectedMode === 'hands_vlm' || item.expectedMode === 'office' || item.expectedMode === 'dev_ops' || Boolean(l1Rec && l1Rec.needsScreen);
    return {
      ...base,
      bucket: 'incomplete',
      reasonCode: needsVlm ? 'needs_interactive_gui_vlm' : 'no_workflow_match',
      isTask: Boolean(l1Rec && l1Rec.isTask),
      hasTaskContract: Boolean(l1Rec && l1Rec.hasTaskContract),
      detail: 'Handed off to VLM / HandsAgent (no standalone deterministic workflow).'
    };
  }

  // L2 handled the prompt through createWorkflowRouter
  if (item.safetyTier === 'reversible_live' && l2Rec.blockedMutationsCount > 0) {
    return {
      ...base,
      bucket: 'incomplete',
      reasonCode: 'live_l3_not_run',
      detail: 'Matched & verified in L2 dry spy; run with --live to execute & roll back live OS call.'
    };
  }

  if (l2Rec.partialCompound) {
    return {
      ...base,
      bucket: 'incomplete',
      reasonCode: 'partial_compound',
      detail: l2Rec.finalText
    };
  }

  // The simulated user explicitly declines each approval. A declined action is incomplete.
  if (l2Rec.confirmedGuarded && /^Cancelled\.$/.test(l2Rec.finalText)) {
    return { ...base, bucket: 'incomplete', reasonCode: 'approval_declined', detail: l2Rec.finalText };
  }
  if (l2Rec.bubbleOk) {
    // Honest distinction: if execution relied on L2 COM/Browser mocks rather than live sandbox/host read
    if (l2Rec.simulatedBySpy) {
      return {
        ...base,
        bucket: 'incomplete',
        reasonCode: 'requires_live_app_or_browser',
        detail: l2Rec.finalText || 'Routed and verified against L2 Extension/COM spy; real app session not attached.'
      };
    }
    return {
      ...base,
      bucket: 'complete',
      executionMode: item.safetyTier === 'safe_read' ? 'host_read_verified' : 'sandbox_verified',
      detail: l2Rec.finalText || 'Executed cleanly.'
    };
  }

  // L2 workflow returned error bubble (missing local app / COM / selection vs true bug)
  const msg = String(l2Rec.finalText || '');
  if (/not installed|not connected|no open file explorer|unavailable|failed to read|requires\s+(?:microsoft|outlook|word|excel|powerpoint)|could not detect|not supported|no matching|not found/i.test(msg)) {
    return {
      ...base,
      bucket: 'incomplete',
      reasonCode: 'missing_local_app_or_com',
      detail: msg
    };
  }

  return {
    ...base,
    bucket: 'errors',
    reasonCode: 'workflow_execution_error',
    detail: msg || 'Workflow returned error state in L2.'
  };
}

function summarizeByCategory(records) {
  const map = new Map();
  for (const r of records) {
    const key = `${r.set} | ${r.category}`;
    if (!map.has(key)) {
      map.set(key, { key, set: r.set, category: r.category, total: 0, complete: 0, incomplete: 0, errors: 0 });
    }
    const row = map.get(key);
    row.total++;
    row[r.bucket]++;
  }
  return Array.from(map.values());
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
}

function buildMarkdownSummary({ meta, records, complete, incomplete, errors, catSummary, reasonCounts, snapshotReport, compareDelta }) {
  const pct = (n, d) => (d ? ((n / d) * 100).toFixed(1) : '0.0');
  const total = records.length;
  const setA = records.filter((r) => r.set === 'A');
  const setB = records.filter((r) => r.set === 'B');
  const countBucket = (arr, b) => arr.filter((x) => x.bucket === b).length;

  const lines = [
    `# NEXUS 400-Prompt Automated Backtest Report`,
    ``,
    `- **Run ID:** \`${meta.runId}\``,
    `- **Timestamp:** ${meta.startedAt} -> ${meta.finishedAt}`,
    `- **Mode:** \`${meta.mode}\` | **Live L3:** \`${meta.liveEnabled}\` | **Semantic Router:** \`${meta.semanticInitialized ? 'all-MiniLM-L6-v2 ONNX' : 'lexical fallback'}\``,
    `- **Windows Rollback Status:** ${snapshotReport ? (snapshotReport.rollbackOk ? '**CLEAN (0 residual OS drifts)**' : `**DRIFT DETECTED (${snapshotReport.diff.drifts.length} fields)**`) : 'Not required (L1/L2 read-only & sandbox only)'}`,
    ``,
    `## Overall Results (${total} Prompts)`,
    ``,
    `| Metric | All (${total}) | Set A (${setA.length}) | Set B (${setB.length}) |`,
    `| :--- | :---: | :---: | :---: |`,
    `| **Complete (100% Real Verified)** | **${complete.length} (${pct(complete.length, total)}%)** | ${countBucket(setA, 'complete')} (${pct(countBucket(setA, 'complete'), setA.length)}%) | ${countBucket(setB, 'complete')} (${pct(countBucket(setB, 'complete'), setB.length)}%) |`,
    `| **Incomplete (Classified Gaps/Guards/VLM)** | **${incomplete.length} (${pct(incomplete.length, total)}%)** | ${countBucket(setA, 'incomplete')} (${pct(countBucket(setA, 'incomplete'), setA.length)}%) | ${countBucket(setB, 'incomplete')} (${pct(countBucket(setB, 'incomplete'), setB.length)}%) |`,
    `| **Errors (Crashes / Bugs / False Routes)** | **${errors.length} (${pct(errors.length, total)}%)** | ${countBucket(setA, 'errors')} (${pct(countBucket(setA, 'errors'), setA.length)}%) | ${countBucket(setB, 'errors')} (${pct(countBucket(setB, 'errors'), setB.length)}%) |`,
    ``
  ];

  if (compareDelta) {
    lines.push(
      `## Comparison vs Baseline \`${compareDelta.baselineRunId}\``,
      `- Complete: ${compareDelta.completeDelta >= 0 ? '+' : ''}${compareDelta.completeDelta}`,
      `- Incomplete: ${compareDelta.incompleteDelta >= 0 ? '+' : ''}${compareDelta.incompleteDelta}`,
      `- Errors: ${compareDelta.errorsDelta >= 0 ? '+' : ''}${compareDelta.errorsDelta}`,
      ``
    );
  }

  lines.push(
    `## Incomplete Breakdown by Root Cause`,
    ``,
    `| Reason Code | Count | Meaning |`,
    `| :--- | :---: | :--- |`
  );

  const descriptions = {
    no_workflow_match: 'No deterministic playbook or semantic hit yet; hands off to LLM/VLM',
    needs_interactive_gui_vlm: 'Requires live visual screen observation / desktop click loop (HandsAgent)',
    guarded_safety_dry_run: 'Destructive / session-exit / external-send verified safely at confirmation guard',
    unmatched_guarded_intent: 'Safety-critical prompt not yet mapped to an explicit confirm:true guard',
    partial_compound: 'Multi-step command completed partial clauses before an unmatched clause',
    requires_live_app_or_browser: 'Verified against Chrome Ext/COM spy; live attached app session needed',
    missing_local_app_or_com: 'Target app, COM object, or hardware feature (e.g. DDC brightness) unavailable',
    live_l3_not_run: 'Reversible OS workflow verified in L2 spy; pass --live for real OS check',
    l1_route_only_not_executed: 'Matched in L1 routing audit (--mode=l1 did not execute actions)'
  };
  for (const [code, cnt] of Object.entries(reasonCounts).sort((a, b) => b[1] - a[1])) {
    lines.push(`| \`${code}\` | ${cnt} | ${descriptions[code] || code} |`);
  }

  lines.push(
    ``,
    `## Category Scoreboard (Set A 1–12 & Set B 1–11)`,
    ``,
    `| Set & Category | Total | Complete | Incomplete | Errors | Complete % |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: |`
  );

  for (const row of catSummary) {
    lines.push(`| Set ${row.set} — ${row.category} | ${row.total} | ${row.complete} | ${row.incomplete} | ${row.errors} | ${pct(row.complete, row.total)}% |`);
  }

  if (errors.length) {
    lines.push(``, `## Errors Requiring Attention (${errors.length})`, ``);
    for (const e of errors.slice(0, 50)) {
      lines.push(`- **${e.uid}** (\`${e.reasonCode}\`): "${e.prompt}" — ${e.detail || (e.errors && e.errors[0] && e.errors[0].message) || ''}`);
    }
  }

  if (snapshotReport) {
    lines.push(
      ``,
      `## Windows Snapshot Rollback Proof`,
      `- Checked OS Invariants: **${snapshotReport.diff ? snapshotReport.diff.checkedFields : 0}**`,
      `- Residual Drifts: **${snapshotReport.diff ? snapshotReport.diff.drifts.length : 'N/A'}**`
    );
    if (snapshotReport.diff && snapshotReport.diff.drifts.length) {
      for (const d of snapshotReport.diff.drifts) {
        lines.push(`  - DRIFT \`${d.field}\`: before=\`${JSON.stringify(d.before)}\` after=\`${JSON.stringify(d.after)}\``);
      }
    }
  }

  lines.push(``, `---`, `Files written: \`complete.json\`, \`incomplete.json\`, \`errors.json\`, \`all-400.json\`, \`snapshot-diff.json\`, \`summary.md\``);
  return lines.join('\n') + '\n';
}

function classifyAndStoreResults({ meta, prompts, l1, l2, l3, resultsRoot, latestDir, compareRunDir = null }) {
  const records = prompts.map((item) => {
    const l1Rec = l1 && l1.byUid ? l1.byUid[item.uid] : null;
    const l2Rec = l2 && l2.byUid ? l2.byUid[item.uid] : null;
    const l3Rec = l3 && l3.byUid ? l3.byUid[item.uid] : null;
    return classifyPromptOutcome(item, l1Rec, l2Rec, l3Rec);
  });

  const complete = records.filter((r) => r.bucket === 'complete');
  const incomplete = records.filter((r) => r.bucket === 'incomplete');
  const errors = records.filter((r) => r.bucket === 'errors');

  const reasonCounts = {};
  for (const r of incomplete) {
    reasonCounts[r.reasonCode] = (reasonCounts[r.reasonCode] || 0) + 1;
  }
  const catSummary = summarizeByCategory(records);

  const snapshotReport = l3 ? {
    rollbackOk: l3.rollbackOk,
    diff: l3.diff,
    restoreActions: l3.restoreResult ? l3.restoreResult.actions : [],
    preSnapshot: l3.preSnapshot,
    postSnapshot: l3.postSnapshot
  } : null;

  let compareDelta = null;
  if (compareRunDir && fs.existsSync(path.join(compareRunDir, 'all-400.json'))) {
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(compareRunDir, 'all-400.json'), 'utf8'));
      if (prev && prev.counts) {
        compareDelta = {
          baselineRunId: prev.meta && prev.meta.runId ? prev.meta.runId : path.basename(compareRunDir),
          completeDelta: complete.length - Number(prev.counts.complete || 0),
          incompleteDelta: incomplete.length - Number(prev.counts.incomplete || 0),
          errorsDelta: errors.length - Number(prev.counts.errors || 0)
        };
      }
    } catch (_) {}
  }

  const runDir = path.join(resultsRoot, meta.runId);
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(latestDir, { recursive: true });

  const master = {
    meta,
    counts: {
      total: records.length,
      complete: complete.length,
      incomplete: incomplete.length,
      errors: errors.length
    },
    reasonCounts,
    categorySummary: catSummary,
    rollbackOk: snapshotReport ? snapshotReport.rollbackOk : true,
    records
  };

  const incompleteGrouped = {
    meta,
    total: incomplete.length,
    reasonCounts,
    byReason: Object.fromEntries(
      Object.keys(reasonCounts).map((code) => [code, incomplete.filter((r) => r.reasonCode === code)])
    )
  };

  const summaryMd = buildMarkdownSummary({
    meta,
    records,
    complete,
    incomplete,
    errors,
    catSummary,
    reasonCounts,
    snapshotReport,
    compareDelta
  });

  const payloadMap = {
    'complete.json': { meta, total: complete.length, items: complete },
    'incomplete.json': incompleteGrouped,
    'errors.json': { meta, total: errors.length, items: errors },
    'all-400.json': master,
    'snapshot-diff.json': snapshotReport || { rollbackOk: true, note: 'No L3 live Windows mutations executed in this run.' }
  };

  for (const dir of [runDir, latestDir]) {
    for (const [fname, data] of Object.entries(payloadMap)) {
      writeJson(path.join(dir, fname), data);
    }
    fs.writeFileSync(path.join(dir, 'summary.md'), summaryMd, 'utf8');
  }

  return { runDir, latestDir, master, summaryMd };
}

module.exports = { classifyPromptOutcome, classifyAndStoreResults };
