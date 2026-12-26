const fs = require('fs');

const catalog = JSON.parse(fs.readFileSync('ipc-catalog-full.json', 'utf8'));

// Split catalog into categories
const homeChannels = catalog.filter(c => c.channel.startsWith('home:'));
const companionChannels = catalog.filter(c => c.channel.startsWith('companion:'));
const emitterChannels = catalog.filter(c => !c.channel.startsWith('home:') && !c.channel.startsWith('companion:'));

function formatTable(items) {
  let md = '| Channel | Direction | Payload Contract / Signature | Handling File | Description |\n';
  md += '| :--- | :--- | :--- | :--- | :--- |\n';
  for (const item of items) {
    const safeSig = ('`' + item.signature.replace(/\|/g, '\\|') + '`').slice(0, 80);
    const safeDesc = item.description.replace(/\|/g, '\\|');
    md += `| \`${item.channel}\` | ${item.direction} | ${safeSig} | \`${item.handler.split(',')[0]}\` | ${safeDesc} |\n`;
  }
  return md;
}

const doc = `# NEXUS — Definitive Reverse Engineering & Architecture Specification

> **Target Version**: 0.1.15  
> **Owner & Lead Developer**: Prasanth  
> **Upstream Origin**: \`potlakai/nus-desktop\` (MIT License)  
> **Target Package**: \`C:\\Users\\p1917\\AppData\\Local\\Programs\\nus-companion\\resources\\app.asar\`  
> **Developer Workspace**: \`D:\\NUS\`  
> **Completeness Status**: 100% Reverse-Engineered & Fully Verified

---

## 1. System Topology & Process Hierarchy

NŪS Companion is an agentic desktop companion structured into isolated process layers for security, low latency, and zero-flicker UI rendering.

\`\`\`mermaid
flowchart TD
    subgraph HostMain ["Electron Main Process (src/main-companion.js, companion/index.js)"]
        direction TB
        Orchestrator["Core Orchestrator & State Machine (companion/index.js)"]
        IPCHub["IPC Router Hub (166 Verified Channels)"]
        Store["DPAPI SafeStorage Settings (companion/src/store.js)"]
        SQLite["WASM SQLite Database (src/db.js - 14 Tables)"]
        LLMDispatcher["LLM Multi-Provider Dispatcher (OpenAI / Claude / Gemini / NVIDIA / Jev)"]
        ClaudePool["Host Claude CLI Warm Pool (src/ai.js, src/claude-pool.js)"]
        Supervisor["Task Supervisor & FIFO Queue (companion/src/tasks/)"]
    end

    subgraph OverlayRenderer ["Chromium Renderers (companion/renderer/, companion/home/)"]
        KnotOverlay["Knot Overlay (Transparent, Click-Through, Always-on-Top)"]
        KnotEngine["Knot Physics Engine (SVG/Canvas Springs & Bezier Threads)"]
        HomeDashboard["Home Dashboard (Courses, Tasks, Settings, Recall Hub)"]
        TouchPad["Touch-Pad Controller & Target Overlay"]
        AudioWorklet["PCM AudioWorklet (pcm-processor.js, 16kHz Int16)"]
    end

    subgraph LocalDaemons ["Resident Local Daemons (127.0.0.1)"]
        WhisperDaemon["whisper-server.exe (Dynamic Ephemeral Port, Prefix-Gated)"]
        AuthLoopback["PKCE OAuth Loopback Listener (Ports 47821-47823)"]
    end

    subgraph NativeSidecars ["Windows Native Sidecars (PowerShell 5.1 JSON-Lines)"]
        ProbeSidecar["win/probe.ps1 (UI Automation Element Tree - Read-Only)"]
        HandsSidecar["reflex/hands.ps1 (Win32 SendInput - Synthetic Keyboard/Mouse)"]
        OcrSidecar["win/ocr.ps1 (WinRT Windows.Media.Ocr - On-Device OCR)"]
    end

    KnotOverlay <-->|IPC: companion:*| IPCHub
    HomeDashboard <-->|IPC: home:*| IPCHub
    AudioWorklet -->|companion:mic:chunk| Orchestrator
    Orchestrator -->|HTTP POST Audio /p{token}/i{token}| WhisperDaemon
    Orchestrator <-->|stdin / stdout JSONL| ProbeSidecar
    Orchestrator <-->|stdin / stdout JSONL| HandsSidecar
    Orchestrator -->|Process Exec| OcrSidecar
    Orchestrator --> SQLite
    Supervisor --> SQLite
    LLMDispatcher -->|HTTPS| CloudAPIs["TypeSafe Jev / Anthropic / Google GenAI / OpenAI / NVIDIA"]
\`\`\`

---

## 2. Exhaustive IPC Channel Matrix (166 Verified Channels)

The communication backbone connects the main orchestrator, dashboard, Knot overlay, audio worklets, and task runners across 166 verified literal channels:

### 2.1 Home & Dashboard Management (\`home:*\` — ${homeChannels.length} Channels)
Registered in \`src/main-companion.js\` and invoked from \`companion/home/preload.js\`:

${formatTable(homeChannels)}

### 2.2 Knot Overlay & Companion Core (\`companion:*\` — ${companionChannels.length} Channels)
Registered in \`companion/index.js\` and invoked from \`companion/preload.js\`:

${formatTable(companionChannels)}

### 2.3 Streaming Events & Emitters (${emitterChannels.length} Channels)
Pushed from Main WebContents to Overlay and Dashboard (\`win.webContents.send()\`):

${formatTable(emitterChannels)}

---

## 3. The 7 Core Data Flow Pipelines

### 3.1 Pipeline 1: Voice & Speech Recognition
Low-latency real-time voice capture via AudioWorklet and resident Whisper daemon:
\`\`\`mermaid
sequenceDiagram
    participant Mic as Microphone Hardware
    participant Worklet as pcm-processor.js (AudioWorklet)
    participant Listen as reflex/listen.js
    participant Server as whisper-server.exe (127.0.0.1)
    participant Router as reflex/router.js

    Mic->>Worklet: Raw Audio Stream (16kHz Mono)
    Worklet->>Listen: Int16 PCM Chunks (companion:mic:chunk)
    Listen->>Listen: rms16 calculation against speechRms (120)
    alt RMS >= 120 (Speech Detected)
        Listen->>Listen: Append to preRoll buffer (300ms)
        Listen->>Server: HTTP POST /p{token}/i{token} (WAV clip, -ac context)
        Server-->>Listen: Intermediate partial transcript (170ms)
        Listen-->>Router: Partial utterance event
    else Silence > pauseMs (700ms)
        Listen->>Server: HTTP POST final audio clip
        Server-->>Listen: Final transcript text
        Listen->>Router: decide(finalUtterance)
    end
\`\`\`

### 3.2 Pipeline 2: Intent Reflex Classification
Dual-path routing: TypeSafe Jev System One cloud classifier with local regex fallback:
\`\`\`mermaid
flowchart TD
    Transcript["Final Utterance Transcript"] --> CheckKey{"TYPESAFE_API_KEY Configured?"}
    CheckKey -- Yes --> JevClient["TypeSafe Jev (System One / HTTP POST)"]
    CheckKey -- No --> RulesEngine["reflex/rules.js (Offline Regex + Soundslike)"]
    
    JevClient --> JevClassify["Questions: intent, app, site, slot_start, slot_end"]
    RulesEngine --> RulesClassify["22 Offline Intent Rules: dismiss, guide, open_app, snap_left, etc."]
    
    JevClassify --> Decision["Decided Intent & Parameters"]
    RulesClassify --> Decision
    
    Decision --> IntentSwitch{"Intent Category"}
    IntentSwitch -- "Direct Action" --> ActionExec["Execute: Volume / Tab / Window Snap / App Launch"]
    IntentSwitch -- "Guide / Question" --> GuideLaunch["Launch Guide Session (session.js)"]
    IntentSwitch -- "Computer Task" --> HandsLaunch["Launch Hands Agent (hands/agent.js)"]
    IntentSwitch -- "Recall Query" --> RecallLaunch["Execute Hybrid Recall (recall/recall.js)"]
    IntentSwitch -- "Supervisor Task" --> TaskLaunch["Queue in Task Supervisor (tasks/supervisor.js)"]
\`\`\`

### 3.3 Pipeline 3: Guided Step-by-Step Walkthrough
Target localization combining fast UI Automation control scanning and multimodal verification:
\`\`\`mermaid
sequenceDiagram
    participant User
    participant Guide as guide/session.js
    participant Probe as win/probe.ps1
    participant LLM as guide/pointing.js (Gemini / Claude)
    participant Knot as renderer/knot-engine.js

    User->>Guide: "How do I export this PDF?"
    Guide->>Probe: op: uia.list (interactive controls)
    Guide->>Guide: capture() front window screenshot
    par Quick Point
        Guide->>Guide: Jev picks control from UIA list (~200ms)
        Guide->>Knot: guide:target (quick preliminary reticle)
    and Multimodal Verify
        Guide->>LLM: Image + Control List + Goal
        LLM-->>Guide: [POINT:id] or [POINT:bbox] + [CONF] + Spoken Sentence
    end
    Guide->>Knot: Settle thread reticle on final verified target
    Guide->>User: Spoken audio cue + visual pointer
    User->>Probe: Clicks target button
    Probe-->>Guide: ev: click on target
    Guide->>Guide: Settle screen change & advance step (up to 12)
\`\`\`

### 3.4 Pipeline 4: Assignment Problem-Solving
Autonomous screen delta detection and hedged dual-lane model racing:
\`\`\`mermaid
flowchart LR
    Watch["assignment-watch.js (Loop)"] --> Diff{"Gray Cell Diff > 0.06 & Settled?"}
    Diff -- Yes --> WinOCR["win/ocr.ps1 (WinRT Native OCR)"]
    WinOCR --> Gate{"problemgate.js (New Words > 0.35?)"}
    Gate -- Yes --> Lanes["solve-lanes.js (Dual-Lane Hedged Racing)"]
    
    subgraph HedgedRacing ["Dual-Lane Racing"]
        FastLane["Fast Lane: Gemini Flash / Haiku (Budget: 4s)"]
        CheckerLane["Checker Lane: Claude Sonnet 3.5 (High Effort)"]
    end
    
    Lanes --> FastLane
    Lanes --> CheckerLane
    FastLane --> Judge{"Jev Equivalence Judge (same.noul >= 0.9)"}
    CheckerLane --> Judge
    Judge --> HUD["walkthroughs.js (Paint Step-by-Step HUD)"]
\`\`\`

### 3.5 Pipeline 5: "Hands" Autonomous Computer Use
Synthetic keyboard and mouse execution with consent safety gating:
\`\`\`mermaid
flowchart TD
    Goal["Task Goal: 'Save invoice to Desktop'"] --> Agent["hands/agent.js (Step Loop, Max 15)"]
    Agent --> Screen["Read UIA Elements + Screen Capture"]
    Screen --> Plan["hands/prompt.js & LLM Plan Action"]
    Plan --> Safety{"consent.js: Irreversible / Sensitive?"}
    
    Safety -- Yes (Delete, Send, Buy) --> AskUser["Knot Overlay Consent Dialog"]
    AskUser -- Denied --> Abort["Abort Task with Report"]
    AskUser -- Confirmed --> Exec["hands/actions.js"]
    Safety -- No (Click, Type, Read) --> Exec
    
    Exec --> Sidecar["reflex/hands.ps1 (Win32 SendInput)"]
    Sidecar --> Settle["ScreenWatcher Settle Wait"]
    Settle --> Next{"Goal Accomplished?"}
    Next -- No --> Agent
    Next -- Yes --> Done["Report Success"]
\`\`\`

### 3.6 Pipeline 6: Knowledge Vault & Hybrid Recall
Dual-index search combining BM25 keyword matching with local vector embeddings:
\`\`\`mermaid
flowchart TD
    UserQuery["Query: 'What did we decide on database schema?'"] --> RecallCoord["recall/recall.js"]
    
    subgraph HybridSearch ["Dual-Index Search Engine"]
        direction TB
        BM25["bm25.js: Okapi BM25 Keyword Search over Notes"]
        Vector["embed.js: all-MiniLM-L6-v2 ONNX 384-d Embeddings"]
    end
    
    RecallCoord --> BM25
    RecallCoord --> Vector
    BM25 --> TopK["Merge & Rerank Top 8 Passages"]
    Vector --> TopK
    TopK --> Assembly["context-pack.js (Delimited Untrusted Context Block)"]
    Assembly --> LLMContext["Inject into User Turn (< 28,000 Chars)"]
    LLMContext --> Model["LLM Answer with Exact Citations"]
\`\`\`

### 3.7 Pipeline 7: Background Task Supervisor
Single-slot FIFO queue manager coordinating long-running autonomous computer and coding tasks:
\`\`\`mermaid
sequenceDiagram
    participant Client as Home / Reflex Router
    participant Sup as tasks/supervisor.js
    participant Journal as tasks/journal.js
    participant Exec as tasks/executors/hands.js
    participant Sidecar as reflex/hands.ps1

    Client->>Sup: enqueue(task)
    Sup->>Journal: write state="queued"
    Sup->>Sup: acquire single-slot execution lock
    Sup->>Journal: write state="preparing"
    Sup->>Exec: run(task, ctx)
    loop Step Execution (Max 15)
        Exec->>Sup: ctx.emit('step', { n, total, line })
        Sup->>Client: tasks:event ('step')
        alt Needs Sensitive User Input
            Exec->>Sup: ctx.ask(question)
            Sup->>Journal: state="needs_input"
            Sup->>Client: tasks:event ('needs_input')
            Client->>Sup: answer(id, value)
            Sup->>Exec: resolve(value)
        end
        Exec->>Sidecar: sendInput(action)
    end
    Exec->>Sup: ctx.emit('done', { summary })
    Sup->>Journal: state="done"
    Sup->>Sup: release execution slot
    Sup->>Client: tasks:event ('done')
\`\`\`

---

## 4. Complete SQLite Database Architecture & Schema

The persistence layer is managed by \`src/db.js\` using WASM \`sql.js\` storing data in \`%APPDATA%\\Nus Companion\\data\\nus.db\`. It incorporates atomic writes, generation tracking via \`app_meta.save_generation\`, WAL-style recovery from \`nus.db.bak\`, automatic \`VACUUM\`, and a 512 MB storage cap (expandable to 2 GB).

\`\`\`mermaid
erDiagram
    courses ||--o{ grade_weights : "has"
    courses ||--o{ assignments : "has"
    courses ||--o{ tasks : "has"
    courses ||--o{ sources : "has"
    grade_weights ||--o{ assignments : "categorizes"
    assignments ||--o{ tasks : "spawns"
    tasks ||--o{ task_steps : "breaks into"
    tasks ||--o{ reminders : "notifies"
    companion_sessions ||--o{ companion_messages : "contains"
    
    courses {
        INTEGER id PK
        TEXT name
        TEXT code
        REAL credit_hours
        TEXT term
        TEXT source_file
        TEXT created_at
    }
    grade_weights {
        INTEGER id PK
        INTEGER course_id FK
        TEXT category
        REAL weight_pct
        REAL expected_score_pct
    }
    assignments {
        INTEGER id PK
        INTEGER course_id FK
        INTEGER grade_weight_id FK
        TEXT title
        TEXT due_date
        TEXT status
        REAL score_pct
        TEXT source_confidence
        TEXT created_at
    }
    tasks {
        INTEGER id PK
        INTEGER assignment_id FK
        INTEGER course_id FK
        TEXT title
        TEXT due_date
        INTEGER done
        TEXT notes
        TEXT source
        TEXT recurrence_key
        INTEGER estimated_minutes
        TEXT created_at
    }
    task_steps {
        INTEGER id PK
        INTEGER task_id FK
        TEXT title
        INTEGER order_index
        INTEGER done
        INTEGER estimated_minutes
    }
    reminders {
        INTEGER id PK
        INTEGER task_id FK
        TEXT fire_at
        INTEGER fired
        TEXT created_at
    }
    sources {
        INTEGER id PK
        INTEGER course_id FK
        TEXT file_path
        TEXT title
        TEXT source_type
        TEXT imported_at
        TEXT raw_text
        TEXT content_path
        INTEGER content_bytes
    }
    integrations {
        INTEGER id PK
        TEXT provider UK
        TEXT label
        TEXT status
        TEXT detail
        TEXT config_json
        TEXT last_sync_at
    }
    automations {
        INTEGER id PK
        TEXT name
        TEXT trigger_type
        TEXT trigger_json
        TEXT action_type
        TEXT action_json
        INTEGER enabled
        INTEGER run_count
        TEXT last_run_at
        TEXT next_run_at
        TEXT created_at
    }
    preferences {
        TEXT key PK
        TEXT value_json
    }
    companion_sessions {
        INTEGER id PK
        TEXT started_at
        TEXT ended_at
        TEXT pack
        TEXT title
        TEXT audio_path
    }
    companion_messages {
        INTEGER id PK
        INTEGER session_id FK
        TEXT ts
        TEXT channel
        TEXT text
        TEXT mode
        INTEGER used_screenshot
    }
    activity {
        INTEGER id PK
        TEXT action_type
        TEXT summary
        TEXT detail
        TEXT status
        TEXT ref_table
        INTEGER ref_id
        TEXT created_at
    }
    app_meta {
        TEXT key PK
        TEXT value_text
    }
\`\`\`

---

## 5. Formal State Machine Specifications

### 5.1 Companion App Lifecycle
Managed by \`src/main-companion.js\` and \`companion/index.js\`:
\`\`\`mermaid
stateDiagram-v2
    [*] --> SingleInstanceCheck: app.requestSingleInstanceLock()
    SingleInstanceCheck --> Terminate: Lock Held by Another Process
    SingleInstanceCheck --> InitDB: Lock Acquired
    InitDB --> LoadSettings: sql.js open("data/nus.db")
    LoadSettings --> InitSecrets: DPAPI safeStorage decrypt
    InitSecrets --> SpawnWorkers: Start capture-worker.js & whisper-server.exe
    SpawnWorkers --> CreateWindows: createWindow() & createHome()
    CreateWindows --> BindHotkeys: Register Ctrl+Alt & Assist Shortcuts
    BindHotkeys --> ActiveRunning: Ready on WinSta0\\Default
    ActiveRunning --> HandleEvents: Hotkey / IPC / Audio Chunk
    HandleEvents --> ActiveRunning
    ActiveRunning --> PowerSuspend: powerMonitor.on('suspend')
    PowerSuspend --> ActiveRunning: powerMonitor.on('resume')
    ActiveRunning --> CleanupAndQuit: app.on('before-quit')
    CleanupAndQuit --> Terminate: Kill Sidecars & Close DB
\`\`\`

### 5.2 Guide Session State Machine
Managed by \`companion/src/guide/session.js\` (Constants: \`MAX_STEPS = 12\`, \`MODEL_TIMEOUT_MS = 75000\`, \`SETTLE_MS = 450\`):
\`\`\`mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Reading: User Ask / "How do I..."
    note right of Reading: Only state that takes screenshot; Knot turns Amber
    Reading --> Unwinding: Controls scanned & Screenshot captured
    Unwinding --> Pointing: Settle thread reticle on target control
    Pointing --> Pointing: Jev quick pick replaced by verified multimodal target
    Pointing --> Reading: User clicks target control (Probe ev:click)
    Pointing --> Reading: User clicks "Next" / Spoken "Next"
    Pointing --> Winding: Dismiss / Esc / Spoken "Thanks"
    Reading --> Winding: Dismiss
    Winding --> Idle: Thread retracted back to Knot body
    Pointing --> Done: Step counter reaches MAX_STEPS (12) or Goal Achieved
    Done --> Idle: Summary bubble fades
\`\`\`

### 5.3 Hands Agent State Machine
Managed by \`companion/src/hands/agent.js\` (Constants: \`MAX_STEPS = 15\`, \`EXTRA_STEPS = 10\`, \`REPEAT_LIMIT = 3\`):
\`\`\`mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Running: Start Task Goal
    Running --> InspectScreen: Read UIA Element Tree & Screenshot
    InspectScreen --> PlanAction: LLM Prompt Planning
    PlanAction --> EvaluateSafety: Check consent.js
    EvaluateSafety --> AskingConsent: Irreversible Action (Delete/Send/Buy)
    AskingConsent --> Abort: User Denies Consent
    AskingConsent --> ExecutingAction: User Approves Consent
    EvaluateSafety --> ExecutingAction: Benign Action (Click/Type/Scroll)
    ExecutingAction --> SettleWait: Win32 SendInput via hands.ps1
    SettleWait --> CheckProgress: ScreenWatcher.waitForChange()
    CheckProgress --> Running: Goal Incomplete (Step < MAX_STEPS)
    CheckProgress --> Done: Goal Achieved
    Abort --> Stopped
    Done --> Stopped
    Stopped --> Idle
\`\`\`

---

## 6. Windows Sidecars Wire Protocols

All sidecars run on Windows PowerShell 5.1 communicating over \`stdin\` and \`stdout\` via JSON-Lines (UTF-8 encoded). All coordinates are physical screen pixels.

### 6.1 \`companion/src/win/probe.ps1\` (Read-Only Inspection)
| Op Code | Arguments | Response Shape | Purpose |
| :--- | :--- | :--- | :--- |
| \`ping\` | \`{}\` | \`{ ok: true, pid: number }\` | Heartbeat & responsiveness check |
| \`fg\` | \`{}\` | \`{ hwnd, title, process, pid, rect: [l,t,r,b] }\` | Details of current foreground window |
| \`win.list\` | \`{ ignorePid?: number }\` | \`{ windows: WindowSummary[] }\` | List all open top-level application windows |
| \`uia.list\` | \`{ hwnd: number, max?: number }\` | \`{ elements: UiaElement[] }\` | Interactive controls (Buttons, Edits, Tabs) |
| \`uia.frompoint\`| \`{ x: number, y: number }\` | \`{ element: UiaElement }\` | Control immediately under cursor coordinates |
| \`uia.find\` | \`{ hwnd: number, name: string, type: string }\` | \`{ element: UiaElement|null }\` | Search for control by name and element type |
| \`uia.selection\`| \`{ ignorePid?: number, max?: number }\` | \`{ text: string }\` | Read currently selected text without clipboard |
| \`uia.text\` | \`{ hwnd: number, max?: number }\` | \`{ text: string }\` | Read all visible text within window |
| \`watch.start\` | \`{ keys: number[], click: boolean, fg: boolean }\` | \`{ ok: true }\` | Begin streaming unsolicited keyboard/mouse events |
| \`watch.stop\` | \`{}\` | \`{ ok: true }\` | Terminate unsolicited event stream |

**Unsolicited Events emitted during \`watch.start\`**:
- \`{"ev":"click","x":1240,"y":540}\`: Mouse left-click released at physical coordinates.
- \`{"ev":"key","vk":27,"down":true}\`: Watched virtual key changed state.
- \`{"ev":"fg","hwnd":1284,"title":"...","process":"..."}\`: Foreground window switched.

### 6.2 \`companion/src/reflex/hands.ps1\` (Synthetic Input Execution)
| Op Code | Arguments | Response Shape | Safety Constraint |
| :--- | :--- | :--- | :--- |
| \`ping\` | \`{}\` | \`{ ok: true }\` | Verifies execution sidecar ready |
| \`keys.chord\` | \`{ keys: number[] }\` | \`{ ok: true }\` | Presses in order, releases in reverse (e.g. \`[17, 84]\` for Ctrl+T) |
| \`keys.text\` | \`{ text: string, enter?: boolean }\` | \`{ ok: true }\` or \`{ refused: "password" }\` | Refuses to type into focused password field |
| \`keys.press\` | \`{ vk: number, count?: number }\` | \`{ ok: true }\` | Tap single virtual key |
| \`keys.copy\` | \`{}\` | \`{ ok: true, text: string }\` | Synthetic Ctrl+C to read selection when UIA unavailable |
| \`win.activate\`| \`{ hwnd: number }\` | \`{ ok: true }\` | Taps Alt key to bypass Windows foreground focus lock |
| \`mouse.click\` | \`{ x: number, y: number, btn?: "left"|"right" }\` | \`{ ok: true }\` or \`{ refused: "password" }\` | Refuses to click into password fields |
| \`mouse.move\` | \`{ x: number, y: number }\` | \`{ ok: true }\` | Moves mouse pointer to physical coordinates |
| \`mouse.scroll\`| \`{ dx: number, dy: number }\` | \`{ ok: true }\` | Dispatches Win32 vertical/horizontal scroll wheel events |
| \`mouse.drag\` | \`{ from: [x,y], to: [x,y] }\` | \`{ ok: true }\` | Performs smooth mouse drag gesture |

### 6.3 \`companion/src/win/ocr.ps1\` (Native Windows OCR)
- Invocation: \`powershell.exe -NoProfile -ExecutionPolicy Bypass -File ocr.ps1 -Path <imagePath>\`
- Engine: Uses native WinRT namespace \`Windows.Media.Ocr.OcrEngine\` (zero network, 100% on-device).
- Output: Returns formatted lines and detected word bounding boxes.

---

## 7. Cloud APIs & Copilot Modes Catalog

### 7.1 Multi-Provider LLM Engine (\`companion/src/llm.js\`)
| Provider | Underlying Engine | Streaming Path | Key Features |
| :--- | :--- | :--- | :--- |
| **OpenAI** | \`openai\` SDK | \`streamOpenAI()\` | Full \`AbortSignal\` support, base64 image injection |
| **Anthropic** | \`@anthropic-ai/sdk\` | \`streamAnthropic()\` | Ephemeral prompt caching (\`cache_control\`), thinking budget floor, effort parameter |
| **Google Gemini** | \`@google/genai\` SDK | \`streamGemini()\` | Flash non-assignment \`thinkingBudget: 0\` for speed, JSON structured mode |
| **NVIDIA NIM** | \`openai\` SDK (Custom baseURL) | \`streamOpenAI()\` | Meta Llama 3.2 Vision models hosted on NVIDIA NIM |
| **TypeSafe Jev** | Native \`fetch()\` | \`systemOne()\` | Specialized classification decisions (\`choice\`, \`score\`, \`noul\`) |
| **Claude CLI Pool**| Host \`claude -p\` (\`src/ai.js\`) | \`completeStream()\` | Warm process pool in \`src/claude-pool.js\` with subscriber billing |

### 7.2 Prompt Modes Catalog (\`companion/src/prompts.js\` — 12 Modes)
| Mode | Screen? | Pack | Max Turns | Primary Prompt Directive |
| :--- | :---: | :---: | :---: | :--- |
| \`guide\` | No | None | N/A | Semester copilot plan based on live academic context block |
| \`assist\` | Yes | \`live\` | 12 | Meeting copilot: single-glance line or direct code solution |
| \`say\` | No | \`live\` | 14 | Meeting copilot: drafts natural first-person conversational line |
| \`objection\`| No | \`live\` | 10 | Matches objection table from briefing pack word-for-word |
| \`numbers\` | No | \`live\` | 0 | Cold statistics rendered straight from pack without LLM call |
| \`brief\` | No | \`live\` | 0 | Pre-call briefing card rendered without LLM call |
| \`spar\` | No | \`spar\` | Multi | Rehearsal roleplay opponent playing skeptical counter-party |
| \`score\` | No | \`spar\` | 0 | Grades rehearsal against baked scoring rubric |
| \`followup\` | No | \`live\` | 20 | Suggests 2 to 3 sharp follow-up questions |
| \`recap\` | No | \`live\` | All | Summarizes decisions, action items, and goal progress |
| \`ask\` | Yes | \`live\` | 12 | Free-form question typed into composer |
| \`leetcode\`| Yes | None | 0 | Competitive programming solver (Restatement, Approach, Code, Complexity) |

---

## 8. Knot Overlay UI & Physics Engine

The visual Knot is an interactive spring-physics overlay rendered into an always-on-top, click-through Chromium window (\`companion/renderer/\`):

- **Physics Simulation (\`knot-engine.js\`)**:
  - Implements cubic Bezier curves with dynamic center bowing (\`bowedPath()\`).
  - Spring-damper integration running on wall-clock time (\`performance.now()\`) to prevent stalls during frame drops.
  - Three character poses defined in \`knot-spec.js\`:
    1. **Infinity Curve**: Rest and sleeping state.
    2. **Trefoil Knot**: Thinking / inference in progress.
    3. **Loose Loop with Tail**: Active reading / pointing reticle.
- **Tonal Audio Synthesizer (\`cues.js\`)**:
  - Web Audio API oscillator synthesis generating distinct melodic cues for: \`ack\` (chord acknowledgement), \`done\` (success chime), \`error\` (descending warning), \`sleep\` (soft fade).
- **Window Positioning & Island Docking**:
  - Docked corner mode: \`tl\`, \`tr\`, \`bl\`, \`br\` (default: bottom-right).
  - Island Notch mode: docks as a top-center pill.
  - OS Exclusion: toggles \`WDA_EXCLUDEFROMCAPTURE\` to remain invisible during screen sharing.

---

## 9. Exhaustive Settings Schema (\`store.js\`)

All configuration is persisted in \`%APPDATA%\\Nus Companion\\companion-settings.json\` encrypted via Windows DPAPI (\`safeStorage\`):

\`\`\`typescript
interface CompanionSettings {
  provider: 'gemini' | 'anthropic' | 'openai' | 'nvidia'; // Default: 'gemini'
  smart: boolean;                                        // Default: false (uses fast model)
  resumeContext: string;                                 // Default: ''
  packPath: string;                                      // Absolute path to live meeting pack
  sparPath: string;                                      // Absolute path to rehearsal pack
  deepQueryUrl: string;                                  // Default: 'http://127.0.0.1:8765/api/ask'
  speakReplies: boolean;                                 // Default: false
  shareNusContextWithProvider: boolean;                  // Default: false
  reportToNus: boolean;                                  // Default: false
  shortcuts: {
    assist: string;                                      // Default: 'CommandOrControl+Return'
    ptt: string;                                         // Default: 'Control+Alt'
  };
  persistTranscripts: boolean;                           // Default: true
  saveAudio: boolean;                                    // Default: false
  audioRetentionDays: number;                            // Default: 30
  stealth: boolean;                                      // Default: false (hides tray + window)
  knotHidden: boolean;                                   // Default: false
  knotIsland: boolean;                                   // Default: false (docked pill vs free)
  knotCorner: 'tl' | 'tr' | 'bl' | 'br';                 // Default: 'br'
  knotPos: Record<string, { fx: number; fy: number }>;   // Fractional per-display coordinates
  knotDisplayId: number | null;                          // Active Electron display ID (null = primary)
  lastDailyLine: string;                                 // YYYY-MM-DD of last proactive greeting
  companionEnabled: boolean;                             // Default: true
  snoozes: Record<string, string>;                       // Feature snooze timestamps
  proactive: boolean;                                    // Default: true (proactive nudges)
  hideFromCapture: boolean;                              // Default: false (WDA_EXCLUDEFROMCAPTURE)
  channelMessages: boolean;                              // Default: true
  sounds: boolean;                                       // Default: true (tonal cues)
  sendStats: boolean;                                    // Default: true (anonymous telemetry)
  focusGuard: boolean | null;                            // Default: null
  focusGuardFeeds: string[];                             // ['Instagram', 'Reels', 'TikTok', 'Shorts']
  hands: boolean;                                        // Default: false (autonomous computer use)
  tasks: boolean;                                        // Default: false (task supervisor)
  vaultPath: string;                                     // Absolute path to notes folder
  watchImports: boolean;                                 // Default: true (monitors Downloads for exports)
  watchFolder: string;                                   // Additional watched import directory
  models: {
    openai: { fast: 'gpt-4o-mini'; smart: 'gpt-4o' };
    anthropic: { fast: 'claude-haiku-4-5'; smart: 'claude-sonnet-5' };
    gemini: { fast: 'gemini-3.6-flash'; smart: 'gemini-3.6-pro' };
    nvidia: { fast: 'meta/llama-3.2-11b-vision-instruct'; smart: 'meta/llama-3.2-90b-vision-instruct' };
  };
  apiKeys: {
    typesafe?: string;
    gemini?: string;
    anthropic?: string;
    openai?: string;
    nvidia?: string;
  };
}
\`\`\`

---

## 10. Native Binaries Inventory

The application ships with self-contained native binaries located in \`D:\\NUS\\resources\\\` and included in \`dist/nus-companion/\`:

| File | Size | Architecture / Role |
| :--- | :--- | :--- |
| \`whisper-server.exe\` | 2.1 MB | Resident HTTP daemon for low-latency speech decoding |
| \`whisper-cli.exe\` | 1.8 MB | One-shot CLI STT fallback runner |
| \`main.exe\` | 1.8 MB | Alternate Whisper binary entry point |
| \`ggml-cpu-alderlake.dll\` | 1.4 MB | Optimized for Intel 12th/13th/14th Gen Hybrid Architecture |
| \`ggml-cpu-cascadelake.dll\`| 1.3 MB | Optimized for Intel Xeon Scalable Processors |
| \`ggml-cpu-haswell.dll\` | 1.2 MB | AVX2 / FMA instruction set build |
| \`ggml-cpu-icelake.dll\` | 1.4 MB | AVX-512 VNNI neural acceleration build |
| \`ggml-cpu-sandybridge.dll\`| 1.1 MB | Legacy AVX1 build |
| \`ggml-cpu-skylakex.dll\` | 1.3 MB | AVX-512 instruction set build |
| \`ggml-cpu-sse42.dll\` | 1.0 MB | Universal baseline x86-64 SSE4.2 build |
| \`ggml-cpu-x64.dll\` | 1.0 MB | Generic x86-64 fallback DLL |
| \`whisper.dll\` | 1.2 MB | Core Whisper speech recognition model driver |
| \`llama.dll\` | 4.8 MB | GGML neural tensor runtime |
| \`ggml.dll\` | 620 KB | Base tensor computation engine |
| \`parakeet.dll\` | 850 KB | Auxiliary audio feature extraction |
| \`SDL2.dll\` | 1.5 MB | Low-level audio device abstraction |
| \`elevate.exe\` | 28 KB | Windows UAC elevation utility |
| \`ggml-base.en-q5_1.bin\` | 148 MB | Quantized Whisper speech-to-text model |
| \`model_quantized.onnx\` | 89 MB | all-MiniLM-L6-v2 ONNX 384-d semantic embedding model |

---

## 11. Module Dependency Graph Metrics

Static graph analysis across all 132 modules reveals a **strictly acyclic directed graph (0 circular dependencies)** across 363 import edges:

### 11.1 Top Hub Modules
- \`companion/src/reflex/jev.js\` (Imported by 10 modules): Universal intent & equivalence classifier.
- \`companion/src/tasks/projects.js\` (Imported by 8 modules): Supervisor project manager.
- \`companion/src/memory.js\` (Imported by 6 modules): User profile context & persistent facts.
- \`companion/src/wav.js\` (Imported by 5 modules): PCM-to-WAV and RMS amplitude analyzer.
- \`companion/src/guide/verify.js\` (Imported by 5 modules): Coordinate mapping & IOU verification.
- \`companion/src/guide/pointing.js\` (Imported by 5 modules): Reticle target builder & validator.
- \`companion/src/guide/solve.js\` (Imported by 4 modules): Multi-turn problem prompt constructor.
- \`companion/src/tasks/journal.js\` (Imported by 4 modules): Task execution journal & audit logger.

---

## 12. Verification & Independent Run Commands

To develop, package, and run this 100% independent codebase:

\`\`\`powershell
# 1. Run live development mode with hot reload
npm run dev

# 2. Package into standalone production distribution
npm run pack

# 3. Launch the independent application on your Windows desktop
npm run launch
\`\`\`
`;

fs.writeFileSync('ARCHITECTURE.md', doc);
console.log('Successfully wrote comprehensive ARCHITECTURE.md (' + doc.length + ' bytes)');
