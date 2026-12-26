// Local speech-to-text via a bundled whisper.cpp binary. No cloud keys, no native modules:
// we spawn whisper-cli against a temp WAV and read the transcript from stdout.
//
// Only the Windows build bundles the binary (vendor/whisper, see
// electron-builder.config.js). On macOS nothing ships yet; a user who has
// whisper.cpp installed (brew install whisper-cpp) can point NUS_WHISPER_DIR at
// its bin directory and this finds `whisper-cli` there.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pcmToWav, rms16 } = require('../companion/src/wav');
const { sharedWhisperServer, serverBeside, audioCtxFor } = require('./whisper-server');

const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin';
const MODEL_NAMES = ['ggml-large-v3-turbo-q5_0.bin', 'ggml-small.en-q5_1.bin', 'ggml-base.en-q5_1.bin'];
const EXE_NAMES = process.platform === 'win32' ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main'];
const WHISPER_TIMEOUT_MS = 30_000;
const MIN_BYTES = 16000 * 2 * 0.4; // 0.4 s of 16 kHz Int16
const RMS_GATE = Number(process.env.NUS_RMS_GATE) || 100;

let cachedExe;      // undefined = not probed, null = missing
let userDataDir = null;

function init({ userData }) { userDataDir = userData; }

function binaryDirs() {
  const dirs = [];
  if (process.env.NUS_WHISPER_DIR) dirs.push(process.env.NUS_WHISPER_DIR);
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'whisper'));
  dirs.push(path.join(__dirname, '..', 'resources', 'whisper'));
  dirs.push(path.join(__dirname, '..', 'vendor', 'whisper'));
  return dirs;
}

function findBinary() {
  if (cachedExe !== undefined) return cachedExe;
  cachedExe = null;
  for (const dir of binaryDirs()) {
    for (const name of EXE_NAMES) {
      const full = path.join(dir, name);
      try { if (fs.existsSync(full)) { cachedExe = full; return cachedExe; } } catch { }
    }
  }
  return cachedExe;
}

function modelDirs() {
  const dirs = [];
  if (userDataDir) dirs.push(path.join(userDataDir, 'whisper-models'));
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'whisper-models'));
  dirs.push(path.join(__dirname, '..', 'resources', 'whisper-models'));
  dirs.push(path.join(__dirname, '..', 'vendor', 'whisper-models'));
  return dirs;
}

function findModel(englishCommands = false) {
  for (const name of englishCommands ? [MODEL_NAMES[1], MODEL_NAMES[0], MODEL_NAMES[2]] : MODEL_NAMES) {
    for (const dir of modelDirs()) {
      const full = path.join(dir, name);
      try { if (fs.existsSync(full)) return full; } catch { }
    }
  }
  return null;
}

function status() {
  return { binary: !!findBinary(), model: !!findModel(), available: !!findBinary() && !!findModel() };
}

// Download the base model to userData on first use (renderer asks for consent first).
async function ensureModel(onProgress) {
  const existing = findModel();
  if (existing) return existing;
  if (!userDataDir) throw new Error('stt_not_initialized');
  const dir = path.join(userDataDir, 'whisper-models');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, path.basename(new URL(MODEL_URL).pathname));
  const tmp = dest + '.part';
  const res = await fetch(MODEL_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`model_download_failed_${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(tmp);
  let got = 0;
  for await (const chunk of res.body) {
    out.write(Buffer.from(chunk));
    got += chunk.length;
    if (total && onProgress) onProgress(Math.round((got / total) * 100));
  }
  await new Promise((resolve, reject) => out.end((err) => err ? reject(err) : resolve()));
  fs.renameSync(tmp, dest);
  return dest;
}

// A spoken ask is short. Under this, the encoder context is sized to the clip
// and there is no temperature fallback (2.05 s -> 0.43 s for 3.4 s of speech
// with whisper-cli, 0.17 s through the resident server, same words). Longer
// audio (meeting chunks) keeps the full, careful pass.
const FAST_MAX_MS = 25000;

function runWhisper(exe, model, wavPath, ms, options) {
  return new Promise((resolve) => {
    const args = ['-ng', '-m', model, '-f', wavPath, '-l', /\.en[.-]/i.test(model) ? 'en' : 'auto', '-t', String(Math.max(1, Math.min(4, os.cpus().length - 1))), '-nt', '-np'];
    if (ms && ms < FAST_MAX_MS) args.push('-ac', String(options.audioCtx), '-nf', '-bo', '1', '-bs', '1');
    if (options.prompt) args.push('--prompt', options.prompt);
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true });
    } catch (err) {
      return resolve({ error: 'whisper_spawn_failed', detail: String(err && err.message) });
    }
    let out = '';
    let done = false;
    const finish = (result) => { if (!done) { done = true; resolve(result); } };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { }
      finish({ error: 'whisper_timeout' });
    }, /turbo/i.test(model) ? Math.max(45000, WHISPER_TIMEOUT_MS) : WHISPER_TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', () => { });
    child.on('error', (err) => { clearTimeout(timer); finish({ error: 'whisper_failed', detail: String(err && err.message) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return finish({ error: 'whisper_failed', detail: `exit ${code}` });
      finish({ text: out.replace(/\s+/g, ' ').trim() });
    });
  });
}

// Serialize transcriptions: one whisper process at a time, at most one waiter.
let inflight = Promise.resolve();
let pending = 0;

async function transcribePcm(pcm, {englishCommands=false,nameHint=''}={}) {
  if (!Buffer.isBuffer(pcm)) pcm = Buffer.from(pcm);
  if (pcm.length < MIN_BYTES) return { text: '' };
  if (rms16(pcm) < RMS_GATE) return { text: '' };
  const exe = findBinary();
  const model = findModel(englishCommands);
  if (!exe || !model) return { error: 'stt_not_installed' };
  if (pending >= 2) return { text: '' }; // drop when backed up
  pending += 1;
  const ms = pcm.length / 32;
  const run = inflight.then(async () => {
    // Silence on both edges keeps short commands away from decoder boundaries.
    // Keep meeting audio and multilingual decoding independent of command hints.
    const command = englishCommands && /small\.en/i.test(model) && ms < FAST_MAX_MS;
    const input = command ? Buffer.concat([Buffer.alloc(8000),pcm,Buffer.alloc(19200)]) : pcm;
    const wavBytes = pcmToWav(input, 16000, 1);
    const options = command ? {
      audioCtx: Math.max(768,audioCtxFor(input.length/32)), timeoutMs: 18000,
      prompt: nameHint || 'Windows desktop, voice commands, apps, Notepad, Calculator, Chrome, files, folders, numbers, search results.'
    } : {audioCtx:audioCtxFor(ms),timeoutMs:/turbo/i.test(model)?45000:8000};
    // The resident whisper when it is up; it starts on the first ask and
    // serves the next ones (src/whisper-server.js).
    const server = ms < FAST_MAX_MS ? sharedWhisperServer({ exe: serverBeside(exe), model }) : null;
    // No filenames on the process command line. A hint is optional and
    // only used by the already running local command model.
    if (nameHint && (!command || !server || server.status().state!=='ready')) return {text:''};
    if (server) {
      const ready = await server.warm();
      const words = ready ? await server.transcribe(wavBytes, options) : null;
      if (words != null) return { text: words.replace(/\s+/g, ' ').trim() };
      if (ready || nameHint) return { error: 'whisper_decode_failed' };
    }
    const dir = path.join(userDataDir || os.tmpdir(), 'voice-tmp');
    fs.mkdirSync(dir, { recursive: true });
    const wavPath = path.join(dir, `utt-${Date.now()}-${Math.floor(Math.random() * 1e6)}.wav`);
    fs.writeFileSync(wavPath, wavBytes);
    try {
      return await runWhisper(exe, model, wavPath, ms, options);
    } finally {
      try { fs.unlinkSync(wavPath); } catch { }
    }
  });
  inflight = run.catch(() => { });
  try {
    return await run;
  } finally {
    pending -= 1;
  }
}

// Start the resident whisper ahead of the words (the talk key going down).
function warm(englishCommands=false) {
  const exe = findBinary(), model = findModel(englishCommands);
  const server = exe && model ? sharedWhisperServer({ exe: serverBeside(exe), model }) : null;
  if (server) server.warm();
}

module.exports = { init, status, ensureModel, transcribePcm, warm };
