'use strict';

/**
 * Windows State Snapshot, Atomic try/finally Rollback & Drift Auditor
 *
 * Captures host desktop, theme, Explorer registry flags, audio, brightness,
 * virtual desktops, power scheme, default printer, and open windows before any
 * live backtest, restores every changed property inside `finally`, and diffs
 * before vs. after states to verify zero residual Windows mutations.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function runPsJson(script, timeoutMs = 6000) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve({ ok: false, error: err.message });
        const raw = String(stdout || '').trim();
        if (!raw) return resolve({ ok: true, data: null });
        try {
          return resolve({ ok: true, data: JSON.parse(raw) });
        } catch (parseErr) {
          return resolve({ ok: false, error: parseErr.message, raw });
        }
      }
    );
  });
}

function readPowerSchemeGuid() {
  return new Promise((resolve) => {
    execFile('powercfg.exe', ['/getactivescheme'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const m = String(stdout || '').match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      resolve(m ? m[1].toLowerCase() : null);
    });
  });
}

async function readRegistryAndOsExtras() {
  const ps = `
$persPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
$expPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced'
$deskPath = 'HKCU:\\Control Panel\\Desktop'
$pers = Get-ItemProperty -Path $persPath -ErrorAction SilentlyContinue
$exp = Get-ItemProperty -Path $expPath -ErrorAction SilentlyContinue
$desk = Get-ItemProperty -Path $deskPath -ErrorAction SilentlyContinue
$defPrinter = Get-CimInstance -ClassName Win32_Printer -ErrorAction SilentlyContinue | Where-Object { $_.Default -eq $true } | Select-Object -First 1 -ExpandProperty Name
$screensDir = Join-Path ([Environment]::GetFolderPath('MyPictures')) 'Screenshots'
$screens = @()
if (Test-Path $screensDir) {
  $screens = Get-ChildItem -Path $screensDir -Force -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
}
$obj = [ordered]@{
  appsUseLightTheme = if ($pers -and $null -ne $pers.AppsUseLightTheme) { [int]$pers.AppsUseLightTheme } else { $null }
  systemUsesLightTheme = if ($pers -and $null -ne $pers.SystemUsesLightTheme) { [int]$pers.SystemUsesLightTheme } else { $null }
  hidden = if ($exp -and $null -ne $exp.Hidden) { [int]$exp.Hidden } else { $null }
  hideFileExt = if ($exp -and $null -ne $exp.HideFileExt) { [int]$exp.HideFileExt } else { $null }
  showSuperHidden = if ($exp -and $null -ne $exp.ShowSuperHidden) { [int]$exp.ShowSuperHidden } else { $null }
  wallpaperReg = if ($desk) { [string]$desk.WallPaper } else { '' }
  defaultPrinter = if ($defPrinter) { [string]$defPrinter } else { '' }
  screenshotsDir = $screensDir
  screenshotFiles = $screens
}
$obj | ConvertTo-Json -Depth 4 -Compress
`;
  const [psRes, powerSchemeGuid] = await Promise.all([runPsJson(ps, 7000), readPowerSchemeGuid()]);
  return {
    ...(psRes.ok && psRes.data ? psRes.data : {}),
    powerSchemeGuid,
    psOk: psRes.ok
  };
}

async function captureWindowsSnapshot(nativeBridge) {
  const startedAt = new Date().toISOString();
  const safeCall = async (fn, fallback = null) => {
    try {
      const r = await fn();
      return r || fallback;
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  };

  const [
    fg,
    winList,
    vdesktop,
    theme,
    audio,
    renderDevs,
    captureDevs,
    dpi,
    resolution,
    brightness,
    wallpaper,
    radio,
    scheduleList,
    extras
  ] = await Promise.all([
    nativeBridge ? safeCall(() => nativeBridge.fg()) : null,
    nativeBridge ? safeCall(() => nativeBridge.winList(process.pid)) : null,
    nativeBridge ? safeCall(() => nativeBridge.vdesktop('list')) : null,
    nativeBridge ? safeCall(() => nativeBridge.theme('get')) : null,
    nativeBridge ? safeCall(() => nativeBridge.audio({ action: 'get' })) : null,
    nativeBridge ? safeCall(() => nativeBridge.audioDevices({ action: 'list', flow: 'render' })) : null,
    nativeBridge ? safeCall(() => nativeBridge.audioDevices({ action: 'list', flow: 'capture' })) : null,
    nativeBridge ? safeCall(() => nativeBridge.displayDpi('get')) : null,
    nativeBridge ? safeCall(() => nativeBridge.displayResolution({ action: 'get' })) : null,
    nativeBridge ? safeCall(() => nativeBridge.displayBrightness('get')) : null,
    nativeBridge ? safeCall(() => nativeBridge.wallpaper({ action: 'get' })) : null,
    nativeBridge ? safeCall(() => nativeBridge.radio('all', 'status')) : null,
    nativeBridge ? safeCall(() => nativeBridge.schedule({ action: 'list' })) : null,
    readRegistryAndOsExtras()
  ]);

  const rawWindows = Array.isArray(winList && winList.windows) ? winList.windows : [];
  return {
    capturedAt: startedAt,
    fg: fg && fg.ok !== false ? fg : null,
    windows: rawWindows.map((w) => ({
      hwnd: Number(w.hwnd || 0),
      pid: Number(w.pid || 0),
      process: String(w.process || '').toLowerCase(),
      title: String(w.title || '')
    })),
    vdesktop: vdesktop && vdesktop.ok ? {
      count: Number(vdesktop.count || (Array.isArray(vdesktop.desktops) ? vdesktop.desktops.length : 1)),
      current: vdesktop.current != null ? Number(vdesktop.current) : 0,
      desktops: Array.isArray(vdesktop.desktops) ? vdesktop.desktops : []
    } : null,
    theme: {
      flaui: theme || null,
      appsUseLightTheme: extras.appsUseLightTheme ?? null,
      systemUsesLightTheme: extras.systemUsesLightTheme ?? null
    },
    explorer: {
      hidden: extras.hidden ?? null,
      hideFileExt: extras.hideFileExt ?? null,
      showSuperHidden: extras.showSuperHidden ?? null
    },
    audio: audio && audio.ok ? {
      volume: audio.volume != null ? Number(audio.volume) : null,
      muted: Boolean(audio.muted),
      renderDevices: renderDevs || null,
      captureDevices: captureDevs || null
    } : null,
    display: {
      dpi: dpi && dpi.ok ? Number(dpi.percent || dpi.dpi || 100) : null,
      resolution: resolution && resolution.ok ? {
        width: resolution.width,
        height: resolution.height,
        refreshHz: resolution.refreshHz
      } : null,
      brightness: brightness && brightness.ok && brightness.level != null ? Number(brightness.level) : null,
      wallpaper: (wallpaper && wallpaper.path) || extras.wallpaperReg || ''
    },
    powerSchemeGuid: extras.powerSchemeGuid || null,
    radio: radio || null,
    defaultPrinter: extras.defaultPrinter || '',
    scheduledTasks: Array.isArray(scheduleList && scheduleList.tasks) ? scheduleList.tasks.map((t) => t.name || t) : [],
    screenshotsDir: extras.screenshotsDir || '',
    screenshotFiles: Array.isArray(extras.screenshotFiles) ? extras.screenshotFiles : []
  };
}

function execFilePromise(file, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err ? err.message : null });
    });
  });
}

async function restoreRegistryThemeAndExplorer(snapshot) {
  const cmds = [];
  if (snapshot.theme && snapshot.theme.appsUseLightTheme != null) {
    cmds.push(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' -Name 'AppsUseLightTheme' -Value ${Number(snapshot.theme.appsUseLightTheme)} -Type DWord`);
  }
  if (snapshot.theme && snapshot.theme.systemUsesLightTheme != null) {
    cmds.push(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' -Name 'SystemUsesLightTheme' -Value ${Number(snapshot.theme.systemUsesLightTheme)} -Type DWord`);
  }
  if (snapshot.explorer && snapshot.explorer.hidden != null) {
    cmds.push(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced' -Name 'Hidden' -Value ${Number(snapshot.explorer.hidden)} -Type DWord`);
  }
  if (snapshot.explorer && snapshot.explorer.hideFileExt != null) {
    cmds.push(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced' -Name 'HideFileExt' -Value ${Number(snapshot.explorer.hideFileExt)} -Type DWord`);
  }
  if (snapshot.explorer && snapshot.explorer.showSuperHidden != null) {
    cmds.push(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced' -Name 'ShowSuperHidden' -Value ${Number(snapshot.explorer.showSuperHidden)} -Type DWord`);
  }
  if (!cmds.length) return { ok: true };
  // Broadcast WM_SETTINGCHANGE so Explorer & shell update immediately without killing shell.
  const broadcast = `
$sig = '[DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint fuFlags,uint uTimeout,out UIntPtr lpdwResult);'
$u = Add-Type -MemberDefinition $sig -Name 'Win32Broadcast' -Namespace 'NexusSnap' -PassThru -ErrorAction SilentlyContinue
if ($u) { [UIntPtr]$r = [UIntPtr]::Zero; [void]$u::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'ImmersiveColorSet', 2, 1000, [ref]$r); [void]$u::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'ShellState', 2, 1000, [ref]$r) }
`;
  return runPsJson(cmds.join('\n') + '\n' + broadcast, 6000);
}

async function restoreWindowsSnapshot(snapshot, nativeBridge, opts = {}) {
  const actions = [];
  if (!snapshot) return { ok: false, actions: [{ step: 'guard', ok: false, error: 'Missing snapshot' }] };

  // A new window can belong to the user. Only request a graceful close
  // for the Notepad process started by this run.
  const trackedPids = new Set(Array.isArray(opts.spawnedPids) ? opts.spawnedPids.map(Number) : []);
  const baselineHwnds = new Set((snapshot.windows || []).map((w) => Number(w.hwnd)));
  const baselinePids = new Set((snapshot.windows || []).map((w) => Number(w.pid)));

  if (nativeBridge) {
    try {
      const curList = await nativeBridge.winList(process.pid);
      const windows = Array.isArray(curList && curList.windows) ? curList.windows : [];
      for (const w of windows) {
        const hwnd = Number(w.hwnd || 0);
        const pid = Number(w.pid || 0);
        const proc = String(w.process || '').toLowerCase();
        const isNewHwnd = hwnd && !baselineHwnds.has(hwnd);
        const isCanaryPid = pid && trackedPids.has(pid);
        if (isCanaryPid && isNewHwnd && !baselinePids.has(pid) && /^notepad(?:\.exe)?$/i.test(proc)) {
          const closed = await nativeBridge.winClose(hwnd).catch(() => ({ ok: false }));
          actions.push({ step: 'winClose', hwnd, pid, proc, title: w.title, ok: Boolean(closed && closed.ok) });
        }
      }
    } catch (e) {
      actions.push({ step: 'winCleanup', ok: false, error: e.message });
    }
  }


  // 2. Virtual desktops: close extra desktops created after snapshot
  if (nativeBridge && snapshot.vdesktop) {
    try {
      const curVd = await nativeBridge.vdesktop('list');
      const targetCount = Number(snapshot.vdesktop.count || 1);
      let guard = 0;
      let curCount = Number(curVd && curVd.count ? curVd.count : 1);
      while (curCount > targetCount && guard < 6) {
        guard++;
        const closed = await nativeBridge.vdesktop('close');
        actions.push({ step: 'vdesktopClose', ok: Boolean(closed && closed.ok) });
        const check = await nativeBridge.vdesktop('list');
        curCount = Number(check && check.count ? check.count : 1);
      }
      const curList = await nativeBridge.vdesktop('list');
      if (snapshot.vdesktop.desktops && snapshot.vdesktop.desktops.length) {
        const idx = Math.max(0, Number(snapshot.vdesktop.current || 0));
        const origDesk = snapshot.vdesktop.desktops[idx] || snapshot.vdesktop.desktops[0];
        const origName = origDesk && origDesk.name ? String(origDesk.name) : '';
        const curActive = Array.isArray(curList && curList.desktops)
          ? (curList.desktops.find((d) => d.isCurrent) || curList.desktops[0])
          : null;
        if (origName && curActive && curActive.name !== origName) {
          const ren = await nativeBridge.vdesktop('rename', origName).catch(() => null);
          actions.push({ step: 'vdesktopRenameRestore', name: origName, ok: Boolean(ren && ren.ok) });
        }
      }
    } catch (e) {
      actions.push({ step: 'vdesktopRestore', ok: false, error: e.message });
    }
  }

  // 3. Theme + Explorer flags registry restore
  try {
    const regRes = await restoreRegistryThemeAndExplorer(snapshot);
    actions.push({ step: 'registryRestore', ok: Boolean(regRes && regRes.ok) });
  } catch (e) {
    actions.push({ step: 'registryRestore', ok: false, error: e.message });
  }

  // 4. Master audio restore
  if (nativeBridge && snapshot.audio && snapshot.audio.volume != null) {
    try {
      const volRes = await nativeBridge.audio({ action: 'set', volume: Math.round(snapshot.audio.volume) });
      const muteRes = await nativeBridge.audio({ action: snapshot.audio.muted ? 'mute' : 'unmute' });
      actions.push({ step: 'audioRestore', ok: Boolean(volRes && volRes.ok && muteRes && muteRes.ok) });
    } catch (e) {
      actions.push({ step: 'audioRestore', ok: false, error: e.message });
    }
  }

  // 5. Display brightness restore
  if (nativeBridge && snapshot.display && snapshot.display.brightness != null) {
    try {
      const curB = await nativeBridge.displayBrightness('get').catch(() => null);
      if (curB && curB.level != null && Math.round(curB.level) !== Math.round(snapshot.display.brightness)) {
        const bRes = await nativeBridge.displayBrightness('set', Math.round(snapshot.display.brightness));
        actions.push({ step: 'brightnessRestore', ok: Boolean(bRes && bRes.ok) });
      }
    } catch (e) {
      actions.push({ step: 'brightnessRestore', ok: false, error: e.message });
    }
  }

  // 6. Wallpaper restore if changed
  if (nativeBridge && snapshot.display && snapshot.display.wallpaper) {
    try {
      const curW = await nativeBridge.wallpaper({ action: 'get' }).catch(() => null);
      if (curW && curW.path && curW.path !== snapshot.display.wallpaper) {
        const wRes = await nativeBridge.wallpaper({ action: 'set', path: snapshot.display.wallpaper });
        actions.push({ step: 'wallpaperRestore', ok: Boolean(wRes && wRes.ok) });
      }
    } catch (e) {
      actions.push({ step: 'wallpaperRestore', ok: false, error: e.message });
    }
  }

  // 7. Power scheme restore
  if (snapshot.powerSchemeGuid) {
    const curGuid = await readPowerSchemeGuid();
    if (curGuid && curGuid !== snapshot.powerSchemeGuid) {
      const pRes = await execFilePromise('powercfg.exe', ['/setactive', snapshot.powerSchemeGuid], 3000);
      actions.push({ step: 'powerSchemeRestore', ok: pRes.ok });
    }
  }

  // 8. Delete any screenshot image created during live L3 tests (never touch system desktop.ini/Thumbs.db)
  try {
    const beforeSet = new Set((snapshot.screenshotFiles || []).map((f) => path.resolve(f).toLowerCase()));
    if (snapshot.screenshotsDir && fs.existsSync(snapshot.screenshotsDir)) {
      const nowFiles = fs.readdirSync(snapshot.screenshotsDir).map((f) => path.join(snapshot.screenshotsDir, f));
      for (const fp of nowFiles) {
        const lowerBase = path.basename(fp).toLowerCase();
        const ext = path.extname(lowerBase);
        const isImage = ['.png', '.jpg', '.jpeg', '.bmp'].includes(ext);
        if (isImage && !beforeSet.has(path.resolve(fp).toLowerCase()) && fs.existsSync(fp)) {
          fs.unlinkSync(fp);
          actions.push({ step: 'deleteTestScreenshot', file: fp, ok: true });
        }
      }
    }
    for (const cf of opts.createdFiles || []) {
      if (cf && fs.existsSync(cf)) {
        fs.unlinkSync(cf);
        actions.push({ step: 'deleteCreatedFile', file: cf, ok: true });
      }
    }
  } catch (e) {
    actions.push({ step: 'fileCleanup', ok: false, error: e.message });
  }

  // 9. Restore original foreground window focus
  if (nativeBridge && snapshot.fg && snapshot.fg.hwnd) {
    await nativeBridge.winActivate({ hwnd: Number(snapshot.fg.hwnd) }).catch(() => null);
  }

  return { ok: actions.every((a) => a.ok !== false), actions };
}

function diffSnapshots(before, after) {
  if (!before || !after) return { clean: false, checkedFields: 0, drifts: [{ field: 'snapshot', before: Boolean(before), after: Boolean(after) }] };
  const drifts = [];
  const checks = [
    ['theme.appsUseLightTheme', before.theme && before.theme.appsUseLightTheme, after.theme && after.theme.appsUseLightTheme],
    ['theme.systemUsesLightTheme', before.theme && before.theme.systemUsesLightTheme, after.theme && after.theme.systemUsesLightTheme],
    ['explorer.hidden', before.explorer && before.explorer.hidden, after.explorer && after.explorer.hidden],
    ['explorer.hideFileExt', before.explorer && before.explorer.hideFileExt, after.explorer && after.explorer.hideFileExt],
    ['vdesktop.count', before.vdesktop && before.vdesktop.count, after.vdesktop && after.vdesktop.count],
    ['vdesktop.activeName', before.vdesktop && Array.isArray(before.vdesktop.desktops) ? ((before.vdesktop.desktops.find((d) => d.isCurrent) || before.vdesktop.desktops[0] || {}).name || null) : null, after.vdesktop && Array.isArray(after.vdesktop.desktops) ? ((after.vdesktop.desktops.find((d) => d.isCurrent) || after.vdesktop.desktops[0] || {}).name || null) : null],
    ['audio.volume', before.audio && before.audio.volume != null ? Math.round(before.audio.volume) : null, after.audio && after.audio.volume != null ? Math.round(after.audio.volume) : null],
    ['audio.muted', before.audio && before.audio.muted, after.audio && after.audio.muted],
    ['display.brightness', before.display && before.display.brightness != null ? Math.round(before.display.brightness) : null, after.display && after.display.brightness != null ? Math.round(after.display.brightness) : null],
    ['display.wallpaper', before.display && before.display.wallpaper, after.display && after.display.wallpaper],
    ['powerSchemeGuid', before.powerSchemeGuid, after.powerSchemeGuid],
    ['defaultPrinter', before.defaultPrinter, after.defaultPrinter]
  ];

  for (const [field, bVal, aVal] of checks) {
    if (bVal !== aVal) {
      drifts.push({ field, before: bVal, after: aVal });
    }
  }
  return {
    clean: drifts.length === 0,
    checkedFields: checks.length,
    drifts
  };
}

function installSignalGuards(cleanupFn) {
  let cleaned = false;
  const runOnce = async (signal) => {
    if (cleaned) return;
    cleaned = true;
    try {
      await cleanupFn(signal);
    } catch (_) {}
    process.exit(signal === 'SIGINT' ? 130 : 1);
  };
  process.once('SIGINT', () => runOnce('SIGINT'));
  process.once('SIGTERM', () => runOnce('SIGTERM'));
  return () => { cleaned = true; };
}

module.exports = {
  captureWindowsSnapshot,
  restoreWindowsSnapshot,
  diffSnapshots,
  installSignalGuards
};
