// scripts/extract-evidence.js
// Comprehensive architecture extraction for NUS Companion.

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');

function getFiles(dir, filter = (f) => true) {
  let results = [];
  const list = fs.readdirSync(dir);
  for (const file of list) {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      if (file !== 'node_modules' && file !== '.git' && file !== 'dist') {
        results = results.concat(getFiles(filePath, filter));
      }
    } else if (filter(filePath)) {
      results.push(filePath);
    }
  }
  return results;
}

const jsFiles = getFiles(path.join(rootDir, 'companion'), f => f.endsWith('.js'))
  .concat(getFiles(path.join(rootDir, 'src'), f => f.endsWith('.js')));

console.log(`[extract] Scanning ${jsFiles.length} JavaScript source files...`);

const channelRegistry = new Map();

function recordChannel(name, type, file, details = {}) {
  if (!name || name.includes('${') || name.startsWith('channel')) return; // ignore dynamic template
  if (!channelRegistry.has(name)) {
    channelRegistry.set(name, {
      channel: name,
      handlers: [],
      listeners: [],
      invokers: [],
      senders: [],
      emitters: []
    });
  }
  const entry = channelRegistry.get(name);
  const info = { file, ...details };
  if (type === 'handle') entry.handlers.push(info);
  else if (type === 'main-on') entry.listeners.push(info);
  else if (type === 'invoke') entry.invokers.push(info);
  else if (type === 'send') entry.senders.push(info);
  else if (type === 'emit') entry.emitters.push(info);
}

// Regex definitions
const reMainHandle = /(?:companionIpc|ipcMain)\.handle\(\s*['"]([^'"]+)['"]/g;
const reMainOn = /(?:companionIpc|ipcMain)\.on\(\s*['"]([^'"]+)['"]/g;
const reRendererInvoke = /ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g;
const reRendererSend = /ipcRenderer\.send\(\s*['"]([^'"]+)['"]/g;
const reRendererOn = /ipcRenderer\.on\(\s*['"]([^'"]+)['"]/g;
const reWebContentsSend = /(?:webContents|win)\.send\(\s*['"]([^'"]+)['"]/g;
const reSendWrapper = /send\(\s*['"]([^'"]+)['"]/g;

for (const file of jsFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const relPath = path.relative(rootDir, file).replace(/\\/g, '/');

  let m;
  while ((m = reMainHandle.exec(content)) !== null) recordChannel(m[1], 'handle', relPath);
  while ((m = reMainOn.exec(content)) !== null) recordChannel(m[1], 'main-on', relPath);
  while ((m = reRendererInvoke.exec(content)) !== null) recordChannel(m[1], 'invoke', relPath);
  while ((m = reRendererSend.exec(content)) !== null) recordChannel(m[1], 'send', relPath);
  while ((m = reRendererOn.exec(content)) !== null) recordChannel(m[1], 'main-on', relPath);
  while ((m = reWebContentsSend.exec(content)) !== null) recordChannel(m[1], 'emit', relPath);
  if (relPath.includes('companion/index.js')) {
    while ((m = reSendWrapper.exec(content)) !== null) recordChannel(m[1], 'emit', relPath);
  }
}

console.log(`[extract] Total unique IPC channels mapped: ${channelRegistry.size}`);

// Sidecar analysis
const sidecars = [
  {
    name: 'probe.ps1',
    path: 'companion/src/win/probe.ps1',
    wrapper: 'companion/src/win/probe.js',
    role: 'UI Automation Element Tree Inspection',
    security: 'Skips Password and sensitive fields. Read-only.',
    protocol: 'JSON lines over stdin/stdout'
  },
  {
    name: 'hands.ps1',
    path: 'resources/win/hands.ps1',
    wrapper: 'companion/src/hands/actions.js',
    role: 'Synthetic Mouse/Keyboard Execution (SendInput API)',
    security: 'Cancels if target control is IsPassword. Failsafe on gesture.',
    protocol: 'JSON lines over stdin/stdout'
  },
  {
    name: 'ocr.ps1',
    path: 'companion/src/win/ocr.ps1',
    wrapper: 'companion/src/win/ocr.js',
    role: 'Windows.Media.Ocr Native Text Recognition',
    security: 'Local on-device OCR using native WinRT WinML OCR.',
    protocol: 'Bitmap file input -> JSON output'
  }
];

// Model and Backend analysis
const modelsAndAPIs = [
  {
    provider: 'whisper.cpp (Local)',
    binary: 'resources/whisper-server.exe',
    model: 'ggml-base.en-q5_1.bin',
    port: '127.0.0.1 (Dynamic ephemeral port)',
    path: '/p{token}/inference',
    purpose: 'Local Offline Speech-to-Text with sub-200ms latency'
  },
  {
    provider: 'sherpa-onnx (Local)',
    model: 'all-MiniLM-L6-v2 ONNX',
    purpose: 'Local 384-dimensional vector embeddings for Recall / semantic search'
  },
  {
    provider: 'TypeSafe Jev (Cloud)',
    endpoint: 'https://api.typesafe.ai/v1',
    purpose: 'Default remote AI reasoning model (Jev 3.5 / Fast)'
  },
  {
    provider: 'Google Gemini (Cloud)',
    endpoint: 'https://generativelanguage.googleapis.com',
    purpose: 'Multimodal vision + speech fallback (gemini-2.0-flash, gemini-1.5-flash)'
  },
  {
    provider: 'Anthropic Claude (Cloud)',
    endpoint: 'https://api.anthropic.com/v1',
    purpose: 'Reasoning and guide walkthrough generation (claude-3-5-sonnet)'
  },
  {
    provider: 'OpenAI (Cloud)',
    endpoint: 'https://api.openai.com/v1',
    purpose: 'GPT-4o reasoning & Whisper STT cloud fallback'
  }
];

const report = {
  application: {
    name: 'NEXUS',
    version: '0.1.15',
    author: 'Prasanth',
    license: 'MIT',
    runtime: 'Electron 43.4.0 (Chromium 150.0.7871.224, Node 24.18.1)'
  },
  ipcChannelsCount: channelRegistry.size,
  ipcChannels: Array.from(channelRegistry.values()).sort((a, b) => a.channel.localeCompare(b.channel)),
  sidecars,
  modelsAndAPIs
};

fs.writeFileSync(path.join(rootDir, 'architecture-inventory.json'), JSON.stringify(report, null, 2));
console.log('[extract] Saved architecture-inventory.json successfully.');
