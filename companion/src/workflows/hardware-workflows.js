'use strict';

const fs = require('fs');
const path = require('path');

let importedAppsCache = null;
function loadImportedWinutilApps() {
  if (importedAppsCache) return importedAppsCache;
  try {
    const p = path.join(__dirname, 'imported', 'winutil-apps.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      importedAppsCache = Array.isArray(parsed.apps) ? parsed.apps : [];
      return importedAppsCache;
    }
  } catch (_) {}
  importedAppsCache = [];
  return importedAppsCache;
}

function resolveWingetPackageFromCatalog(spokenName) {
  const q = String(spokenName || '').trim().toLowerCase();
  if (!q) return null;
  const apps = loadImportedWinutilApps();
  for (const app of apps) {
    if (app.aliases && app.aliases.some((a) => a === q)) return app;
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  let best = null;
  let bestScore = 0;
  for (const app of apps) {
    const hay = [app.name, app.key, ...(app.aliases || [])].join(' ').toLowerCase();
    let hit = 0;
    for (const t of tokens) if (hay.includes(t)) hit++;
    if (hit === tokens.length && hit > bestScore) {
      best = app;
      bestScore = hit;
    }
  }
  return best;
}

function matchHardwareIntent(clean) {
  // 1. Per-app audio volume / mute (e.g. "mute Chrome", "set Spotify volume to 40%")
  const SYS_AUDIO_TARGETS = /^(?:the|my|all|master|system|the\s+system|system\s+audio|the\s+system\s+audio|pc|computer|audio|sound|volume|speakers?|the\s+speakers?|my\s+microphone|the\s+microphone|mic|microphone)$/i;
  const appVol = clean.match(/^(?:set|turn|change)\s+([a-z0-9 ._-]{2,28}?)\s+(?:app\s+)?(?:volume|sound)\s+(?:to\s+)?(\d{1,3})\s*%?$/i);
  if (appVol && !SYS_AUDIO_TARGETS.test(appVol[1].trim())) {
    const level = Math.max(0, Math.min(100, parseInt(appVol[2], 10)));
    return {
      id: 'app_audio_control',
      category: 'audio',
      title: `Set ${appVol[1].trim()} volume to ${level}%`,
      modify: true,
      confirm: false,
      firm: false,
      params: { action: 'set', app: appVol[1].trim(), volume: level }
    };
  }
  const appMute = clean.match(/^(mute|unmute)\s+([a-z0-9 ._-]{2,28})$/i);
  if (appMute && !SYS_AUDIO_TARGETS.test(appMute[2].trim())) {
    return {
      id: 'app_audio_control',
      category: 'audio',
      title: `${appMute[1]} ${appMute[2].trim()}`,
      modify: true,
      confirm: false,
      firm: false,
      params: { action: appMute[1].toLowerCase(), app: appMute[2].trim() }
    };
  }

  // 2. Wi-Fi & Bluetooth radio toggles via WinRT (no Admin required) (A#101-110)
  const radioMatch = clean.match(/^(?:turn\s+)?(wi-?fi|wireless|bluetooth)\s+(on|off)$|^(enable|disable|turn\s+on|turn\s+off)\s+(?:my\s+|the\s+)?(wi-?fi|wireless|bluetooth)(?:\s+radio)?$/i);
  if (radioMatch) {
    const kindRaw = (radioMatch[1] || radioMatch[4] || '').toLowerCase();
    const stateRaw = (radioMatch[2] || radioMatch[3] || '').toLowerCase();
    const kind = /blue/i.test(kindRaw) ? 'bluetooth' : 'wifi';
    const enable = /^(?:on|enable|turn\s+on)$/i.test(stateRaw);
    return {
      id: 'radio_toggle',
      category: 'devices',
      title: `Turn ${kind === 'wifi' ? 'Wi-Fi' : 'Bluetooth'} ${enable ? 'on' : 'off'}`,
      modify: true,
      confirm: false,
      firm: false,
      params: { kind, action: enable ? 'on' : 'off' }
    };
  }
  if (/^(?:show|list)\s+(?:available\s+)?wi-?fi\s+networks$/i.test(clean)) {
    return { id: 'wifi_scan', category: 'network', title: 'List available Wi-Fi networks', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:disconnect\s+(?:from\s+)?(?:the\s+)?(?:current\s+)?wi-?fi(?:\s+network)?)$/i.test(clean)) {
    return { id: 'wifi_disconnect', category: 'network', title: 'Disconnect current Wi-Fi', modify: true, confirm: false, firm: false, params: {} };
  }

  // 3. Bluetooth paired audio connect (A#106-112)
  const btConn = clean.match(/^connect\s+(?:to\s+)?(?:my\s+)?(?:bluetooth\s+)?(?:headphones?|earbuds?|earphones?|speakers?|audio(?:\s+device)?)(?:\s+(?:named|called)\s+(.+))?$/i)
    || clean.match(/^(?:pair|list)\s+(?:my\s+)?bluetooth\s+devices$/i);
  if (btConn) {
    const isList = /^(?:pair|list)/i.test(clean);
    return {
      id: 'bt_audio_connect',
      category: 'devices',
      title: isList ? 'List paired Bluetooth devices' : 'Connect Bluetooth audio device',
      modify: !isList,
      confirm: false,
      firm: false,
      params: { action: isList ? 'list' : 'connect', target: (btConn[1] || '').trim() }
    };
  }

  // 4. Safe USB Drive Eject (A#116-120)
  const usbMatch = clean.match(/^(?:safely\s+)?(?:eject|remove|unmount)\s+(?:my\s+|the\s+)?(?:usb(?:\s+drive)?|flash\s+drive|pen\s+drive|external\s+drive)(?:\s+([a-z]:?))?$/i)
    || clean.match(/^(?:list|show)\s+(?:connected\s+)?usb\s+drives$/i);
  if (usbMatch) {
    const isList = /^(?:list|show)/i.test(clean);
    return {
      id: 'usb_control',
      category: 'devices',
      title: isList ? 'List removable USB drives' : 'Safely eject USB drive',
      modify: !isList,
      confirm: false,
      firm: false,
      params: { action: isList ? 'list' : 'eject', drive: (usbMatch[1] || '').trim() }
    };
  }

  // 5. Printer & Spooler Management (A#113-115)
  if (/^(?:list|show)\s+(?:installed\s+)?printers$/i.test(clean)) {
    return { id: 'printer_ops', category: 'devices', title: 'List installed printers', modify: false, confirm: false, firm: false, params: { action: 'list' } };
  }
  if (/^(?:check|show|list)\s+(?:the\s+)?print(?:er)?\s+queue$/i.test(clean)) {
    return { id: 'printer_ops', category: 'devices', title: 'Check print queue', modify: false, confirm: false, firm: false, params: { action: 'queue' } };
  }
  if (/^(?:cancel|clear)\s+(?:all\s+)?print\s+(?:jobs?|queue)$/i.test(clean)) {
    return { id: 'printer_ops', category: 'devices', title: 'Clear print queue', modify: true, confirm: true, firm: false, detail: 'Cancels all pending jobs in the Windows print queue.', params: { action: 'clear' } };
  }
  const defPrinter = clean.match(/^set\s+(.+?)\s+as\s+(?:my\s+)?default\s+printer$/i);
  if (defPrinter) {
    return { id: 'printer_ops', category: 'devices', title: `Set "${defPrinter[1].trim()}" as default printer`, modify: true, confirm: false, firm: false, params: { action: 'set_default', printer: defPrinter[1].trim() } };
  }

  // 6. Extended Hardware, Ports, Windows Update & Dev Diagnostics (A#181-195, B#155-175)
  if (/^(?:check|show|list)\s+(?:open\s+|listening\s+)?(?:tcp\s+)?ports(?:\s+and\s+processes)?$/i.test(clean)) {
    return { id: 'dev_ports', category: 'diagnostics', title: 'List listening ports and processes', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:check|find|show)\s+(?:the\s+)?largest?\s+files(?:\s+(?:on\s+my\s+(?:pc|c\s+drive)|in\s+(downloads?|documents?|desktop)))?(?:\s+and\s+show\s+(?:their\s+)?sizes)?$/i.test(clean)) {
    const fm = clean.match(/\b(downloads?|documents?|desktop)\b/i);
    return { id: 'large_files', category: 'diagnostics', title: 'Find largest files', modify: false, confirm: false, firm: false, params: { folder: fm ? fm[1].toLowerCase() : 'downloads' } };
  }
  if (/^(?:check|show|run)\s+(?:my\s+)?git\s+status(?:\s+and\s+show\s+me\s+(?:the\s+)?modified\s+files)?$/i.test(clean)) {
    return { id: 'git_status', category: 'dev', title: 'Check workspace Git status', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^check\s+(?:for\s+)?windows\s+updates?$/i.test(clean)) {
    return { id: 'settings_winupdate', category: 'settings_uri', title: 'Check Windows Update', modify: false, confirm: false, firm: false, params: { uri: 'ms-settings:windowsupdate', label: 'Windows Update' } };
  }
  if (/^(?:check|show|what\s+is)\s+(?:the\s+)?(?:current\s+)?(?:windows\s+)?firewall\s+status$/i.test(clean)) {
    return { id: 'firewall_status', category: 'security', title: 'Check Windows Firewall status', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:show|check|get)\s+(?:my\s+)?(?:computer'?s?\s+)?system\s+information(?:\s+and\s+show\s+.*)?$/i.test(clean)
    || /^(?:open\s+system\s+information\s+and\s+show\s+(?:my\s+)?(?:processor|cpu)\s+and\s+ram\s+details)$/i.test(clean)) {
    return { id: 'system_info', category: 'diagnostics', title: 'Show CPU, RAM & OS system info', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:check|show)\s+(?:my\s+)?ethernet\s+(?:connection\s+)?status$/i.test(clean)) {
    return { id: 'ethernet_status', category: 'network', title: 'Check Ethernet adapter status', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:show|list)\s+(?:all\s+)?connected\s+external\s+devices$/i.test(clean)) {
    return { id: 'external_devices', category: 'devices', title: 'List connected external devices', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:check|show|list)\s+(?:which\s+)?(?:applications|apps|processes)\s+(?:are\s+)?(?:consuming|using)\s+(?:the\s+)?(?:most\s+)?(?:ram|memory|high\s+cpu)(?:\s+and\s+show\s+them(?:\s+in\s+descending\s+order)?)?$/i.test(clean)) {
    const metric = /cpu/i.test(clean) ? 'cpu' : 'ram';
    return { id: 'top_processes', category: 'diagnostics', title: `Show top ${metric.toUpperCase()} processes`, modify: false, confirm: false, firm: false, params: { metric } };
  }
  if (/^(?:check\s+whether\s+python\s+and\s+git\s+are\s+installed(?:\s+on\s+my\s+computer)?|check\s+(?:the\s+)?python\s+version(?:\s+and\s+installed\s+packages)?)$/i.test(clean)) {
    const withPip = /installed\s+packages/i.test(clean);
    return { id: 'dev_toolchain', category: 'dev', title: 'Check Python & Git toolchain', modify: false, confirm: false, firm: false, params: { withPip } };
  }
  const findAppMatch = clean.match(/^find\s+(?:the\s+)?installed\s+(?:app|application)\s+(?:named|called)\s+["']?(.{2,60}?)["']?$/i);
  if (findAppMatch) {
    return { id: 'find_installed_app', category: 'apps', title: `Find installed app "${findAppMatch[1].trim()}"`, modify: false, confirm: false, firm: false, params: { name: findAppMatch[1].trim() } };
  }

  return null;
}

async function runHardwareWorkflow(match, { flaui, defaultPs, execFn, homedir }) {
  const p = match.params || {};

  if (match.id === 'app_audio_control') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'audio.appvolume', action: p.action, app: p.app, volume: p.volume });
      if (r && r.ok) {
        const u = Array.isArray(r.updated) && r.updated[0] ? r.updated[0] : {};
        return { ok: true, message: `${u.process || p.app}: ${u.muted ? 'muted' : `${u.volume ?? p.volume}%`}.` };
      }
      return { ok: false, message: (r && r.error) || `No active audio session matching "${p.app}".` };
    }
    return { ok: false, message: 'Per-app CoreAudio service unavailable.' };
  }

  if (match.id === 'radio_toggle') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'radio', kind: p.kind, action: p.action }, 5000);
      if (r && r.ok) return { ok: true, message: `${p.kind === 'wifi' ? 'Wi-Fi' : 'Bluetooth'} turned ${p.action}.` };
      return { ok: false, message: (r && r.error) || `Could not change ${p.kind} radio state.` };
    }
    return { ok: false, message: 'WinRT Radio service unavailable.' };
  }

  if (match.id === 'wifi_scan') {
    const r = await execFn('netsh', ['wlan', 'show', 'networks', 'mode=bssid'], { timeout: 6000 });
    const ssids = Array.from(new Set(String(r.stdout || '').split(/\r?\n/).map((l) => l.match(/SSID\s+\d+\s*:\s*(.+)$/i)?.[1]?.trim()).filter(Boolean)));
    return { ok: r.ok, message: ssids.length ? `Available Wi-Fi networks: ${ssids.slice(0, 12).join(', ')}.` : 'No Wi-Fi networks found in range.' };
  }

  if (match.id === 'wifi_disconnect') {
    const r = await execFn('netsh', ['wlan', 'disconnect'], { timeout: 5000 });
    return r.ok ? { ok: true, message: 'Disconnected from current Wi-Fi network.' } : { ok: false, message: 'Could not disconnect Wi-Fi.' };
  }

  if (match.id === 'bt_audio_connect') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'bt.audio', action: p.action, target: p.target || '' }, 6000);
      if (p.action === 'list') {
        const list = Array.isArray(r?.devices) ? r.devices : [];
        return { ok: true, message: list.length ? `Bluetooth audio endpoints: ${list.map((d) => d.name).join(', ')}.` : 'No paired Bluetooth audio sink devices active.' };
      }
      return r && r.ok ? { ok: true, message: `Connected Bluetooth audio: ${r.device}.` } : { ok: false, message: (r && r.error) || 'Could not connect Bluetooth audio device.' };
    }
    return { ok: false, message: 'Bluetooth audio helper unavailable.' };
  }

  if (match.id === 'usb_control') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: p.action === 'eject' ? 'usb.eject' : 'usb.list', drive: p.drive || '' });
      if (p.action === 'list') {
        const d = Array.isArray(r?.drives) ? r.drives : [];
        return { ok: true, message: d.length ? 'Removable USB drives: ' + d.map((x) => `${x.name} (${x.label || 'Removable'}, ${x.totalGB} GB)`).join(', ') : 'No removable USB drives connected.' };
      }
      return r && r.ok ? { ok: true, message: `Safely ejected USB drive ${r.drive}.` } : { ok: false, message: (r && r.error) || 'Could not eject USB drive.' };
    }
    return { ok: false, message: 'USB control service unavailable.' };
  }

  if (match.id === 'printer_ops') {
    if (p.action === 'list') {
      const r = await defaultPs("Get-Printer | Select-Object -First 10 Name,PrinterStatus,Default | ConvertTo-Json -Compress", {}, 6000, execFn);
      try {
        const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
        return { ok: true, message: arr.length ? arr.map((x) => `${x.Name}${x.Default ? ' [Default]' : ''} (${x.PrinterStatus})`).join('\n') : 'No printers installed.' };
      } catch (_) {}
      return { ok: false, message: 'Could not list printers.' };
    }
    if (p.action === 'queue') {
      const r = await defaultPs("$jobs = @(Get-Printer | ForEach-Object { Get-PrintJob -PrinterName $_.Name -ErrorAction SilentlyContinue }); if (-not $jobs.Count) { 'NONE' } else { ($jobs | Select-Object PrinterName,DocumentName,JobStatus | ConvertTo-Json -Compress) }", {}, 6000, execFn);
      return r.stdout === 'NONE' ? { ok: true, message: 'Print queue is empty.' } : { ok: r.ok, message: `Pending print jobs:\n${r.stdout}` };
    }
    if (p.action === 'clear') {
      const r = await defaultPs("Get-Printer | ForEach-Object { Get-PrintJob -PrinterName $_.Name -ErrorAction SilentlyContinue | Remove-PrintJob -ErrorAction SilentlyContinue }; 'OK'", {}, 6000, execFn);
      return { ok: r.ok, message: r.ok ? 'Cleared pending print jobs.' : 'Could not clear print queue.' };
    }
    if (p.action === 'set_default') {
      const r = await defaultPs("(Get-CimInstance Win32_Printer | Where-Object { $_.Name -like \"*$($env:NUS_PRN)*\" } | Select-Object -First 1 | Invoke-CimMethod -MethodName SetDefaultPrinter).ReturnValue", { NUS_PRN: p.printer }, 6000, execFn);
      return r.ok && r.stdout === '0' ? { ok: true, message: `Set "${p.printer}" as default printer.` } : { ok: false, message: `Could not set default printer matching "${p.printer}".` };
    }
  }

  if (match.id === 'dev_ports') {
    const r = await defaultPs("Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -First 12 LocalPort,@{N='Proc';E={(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName}} | ConvertTo-Json -Compress", {}, 6000, execFn);
    try {
      const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: true, message: arr.length ? arr.map((x) => `Port ${x.LocalPort} (${x.Proc || '?'})`).join(', ') : 'No listening TCP ports found.' };
    } catch (_) {}
    return { ok: false, message: 'Could not query listening TCP ports.' };
  }

  if (match.id === 'large_files') {
    const dir = path.join(homedir, p.folder === 'documents' ? 'Documents' : p.folder === 'desktop' ? 'Desktop' : 'Downloads');
    if (!fs.existsSync(dir)) return { ok: false, message: `Folder ${dir} not found.` };
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => {
      const full = path.join(dir, d.name);
      return { name: d.name, path: full, size: fs.statSync(full).size };
    }).sort((a, b) => b.size - a.size).slice(0, 6);
    if (!entries.length) return { ok: true, message: `No files found in ${path.basename(dir)}.` };
    return {
      ok: true,
      message: `Largest files in ${path.basename(dir)}:\n` + entries.map((e, i) => `${i + 1}. ${e.name} (${(e.size / (1024 * 1024)).toFixed(1)} MB)`).join('\n')
    };
  }

  if (match.id === 'git_status') {
    const r = await execFn('git', ['status', '--short', '--branch'], { timeout: 6000 });
    return r.ok ? { ok: true, message: r.stdout || 'Git working tree clean.' } : { ok: false, message: r.stderr || 'Not inside a Git repository.' };
  }

  if (match.id === 'firewall_status') {
    const r = await defaultPs("Get-NetFirewallProfile | Select-Object Name,Enabled | ConvertTo-Json -Compress", {}, 6000, execFn);
    try {
      const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: arr.length > 0, message: arr.map((x) => `${x.Name}: ${x.Enabled ? 'ON' : 'OFF'}`).join(', ') || 'Firewall status unavailable.' };
    } catch (_) {}
    return { ok: false, message: 'Could not read Windows Firewall status.' };
  }

  if (match.id === 'system_info') {
    const r = await defaultPs(
      "$os=Get-CimInstance Win32_OperatingSystem; $cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1 Name); $mem=[math]::Round($os.TotalVisibleMemorySize/1MB,1); " +
      "\"$($os.Caption) · CPU: $($cpu.Name.Trim()) · RAM: $mem GB\"",
      {}, 7000, execFn
    );
    return { ok: Boolean(r.stdout), message: r.stdout || 'System information unavailable.' };
  }

  if (match.id === 'ethernet_status') {
    const r = await defaultPs(
      "$eth=@(Get-NetAdapter | Where-Object { $_.Name -match 'Ethernet' -or $_.InterfaceDescription -match 'Ethernet|Realtek|Intel\\(R\\) Ethernet' } | Select-Object -First 3 Name,Status,LinkSpeed); " +
      "if(-not $eth.Count){ 'NO_ETH' } else { ($eth | ConvertTo-Json -Compress) }",
      {}, 6000, execFn
    );
    if (r.stdout === 'NO_ETH') return { ok: true, message: 'No Ethernet adapter detected.' };
    try {
      const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: true, message: arr.map((a) => `${a.Name}: ${a.Status}${a.LinkSpeed ? ` (${a.LinkSpeed})` : ''}`).join(', ') };
    } catch (_) {}
    return { ok: false, message: 'Could not check Ethernet status.' };
  }

  if (match.id === 'external_devices') {
    const r = await defaultPs(
      "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Class -in @('USB','Bluetooth','HIDClass','DiskDrive','AudioEndpoint') } | Select-Object -First 8 FriendlyName,Class | ConvertTo-Json -Compress",
      {}, 7000, execFn
    );
    try {
      const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: true, message: arr.length ? arr.map((d) => `${d.FriendlyName} [${d.Class}]`).join(', ') : 'No external devices reported.' };
    } catch (_) {}
    return { ok: false, message: 'Could not query external devices.' };
  }

  if (match.id === 'top_processes') {
    const field = p.metric === 'cpu' ? 'CPU' : 'WorkingSet64';
    const r = await defaultPs(
      `Get-Process | Sort-Object ${field} -Descending | Select-Object -First 6 ProcessName,@{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}},@{N='CpuS';E={[math]::Round($_.CPU,1)}} | ConvertTo-Json -Compress`,
      {}, 6000, execFn
    );
    try {
      const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: true, message: arr.map((x) => `${x.ProcessName}: ${x.MemMB} MB`).join(', ') };
    } catch (_) {}
    return { ok: false, message: 'Could not inspect running processes.' };
  }

  if (match.id === 'dev_toolchain') {
    const py = await execFn('python', ['--version'], { timeout: 5000 });
    const git = await execFn('git', ['--version'], { timeout: 5000 });
    const parts = [
      py.ok ? (py.stdout || py.stderr || '').trim() : 'Python: not found',
      git.ok ? (git.stdout || '').trim() : 'Git: not found'
    ];
    if (p.withPip && py.ok) {
      const pip = await execFn('python', ['-m', 'pip', 'list', '--format=freeze'], { timeout: 8000 });
      if (pip.ok) {
        const pkgs = String(pip.stdout || '').split(/\r?\n/).filter(Boolean);
        parts.push(`${pkgs.length} pip packages (${pkgs.slice(0, 6).join(', ')})`);
      }
    }
    return { ok: true, message: parts.join(' · ') };
  }

  if (match.id === 'find_installed_app') {
    const r = await defaultPs(
      "$n=$env:NUS_APPQ; $paths=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); " +
      "$hits=@(Get-ItemProperty $paths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.DisplayName -like \"*$n*\" } | Select-Object -First 5 DisplayName,DisplayVersion); " +
      "if(-not $hits.Count){ 'NONE' } else { ($hits | ConvertTo-Json -Compress) }",
      { NUS_APPQ: p.name }, 7000, execFn
    );
    if (r.stdout === 'NONE') return { ok: true, message: `Application "${p.name}" was not found in installed programs.` };
    try {
      const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
      return { ok: true, message: 'Found: ' + arr.map((x) => `${x.DisplayName}${x.DisplayVersion ? ` (${x.DisplayVersion})` : ''}`).join(', ') };
    } catch (_) {}
    return { ok: false, message: `Could not search installed apps for "${p.name}".` };
  }

  return null;
}

module.exports = {
  loadImportedWinutilApps,
  resolveWingetPackageFromCatalog,
  matchHardwareIntent,
  runHardwareWorkflow
};
