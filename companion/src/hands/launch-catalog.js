'use strict';
const {buildCatalog} = require('../reflex/catalog');
// Independent Windows query if the shared UI probe is busy or unavailable.
function readStartMenu() {
  return new Promise(resolve => {
    require('node:child_process').execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'
    ], { windowsHide: true, timeout: 20000 }, (err, data) => {
      if (err) return resolve([]);
      try {
        resolve(buildCatalog([].concat(JSON.parse(data)).map(a => ({name:a.Name, appId:a.AppID}))));
      } catch { resolve([]); }
    });
  });
}

function createCatalogCache(scan, fallback = readStartMenu) {
  let list = [], pending, updated = 0;
  function refresh() {
    if (!pending) pending = (async () => {
      let rows;
      try { rows = await scan(); } catch {}
      if (!rows?.length) rows = await fallback();
      if (rows?.length) { list = rows; updated = Date.now(); }
      return list;
    })().finally(() => { pending = null; });
    return pending;
  }
  return {
    peek: () => list,
    ready: () => list.length && Date.now() - updated < 60000 ? Promise.resolve(list) : refresh()
  };
}

module.exports = { createCatalogCache, readStartMenu };
