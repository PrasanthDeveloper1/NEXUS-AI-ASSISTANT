'use strict';

// Declarative Windows Workflow Playbook Registry.
// Documents every pre-prepared deterministic playbook, its risk tier, Undo support,
// and matching intent categories for inspection and UI/telemetry reporting.

const PLAYBOOK_SPECS = [
  { id: 'undo_last', category: 'undo', riskLevel: 'none', undoable: false, description: 'Revert the most recent reversible Windows workflow.' },
  { id: 'set_theme', category: 'appearance', riskLevel: 'none', undoable: true, description: 'Switch Windows Light/Dark app & system theme.' },
  { id: 'night_light', category: 'appearance', riskLevel: 'none', undoable: true, description: 'Toggle Windows Night Light blue-light filter.' },
  { id: 'brightness_control', category: 'display', riskLevel: 'none', undoable: true, description: 'Adjust laptop/internal panel brightness via WMI.' },
  { id: 'display_mode', category: 'display', riskLevel: 'none', undoable: false, description: 'Switch multi-monitor mode (Extend, Clone, External, Internal).' },
  { id: 'window_snap', category: 'display', riskLevel: 'none', undoable: false, description: 'Snap active window left/right/maximize or apply Coding/Study workspace layout.' },
  { id: 'audio_control', category: 'audio', riskLevel: 'none', undoable: true, description: 'Set speaker volume percentage or mute/unmute speakers/mic via CoreAudio.' },
  { id: 'audio_switch', category: 'audio', riskLevel: 'none', undoable: true, description: 'List or switch default playback/capture endpoint via IPolicyConfig COM.' },
  { id: 'network_status', category: 'network', riskLevel: 'none', undoable: false, description: 'Inspect active adapters and link speed.' },
  { id: 'network_repair', category: 'network', riskLevel: 'none', undoable: false, description: 'Flush DNS cache and verify internet connectivity.' },
  { id: 'wifi_profile', category: 'network', riskLevel: 'none', undoable: false, description: 'List saved Wi-Fi profiles or connect to a saved SSID.' },
  { id: 'set_power_plan', category: 'power', riskLevel: 'none', undoable: true, description: 'Switch Windows power scheme (Power Saver, Balanced, High Performance).' },
  { id: 'power_action', category: 'power', riskLevel: 'firm', undoable: false, description: 'Lock workstation, sleep, restart, or shut down.' },
  { id: 'battery_health', category: 'diagnostics', riskLevel: 'none', undoable: false, description: 'Read battery charge and AC/battery status.' },
  { id: 'startup_apps', category: 'diagnostics', riskLevel: 'none', undoable: false, description: 'List Windows startup commands.' },
  { id: 'hardware_status', category: 'diagnostics', riskLevel: 'none', undoable: false, description: 'Read CPU load, RAM free/total, DXGI GPU/VRAM, and ACPI thermal sensors.' },
  { id: 'cleanup_files', category: 'maintenance', riskLevel: 'confirm', undoable: false, description: 'Clear %TEMP% expired files or empty Recycle Bin.' },
  { id: 'restore_point', category: 'maintenance', riskLevel: 'firm', undoable: false, description: 'Create a Windows System Restore checkpoint.' },
  { id: 'winget_pkg', category: 'apps', riskLevel: 'confirm', undoable: false, description: 'Search, install, upgrade, or uninstall apps via winget.' },
  { id: 'close_unresponsive', category: 'apps', riskLevel: 'confirm', undoable: false, description: 'Close unresponsive or specified non-elevated Windows apps.' },
  { id: 'defender_scan', category: 'security', riskLevel: 'confirm', undoable: false, description: 'Start a Windows Defender Quick Scan.' },
  { id: 'schedule_task', category: 'scheduler', riskLevel: 'confirm', undoable: true, description: 'List, create, or remove tasks in Windows Task Scheduler \\NEXUS folder.' },
  { id: 'archive_op', category: 'files', riskLevel: 'confirm', undoable: true, description: 'Compress or extract archives safely inside user home folder.' },
  { id: 'batch_rename', category: 'files', riskLevel: 'firm', undoable: true, description: 'Batch rename files in a home subfolder with full rename Undo.' },
  { id: 'tidy_folder', category: 'files', riskLevel: 'confirm', undoable: true, description: 'Organize Downloads/Desktop files into typed subfolders with full Undo.' },
  { id: 'read_pdf', category: 'files', riskLevel: 'none', undoable: false, description: 'Extract text from a PDF inside user home folder.' },
  { id: 'read_docx', category: 'files', riskLevel: 'none', undoable: false, description: 'Extract text from a Word (.docx) document inside user home folder.' },
  { id: 'open_local_file', category: 'files', riskLevel: 'none', undoable: false, description: 'Locate and open a local file by fuzzy name, folder, and strict file extension filter.' },
  { id: 'explorer_selection_op', category: 'files', riskLevel: 'confirm', undoable: false, description: 'Act on selected File Explorer item(s) via Shell.Application COM (copy, move, zip, properties, delete).' },
  { id: 'recycle_restore', category: 'files', riskLevel: 'none', undoable: false, description: 'Restore the most recently deleted item from the Recycle Bin via Shell COM NameSpace(10).' },
  { id: 'vdesktop_op', category: 'desktop', riskLevel: 'none', undoable: false, description: 'Create, switch, rename, or close Windows virtual desktops.' },
  { id: 'radio_toggle', category: 'devices', riskLevel: 'none', undoable: true, description: 'Toggle Windows Wi-Fi or Bluetooth radios via WinRT without Administrator elevation.' },
  { id: 'bt_audio_connect', category: 'devices', riskLevel: 'none', undoable: false, description: 'Connect paired Bluetooth audio headphones/speakers via WinRT AudioPlaybackConnection.' },
  { id: 'usb_control', category: 'devices', riskLevel: 'none', undoable: false, description: 'List removable USB drives or safely eject them.' },
  { id: 'display_dpi', category: 'display', riskLevel: 'none', undoable: false, description: 'Adjust Windows display DPI scaling percentage programmatically via CCD DisplayConfig.' },
  { id: 'app_audio_control', category: 'audio', riskLevel: 'none', undoable: false, description: 'Mute or set per-application audio volume via IAudioSessionManager2 COM.' },
  { id: 'toast_notify', category: 'notifications', riskLevel: 'none', undoable: false, description: 'Show a native Windows desktop notification.' }
];

module.exports = { PLAYBOOK_SPECS };
