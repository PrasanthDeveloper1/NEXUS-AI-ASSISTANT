'use strict';

/**
 * NEXUS External Template & Reference Catalog Importer (Stage 1)
 *
 * Fetches MIT-licensed upstream datasets (e.g. ChrisTitusTech/winutil) and
 * normalizes them into strict, parameterized, ZERO-executable-code JSON schemas
 * under companion/src/workflows/imported/.
 *
 * Security rule: NEVER copies raw PowerShell scripts (`InvokeScript`) or eval code.
 * Every WinGet ID and registry tweak is schema-validated against allowlists.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'companion', 'src', 'workflows', 'imported');

const WINUTIL_APPS_URL = 'https://raw.githubusercontent.com/ChrisTitusTech/winutil/main/config/applications.json';
const WINUTIL_TWEAKS_URL = 'https://raw.githubusercontent.com/ChrisTitusTech/winutil/main/config/tweaks.json';

const WINGET_ID_RE = /^[A-Za-z0-9._+-]+\.[A-Za-z0-9._+-]+$/;
const SAFE_CHOCO_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_REG_PATH_RE = /^HKCU:\\Software\\Microsoft\\Windows\\(?:CurrentVersion|Shell)|^HKCU:\\Software\\Policies\\Microsoft\\Windows\\|^HKCU:\\Control Panel\\/;
const SAFE_REG_NAME_RE = /^[A-Za-z0-9_]+$/;

// Curated safe user-hive WinUtil tweaks normalized to typed NEXUS action descriptors.
const SAFE_TWEAK_MAP = {
  WPFToggleHiddenFiles: {
    actionId: 'explorer_hidden_files',
    spokenTriggers: ['show hidden files', 'hide hidden files', 'hidden files'],
    handler: 'registry_dword_toggle',
    refreshShell: true,
    note: 'Windows Registry Hidden=1 shows hidden items, Hidden=2 hides them'
  },
  WPFToggleShowExt: {
    actionId: 'explorer_file_extensions',
    spokenTriggers: ['show file extensions', 'show file name extensions', 'hide file extensions'],
    handler: 'registry_dword_toggle',
    refreshShell: true
  },
  WPFToggleDarkMode: {
    actionId: 'appearance_dark_mode',
    spokenTriggers: ['dark mode', 'light mode', 'dark theme', 'light theme'],
    handler: 'registry_dword_toggle',
    refreshShell: true
  },
  WPFToggleGameMode: {
    actionId: 'windows_game_mode',
    spokenTriggers: ['game mode', 'enable game mode', 'disable game mode'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleTaskbarAlignment: {
    actionId: 'taskbar_alignment',
    spokenTriggers: ['left align taskbar', 'center taskbar icons', 'taskbar alignment'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleTaskbarSearch: {
    actionId: 'taskbar_search_icon',
    spokenTriggers: ['hide taskbar search', 'show taskbar search'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleTaskView: {
    actionId: 'taskbar_task_view_icon',
    spokenTriggers: ['hide task view button', 'show task view button'],
    handler: 'registry_dword_toggle'
  },
  WPFTweaksEndTaskOnTaskbar: {
    actionId: 'taskbar_end_task_option',
    spokenTriggers: ['enable end task on taskbar', 'end task right click'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleScrollbars: {
    actionId: 'accessibility_always_show_scrollbars',
    spokenTriggers: ['always show scrollbars', 'scrollbars visible'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleStickyKeys: {
    actionId: 'accessibility_sticky_keys',
    spokenTriggers: ['disable sticky keys', 'enable sticky keys', 'sticky keys'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleWindowSnapping: {
    actionId: 'window_snapping_setting',
    spokenTriggers: ['enable window snapping', 'disable window snapping'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleMouseAcceleration: {
    actionId: 'mouse_acceleration',
    spokenTriggers: ['disable mouse acceleration', 'enable mouse acceleration'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleBingSearch: {
    actionId: 'start_bing_search',
    spokenTriggers: ['disable bing search in start', 'enable bing search in start'],
    handler: 'registry_dword_toggle'
  },
  WPFToggleBatteryPercentage: {
    actionId: 'tray_battery_percentage',
    spokenTriggers: ['show battery percentage'],
    handler: 'registry_dword_toggle'
  }
};

// Extra spoken aliases for popular apps where spoken name differs from WinGet/UI display name.
const EXTRA_APP_ALIASES = {
  vscode: ['vs code', 'visual studio code', 'code'],
  chrome: ['google chrome', 'chrome'],
  firefox: ['mozilla firefox', 'firefox'],
  edge: ['microsoft edge', 'edge'],
  vlc: ['vlc', 'vlc media player'],
  spotify: ['spotify'],
  discord: ['discord'],
  slack: ['slack'],
  teams: ['microsoft teams', 'teams', 'ms teams'],
  whatsapp: ['whatsapp', 'whats app'],
  '7zip': ['7zip', '7-zip', 'seven zip'],
  obs: ['obs', 'obs studio'],
  git: ['git', 'git for windows'],
  python3: ['python', 'python 3'],
  nodejs: ['nodejs', 'node.js', 'node'],
  powertoys: ['powertoys', 'microsoft powertoys'],
  notepadplusplus: ['notepad++', 'notepad plus plus'],
  terminal: ['windows terminal', 'terminal'],
  audacity: ['audacity'],
  gimp: ['gimp'],
  blender: ['blender'],
  steam: ['steam'],
  zoom: ['zoom'],
  notion: ['notion']
};

function parseLenientJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    // PowerShell-authored JSON (like winutil tweaks.json) occasionally embeds literal
    // newlines/tabs inside string values; escape unescaped control characters inside strings.
    let out = '';
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\' && inStr) { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = !inStr; out += ch; continue; }
      if (inStr && ch.charCodeAt(0) < 0x20) {
        if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else out += ' ';
        continue;
      }
      out += ch;
    }
    return JSON.parse(out);
  }
}

async function fetchJsonStrict(url, timeoutMs = 15000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'NEXUS-Template-Importer/0.2' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const data = parseLenientJson(text);
    return { data, offlineFallback: false };
  } catch (err) {
    return { data: null, offlineFallback: true, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

function buildAliases(key, name, choco) {
  const set = new Set();
  const add = (s) => {
    const clean = String(s || '').trim().toLowerCase();
    if (clean && clean.length >= 2) set.add(clean);
  };
  add(name);
  add(key);
  add(choco);
  add(String(name || '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim());
  const normKey = String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (EXTRA_APP_ALIASES[normKey]) {
    for (const a of EXTRA_APP_ALIASES[normKey]) add(a);
  }
  return Array.from(set);
}

function normalizeWinutilApps(raw) {
  const apps = [];
  if (!raw || typeof raw !== 'object') return apps;
  for (const [key, item] of Object.entries(raw)) {
    if (!item || typeof item !== 'object') continue;
    const rawWinget = String(item.winget || '').trim().split(';')[0].trim();
    if (!rawWinget || rawWinget === 'na' || !WINGET_ID_RE.test(rawWinget)) continue;
    const name = String(item.content || key).trim();
    const chocoRaw = String(item.choco || '').trim();
    const chocoId = SAFE_CHOCO_RE.test(chocoRaw) && chocoRaw !== 'na' ? chocoRaw : null;
    apps.push({
      key,
      name,
      wingetId: rawWinget,
      chocoId,
      category: String(item.category || 'Utilities').trim(),
      description: String(item.description || '').trim(),
      aliases: buildAliases(key, name, chocoId)
    });
  }
  apps.sort((a, b) => a.name.localeCompare(b.name));
  return apps;
}

function sanitizeRegistryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const regPath = String(entry.Path || '').trim();
  const name = String(entry.Name || '').trim();
  const type = String(entry.Type || '').trim();
  if (!SAFE_REG_PATH_RE.test(regPath)) return null;
  if (!SAFE_REG_NAME_RE.test(name)) return null;
  if (type !== 'DWord') return null;

  const parseVal = (v) => {
    const s = String(v ?? '').trim();
    if (s === '<RemoveEntry>') return '<RemoveEntry>';
    if (/^-?\d+$/.test(s)) return Number(s);
    return null;
  };
  const onValue = parseVal(entry.Value);
  const offValue = parseVal(entry.OriginalValue);
  if (onValue === null || offValue === null) return null;

  return {
    hive: 'HKCU',
    path: regPath,
    name,
    type: 'DWord',
    onValue,
    offValue
  };
}

function normalizeWinutilTweaks(raw) {
  const tweaks = [];
  if (!raw || typeof raw !== 'object') return tweaks;
  for (const [key, spec] of Object.entries(SAFE_TWEAK_MAP)) {
    const src = raw[key];
    if (!src || typeof src !== 'object') continue;
    const rawEntries = Array.isArray(src.registry) ? src.registry : (src.registry ? [src.registry] : []);
    const registryOps = rawEntries.map(sanitizeRegistryEntry).filter(Boolean);
    if (!registryOps.length) continue;

    // Fix known Windows Explorer semantic quirk: Hidden=1 shows hidden files, Hidden=2 hides them.
    if (key === 'WPFToggleHiddenFiles' && registryOps[0].name === 'Hidden') {
      registryOps[0].onValue = 1;
      registryOps[0].offValue = 2;
    }

    tweaks.push({
      id: spec.actionId,
      sourceKey: key,
      title: String(src.Content || key).trim(),
      category: String(src.category || 'Customize').trim(),
      description: String(src.Description || '').trim(),
      handler: spec.handler,
      refreshShell: !!spec.refreshShell,
      spokenTriggers: spec.spokenTriggers,
      registryOps
    });
  }
  return tweaks;
}

function buildMsSettingsUris() {
  return [
    { id: 'settings_home', uri: 'ms-settings:', category: 'general', aliases: ['windows settings', 'open settings', 'settings'] },
    { id: 'display', uri: 'ms-settings:display', category: 'display', aliases: ['display settings', 'screen resolution', 'display scaling'] },
    { id: 'nightlight', uri: 'ms-settings:nightlight', category: 'display', aliases: ['night light settings', 'blue light settings'] },
    { id: 'hdr', uri: 'ms-settings:display-advancedgraphics', category: 'display', aliases: ['hdr settings', 'graphics settings'] },
    { id: 'sound', uri: 'ms-settings:sound', category: 'audio', aliases: ['sound settings', 'audio settings'] },
    { id: 'volume_mixer', uri: 'ms-settings:apps-volume', category: 'audio', aliases: ['volume mixer', 'app volume preferences'] },
    { id: 'notifications', uri: 'ms-settings:notifications', category: 'notifications', aliases: ['notification settings', 'notifications', 'do not disturb settings'] },
    { id: 'focus_assist', uri: 'ms-settings:quiethours', category: 'notifications', aliases: ['focus assist', 'quiet hours'] },
    { id: 'power_sleep', uri: 'ms-settings:powersleep', category: 'power', aliases: ['power and sleep', 'sleep timeout', 'screen timeout'] },
    { id: 'battery', uri: 'ms-settings:batterysaver', category: 'power', aliases: ['battery settings', 'battery saver'] },
    { id: 'storage', uri: 'ms-settings:storagesense', category: 'system', aliases: ['storage settings', 'disk storage', 'storage sense'] },
    { id: 'multitasking', uri: 'ms-settings:multitasking', category: 'system', aliases: ['multitasking settings', 'snap windows settings'] },
    { id: 'clipboard', uri: 'ms-settings:clipboard', category: 'system', aliases: ['clipboard settings'] },
    { id: 'about', uri: 'ms-settings:about', category: 'system', aliases: ['about pc', 'system specs', 'windows version'] },
    { id: 'bluetooth', uri: 'ms-settings:bluetooth', category: 'devices', aliases: ['bluetooth settings', 'bluetooth devices', 'pair bluetooth'] },
    { id: 'printers', uri: 'ms-settings:printers', category: 'devices', aliases: ['printers and scanners', 'printer settings', 'add printer'] },
    { id: 'mouse', uri: 'ms-settings:mousetouchpad', category: 'devices', aliases: ['mouse settings'] },
    { id: 'touchpad', uri: 'ms-settings:devices-touchpad', category: 'devices', aliases: ['touchpad settings'] },
    { id: 'usb', uri: 'ms-settings:usb', category: 'devices', aliases: ['usb settings'] },
    { id: 'wifi', uri: 'ms-settings:network-wifi', category: 'network', aliases: ['wifi settings', 'wi-fi settings', 'wireless networks'] },
    { id: 'ethernet', uri: 'ms-settings:network-ethernet', category: 'network', aliases: ['ethernet settings', 'wired network'] },
    { id: 'airplane', uri: 'ms-settings:network-airplanemode', category: 'network', aliases: ['airplane mode', 'flight mode'] },
    { id: 'vpn', uri: 'ms-settings:network-vpn', category: 'network', aliases: ['vpn settings'] },
    { id: 'hotspot', uri: 'ms-settings:network-mobilehotspot', category: 'network', aliases: ['mobile hotspot', 'wifi hotspot'] },
    { id: 'proxy', uri: 'ms-settings:network-proxy', category: 'network', aliases: ['proxy settings'] },
    { id: 'personalization', uri: 'ms-settings:personalization', category: 'personalization', aliases: ['personalization settings'] },
    { id: 'background', uri: 'ms-settings:personalization-background', category: 'personalization', aliases: ['desktop wallpaper', 'background settings', 'wallpaper'] },
    { id: 'colors', uri: 'ms-settings:colors', category: 'personalization', aliases: ['accent color', 'theme colors', 'windows colors'] },
    { id: 'lockscreen', uri: 'ms-settings:lockscreen', category: 'personalization', aliases: ['lock screen wallpaper', 'lock screen settings'] },
    { id: 'themes', uri: 'ms-settings:themes', category: 'personalization', aliases: ['windows themes'] },
    { id: 'taskbar', uri: 'ms-settings:taskbar', category: 'personalization', aliases: ['taskbar settings'] },
    { id: 'installed_apps', uri: 'ms-settings:appsfeatures', category: 'apps', aliases: ['installed apps', 'apps and features', 'uninstall apps'] },
    { id: 'default_apps', uri: 'ms-settings:defaultapps', category: 'apps', aliases: ['default apps', 'default browser', 'file associations'] },
    { id: 'startup_apps', uri: 'ms-settings:startupapps', category: 'apps', aliases: ['startup applications', 'startup apps'] },
    { id: 'accounts', uri: 'ms-settings:yourinfo', category: 'accounts', aliases: ['account settings', 'user account'] },
    { id: 'signin_options', uri: 'ms-settings:signinoptions', category: 'accounts', aliases: ['sign in options', 'windows hello', 'pin settings'] },
    { id: 'date_time', uri: 'ms-settings:dateandtime', category: 'time', aliases: ['date and time settings', 'time zone', 'clock settings'] },
    { id: 'region_language', uri: 'ms-settings:regionlanguage', category: 'time', aliases: ['language and region', 'keyboard layout', 'input language'] },
    { id: 'ease_access', uri: 'ms-settings:easeofaccess', category: 'accessibility', aliases: ['accessibility settings', 'ease of access'] },
    { id: 'magnifier', uri: 'ms-settings:easeofaccess-magnifier', category: 'accessibility', aliases: ['magnifier settings'] },
    { id: 'narrator', uri: 'ms-settings:easeofaccess-narrator', category: 'accessibility', aliases: ['narrator settings'] },
    { id: 'high_contrast', uri: 'ms-settings:easeofaccess-highcontrast', category: 'accessibility', aliases: ['high contrast mode', 'contrast themes'] },
    { id: 'captions', uri: 'ms-settings:easeofaccess-closedcaptioning', category: 'accessibility', aliases: ['live captions', 'closed captions'] },
    { id: 'windows_update', uri: 'ms-settings:windowsupdate', category: 'update', aliases: ['windows update', 'check for updates'] },
    { id: 'defender_security', uri: 'ms-settings:windowsdefender', category: 'security', aliases: ['windows security', 'defender settings'] },
    { id: 'recovery', uri: 'ms-settings:recovery', category: 'update', aliases: ['recovery settings', 'reset pc'] }
  ];
}

function buildAppShortcuts() {
  return {
    windows_shell: {
      process: 'explorer.exe',
      title: 'Windows 11 Shell & Explorer',
      actions: {
        start_menu: { keys: 'win', desc: 'Open Start menu' },
        show_desktop: { keys: 'win+d', desc: 'Toggle desktop' },
        minimize_all: { keys: 'win+m', desc: 'Minimize all windows' },
        restore_all: { keys: 'win+shift+m', desc: 'Restore minimized windows' },
        task_view: { keys: 'win+tab', desc: 'Open Task View' },
        new_virtual_desktop: { keys: 'win+ctrl+d', desc: 'Create virtual desktop' },
        next_virtual_desktop: { keys: 'win+ctrl+right', desc: 'Next virtual desktop' },
        prev_virtual_desktop: { keys: 'win+ctrl+left', desc: 'Previous virtual desktop' },
        close_virtual_desktop: { keys: 'win+ctrl+f4', desc: 'Close virtual desktop' },
        clipboard_history: { keys: 'win+v', desc: 'Open Clipboard History' },
        emoji_panel: { keys: 'win+oem_period', desc: 'Open Emoji Panel' },
        quick_settings: { keys: 'win+a', desc: 'Open Quick Settings' },
        notification_center: { keys: 'win+n', desc: 'Open Notification Center' },
        run_dialog: { keys: 'win+r', desc: 'Open Run dialog' },
        file_explorer: { keys: 'win+e', desc: 'Open File Explorer' },
        task_manager: { keys: 'ctrl+shift+escape', desc: 'Open Task Manager' },
        magnifier_on: { keys: 'win+oem_plus', desc: 'Open/Zoom Magnifier' },
        narrator_toggle: { keys: 'ctrl+win+enter', desc: 'Toggle Narrator' },
        live_captions: { keys: 'win+ctrl+l', desc: 'Toggle Live Captions' },
        color_filters: { keys: 'win+ctrl+c', desc: 'Toggle Color Filters' },
        new_folder: { keys: 'ctrl+shift+n', desc: 'Create new folder in Explorer' },
        rename_selected: { keys: 'f2', desc: 'Rename selected item' },
        properties: { keys: 'alt+enter', desc: 'Open Properties dialog' },
        address_bar: { keys: 'ctrl+l', desc: 'Focus address bar' },
        search_box: { keys: 'ctrl+f', desc: 'Focus folder search box' },
        permanent_delete: { keys: 'shift+delete', desc: 'Permanently delete selected item (requires confirmation)' }
      }
    },
    'chrome.exe': {
      title: 'Google Chrome',
      actions: {
        new_tab: { keys: 'ctrl+t', desc: 'New tab' },
        close_tab: { keys: 'ctrl+w', desc: 'Close tab' },
        reopen_tab: { keys: 'ctrl+shift+t', desc: 'Reopen closed tab' },
        next_tab: { keys: 'ctrl+tab', desc: 'Next tab' },
        prev_tab: { keys: 'ctrl+shift+tab', desc: 'Previous tab' },
        new_incognito: { keys: 'ctrl+shift+n', desc: 'Incognito window' },
        address_bar: { keys: 'ctrl+l', desc: 'Focus address bar' },
        find_in_page: { keys: 'ctrl+f', desc: 'Find on page' },
        bookmark_page: { keys: 'ctrl+d', desc: 'Bookmark current page' },
        bookmarks_manager: { keys: 'ctrl+shift+o', desc: 'Bookmarks manager' },
        history: { keys: 'ctrl+h', desc: 'Open history' },
        downloads: { keys: 'ctrl+j', desc: 'Open downloads' },
        devtools: { keys: 'ctrl+shift+i', desc: 'Toggle DevTools' },
        zoom_in: { keys: 'ctrl+oem_plus', desc: 'Zoom in' },
        zoom_out: { keys: 'ctrl+oem_minus', desc: 'Zoom out' },
        zoom_reset: { keys: 'ctrl+0', desc: 'Reset zoom' },
        reload: { keys: 'ctrl+r', desc: 'Reload page' }
      }
    },
    'msedge.exe': {
      title: 'Microsoft Edge',
      actions: {
        new_tab: { keys: 'ctrl+t', desc: 'New tab' },
        close_tab: { keys: 'ctrl+w', desc: 'Close tab' },
        reopen_tab: { keys: 'ctrl+shift+t', desc: 'Reopen closed tab' },
        address_bar: { keys: 'ctrl+l', desc: 'Focus address bar' },
        find_in_page: { keys: 'ctrl+f', desc: 'Find on page' },
        history: { keys: 'ctrl+h', desc: 'History' },
        downloads: { keys: 'ctrl+j', desc: 'Downloads' },
        read_aloud: { keys: 'ctrl+shift+u', desc: 'Toggle Read Aloud' }
      }
    },
    'firefox.exe': {
      title: 'Mozilla Firefox',
      actions: {
        new_tab: { keys: 'ctrl+t', desc: 'New tab' },
        close_tab: { keys: 'ctrl+w', desc: 'Close tab' },
        reopen_tab: { keys: 'ctrl+shift+t', desc: 'Reopen closed tab' },
        private_window: { keys: 'ctrl+shift+p', desc: 'New Private Window' },
        address_bar: { keys: 'ctrl+l', desc: 'Focus address bar' },
        downloads: { keys: 'ctrl+shift+y', desc: 'Open Downloads' }
      }
    },
    'code.exe': {
      title: 'Visual Studio Code',
      actions: {
        command_palette: { keys: 'ctrl+shift+p', desc: 'Command Palette' },
        quick_open: { keys: 'ctrl+p', desc: 'Quick Open file' },
        search_files: { keys: 'ctrl+shift+f', desc: 'Search across files' },
        toggle_terminal: { keys: 'ctrl+oem_3', desc: 'Toggle integrated terminal' },
        toggle_sidebar: { keys: 'ctrl+b', desc: 'Toggle primary sidebar' },
        save: { keys: 'ctrl+s', desc: 'Save file' },
        format_doc: { keys: 'shift+alt+f', desc: 'Format document' },
        split_editor: { keys: 'ctrl+oem_5', desc: 'Split editor' },
        source_control: { keys: 'ctrl+shift+g', desc: 'Open Source Control view' }
      }
    },
    'winword.exe': {
      title: 'Microsoft Word',
      actions: {
        new_doc: { keys: 'ctrl+n', desc: 'New document' },
        save: { keys: 'ctrl+s', desc: 'Save document' },
        find: { keys: 'ctrl+f', desc: 'Navigation / Find' },
        replace: { keys: 'ctrl+h', desc: 'Find and Replace' },
        bold: { keys: 'ctrl+b', desc: 'Bold' },
        italic: { keys: 'ctrl+i', desc: 'Italic' },
        underline: { keys: 'ctrl+u', desc: 'Underline' },
        undo: { keys: 'ctrl+z', desc: 'Undo' },
        redo: { keys: 'ctrl+y', desc: 'Redo' },
        print: { keys: 'ctrl+p', desc: 'Print / Export PDF view' }
      }
    },
    'excel.exe': {
      title: 'Microsoft Excel',
      actions: {
        new_workbook: { keys: 'ctrl+n', desc: 'New workbook' },
        save: { keys: 'ctrl+s', desc: 'Save workbook' },
        find: { keys: 'ctrl+f', desc: 'Find in sheet' },
        autosum: { keys: 'alt+oem_plus', desc: 'Insert AutoSum' },
        create_table: { keys: 'ctrl+t', desc: 'Create Table' },
        toggle_filter: { keys: 'ctrl+shift+l', desc: 'Toggle AutoFilter' },
        new_sheet: { keys: 'shift+f11', desc: 'Insert new worksheet' },
        chart_sheet: { keys: 'f11', desc: 'Create chart' }
      }
    },
    'powerpnt.exe': {
      title: 'Microsoft PowerPoint',
      actions: {
        new_slide: { keys: 'ctrl+m', desc: 'New slide' },
        start_slideshow: { keys: 'f5', desc: 'Start presentation from beginning' },
        current_slide: { keys: 'shift+f5', desc: 'Start presentation from current slide' },
        duplicate_slide: { keys: 'ctrl+d', desc: 'Duplicate slide' },
        save: { keys: 'ctrl+s', desc: 'Save presentation' }
      }
    },
    'outlook.exe': {
      title: 'Microsoft Outlook',
      actions: {
        new_email: { keys: 'ctrl+n', desc: 'Compose new message' },
        reply: { keys: 'ctrl+r', desc: 'Reply to email' },
        reply_all: { keys: 'ctrl+shift+r', desc: 'Reply all' },
        forward: { keys: 'ctrl+f', desc: 'Forward email' },
        mail_view: { keys: 'ctrl+1', desc: 'Switch to Mail' },
        calendar_view: { keys: 'ctrl+2', desc: 'Switch to Calendar' },
        contacts_view: { keys: 'ctrl+3', desc: 'Switch to People' },
        search_mail: { keys: 'ctrl+e', desc: 'Focus Outlook search' }
      }
    },
    'notepad.exe': {
      title: 'Windows Notepad',
      actions: {
        new_tab: { keys: 'ctrl+n', desc: 'New tab' },
        save: { keys: 'ctrl+s', desc: 'Save file' },
        save_as: { keys: 'ctrl+shift+s', desc: 'Save As' },
        find: { keys: 'ctrl+f', desc: 'Find' },
        replace: { keys: 'ctrl+h', desc: 'Replace' },
        zoom_in: { keys: 'ctrl+oem_plus', desc: 'Zoom in' },
        zoom_out: { keys: 'ctrl+oem_minus', desc: 'Zoom out' }
      }
    },
    'windowsterminal.exe': {
      title: 'Windows Terminal',
      actions: {
        new_tab: { keys: 'ctrl+shift+t', desc: 'New shell tab' },
        close_tab: { keys: 'ctrl+shift+w', desc: 'Close pane/tab' },
        split_right: { keys: 'alt+shift+oem_plus', desc: 'Split pane vertically' },
        split_down: { keys: 'alt+shift+oem_minus', desc: 'Split pane horizontally' },
        find: { keys: 'ctrl+shift+f', desc: 'Find in terminal' },
        copy: { keys: 'ctrl+shift+c', desc: 'Copy selection' },
        paste: { keys: 'ctrl+shift+v', desc: 'Paste' }
      }
    },
    'whatsapp.exe': {
      title: 'WhatsApp Desktop',
      actions: {
        new_chat: { keys: 'ctrl+n', desc: 'Start new chat' },
        search_chats: { keys: 'ctrl+f', desc: 'Search chats' },
        search_in_chat: { keys: 'ctrl+shift+f', desc: 'Search messages inside chat' },
        next_chat: { keys: 'ctrl+tab', desc: 'Next chat' },
        prev_chat: { keys: 'ctrl+shift+tab', desc: 'Previous chat' },
        archive_chat: { keys: 'ctrl+e', desc: 'Archive chat' }
      }
    },
    'ms-teams.exe': {
      title: 'Microsoft Teams',
      actions: {
        search: { keys: 'ctrl+e', desc: 'Search Teams' },
        new_chat: { keys: 'ctrl+n', desc: 'New chat' },
        toggle_mute: { keys: 'ctrl+shift+m', desc: 'Toggle mic mute in call' },
        toggle_camera: { keys: 'ctrl+shift+o', desc: 'Toggle camera in call' },
        raise_hand: { keys: 'ctrl+shift+k', desc: 'Raise/lower hand' },
        activity: { keys: 'ctrl+1', desc: 'Open Activity' },
        chat: { keys: 'ctrl+2', desc: 'Open Chat' },
        calendar: { keys: 'ctrl+4', desc: 'Open Calendar' }
      }
    },
    'discord.exe': {
      title: 'Discord',
      actions: {
        quick_switcher: { keys: 'ctrl+k', desc: 'Quick switcher' },
        toggle_mute: { keys: 'ctrl+shift+m', desc: 'Mute microphone' },
        toggle_deafen: { keys: 'ctrl+shift+d', desc: 'Toggle deafen' },
        search: { keys: 'ctrl+f', desc: 'Search channel' }
      }
    },
    'slack.exe': {
      title: 'Slack',
      actions: {
        quick_switcher: { keys: 'ctrl+k', desc: 'Jump to channel/DM' },
        search: { keys: 'ctrl+g', desc: 'Search workspace' },
        new_message: { keys: 'ctrl+n', desc: 'Compose message' },
        threads: { keys: 'ctrl+shift+t', desc: 'Open Threads' }
      }
    },
    'spotify.exe': {
      title: 'Spotify',
      actions: {
        play_pause: { keys: 'space', desc: 'Play or pause track' },
        next_track: { keys: 'ctrl+right', desc: 'Next track' },
        prev_track: { keys: 'ctrl+left', desc: 'Previous track' },
        search: { keys: 'ctrl+k', desc: 'Search Spotify' },
        volume_up: { keys: 'ctrl+up', desc: 'Increase Spotify volume' },
        volume_down: { keys: 'ctrl+down', desc: 'Decrease Spotify volume' },
        like_song: { keys: 'alt+shift+b', desc: 'Like current song' }
      }
    },
    'vlc.exe': {
      title: 'VLC Media Player',
      actions: {
        play_pause: { keys: 'space', desc: 'Play or pause' },
        fullscreen: { keys: 'f', desc: 'Toggle fullscreen' },
        mute: { keys: 'm', desc: 'Mute audio' },
        open_file: { keys: 'ctrl+o', desc: 'Open media file' },
        faster: { keys: 'oem_4', desc: 'Playback speed up/normal' }
      }
    },
    'obs64.exe': {
      title: 'OBS Studio',
      actions: {
        settings: { keys: 'ctrl+comma', desc: 'Open OBS settings' },
        toggle_mute_hint: { keys: 'space', desc: 'UI control focus action' }
      }
    },
    'mspaint.exe': {
      title: 'Microsoft Paint',
      actions: {
        new_canvas: { keys: 'ctrl+n', desc: 'New canvas' },
        open: { keys: 'ctrl+o', desc: 'Open image' },
        save: { keys: 'ctrl+s', desc: 'Save image' },
        resize: { keys: 'ctrl+w', desc: 'Resize and skew dialog' },
        undo: { keys: 'ctrl+z', desc: 'Undo' }
      }
    },
    'photos.exe': {
      title: 'Windows Photos',
      actions: {
        next_photo: { keys: 'right', desc: 'Next photo' },
        prev_photo: { keys: 'left', desc: 'Previous photo' },
        edit_photo: { keys: 'ctrl+e', desc: 'Edit image' },
        rotate: { keys: 'ctrl+r', desc: 'Rotate 90 deg' },
        zoom_in: { keys: 'ctrl+oem_plus', desc: 'Zoom in' },
        zoom_out: { keys: 'ctrl+oem_minus', desc: 'Zoom out' }
      }
    },
    'snippingtool.exe': {
      title: 'Snipping Tool',
      actions: {
        new_snip: { keys: 'ctrl+n', desc: 'New capture' },
        save: { keys: 'ctrl+s', desc: 'Save capture' },
        copy: { keys: 'ctrl+c', desc: 'Copy capture to clipboard' }
      }
    },
    'systemsettings.exe': {
      title: 'Windows Settings',
      actions: {
        search_settings: { keys: 'ctrl+f', desc: 'Focus Settings search box' },
        go_back: { keys: 'alt+left', desc: 'Go back in Settings' }
      }
    },
    'calculatorapp.exe': {
      title: 'Windows Calculator',
      actions: {
        standard_mode: { keys: 'alt+1', desc: 'Standard calculator' },
        scientific_mode: { keys: 'alt+2', desc: 'Scientific calculator' },
        programmer_mode: { keys: 'alt+3', desc: 'Programmer calculator' },
        clear: { keys: 'escape', desc: 'Clear' }
      }
    },
    'taskmgr.exe': {
      title: 'Windows Task Manager',
      actions: {
        search_process: { keys: 'alt+f', desc: 'Search processes' },
        end_task: { keys: 'delete', desc: 'End selected task' },
        run_new_task: { keys: 'alt+n', desc: 'Run new task' }
      }
    },
    'magnify.exe': {
      title: 'Windows Magnifier',
      actions: {
        zoom_in: { keys: 'win+oem_plus', desc: 'Zoom in' },
        zoom_out: { keys: 'win+oem_minus', desc: 'Zoom out' },
        close_magnifier: { keys: 'win+escape', desc: 'Exit Magnifier' }
      }
    }
  };
}

function assertNoUnsafeStrings(obj, label) {
  const txt = JSON.stringify(obj);
  const bad = ['Invoke-Expression', 'iex ', 'irm ', 'DownloadString', 'eval(', '<script'];
  for (const token of bad) {
    if (txt.includes(token)) {
      throw new Error(`Security check failed for ${label}: prohibited token "${token}" detected`);
    }
  }
}

function readExistingNormalized(filePath, key) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && Array.isArray(parsed[key]) && parsed[key].length > 0) return parsed;
    }
  } catch (_) {}
  return null;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Clean up any raw upstream cache files so zero unvalidated scripts sit in companion/.
  for (const stale of ['.cache-winutil-apps.json', '.cache-winutil-tweaks.json']) {
    try { fs.unlinkSync(path.join(OUT_DIR, stale)); } catch (_) {}
  }

  const appsFile = path.join(OUT_DIR, 'winutil-apps.json');
  const tweaksFile = path.join(OUT_DIR, 'winutil-tweaks.json');

  const appsFetch = await fetchJsonStrict(WINUTIL_APPS_URL);
  const existingApps = readExistingNormalized(appsFile, 'apps');
  const normalizedApps = appsFetch.data
    ? normalizeWinutilApps(appsFetch.data)
    : (existingApps ? existingApps.apps : []);

  const tweaksFetch = await fetchJsonStrict(WINUTIL_TWEAKS_URL);
  const existingTweaks = readExistingNormalized(tweaksFile, 'tweaks');
  const normalizedTweaks = tweaksFetch.data
    ? normalizeWinutilTweaks(tweaksFetch.data)
    : (existingTweaks ? existingTweaks.tweaks : []);

  const settingsUris = buildMsSettingsUris();
  const appShortcuts = buildAppShortcuts();

  const appsOut = {
    version: 1,
    source: 'ChrisTitusTech/winutil (MIT normalized schema)',
    fetchedAt: new Date().toISOString(),
    offlineFallback: !appsFetch.data,
    count: normalizedApps.length,
    apps: normalizedApps
  };
  const tweaksOut = {
    version: 1,
    source: 'ChrisTitusTech/winutil (HKCU DWord safe allowlist)',
    fetchedAt: new Date().toISOString(),
    offlineFallback: !tweaksFetch.data,
    count: normalizedTweaks.length,
    tweaks: normalizedTweaks
  };
  const urisOut = {
    version: 1,
    source: 'Windows 11 ms-settings URI Registry',
    count: settingsUris.length,
    uris: settingsUris
  };
  const shortcutsOut = {
    version: 1,
    source: 'NEXUS Normalized Windows App Shortcuts',
    appCount: Object.keys(appShortcuts).length,
    apps: appShortcuts
  };

  assertNoUnsafeStrings(appsOut, 'winutil-apps.json');
  assertNoUnsafeStrings(tweaksOut, 'winutil-tweaks.json');
  assertNoUnsafeStrings(urisOut, 'ms-settings-uris.json');
  assertNoUnsafeStrings(shortcutsOut, 'app-shortcuts.json');

  fs.writeFileSync(appsFile, JSON.stringify(appsOut, null, 2), 'utf8');
  fs.writeFileSync(tweaksFile, JSON.stringify(tweaksOut, null, 2), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'ms-settings-uris.json'), JSON.stringify(urisOut, null, 2), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'app-shortcuts.json'), JSON.stringify(shortcutsOut, null, 2), 'utf8');

  console.log(JSON.stringify({
    ok: true,
    apps: normalizedApps.length,
    tweaks: normalizedTweaks.length,
    msSettingsUris: settingsUris.length,
    shortcutApps: Object.keys(appShortcuts).length,
    offlineApps: !appsFetch.data,
    offlineTweaks: !tweaksFetch.data
  }));
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[import-templates] fatal:', err.message);
    process.exit(1);
  });
}

module.exports = { normalizeWinutilApps, normalizeWinutilTweaks, buildMsSettingsUris, buildAppShortcuts };
