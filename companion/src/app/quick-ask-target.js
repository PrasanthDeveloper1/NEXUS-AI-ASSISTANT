'use strict';

const { isExplorerFolderWindow, isShellWindow } = require('../hands/desktop-probe');

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_USED_IDS = 32;

function isValidCaptureId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

function invalidTarget(reason, captureId = null) {
  return {
    invalid: true,
    reason,
    captureId: captureId ?? null,
    id: null,
    fg: null,
    folder: null,
    isExplorer: false,
    isShell: false
  };
}

function createQuickAskTargets({
  getForeground,
  resolveExplorerFolder,
  now = () => Date.now(),
  ttlMs = DEFAULT_TTL_MS
} = {}) {
  let seq = 0;
  let active = null;       // single current open capture: { id, source, createdAt, promise, restoreHwnd }
  let restoreHwnd = 0;     // single-use hwnd to restore when Quick Ask closes
  let assistLock = false;
  const usedIds = new Set();

  function markUsed(id) {
    usedIds.add(id);
    while (usedIds.size > MAX_USED_IDS) {
      usedIds.delete(usedIds.values().next().value);
    }
  }

  function isExpired(rec) {
    return !rec || (now() - rec.createdAt) > ttlMs;
  }

  function beginCapture(source = 'open') {
    const id = ++seq;
    const createdAt = now();
    const promise = (async () => {
      let fg = null;
      try { fg = await getForeground(); } catch { fg = null; }
      const hasHwnd = Number.isSafeInteger(Number(fg?.hwnd)) && Number(fg?.hwnd) > 0;
      const shell = hasHwnd && isShellWindow(fg);
      const explorer = hasHwnd && !shell && isExplorerFolderWindow(fg);
      let folder = null;
      if (explorer && typeof resolveExplorerFolder === 'function') {
        try {
          const out = await resolveExplorerFolder(Number(fg.hwnd));
          if (typeof out === 'string' && out.trim()) folder = out.trim();
        } catch {
          folder = null;
        }
      }
      const snap = {
        id,
        source,
        capturedAt: createdAt,
        fg: hasHwnd ? { ...fg, hwnd: Number(fg.hwnd) } : null,
        folder,
        isExplorer: explorer,
        isShell: shell
      };
      // Only update restoreHwnd if this capture is still the latest active one and is not a shell/taskbar window.
      if (active && active.id === id) {
        active.restoreHwnd = hasHwnd && !shell ? Number(fg.hwnd) : 0;
        restoreHwnd = active.restoreHwnd;
      }
      return snap;
    })();
    const rec = { id, source, createdAt, promise, restoreHwnd: 0 };
    // Immediately invalidate any previous capture so an old ID can never remain selectable.
    active = rec;
    restoreHwnd = 0;
    return rec;
  }

  function getOrBeginForOpen(source = 'click', maxAgeMs = 1500) {
    if (active && active.source === 'focus' && !isExpired(active) && now() - active.createdAt <= maxAgeMs) {
      return active;
    }
    return beginCapture(source);
  }

  async function takeForSubmit(captureId, source = 'typed') {
    if (captureId === undefined || captureId === null) {
      if (source === 'typed') return invalidTarget('missing', captureId);
      return null; // Non-typed callers (e.g. voice) never consume a Quick Ask capture.
    }
    if (!isValidCaptureId(captureId)) {
      return invalidTarget('invalid', captureId);
    }
    if (usedIds.has(captureId)) {
      return invalidTarget('reused', captureId);
    }
    if (!active || active.id !== captureId) {
      return invalidTarget(captureId <= seq ? 'stale' : 'unknown', captureId);
    }
    if (isExpired(active)) {
      const expired = active;
      active = null;
      if (restoreHwnd === expired.restoreHwnd) restoreHwnd = 0;
      markUsed(expired.id);
      return invalidTarget('expired', captureId);
    }
    // Consume synchronously before awaiting so duplicate/concurrent submits cannot both win.
    const rec = active;
    active = null;
    markUsed(rec.id);
    const snap = await rec.promise;
    if (snap?.fg?.hwnd && !snap.isShell) restoreHwnd = Number(snap.fg.hwnd);
    return snap;
  }

  function clear(captureId) {
    if (!isValidCaptureId(captureId)) return;
    if (active && active.id === captureId) {
      active = null;
    }
  }

  function takeRestoreHwnd() {
    const h = restoreHwnd || active?.restoreHwnd || 0;
    restoreHwnd = 0;
    return h;
  }

  function peekRestoreHwnd() {
    return restoreHwnd || active?.restoreHwnd || 0;
  }

  return {
    beginCapture,
    getOrBeginForOpen,
    takeForSubmit,
    clear,
    takeRestoreHwnd,
    peekRestoreHwnd,
    setAssistLock: (v) => { assistLock = Boolean(v); },
    isAssistLocked: () => assistLock,
    activeId: () => (active ? active.id : null)
  };
}

module.exports = { createQuickAskTargets, invalidTarget, isValidCaptureId, DEFAULT_TTL_MS };
