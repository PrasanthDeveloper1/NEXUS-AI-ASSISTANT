'use strict';

const fs = require('fs');
const path = require('path');

let importedTweaksCache = null;
function loadImportedTweaks() {
  if (importedTweaksCache) return importedTweaksCache;
  try {
    const p = path.join(__dirname, 'imported', 'winutil-tweaks.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      importedTweaksCache = Array.isArray(parsed.tweaks) ? parsed.tweaks : [];
      return importedTweaksCache;
    }
  } catch (_) {}
  importedTweaksCache = [];
  return importedTweaksCache;
}

const ACCENT_COLORS = {
  blue: '#0078D4',
  red: '#E81123',
  green: '#107C10',
  purple: '#744DA9',
  orange: '#F7630C',
  yellow: '#FFB900',
  teal: '#00B294',
  pink: '#E3008C',
  black: '#1A1A1A',
  dark: '#1E1E1E',
  gray: '#4A5459',
  grey: '#4A5459',
  white: '#F3F3F3'
};

function matchSettingsAndDesktopIntent(clean) {
  // 1. Virtual Desktops (A#12-17)
  if (/^(?:open|show)\s+task\s+view$/i.test(clean)) {
    return { id: 'chord_action', category: 'desktop', title: 'Open Task View', modify: false, confirm: false, firm: false, params: { keys: 'win+tab', message: 'Opened Task View.' } };
  }
  if (/^(?:create|add|new|open)\s+(?:a\s+)?(?:new\s+)?virtual\s+desktop$/i.test(clean)) {
    return { id: 'vdesktop_op', category: 'desktop', title: 'Create new virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'create' } };
  }
  if (/^(?:switch|go|move)\s+(?:to\s+)?(?:the\s+)?next\s+virtual\s+desktop$/i.test(clean)) {
    return { id: 'vdesktop_op', category: 'desktop', title: 'Switch to next virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'next' } };
  }
  if (/^(?:switch|go|move)\s+(?:to\s+)?(?:the\s+)?prev(?:ious)?\s+virtual\s+desktop$/i.test(clean)) {
    return { id: 'vdesktop_op', category: 'desktop', title: 'Switch to previous virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'prev' } };
  }
  if (/^(?:close|remove|delete)\s+(?:the\s+|this\s+)?(?:current\s+)?virtual\s+desktop$/i.test(clean)) {
    return { id: 'vdesktop_op', category: 'desktop', title: 'Close current virtual desktop', modify: true, confirm: false, firm: false, params: { action: 'close' } };
  }
  const vdRen = clean.match(/^rename\s+(?:the\s+|this\s+)?(?:current\s+)?virtual\s+desktop\s+(?:to\s+)?["']?(.{1,40})["']?$/i);
  if (vdRen) {
    return { id: 'vdesktop_op', category: 'desktop', title: `Rename virtual desktop to ${vdRen[1].trim()}`, modify: true, confirm: false, firm: false, params: { action: 'rename', name: vdRen[1].trim() } };
  }

  // 2. Desktop & Windows shell controls (A#1-20, A#31-40)
  const SHELL_CHORDS = [
    { re: /^(?:open|show)\s+(?:the\s+)?start\s+menu$/i, keys: 'win', title: 'Open Start menu' },
    { re: /^show\s+(?:the\s+)?desktop$/i, keys: 'win+d', title: 'Show desktop' },
    { re: /^minimize\s+all(?:\s+open)?\s+windows(?:\s+and\s+show(?:\s+my)?\s+desktop)?$/i, keys: 'win+m', title: 'Minimize all windows' },
    { re: /^restore\s+all(?:\s+the)?(?:\s+minimized)?\s+windows(?:\s+that\s+i\s+minimized(?:\s+earlier)?)?$/i, keys: 'win+shift+m', title: 'Restore minimized windows' },
    { re: /^(?:show\s+all\s+open\s+windows(?:\s+of\s+(?:the\s+)?current\s+app(?:lication)?)?)$/i, keys: 'win+tab', title: 'Show open windows (Task View)' },
    { re: /^(?:open|show)\s+(?:the\s+)?clipboard\s+history$/i, keys: 'win+v', title: 'Open clipboard history' },
    { re: /^(?:open|show)\s+(?:the\s+)?(?:windows\s+)?emoji\s+(?:panel|picker|keyboard)$/i, keys: 'win+oem_period', title: 'Open Windows emoji panel' },
    { re: /^(?:open|show)\s+(?:the\s+)?quick\s+settings$/i, keys: 'win+a', title: 'Open Quick Settings' },
    { re: /^(?:open|show)\s+(?:the\s+)?notification\s+center$/i, keys: 'win+n', title: 'Open Notification Center' },
    { re: /^(?:open|show)\s+(?:the\s+)?run\s+dialog$/i, keys: 'win+r', title: 'Open Run dialog' },
    { re: /^(?:open|show)\s+(?:the\s+)?task\s+manager$/i, keys: 'ctrl+shift+escape', title: 'Open Task Manager' },
    { re: /^(?:switch\s+(?:to\s+)?(?:the\s+)?previous\s+app(?:lication)?|previous\s+window)$/i, keys: 'alt+tab', title: 'Switch to previous application' }
  ];
  for (const sc of SHELL_CHORDS) {
    if (sc.re.test(clean)) {
      return { id: 'chord_action', category: 'desktop', title: sc.title, modify: false, confirm: false, firm: false, params: { keys: sc.keys, message: `${sc.title}.` } };
    }
  }

  if (/^(?:take\s+(?:a\s+)?(?:full[- ]?screen\s+)?screenshot(?:\s+and\s+save\s+it)?|save\s+(?:a\s+)?screenshot)$/i.test(clean)) {
    return { id: 'capture_screenshot', category: 'desktop', title: 'Take and save screenshot', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:switch\s+(?:to\s+another\s+)?user(?:\s+account)?)$/i.test(clean)) {
    return { id: 'session_action', category: 'power', title: 'Switch Windows user account', modify: true, confirm: true, firm: false, detail: 'Disconnects current desktop session to the Windows switch-user screen.', params: { action: 'switch_user' } };
  }
  if (/^(?:sign\s+out|log\s*off)(?:\s+of\s+my\s+account)?$/i.test(clean)) {
    return { id: 'session_action', category: 'power', title: 'Sign out of Windows', modify: true, confirm: true, firm: true, detail: 'Signs out of your account and closes open apps.', params: { action: 'signout' } };
  }
  if (/^(?:hibernate(?:\s+(?:my\s+|the\s+)?(?:pc|computer))?|put\s+(?:my\s+|the\s+)?(?:pc|computer)\s+into\s+hibernate(?:\s+mode)?)$/i.test(clean)) {
    return { id: 'session_action', category: 'power', title: 'Hibernate PC', modify: true, confirm: true, firm: false, detail: 'Saves session to disk and powers off.', params: { action: 'hibernate' } };
  }

  // 3. Extended Window Snaps & Multi-Monitor Move & Close (A#21-30)
  if (/^(?:minimize|hide)\s+(?:the\s+)?(?:current|active)\s+window$/i.test(clean)) {
    return { id: 'window_snap', category: 'display', title: 'Minimize active window', modify: true, confirm: false, firm: false, params: { layout: 'minimize' } };
  }
  const halfSnap = clean.match(/^(?:snap|move|put)\s+(?:the\s+|this\s+)?(?:current\s+|active\s+)?window\s+(?:to\s+(?:the\s+)?)?(left|right)(?:\s+half(?:\s+of\s+(?:the\s+)?screen)?)?$/i);
  if (halfSnap) {
    const layout = halfSnap[1].toLowerCase();
    return { id: 'window_snap', category: 'display', title: `Snap window ${layout}`, modify: true, confirm: false, firm: false, params: { layout } };
  }
  const snapExtra = clean.match(/^(?:snap|move)\s+(?:the\s+|this\s+)?(?:current\s+|active\s+)?window\s+(?:to\s+(?:the\s+)?)?(top[- ]?left|top[- ]?right|bottom[- ]?left|bottom[- ]?right)(?:\s+corner)?$/i);
  if (snapExtra) {
    const layout = snapExtra[1].toLowerCase().replace(/\s+/g, '-');
    return { id: 'window_snap', category: 'display', title: `Snap window to ${layout}`, modify: true, confirm: false, firm: false, params: { layout } };
  }
  const monMove = clean.match(/^move\s+(?:the\s+|this\s+)?(?:current\s+|active\s+)?window\s+to\s+(?:the\s+)?(?:monitor|screen|display)\s+on\s+(?:the\s+)?(left|right)$/i)
    || clean.match(/^move\s+(?:the\s+)?active\s+window\s+to\s+(?:the\s+)?(left|right)\s+monitor$/i);
  if (monMove) {
    return { id: 'window_snap', category: 'display', title: `Move window to ${monMove[1]} monitor`, modify: true, confirm: false, firm: false, params: { layout: `move-monitor-${monMove[1].toLowerCase()}` } };
  }
  if (/^(?:restore\s+(?:the\s+)?(?:current|active)\s+window(?:\s+to\s+its\s+previous\s+size)?|unmaximize(?:\s+(?:the\s+)?window)?)$/i.test(clean)) {
    return { id: 'window_snap', category: 'display', title: 'Restore active window', modify: true, confirm: false, firm: false, params: { layout: 'restore' } };
  }
  if (/^(?:close\s+(?:the\s+)?(?:currently\s+)?(?:active|current)\s+window)$/i.test(clean)) {
    return { id: 'win_close_active', category: 'display', title: 'Close currently active window', modify: true, confirm: false, firm: false, params: {} };
  }

  // 4. Display DPI Scaling (100-225%), Resolution, Refresh Rate (A#89-90)
  const dpiMatch = clean.match(/^(?:set|change)\s+(?:the\s+)?(?:display\s+|screen\s+)?(?:scaling|dpi|scale)\s+(?:to\s+)?(\d{3})\s*%?$/i);
  if (dpiMatch) {
    return { id: 'display_dpi', category: 'display', title: `Set display scaling to ${dpiMatch[1]}%`, modify: true, confirm: false, firm: false, params: { percent: parseInt(dpiMatch[1], 10) } };
  }
  const resMatch = clean.match(/^(?:set|change)\s+(?:the\s+)?(?:display|screen)\s+resolution\s+(?:to\s+)?(\d{3,4})\s*[x×by ]+\s*(\d{3,4})$/i);
  if (resMatch) {
    return { id: 'display_resolution', category: 'display', title: `Set resolution to ${resMatch[1]}x${resMatch[2]}`, modify: true, confirm: true, firm: false, detail: `Changes screen resolution to ${resMatch[1]}x${resMatch[2]}.`, params: { width: parseInt(resMatch[1], 10), height: parseInt(resMatch[2], 10) } };
  }

  // 5. Wallpaper / Solid Background Color (A#81-82)
  const solidBg = clean.match(/^(?:set|change)\s+(?:my\s+|the\s+)?desktop\s+(?:background|wallpaper)\s+to\s+(?:a\s+)?solid\s+color(?:\s+(#[0-9a-f]{6}|[a-z]+))?$/i);
  if (solidBg) {
    const rawCol = (solidBg[1] || 'black').toLowerCase();
    const hexColor = ACCENT_COLORS[rawCol] || (rawCol.startsWith('#') ? rawCol : '#1A1A1A');
    return { id: 'wallpaper_op', category: 'appearance', title: `Set solid desktop background (${hexColor})`, modify: true, confirm: false, firm: false, params: { action: 'solid', hexColor } };
  }
  const wallSet = clean.match(/^(?:set|change)\s+(?:my\s+|the\s+)?desktop\s+wallpaper(?:\s+to\s+(.+))?$/i);
  if (wallSet) {
    if (wallSet[1] && wallSet[1].trim()) {
      return { id: 'wallpaper_op', category: 'appearance', title: 'Change desktop wallpaper', modify: true, confirm: false, firm: false, params: { action: 'set', rawPath: wallSet[1].trim() } };
    }
    return { id: 'settings_background', category: 'settings_uri', title: 'Open Background Settings', modify: false, confirm: false, firm: false, params: { uri: 'ms-settings:personalization-background', label: 'Background settings' } };
  }

  // 6. Display & Sleep timeouts (A#87-88)
  const timeoutMatch = clean.match(/^(?:set|change)\s+(?:the\s+)?(display|screen|monitor|sleep|standby)\s+timeout\s+(?:to\s+)?(\d{1,3})\s*(?:min(?:utes?)?|hours?)?$/i);
  if (timeoutMatch) {
    const isSleep = /sleep|standby/i.test(timeoutMatch[1]);
    let mins = parseInt(timeoutMatch[2], 10);
    if (/hour/i.test(clean)) mins *= 60;
    return { id: 'power_timeout', category: 'power', title: `Set ${isSleep ? 'sleep' : 'display'} timeout to ${mins} minutes`, modify: true, confirm: false, firm: false, params: { kind: isSleep ? 'sleep' : 'display', minutes: Math.max(0, mins) } };
  }

  // 7. Do Not Disturb & Accessibility Hotkeys (A#97, A#131-140)
  if (/^(enable|turn\s+on|disable|turn\s+off|check)\s+(?:do\s+not\s+disturb|dnd)(?:\s+mode)?$/i.test(clean)) {
    const mode = /^check/i.test(clean) ? 'check' : /disable|off/i.test(clean) ? 'off' : 'on';
    return { id: 'dnd_control', category: 'notifications', title: `${mode === 'check' ? 'Check' : mode === 'on' ? 'Enable' : 'Disable'} Do Not Disturb`, modify: mode !== 'check', confirm: false, firm: false, params: { mode } };
  }
  const ACCESS_HOTKEYS = [
    { re: /^(?:turn\s+on|open|enable|zoom\s+in\s+with)\s+(?:windows\s+)?magnifier$/i, keys: 'win+oem_plus', title: 'Open Windows Magnifier' },
    { re: /^(?:turn\s+off|close|exit)\s+(?:windows\s+)?magnifier$/i, keys: 'win+escape', title: 'Close Windows Magnifier' },
    { re: /^(?:turn\s+on|turn\s+off|toggle|start|stop)\s+(?:windows\s+)?narrator$/i, keys: 'ctrl+win+enter', title: 'Toggle Windows Narrator' },
    { re: /^(?:turn\s+on|turn\s+off|enable|disable|toggle)\s+live\s+captions$/i, keys: 'win+ctrl+l', title: 'Toggle Live Captions' },
    { re: /^(?:turn\s+on|turn\s+off|enable|disable|toggle)\s+color\s+filters?$/i, keys: 'win+ctrl+c', title: 'Toggle Color Filters' },
    { re: /^(?:start|open|enable|turn\s+on)\s+(?:windows\s+)?voice\s+typing$/i, keys: 'win+h', title: 'Start Windows voice typing' }
  ];
  for (const ac of ACCESS_HOTKEYS) {
    if (ac.re.test(clean)) {
      return { id: 'chord_action', category: 'accessibility', title: ac.title, modify: true, confirm: false, firm: false, params: { keys: ac.keys, message: `${ac.title}.` } };
    }
  }

  // 7b. Built-in Windows system consoles & safe graphics adapter query
  if (/^(?:open|launch|show)\s+(?:the\s+)?control\s+panel$/i.test(clean)) {
    return { id: 'system_tool', category: 'system', title: 'Open Control Panel', modify: false, confirm: false, firm: false, params: { tool: 'control.exe', args: [], label: 'Control Panel' } };
  }
  if (/^(?:open|launch|start)\s+(?:the\s+)?windows\s+terminal$/i.test(clean)) {
    return { id: 'system_tool', category: 'system', title: 'Open Windows Terminal', modify: false, confirm: false, firm: false, params: { tool: 'wt.exe', args: [], label: 'Windows Terminal' } };
  }
  if (/^(?:open|launch)\s+(?:the\s+)?event\s+viewer$/i.test(clean)) {
    return { id: 'system_tool', category: 'system', title: 'Open Event Viewer', modify: false, confirm: false, firm: false, params: { tool: 'mmc.exe', args: ['eventvwr.msc'], label: 'Event Viewer' } };
  }
  if (/^(?:open\s+device\s+manager(?:\s+and\s+show\s+(?:the\s+)?graphics\s+adapters)?|(?:show|list)\s+(?:the\s+)?graphics\s+adapters)$/i.test(clean)) {
    return { id: 'system_tool', category: 'diagnostics', title: 'List graphics adapters / Device Manager', modify: false, confirm: false, firm: false, params: { tool: 'devmgmt_gpu', args: [], label: 'Device Manager graphics adapters' } };
  }

  // 8. Imported WinUtil safe tweaks (e.g. taskbar end task, game mode, scrollbars)
  for (const tw of loadImportedTweaks()) {
    if (tw.spokenTriggers && tw.spokenTriggers.some((trig) => clean.toLowerCase().includes(trig.toLowerCase()))) {
      const enable = !/^(?:disable|hide|turn\s+off)/i.test(clean);
      return {
        id: 'imported_tweak',
        category: 'settings',
        title: `${enable ? 'Enable' : 'Disable'} ${tw.title}`,
        modify: true,
        confirm: false,
        firm: false,
        params: { tweak: tw, enable }
      };
    }
  }

  return null;
}

async function runSettingsAndDesktopWorkflow(match, { flaui, defaultPs, execFn, homedir, safeHomePath, shell }) {
  const p = match.params || {};

  if (match.id === 'chord_action') {
    const COM_SHELL_FALLBACKS = {
      'win+d': '(New-Object -ComObject Shell.Application).ToggleDesktop()',
      'win+m': '(New-Object -ComObject Shell.Application).MinimizeAll()',
      'win+shift+m': '(New-Object -ComObject Shell.Application).UndoMinimizeALL()'
    };
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'input.chord', keys: p.keys });
      if (r && r.ok) return { ok: true, message: p.message || `Sent ${p.keys}.` };
      if (COM_SHELL_FALLBACKS[p.keys] && typeof defaultPs === 'function') {
        const comRes = await defaultPs(`${COM_SHELL_FALLBACKS[p.keys]}; 'OK'`, {}, 5000, execFn);
        if (comRes && comRes.ok) return { ok: true, message: p.message || `Executed ${p.keys} via Shell COM.` };
      }
      return { ok: false, message: (r && r.error) || 'Failed sending shortcut.' };
    }
    if (COM_SHELL_FALLBACKS[p.keys] && typeof defaultPs === 'function') {
      const comRes = await defaultPs(`${COM_SHELL_FALLBACKS[p.keys]}; 'OK'`, {}, 5000, execFn);
      if (comRes && comRes.ok) return { ok: true, message: p.message || `Executed ${p.keys} via Shell COM.` };
    }
    return { ok: false, message: 'Native input service unavailable.' };
  }

  if (match.id === 'vdesktop_op') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'vdesktop', action: p.action, name: p.name || '' });
      return r && r.ok ? { ok: true, message: `Virtual desktop (${p.action})${p.name ? ` "${p.name}"` : ''} completed.` } : { ok: false, message: (r && r.error) || 'Virtual desktop command failed.' };
    }
    return { ok: false, message: 'Native virtual desktop service unavailable.' };
  }

  if (match.id === 'capture_screenshot') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'screen.capture' });
      if (r?.ok && r.path && path.isAbsolute(r.path)) {
        const stat = await fs.promises.stat(r.path).catch(() => null);
        if (stat?.isFile() && stat.size > 0) {
          return { ok: true, message: 'Saved screenshot to ' + r.path, entity: { file: r.path } };
        }
      }
      return { ok: false, message: 'I could not verify a saved screenshot. Check your Pictures folder.' };
    }
    return { ok: false, message: 'Could not capture screenshot.' };
  }

  if (match.id === 'session_action') {
    if (p.action === 'switch_user') {
      const r = await execFn('tsdiscon.exe', []);
      return { ok: r.ok, message: r.ok ? 'Switched to Windows login/switch-user screen.' : 'Could not switch user session.' };
    }
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'session', action: p.action });
      return r && r.ok ? { ok: true, message: `Executed session action: ${p.action}.` } : { ok: false, message: (r && r.error) || `Session ${p.action} failed.` };
    }
    return { ok: false, message: 'Session helper unavailable.' };
  }

  if (match.id === 'win_close_active') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'win.close' });
      return r && r.ok ? { ok: true, message: `Closed window "${r.title || r.process}".` } : { ok: false, message: (r && r.error) || 'No active window to close.' };
    }
    return { ok: false, message: 'Native window manager unavailable.' };
  }

  if (match.id === 'display_dpi') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'display.dpi', action: 'set', percent: p.percent });
      return r && r.ok
        ? { ok: true, message: `Display scaling set to ${r.percent}% (recommended ${r.recommendedPercent}%).` }
        : { ok: false, message: (r && r.error) || 'Could not change display scaling.' };
    }
    return { ok: false, message: 'Display scaling service unavailable.' };
  }

  if (match.id === 'display_resolution') {
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'display.resolution', action: 'set', width: p.width, height: p.height });
      return r && r.ok
        ? { ok: true, message: `Display resolution set to ${r.width}x${r.height} @ ${r.refreshHz}Hz.` }
        : { ok: false, message: (r && r.error) || 'Could not change display resolution.' };
    }
    return { ok: false, message: 'Display resolution service unavailable.' };
  }

  if (match.id === 'wallpaper_op') {
    if (p.action === 'solid' && flaui && flaui.available()) {
      const r = await flaui.request({ op: 'wallpaper', action: 'solid', hexColor: p.hexColor });
      return r && r.ok ? { ok: true, message: `Desktop background set to solid color ${p.hexColor}.` } : { ok: false, message: (r && r.error) || 'Could not set solid background.' };
    }
    const target = safeHomePath(p.rawPath, homedir);
    if (!target || !fs.existsSync(target)) return { ok: false, message: 'Wallpaper image file not found inside your home directory.' };
    if (flaui && flaui.available()) {
      const r = await flaui.request({ op: 'wallpaper', action: 'set', path: target });
      return r && r.ok ? { ok: true, message: `Desktop wallpaper set to "${path.basename(target)}".` } : { ok: false, message: (r && r.error) || 'Could not set wallpaper.' };
    }
    return { ok: false, message: 'Wallpaper service unavailable.' };
  }

  if (match.id === 'power_timeout') {
    const sub = p.kind === 'sleep' ? '/change -standby-timeout-' : '/change -monitor-timeout-';
    await execFn('powercfg', [p.kind === 'sleep' ? '-change' : '-change', p.kind === 'sleep' ? '-standby-timeout-ac' : '-monitor-timeout-ac', String(p.minutes)]);
    const r2 = await execFn('powercfg', ['-change', p.kind === 'sleep' ? '-standby-timeout-dc' : '-monitor-timeout-dc', String(p.minutes)]);
    return r2.ok
      ? { ok: true, message: `${p.kind === 'sleep' ? 'Sleep' : 'Display'} timeout set to ${p.minutes} minutes (AC & battery).` }
      : { ok: false, message: 'Could not update power timeout via powercfg.' };
  }

  if (match.id === 'dnd_control') {
    if (p.mode === 'check' && flaui && flaui.available()) {
      const r = await flaui.request({ op: 'notify.state' });
      return r && r.ok ? { ok: true, message: `Notification status: ${r.stateName}${r.dndLikely ? ' (Do Not Disturb active)' : ''}.` } : { ok: false, message: 'Could not check notification state.' };
    }
    if (shell && typeof shell.openExternal === 'function') await shell.openExternal('ms-settings:notifications');
    return { ok: true, message: 'Opened Notification / Do Not Disturb settings.' };
  }

  if (match.id === 'imported_tweak' && p.tweak) {
    const ops = Array.isArray(p.tweak.registryOps) ? p.tweak.registryOps : [];
    const lines = [];
    for (const op of ops) {
      const val = p.enable ? op.onValue : op.offValue;
      if (val === '<RemoveEntry>') lines.push(`Remove-ItemProperty -Path '${op.path}' -Name '${op.name}' -ErrorAction SilentlyContinue`);
      else lines.push(`Set-ItemProperty -Path '${op.path}' -Name '${op.name}' -Value ${Number(val)} -Type DWord`);
    }
    const r = await defaultPs(lines.join('; ') + "; 'OK'", {}, 6000, execFn);
    return r.ok ? { ok: true, message: `${p.tweak.title} ${p.enable ? 'enabled' : 'disabled'}.` } : { ok: false, message: `Failed applying ${p.tweak.title}.` };
  }

  if (match.id === 'system_tool') {
    if (p.tool === 'devmgmt_gpu') {
      const gpu = await defaultPs("Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress", {}, 6000, execFn);
      try {
        const list = [].concat(JSON.parse(gpu.stdout || '[]')).filter(Boolean);
        if (list.length) return { ok: true, message: 'Graphics adapters: ' + list.map((g) => `${g.Name} (${g.DriverVersion || '?'})`).join(', ') };
      } catch (_) {}
      return { ok: false, message: 'Could not query graphics adapters.' };
    }
    const r = await execFn(p.tool, p.args || [], { timeout: 5000 });
    return { ok: Boolean(r && r.ok), message: r && r.ok ? `Opened ${p.label}.` : `Could not open ${p.label}.` };
  }

  return null;
}

module.exports = {
  matchSettingsAndDesktopIntent,
  runSettingsAndDesktopWorkflow
};
