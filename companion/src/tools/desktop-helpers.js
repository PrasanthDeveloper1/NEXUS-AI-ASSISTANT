'use strict';

// Indexed file search and browser launch helpers.
// Keeps companion/src/hands/actions.js focused purely on UI action execution.


const HOME_FOLDERS = ['Documents', 'Desktop', 'Downloads', 'Pictures', 'Videos', 'Music'];

const BROWSERS = [
  { key: 'chrome', label: 'Chrome', exe: 'chrome.exe', process: 'chrome', match: /\bchrome\b/i },
  { key: 'firefox', label: 'Firefox', exe: 'firefox.exe', process: 'firefox', match: /\bfirefox\b/i },
  { key: 'edge', label: 'Edge', exe: 'msedge.exe', process: 'msedge', match: /\b(?:ms)?edge\b/i },
  { key: 'brave', label: 'Brave', exe: 'brave.exe', process: 'brave', match: /\bbrave\b/i },
  { key: 'opera', label: 'Opera', exe: 'opera.exe', process: 'opera', match: /\bopera\b/i },
];

const FILE_SEARCH_MAX_QUERY = 120;

function cleanFileQuery(query) {
  return String(query || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, FILE_SEARCH_MAX_QUERY);
}

function createFileSearch({index}) {
  return async function searchFiles(query, {kind,max=8,signal}={}) {
    const result=await index.search({query:cleanFileQuery(query),kind,max},signal);
    const hits=result.hits;
    if (result.scanning || result.limited) hits.partial=true;
    return hits;
  };
}

function isCdpActive(endpoint) {
  if (!endpoint) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      const u = new URL('/json/version', endpoint);
      const req = require('http').get(u.href, { timeout: 180 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    } catch (_) { resolve(false); }
  });
}

function createBrowserLaunch({ execFile, spawn, cdp }) {
  const paths = new Map();
  function appPath(exe) {
    if (paths.has(exe)) return Promise.resolve(paths.get(exe));
    const hives = ['HKCU', 'HKLM'];
    const tryHive = (i) => new Promise((resolve) => {
      if (i >= hives.length) { resolve(null); return; }
      execFile('reg.exe', ['query', hives[i] + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\' + exe, '/ve'], { windowsHide: true, timeout: 4000, encoding: 'utf8' }, (e, out) => {
        const m = /REG_SZ\s+(.+?)\s*$/m.exec(String(out || ''));
        const p = m ? m[1].trim().replace(/^"|"$/g, '') : '';
        if (p) resolve(p); else tryHive(i + 1).then(resolve);
      });
    });
    return tryHive(0).then((p) => { paths.set(exe, p); return p; });
  }
  return async function launchBrowser(browser, url, opts = {}) {
    const exe = await appPath(browser.exe);
    if (!exe) throw new Error(browser.label + ' is not installed');
    const cdpUp = cdp && cdp.endpoint ? await isCdpActive(cdp.endpoint) : false;
    const wantIsolatedCdp = Boolean(cdp && cdp.endpoint && browser.key !== 'firefox' && Number(cdp.port) > 0 && cdp.profileDir && (cdpUp || !opts.reuseExisting));
    const args = wantIsolatedCdp
      ? ['--remote-debugging-port=' + Number(cdp.port), '--user-data-dir=' + cdp.profileDir, '--no-first-run', '--no-default-browser-check', url]
      : [url];
    return new Promise((resolve, reject) => {
      let child, settled = false;
      try { child = (spawn || require('child_process').spawn)(exe, args, { detached: true, stdio: 'ignore', windowsHide: true }); }
      catch (e) { reject(new Error(String(e.message || e).slice(0, 120))); return; }
      const finish = () => {
        if (settled) return;
        settled = true;
        try { child.unref(); } catch (_) { /* gone */ }
        resolve(true);
      };
      const timer = setTimeout(finish, 250);
      child.once('spawn', () => { if (wantIsolatedCdp && typeof cdp.onLaunch === 'function') { try { cdp.onLaunch(cdp.endpoint); } catch (_) { /* CDP is optional */ } } });
      child.once('error', (e) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        reject(new Error(String(e.message || e).slice(0, 120)));
      });
    });
  };
}

function createDefaultBrowser({ execFile }) {
  let cached;
  const byText = (s) => (/firefox/i.test(s) ? BROWSERS[1] : /chrome/i.test(s) ? BROWSERS[0] : /msedge|\bedge\b/i.test(s) ? BROWSERS[2] : /brave/i.test(s) ? BROWSERS[3] : /opera/i.test(s) ? BROWSERS[4] : null);
  const query = (key, args) => new Promise((resolve) => execFile('reg.exe', ['query', key].concat(args), { windowsHide: true, timeout: 4000, encoding: 'utf8' }, (e, out) => resolve(String(out || ''))));
  return async function defaultBrowser() {
    if (cached !== undefined) return cached;
    try {
      const prog = await query('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', ['/v', 'ProgId']);
      const m = /ProgId\s+REG_SZ\s+(\S+)/.exec(prog);
      const id = m ? m[1] : '';
      cached = byText(id);
      if (!cached && id) cached = byText(await query('HKCR\\' + id + '\\shell\\open\\command', ['/ve']));
    } catch (_) { cached = null; }
    if (cached === undefined) cached = null;
    return cached;
  };
}

module.exports = {
  HOME_FOLDERS,
  BROWSERS,
  cleanFileQuery,
  FILE_SEARCH_MAX_QUERY,
  createFileSearch,
  isCdpActive,
  createBrowserLaunch,
  createDefaultBrowser
};
