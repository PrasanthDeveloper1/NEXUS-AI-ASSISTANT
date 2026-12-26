// scripts/download-small-model.js
// Downloads ggml-small.en-q5_1.bin (~182 MB) from HuggingFace directly into vendor/whisper-models
// and the installed application resources, providing higher speech recognition accuracy.

const fs = require('fs');
const path = require('path');
const https = require('https');

const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin';
const rootDir = path.resolve(__dirname, '..');
const targetVendorDir = path.join(rootDir, 'vendor', 'whisper-models');
const targetVendorFile = path.join(targetVendorDir, 'ggml-small.en-q5_1.bin');

const installModelsDir = path.join(
  process.env.LOCALAPPDATA || 'C:\\Users\\p1917\\AppData\\Local',
  'Programs',
  'nus-companion',
  'resources',
  'whisper-models'
);
const targetInstallFile = path.join(installModelsDir, 'ggml-small.en-q5_1.bin');

function download(url, dest, callback) {
  const file = fs.createWriteStream(dest + '.tmp');
  console.log(`[model] Downloading from: ${url}`);
  
  function get(currentUrl) {
    https.get(currentUrl, (response) => {
      // Follow redirects
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        console.log(`[model] Following redirect to: ${response.headers.location}`);
        return get(response.headers.location);
      }

      if (response.statusCode !== 200) {
        return callback(new Error(`Failed to download: HTTP ${response.statusCode}`));
      }

      const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
      let downloadedBytes = 0;
      let lastReport = Date.now();

      response.on('data', (chunk) => {
        downloadedBytes += chunk.length;
        file.write(chunk);
        if (Date.now() - lastReport > 1000) {
          lastReport = Date.now();
          const pct = totalBytes ? ((downloadedBytes / totalBytes) * 100).toFixed(1) : '?';
          console.log(`[model] Progress: ${(downloadedBytes / (1024 * 1024)).toFixed(1)} MB / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB (${pct}%)`);
        }
      });

      response.on('end', () => {
        file.end(() => {
          fs.renameSync(dest + '.tmp', dest);
          console.log(`[model] Saved to: ${dest}`);
          callback(null);
        });
      });
    }).on('error', (err) => {
      fs.unlink(dest + '.tmp', () => {});
      callback(err);
    });
  }

  get(url);
}

if (!fs.existsSync(targetVendorDir)) fs.mkdirSync(targetVendorDir, { recursive: true });

console.log('[model] Initiating high-accuracy Whisper model upgrade (small.en-q5_1)...');
download(MODEL_URL, targetVendorFile, (err) => {
  if (err) {
    console.error('[model] Download failed:', err.message);
    process.exit(1);
  }

  if (fs.existsSync(installModelsDir)) {
    console.log(`[model] Copying to installed app directory: ${targetInstallFile}`);
    fs.copyFileSync(targetVendorFile, targetInstallFile);
  }

  console.log('\n[model] Upgrade complete! NŪS Companion will now automatically prioritize small.en-q5_1.bin.');
});

