<div align="center">

<img src="docs/assets/nexus-hero-3d.jpg" alt="NEXUS AI Assistant — 3D Core Concept" width="100%" />

<br />

<img src="companion/renderer/stealth-core.png" alt="NEXUS Floating Core Icon" width="92" />

# NEXUS AI Assistant

**An autonomous Windows desktop companion created and developed by [Prasanth](https://github.com/PrasanthDeveloper1) — built to hear your voice locally, understand your active screen, search your PC instantly, and execute guarded Windows actions.**

[![Version](https://img.shields.io/badge/version-0.2.0-22D3EE?style=for-the-badge)](package.json)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0EA5E9?style=for-the-badge)](#getting-started)
[![Electron](https://img.shields.io/badge/Electron-33.4-47848F?style=for-the-badge)](#tech-stack)
[![Node](https://img.shields.io/badge/Node-%3E%3D18-10B981?style=for-the-badge)](#getting-started)
[![STT](https://img.shields.io/badge/Speech-Local%20Whisper.cpp-F59E0B?style=for-the-badge)](#voice--local-speech-pipeline)
[![License](https://img.shields.io/badge/License-MIT-64748B?style=for-the-badge)](#license--open-source-credits)

</div>

---

## Overview

**NEXUS** is a local-first Windows desktop AI assistant designed around three engineering principles:

1. **Privacy & Local Execution First** — Speech recognition runs offline on CPU via `whisper.cpp`, local file search indexes directly in memory, and local vision/language inference can run through an embedded `llama.cpp` server. Saved API keys never silently send microphone audio to the cloud.
2. **Deterministic Verification Over Blind Automation** — Windows controls, file moves, window layouts, audio levels, and media sessions are read back and verified against live OS state instead of assuming a click succeeded.
3. **Human-in-the-Loop Safety** — Multi-step file plans, window closes, group minimizations, shortcuts, and UI button actions pause for an explicit on-screen **Yes** / **Not now** approval. Core focus and secret-field guards remain active even when optional safety checks are toggled off.

---

## Architecture at a Glance

```mermaid
flowchart LR
    subgraph UI ["Desktop Overlay & Dashboard (Chromium Renderers)"]
        Core["Floating Core & Quick Ask<br/>(companion/renderer/)"]
        Home["Home Dashboard & Settings<br/>(companion/home/)"]
        Worklet["PCM AudioWorklet<br/>(pcm-processor.js)"]
    end

    subgraph Main ["Electron Main Process (src/ & companion/index.js)"]
        Orch["Orchestrator & IPC Router"]
        Search["In-Memory File Search Engine<br/>(companion/src/search/)"]
        Router["Command & Workflow Router<br/>(app/, workflows/, context/)"]
        Hands["Guarded Hands Agent & Consent<br/>(companion/src/hands/)"]
        DB["SQLite (sql.js) & Encrypted Store<br/>(src/db.js, store.js)"]
    end

    subgraph Local ["Local AI Daemons (127.0.0.1)"]
        Whisper["whisper-server.exe<br/>(Local STT)"]
        Llama["Embedded llama-server<br/>(Optional Local Vision/LLM)"]
    end

    subgraph Win ["Windows Native Perception & Control"]
        UIA["Win32 / UIA Probe<br/>(probe.ps1 & FlaUIReader)"]
        OCR["WinRT On-Device OCR<br/>(ocr.ps1)"]
        Input["Verified Desktop Actions<br/>(hands.ps1 & desktop.ps1)"]
        CDP["Guarded Chromium CDP Bridge<br/>(browser-cdp.js)"]
    end

    Core <-->|"companion:* IPC"| Orch
    Home <-->|"home:* IPC"| Orch
    Worklet -->|"16 kHz Int16 PCM"| Orch
    Orch --> Whisper
    Orch --> Llama
    Orch --> Search
    Orch --> Router
    Router --> Hands
    Hands --> UIA
    Hands --> OCR
    Hands --> Input
    Hands --> CDP
    Orch --> DB
    Orch -.->|"Optional & explicit"| Cloud["Gemini / OpenAI / Anthropic / Groq / NVIDIA"]
```

---

## Voice & Local Speech Pipeline

<p align="center">
  <img src="docs/assets/nexus-voice-pipeline-3d.jpg" alt="3D isometric voice-to-action pipeline: microphone, neural Whisper prism, router ring, and desktop action tiles" width="100%" />
</p>

NEXUS captures push-to-talk audio (`Ctrl + Alt`) through a dedicated Chromium `AudioWorklet` and decodes speech locally with a resident `whisper-server.exe` daemon — keeping voice commands fast, private, and reliable across laptop arrays and Bluetooth headsets.

```mermaid
sequenceDiagram
    participant User as User (Ctrl + Alt)
    participant Mic as AudioWorklet (pcm-processor.js)
    participant Prep as PTT Audio Conditioning (ptt-audio.js)
    participant STT as Local whisper-server.exe
    participant Route as Voice Command Router

    User->>Mic: Hold Ctrl + Alt & speak
    Mic->>Prep: Resampled 16 kHz Int16 PCM (incl. 8 kHz HFP upsampling)
    User->>Prep: Release keys
    Prep->>Prep: 20 ms RMS silence trim + software gain (up to 12x)
    Prep->>STT: Padded WAV utterance (small.en / large-v3-turbo)
    STT-->>Route: Cleaned transcript + loop guard
    Route-->>User: Verified local action or preview card
```

### Key Audio & Speech Highlights
- **Narrow-band headset resilience:** `companion/renderer/pcm-processor.js` properly upsamples 8 kHz Bluetooth Hands-Free audio to 16 kHz instead of doubling pitch and halving command length.
- **20 ms frame conditioning:** `companion/src/app/ptt-audio.js` trims leading/trailing silence and applies capped software normalization (up to `12×`) so quiet microphones remain intelligible without modifying OS volume sliders.
- **Offline model pairing:** Supports `ggml-small.en-q5_1.bin` for fast English desktop commands and `ggml-large-v3-turbo-q5_0.bin` for multilingual/long-form transcription, with optional Silero VAD (`companion/src/reflex/listen.js`).
- **Hallucination & fragment guards:** `companion/src/app/voice-command.js` and `companion/src/stt.js` drop decoder repetition loops and hold malformed search commands for review rather than triggering unintended clicks.
- **Offline TTS replies:** `companion/src/voice/` integrates a Kokoro TTS worker for optional spoken responses.

---

## Guarded Windows Automation & Multi-Layer Perception

<p align="center">
  <img src="docs/assets/nexus-desktop-agents-3d.jpg" alt="3D exploded 4-layer architecture stack: neural baseplate, Windows UI Automation wireframe, vision/OCR scan plane, and crystalline safety shield with cursor" width="100%" />
</p>

NEXUS perceives Windows through a layered fallback stack so it acts on exact OS controls whenever possible — and pauses for confirmation on sensitive actions.

| Layer | Module | Role |
| :--- | :--- | :--- |
| **1. Hardware & Local AI** | `src/optimizer/`, `src/llama-server.js` | Hardware profiler calibrates VRAM, context window, Whisper threads, and capture resolution for the host PC. |
| **2. Accessibility Tree (Primary)** | `companion/src/win/probe.ps1`, `resources/flaui-reader/` | Native Win32/UIA inspection with a self-contained C# FlaUI sidecar fallback for rich desktop controls. |
| **3. OCR & Visual Fallback** | `companion/src/win/ocr.ps1`, `resources/omniparser/` | On-device WinRT OCR and optional YOLOv9-E box detection when both accessibility readers return no controls. |
| **4. Consent & Verified Execution** | `companion/src/hands/`, `companion/src/workflows/` | Enforces focus/secret-field guards, shows preview approvals (`Yes` / `Not now`), and reads back OS state to confirm success. |

### Supported Windows & App Controls
- **Window management:** Detect active app, list open windows, launch/focus apps, switch back to previous window, side-by-side snap, maximize/restore, minimize all except one app, or close with title confirmation.
- **UI & shortcut actions:** Open verified menus, click unique accessible buttons, and dispatch supported shortcuts (`Ctrl+T`, command palette, slide show) strictly to the verified foreground window.
- **Media, sound & display:** Control active Windows media sessions, set/mute default playback volume with readback verification, and adjust internal/DDC-CI display brightness (5% minimum floor).
- **Guarded browser bridge:** Connects to a dedicated Chromium profile over localhost CDP (`companion/src/hands/browser-cdp.js`), inspecting only the page matching the foreground window title.

---

## Instant Local File Search, File Plans & Hybrid Recall

<p align="center">
  <img src="docs/assets/nexus-search-recall-3d.jpg" alt="3D orbital constellation of indexed folders, document slabs, and data cubes linked to a central glowing prism lens" width="100%" />
</p>

### Local File Search (`companion/src/search/`)
- **In-memory fixed-drive index:** Runs offline on CPU without requiring Everything or administrator privileges, capped at 1.2 million entries with live filesystem watching and a periodic refresh snapshot in `%APPDATA%\NEXUS\companion\file-search\index.jsonl`.
- **Rich natural queries:** Filter by name, folder, extension, size (`> 2 MB`), modification date (`yesterday`, `last week`, `2026-12-23`), spoken digits (`Silver Meadow eight five three seven`), and on-demand extracted document text (PDF, DOCX, TXT, Markdown).
- **Safe duplicate detection:** Groups same-size candidates using SHA-256 (bounded per query) and never deletes duplicates automatically.
- **Stale-result protection:** Numbered result buttons expire after two minutes and re-verify file identity, size, and timestamps before opening.

### Safe File Plans & Session Undo (`companion/src/workflows/file-actions.js`)
- Supports creating folders/files, renaming, copying, moving (same-drive), organizing top-level folders by file type, and recycling selected items inside the user profile.
- Every plan shows exact absolute paths in a scrollable preview and requires the on-screen **Yes** button (voice `"yes"` cannot approve a file plan).
- Rejects linked paths, protected roots, dot-folders, `AppData`, and name overwrites. Keeps up to 20 session operations for safe Undo.

### Hybrid Memory & Recall (`companion/src/recall/`)
- Combines **BM25 lexical search** with **ONNX semantic vector embeddings** (`all-MiniLM-L6-v2`) stored alongside session transcripts in SQLite (`sql.js`) for fast local context retrieval.

---

## Keyboard Shortcuts & Controls

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Alt` *(hold)* | Push-to-talk voice command *(or toggle when Open Mic is enabled)* |
| `Ctrl + Shift + T` | Select and ask about whatever is currently under the cursor |
| `Ctrl + Shift + Space` | Show or hide the floating NEXUS core |
| `Ctrl + Shift + X` | Hide the overlay immediately |
| `Escape` | Cancel pending approval or stop subsequent workflow steps |

> **Tip:** Open-mic mode intentionally blocks local file search and Hands task execution for safety. Keep **Hands** and **Safety checks** enabled when running desktop or file-plan commands.

---

## Tech Stack

| Category | Technologies |
| :--- | :--- |
| **Desktop Shell** | Electron `33.4.x`, Node.js `>=18`, PowerShell 5.1 sidecars |
| **Speech & Audio** | `whisper.cpp` (`whisper-server.exe` / `whisper-cli.exe`), Web Audio `AudioWorklet`, Kokoro TTS (`sherpa-onnx-node`) |
| **Local AI & Vision** | Embedded `llama.cpp` server, `onnxruntime-node`, WinRT `Windows.Media.Ocr`, FlaUI (C# .NET 8), optional OmniParser YOLOv9-E |
| **Document Parsing & DB** | `sql.js` (WASM SQLite), `pdf-parse`, `mammoth` (DOCX), `exceljs` |
| **Optional Cloud SDKs** | `@google/genai`, `openai`, `@anthropic-ai/sdk`, plus Groq & NVIDIA compatible endpoints |
| **Packaging & Build** | `@electron/asar`, `electron-builder` (NSIS + Portable x64), `rcedit` |

---

## Project Structure

```text
NEXUS-AI-ASSISTANT/
├── companion/
│   ├── index.js                  # Main companion orchestrator & IPC hub (5,361 lines)
│   ├── preload.js                # Overlay context bridge
│   ├── home/                     # Dashboard UI (settings, recall, folders, tasks, map)
│   ├── renderer/                 # Floating core UI, Quick Ask, cues & AudioWorklet (pcm-processor.js)
│   └── src/
│       ├── app/                  # Router, voice-command guard, ptt-audio, capture coordinator
│       ├── context/              # Phase 4 active-window context, advice, reading & controls
│       ├── guide/                # Step-by-step UI guide & assignment assistant
│       ├── hands/                # Guarded desktop agent, consent, CDP bridge & trajectory
│       ├── integrations/         # Native bridge & FlaUI sidecar client
│       ├── recall/               # Hybrid BM25 + vector embedding memory
│       ├── reflex/               # Fast voice listener, router, rules & PowerShell sidecars
│       ├── search/               # In-memory local file index, query parser & spoken matching
│       ├── tasks/                # Task supervisor & foreground-owner guards
│       ├── tools/                # Utility tool modules
│       ├── voice/                # Offline TTS worker & PTT chord handler
│       ├── win/                  # Win32 UIA probe & WinRT OCR helpers
│       └── workflows/            # Explorer workflows, file plans & Windows templates
├── src/
│   ├── main-companion.js         # Electron app lifecycle entry point
│   ├── stt-local.js              # Local whisper.cpp runner & model selection
│   ├── whisper-server.js         # Resident HTTP whisper daemon
│   ├── llama-server.js           # Embedded local LLM/vision server manager
│   ├── db.js                     # SQLite database wrapper
│   ├── ai.js / claude-pool.js    # Provider connectors & CLI pool
│   ├── secrets.js                # Encrypted credential helpers
│   ├── core/                     # Home IPC & single-instance manager
│   ├── optimizer/                # PC hardware profiler & model manager
│   └── providers/                # Local engine & model profiles
├── resources/
│   ├── chrome-extension/         # Companion Chrome extension bridge
│   ├── flaui-reader/             # C# FlaUI Windows UIA helper source
│   ├── omniparser/               # Optional YOLOv9-E visual box detector adapter
│   ├── whisper/                  # whisper.cpp binaries & CPU GGML libraries
│   └── win/                      # probe.ps1, hands.ps1, ocr.ps1
├── vendor/                       # Fallback binary & tokenizer paths
├── docs/
│   ├── assets/                   # 3D README visuals
│   ├── local-file-search.md      # Local search capabilities & privacy guide
│   ├── phase-1-2.md              # Voice search & file plans reference
│   └── phase-3.md                # Windows & app control reference
├── back test/                    # Prompt routing & sandbox evaluation suite
├── qa-runner/                    # Live desktop QA harness
├── scripts/                      # Pack, deploy, launch, model download & test scripts
├── ARCHITECTURE.md               # Internal topology & IPC reference
├── THIRD_PARTY_ADAPTATION.md     # Research integration notes
└── package.json                  # Dependencies, build config & npm scripts
```

---

## Getting Started

### Prerequisites
- **Windows 10 / 11 (x64)**
- **Node.js `>= 18`** and `npm`
- Optional: **.NET 8 SDK** if rebuilding `resources/flaui-reader/` from C# source

### 1. Clone & Install

```bash
git clone https://github.com/PrasanthDeveloper1/NEXUS-AI-ASSISTANT.git
cd NEXUS-AI-ASSISTANT
npm install
```

### 2. Local Model Weights *(Excluded from Git)*

To keep this repository lightweight and within GitHub file-size limits, large binary weights are ignored in `.gitignore` and should be placed locally if you want full offline speech, embeddings, or local vision models:

| Asset | Local Path | Purpose |
| :--- | :--- | :--- |
| `ggml-small.en-q5_1.bin` | `resources/whisper-models/` | Fast offline English voice commands *(or run `npm run upgrade-model`)* |
| `ggml-large-v3-turbo-q5_0.bin` | `resources/whisper-models/` | High-accuracy multilingual / long-form Whisper STT |
| `ggml-base.en-q5_1.bin` | `resources/whisper-models/` | Lightweight fallback Whisper STT model |
| `model_quantized.onnx` | `resources/embed-models/all-MiniLM-L6-v2/` | Hybrid vector recall embeddings |
| `Qwen3.5-4B-Q4_K_M.gguf` + `mmproj-F16.gguf` | `Local LLM/qwen3.5-4b/` | Optional embedded local vision/language model |
| `llama.cpp` CUDA/CPU binaries | `vendor/llama/` | Optional runtime for embedded `llama-server` |

### 3. Available Scripts

```bash
npm start            # Run NEXUS in development (scripts/dev.js)
npm run test         # Run unit, local workflow & file-search test suites
npm run pack         # Compile app.asar & unpacked native helpers into dist/
npm run build:installer  # Build Windows NSIS installer (x64) via electron-builder
npm run deploy       # Back up existing installation and deploy updated app.asar
npm run launch       # Launch packaged build (scripts/launch.ps1)
npm run backtest     # Run the 400-prompt routing & safety backtest
```

### 4. Security Notes
- API keys are entered inside the **Dashboard → Settings** UI and stored encrypted with Electron/Windows DPAPI (`companion/src/store.js`).
- Never commit `companion-settings.json`, `.env` files, or API keys.

---

## Documentation

- [`docs/local-file-search.md`](docs/local-file-search.md) — Search scope, indexing rules, privacy, and content/duplicate limits
- [`docs/phase-1-2.md`](docs/phase-1-2.md) — Voice search examples, file-plan approvals, and undo guarantees
- [`docs/phase-3.md`](docs/phase-3.md) — Windows/app control commands, media/audio/display verification
- [`THIRD_PARTY_ADAPTATION.md`](THIRD_PARTY_ADAPTATION.md) — Narrow research adapters & integration boundaries

---

## License & Open-Source Credits

**Created and developed by [Prasanth (`PrasanthDeveloper1`)](https://github.com/PrasanthDeveloper1)** and released under the **MIT License**.

NEXUS builds on open-source libraries and research ideas documented in [`THIRD_PARTY_ADAPTATION.md`](THIRD_PARTY_ADAPTATION.md), including:
- **Runtime & AI:** [Electron](https://www.electronjs.org/), [whisper.cpp](https://github.com/ggerganov/whisper.cpp), [llama.cpp](https://github.com/ggerganov/llama.cpp), [ONNX Runtime](https://onnxruntime.ai/), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), and [sql.js](https://sql.js.org/).
- **Windows Automation & Research Patterns:** [FlaUI](https://github.com/FlaUI/FlaUI) (MIT), [Microsoft UFO](https://github.com/microsoft/UFO) (MIT), [Agent-S](https://github.com/simular-ai/Agent-S) (Apache-2.0), [OmniParser](https://github.com/microsoft/OmniParser) (MIT), [browser-use](https://github.com/browser-use/browser-use) (MIT), and [WindowsAgentArena](https://github.com/microsoft/WindowsAgentArena) (MIT).
- **Upstream Desktop Companion Foundation:** MIT-licensed desktop companion base (`potlakai/nus-desktop`).
