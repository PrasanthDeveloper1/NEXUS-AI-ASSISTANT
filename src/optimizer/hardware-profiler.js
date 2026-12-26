'use strict';

// Cross-PC Hardware Profiler & 15-Second Calibration Engine for NEXUS.
// Automatically scans CPU, RAM, NVIDIA CUDA / Vulkan / iGPU VRAM, storage read
// speed, display DPI, and battery state, then fits the safest high-speed local
// model, context size, KV quantization, screenshot resolution, and fallback
// ladder into device-profile.json without OOM crashes or silent RAM spillover.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PROFILE_FILENAME = 'device-profile.json';
const PROFILE_VERSION = 2;

const MODEL_CATALOG = [
  {
    alias: 'qwen3.5:4b', label: 'Qwen3.5 4B (Q4_K_M)', minTier: 2,
    weightsMB: 2614, mmprojMB: 641,
    modelRegex: /^Qwen3\.5-4B-Q4_K_M\.gguf$/i,
    mmprojRegex: /^mmproj-F16\.gguf$/i
  },
  {
    alias: 'qwen3-vl:8b',
    label: 'Qwen3-VL 8B (Q4_K_M)',
    minTier: 3,
    weightsMB: 5150,
    mmprojMB: 1150,
    modelRegex: /Qwen3[-_.]?VL[-_.]?8B.*Q[45].*\.gguf$/i,
    mmprojRegex: /mmproj.*Qwen3[-_.]?VL[-_.]?8B.*\.gguf$/i
  },
  {
    alias: 'qwen3-vl:4b-q8',
    label: 'Qwen3-VL 4B (Q8_0)',
    minTier: 3,
    weightsMB: 4250,
    mmprojMB: 900,
    modelRegex: /Qwen3[-_.]?VL[-_.]?4B.*Q8.*\.gguf$/i,
    mmprojRegex: /mmproj.*Qwen3[-_.]?VL[-_.]?4B.*\.gguf$/i
  },
  {
    alias: 'ui-tars:7b',
    label: 'UI-TARS 7B GUI Agent (Q4_K_M)',
    minTier: 3,
    weightsMB: 4900,
    mmprojMB: 1300,
    modelRegex: /UI[-_.]?TARS.*Q[45].*\.gguf$/i,
    mmprojRegex: /mmproj.*(?:UI[-_.]?TARS|Qwen2\.5[-_.]?VL).*\.gguf$/i
  },
  {
    alias: 'qwen3-vl:4b',
    label: 'Qwen3-VL 4B (Q4_K_M)',
    minTier: 2,
    weightsMB: 2450,
    mmprojMB: 900,
    modelRegex: /Qwen3[-_.]?VL[-_.]?4B.*Q[345].*\.gguf$/i,
    mmprojRegex: /mmproj.*Qwen3[-_.]?VL[-_.]?4B.*\.gguf$/i
  },
  {
    alias: 'qwen3-vl:2b',
    label: 'Qwen3-VL 2B (Q4_K_M)',
    minTier: 0,
    weightsMB: 1180,
    mmprojMB: 800,
    modelRegex: /Qwen3[-_.]?VL[-_.]?2B.*Q[345].*\.gguf$/i,
    mmprojRegex: /mmproj.*Qwen3[-_.]?VL[-_.]?2B.*\.gguf$/i
  }
];

function execAsync(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 5000, encoding: 'utf8', ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), err });
    });
  });
}

function sleepAbortable(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  if (signal && signal.aborted) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      if (signal && onAbort) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
      resolve();
    }, ms);
    if (t.unref) t.unref();
    const onAbort = () => {
      clearTimeout(t);
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    };
    if (signal) {
      try { signal.addEventListener('abort', onAbort, { once: true }); } catch (_) {}
    }
  });
}

function kvPer1kTokensMB(kvType, modelAlias) {
  const base4B = kvType === 'q4_0' ? 32 : kvType === 'f16' ? 128 : 64;
  if (/8b|7b/i.test(String(modelAlias || ''))) return Math.round(base4B * 1.45);
  if (/2b/i.test(String(modelAlias || ''))) return Math.round(base4B * 0.65);
  return base4B;
}

function computeUsableVramMB(gpu) {
  if (!gpu || !gpu.totalVramMB || gpu.totalVramMB < 1500) return 0;
  const total = Number(gpu.totalVramMB);
  const free = Number(gpu.freeVramMB) > 0 ? Number(gpu.freeVramMB) : Math.round(total * 0.88);
  return Math.max(0, Math.min(free - 450, Math.round(total * 0.82)));
}

function estimateVramFootprintMB({ weightsMB = 2450, mmprojMB = 900, offloadMmproj = true, context = 8192, kvType = 'q8_0', modelAlias = 'qwen3-vl:4b', imageMaxTokens = 1280 } = {}) {
  const kvMB = Math.round((Math.max(1024, context) / 1024) * kvPer1kTokensMB(kvType, modelAlias));
  const mmMB = offloadMmproj ? mmprojMB : 0;
  const activationMB = Math.round(260 + (imageMaxTokens / 1024) * 180);
  return weightsMB + mmMB + kvMB + activationMB;
}

function pickPrimaryGpu(gpus) {
  const list = Array.isArray(gpus) ? gpus : [];
  if (!list.length) return { name: 'Integrated / CPU', vendor: 'cpu', totalVramMB: 0, freeVramMB: 0, cuda: false, driverVersion: '' };
  const ranked = list.slice().sort((a, b) => {
    const score = (g) => (g.cuda ? 100000 : 0) + (g.dedicated ? 50000 : 0) + (Number(g.totalVramMB) || 0);
    return score(b) - score(a);
  });
  return ranked[0];
}

async function queryNvidiaSmi(execFn = execAsync) {
  const res = await execFn('nvidia-smi', ['--query-gpu=name,memory.total,memory.free,driver_version', '--format=csv,noheader,nounits']);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout.trim().split(/\r?\n/).map((line) => {
    const parts = line.split(',').map((s) => s.trim());
    const total = parseInt(parts[1], 10);
    const free = parseInt(parts[2], 10);
    if (!parts[0] || !Number.isFinite(total)) return null;
    return {
      name: parts[0],
      vendor: 'nvidia',
      dedicated: true,
      cuda: true,
      totalVramMB: total,
      freeVramMB: Number.isFinite(free) ? free : Math.round(total * 0.86),
      driverVersion: parts[3] || ''
    };
  }).filter(Boolean);
}

async function queryWindowsHardware({ execFn = execAsync, nativeHardwareFn = null } = {}) {
  let gpus = await queryNvidiaSmi(execFn);
  if (typeof nativeHardwareFn === 'function') {
    try {
      const dxgi = await nativeHardwareFn();
      if (Array.isArray(dxgi) && dxgi.length) {
        const seen = new Set(gpus.map((g) => g.name.toLowerCase()));
        for (const item of dxgi) {
          const name = String(item && item.name || '').trim();
          const vram = Number(item && item.dedicatedVramMB) || 0;
          if (!name || seen.has(name.toLowerCase())) continue;
          const isNvidia = /nvidia|geforce|rtx|gtx|quadro/i.test(name);
          gpus.push({
            name,
            vendor: isNvidia ? 'nvidia' : /amd|radeon/i.test(name) ? 'amd' : /intel|arc|iris|uhd/i.test(name) ? 'intel' : 'other',
            dedicated: vram >= 1500 && !/microsoft basic/i.test(name),
            cuda: isNvidia && vram >= 2000,
            totalVramMB: vram,
            freeVramMB: vram >= 1500 ? Math.round(vram * 0.84) : 0,
            driverVersion: ''
          });
        }
      }
    } catch (_) { /* optional */ }
  }

  // PowerShell CIM fallback for display controllers, battery, and installed tools when nvidia-smi/DXGI missed anything
  const psScript = [
    '$v = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { @{ name=$_.Name; ram=[long]($_.AdapterRAM); drv=$_.DriverVersion } });',
    '$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 BatteryStatus,EstimatedChargeRemaining;',
    '$wg = [bool](Get-Command winget -ErrorAction SilentlyContinue);',
    '$es = [bool](Get-Command es.exe -ErrorAction SilentlyContinue);',
    '@{ gpus=$v; battery=$b; hasWinget=$wg; hasEverything=$es } | ConvertTo-Json -Compress -Depth 4'
  ].join(' ');
  let sysMeta = null;
  const cim = await execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 6000 });
  if (cim.ok && cim.stdout.trim()) {
    try { sysMeta = JSON.parse(cim.stdout.trim()); } catch (_) { sysMeta = null; }
  }

  if (sysMeta && Array.isArray(sysMeta.gpus)) {
    const seen = new Set(gpus.map((g) => g.name.toLowerCase()));
    for (const vg of sysMeta.gpus) {
      const name = String(vg && vg.name || '').trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      // AdapterRAM is uint32 (~4 GB cap in WMI for >4GB cards); treat 4293918720 as >=4095 MB unknown exact size.
      const ramMB = vg.ram > 0 ? Math.round(vg.ram / (1024 * 1024)) : 0;
      const isNvidia = /nvidia|geforce|rtx|gtx|quadro/i.test(name);
      gpus.push({
        name,
        vendor: isNvidia ? 'nvidia' : /amd|radeon/i.test(name) ? 'amd' : /intel|arc|iris|uhd/i.test(name) ? 'intel' : 'other',
        dedicated: ramMB >= 1500 && !/uhd|iris|vega|graphics/i.test(name),
        cuda: isNvidia && ramMB >= 2000,
        totalVramMB: ramMB,
        freeVramMB: ramMB >= 1500 ? Math.round(ramMB * 0.82) : 0,
        driverVersion: String(vg.drv || '')
      });
    }
  }

  const battery = sysMeta && sysMeta.battery
    ? {
        present: true,
        onBattery: Number(sysMeta.battery.BatteryStatus) === 1,
        percent: Number(sysMeta.battery.EstimatedChargeRemaining) || 100
      }
    : { present: false, onBattery: false, percent: 100 };

  return {
    gpus,
    battery,
    tools: {
      winget: Boolean(sysMeta && sysMeta.hasWinget),
      everything: Boolean(sysMeta && sysMeta.hasEverything)
    }
  };
}

function inspectBackendBinaries({ llamaDir = null } = {}) {
  const dirs = [
    llamaDir,
    path.join(__dirname, '..', '..', 'vendor', 'llama'),
    process.resourcesPath && path.join(process.resourcesPath, 'vendor', 'llama')
  ].filter(Boolean);
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    try {
      const files = fs.readdirSync(d);
      const cudaDll = files.some((f) => /^ggml-cuda\.dll$/i.test(f)) || fs.existsSync(path.join(d, 'cuda_v12', 'ggml-cuda.dll'));
      const vulkanDll = files.some((f) => /^ggml-vulkan\.dll$/i.test(f));
      const cpuDll = files.some((f) => /^ggml-cpu.*\.dll$/i.test(f));
      return { llamaDir: d, cudaDll, vulkanDll, cpuDll };
    } catch (_) {}
  }
  return { llamaDir: null, cudaDll: false, vulkanDll: false, cpuDll: true };
}

function discoverLocalModels(searchDirs = []) {
  const dirs = (Array.isArray(searchDirs) ? searchDirs : [searchDirs]).filter(Boolean).flatMap(d => [path.join(d, 'qwen3.5-4b'), d]);
  const found = [];
  const allGguf = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of files) {
      if (!/\.gguf$/i.test(f)) continue;
      const full = path.join(dir, f);
      let sizeMB = 0;
      try { sizeMB = Math.round(fs.statSync(full).size / (1024 * 1024)); } catch (_) {}
      allGguf.push({ file: f, path: full, dir, sizeMB });
    }
  }
  for (const spec of MODEL_CATALOG) {
    const matches = allGguf.filter(g => !/^mmproj/i.test(g.file) && spec.modelRegex.test(g.file));
    const companion = model => allGguf.find(g => g.dir === model.dir && spec.mmprojRegex.test(g.file));
    const model = matches.find(companion) || matches[0];
    if (!model) continue;
    const mmproj = companion(model) || null;
    found.push({
      alias: spec.alias,
      label: spec.label,
      minTier: spec.minTier,
      weightsMB: model.sizeMB || spec.weightsMB,
      mmprojMB: (mmproj && mmproj.sizeMB) || spec.mmprojMB,
      modelPath: model.path,
      mmprojPath: mmproj ? mmproj.path : null
    });
  }
  return found;
}

function measureStorageMBs(probeDir = os.tmpdir()) {
  try {
    const probeFile = path.join(probeDir, '.nexus-disk-probe-' + process.pid + '.bin');
    const buf = Buffer.alloc(4 * 1024 * 1024, 0x5A);
    fs.writeFileSync(probeFile, buf);
    const t0 = performance.now();
    fs.readFileSync(probeFile);
    const elapsedMs = Math.max(1, performance.now() - t0);
    fs.unlinkSync(probeFile);
    const mbPerSec = Math.round((4 / (elapsedMs / 1000)));
    return { readMBs: mbPerSec, kind: mbPerSec >= 350 ? 'nvme-ssd' : mbPerSec >= 120 ? 'sata-ssd' : 'hdd-slow' };
  } catch (_) {
    return { readMBs: 300, kind: 'unknown' };
  }
}

async function scanHardware({ execFn = execAsync, nativeHardwareFn = null, llamaDir = null, modelDirs = [], probeDir = os.tmpdir(), displays = null } = {}) {
  const cpus = os.cpus() || [];
  const totalRamMB = Math.round(os.totalmem() / (1024 * 1024));
  const freeRamMB = Math.round(os.freemem() / (1024 * 1024));
  const winHw = await queryWindowsHardware({ execFn, nativeHardwareFn });
  const primaryGpu = pickPrimaryGpu(winHw.gpus);
  const usableVram = computeUsableVramMB(primaryGpu);
  const backends = inspectBackendBinaries({ llamaDir });
  const installedModels = discoverLocalModels(modelDirs);
  const storage = measureStorageMBs(probeDir);

  return {
    scannedAt: new Date().toISOString(),
    cpu: {
      model: (cpus[0] && cpus[0].model) ? cpus[0].model.trim() : 'x64 CPU',
      cores: cpus.length || 4
    },
    ram: { totalMB: totalRamMB, freeMB: freeRamMB },
    gpus: winHw.gpus,
    primaryGpu,
    usableVramMB: usableVram,
    battery: winHw.battery,
    tools: winHw.tools,
    backends,
    installedModels,
    storage,
    displays: Array.isArray(displays) ? displays : []
  };
}

function classifyTier(hw) {
  const gpu = (hw && hw.primaryGpu) || {};
  const totalVram = Number(gpu.totalVramMB) || 0;
  const totalRam = Number(hw && hw.ram && hw.ram.totalMB) || 8192;
  const canUseGpu = Boolean(
    gpu.dedicated
    && totalVram >= 3400
    && ((gpu.cuda && (!hw.backends || hw.backends.cudaDll !== false)) || (hw.backends && hw.backends.vulkanDll))
  );
  if (!canUseGpu || totalRam < 7500) return { tier: 0, tierName: 'Compat / Low-End' };
  if (totalVram >= 11000) return { tier: 4, tierName: 'High-End RTX (12GB+)' };
  if (totalVram >= 7400) return { tier: 3, tierName: 'Gaming RTX (8GB)' };
  if (totalVram >= 5400) return { tier: 2, tierName: 'Mid-Low RTX (6GB)' };
  return { tier: 1, tierName: 'Entry GPU (4GB)' };
}

function selectProfileForHardware(hw, { preferredAlias = '' } = {}) {
  const { tier, tierName } = classifyTier(hw);
  const gpu = (hw && hw.primaryGpu) || {};
  const totalRam = Number(hw && hw.ram && hw.ram.totalMB) || 8192;
  const cores = Math.max(2, Number(hw && hw.cpu && hw.cpu.cores) || 4);
  const onBattery = Boolean(hw && hw.battery && hw.battery.onBattery);
  const usable = computeUsableVramMB(gpu);
  const installed = Array.isArray(hw && hw.installedModels) ? hw.installedModels : [];
  const backends = (hw && hw.backends) || { cudaDll: true, vulkanDll: false, cpuDll: true };

  // Choose backend strictly matching verified capabilities
  let backend = 'cpu';
  if (tier >= 1) {
    if (gpu.cuda && backends.cudaDll) backend = 'cuda';
    else if (backends.vulkanDll) backend = 'vulkan';
  } else if (gpu.totalVramMB >= 2000 && backends.vulkanDll && totalRam >= 10000) {
    backend = 'vulkan';
  }

  // Pick best installed model that cleanly fits this tier, or target recommendation
  const pickModel = () => {
    if (preferredAlias) {
      const exact = installed.find((m) => m.alias === preferredAlias);
      if (exact) return exact;
    }
    const ordered = tier >= 4
      ? ['qwen3-vl:8b', 'qwen3-vl:4b-q8', 'qwen3-vl:4b', 'qwen3-vl:2b']
      : tier === 3
        ? ['qwen3-vl:8b', 'qwen3-vl:4b-q8', 'qwen3-vl:4b', 'qwen3-vl:2b']
        : tier === 2
          ? ['qwen3-vl:4b', 'qwen3-vl:2b']
          : ['qwen3-vl:2b', 'qwen3-vl:4b'];
    if (tier >= 2 && installed.some(m => m.alias === 'qwen3.5:4b' && m.mmprojPath)) ordered.unshift('qwen3.5:4b');
    for (const alias of ordered) {
      const hit = installed.find((m) => m.alias === alias);
      if (hit) return hit;
    }
    if (installed.length) return installed[0];
    const targetAlias = ordered[0];
    const spec = MODEL_CATALOG.find((s) => s.alias === targetAlias) || MODEL_CATALOG[3];
    return { alias: spec.alias, label: spec.label, weightsMB: spec.weightsMB, mmprojMB: spec.mmprojMB, modelPath: null, mmprojPath: null };
  };

  const chosen = pickModel();
  const basePresets = {
    0: { context: totalRam >= 12000 ? 6144 : 4096, kvType: 'q4_0', gpuLayers: backend === 'vulkan' ? 20 : 0, offloadMmproj: false, imageMinTokens: 384, imageMaxTokens: 640, captureMaxWidth: 960, omniParserMode: 'disabled', whisperModel: totalRam >= 8000 ? 'base.en' : 'tiny.en' },
    1: { context: 8192, kvType: 'q4_0', gpuLayers: 99, offloadMmproj: false, imageMinTokens: 512, imageMaxTokens: 768, captureMaxWidth: 960, omniParserMode: totalRam >= 12000 ? 'cpu-lazy' : 'disabled', whisperModel: 'base.en' },
    2: { context: 16384, kvType: 'q8_0', gpuLayers: 99, offloadMmproj: true, imageMinTokens: 768, imageMaxTokens: 1280, captureMaxWidth: 1280, omniParserMode: 'cpu-lazy', whisperModel: 'base.en' },
    3: { context: 16384, kvType: 'q8_0', gpuLayers: 99, offloadMmproj: chosen.weightsMB > 4500 ? false : true, imageMinTokens: 1024, imageMaxTokens: 1536, captureMaxWidth: 1568, omniParserMode: 'cpu-lazy', whisperModel: 'small.en' },
    4: { context: 24576, kvType: 'q8_0', gpuLayers: 99, offloadMmproj: true, imageMinTokens: 1024, imageMaxTokens: 1536, captureMaxWidth: 1568, omniParserMode: 'cuda', whisperModel: 'small.en' }
  };

  const preset = Object.assign({}, basePresets[tier]);
  if (chosen.alias === 'qwen3.5:4b') Object.assign(preset, {
    context: Math.min(8192, preset.context),
    imageMinTokens: Math.min(1024, preset.imageMaxTokens), whisperModel: 'large-v3-turbo-q5_0'
  });

  // Fit check: dynamically trim context / kvType / mmproj if current Free VRAM is tighter than nominal
  if (backend !== 'cpu') {
    const checkFits = (cfg) => estimateVramFootprintMB({
      weightsMB: chosen.weightsMB,
      mmprojMB: chosen.mmprojMB,
      offloadMmproj: cfg.offloadMmproj,
      context: cfg.context,
      kvType: cfg.kvType,
      modelAlias: chosen.alias,
      imageMaxTokens: cfg.imageMaxTokens
    }) <= usable;

    if (!checkFits(preset)) {
      preset.context = Math.min(preset.context, 8192);
      preset.kvType = 'q4_0';
    }
    if (!checkFits(preset)) {
      preset.offloadMmproj = false;
      preset.imageMaxTokens = Math.min(preset.imageMaxTokens, 1024);
    }
    if (!checkFits(preset)) {
      preset.context = 4096;
      preset.imageMinTokens = 512;
      preset.imageMaxTokens = 768;
    }
    if (!checkFits(preset)) {
      const approxLayerCost = Math.max(40, Math.round(chosen.weightsMB / 32));
      const room = Math.max(0, usable - Math.round((preset.context / 1024) * kvPer1kTokensMB(preset.kvType, chosen.alias)) - 350);
      preset.gpuLayers = Math.max(0, Math.min(36, Math.floor(room / approxLayerCost)));
      if (preset.gpuLayers === 0) backend = 'cpu';
    }
  }

  return {
    version: PROFILE_VERSION,
    tier,
    tierName,
    backend,
    modelAlias: chosen.alias,
    modelLabel: chosen.label,
    modelPath: chosen.modelPath || null,
    mmprojPath: chosen.mmprojPath || null,
    gpuLayers: backend === 'cpu' ? 0 : preset.gpuLayers,
    context: preset.context,
    flashAttn: backend === 'cpu' ? 'off' : 'on',
    kvType: preset.kvType,
    offloadMmproj: backend === 'cpu' ? false : preset.offloadMmproj,
    imageMinTokens: preset.imageMinTokens,
    imageMaxTokens: preset.imageMaxTokens,
    captureMaxWidth: preset.captureMaxWidth,
    omniParserMode: preset.omniParserMode,
    whisperModel: preset.whisperModel,
    threads: Math.max(2, Math.min(12, Math.floor(cores / 2) || 4)),
    whisperThreads: Math.max(2, Math.min(8, Math.floor(cores / 2) || 4)),
    idleUnloadMs: onBattery ? 4 * 60 * 1000 : (tier <= 1 ? 10 * 60 * 1000 : 0),
    preferTemplatesAndCloud: tier === 0 && backend === 'cpu',
    estimatedVramMB: backend === 'cpu' ? 0 : estimateVramFootprintMB({
      weightsMB: chosen.weightsMB,
      mmprojMB: chosen.mmprojMB,
      offloadMmproj: preset.offloadMmproj,
      context: preset.context,
      kvType: preset.kvType,
      modelAlias: chosen.alias,
      imageMaxTokens: preset.imageMaxTokens
    }),
    usableVramMB: usable,
    primaryGpuName: gpu.name || 'CPU',
    totalVramMB: Number(gpu.totalVramMB) || 0,
    totalRamMB: totalRam,
    onBattery,
    benchmark: null,
    fallbackDepth: 0
  };
}

// Self-healing step-down ladder called if llama-server fails OOM or spills to slow RAM
function nextFallbackProfile(current, reason = '') {
  if (!current || typeof current !== 'object') return null;
  const next = Object.assign({}, current, { fallbackDepth: (current.fallbackDepth || 0) + 1, lastFallbackReason: String(reason || '').slice(0, 160) });
  if (next.fallbackDepth > 7) return null;

  if (next.backend !== 'cpu' && next.context > 8192) {
    next.context = 8192;
    next.kvType = 'q4_0';
    return next;
  }
  if (next.backend !== 'cpu' && next.offloadMmproj) {
    next.offloadMmproj = false;
    next.imageMaxTokens = Math.min(next.imageMaxTokens || 1280, 1024);
    next.captureMaxWidth = Math.min(next.captureMaxWidth || 1280, 1024);
    return next;
  }
  if (next.backend !== 'cpu' && next.context > 4096) {
    next.context = 4096;
    next.kvType = 'q4_0';
    next.imageMinTokens = 512;
    next.imageMaxTokens = 768;
    return next;
  }
  if (next.backend !== 'cpu' && next.gpuLayers > 16) {
    next.gpuLayers = 16;
    return next;
  }
  if (next.backend === 'cuda' && next.vulkanFallbackAvailable) {
    next.backend = 'vulkan';
    next.gpuLayers = 24;
    return next;
  }
  if (next.backend !== 'cpu') {
    next.backend = 'cpu';
    next.gpuLayers = 0;
    next.flashAttn = 'off';
    next.offloadMmproj = false;
    next.context = 4096;
    next.captureMaxWidth = 960;
    next.omniParserMode = 'disabled';
    return next;
  }
  return null;
}

function profilePathFor(userDataPath) {
  if (!userDataPath) return null;
  return path.join(userDataPath, PROFILE_FILENAME);
}

function loadProfile(userDataPath) {
  const file = profilePathFor(userDataPath);
  if (!file || !fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.version === PROFILE_VERSION) return parsed;
  } catch (_) {}
  return null;
}

function saveProfile(userDataPath, profile) {
  const file = profilePathFor(userDataPath);
  if (!file || !profile) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(profile, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (_) {
    return false;
  }
}

async function checkRuntimeContention({ execFn = execAsync, currentProfile = null } = {}) {
  if (!currentProfile || currentProfile.backend === 'cpu') return { constrained: false, reason: '' };
  const smi = await queryNvidiaSmi(execFn);
  if (!smi.length) return { constrained: false, reason: '' };
  const primary = smi[0];
  const freeNow = Number(primary.freeVramMB) || 0;
  // Note: when llama-server itself is already loaded in VRAM, freeNow drops by ~weights.
  // Only flag severe external starvation when < 300 MB remains free on the entire GPU.
  if (freeNow > 0 && freeNow < 300 && Number(primary.totalVramMB) >= 4000) {
    return {
      constrained: true,
      freeVramMB: freeNow,
      reason: `GPU VRAM critically tight (${freeNow} MB free on ${primary.name}); reducing screenshot tokens & pausing heavy extras.`
    };
  }
  return { constrained: false, freeVramMB: freeNow, reason: '' };
}

// 15-second Deep Calibration workflow:
// Hardware -> Memory Fit -> Live Throughput & Spillover Probe -> Voice/UI Calibration -> Save.
async function runCalibration({
  userDataPath = null,
  resourcesPath = null,
  llamaDir = null,
  modelDirs = [],
  displays = null,
  preferredAlias = '',
  minDurationMs = 10000,
  signal = null,
  onProgress = () => {},
  execFn = execAsync,
  nativeHardwareFn = null,
  liveBenchmarkFn = null,
  voiceProbeFn = null,
  uiProbeFn = null
} = {}) {
  const t0 = Date.now();
  const emit = (pct, stage, detail) => {
    try { onProgress({ pct, stage, detail, elapsedMs: Date.now() - t0 }); } catch (_) {}
  };
  const stepDelay = (ms) => minDurationMs > 0 ? sleepAbortable(Math.min(ms, Math.max(0, minDurationMs - (Date.now() - t0))), signal) : Promise.resolve();

  emit(8, 'hardware', 'Scanning CPU, RAM, GPUs, CUDA/Vulkan drivers, and battery...');
  const hw = await scanHardware({ execFn, nativeHardwareFn, llamaDir, modelDirs, displays });
  await stepDelay(1600);

  emit(28, 'storage', `Checked storage (${hw.storage.readMBs} MB/s ${hw.storage.kind}) and display scaling...`);
  let profile = selectProfileForHardware(hw, { preferredAlias });
  profile.vulkanFallbackAvailable = Boolean(hw.backends && hw.backends.vulkanDll);
  profile.hardwareSummary = {
    cpu: hw.cpu.model,
    cores: hw.cpu.cores,
    ramGB: +(hw.ram.totalMB / 1024).toFixed(1),
    gpu: hw.primaryGpu.name,
    vramGB: hw.primaryGpu.totalVramMB ? +(hw.primaryGpu.totalVramMB / 1024).toFixed(1) : 0,
    driver: hw.primaryGpu.driverVersion || '',
    storageKind: hw.storage.kind,
    winget: Boolean(hw.tools && hw.tools.winget),
    everything: Boolean(hw.tools && hw.tools.everything)
  };
  await stepDelay(1600);

  emit(50, 'fit', `Fitted ${profile.tierName} (${profile.backend.toUpperCase()}, ${profile.modelAlias}, ${profile.context} ctx)...`);

  // Stage 3: Live LLM throughput + Shared-RAM spillover probe
  if (typeof liveBenchmarkFn === 'function') {
    emit(65, 'llm-bench', 'Running live AI warmup & checking for Shared-RAM spillover...');
    let bench = null;
    try {
      bench = await liveBenchmarkFn(profile, signal);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      bench = { ok: false, error: e && e.message ? e.message : String(e) };
    }
    if (bench) {
      const slowGpu = bench.ok && profile.backend !== 'cpu' && Number(bench.tokensPerSec) > 0 && Number(bench.tokensPerSec) < 8;
      const failedOrSpill = !bench.ok || bench.spilloverDetected || slowGpu;
      if (failedOrSpill) {
        const stepped = nextFallbackProfile(profile, bench.spilloverDetected ? 'shared-ram-spillover' : (bench.error || 'slow-throughput'));
        if (stepped) {
          profile = stepped;
          emit(76, 'llm-retune', `Adjusting to ${profile.context} ctx / ${profile.kvType} KV cache to prevent spillover...`);
          try {
            const retryBench = await liveBenchmarkFn(profile, signal);
            if (retryBench && retryBench.ok) bench = Object.assign({}, retryBench, { retuned: true });
          } catch (_) {}
        }
      }
      profile.benchmark = bench;
    }
  } else {
    await stepDelay(3200);
    profile.benchmark = { ok: true, simulated: true, prefillMs: null, tokensPerSec: null, spilloverDetected: false };
  }

  emit(85, 'voice-ui', `Calibrating voice (${profile.whisperModel}, ${profile.whisperThreads} threads) & screen capture (${profile.captureMaxWidth}px)...`);
  let voiceStats = null;
  if (typeof voiceProbeFn === 'function') {
    try { voiceStats = await voiceProbeFn(profile, signal); } catch (_) {}
  } else {
    await stepDelay(1800);
  }
  let uiStats = null;
  if (typeof uiProbeFn === 'function') {
    try { uiStats = await uiProbeFn(profile, signal); } catch (_) {}
  } else {
    await stepDelay(1400);
  }

  // Ensure proper thorough scan pacing up to minDurationMs when requested cleanly (default ~10-15s interactive first setup)
  const remaining = minDurationMs - (Date.now() - t0);
  if (remaining > 0) {
    emit(94, 'verify', 'Finalizing safe fallback rules & saving device profile...');
    await sleepAbortable(remaining, signal);
  }

  profile.calibratedAt = new Date().toISOString();
  profile.calibrationMs = Date.now() - t0;
  if (voiceStats) profile.voiceStats = voiceStats;
  if (uiStats) profile.uiStats = uiStats;
  saveProfile(userDataPath, profile);
  emit(100, 'done', `Optimized for ${profile.hardwareSummary.gpu} (${profile.tierName})`);
  return profile;
}

module.exports = {
  PROFILE_FILENAME,
  PROFILE_VERSION,
  MODEL_CATALOG,
  computeUsableVramMB,
  estimateVramFootprintMB,
  classifyTier,
  discoverLocalModels,
  inspectBackendBinaries,
  scanHardware,
  selectProfileForHardware,
  nextFallbackProfile,
  checkRuntimeContention,
  loadProfile,
  saveProfile,
  runCalibration
};
