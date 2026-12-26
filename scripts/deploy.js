// scripts/deploy.js
// Automatically deploys your compiled app.asar and unpacked files into the installed
// NŪS Companion application directory with automated backup of the previous build.

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const portableDir = path.resolve(process.env.NEXUS_BUILD_OUTPUT || path.join(distDir, 'nexus-' + Date.now()));
const portableResources = path.join(portableDir, 'resources');
const asarSource = path.join(portableResources, 'app.asar');
const unpackedSource = path.join(portableResources, 'app.asar.unpacked');

const installResources = path.join(
  process.env.LOCALAPPDATA || 'C:\\Users\\p1917\\AppData\\Local',
  'Programs',
  'nus-companion',
  'resources'
);

// 1. Always pack fresh build (which also assembles dist/nus-companion)
console.log('[deploy] Packaging fresh standalone build...');
execSync('node scripts/pack.js', { stdio: 'inherit', cwd: rootDir, env:{...process.env, NEXUS_BUILD_OUTPUT:portableDir} });

if (!fs.existsSync(installResources)) {
  console.log(`[deploy] Original installation directory (${installResources}) not present.`);
  console.log('[deploy] Standalone application is ready at ' + portableDir);
  process.exit(0);
}

// Never terminate another portable copy or interrupt a running task.
const active = require('node:child_process').execFileSync('tasklist.exe', ['/FO','CSV','/NH'], {encoding:'utf8', windowsHide:true});
if (/^"(NEXUS|Nus Companion)\.exe"/im.test(active)) throw Error('Exit NEXUS before updating the legacy install.');

// 3. Backup current app.asar
const destAsar = path.join(installResources, 'app.asar');
const destBackup = path.join(installResources, 'app.asar.bak');

if (fs.existsSync(destAsar)) {
  console.log(`[deploy] Backing up existing app.asar to ${destBackup}...`);
  fs.copyFileSync(destAsar, destBackup);
}

// 4. Copy newly packed app.asar
console.log(`[deploy] Copying new app.asar to ${destAsar}...`);
fs.copyFileSync(asarSource, destAsar);

// 5. Copy unpacked assets if generated
const destUnpacked = path.join(installResources, 'app.asar.unpacked');
if (fs.existsSync(unpackedSource)) {
  console.log(`[deploy] Syncing app.asar.unpacked directory...`);
  fs.cpSync(unpackedSource, destUnpacked, { recursive: true });
}

// The local provider needs the executable/runtime and its model files beside
// app.asar. It must not rely on a source-checkout path such as D:\NEXUS.
for (const folder of ['vendor', 'Local LLM', 'whisper', 'whisper-models', 'win', 'embed-models', 'asset-manifest.json']) {
  const source = path.join(portableResources, folder);
  const target = path.join(installResources, folder);
  if (fs.existsSync(source)) {
    console.log(`[deploy] Installing local AI assets: ${folder}...`);
    fs.cpSync(source, target, { recursive: true, force: true });
  }
}

const flauiSource = path.join(rootDir, 'resources', 'flaui-reader', 'publish');
if (fs.existsSync(path.join(flauiSource, 'Nexus.FlaUIReader.exe'))) {
  fs.cpSync(flauiSource, path.join(installResources, 'flaui-reader'), { recursive: true, force: true });
}

console.log('[deploy] Deployment complete! You can now launch Nus Companion with your changes.');

