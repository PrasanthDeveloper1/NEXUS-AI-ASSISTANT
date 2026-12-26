# NEXUS — Reconstructed Developer Source Repository

This repository contains the complete, bug-fixed, reverse-engineered source code for **NEXUS** (version **0.1.15**), ready for development, customization, and future upgrades. Owned and maintained by **Prasanth**.

---

## 📁 Repository Structure

```
d:\NUS\
├── companion/                      # Core companion overlay and engine modules
│   ├── index.js                    # Companion overlay controller & IPC router (4,779 lines)
│   ├── home/                       # Dashboard UI (HTML, CSS, JS, preload)
│   ├── renderer/                   # Floating "Knot" UI & Web Audio synthesizer
│   └── src/                        # Subsystem implementations:
│       ├── reflex/                 # Voice command classification & router (listen.js, jev.js, router.js)
│       ├── guide/                  # Step-by-step UI guides & assignment solver (session.js, solve.js)
│       ├── hands/                  # Computer control agent (actions.js, consent.js, agent.js)
│       ├── recall/                 # Hybrid vector + BM25 memory retrieval (recall.js, embed.js)
│       ├── voice/                  # Offline Kokoro TTS engine worker (engine-worker.js, lines.js)
│       └── win/                    # Windows UI Automation probe & OCR sidecars (probe.ps1, ocr.ps1)
│
├── src/                            # Host main process scripts
│   ├── main-companion.js           # Electron app lifecycle entry point
│   ├── stt-local.js                # Whisper.cpp integration and speech-to-text runner
│   ├── whisper-server.js           # Local resident HTTP daemon for low-latency audio inference
│   ├── ai.js                       # Claude / Gemini client connectors
│   └── db.js                       # SQLite database manager (data/nus.db)
│
├── resources/                      # External native binaries and AI models
│   ├── whisper/                    # whisper-cli.exe, whisper-server.exe, and GGML CPU DLLs
│   ├── whisper-models/             # Speech recognition model (ggml-base.en-q5_1.bin)
│   ├── embed-models/               # Semantic embedding model (all-MiniLM-L6-v2 ONNX)
│   └── win/                        # PowerShell sidecars (probe.ps1, hands.ps1, ocr.ps1)
│
├── vendor/                         # Development fallback paths for AI models and binaries
├── scripts/                        # Build & deployment automation scripts
│   ├── pack.js                     # Compiles code into production-ready app.asar
│   └── deploy.js                   # Backs up installed app and deploys changes with 1 command
│
└── package.json                    # Project configuration and dependency manifest
```

---

## 🛠️ Fixes Applied in this Reconstructed Codebase

1. **Microphone Sensitivity Fixed (`companion/src/reflex/listen.js` & `companion/index.js`):**
   * **`speechRms` lowered from `400` to `120`:** Standard laptop and headset microphones now register properly without your voice being discarded as background noise.
   * **`pauseMs` increased from `450ms` to `700ms`:** Prevents speech from being chopped in half when pausing naturally between words.
   * **`preRollMs` increased to `300ms`:** Ensures the first syllable of your sentence is never clipped off.
   * **`RMS_GATE` lowered from `240` to `100`:** Eliminates the *"I did not catch that. Hold the key and speak"* error on quiet voices.

2. **Environment Variable Overrides Added:**
   You can customize sensitivity anytime without editing code:
   * `NUS_SPEECH_RMS`: Custom speech RMS threshold (default: `120`).
   * `NUS_PAUSE_MS`: Custom pause tolerance in ms (default: `700`).
   * `NUS_RMS_GATE`: Custom noise gate (default: `100`).

---

## 🚀 How to Modify and Build

### 1. Make Your Modifications
Edit any file in `companion/` or `src/` as desired.

### 2. Compile to Production ASAR
Run the build script:
```bash
npm run pack
```
This automatically packages the clean source files into `dist/app.asar` and extracts the required native DLLs and out-of-process workers into `dist/app.asar.unpacked`.

### 3. Deploy and Test Your Changes
To test your changes in the application with automated backup of the old build:
```bash
npm run deploy
```
* Safely stops any running `NEXUS.exe` / `Nus Companion.exe` process.
* Backs up `app.asar` to `app.asar.bak`.
* Copies your newly compiled `app.asar` and unpacked dependencies into place.

### 4. Launch the Application on Desktop
To launch the application into your Windows interactive desktop session:
```bash
npm run launch
```
* Runs `NEXUS.exe` via Windows Task Scheduler so that it runs completely independently of your terminal or IDE environment.

---

## 🧠 Optional: Upgrading to the Higher-Accuracy Speech Model
To upgrade speech recognition accuracy even further:
```bash
npm run upgrade-model
```
This automatically downloads the official `ggml-small.en-q5_1.bin` (~244 MB) quantized model from Hugging Face into `resources/whisper-models/` and `vendor/`. The app will automatically detect and prioritize it over `base.en`.

