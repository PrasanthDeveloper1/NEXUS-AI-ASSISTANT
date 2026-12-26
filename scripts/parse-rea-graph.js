// scripts/parse-rea-graph.js
// Extracts REA's 107 literal IPC channels and module dependency graph from rea-evidence.json

const fs = require('fs');
const path = require('path');

const evidencePath = path.join(__dirname, '..', 'rea-evidence.json');
console.log('[parse-rea] Loading rea-evidence.json...');
const raw = fs.readFileSync(evidencePath, 'utf8');
const data = JSON.parse(raw);
const result = data.records[0].normalized_result;

console.log('[parse-rea] Loaded. Parsing graph and semantic relations...');

// 1. Inspect where REA recorded IPC findings
// Let's search observations / properties in graph nodes and semantic nodes
const ipcChannels = new Set();
const ipcFindings = [];

// Search graph nodes and edges
const graphNodes = result.graph?.nodes || [];
const graphEdges = result.graph?.edges || [];
console.log(`[parse-rea] Graph nodes: ${graphNodes.length}, edges: ${graphEdges.length}`);

// Check edge kinds
const edgeKinds = {};
graphEdges.forEach(e => {
  edgeKinds[e.kind] = (edgeKinds[e.kind] || 0) + 1;
});
console.log('[parse-rea] Graph edge kinds:', edgeKinds);

// Module dependency graph: find imports/requires
// In JavaScript application graph, imports are typically represented as edges
const moduleEdges = graphEdges.filter(e => 
  e.kind === 'imports' || e.kind === 'requires' || e.kind === 'references' || e.kind === 'calls'
);
console.log(`[parse-rea] Module import/require edges: ${moduleEdges.length}`);

// Semantic graph relations
const relations = result.semantic_graph?.relations || [];
console.log(`[parse-rea] Semantic relations: ${relations.length}`);

// Search for string literals or relations corresponding to IPC channels
// Let's inspect relation properties and locations
const channelsFound = new Map();

for (const rel of relations) {
  const loc = rel.evidence?.location?.value;
  const props = rel.properties || {};
  // Check if relation relates to IPC, event, or channel
  if (props.channel || props.event_name || props.ipc_channel) {
    const ch = props.channel || props.event_name || props.ipc_channel;
    channelsFound.set(ch, { source: loc?.source, line: loc?.start?.line, kind: rel.relation });
  }
}
console.log(`[parse-rea] Found ${channelsFound.size} channels directly in relation properties.`);

// Let's also scan AST literals/tokens in the source files directly for any IPC calls
// that the previous script missed, especially dynamic channels or wrapper patterns
const rootDir = path.resolve(__dirname, '..');
const companionDir = path.join(rootDir, 'companion');

function getJsFiles(dir) {
  let res = [];
  for (const f of fs.readdirSync(dir)) {
    const full = path.join(dir, f);
    if (f === 'node_modules' || f === '.git' || f === 'dist') continue;
    if (fs.statSync(full).isDirectory()) res = res.concat(getJsFiles(full));
    else if (f.endsWith('.js')) res.push(full);
  }
  return res;
}

const allFiles = getJsFiles(companionDir).concat(getJsFiles(path.join(rootDir, 'src')));
console.log(`[parse-rea] Scanning ${allFiles.length} source files for exhaustive imports and IPC...`);

// Build precise dependency graph
const dependencyGraph = {};
const exhaustiveChannels = new Map();

for (const filePath of allFiles) {
  const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
  const content = fs.readFileSync(filePath, 'utf8');
  
  // 1. Dependency imports
  const requires = [];
  const reqRegex = /require\(['"]([^'"]+)['"]\)/g;
  let rm;
  while ((rm = reqRegex.exec(content)) !== null) {
    requires.push(rm[1]);
  }
  dependencyGraph[rel] = {
    lineCount: content.split('\n').length,
    sizeBytes: content.length,
    requires: requires
  };

  // 2. All IPC patterns:
  // - ipcRenderer.invoke('...')
  // - ipcRenderer.send('...')
  // - ipcRenderer.on('...')
  // - ipcMain.handle('...')
  // - ipcMain.on('...')
  // - companionIpc.handle('...')
  // - companionIpc.on('...')
  // - send('...') / webContents.send('...')
  // - .send('...')
  const patterns = [
    { regex: /ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g, type: 'renderer:invoke' },
    { regex: /ipcRenderer\.send\(\s*['"]([^'"]+)['"]/g, type: 'renderer:send' },
    { regex: /ipcRenderer\.on\(\s*['"]([^'"]+)['"]/g, type: 'renderer:on' },
    { regex: /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g, type: 'main:handle' },
    { regex: /ipcMain\.on\(\s*['"]([^'"]+)['"]/g, type: 'main:on' },
    { regex: /companionIpc\.handle\(\s*['"]([^'"]+)['"]/g, type: 'main:companionIpc:handle' },
    { regex: /companionIpc\.on\(\s*['"]([^'"]+)['"]/g, type: 'main:companionIpc:on' },
    { regex: /webContents\.send\(\s*['"]([^'"]+)['"]/g, type: 'main:webContents:send' },
    { regex: /win\.send\(\s*['"]([^'"]+)['"]/g, type: 'main:win:send' },
    { regex: /send\(\s*['"]([a-zA-Z0-9_\-:]+)['"]/g, type: 'main:send' },
    { regex: /api\.(?:on|invoke|send)\(\s*['"]([^'"]+)['"]/g, type: 'preload:api' },
  ];

  for (const { regex, type } of patterns) {
    let m;
    while ((m = regex.exec(content)) !== null) {
      const ch = m[1];
      if (!ch || ch.length < 2 || ch === 'error' || ch === 'close' || ch === 'data') continue;
      if (!exhaustiveChannels.has(ch)) {
        exhaustiveChannels.set(ch, []);
      }
      exhaustiveChannels.get(ch).push({ file: rel, type });
    }
  }
}

console.log(`[parse-rea] Total exhaustive IPC channels found: ${exhaustiveChannels.size}`);

// Save module graph
fs.writeFileSync(
  path.join(rootDir, 'module-graph.json'),
  JSON.stringify(dependencyGraph, null, 2)
);
console.log('[parse-rea] Saved module-graph.json');

// Save exhaustive IPC inventory
const ipcList = [];
for (const [channel, occurrences] of exhaustiveChannels.entries()) {
  ipcList.push({ channel, count: occurrences.length, occurrences });
}
ipcList.sort((a, b) => a.channel.localeCompare(b.channel));

fs.writeFileSync(
  path.join(rootDir, 'ipc-exhaustive-inventory.json'),
  JSON.stringify(ipcList, null, 2)
);
console.log(`[parse-rea] Saved ipc-exhaustive-inventory.json (${ipcList.length} channels)`);

