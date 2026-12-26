'use strict';

// Unified Native Windows Bridge backed by the persistent C# FlaUI / Win32 / WinRT / COM sidecar.
// Provides fast cached Win32 read ops cleanly isolated from write/input ops (readOnlyView for probe.js).

const { createFlauiReader } = require('./flaui-reader');

function createNativeBridge(opts = {}) {
  const reader = createFlauiReader(opts);
  return {
    available: () => reader.available(),
    call: (...a) => reader.call(...a),
    read: (...a) => reader.read(...a),
    // Probe / Read-Only Operations
    fg: (timeoutMs = 1500) => reader.request({ op: 'fg' }, timeoutMs),
    winList: (ignorePid = 0, timeoutMs = 2000) => reader.request({ op: 'win.list', ignorePid }, timeoutMs),
    winFind: (query, process, ignorePid = 0, timeoutMs = 2000) => reader.request({ op: 'win.find', query, process, ignorePid }, timeoutMs),
    uiaList: (hwnd, timeoutMs = 2200) => reader.read(hwnd, timeoutMs),
    uiaFromPoint: (x, y, timeoutMs = 1500) => reader.request({ op: 'uia.frompoint', x, y }, timeoutMs),
    uiaFind: (hwnd, optsObj = {}, timeoutMs = 2500) => reader.request({ op: 'uia.find', hwnd, ...optsObj }, timeoutMs),
    uiaText: (hwnd, timeoutMs = 2000) => reader.request({ op: 'uia.text', hwnd }, timeoutMs),
    uiaSelection: (hwnd, timeoutMs = 2000) => reader.request({ op: 'uia.selection', hwnd }, timeoutMs),
    appInspect: (hwnd = 0, timeoutMs = 2800) => reader.request({ op: 'app.inspect', hwnd }, timeoutMs),
    screenCapture: (destPath = '', timeoutMs = 3000) => reader.request({ op: 'screen.capture', path: destPath }, timeoutMs),
    watchStart: (timeoutMs = 1500) => reader.request({ op: 'watch.start' }, timeoutMs),
    watchStop: (timeoutMs = 1500) => reader.request({ op: 'watch.stop' }, timeoutMs),
    onEvent: (fn) => reader.onEvent(fn),

    // Window & Input Control (Actions only — excluded from readOnlyView)
    uiaAct: (hwnd, act, timeoutMs = 3000) => reader.act(hwnd, act, timeoutMs),
    winActivate: ({ hwnd = 0, query = '' } = {}, timeoutMs = 2000) => reader.request({ op: 'win.activate', hwnd, query }, timeoutMs),
    winClose: (hwnd = 0, timeoutMs = 2000) => reader.request({ op: 'win.close', hwnd }, timeoutMs),
    winSnap: (layout = 'left', hwnd = 0, timeoutMs = 2000) => reader.request({ op: 'win.snap', layout, hwnd }, timeoutMs),
    vdesktop: (action = 'list', name = '', timeoutMs = 2500) => reader.request({ op: 'vdesktop', action, name }, timeoutMs),
    inputClick: ({ x, y, button = 'left', double = false }, timeoutMs = 2000) => reader.request({ op: 'input.click', x, y, button, double }, timeoutMs),
    inputMove: ({ x, y }, timeoutMs = 1500) => reader.request({ op: 'input.move', x, y }, timeoutMs),
    inputDrag: ({ x1, y1, x2, y2, steps = 10 }, timeoutMs = 3000) => reader.request({ op: 'input.drag', x1, y1, x2, y2, steps }, timeoutMs),
    inputScroll: ({ x = 0, y = 0, deltaY = 0, deltaX = 0 }, timeoutMs = 1500) => reader.request({ op: 'input.scroll', x, y, deltaY, deltaX }, timeoutMs),
    inputText: ({ text, enter = false }, timeoutMs = 3000) => reader.request({ op: 'input.text', text, enter }, timeoutMs),
    inputChord: (keys, timeoutMs = 2000) => reader.request({ op: 'input.chord', keys }, timeoutMs),
    inputCopy: (timeoutMs = 2000) => reader.request({ op: 'input.copy' }, timeoutMs),

    // System, Display, Audio, Radios, Devices
    gpu: (timeoutMs = 3500) => reader.request({ op: 'gpu' }, timeoutMs),
    cpuTemp: (timeoutMs = 3500) => reader.request({ op: 'cpu.temp' }, timeoutMs),
    theme: (mode = 'get', timeoutMs = 2000) => reader.request({ op: 'theme', mode }, timeoutMs),
    audio: (optsObj = {}, timeoutMs = 2500) => reader.request({ op: 'audio', ...optsObj }, timeoutMs),
    appAudio: (optsObj = {}, timeoutMs = 2500) => reader.request({ op: 'audio.appvolume', ...optsObj }, timeoutMs),
    audioDevices: (optsObj = {}, timeoutMs = 2500) => reader.request({ op: 'audio-devices', ...optsObj }, timeoutMs),
    schedule: (optsObj = {}, timeoutMs = 3000) => reader.request({ op: 'schedule', ...optsObj }, timeoutMs),
    displayDpi: (action = 'get', percent = null, timeoutMs = 2500) => reader.request({ op: 'display.dpi', action, percent }, timeoutMs),
    displayResolution: (optsObj = {}, timeoutMs = 2500) => reader.request({ op: 'display.resolution', ...optsObj }, timeoutMs),
    displayBrightness: (action = 'get', level = null, timeoutMs = 2500) => reader.request({ op: 'display.brightness', action, level }, timeoutMs),
    wallpaper: (optsObj = {}, timeoutMs = 2500) => reader.request({ op: 'wallpaper', ...optsObj }, timeoutMs),
    radio: (kind = 'all', action = 'status', timeoutMs = 4500) => reader.request({ op: 'radio', kind, action }, timeoutMs),
    btAudio: (action = 'list', target = '', timeoutMs = 6000) => reader.request({ op: 'bt.audio', action, target }, timeoutMs),
    usb: (action = 'list', drive = '', timeoutMs = 3000) => reader.request({ op: action === 'eject' ? 'usb.eject' : 'usb.list', drive }, timeoutMs),
    notifyState: (timeoutMs = 1500) => reader.request({ op: 'notify.state' }, timeoutMs),
    session: (action, timeoutMs = 2500) => reader.request({ op: 'session', action }, timeoutMs),
    request: (opObj, timeoutMs) => reader.request(opObj, timeoutMs),

    readOnlyView() {
      return {
        available: () => reader.available(),
        fg: (t) => reader.request({ op: 'fg' }, t),
        winList: (ignorePid, t) => reader.request({ op: 'win.list', ignorePid }, t),
        winFind: (q, proc, ignorePid, t) => reader.request({ op: 'win.find', query: q, process: proc, ignorePid }, t),
        uiaList: (hwnd, t) => reader.read(hwnd, t),
        uiaFromPoint: (x, y, t) => reader.request({ op: 'uia.frompoint', x, y }, t),
        uiaFind: (hwnd, optsObj, t) => reader.request({ op: 'uia.find', hwnd, ...optsObj }, t),
        uiaText: (hwnd, t) => reader.request({ op: 'uia.text', hwnd }, t),
        uiaSelection: (hwnd, t) => reader.request({ op: 'uia.selection', hwnd }, t),
        appInspect: (hwnd, t) => reader.request({ op: 'app.inspect', hwnd }, t),
        watchStart: (t) => reader.request({ op: 'watch.start' }, t),
        watchStop: (t) => reader.request({ op: 'watch.stop' }, t),
        onEvent: (fn) => reader.onEvent(fn),
        close: () => reader.close()
      };
    },
    close: () => reader.close()
  };
}

module.exports = { createNativeBridge };
