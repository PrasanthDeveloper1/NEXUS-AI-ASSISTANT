// scripts/extract-rea-ipc.js
// Extracts all IPC channels, handlers, transmissions, and endpoints directly from REA's graph nodes.

const fs = require('fs');
const path = require('path');

const evidencePath = path.join(__dirname, '..', 'rea-evidence.json');
console.log('Loading rea-evidence.json...');
const raw = fs.readFileSync(evidencePath, 'utf8');
const data = JSON.parse(raw);
const nodes = data.records[0].normalized_result.graph.nodes;

console.log(`Searching across ${nodes.length} nodes for REA IPC observations...`);

const channelMap = new Map();

for (const node of nodes) {
  if (!node.kind || (!node.kind.includes('ipc') && !node.kind.includes('electron'))) continue;
  
  for (const obs of node.observations || []) {
    const props = obs.properties || {};
    const channel = props.channel || obs.label;
    if (!channel || channel.startsWith('select-') || channel.startsWith('dist/')) continue;

    if (!channelMap.has(channel)) {
      channelMap.set(channel, {
        channel: channel,
        handlers: [],
        invocations: [],
        listeners: [],
        transmissions: [],
        sides: new Set(),
        modes: new Set()
      });
    }

    const entry = channelMap.get(channel);
    const side = props.side || (obs.evidence?.location?.value?.source?.includes('preload') ? 'preload' : 'main');
    const mode = props.mode || props.operation || 'unknown';
    entry.sides.add(side);
    entry.modes.add(mode);

    const record = {
      nodeId: node.node_id,
      kind: node.kind,
      operation: obs.extractor?.operation,
      side: side,
      mode: mode,
      source: obs.evidence?.location?.value?.source,
      startLine: obs.evidence?.location?.value?.start?.line,
      endLine: obs.evidence?.location?.value?.end?.line,
      handlerLocation: props.handler_location,
      invocationLocation: props.invocation_location
    };

    if (mode === 'handle') entry.handlers.push(record);
    else if (mode === 'invoke') entry.invocations.push(record);
    else if (mode === 'on') entry.listeners.push(record);
    else entry.transmissions.push(record);
  }
}

console.log(`\n=== REA EXTRACTED ${channelMap.size} LITERAL IPC CHANNELS ===\n`);

const channelsList = [];
for (const [ch, info] of channelMap.entries()) {
  channelsList.push({
    channel: ch,
    sides: Array.from(info.sides),
    modes: Array.from(info.modes),
    handlerCount: info.handlers.length,
    invocationCount: info.invocations.length,
    listenerCount: info.listeners.length,
    transmissionCount: info.transmissions.length,
    handlers: info.handlers,
    invocations: info.invocations,
    listeners: info.listeners,
    transmissions: info.transmissions
  });
}

channelsList.sort((a, b) => a.channel.localeCompare(b.channel));

fs.writeFileSync(
  path.join(__dirname, '..', 'rea-extracted-channels.json'),
  JSON.stringify({
    totalChannels: channelsList.length,
    channels: channelsList
  }, null, 2)
);

console.log(`Saved rea-extracted-channels.json with all ${channelsList.length} channels.`);

