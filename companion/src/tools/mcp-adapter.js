'use strict';

// Unified MCP Tool Adapter bridging DESKTOP_TOOLS, local JSON-schema grammars,
// and NEXUS HandsActions execution under a single module.

const {
  DESKTOP_TOOLS,
  getMCPTools,
  buildLocalToolJsonSchema,
  mapToolCallToNEXUSAction
} = require('../hands/tools');

async function dispatchToolCall({ name, args = {} }, actions, ctx = {}) {
  const mapped = mapToolCallToNEXUSAction({ name, args });
  if (!mapped) return { ok: false, error: `Unknown tool: ${name}` };
  if (mapped.done) return { ok: true, done: true, summary: mapped.args && mapped.args.summary };
  if (!actions || typeof actions.run !== 'function') {
    return { ok: false, error: 'Actions runner unavailable' };
  }
  return actions.run(mapped.name, mapped.args || {}, ctx);
}

module.exports = {
  DESKTOP_TOOLS,
  getMCPTools,
  buildLocalToolJsonSchema,
  mapToolCallToNEXUSAction,
  dispatchToolCall
};
