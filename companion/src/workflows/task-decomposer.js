'use strict';

/**
 * Multi-Step Host Task Decomposer (Stage 6)
 *
 * Splits compound multi-clause commands ("open downloads and show hidden files",
 * "create an excel sheet named Budget and convert it to pdf") into sequential
 * steps that share WorkingMemory entities across steps.
 */

const PROTECTED_AND_PHRASES = [
  /\bdate\s+and\s+time\b/gi,
  /\blanguage\s+and\s+region\b/gi,
  /\bprinters?\s+and\s+scanners?\b/gi,
  /\bsearch\s+and\s+replace\b/gi,
  /\bfind\s+and\s+replace\b/gi,
  /\bcpu\s+and\s+gpu\b/gi,
  /\bdark\s+and\s+light\b/gi,
  /\bpower\s+and\s+sleep\b/gi,
  /\bfiles?\s+and\s+folders?\b/gi,
  /\bapps?\s+and\s+features?\b/gi
];

function splitCompoundClauses(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return [];

  // Mask protected "X and Y" phrases so they never split mid-noun.
  let masked = s;
  const restored = [];
  for (const re of PROTECTED_AND_PHRASES) {
    masked = masked.replace(re, (m) => {
      const token = `__NEXUS_P${restored.length}__`;
      restored.push(m);
      return token;
    });
  }

  const parts = masked
    .split(/\s*(?:;|,\s*(?:then|and\s+then|next|after\s+that)\b|\b(?:and\s+then|then)\b|\band\s+(?=(?:open|close|turn|set|switch|enable|disable|show|hide|snap|maximize|minimize|mute|unmute|create|make|build|convert|export|draft|move|copy|eject|connect|restore|check|clean|tidy|read|summarize|search|find|zip|unzip|extract|delete|rename|pin|unpin|install|uninstall|list|email|message|run|take|save)\b))\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  return parts.map((p) => p.replace(/__NEXUS_P(\d+)__/g, (_, i) => restored[Number(i)] || ''));
}

async function runCompoundPlan({ rawText, matchWorkflowAsync, runWorkflow, workingMemory }) {
  const clauses = splitCompoundClauses(rawText);
  if (clauses.length <= 1) return null;

  const matchedSteps = [];
  for (const clause of clauses) {
    if (matchedSteps.length && /\b(?:it|that file|this file|pdf one)\b/i.test(clause)) {
      matchedSteps.push({ clause, match: null, mayDependOnPrev: true });
      continue;
    }
    const resolvedClause = workingMemory ? workingMemory.resolveCommand(clause) : clause;
    const m = await matchWorkflowAsync(resolvedClause);
    if (!m) {
      // Check if an internal clause depends on a runtime WorkingMemory entity produced by an earlier step.
      const mayDependOnPrev = matchedSteps.length > 0 && /\b(?:it|that|this|pdf\s+one|attach)\b/i.test(clause);
      matchedSteps.push({ clause, match: null, mayDependOnPrev });
    } else {
      matchedSteps.push({ clause: resolvedClause, match: m, mayDependOnPrev: false });
    }
  }

  // Only own the compound pipeline when every clause either matched now or cleanly defers to a prior step's output.
  if (matchedSteps.some((st) => !st.match && !st.mayDependOnPrev)) return null;

  const summaries = [];
  for (let i = 0; i < matchedSteps.length; i++) {
    let stepMatch = matchedSteps[i].match;
    const rawClause = matchedSteps[i].clause;
    if (!stepMatch && workingMemory) {
      const resolved = workingMemory.resolveCommand(rawClause);
      stepMatch = await matchWorkflowAsync(resolved);
    }
    if (!stepMatch) {
      return {
        ok: false,
        partial: true,
        completedSteps: summaries,
        remainingClause: rawClause,
        message: `${summaries.join(' -> ')} (stopped before un-matched step: "${rawClause}")`
      };
    }
    let res;
    try {
      res = await runWorkflow(stepMatch);
    } catch (err) {
      return { ok: false, partial: i > 0, completedSteps: summaries, message: 'Stopped at step ' + (i + 1) + '. ' + err.message };
    }
    if (!res || !res.ok) {
      return {
        ok: false,
        partial: summaries.length > 0,
        completedSteps: summaries,
        message: (res && res.message) || `Step ${i + 1} (${stepMatch.title}) failed.`
      };
    }
    if (workingMemory && res.entity) {
      workingMemory.record({
        ...(res.entity.file ? { lastFile: res.entity.file } : {}),
        ...(res.entity.files ? { lastFiles: res.entity.files.map((x) => x.path || x) } : {}),
        ...(res.entity.folder ? { lastFolder: res.entity.folder } : {})
      });
    }
    summaries.push(res.message);
  }

  return {
    ok: true,
    compound: true,
    steps: matchedSteps.length,
    message: summaries.join(' | ')
  };
}

module.exports = { splitCompoundClauses, runCompoundPlan };
