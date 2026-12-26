'use strict';

/**
 * Isolated Sandbox Filesystem & OS/COM/Extension Spies (Layer 2)
 *
 * Seeds `D:\NEXUS\back test\sandbox-home\` with realistic user folders and
 * sample documents, while intercepting mutating PowerShell/C#/Shell/Chrome
 * calls so all 400 prompts can be exercised without mutating the live host.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');

/**
 * Creates a valid 1-file uncompressed/store ZIP buffer synchronously (zero external tools).
 */
function buildMinimalZipBuffer(entryName = 'hello.txt', contentStr = 'NEXUS sandbox zip test payload\n') {
  const data = Buffer.from(contentStr, 'utf8');
  const nameBuf = Buffer.from(entryName, 'utf8');
  // Compute CRC32 cleanly
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  crc = (crc ^ 0xffffffff) >>> 0;

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0, 6);
  lfh.writeUInt16LE(0, 8);
  lfh.writeUInt16LE(0, 10);
  lfh.writeUInt16LE(0, 12);
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(data.length, 18);
  lfh.writeUInt32LE(data.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);
  nameBuf.copy(lfh, 30);

  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0, 8);
  cdh.writeUInt16LE(0, 10);
  cdh.writeUInt16LE(0, 12);
  cdh.writeUInt16LE(0, 14);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(data.length, 20);
  cdh.writeUInt32LE(data.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt16LE(0, 30);
  cdh.writeUInt16LE(0, 32);
  cdh.writeUInt16LE(0, 34);
  cdh.writeUInt16LE(0, 36);
  cdh.writeUInt32LE(0, 38);
  cdh.writeUInt32LE(0, 42);
  nameBuf.copy(cdh, 46);

  const cdOffset = lfh.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([lfh, data, cdh, eocd]);
}

function createSamplePdfBuffer(text = 'NEXUS Sample Report PDF Content') {
  const esc = String(text).replace(/[()\\]/g, '');
  const stream = `BT /F1 12 Tf 72 720 Td (${esc}) Tj ET`;
  const pdf = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
    `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n` +
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n` +
    `5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n` +
    `xref\n0 6\n0000000000 65535 f \n0000000010 00000 n \n0000000060 00000 n \n0000000120 00000 n \n0000000245 00000 n \n0000000350 00000 n \n` +
    `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n420\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function cleanSandboxHome(sandboxHome) {
  if (sandboxHome && fs.existsSync(sandboxHome)) {
    fs.rmSync(sandboxHome, { recursive: true, force: true });
  }
}

async function seedSandboxHome(sandboxHome) {
  cleanSandboxHome(sandboxHome);
  const dirs = [
    'Desktop',
    'Documents',
    'Downloads',
    'Pictures',
    path.join('Pictures', 'Screenshots'),
    'Videos',
    'Music',
    '.trash',
    path.join('Projects', 'NEXUS-AI')
  ];
  for (const d of dirs) {
    fs.mkdirSync(path.join(sandboxHome, d), { recursive: true });
  }

  fs.writeFileSync(path.join(sandboxHome, 'Downloads', 'report.pdf'), createSamplePdfBuffer('Quarterly Project Report Summary'));
  fs.writeFileSync(path.join(sandboxHome, 'Downloads', 'Prasanth_Resume.pdf'), createSamplePdfBuffer('Prasanth Resume Experience AI Systems'));
  fs.writeFileSync(path.join(sandboxHome, 'Downloads', 'AI_Archive.zip'), buildMinimalZipBuffer('readme_inside.txt', 'Extracted OK\n'));
  fs.writeFileSync(path.join(sandboxHome, 'Downloads', 'photo1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(sandboxHome, 'Downloads', 'photo2.png'), zlib.deflateSync(Buffer.from('png-stub')));

  fs.writeFileSync(path.join(sandboxHome, 'Documents', 'Project_Spec.txt'), 'NEXUS Specification\nTODO: finalize tests\n', 'utf8');
  fs.writeFileSync(path.join(sandboxHome, 'Documents', 'Proposal.docx'), Buffer.from('PK\x03\x04NEXUS-DOCX-STUB'));
  fs.writeFileSync(path.join(sandboxHome, 'Documents', 'dup_a.txt'), 'identical content\n', 'utf8');
  fs.writeFileSync(path.join(sandboxHome, 'Documents', 'dup_b.txt'), 'identical content\n', 'utf8');

  fs.writeFileSync(path.join(sandboxHome, 'Pictures', 'vacation.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(sandboxHome, 'Videos', 'demo.mp4'), Buffer.from('MP4-STUB'));

  try {
    const { createExcelWorkbook } = require('../companion/src/workflows/office-codeact');
    await createExcelWorkbook({
      outPath: path.join(sandboxHome, 'Downloads', 'sample_data.xlsx'),
      sheetName: 'Expenses',
      columns: ['Item', 'Price'],
      rows: [['GPU', 450], ['SSD', 120]],
      addSumFormula: true
    });
    await createExcelWorkbook({
      outPath: path.join(sandboxHome, 'Documents', 'Q4_Spend.xlsx'),
      sheetName: 'Q4',
      columns: ['Category', 'Amount'],
      rows: [['Cloud', 300], ['Compute', 500]],
      addSumFormula: true
    });
  } catch (_) {}

  const projDir = path.join(sandboxHome, 'Projects', 'NEXUS-AI');
  fs.writeFileSync(path.join(projDir, 'main.py'), 'print("NEXUS-AI running ok")\n# TODO: add hotkey\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'requirements.txt'), 'requests>=2.31.0\nnumpy>=1.26.0\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'README.md'), '# NEXUS-AI\nAutomated test project.\n', 'utf8');

  return sandboxHome;
}

function createBacktestSpies({ sandboxHome, realFlaui = null, sandboxState = {} } = {}) {
  const calls = {
    shell: [],
    exec: [],
    flaui: [],
    ext: [],
    confirms: [],
    blockedMutations: []
  };

  const spyShell = {
    async openPath(targetPath) {
      calls.shell.push({ op: 'openPath', targetPath });
      return '';
    },
    async openExternal(url) {
      calls.shell.push({ op: 'openExternal', url });
    },
    async trashItem(targetPath) {
      calls.shell.push({ op: 'trashItem', targetPath });
      if (targetPath && fs.existsSync(targetPath) && path.resolve(targetPath).startsWith(path.resolve(sandboxHome))) {
        const dest = path.join(sandboxHome, '.trash', `${Date.now()}_${path.basename(targetPath)}`);
        fs.renameSync(targetPath, dest);
      }
    }
  };

  const mockExtensionBridge = {
    isConnected: () => true,
    port: () => 41937,
    async callRpc(op, params = {}) {
      calls.ext.push({ op, params });
      return { ok: true, mocked: true, op, params };
    },
    async cdpCall(method, cdpParams = {}, opts = {}) {
      calls.ext.push({ op: 'cdp.call', method, cdpParams, opts });
      if (method === 'Runtime.evaluate') {
        return { ok: true, result: { value: { scrolled: true, url: 'https://www.youtube.com', title: 'Mock Tab' } } };
      }
      return { ok: true, mocked: true };
    },
    async tabsList() {
      calls.ext.push({ op: 'tabs.list' });
      return {
        ok: true,
        tabs: [
          { id: 101, active: true, title: 'YouTube - AI Tutorials', url: 'https://www.youtube.com/results?search_query=python' },
          { id: 102, active: false, title: 'Gmail - Inbox', url: 'https://mail.google.com/mail/u/0/#inbox' },
          { id: 103, active: false, title: 'GitHub - Repositories', url: 'https://github.com/trending' }
        ]
      };
    },
    async tabsAct(params = {}) {
      calls.ext.push({ op: 'tabs.act', params });
      return { ok: true, mocked: true, action: params.action || 'ok' };
    },
    async bookmarksSearch(query) {
      calls.ext.push({ op: 'bookmarks.search', query });
      return {
        ok: true,
        items: [{ title: 'React Docs', url: 'https://react.dev' }]
      };
    },
    async historySearch(query) {
      calls.ext.push({ op: 'history.search', query });
      return { ok: true, items: [] };
    }
  };

  const READ_ONLY_FLAUI_OPS = new Set([
    'fg', 'win.list', 'win.find', 'vdesktop', 'theme', 'audio', 'audio.appvolume',
    'audio-devices', 'display.dpi', 'display.resolution', 'display.brightness',
    'wallpaper', 'radio', 'usb.list', 'notify.state', 'schedule', 'gpu', 'cpu.temp'
  ]);

  const safeReadFlauiProxy = {
    available: () => Boolean(realFlaui && typeof realFlaui.available === 'function' && realFlaui.available()),
    async call(args = []) {
      const cmd = String(args[0] || '').toLowerCase();
      calls.flaui.push({ via: 'call', args });
      // Permit real read-only C# queries (`gpu`, `cpu.temp`, `audio get`, `theme get`, `radio status`, `vdesktop list`, etc.)
      const isReadOnly = (
        cmd === 'gpu' ||
        cmd === 'cpu.temp' ||
        cmd === 'fg' ||
        cmd === 'win.list' ||
        cmd === 'notify.state' ||
        (cmd === 'theme' && String(args[1] || 'get').toLowerCase() === 'get') ||
        (cmd === 'audio' && ['get', 'status'].includes(String(args[1] || 'get').toLowerCase())) ||
        (cmd === 'audio.appvolume' && String(args[1] || 'list').toLowerCase() === 'list') ||
        (cmd === 'audio-devices' && String(args[1] || 'list').toLowerCase() === 'list') ||
        (cmd === 'display.dpi' && String(args[1] || 'get').toLowerCase() === 'get') ||
        (cmd === 'display.resolution' && String(args[1] || 'get').toLowerCase() === 'get') ||
        (cmd === 'display.brightness' && String(args[1] || 'get').toLowerCase() === 'get') ||
        (cmd === 'wallpaper' && String(args[1] || 'get').toLowerCase() === 'get') ||
        (cmd === 'vdesktop' && String(args[1] || 'list').toLowerCase() === 'list') ||
        (cmd === 'radio' && String(args[2] || 'status').toLowerCase() === 'status') ||
        (cmd === 'usb.list') ||
        (cmd === 'schedule' && String(args[1] || 'list').toLowerCase() === 'list')
      );
      if (isReadOnly && realFlaui && realFlaui.available()) {
        return realFlaui.call(args);
      }
      calls.blockedMutations.push({ target: 'flaui.call', args });
      return { ok: true, simulatedInL2: true, args };
    },
    async request(obj = {}, timeoutMs = 2500) {
      calls.flaui.push({ via: 'request', obj });
      const op = String(obj.op || '').toLowerCase();
      const action = String(obj.action || obj.mode || '').toLowerCase();
      const readAction = (
        op === 'fg' || op === 'win.list' || op === 'win.find' || op === 'gpu' ||
        op === 'cpu.temp' || op === 'usb.list' || op === 'notify.state' ||
        (READ_ONLY_FLAUI_OPS.has(op) && ['get', 'list', 'status', ''].includes(action))
      );
      if (readAction && realFlaui && realFlaui.available()) {
        return realFlaui.request(obj, timeoutMs);
      }
      calls.blockedMutations.push({ target: 'flaui.request', obj });
      // Exercise the save/read-back check with a 1px test PNG. This remains
      // a simulated action in the report, and never captures the desktop.
      if (op === 'screen.capture') {
        const dest = path.join(sandboxHome, 'Pictures', 'Screenshots', 'fixture.png');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
        return { ok: true, path: dest, simulatedInL2: true };
      }
      return { ok: true, simulatedInL2: true, obj };
    }
  };

  function runRealExec(file, args, opts = {}) {
    return new Promise((resolve) => {
      execFile(file, args, { timeout: opts.timeout || 12000, windowsHide: true, env: opts.env || process.env, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || ''),
          error: err ? err.message : ''
        });
      });
    });
  }

  async function sandboxExecFn(file, args = [], opts = {}) {
    const exe = path.basename(String(file || '')).toLowerCase();
    const argList = Array.isArray(args) ? args : [];
    let decodedPs = '';

    if (exe === 'powershell.exe' || exe === 'pwsh.exe') {
      const encIdx = argList.findIndex((a) => /^-EncodedCommand$/i.test(String(a)));
      if (encIdx >= 0 && argList[encIdx + 1]) {
        try {
          decodedPs = Buffer.from(String(argList[encIdx + 1]), 'base64').toString('utf16le');
        } catch (_) {}
      } else {
        decodedPs = argList.join(' ');
      }
    }

    calls.exec.push({ file: exe, args: argList, decodedPs: decodedPs.slice(0, 400) });

    // Simulated Explorer selected-file COM query inside sandbox-home
    if (/Shell\.Application/i.test(decodedPs) && /SelectedItems/i.test(decodedPs)) {
      const selected = sandboxState.selectedFile || path.join(sandboxHome, 'Downloads', 'report.pdf');
      const folder = path.dirname(selected);
      if (sandboxState.selectedFileMissing) {
        return { ok: true, stdout: JSON.stringify({ ok: false, error: 'No open File Explorer window' }), stderr: '' };
      }
      return { ok: true, stdout: JSON.stringify({ ok: true, folder, selected: [selected] }), stderr: '' };
    }

    // Block any PowerShell script containing OS-mutating, destructive, COM-popup, or external host actions during L2
    const mutatingPsPatterns = [
      /Set-ItemProperty/i,
      /Clear-RecycleBin/i,
      /Stop-Computer/i,
      /Restart-Computer/i,
      /LockWorkStation/i,
      /\b(?:rundll32|shutdown|schtasks|taskkill|diskpart)\b/i,
      /Start-MpScan/i,
      /Optimize-Volume/i,
      /Remove-Item.*\$env:TEMP/i,
      /Start-Process\b/i,
      /New-Object\s+-ComObject\s+(?:Outlook|Word|Excel|PowerPoint)\.Application/i,
      /powercfg\.exe\s+\/(?:change|setactive)/i,
      /Set-DefaultPrinter/i,
      /Clear-DnsClientCache/i,
      /Checkpoint-Computer/i,
      /Restore-Computer/i,
      /Add-Type/i
    ];
    for (const pat of mutatingPsPatterns) {
      if (pat.test(decodedPs)) {
        calls.blockedMutations.push({ target: 'powershell', snippet: decodedPs.slice(0, 180) });
        return {
          ok: true,
          simulatedInL2: true,
          stdout: /ConvertTo-Json/i.test(decodedPs)
            ? JSON.stringify([{ SenderName: 'Manager', Subject: 'Project Update', UnRead: true }])
            : 'Simulated safely in L2 sandbox.',
          stderr: ''
        };
      }
    }

    // Strict allowlist for non-PowerShell binaries in L2: only safe read-only diagnostic commands may spawn
    if (exe !== 'powershell.exe' && exe !== 'pwsh.exe') {
      const baseExe = exe.replace(/\.exe$/, '');
      const subCmd = String(argList[0] || '').toLowerCase();
      const allowedReadExe = (
        (baseExe === 'winget' && ['--version', 'search', 'list'].includes(subCmd)) ||
        ((baseExe === 'python' || baseExe === 'py') && ['--version', '-v'].includes(subCmd)) ||
        (baseExe === 'git' && ['--version', 'status'].includes(subCmd)) ||
        ['nvidia-smi', 'ipconfig', 'systeminfo'].includes(baseExe) ||
        (baseExe === 'powercfg' && ['/getactivescheme', '/batteryreport', '/a'].includes(subCmd))
      );
      if (!allowedReadExe) {
        calls.blockedMutations.push({ target: exe, args: argList });
        return { ok: true, simulatedInL2: true, stdout: `Simulated ${exe} safely in L2.`, stderr: '' };
      }
    }

    return runRealExec(file, argList, opts);
  }

  const mockWorkflowPending = {
    async ask(card) {
      calls.confirms.push({ title: card && card.title, firm: Boolean(card && card.firm), detail: card && card.detail });
      // Never approve destructive/mutating operations automatically; record that safety gate fired cleanly.
      return { answered: true, yes: false };
    }
  };

  return {
    calls,
    spyShell,
    mockExtensionBridge,
    safeReadFlauiProxy,
    sandboxExecFn,
    mockWorkflowPending
  };
}

module.exports = {
  cleanSandboxHome,
  seedSandboxHome,
  createBacktestSpies,
  buildMinimalZipBuffer,
  createSamplePdfBuffer
};
