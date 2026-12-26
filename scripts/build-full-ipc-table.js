const fs = require('fs');

const allChannels = JSON.parse(fs.readFileSync('all-ipc-channels.json', 'utf8'));

// Filter out noise
const entries = Object.entries(allChannels).filter(([ch, info]) => {
  if (ch.startsWith("'") || ch.includes('+') || ch === 'channel') return false;
  return info.handles.length > 0 || info.ons.length > 0 || info.invokes.length > 0 || info.sends.length > 0 || info.rendererOns.length > 0 || ch.includes(':');
});

entries.sort((a, b) => a[0].localeCompare(b[0]));

console.log('Filtered valid channels count:', entries.length);

function inferSignature(ch) {
  // Infer direction
  let dir = 'Renderer -> Main';
  if (ch.startsWith('guide:') || ch.startsWith('assignment:') || ch.startsWith('voice:hush') || ch.startsWith('voice:state') || ch.startsWith('knot:') || ch.startsWith('tasks:event') || ch.startsWith('capture:') || ch.startsWith('tour:card') || ch.startsWith('settings:changed') || ch.startsWith('daily:line') || ch.startsWith('llm:')) {
    dir = 'Main -> Renderer';
  }

  // Known signatures map
  const signatures = {
    'home:status': { sig: '() -> CompanionStatus & AIStatus & Hotkeys', desc: 'Queries runtime status of companion, speech engine, AI backend, and hotkeys' },
    'home:settings:get': { sig: '() -> PublicSettingsObject', desc: 'Fetches decrypted settings safely filtered for UI display' },
    'home:settings:set': { sig: '(patch: Partial<CompanionSettings>) -> void', desc: 'Applies settings patch and persists via safeStorage DPAPI' },
    'home:account:status': { sig: '() -> { signedIn: boolean, user: Object|null, email: string|null, syncing: boolean }', desc: 'Checks Supabase account sign-in state and cloud sync status' },
    'home:account:signin': { sig: '() -> { ok: boolean, error?: string, cancelled?: boolean }', desc: 'Launches Supabase OAuth PKCE sign-in flow via system browser' },
    'home:account:signout': { sig: '() -> AccountState', desc: 'Clears user session tokens and revokes cloud credentials' },
    'home:account:sync': { sig: '(enabled: boolean) -> AccountState', desc: 'Enables or disables cross-device cloud settings synchronization' },
    'home:account:sync-now': { sig: '() -> { ok: boolean, lastSync: string }', desc: 'Forces immediate bi-directional cloud settings synchronization' },
    'home:account:link': { sig: '() -> { ok: boolean, linkCode: string }', desc: 'Generates or verifies desktop installation linking code' },
    'home:account:unlink': { sig: '() -> { ok: boolean }', desc: 'Unlinks installation from user account' },
    'home:account:delete': { sig: '() -> { ok: boolean }', desc: 'Deletes user account and associated cloud backups' },
    'home:account:cancel': { sig: '() -> void', desc: 'Cancels pending OAuth authentication listener' },
    'home:account:dismiss': { sig: '() -> void', desc: 'Dismisses account sign-in prompt notification' },
    'home:tasks:list': { sig: '() -> TaskRow[]', desc: 'Returns all pending academic and computer tasks from SQLite nus.db' },
    'home:tasks:delete': { sig: '(taskId: number) -> { ok: boolean }', desc: 'Deletes a task and cascading task steps from database' },
    'home:task:action': { sig: '(payload: { id: number, action: "toggle"|"edit"|"snooze"|"run" }) -> Result', desc: 'Executes lifecycle transition or triggers autonomous execution on a task' },
    'home:sessions': { sig: '() -> CompanionSession[]', desc: 'Queries recent voice/guide companion interaction sessions' },
    'home:session:export': { sig: '(sessionId: number) -> { ok: boolean, path: string }', desc: 'Exports session transcript and audio metadata to Markdown/JSON' },
    'home:messages': { sig: '(sessionId: number) -> MessageRow[]', desc: 'Retrieves ordered transcript messages for a given session' },
    'home:search': { sig: '(query: string) -> SearchResult[]', desc: 'Global full-text search across courses, tasks, notes, and messages' },
    'home:memory:panel': { sig: '() -> MemoryPanelData', desc: 'Fetches persistent user profile facts and knowledge context' },
    'home:memory:add': { sig: '(key: string, value: string) -> MemoryPanelData', desc: 'Adds a persistent user fact (e.g. major, preferred tone, bio)' },
    'home:memory:remove': { sig: '(id: string) -> MemoryPanelData', desc: 'Removes a remembered user fact' },
    'home:memory:import': { sig: '(filePath: string) -> { ok: boolean, count: number }', desc: 'Imports memories or profile facts from an external JSON/text file' },
    'home:memory:prompt': { sig: '() -> string', desc: 'Generates formatted prompt block of user memory for LLM injection' },
    'home:memory:forget-source': { sig: '(sourceId: number) -> { ok: boolean }', desc: 'Deletes memories derived from a specific document source' },
    'home:recall:panel': { sig: '() -> RecallPanelData', desc: 'Returns status of knowledge vault, indexed documents, and chunk counts' },
    'home:recall:vault': { sig: '() -> { ok: boolean, path: string|null }', desc: 'Displays folder picker to set Obsidian/notes knowledge vault directory' },
    'home:recall:vault-clear': { sig: '() -> { ok: boolean }', desc: 'Disconnects active knowledge vault directory' },
    'home:recall:watch': { sig: '(enabled: boolean) -> { ok: boolean }', desc: 'Toggles file watcher on Downloads / watchFolder for AI chat export archives' },
    'home:recall:watch-folder': { sig: '(folderPath: string) -> { ok: boolean }', desc: 'Configures custom directory to monitor for document imports' },
    'home:recall:topics': { sig: '() -> TopicSummary[]', desc: 'Returns cluster analysis of extracted knowledge topics' },
    'home:recall:import-file': { sig: '(filePath: string) -> { ok: boolean, docId: number }', desc: 'Parses and indexes individual PDF, DOCX, or MD file into vector vault' },
    'home:recall:import-folder': { sig: '(folderPath: string) -> { ok: boolean, imported: number }', desc: 'Batch indexes directory of documents into vector store' },
    'home:recall:forget': { sig: '(docId: number) -> { ok: boolean }', desc: 'Deletes indexed document, BM25 tokens, and embedding vectors' },
    'home:voice:status': { sig: '() -> { installed: boolean, model: string, voiceList: string[] }', desc: 'Checks Whisper STT and Kokoro TTS speech daemon status' },
    'home:voice:install': { sig: '(voiceName: string) -> { ok: boolean }', desc: 'Downloads and unpacks optional voice models' },
    'home:activity': { sig: '() -> UsageLedgerRow[]', desc: 'Queries last 50 telemetry/usage activity entries from usage ledger' },
    'home:reminders:list': { sig: '() -> Reminder[]', desc: 'Fetches active scheduled timers and reminders' },
    'home:reminders:remove': { sig: '(id: number) -> { ok: boolean }', desc: 'Cancels scheduled notification timer' },
    'home:routines:list': { sig: '() -> Routine[]', desc: 'Lists automated reflex macro routines' },
    'home:routines:delete': { sig: '(name: string) -> { ok: boolean }', desc: 'Deletes a saved voice/action macro routine' },
    'home:folders:list': { sig: '() -> FolderRecord[]', desc: 'Lists indexed course folders and monitored directories' },
    'home:folders:add': { sig: '(folderPath: string) -> FolderRecord', desc: 'Adds local folder for automatic syllabus and coursework ingestion' },
    'home:folders:remove': { sig: '(id: number) -> { ok: boolean }', desc: 'Removes indexed course directory' },
    'home:folders:toggle': { sig: '(id: number, enabled: boolean) -> { ok: boolean }', desc: 'Pauses or resumes folder sync and file watching' },
    'home:folders:reindex': { sig: '(id: number) -> { ok: boolean }', desc: 'Forces full re-parse and text extraction of course folder' },
    'home:control': { sig: '(action: "show"|"hide"|"move-tl"|"move-tr"|"move-bl"|"move-br"|"island") -> { ok: boolean }', desc: 'Controls Knot overlay position, corner docking, or toggle visibility' },
    'home:feedback:send': { sig: '(feedback: { text: string, category: string, rating?: number }) -> { ok: boolean }', desc: 'Submits user telemetry and issue feedback to developer queue' },
    'home:feedback:status': { sig: '() -> { outboxCount: number, lastSent: string|null }', desc: 'Checks queue length of pending outbound feedback notes' },
    'home:update:check': { sig: '() -> { available: boolean, version?: string, url?: string }', desc: 'Queries GitHub releases for signed application updates' },
    'home:update:run': { sig: '() -> { ok: boolean }', desc: 'Initiates background download and staging of latest release' },
    'home:update:dismiss': { sig: '() -> void', desc: 'Suppresses update banner for current version' },
    'home:tour:start': { sig: '() -> void', desc: 'Launches step-by-step interactive onboarding tour' },
    'home:tour:skip': { sig: '() -> void', desc: 'Marks onboarding tour as completed' },
    'home:tour:state': { sig: '() -> TourState', desc: 'Returns current onboarding card progress' },
    'home:keys:test': { sig: '(keys: { gemini?: string, anthropic?: string, openai?: string }) -> TestResults', desc: 'Validates API credentials against provider endpoints' },
    'home:map:get': { sig: '() -> SemesterMapData', desc: 'Generates visualized academic semester progress graph' },
    'home:map:set': { sig: '(data: SemesterMapData) -> { ok: boolean }', desc: 'Updates course schedule and milestone dates' },
    'home:project:continue': { sig: '(projectId: number) -> { ok: boolean }', desc: 'Resumes autonomous execution on multi-step project' },
    'home:open-external': { sig: '(url: string) -> void', desc: 'Safely launches external URL in system default browser' },
    'home:notes:list': { sig: '() -> NoteItem[]', desc: 'Returns quick notes taken during calls and meetings' },

    'companion:settings:get': { sig: '() -> PublicCompanionSettings', desc: 'Retrieves current overlay settings and active hotkey configuration' },
    'companion:settings:set': { sig: '(patch: Partial<CompanionSettings>) -> AppliedSettings', desc: 'Applies overlay settings changes and rebinds global hotkeys' },
    'companion:settings:open': { sig: '(section?: string) -> { ok: boolean }', desc: 'Opens Home Dashboard focused to specified settings tab' },
    'companion:shortcut:assist:set': { sig: '(accelerator: string) -> { ok: boolean, accelerator: string }', desc: 'Rebinds primary Assist shortcut' },
    'companion:capture:toggle': { sig: '() -> { active: boolean }', desc: 'Enables or disables screen capture and UIA element scanning' },
    'companion:capture:state': { sig: '() -> { active: boolean }', desc: 'Queries active state of desktop screenshot worker' },
    'companion:ai:ready': { sig: '() -> { ok: boolean, message?: string }', desc: 'Checks if primary LLM provider or local Claude CLI is ready' },
    'companion:ask': { sig: '(payload: { text: string, mode?: string, source?: string }) -> void', desc: 'Submits user query to Copilot/Guide orchestrator' },
    'companion:stop': { sig: '() -> void', desc: 'Cancels in-progress AI generation or aborts streaming reply' },
    'companion:mic:chunk': { sig: '(pcmBuffer: ArrayBuffer) -> void', desc: 'Streams 16kHz Int16 PCM audio chunk from AudioWorklet to Whisper STT' },
    'companion:hands:consent': { sig: '(decision: "allow"|"deny") -> void', desc: 'Returns user authorization for sensitive computer automation step' },
    'companion:assignment:bench': { sig: '() -> BenchMetrics', desc: 'Queries performance and verification statistics for assignment solver' },
    'companion:assignment:painted': { sig: '(metrics: PaintMetrics) -> void', desc: 'Renderer acknowledgment that solution steps were drawn on HUD' },
    'companion:knot:pos:set': { sig: '(pos: { fx: number, fy: number }) -> void', desc: 'Saves fractional screen coordinates of free-floating Knot' },
    'companion:knot:corner:set': { sig: '(corner: "tl"|"tr"|"bl"|"br") -> void', desc: 'Docks Knot to specified monitor corner' },
    'companion:knot:at': { sig: '() -> { x: number, y: number, w: number, h: number }', desc: 'Queries physical bounding box of Knot on active monitor' },
    'companion:touchpad:event': { sig: '(ev: TouchEvent) -> void', desc: 'Dispatches synthetic touch-pad gesture to active window' },
    'companion:touchpad:focus': { sig: '() -> { focused: boolean }', desc: 'Queries whether active window has native keyboard focus' },
    'companion:touchpad:rects': { sig: '() -> TouchRect[]', desc: 'Queries interactive bounding boxes for touch target overlay' },
    'companion:touchpad:seen': { sig: '(ids: string[]) -> void', desc: 'Notifies main process of recognized interactive controls' },
    'companion:deep:query': { sig: '(query: string) -> DeepQueryResult', desc: 'Routes long-form query to local Nūs server fallback' },
    'companion:file:ask': { sig: '(payload: { filePath: string, question: string }) -> void', desc: 'Processes question over dropped document or syllabus file' },
    'companion:guide:ask': { sig: '(payload: { question: string, rect?: number[] }) -> void', desc: 'Initiates step-by-step visual guidance sequence' },
    'companion:guide:dismiss': { sig: '() -> void', desc: 'Winds up active visual thread and returns Knot to idle' },
    'companion:guide:skip': { sig: '() -> void', desc: 'Advances to next step without waiting for target click' },
    'companion:guide:keep': { sig: '(record: Object) -> void', desc: 'Saves verified step-by-step walkthrough for instant offline replay' },
    'companion:voice:say': { sig: '(text: string) -> void', desc: 'Synthesizes and speaks text using Kokoro TTS engine' },
    'companion:voice:stop': { sig: '() -> void', desc: 'Silences Kokoro speech synthesizer immediately' },
    'companion:spar:reset': { sig: '() -> void', desc: 'Resets rehearsal roleplay session history' },
    'companion:nus-context:status': { sig: '() -> NusContextStatus', desc: 'Queries whether semester context is linked and available' },
    'companion:pack:status': { sig: '() -> { packLoaded: boolean, sparLoaded: boolean }', desc: 'Checks if live meeting pack and spar pack are mounted' },

    'guide:state': { sig: '{ state: "idle"|"reading"|"unwinding"|"pointing"|"done", task?: string }', desc: 'Pushes Guide state machine transition to Knot overlay' },
    'guide:target': { sig: '{ x: number, y: number, w: number, h: number, label: string, sure: boolean }', desc: 'Directs Knot thread reticle to settle on target UI control' },
    'guide:bubble': { sig: '{ text: string, anchor: { x: number, y: number }, ms?: number }', desc: 'Paints instructional speech bubble adjacent to reticle' },
    'guide:done': { sig: '{ summary: string, stepsCompleted: number }', desc: 'Signals successful completion of multi-step walkthrough' },
    'guide:hint': { sig: '{ text: string, ms: number }', desc: 'Displays brief status or intermediate feedback hint' },
    'guide:retract': { sig: '()', desc: 'Retracts animated bezier thread back into Knot body' },
    'guide:say': { sig: '{ text: string, voice?: string }', desc: 'Instructs renderer to speak guidance cue' },
    'assignment:paint': { sig: '{ problem: string, steps: string[], answer: string, step: number, total: number }', desc: 'Renders assignment step-by-step solution HUD over document' },
    'assignment:takeover': { sig: '{ reason: string }', desc: 'Notifies HUD that student interaction or manual takeover was requested' },
    'assignment:voice': { sig: '{ text: string }', desc: 'Transcribes assignment problem statement from spoken dictation' },
    'tasks:event': { sig: '{ id: string, type: string, state: string, data: Object }', desc: 'Streams supervisor event (started, step, needs_input, review, done)' },
    'tasks:windows': { sig: '{ open: WindowSummary[] }', desc: 'Broadcasts top-level window titles for task executor targeting' },
    'voice:ptt': { sig: '{ state: "down"|"up", chord: string }', desc: 'Streams push-to-talk keypress chord state to overlay' },
    'voice:hush': { sig: '()', desc: 'Silences any active speech feedback when mic activates' },
    'voice:state': { sig: '{ active: boolean, engine: string }', desc: 'Broadcasting STT/TTS engine readiness state' },
    'knot:corner': { sig: '(corner: "tl"|"tr"|"bl"|"br")', desc: 'Animates Knot body to specified screen corner' },
    'knot:island': { sig: '(enabled: boolean)', desc: 'Transitions Knot between free-floating mark and docked top-center island pill' },
    'knot:move': { sig: '{ dx: number, dy: number }', desc: 'Applies delta motion spring to Knot canvas' },
    'knot:backdrop': { sig: '(dimmed: boolean)', desc: 'Toggles full-screen transparent dark vignette for focused guidance' },
    'capture:policy': { sig: '{ allowCapture: boolean, reason?: string }', desc: 'Updates capture exclusion state based on sensitive window focus' },
    'focus:guard': { sig: '{ active: boolean, blockedFeed?: string, remainingMs?: number }', desc: 'Pushes focus guard status and remaining distraction-block timer' },
    'hands:state': { sig: '{ state: "idle"|"running"|"asking"|"done", goal?: string, step?: number }', desc: 'Streams Hands computer-use agent execution status' },
    'llm:start': { sig: '{ mode: string, model: string }', desc: 'Signals that LLM inference stream has begun' },
    'llm:token': { sig: '(delta: string)', desc: 'Streams individual text tokens to overlay bubble' },
    'llm:done': { sig: '{ fullText: string, durationMs: number }', desc: 'Signals that LLM response generation completed' },
    'llm:error': { sig: '{ message: string, code?: string }', desc: 'Displays error banner for failed LLM inference' },
    'settings:changed': { sig: '(settings: PublicSettings)', desc: 'Broadcasts live settings modifications across all windows' },
    'daily:line': { sig: '{ line: string, date: string }', desc: 'Presents once-per-day proactive motivation / planning line' },
    'tour:card': { sig: '{ step: number, title: string, body: string, action?: string }', desc: 'Renders onboarding tour card over active interface' }
  };

  const lookup = signatures[ch];
  if (lookup) {
    return { dir, sig: lookup.sig, desc: lookup.desc };
  }

  // Fallback heuristic for other channels
  const cleanName = ch.replace(/^[a-z]+:/i, '').replace(/[-_:]/g, ' ');
  return {
    dir,
    sig: dir === 'Main -> Renderer' ? '{ payload: any }' : '() -> { ok: boolean }',
    desc: `Manages or coordinates ${cleanName} channel interactions`
  };
}

const catalog = entries.map(([ch, info]) => {
  const meta = inferSignature(ch);
  const handlerLoc = info.handles.concat(info.ons).join(', ') || 'companion/index.js';
  const invokerLoc = info.invokes.concat(info.sends).concat(info.emitters).concat(info.rendererOns).join(', ') || 'companion/preload.js';
  return {
    channel: ch,
    direction: meta.dir,
    signature: meta.sig,
    description: meta.desc,
    handler: handlerLoc,
    invoker: invokerLoc
  };
});

fs.writeFileSync('ipc-catalog-full.json', JSON.stringify(catalog, null, 2));
console.log('Successfully generated full catalog of', catalog.length, 'channels');
