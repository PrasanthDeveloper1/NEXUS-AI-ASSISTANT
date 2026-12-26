// scripts/assemble-standalone.js
// Portable Windows distribution. Optional FlaUI requires .NET Desktop 8.

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const standaloneDir = process.env.NEXUS_BUILD_OUTPUT ? path.resolve(process.env.NEXUS_BUILD_OUTPUT) : path.join(distDir, 'nexus-' + Date.now());
const standaloneResources = path.join(standaloneDir, 'resources');

async function assemble(workDir = distDir) {
  if (fs.existsSync(standaloneDir) && fs.readdirSync(standaloneDir).length) throw new Error('Choose a new, empty NEXUS_BUILD_OUTPUT directory.');
  const manifest = require('./asset-manifest.json');
  console.log('[standalone] Assembling self-contained NEXUS application...');
  
  // 1. Ensure dist/app.asar exists
  const asarPath = path.join(workDir, 'app.asar');
  if (!fs.existsSync(asarPath)) {
    console.log('[standalone] app.asar not found. Running pack first...');
    require('./pack.js');
    return;
  }

  if (!fs.existsSync(standaloneDir)) {
    fs.mkdirSync(standaloneDir, { recursive: true });
  }

  // 2. Locate base runtime source (always prefer local node_modules/electron/dist so upgrades apply cleanly)
  const candidateTemplates = [path.join(rootDir, 'node_modules', 'electron', 'dist')];

  let runtimeSource = candidateTemplates.find(p => fs.existsSync(p));
  if (!runtimeSource) {
    throw new Error('No Electron runtime source found.');
  }

  console.log(`[standalone] Copying runtime files from: ${runtimeSource}`);
  const runtimeFiles = fs.readdirSync(runtimeSource);

  for (const item of runtimeFiles) {
    if (item === 'resources' || item.startsWith('Uninstall') || item === 'version') continue;
    const src = path.join(runtimeSource, item);
    const destName = (item === 'electron.exe' || item === 'Nus Companion.exe') ? 'NEXUS.exe' : item;
    const dst = path.join(standaloneDir, destName);
    fs.cpSync(src, dst, { recursive: true, force: true });
  }

  // 3. Assemble resources directory
  if (!fs.existsSync(standaloneResources)) {
    fs.mkdirSync(standaloneResources, { recursive: true });
  }

  // 3a. Copy app.asar
  console.log('[standalone] Installing app.asar...');
  fs.copyFileSync(asarPath, path.join(standaloneResources, 'app.asar'));

  // 3b. Copy app.asar.unpacked
  const unpackedPath = path.join(workDir, 'app.asar.unpacked');
  if (fs.existsSync(unpackedPath)) {
    console.log('[standalone] Syncing app.asar.unpacked...');
    fs.cpSync(unpackedPath, path.join(standaloneResources, 'app.asar.unpacked'), { recursive: true });
  }

  // 3c. Copy native dependencies from workspace resources
  const nativeFolders = ['whisper', 'embed-models', 'win', 'chrome-extension'];
  for (const folder of nativeFolders) {
    const srcFolder = path.join(rootDir, 'resources', folder);
    const dstFolder = path.join(standaloneResources, folder);
    if (fs.existsSync(srcFolder)) {
      console.log(`[standalone] Copying native asset folder: ${folder}...`);
      fs.cpSync(srcFolder, dstFolder, { recursive: true });
    }
  }

  for (const src of ['win/probe.ps1', 'win/ocr.ps1', 'reflex/hands.ps1', 'reflex/desktop.ps1']) {
    fs.copyFileSync(path.join(rootDir, 'companion', 'src', src), path.join(standaloneResources, 'win', path.basename(src)));
  }
  require('./check-windows-helpers').verifyHelpers(path.join(standaloneResources, 'app.asar.unpacked', 'companion', 'src'), true);
  // FlaUI's framework-dependent UI Automation fallback is a native helper,
  // so it lives beside app.asar instead of inside the archive.
  const flauiPublish = path.join(rootDir, 'resources', 'flaui-reader', 'publish');
  if (fs.existsSync(path.join(flauiPublish, 'Nexus.FlaUIReader.exe'))) {
    fs.cpSync(flauiPublish, path.join(standaloneResources, 'flaui-reader'), { recursive: true, force: true });
  }

  // Copy embedded C++ CUDA inference engine (vendor/llama)
  const vendorLlama = path.join(rootDir, 'vendor', 'llama');
  const dstLlama = path.join(standaloneResources, 'vendor', 'llama');
  if (fs.existsSync(vendorLlama)) {
    console.log('[standalone] Copying embedded CUDA inference engine: vendor/llama...');
    fs.cpSync(vendorLlama, dstLlama, { recursive: true });
  }

  for (const asset of manifest) {
    const source = path.join(rootDir, asset.dir, asset.name);
    const dest = path.join(standaloneResources, asset.dir.replace(/^resources\//, ''), asset.name);
    if (fs.statSync(source).size !== asset.bytes) throw new Error('Unexpected size for ' + asset.name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
    const hash = require('crypto').createHash('sha256');
    for await (const chunk of fs.createReadStream(dest)) hash.update(chunk);
    if (hash.digest('hex') !== asset.sha) throw new Error('Wrong SHA-256 for ' + asset.name);
    console.log('[standalone] Verified ' + asset.name);
  }
  fs.writeFileSync(path.join(standaloneResources, 'asset-manifest.json'), JSON.stringify(manifest, null, 2));

  const elevateExe = path.join(rootDir, 'resources', 'elevate.exe');
  if (fs.existsSync(elevateExe)) {
    fs.copyFileSync(elevateExe, path.join(standaloneResources, 'elevate.exe'));
  }

  // 4. Update PE binary metadata (Author/Publisher/Owner: Prasanth, Product: NEXUS, Icon: Arc Reactor)
  try {
    const { rcedit } = require('rcedit');
    const exePath = path.join(standaloneDir, 'NEXUS.exe');
    const icoPath = path.join(rootDir, 'resources', 'nexus.ico');
    if (fs.existsSync(exePath)) {
      const appVersion = (() => { try { return JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version || '0.2.0'; } catch { return '0.2.0'; } })();
      console.log(`[standalone] Stamping PE metadata (Company: Prasanth, Copyright: Copyright 2026 Prasanth, Product: NEXUS v${appVersion})...`);
      await rcedit(exePath, {
        icon: fs.existsSync(icoPath) ? icoPath : undefined,
        'file-version': appVersion,
        'product-version': appVersion,
        'version-string': {
          CompanyName: 'Prasanth',
          LegalCopyright: 'Copyright 2026 Prasanth',
          ProductName: 'NEXUS',
          FileDescription: 'NEXUS',
          InternalName: 'NEXUS',
          OriginalFilename: 'NEXUS.exe'
        }
      });
    }
  } catch (peErr) {
    console.warn('[standalone] Warning: Could not update PE version info:', peErr.message);
  }

  require('./check-portable-code').verifyCode(path.join(standaloneResources, 'app.asar'));
  const folder = path.basename(standaloneDir);
  if (path.dirname(standaloneDir) === distDir && /^nexus(?:-[a-zA-Z0-9.]+)*$/.test(folder)) {
    const marker = path.join(distDir, 'current.txt');
    const tmp = marker + '.' + process.pid;
    fs.writeFileSync(tmp, folder, { flag: 'wx' });
    fs.renameSync(tmp, marker);
  }
  console.log('\n[standalone] Build Complete!');
  console.log(`[standalone] Portable standalone application is ready at:\n   ${standaloneDir}`);
  console.log(`[standalone] Main executable: ${path.join(standaloneDir, 'NEXUS.exe')}`);
}

module.exports = { assemble };

if (require.main === module) {
  assemble().catch(err => {
    console.error('[standalone] Assembly error:', err);
    process.exit(1);
  });
}
