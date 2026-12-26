// scripts/dev.js
// Launches the local NEXUS development workspace directly from D:\NUS
// using an isolated development profile (dev-profile/) so your production settings and data are untouched.

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const devProfileDir = path.join(rootDir, 'dev-profile');
if (!fs.existsSync(devProfileDir)) {
  fs.mkdirSync(devProfileDir, { recursive: true });
}

// 1. Prefer local Electron runtime from node_modules, then local standalone build
let electronBinary;
try {
  electronBinary = require('electron');
} catch (_) {}

if (!electronBinary || !fs.existsSync(electronBinary)) {
  const marker = path.join(rootDir, 'dist', 'current.txt');
  const current = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '';
  const candidateStandalone = [
    ...(/^nexus(?:-[a-zA-Z0-9.]+)*$/.test(current) ? [path.join(rootDir, 'dist', current, 'NEXUS.exe')] : []),
    path.join(rootDir, 'dist', 'nexus', 'NEXUS.exe'),
    path.join(rootDir, 'dist', 'nus-companion', 'NEXUS.exe'),
    path.join(rootDir, 'dist', 'nus-companion', 'Nus Companion.exe')
  ];
  const hit = candidateStandalone.find(p => fs.existsSync(p));
  if (hit) {
    electronBinary = hit;
  } else {
    console.error('[dev] Error: Local Electron runtime not found. Run npm install or npm run pack first.');
    process.exit(1);
  }
}

console.log('[dev] Launching NEXUS in development mode...');
console.log(`[dev] Runtime: ${electronBinary}`);
console.log(`[dev] Target workspace: ${rootDir}`);
console.log(`[dev] Isolated profile: ${devProfileDir}`);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBinary, [rootDir, `--data-dir=${devProfileDir}`], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
  windowsHide: false
});

child.on('exit', (code, signal) => {
  console.log(`[dev] App session ended (code: ${code}, signal: ${signal}).`);
});

