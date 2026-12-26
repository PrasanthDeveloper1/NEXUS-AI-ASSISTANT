'use strict';

// Single-Instance Lock, Wake Loopback Server, Window Station Check & Off-Screen Recovery.
// Extracted from src/main-companion.js into src/core/.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');

function dataDirFromArgv(argv = process.argv, env = process.env, testBuild = {}) {
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg.startsWith('--data-dir=')) return arg.slice('--data-dir='.length);
    if (arg === '--data-dir' && argv[i + 1]) return argv[i + 1];
  }
  if (env.NEXUS_DATA_DIR || env.NUS_COMPANION_DATA_DIR) return env.NEXUS_DATA_DIR || env.NUS_COMPANION_DATA_DIR;
  return testBuild.dataDir || null;
}

function ensureOnScreenBounds(win, screen, defaultW = 1100, defaultH = 720, bootLog = () => {}) {
  if (!win || win.isDestroyed()) return;
  try {
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    const fallbackArea = (primary && (primary.workArea || primary.bounds)) || { x: 0, y: 0, width: 1280, height: 800 };
    const b = win.getBounds();
    const intersects = displays.some((d) => {
      const a = d.workArea || d.bounds;
      if (!a) return false;
      const overlapW = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x);
      const overlapH = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y);
      return overlapW >= 120 && overlapH >= 120;
    });
    if (!intersects || b.width < 400 || b.height < 300) {
      const width = Math.min(Math.max(800, defaultW), Math.max(800, fallbackArea.width - 48));
      const height = Math.min(Math.max(560, defaultH), Math.max(560, fallbackArea.height - 48));
      const x = fallbackArea.x + Math.max(0, Math.round((fallbackArea.width - width) / 2));
      const y = fallbackArea.y + Math.max(0, Math.round((fallbackArea.height - height) / 2));
      bootLog('adjusting off-screen/degenerate bounds:', JSON.stringify(b), '->', JSON.stringify({ x, y, width, height }));
      win.setBounds({ x, y, width, height });
    }
  } catch (_) {}
}

function createInstanceManager({ app, screen, userDataPath, bootLog = () => {}, bringToFront }) {
  const instanceFile = path.join(userDataPath, 'instance.json');
  let wakeServer = null;
  let wakePort = null;
  let wakeToken = null;
  let currentDesktopName = '';

  function resolveDesktopName() {
    if (process.platform !== 'win32') return Promise.resolve('default');
    if (currentDesktopName) return Promise.resolve(currentDesktopName);
    const ps = [
      '$c = @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'using System.Text;',
      'public static class NusDesk {',
      '  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
      '  [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint id);',
      '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformationW(IntPtr h, int idx, StringBuilder buf, int bytes, out int need);',
      '  public static string Name() {',
      '    StringBuilder sb = new StringBuilder(256);',
      '    int need = 0;',
      '    if (GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), 2, sb, 512, out need)) return sb.ToString();',
      '    return "";',
      '  }',
      '}',
      '"@',
      'Add-Type -TypeDefinition $c',
      '[Console]::Out.Write([NusDesk]::Name())'
    ].join('\n');
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        windowsHide: true,
        timeout: 2500
      }, (err, stdout) => {
        const name = !err ? String(stdout || '').trim() : '';
        if (name) currentDesktopName = name;
        resolve(name);
      });
    });
  }

  function writeInstanceMetadata() {
    if (!wakePort || !wakeToken) return;
    try {
      fs.mkdirSync(userDataPath, { recursive: true });
      fs.writeFileSync(instanceFile, JSON.stringify({
        pid: process.pid,
        port: wakePort,
        token: wakeToken,
        desktop: currentDesktopName || ''
      }), 'utf8');
    } catch (_) {}
  }

  function startWakeServer() {
    if (wakeServer) return;
    try {
      wakeToken = crypto.randomBytes(16).toString('hex');
      wakeServer = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/wake') {
          const hdr = req.headers['x-nexus-token'];
          if (hdr !== wakeToken) { res.writeHead(403); res.end('forbidden'); return; }
          Promise.all([bringToFront('loopback-wake'), resolveDesktopName().catch(() => '')]).then(([shown, desk]) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, shown, pid: process.pid, desktop: desk || currentDesktopName || '' }));
          }).catch(() => {
            res.writeHead(500);
            res.end(JSON.stringify({ ok: false, shown: false, pid: process.pid }));
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      wakeServer.on('error', () => {});
      wakeServer.listen(0, '127.0.0.1', () => {
        try {
          const addr = wakeServer.address();
          if (addr && addr.port) {
            wakePort = addr.port;
            writeInstanceMetadata();
            resolveDesktopName().then(() => writeInstanceMetadata()).catch(() => {});
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  function stopWakeServer() {
    try { wakeServer?.close?.(); } catch (_) {}
    wakeServer = null;
    try {
      if (fs.existsSync(instanceFile)) {
        const info = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
        if (info && info.pid === process.pid) fs.unlinkSync(instanceFile);
      }
    } catch (_) {}
  }

  function requestWakeHttp(info) {
    return new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port: Number(info.port),
        path: '/wake',
        method: 'POST',
        headers: { 'x-nexus-token': String(info.token), 'Content-Length': 0 },
        timeout: 5500
      }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            resolve({
              httpOk: res.statusCode === 200 && Boolean(parsed?.ok),
              shown: Boolean(parsed?.shown),
              pid: parsed?.pid || info.pid,
              ownerDesktop: String(parsed?.desktop || info.desktop || '')
            });
          } catch (_) {
            resolve({ httpOk: false, shown: false, pid: info.pid, ownerDesktop: String(info.desktop || '') });
          }
        });
      });
      req.on('error', () => resolve({ httpOk: false, shown: false, pid: info.pid, ownerDesktop: String(info.desktop || '') }));
      req.on('timeout', () => { req.destroy(); resolve({ httpOk: false, shown: false, pid: info.pid, ownerDesktop: String(info.desktop || '') }); });
      req.end();
    });
  }

  async function tryWakeExistingInstance() {
    let info = null;
    try {
      if (fs.existsSync(instanceFile)) info = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
    } catch (_) { info = null; }
    if (!info || !info.port || !info.token) return { ok: false, pid: info?.pid || null };
    const [wakeRes, callerDesktop] = await Promise.all([
      requestWakeHttp(info),
      resolveDesktopName().catch(() => '')
    ]);
    const ownerDesktop = wakeRes.ownerDesktop || String(info.desktop || '');
    if (ownerDesktop && callerDesktop && ownerDesktop.toLowerCase() !== callerDesktop.toLowerCase()) {
      bootLog('Desktop mismatch with existing lock holder:', 'owner=' + ownerDesktop, 'caller=' + callerDesktop, 'pid=' + wakeRes.pid);
      return { ok: false, desktopMismatch: true, pid: wakeRes.pid, ownerDesktop, callerDesktop };
    }
    return {
      ok: Boolean(wakeRes.httpOk && wakeRes.shown),
      pid: wakeRes.pid
    };
  }

  function recoverStaleLockAndAcquire(knownPid) {
    if (process.platform !== 'win32') return false;
    bootLog('Unresponsive background lock detected; restarting stale NEXUS instance...');
    try {
      if (knownPid && Number.isInteger(Number(knownPid)) && Number(knownPid) !== process.pid) {
        execFileSync('taskkill', ['/F', '/PID', String(knownPid), '/T'], { stdio: 'ignore', windowsHide: true });
      } else {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `Get-Process -Name 'NEXUS','Nus Companion','llama-server' -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne ${process.pid} -and (-not $_.Path -or $_.Path -like (Split-Path $env:NEXUS_EXE -Parent) + '*') } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }`
        ], { encoding: 'utf8', windowsHide: true, timeout: 4000, env: Object.assign({}, process.env, { NEXUS_EXE: process.execPath }) });
      }
    } catch (_) {}
    try { fs.rmSync(path.join(userDataPath, 'lockfile'), { force: true }); } catch (_) {}
    try {
      for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
        fs.rmSync(path.join(userDataPath, f), { force: true });
      }
    } catch (_) {}
    try { fs.rmSync(instanceFile, { force: true }); } catch (_) {}
    try { execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep -Milliseconds 300'], { stdio: 'ignore', windowsHide: true, timeout: 1500 }); } catch (_) {}
    try {
      const cleanEnv = { ...process.env };
      delete cleanEnv.ELECTRON_RUN_AS_NODE;
      const child = spawn(process.execPath, process.argv.slice(1), {
        env: cleanEnv,
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
      return true;
    } catch (_) { return false; }
  }

  function acquireOrExit() {
    app.on('second-instance', () => { bringToFront('second-instance'); });
    const hasLock = app.requestSingleInstanceLock();
    bootLog('requestSingleInstanceLock:', hasLock);
    if (hasLock) return true;
    const isSilent = process.argv.includes('--silent') || process.argv.includes('--background') || process.argv.includes('--smoke');
    if (isSilent) {
      bootLog('Another instance holds the lock (silent launch). Quitting.');
      app.quit();
      return false;
    }
    bootLog('Another instance holds the lock; checking wake endpoint...');
    tryWakeExistingInstance().then((res) => {
      if (res && res.ok) {
        bootLog('Woke existing instance cleanly (pid ' + res.pid + '). Exiting second process.');
        app.exit(0);
        return;
      }
      const restarted = recoverStaleLockAndAcquire(res?.pid);
      bootLog('Stale lock recovery respawned=', restarted);
      app.exit(0);
    });
    return false;
  }

  return {
    acquireOrExit,
    startWakeServer,
    stopWakeServer,
    getDesktopName: () => currentDesktopName || 'unknown',
    ensureOnScreenBounds: (win, w, h) => ensureOnScreenBounds(win, screen, w, h, bootLog)
  };
}

module.exports = { dataDirFromArgv, ensureOnScreenBounds, createInstanceManager };
