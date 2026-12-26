// scripts/build-complete-graph.js
// Analyzes module-graph.json to construct module metrics, circular dependencies, and Mermaid diagrams.

const fs = require('fs');
const path = require('path');

const graphPath = path.join(__dirname, '..', 'module-graph.json');
const graph = JSON.parse(fs.readFileSync(graphPath, 'utf8'));

console.log(`Analyzing ${Object.keys(graph).length} modules...`);

const inDegree = {};
const outDegree = {};
const edges = [];

for (const [file, info] of Object.entries(graph)) {
  outDegree[file] = info.requires.length;
  for (const req of info.requires) {
    // Resolve relative path if local
    let target = req;
    if (req.startsWith('.')) {
      const dir = path.dirname(file);
      const resolved = path.join(dir, req).replace(/\\/g, '/');
      const candidates = [resolved, resolved + '.js', resolved + '/index.js'];
      const hit = candidates.find(c => graph[c]);
      if (hit) target = hit;
    }
    inDegree[target] = (inDegree[target] || 0) + 1;
    edges.push({ from: file, to: target });
  }
}

// Hubs (most imported internal files)
const internalHubs = Object.entries(inDegree)
  .filter(([name]) => graph[name])
  .sort((a, b) => b[1] - a[1])
  .slice(0, 15);

console.log('Top 15 Hub Modules (most imported):');
internalHubs.forEach(([name, count]) => console.log(`  - ${name}: imported by ${count} modules`));

// External dependencies
const externalDeps = Object.entries(inDegree)
  .filter(([name]) => !graph[name] && !name.startsWith('.'))
  .sort((a, b) => b[1] - a[1]);

console.log('\nTop External Packages used:');
externalDeps.forEach(([name, count]) => console.log(`  - ${name}: used in ${count} places`));

// Detect cycles using DFS
const adj = {};
for (const file of Object.keys(graph)) adj[file] = [];
for (const edge of edges) {
  if (graph[edge.to]) adj[edge.from].push(edge.to);
}

const visited = {};
const recStack = {};
const cycles = [];

function dfs(node, path) {
  visited[node] = true;
  recStack[node] = true;
  path.push(node);

  for (const neighbor of adj[node] || []) {
    if (!visited[neighbor]) {
      dfs(neighbor, [...path]);
    } else if (recStack[neighbor]) {
      const cyclePath = path.slice(path.indexOf(neighbor));
      cyclePath.push(neighbor);
      cycles.push(cyclePath);
    }
  }

  recStack[node] = false;
}

for (const file of Object.keys(graph)) {
  if (!visited[file]) dfs(file, []);
}

console.log(`\nDetected ${cycles.length} circular dependency chains.`);
cycles.slice(0, 5).forEach((c, i) => console.log(`  Cycle ${i + 1}: ${c.join(' -> ')}`));

// Generate structured graph metadata
const result = {
  totalModules: Object.keys(graph).length,
  totalEdges: edges.length,
  topHubs: internalHubs.map(([file, count]) => ({ file, importedByCount: count })),
  externalDependencies: externalDeps.map(([pkg, count]) => ({ package: pkg, count })),
  cyclesCount: cycles.length,
  cycles: cycles
};

fs.writeFileSync(path.join(__dirname, '..', 'module-analysis.json'), JSON.stringify(result, null, 2));
console.log('\nSaved module-analysis.json');

