// The words on a screenshot, through the OCR engine built into Windows
// (ocr.ps1). One short-lived PowerShell per read: about a second, local, free.
// Anything that goes wrong is a rejection; assignment mode then lets the model
// decide instead.
'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const SCRIPT = path.join(__dirname, 'ocr.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const TIMEOUT_MS = 8000;

function ocrFile(file, signal) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') { reject(new Error('ocr is Windows only')); return; }
    if (signal && signal.aborted) { reject(new Error('aborted')); return; }
    // WinRT's GetFileFromPathAsync refuses forward slashes and relative paths.
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Path', path.resolve(file)],
      { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', ...(signal ? { signal } : {}) },
      (err, stdout, stderr) => {
        if (err) { reject(new Error(signal && signal.aborted ? 'aborted' : String(stderr || err.message).trim().slice(0, 200))); return; }
        resolve(String(stdout || '').replace(/^﻿/, ''));
      });
    void child;
  });
}

// jpeg: a Buffer. dir: where the short-lived file goes (app-owned).
// probe: the long-lived Windows probe when it is up; its 'ocr' op skips the
// half second a fresh PowerShell costs. A probe failure falls back to one.
async function ocrResultJpeg(jpeg, dir, probe, signal) {
  if (signal && signal.aborted) return null;
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'ocr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.jpg');
  await fs.promises.writeFile(file, jpeg);
  try {
    if (signal && signal.aborted) return null;
    if (probe && probe.available) {
      try {
        const r = await probe.request('ocr', { path: path.resolve(file) }, TIMEOUT_MS);
        if (r && typeof r.text === 'string') return r;
        throw new Error((r && r.error) || 'no text from the probe');
      } catch (e) { if (signal && signal.aborted) return null; /* the one-shot path below still works */ void e; }
    }
    if (signal && signal.aborted) return null;
    const text = await ocrFile(file, signal);
    return { text, boxes: [] };
  } finally { try { await fs.promises.unlink(file); } catch (_) { /* best effort */ } }
}

async function ocrJpeg(jpeg, dir, probe, signal) {
  const res = await ocrResultJpeg(jpeg, dir, probe, signal);
  return res ? (res.text || '') : '';
}

module.exports = { ocrFile, ocrJpeg, ocrResultJpeg };
