'use strict';

/**
 * NEXUS Automated 400-Prompt Backtest Orchestrator
 *
 * Usage:
 *   node "back test/run-backtest.js"                   # L1 + L2 isolated sandbox (zero host risk)
 *   node "back test/run-backtest.js" --mode=l1         # Fast routing/semantic/contract audit only
 *   node "back test/run-backtest.js" --all --live      # L1 + L2 + L3 live reversible Windows w/ atomic rollback
 *   node "back test/run-backtest.js" --set=B --filter="battery"
 *   node "back test/run-backtest.js" --compare=20261130-235500
 */

const path = require('path');
const { getPrompts } = require('./prompts-400');
const { runL1RoutingAudit } = require('./l1-routing-audit');
const { runL2SandboxExec } = require('./l2-sandbox-exec');
const { runL3LiveWindows } = require('./l3-live-windows');
const { cleanSandboxHome } = require('./mock-bridges');
const { classifyAndStoreResults } = require('./classify-and-store');

function parseArgs(argv) {
  const args = {
    mode: 'l2',
    live: false,
    set: 'ALL',
    filter: '',
    compare: '',
    keepSandbox: false,
    failOnError: false
  };
  for (const raw of argv) {
    if (raw === '--live' || raw === '--all') { args.live = true; args.mode = 'all'; }
    else if (raw.startsWith('--mode=')) args.mode = raw.split('=')[1].toLowerCase();
    else if (raw.startsWith('--set=')) args.set = raw.split('=')[1].toUpperCase();
    else if (raw.startsWith('--filter=')) args.filter = raw.slice('--filter='.length);
    else if (raw.startsWith('--compare=')) args.compare = raw.slice('--compare='.length);
    else if (raw === '--keep-sandbox') args.keepSandbox = true;
    else if (raw === '--fail-on-error') args.failOnError = true;
  }
  if (args.mode === 'l3' || args.mode === 'all') args.live = true;
  return args;
}

function makeRunId(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date();
  const runId = makeRunId(startedAt);
  const rootDir = opts.live || !process.env.NEXUS_BACKTEST_TEMP ? __dirname : require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'nexus-backtest-'));
  const sandboxHome = path.join(rootDir, 'sandbox-home');
  const resultsRoot = path.join(rootDir, 'results');
  const latestDir = path.join(rootDir, 'latest');
  const compareRunDir = opts.compare ? path.join(resultsRoot, opts.compare) : null;

  const prompts = getPrompts({ set: opts.set, filter: opts.filter });
  if (!prompts.length) {
    console.error('[backtest] No prompts matched filter criteria.');
    process.exit(1);
  }

  console.log(`[backtest] Run ${runId} | prompts=${prompts.length} | mode=${opts.mode} | live=${opts.live}`);

  let l1 = null;
  let l2 = null;
  let l3 = null;

  try {
    console.log('[backtest] Running Layer 1 (Routing + MiniLM-L6-v2 Semantic + Decomposer + Contracts)...');
    l1 = await runL1RoutingAudit({ prompts, sandboxHome });
    console.log(`[backtest] L1 finished: semantic=${l1.semanticInitialized ? 'ONNX' : 'lexical'}, prompts=${l1.total}`);

    if (opts.mode === 'l2' || opts.mode === 'all' || opts.mode === 'l3') {
      console.log('[backtest] Running Layer 2 (Isolated Sandbox + Read-Only FlaUI + Spies)...');
      l2 = await runL2SandboxExec({ prompts, sandboxHome });
      console.log(`[backtest] L2 finished: flaui=${l2.flauiAvailable}, prompts=${l2.total}`);
    }

    if (opts.live) {
      console.log('[backtest] Running Layer 3 (Guarded Live Windows Reversible Checks + Pre/Post Snapshot Rollback)...');
      l3 = await runL3LiveWindows({ prompts, sandboxHome });
      console.log(`[backtest] L3 finished: tested=${l3.totalTestedLive}, rollbackOk=${l3.rollbackOk}, drifts=${l3.diff ? l3.diff.drifts.length : '?'}`);
    }
  } finally {
    if (!opts.keepSandbox) {
      try { cleanSandboxHome(sandboxHome); } catch (_) {}
    }
  }

  const finishedAt = new Date();
  const meta = {
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationSec: Number(((finishedAt - startedAt) / 1000).toFixed(2)),
    mode: opts.mode,
    liveEnabled: opts.live,
    set: opts.set,
    filter: opts.filter,
    semanticInitialized: Boolean(l1 && l1.semanticInitialized)
  };

  const out = classifyAndStoreResults({
    meta,
    prompts,
    l1,
    l2,
    l3,
    resultsRoot,
    latestDir,
    compareRunDir
  });

  const c = out.master.counts;
  console.log('\n================================================================');
  console.log(`NEXUS BACKTEST SUMMARY (${c.total} prompts)`);
  console.log(`  COMPLETE   : ${c.complete} (${((c.complete / c.total) * 100).toFixed(1)}%)`);
  console.log(`  INCOMPLETE : ${c.incomplete} (${((c.incomplete / c.total) * 100).toFixed(1)}%)`);
  console.log(`  ERRORS     : ${c.errors} (${((c.errors / c.total) * 100).toFixed(1)}%)`);
  console.log(`  ROLLBACK   : ${out.master.rollbackOk ? 'CLEAN (0 drifts)' : 'DRIFT DETECTED!'}`);
  console.log(`  STORED AT  : ${out.runDir}`);
  console.log(`  LATEST     : ${out.latestDir}`);
  console.log('================================================================');
  console.log('Incomplete reasons:', JSON.stringify(out.master.reasonCounts));

  if (c.errors) console.log('Error groups:', JSON.stringify(out.master.records.filter(r => r.bucket === 'errors').reduce((groups, r) => {
    const key = r.reasonCode + ' ' + String(r.detail || '').slice(0, 50);
    groups[key] = (groups[key] || 0) + 1;
    return groups;
  }, {})));
  if (!out.master.rollbackOk) {
    console.error('[backtest] CRITICAL: Windows state drift detected after rollback! Inspect snapshot-diff.json.');
    process.exit(2);
  }
  if (opts.failOnError && c.errors > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[backtest] fatal:', err);
    process.exit(1);
  });
}

module.exports = { parseArgs };
