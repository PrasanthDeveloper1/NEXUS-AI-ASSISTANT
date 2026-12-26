'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

function helperPath(env = process.env, resourcesPath = process.resourcesPath) {
  if (env.NEXUS_FLAUI_HELPER) return env.NEXUS_FLAUI_HELPER;
  const base = resourcesPath || path.resolve(__dirname, '../../../resources');
  const candidates = [
    path.join(base, 'flaui-reader', 'Nexus.FlaUIReader.exe'),
    path.resolve(__dirname, '../../../resources/flaui-reader/publish/Nexus.FlaUIReader.exe')
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function normalizeElements(result) {
  return result && result.ok && Array.isArray(result.elements)
    ? result.elements
        .filter((item) => item && !item.isPassword && item.rect)
        .map((item) => ({
          ...item,
          rect: {
            x: Number(item.rect.x) || 0,
            y: Number(item.rect.y) || 0,
            w: Number(item.rect.w != null ? item.rect.w : item.rect.width) || 0,
            h: Number(item.rect.h != null ? item.rect.h : item.rect.height) || 0
          }
        }))
        .filter((item) => item.rect.w > 1 && item.rect.h > 1)
    : null;
}

function createFlauiReader({ env = process.env, resourcesPath = process.resourcesPath, run = execFile, spawnFn = spawn, idleMs = 30000 } = {}) {
  const executable = helperPath(env, resourcesPath);
  const customRun = run !== execFile;
  let child = null;
  let buf = '';
  let reqSeq = 0;
  let idleTimer = null;
  const pending = new Map();
  const eventListeners = new Set();

  function onEvent(fn) {
    if (typeof fn !== 'function') return () => {};
    eventListeners.add(fn);
    return () => eventListeners.delete(fn);
  }

  function clearIdleTimer() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  }

  function touchIdleTimer() {
    clearIdleTimer();
    if (idleMs > 0 && pending.size === 0 && child) {
      idleTimer = setTimeout(() => { close(); }, idleMs);
      if (typeof idleTimer.unref === 'function') idleTimer.unref();
    }
  }

  function flushPendingAsNull() {
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
  }

  function close() {
    clearIdleTimer();
    const proc = child;
    child = null;
    buf = '';
    flushPendingAsNull();
    if (proc) {
      try { if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end(); } catch (_) {}
      try { if (!proc.killed) proc.kill(); } catch (_) {}
    }
  }

  function ensureDaemon() {
    if (child && !child.killed && child.exitCode === null) return child;
    if (!fs.existsSync(executable)) return null;
    buf = '';
    const proc = spawnFn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child = proc;
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!raw) continue;
        try {
          const msg = JSON.parse(raw);
          if (msg && msg.event && msg.reqId == null) {
            for (const fn of eventListeners) {
              try { fn(msg); } catch (_) {}
            }
            continue;
          }
          const id = msg && msg.reqId != null ? String(msg.reqId) : null;
          if (id && pending.has(id)) {
            const entry = pending.get(id);
            pending.delete(id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          } else if (!id && pending.size === 1) {
            const [firstId, entry] = pending.entries().next().value;
            pending.delete(firstId);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        } catch (_) {}
      }
      touchIdleTimer();
    });
    const onDead = () => {
      if (child === proc) {
        child = null;
        buf = '';
        flushPendingAsNull();
      }
    };
    proc.on('exit', onDead);
    proc.on('error', onDead);
    if (typeof proc.unref === 'function') proc.unref();
    return proc;
  }

  function request(opObj, timeoutMs = 4500) {
    if (!opObj || typeof opObj !== 'object' || !fs.existsSync(executable)) return Promise.resolve(null);
    const proc = ensureDaemon();
    if (!proc || !proc.stdin || proc.stdin.destroyed) return Promise.resolve(null);
    clearIdleTimer();
    const reqId = `r${++reqSeq}`;
    const payload = JSON.stringify(Object.assign({}, opObj, { reqId })) + '\n';
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(reqId)) {
          pending.delete(reqId);
          // Recycle a stalled UIA worker so subsequent requests never queue behind it.
          close();
          resolve(null);
        }
      }, Math.max(250, Number(timeoutMs) || 4500));
      if (typeof timer.unref === 'function') timer.unref();
      pending.set(reqId, {
        resolve: (val) => {
          touchIdleTimer();
          resolve(val);
        },
        timer
      });
      try {
        proc.stdin.write(payload);
      } catch (_) {
        pending.delete(reqId);
        clearTimeout(timer);
        close();
        resolve(null);
      }
    });
  }

  function call(args, timeoutMs = 6000) {
    if (!fs.existsSync(executable)) return Promise.resolve(null);
    return new Promise((resolve) => {
      run(executable, Array.isArray(args) ? args.map(String) : [String(args)], { windowsHide: true, timeout: timeoutMs, maxBuffer: 512 * 1024 }, (error, stdout) => {
        if (error || !stdout) return resolve(null);
        try { resolve(JSON.parse(stdout.trim())); } catch (_) { resolve(null); }
      });
    });
  }

  async function read(hwnd, timeoutMs = 2200) {
    const numHwnd = Number(hwnd);
    if (!Number.isSafeInteger(numHwnd) || numHwnd <= 0 || !fs.existsSync(executable)) return null;
    if (!customRun) {
      const res = await request({ hwnd: numHwnd }, timeoutMs);
      if (res) return normalizeElements(res);
    }
    return new Promise((resolve) => {
      run(executable, [String(hwnd)], { windowsHide: true, timeout: timeoutMs, maxBuffer: 512 * 1024 }, (error, stdout) => {
        if (error || !stdout) return resolve(null);
        try { resolve(normalizeElements(JSON.parse(stdout.trim()))); } catch (_) { resolve(null); }
      });
    });
  }

  async function act(hwnd, { action = 'invoke', automationId = null, name = null, value = null } = {}, timeoutMs = 3000) {
    const numHwnd = Number(hwnd);
    if (!Number.isSafeInteger(numHwnd) || numHwnd <= 0) return null;
    return request({ op: 'uia.act', hwnd: numHwnd, action, automationId, name, value }, timeoutMs);
  }

  process.once('exit', close);

  return {
    available: () => fs.existsSync(executable),
    call,
    request,
    read,
    act,
    onEvent,
    close
  };
}

module.exports = { createFlauiReader, helperPath };
