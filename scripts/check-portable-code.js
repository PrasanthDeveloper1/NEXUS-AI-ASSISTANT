'use strict';

// Compare actual bytes, including the files Electron loads outside the archive.
// Run "node scripts/check-portable-code.js" to check the active portable build.
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const project = path.resolve(__dirname, '..');

function activeArchive(root = project) {
  const dist = path.join(root, 'dist');
  const name = fs.readFileSync(path.join(dist, 'current.txt'), 'utf8').trim();
  if (!/^nexus(?:-[a-zA-Z0-9.]+)*$/.test(name)) throw Error('Invalid portable build selection');
  const build = path.join(dist, name);
  if (!fs.statSync(path.join(build, 'NEXUS.exe')).isFile()) throw Error('Missing portable executable');
  return path.join(build, 'resources', 'app.asar');
}

function verifyCode(archive, root = project) {
  const expected = new Set(['package.json']);
  for (const folder of ['src', 'companion']) {
    const base = path.join(root, folder);
    for (const name of fs.readdirSync(base, {recursive:true})) {
      if (fs.statSync(path.join(base, name)).isFile()) expected.add(path.join(folder, name));
    }
  }
  // A code refresh replaces an archive at the same path. Do not reuse its old header.
  asar.uncache(archive);
  const entries = new Set(asar.listPackage(archive).map(name => name.replace(/^[/\\]/,'')));
  const issues = [];
  for (const rel of expected) {
    if (!entries.has(rel)) { issues.push('Missing ' + rel); continue; }
    const source = fs.readFileSync(path.join(root, rel));
    if (!asar.extractFile(archive, rel).equals(source)) issues.push('Changed ' + rel);
  }
  for (const rel of entries) {
    if (!/^(src|companion)[/\\]/.test(rel) || expected.has(rel)) continue;
    if (!asar.statFile(archive, rel).files) issues.push('Unexpected ' + rel);
  }
  if (issues.length) throw Error('Portable code differs from source\n' + issues.join('\n'));
  console.log('[verify] ' + expected.size + ' files match in ' + archive);
  return expected.size;
}

module.exports = {activeArchive, verifyCode};
if (require.main === module) {
  try { verifyCode(activeArchive()); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
