// scripts/pack.js
// Packages the NEXUS codebase into production app.asar and extracts unpacked native binaries.

const fs = require('fs');
const path = require('path');
const asar = require('@electron/asar');
const { verifyCode } = require('./check-portable-code');

const rootDir = path.resolve(__dirname, '..');
const distDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'nexus-pack-'));
const stageDir = path.join(distDir, 'stage');
const asarOutput = path.join(distDir, 'app.asar');

// Refresh JS-only changes without making another multi-GB copy of model files.
// Refuse a stale runtime or unpacked sidecar and leave the selected build intact.
async function refreshCode() {
  const dist = path.join(rootDir, 'dist');
  const candidate = process.env.NEXUS_REFRESH_CANDIDATE;
  const name = candidate || fs.readFileSync(path.join(dist, 'current.txt'), 'utf8').trim();
  if (!/^nexus(?:-[a-zA-Z0-9.]+)+$/.test(name)) throw Error('Expected a versioned portable build.');
  const res = path.join(dist, name, 'resources');
  if (fs.realpathSync(res) !== res) throw Error('Unexpected portable resources path.');
  const dest = path.join(res, 'app.asar');
  const check = (ok, file) => { if (!ok) throw Error('Full rebuild required for ' + file); };
  check(asar.extractFile(dest, 'package.json').equals(fs.readFileSync(path.join(rootDir, 'package.json'))), 'package.json');
  const manifest = require('./asset-manifest.json');
  check(JSON.stringify(manifest) === JSON.stringify(JSON.parse(fs.readFileSync(path.join(res,'asset-manifest.json'),'utf8'))),'model manifest');
  for (const asset of manifest) {
    const file = path.join(res, asset.dir.replace(/^resources\//, ''), asset.name);
    check(fs.statSync(file).size === asset.bytes, file);
    const hash = require('node:crypto').createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    check(hash.digest('hex') === asset.sha, file);
  }
  const unpacked = asarOutput + '.unpacked';
  for (const rel of fs.readdirSync(unpacked, {recursive:true})) {
    const file = path.join(unpacked, rel);
    if (!fs.statSync(file).isFile()) continue;
    check(fs.readFileSync(file).equals(fs.readFileSync(path.join(dest + '.unpacked', rel))),rel);
  }
  require('./check-windows-helpers').verifyHelpers(path.join(res, 'app.asar.unpacked', 'companion', 'src'), true);
  const extension = path.join(rootDir, 'resources', 'chrome-extension');
  fs.cpSync(extension, path.join(res, 'chrome-extension'), { recursive: true });
  for (const name of fs.readdirSync(extension)) {
    check(fs.readFileSync(path.join(extension,name)).equals(fs.readFileSync(path.join(res,'chrome-extension',name))), name);
  }
  const staged = dest + '.new-' + process.pid;
  fs.copyFileSync(asarOutput, staged, fs.constants.COPYFILE_EXCL);
  fs.renameSync(staged, dest);
  verifyCode(dest);
  console.log('[pack] Updated verified code in ' + res);
}

async function pack() {
  require('./check-windows-helpers').verifyHelpers(path.join(rootDir, 'companion', 'src'));
  console.log('[pack] Initializing build...');
  fs.mkdirSync(stageDir, { recursive: true });

  // 2. Copy source directories into stage
  console.log('[pack] Staging companion/ ...');
  fs.cpSync(path.join(rootDir, 'companion'), path.join(stageDir, 'companion'), { recursive: true });

  console.log('[pack] Staging src/ ...');
  fs.cpSync(path.join(rootDir, 'src'), path.join(stageDir, 'src'), { recursive: true });

  console.log('[pack] Staging package.json ...');
  fs.copyFileSync(path.join(rootDir, 'package.json'), path.join(stageDir, 'package.json'));

  // 3. Staging production node_modules (walk runtime dependency tree so devDependencies like electron-builder are excluded)
  console.log('[pack] Staging production node_modules ...');
  const stageNodeModules = path.join(stageDir, 'node_modules');
  fs.mkdirSync(stageNodeModules, { recursive: true });

  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const rootNodeModules = path.join(rootDir, 'node_modules');
  const devOnly = new Set(['electron', '@electron', 'electron-builder', 'rcedit', '.bin']);
  const prodSet = new Set();
  const queue = Object.keys(rootPkg.dependencies || {});
  const resolvePkgDir = (name) => path.join(rootNodeModules, ...name.split('/'));
  while (queue.length) {
    const dep = queue.shift();
    if (!dep || devOnly.has(dep) || prodSet.has(dep)) continue;
    const depDir = resolvePkgDir(dep);
    if (!fs.existsSync(depDir)) continue;
    prodSet.add(dep);
    const scope = dep.startsWith('@') ? dep.split('/')[0] : null;
    if (scope) prodSet.add(scope);
    try {
      const subPkg = JSON.parse(fs.readFileSync(path.join(depDir, 'package.json'), 'utf8'));
      for (const nextDep of Object.keys(Object.assign({}, subPkg.dependencies, subPkg.optionalDependencies))) {
        if (!prodSet.has(nextDep)) queue.push(nextDep);
      }
    } catch (_) {}
  }

  for (const mod of prodSet) {
    if (mod.startsWith('@') && !mod.includes('/')) continue;
    const srcMod = resolvePkgDir(mod);
    const dstMod = path.join(stageNodeModules, ...mod.split('/'));
    if (!fs.existsSync(srcMod)) continue;
    fs.mkdirSync(path.dirname(dstMod), { recursive: true });
    fs.cpSync(srcMod, dstMod, { recursive: true, dereference: true });
  }

  // 4. Create package with unpacked directories for native DLLs / Node addons / PowerShell sidecars
  console.log('[pack] Compiling app.asar with native unpack rules...');
  const unpackPattern = '{companion/src/voice,companion/src/win,companion/src/reflex,node_modules/jszip,node_modules/onnxruntime-node,node_modules/sherpa-onnx-node,node_modules/sherpa-onnx-win-x64}';

  await asar.createPackageWithOptions(stageDir, asarOutput, {
    unpackDir: unpackPattern
  });

  verifyCode(asarOutput);
  const asarStat = fs.statSync(asarOutput);
  console.log(`[pack] Successfully created app.asar (${(asarStat.size / (1024 * 1024)).toFixed(2)} MB)`);

  // Clean staging
  console.log('[pack] Cleaning stage directory...');
  fs.rmSync(stageDir, { recursive: true, force: true });

  // Automatically assemble standalone distribution
  if (process.argv.includes('--refresh-code')) await refreshCode();
  else await require('./assemble-standalone').assemble(distDir);
  fs.rmSync(distDir, { recursive: true, force: true });

  console.log('[pack] Build finished successfully.');
}

pack().catch(err => {
  console.error('[pack] Fatal packaging error:', err);
  process.exit(1);
});

