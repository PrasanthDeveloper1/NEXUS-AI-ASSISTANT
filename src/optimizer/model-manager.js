'use strict';

// Dynamic Local Model & Backend Downloader for NEXUS.
// Queries official Hugging Face model trees (Qwen/Qwen3-VL-*-GGUF, unsloth)
// and ggml-org/llama.cpp releases to fetch tier-matched GGUF weights,
// vision projectors (mmproj), or ggml-vulkan.dll for non-NVIDIA GPUs.

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const HF_MODEL_SOURCES = {
  'qwen3-vl:2b': [
    'Qwen/Qwen3-VL-2B-Instruct-GGUF',
    'unsloth/Qwen3-VL-2B-Instruct-GGUF'
  ],
  'qwen3-vl:4b': [
    'Qwen/Qwen3-VL-4B-Instruct-GGUF',
    'unsloth/Qwen3-VL-4B-Instruct-GGUF'
  ],
  'qwen3-vl:4b-q8': [
    'Qwen/Qwen3-VL-4B-Instruct-GGUF',
    'unsloth/Qwen3-VL-4B-Instruct-GGUF'
  ],
  'qwen3-vl:8b': [
    'Qwen/Qwen3-VL-8B-Instruct-GGUF',
    'unsloth/Qwen3-VL-8B-Instruct-GGUF'
  ],
  'ui-tars:7b': [
    'Mungert/UI-TARS-1.5-7B-GGUF',
    'mradermacher/UI-TARS-1.5-7B-GGUF'
  ]
};

function requestJson(url, signal = null, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); return; }
    if (redirects > 5) { reject(new Error('Too many redirects')); return; }
    const req = https.get(url, { headers: { 'User-Agent': 'NEXUS-Optimizer/1.0', 'Accept': 'application/json' }, timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).href;
        requestJson(nextUrl, signal, redirects + 1).then(resolve, reject);
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
          return;
        }
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`Invalid JSON from ${url}: ${e.message}`)); }
      });
    });
    const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; try { req.destroy(e); } catch (_) {} reject(e); };
    if (signal) { try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {} }
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error(`Request timed out: ${url}`)); });
  });
}

function downloadFile(url, destPath, { onProgress = () => {}, signal = null, getJson = requestJson } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); return; }
    if (redirects > 6) { reject(new Error('Too many redirects')); return; }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = destPath + '.tmp';
    const file = fs.createWriteStream(tmpPath);
    let settled = false;
    const cleanup = (err) => {
      if (settled) return;
      settled = true;
      if (signal && onAbort) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
      try { file.close(); } catch (_) {}
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      if (err) reject(err);
    };
    const onAbort = () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      try { req.destroy(e); } catch (_) {}
      cleanup(e);
    };
    const req = https.get(url, { headers: { 'User-Agent': 'NEXUS-Optimizer/1.0' }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        file.close(() => {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
          const nextUrl = new URL(res.headers.location, url).href;
          downloadFile(nextUrl, destPath, { onProgress, signal, getJson }, redirects + 1).then(resolve, reject);
        });
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        cleanup(new Error(`HTTP ${res.statusCode} downloading ${path.basename(destPath)}`));
        return;
      }
      const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
      let gotBytes = 0;
      let lastReport = 0;
      res.on('data', (chunk) => {
        gotBytes += chunk.length;
        if (!file.write(chunk)) res.pause();
        const now = Date.now();
        if (now - lastReport >= 350) {
          lastReport = now;
          onProgress({ gotBytes, totalBytes, pct: totalBytes ? Math.round((gotBytes / totalBytes) * 100) : 0 });
        }
      });
      file.on('drain', () => res.resume());
      res.on('end', () => {
        file.end(() => {
          if (settled) return;
          settled = true;
          if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
          try {
            fs.renameSync(tmpPath, destPath);
            onProgress({ gotBytes, totalBytes: totalBytes || gotBytes, pct: 100 });
            resolve({ ok: true, path: destPath, bytes: gotBytes });
          } catch (e) {
            reject(e);
          }
        });
      });
      res.on('error', cleanup);
    });
    if (signal) { try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {} }
    req.on('error', cleanup);
    req.on('timeout', () => { req.destroy(new Error('Download timed out')); });
  });
}

async function resolveModelFilesFromHub(alias, { getJson = requestJson, signal = null } = {}) {
  const repos = HF_MODEL_SOURCES[alias];
  if (!repos || !repos.length) throw new Error('Unknown model alias: ' + alias);
  const wantQ8 = /-q8$/i.test(alias);
  const weightRe = wantQ8 ? /Q8_0\.gguf$/i : /Q4_K_M\.gguf$/i;
  const fallbackWeightRe = /Q4_K_[MS]\.gguf$|Q4_0\.gguf$/i;

  for (const repo of repos) {
    try {
      const files = await getJson(`https://huggingface.co/api/models/${repo}/tree/main`, signal);
      if (!Array.isArray(files)) continue;
      const paths = files.map((f) => f && f.path).filter((p) => typeof p === 'string' && /\.gguf$/i.test(p));
      const modelFile = paths.find((p) => !/mmproj/i.test(path.basename(p)) && weightRe.test(p))
        || paths.find((p) => !/mmproj/i.test(path.basename(p)) && fallbackWeightRe.test(p));
      const mmprojFile = paths.find((p) => /mmproj/i.test(p) && /f16\.gguf$/i.test(p))
        || paths.find((p) => /mmproj/i.test(p) && /q8_0\.gguf$/i.test(p))
        || paths.find((p) => /mmproj.*\.gguf$/i.test(p));
      if (modelFile && mmprojFile) {
        return {
          repo,
          modelFile,
          mmprojFile,
          modelUrl: `https://huggingface.co/${repo}/resolve/main/${encodeURI(modelFile)}`,
          mmprojUrl: `https://huggingface.co/${repo}/resolve/main/${encodeURI(mmprojFile)}`
        };
      }
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
    }
  }
  throw new Error(`Could not resolve GGUF files for ${alias} from Hugging Face.`);
}

async function installModelTier(alias, { targetDir, getJson = requestJson, downloader = downloadFile, onProgress = () => {}, signal = null } = {}) {
  if (!targetDir) throw new Error('targetDir is required');
  onProgress({ stage: 'resolve', file: alias, pct: 0, gotMB: 0, totalMB: 0 });
  const resolved = await resolveModelFilesFromHub(alias, { getJson, signal });
  const modelDest = path.join(targetDir, path.basename(resolved.modelFile));
  const mmprojDest = path.join(targetDir, path.basename(resolved.mmprojFile));

  if (!fs.existsSync(modelDest)) {
    await downloader(resolved.modelUrl, modelDest, {
      signal,
      onProgress: (p) => onProgress({ stage: 'model', file: path.basename(modelDest), pct: p.pct, gotMB: +(p.gotBytes / 1048576).toFixed(1), totalMB: +(p.totalBytes / 1048576).toFixed(1) })
    });
  }
  if (!fs.existsSync(mmprojDest)) {
    await downloader(resolved.mmprojUrl, mmprojDest, {
      signal,
      onProgress: (p) => onProgress({ stage: 'mmproj', file: path.basename(mmprojDest), pct: p.pct, gotMB: +(p.gotBytes / 1048576).toFixed(1), totalMB: +(p.totalBytes / 1048576).toFixed(1) })
    });
  }
  return { ok: true, alias, repo: resolved.repo, modelPath: modelDest, mmprojPath: mmprojDest };
}

async function installVulkanBackend({ targetLlamaDir, getJson = requestJson, downloader = downloadFile, onProgress = () => {}, signal = null } = {}) {
  if (!targetLlamaDir) throw new Error('targetLlamaDir is required');
  onProgress({ stage: 'resolve', file: 'ggml-vulkan', pct: 0 });
  const release = await getJson('https://api.github.com/repos/ggml-org/llama.cpp/releases/latest', signal);
  const assets = Array.isArray(release && release.assets) ? release.assets : [];
  const asset = assets.find((a) => a && /win.*vulkan.*x64\.zip$/i.test(String(a.name || '')))
    || assets.find((a) => a && /vulkan.*win.*x64\.zip$/i.test(String(a.name || '')));
  if (!asset || !asset.browser_download_url) {
    throw new Error('Could not find Windows x64 Vulkan release in llama.cpp latest release.');
  }
  const zipPath = path.join(targetLlamaDir, asset.name);
  const unpackDir = path.join(targetLlamaDir, '.vulkan-tmp-' + Date.now());
  try {
    await downloader(asset.browser_download_url, zipPath, {
      signal,
      onProgress: (p) => onProgress({ stage: 'vulkan', file: asset.name, pct: p.pct, gotMB: +(p.gotBytes / 1048576).toFixed(1), totalMB: +(p.totalBytes / 1048576).toFixed(1) })
    });
    await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:NUS_ZIP -DestinationPath $env:NUS_DST -Force'], {
        windowsHide: true,
        timeout: 60000,
        env: Object.assign({}, process.env, { NUS_ZIP: zipPath, NUS_DST: unpackDir })
      }, (err) => err ? reject(err) : resolve());
    });
    const vulkanDll = fs.readdirSync(unpackDir).find((f) => /^ggml-vulkan\.dll$/i.test(f));
    if (!vulkanDll) throw new Error('ggml-vulkan.dll missing in downloaded archive.');
    fs.copyFileSync(path.join(unpackDir, vulkanDll), path.join(targetLlamaDir, 'ggml-vulkan.dll'));
    return { ok: true, file: path.join(targetLlamaDir, 'ggml-vulkan.dll'), tag: release.tag_name || '' };
  } finally {
    try { if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true }); } catch (_) {}
    try { if (fs.existsSync(unpackDir)) fs.rmSync(unpackDir, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = {
  HF_MODEL_SOURCES,
  resolveModelFilesFromHub,
  installModelTier,
  installVulkanBackend,
  downloadFile,
  requestJson
};
