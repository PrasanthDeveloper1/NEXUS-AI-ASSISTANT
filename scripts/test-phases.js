const assert = require("assert");
const path = require("path");
const os = require("os");
const fs = require("fs");

const tools = require("../companion/src/hands/tools");
const verify = require("../companion/src/guide/verify");
const autodream = require("../companion/src/recall/autodream");
const llamaServer = require("../src/llama-server");
const { plainAskError } = require("../companion/src/ask-error");
const prompt = require("../companion/src/hands/prompt");
const actionsModule = require("../companion/src/hands/actions");
const handsReply = require("../companion/src/hands/reply");
const { launchClause } = require("../companion/src/reflex/rules");
const { createTaskContract } = require("../companion/src/hands/task-contract");
const taskGuard = require("../companion/src/hands/task-guard");
const { describeObservation, shouldRunVisualGrounding } = require("../companion/src/hands/observation-policy");
const { createTaskPlan } = require("../companion/src/hands/task-plan");
const { HandsAgent } = require("../companion/src/hands/agent");
const { browserPolicy } = require("../companion/src/hands/browser-policy");
const consent = require("../companion/src/hands/consent");
const listen = require("../companion/src/reflex/listen");
const flauiReader = require("../companion/src/integrations/flaui-reader");

console.log("=== Phase 1: Testing Native Tools Schema & All-Rounder Mapping ===");
const aTools = tools.getAnthropicTools();
assert.ok(aTools.length >= 18, "Must include core + all-rounder desktop tools");
assert.equal(aTools[aTools.length - 1].cache_control?.type, "ephemeral", "Last tool must have ephemeral cache control");

const oTools = tools.getOpenAITools();
assert.equal(oTools.length, aTools.length, "OpenAI and Anthropic tool counts must match");
assert.equal(oTools[0].type, "function", "OpenAI tool must have type function");

const actClick = tools.mapToolCallToNEXUSAction({ name: "click", args: { element_id: 42, button: "double" } });
assert.equal(actClick.name, "click");
assert.equal(actClick.args.id, 42);
assert.equal(actClick.args.double, true, "Double click button must map double=true");

const actType = tools.mapToolCallToNEXUSAction({ name: "type_text", args: { text: "hello", submit: true, clear_first: true } });
assert.equal(actType.name, "type");
assert.equal(actType.args.text, "hello");
assert.equal(actType.args.submit, true);
assert.equal(actType.args.clear, true);

const actDom = tools.mapToolCallToNEXUSAction({ name: "dom_click", args: { control_id: 7 } });
assert.equal(actDom.name, "dom_click");
assert.equal(actDom.args.control_id, 7);

const actFinish = tools.mapToolCallToNEXUSAction({ name: "finish", args: { summary: "Sent message", verified: true } });
assert.equal(actFinish.done, true);
assert.equal(actFinish.args.summary, "Sent message");
assert.equal(actFinish.args.verified, true);
console.log("Phase 1 assertions passed.");

console.log("=== Phase 2: Testing Prompt Structure, Coordinates, Contract & Sparse UI ===");
assert.ok(prompt.SYSTEM.includes("Cognitive Loop"), "SYSTEM must describe cognitive loop");
assert.ok(prompt.SYSTEM.includes("Adversarial Verification"), "SYSTEM must include adversarial verification");
assert.ok(prompt.SYSTEM.includes("Never turn a natural-language plan or explanation into an action"));
assert.ok(!prompt.LOCAL_ACTION_PROTOCOL.includes('"id":12'), "Must not include fake id:12 example");
assert.deepEqual(handsReply.parseTags("I should click Search and type the message now.").actions, [], "Prose must never become an executable action");
assert.equal(handsReply.parseTags('[DO:click {"x":0.4,"y":0.5}]').actions.length, 1, "Structured action markup remains executable");
assert.equal(handsReply.parseTags('<tool_call>{"name":"click","arguments":{"x":0.5,"y":0.5}}</tool_call>').actions.length, 1, "Qwen XML tool_call fallback must parse cleanly");
assert.equal(handsReply.parseTags('[DO:finish {"summary":"Done","verified":true}]').verified, true);

const dynamicTurn = prompt.userTurn({
  goal: "Change theme",
  window: { title: "Settings", process: "systemsettings" },
  elements: [{ id: 1, type: "button", name: "Windows (light)", box: [0.1, 0.2, 0.3, 0.4] }],
  ocrElements: [{ id: 201, type: "ocr_text", name: "Dark", box: [0.2, 0.3, 0.05, 0.03] }]
});
assert.ok(dynamicTurn.includes("Goal: Change theme"));
assert.ok(dynamicTurn.includes("Windows (light)"));
assert.ok(dynamicTurn.includes("201 | ocr_text"));

// Test today's exact WhatsApp command ("that " indirect speech separator)
const waContract = createTaskContract("open whatsapp and message terrorist that the ai is working properly");
assert.equal(waContract.type, "communication");
assert.equal(waContract.app, "WhatsApp");
assert.equal(waContract.target.value, "terrorist");
assert.equal(waContract.content, "the ai is working properly", "Indirect speech 'that ' delimiter must not leak into message content");

const messageContract = createTaskContract("Open WhatsApp and message Prasanth working properly");
assert.equal(messageContract.type, "communication");
assert.equal(messageContract.action, "send_message");
assert.equal(messageContract.app, "WhatsApp");
assert.equal(messageContract.target.value, "Prasanth");
assert.equal(messageContract.content, "working properly");
assert.ok(messageContract.constraints.some((item) => item.includes("only the recipient name")));

const delContract = createTaskContract("delete the old report file");
assert.equal(delContract.risk, "delete");
assert.equal(delContract.requiresConfirmation, true);

const sparseObs = describeObservation({
  elements: [{ id: 1 }, { id: 2 }, { id: 3 }],
  cap: { dataUrl: "data:image/jpeg;base64,x" },
  nativeAvailable: true,
  ocrAvailable: true
});
assert.equal(sparseObs.visualFallback, true, "3 UIA controls (e.g. WhatsApp) must trigger visualFallback");
assert.equal(sparseObs.sparseNative, true, "3 UIA controls must set sparseNative");

const communicationState = taskGuard.initialState(messageContract);
const badSearch = taskGuard.validateAction(messageContract, communicationState, { name: "type", args: { text: "Prasanth working properly" } }, []);
assert.equal(badSearch.ok, false, "A recipient search must never receive the whole message request");
const coordSearchClick = taskGuard.validateAction(messageContract, communicationState, { name: "click", args: { x: 0.14, y: 0.12 } }, [{ id: 1, name: "Close", type: "Button" }]);
assert.equal(coordSearchClick.ok, false, "Unidentified coordinates must never establish a recipient");
assert.ok(messageContract.extraction.needsClarification);
const recipientSearch = taskGuard.validateAction(messageContract, communicationState, { name: "type", args: { text: "Prasanth" } }, [{ id: 1, name: "Search or start a new chat", type: "Edit" }]);
assert.equal(recipientSearch.ok, false, "Resolve ambiguous wording before typing");
assert.ok(createTaskPlan(messageContract).some((step) => step.includes("recipient")));
console.log("Phase 2 assertions passed.");

console.log("=== Phase 3: Testing Adversarial Verification, OCR Error Detection & Browser Policy ===");
const normalScreen = { fg: { title: "Desktop app" }, elements: [{ type: "Button", name: "Open" }] };
assert.equal(verify.detectNegativeSignals(normalScreen), null, "Normal screen must not trigger negative signal");

const errorScreen = { fg: { title: "Fatal Error Dialog" }, elements: [] };
assert.equal(verify.detectNegativeSignals(errorScreen)?.source, "window_title");

const errorDialogScreen = { fg: { title: "Browser" }, elements: [{ type: "Text", name: "Could not connect to server" }] };
assert.equal(verify.detectNegativeSignals(errorDialogScreen)?.source, "control_Text");

const ocrErrorScreen = { fg: { title: "WhatsApp" }, elements: [], ocrText: "Failed to send message, connection timed out" };
assert.equal(verify.detectNegativeSignals(ocrErrorScreen)?.source, "ocr_text", "OCR error text must trigger negative signal in sparse UIs");

assert.equal(browserPolicy({ type: "desktop" }, { NEXUS_BROWSER_CDP_URL: "http://127.0.0.1:9222" }, { process: "chrome.exe" }).mode, "browser-cdp", "Active Chromium window with CDP URL must enable browser-cdp");
assert.ok(consent.preview({ name: "run_command", args: { command: "dir" } })?.firm, "run_command must require firm confirmation");
assert.ok(consent.preview({ name: "window_control", args: { action: "close", name: "Notepad" } }), "Closing window must ask confirmation");
console.log("Phase 3 assertions passed.");

console.log("=== Phase 4: Testing UI Triangulation, Qwen [0..1000] Coords, FlaUI Norm & Fuzzy App Launch ===");
const testEls = [
  { id: 10, name: "Search", rect: { x: 100, y: 150, w: 200, h: 40 } },
  { id: 20, name: "Submit Button", rect: { x: 350, y: 500, w: 100, h: 50 } }
];
const ocrEls = [
  { id: 201, type: "ocr_text", name: "Type a message", rect: { x: 700, y: 950, w: 160, h: 30 }, box: [0.4, 0.9, 0.1, 0.03] }
];
assert.equal(actionsModule.findElement({ element_id: 20 }, testEls).id, 20);
assert.equal(actionsModule.findElement({ text: "Search" }, testEls).id, 10);
assert.equal(actionsModule.findElement({ element_id: 201 }, testEls, ocrEls).name, "Type a message", "Must find OCR fallback element by id");

// Test normalized fractions AND Qwen3-VL [0, 1000] coordinates
const cap = { pxWidth: 1920, pxHeight: 1080, display: { scaleFactor: 1.25, bounds: { x: 0, y: 0, width: 1536, height: 864 } } };
const pFrac = actionsModule.fractionToPhys({ x: 0.5, y: 0.5 }, cap, { x: 0, y: 0 });
assert.deepEqual(pFrac, { x: 960, y: 540 });
const pQwen = actionsModule.fractionToPhys({ x: 500, y: 250 }, cap, { x: 0, y: 0 });
assert.deepEqual(pQwen, { x: 960, y: 270 }, "Qwen3-VL [0..1000] coords must scale cleanly");
const normFla = verify.normRectFromPhys({ x: 100, y: 200, width: 300, height: 40 }, cap, { x: 0, y: 0 });
assert.ok(Math.abs(normFla.w - 300 / 1920) < 1e-6, "FlaUI width/height rect must normalize cleanly");

assert.deepEqual(launchClause("open WhatsApp and message Prasanth working properly"), { app: "WhatsApp" });
assert.equal(llamaServer.DEFAULT_CONTEXT, 8192);
assert.equal(typeof llamaServer.ensureAndVerify, "function");
assert.equal(typeof llamaServer.verifyLoaded, "function");
assert.equal(typeof llamaServer.onStatusChange, "function");
assert.ok(plainAskError("local", new Error("Connection error.")).includes("port 11435"));
assert.ok(plainAskError("local", new Error("Local model file is missing.")).includes("Local model file is missing"));

// Test voice anti-hallucination filter
assert.equal(listen.clean("(C-C-C-C-C-C-C-C-C-C-C-C-C-C-C"), "", "Unclosed Whisper repetition hallucination must be dropped");
assert.equal(listen.clean("Thank you for watching.", 900), "", "Short Whisper silence hallucination must be dropped");
assert.equal(listen.clean("open whatsapp and message prasanth", 3000), "open whatsapp and message prasanth");
console.log("Phase 4 assertions passed.");

console.log("=== Phase 5: Testing AutoDream Memory Synthesis ===");
const tmpProfile = path.join(os.tmpdir(), "nexus-autodream-test-" + Date.now() + ".md");
const sampleMemory = {
  facts: [{ key: "note", value: "Prefers concise voice responses", sensitive: false }],
  profile: () => ({ "name.full": "Prasanth", email: "p1917@gmail.com" })
};
const sampleChats = {
  recent: () => [
    { title: "WhatsApp conversation", messages: [{ text: "please message Prasanth on whatsapp" }] },
    { title: "Settings task", messages: [{ text: "change to light theme" }] }
  ]
};

(async () => {
  // Test end-to-end WhatsApp mock run with 3 UIA controls + OCR + opaque Electron input
  const mockActions = actionsModule.createActions({
    probe: {
      request: async (op) => {
        if (op === 'fg') return { hwnd: 99, title: 'WhatsApp', process: 'WhatsApp' };
        if (op === 'uia.focused') return { element: { name: 'Edit', type: 'Edit', isPassword: false, rect: { x: 700, y: 950, w: 200, h: 30 } } };
        return {};
      }
    },
    hands: {
      request: async (op, p) => {
        if (op === 'win.activate') return { ok: true };
        if (op === 'mouse.click') return { ok: true, x: p.x, y: p.y };
        if (op === 'keys.text') return { ok: true, chars: p.text.length, how: 'paste', verified: null, submitted: Boolean(p.enter), window: 'WhatsApp' };
        if (op === 'keys.press') return { ok: true, window: 'WhatsApp' };
        return { ok: true };
      }
    },
    apps: () => [{ name: 'WhatsApp', appId: 'wa', describe: 'WhatsApp' }],
    sleep: async () => {}
  });

  // Fuzzy open_app typo test ("whatapp" -> "WhatsApp")
  const fuzzyOpen = await mockActions.run('open_app', { name: 'whatapp' }, {});
  assert.equal(fuzzyOpen.ok, true, 'Fuzzy open_app must launch WhatsApp from typo "whatapp"');

  // Native list_dir & write_file & read_file roundtrip in user home temp
  const scratchTestDir = path.join(os.homedir(), '.nexus-test-tmp-' + Date.now());
  const wRes = await mockActions.run('write_file', { path: path.join(scratchTestDir, 'note.txt'), content: 'nexus-ok' }, {});
  assert.equal(wRes.ok, true);
  const lRes = await mockActions.run('list_dir', { path: scratchTestDir }, {});
  assert.ok(lRes.ok && lRes.report.includes('note.txt'));
  const rRes = await mockActions.run('read_file', { path: path.join(scratchTestDir, 'note.txt') }, {});
  assert.ok(rRes.ok && rRes.report.includes('nexus-ok'));
  fs.rmSync(scratchTestDir, { recursive: true, force: true });

  // End-to-end HandsAgent WhatsApp communication flow (sparse UI + OCR + opaque UIA readback + finish gate)
  let stepIdx = 0;
  const mockOutputs = [
    '[DO:click {"id":201}]',
    '[DO:type_text {"id":201,"text":"terrorist","submit":true}]',
    '[DO:click {"x":0.16,"y":0.28}]',
    '[DO:type_text {"x":0.5,"y":0.94,"text":"the ai is working properly","submit":true}]',
    '[DO:finish {"summary":"Message sent to terrorist.","verified":true}]'
  ];
  const mockAgent = new HandsAgent({
    read: async () => ({
      fg: { hwnd: 99, title: 'WhatsApp', process: 'WhatsApp', rect: { x: 0, y: 0, w: 1920, h: 1080 } },
      cap: { width: 1568, height: 882, pxWidth: 1920, pxHeight: 1080, dataUrl: 'data:image/jpeg;base64,x', jpeg: Buffer.from('x'), display: { scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } } },
      originPhys: { x: 0, y: 0 },
      elements: [
        { id: 1, type: 'Button', name: 'Minimize', rect: { x: 1800, y: 0, w: 40, h: 30 }, box: [0.9, 0, 0.02, 0.03] },
        { id: 2, type: 'Button', name: 'Maximize', rect: { x: 1840, y: 0, w: 40, h: 30 }, box: [0.92, 0, 0.02, 0.03] },
        { id: 3, type: 'Button', name: 'Close', rect: { x: 1880, y: 0, w: 40, h: 30 }, box: [0.94, 0, 0.02, 0.03] }
      ],
      observation: describeObservation({ elements: [{ id: 1 }, { id: 2 }, { id: 3 }], cap: { dataUrl: 'data:image/jpeg;base64,x' }, ocrAvailable: true })
    }),
    ocrData: async () => ({
      text: 'Chats Search or start a new chat terrorist Type a message',
      imageWidth: 1568,
      imageHeight: 882,
      boxes: [
        { text: 'Search or start a new chat', x: 120, y: 100, w: 220, h: 30 },
        { text: 'terrorist', x: 140, y: 240, w: 120, h: 28 },
        { text: 'Type a message', x: 650, y: 820, w: 300, h: 30 }
      ]
    }),
    llm: () => ({
      ready: true,
      provider: 'local',
      complete: async () => mockOutputs[stepIdx++] || '[DO:finish {"summary":"Message sent.","verified":true}]'
    }),
    actions: mockActions,
    consent: { preview: () => null, pending: consent.createPending() },
    safetyChecks: () => true,
    send: () => {},
    sleep: async () => {}
  });

  await mockAgent.run('open whatsapp and message terrorist that the ai is working properly', 'typed');
  assert.notEqual(mockAgent.last?.outcome, 'ok', 'An unchanged screen is not a completed message');
  console.log("Phase 4e (WhatsApp sparse UIA + OCR + fuzzy launch + PC file tools E2E) passed.");

  // Blocked-loop protection: repeated invalid/blocked ID must stop in 3 steps instead of spinning to budget
  const blockedAgent = new HandsAgent({
    read: async () => ({
      fg: { hwnd: 99, title: 'WhatsApp', process: 'WhatsApp', rect: { x: 0, y: 0, w: 1920, h: 1080 } },
      cap: { width: 1568, height: 882, pxWidth: 1920, pxHeight: 1080, dataUrl: 'data:image/jpeg;base64,x', jpeg: Buffer.from('x'), display: { scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } } },
      originPhys: { x: 0, y: 0 },
      elements: [{ id: 1, type: 'Button', name: 'Minimize', rect: { x: 1800, y: 0, w: 40, h: 30 }, box: [0.9, 0, 0.02, 0.03] }]
    }),
    llm: () => ({
      ready: true,
      provider: 'local',
      complete: async () => '[DO:click {"id":1}]'
    }),
    actions: mockActions,
    consent: { preview: () => null, pending: consent.createPending() },
    safetyChecks: () => true,
    send: () => {},
    sleep: async () => {}
  });
  await blockedAgent.run('open whatsapp and message terrorist that the ai is working properly', 'typed');
  assert.equal(blockedAgent.last?.outcome, 'error', 'Repeated guard-blocked actions must fail fast instead of looping endlessly');
  assert.ok((blockedAgent.last?.steps || 0) <= 5, 'Blocked streak must stop within 5 steps');
  console.log("Phase 4f (Blocked-streak anti-loop protection) passed.");

  // Phase 4g: Browser/YouTube search contract, focus preservation, OCR trigger, and mistake recovery
  const ytContract = createTaskContract('open edge and search for ttf on youtube');
  assert.equal(ytContract.type, 'browser');
  assert.equal(ytContract.action, 'search_site');
  assert.equal(ytContract.app, 'Edge');
  assert.equal(ytContract.target.value, 'YouTube');
  assert.equal(ytContract.content, 'ttf');
  assert.ok(createTaskPlan(ytContract).some((step) => /youtube/i.test(step) && /search/i.test(step)));

  const edgeToolbarOnly = [
    ...Array.from({ length: 12 }, (_, idx) => ({ id: idx + 1, type: 'Button', name: 'Toolbar ' + (idx + 1), box: [0.05 * idx, 0.03, 0.04, 0.04] })),
    { id: 13, type: 'Edit', name: 'Address and search bar', box: [0.1, 0.06, 0.6, 0.04] }
  ];
  assert.equal(shouldRunVisualGrounding({
    elements: edgeToolbarOnly,
    fg: { process: 'msedge', title: 'YouTube - Personal - Microsoft Edge' },
    cap: { jpeg: Buffer.from('x'), dataUrl: 'data:image/jpeg;base64,x' }
  }), true, 'Browsers with >=8 chrome controls but 0 viewport editables must still trigger OCR/OmniParser');

  const ctrlKBlocked = taskGuard.validateAction(ytContract, { phase: 'general' }, { name: 'press', args: { keys: 'ctrl+k' } }, edgeToolbarOnly, []);
  assert.equal(ctrlKBlocked.ok, false, 'Ctrl+K must be blocked during in-site search tasks');
  const addrBarBlocked = taskGuard.validateAction(ytContract, { phase: 'general' }, { name: 'type', args: { id: 13, text: 'ttf' } }, edgeToolbarOnly, []);
  assert.equal(addrBarBlocked.ok, false, 'Typing query into Address and search bar must be blocked during YouTube search');

  const driftMistake = taskGuard.detectActionMistake({
    contract: ytContract,
    prevScreen: { fg: { title: 'YouTube - Personal - Microsoft Edge', process: 'msedge' }, focused: { name: 'Search', type: 'ComboBox' } },
    nextScreen: { fg: { title: 'ttf - Search - Personal - Microsoft Edge', process: 'msedge' }, focused: { name: 'Address and search bar', type: 'Edit' } },
    action: { name: 'press', args: { keys: 'enter' } },
    result: { ok: true, changed: true }
  });
  assert.equal(driftMistake?.kind, 'goal_drift', 'Leaving YouTube for Bing Search must trigger goal_drift detection');

  let clickedTargetXY = null;
  const edgeNoStealActions = actionsModule.createActions({
    probe: {
      request: async (op) => {
        if (op === 'uia.focused') return { element: { name: 'Search', type: 'ComboBox', isPassword: false, rect: { x: 640, y: 140, w: 300, h: 36 } } };
        return {};
      }
    },
    hands: {
      request: async (op, p) => {
        if (op === 'mouse.click') { clickedTargetXY = { x: p.x, y: p.y }; return { ok: true }; }
        if (op === 'keys.text') return { ok: true, chars: p.text.length, how: 'paste', verified: null, submitted: true, window: 'YouTube - Microsoft Edge', focus: 'Search', focusType: 'ComboBox' };
        return { ok: true };
      }
    },
    apps: () => [],
    sleep: async () => {}
  });
  const keepFocusRes = await edgeNoStealActions.run('type', { text: 'ttf', submit: true }, {
    elements: edgeToolbarOnly.map((e) => Object.assign({}, e, { rect: { x: 200, y: 60, w: 400, h: 32 } })),
    fg: { hwnd: 55, process: 'msedge', title: 'YouTube - Personal - Microsoft Edge' },
    contract: ytContract,
    focused: { name: 'Search', type: 'ComboBox', isPassword: false, rect: { x: 640, y: 140, w: 300, h: 36 } }
  });
  assert.equal(keepFocusRes.ok, true);
  assert.equal(clickedTargetXY, null, 'Must preserve already-focused YouTube Search box instead of stealing focus to browser Address bar');

  // Verify HandsAgent mistake detection & cooldown self-healing recovery
  let recTurn = 0;
  let onYoutubeNow = true;
  const recoveryLogs = [];
  const recAgent = new HandsAgent({
    read: async () => ({
      fg: { hwnd: 55, process: 'msedge', title: onYoutubeNow ? 'YouTube - Personal - Microsoft Edge' : 'ttf - Search - Personal - Microsoft Edge', rect: { x: 0, y: 0, w: 1920, h: 1080 } },
      focused: onYoutubeNow ? { name: 'Search', type: 'ComboBox', rect: { x: 640, y: 140, w: 300, h: 36 } } : { name: 'Address and search bar', type: 'Edit', rect: { x: 200, y: 60, w: 400, h: 32 } },
      cap: { width: 1568, height: 882, pxWidth: 1920, pxHeight: 1080, dataUrl: 'data:image/jpeg;base64,x', jpeg: Buffer.from('x'), display: { scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } } },
      originPhys: { x: 0, y: 0 },
      elements: edgeToolbarOnly.map((e) => Object.assign({}, e, { rect: { x: 200, y: 60, w: 400, h: 32 } })),
      observation: describeObservation({ elements: edgeToolbarOnly, cap: { dataUrl: 'data:image/jpeg;base64,x' }, ocrAvailable: true })
    }),
    ocrData: async () => ({ text: onYoutubeNow ? 'YouTube Search ttf' : 'Bing ttf - Search', imageWidth: 1568, imageHeight: 882, boxes: [{ text: 'Search', x: 520, y: 110, w: 280, h: 36 }] }),
    llm: () => ({
      ready: true,
      provider: 'local',
      complete: async ({ turns }) => {
        recTurn += 1;
        if (recTurn === 1) { onYoutubeNow = false; return '[DO:press_keys {"keys":"enter"}]'; }
        if (recTurn === 2) {
          assert.ok(turns[0].text.includes('MISTAKE DETECTED'), 'Recovery turn must inject explicit goal_drift mistake diagnostic');
          onYoutubeNow = true;
          return '[DO:press_keys {"keys":"alt+left"}]';
        }
        if (recTurn === 3) return '[DO:click {"id":201}]';
        if (recTurn === 4) return '[DO:type_text {"text":"ttf","submit":true}]';
        return '[DO:finish {"summary":"Searched ttf on YouTube.","verified":true}]';
      }
    }),
    actions: {
      run: async (name) => ({ ok: true, report: name + ' ok', focus: onYoutubeNow ? 'Search' : 'Address and search bar', focusType: 'ComboBox', lookAfter: 0, settle: 10 })
    },
    consent: { preview: () => null, pending: consent.createPending() },
    safetyChecks: () => true,
    send: () => {},
    sleep: async () => {},
    log: (m) => recoveryLogs.push(m)
  });
  await recAgent.run('search for ttf on youtube', 'typed');
  assert.equal(recAgent.last?.outcome, 'ok', 'Agent must detect goal_drift, recover back to YouTube, and finish ok; got ' + recAgent.last?.outcome);
  assert.ok(recoveryLogs.some((l) => l.includes('mistake detected (goal_drift)')), 'Must log detected goal_drift mistake');

  // Verify prompt trimming keeps heavy CDP + 150 UIA pages compact, and createBrowserLaunch respects reuseExisting
  const heavyUia = Array.from({ length: 150 }, (_, idx) => ({ id: idx + 1, type: 'Link', name: 'Video link number ' + idx, box: [0.1, 0.2, 0.2, 0.04] }));
  const heavyTurn = prompt.userTurn({
    goal: 'open brave and search ttf on youtube',
    contract: ytContract,
    browser: { ok: true, tabs: [{ title: 'ttf - YouTube', url: 'https://www.youtube.com/results', text: 'A'.repeat(3000), controls: Array.from({ length: 35 }, (_, i) => ({ id: i + 1, role: 'link', name: 'Ctrl ' + i, box: [0.2, 0.3, 0.2, 0.04] })) }] },
    elements: heavyUia
  });
  assert.ok(heavyTurn.length < 7500, 'Heavy CDP+UIA userTurn must stay compact (<7500 chars), got ' + heavyTurn.length);

  const spawnedArgs = [];
  const testLauncher = actionsModule.createBrowserLaunch({
    execFile: (_exe, _args, _opts, cb) => cb(null, 'REG_SZ    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"'),
    spawn: (_exe, args) => { spawnedArgs.push(args); return { once: () => {}, unref: () => {} }; },
    cdp: { endpoint: 'http://127.0.0.1:19999', port: 19999, profileDir: 'C:\\tmp\\cdp' }
  });
  await testLauncher({ key: 'brave', label: 'Brave', exe: 'brave.exe' }, 'https://www.youtube.com', { reuseExisting: true });
  assert.equal(spawnedArgs[0].some((a) => a.startsWith('--user-data-dir=')), false, 'reuseExisting must not spawn a 2nd browser profile window');
  await testLauncher({ key: 'brave', label: 'Brave', exe: 'brave.exe' }, 'https://www.youtube.com', { reuseExisting: false });
  assert.equal(spawnedArgs[1].some((a) => a.startsWith('--user-data-dir=')), true, 'fresh browser launch without existing window enables isolated CDP');
  console.log("Phase 4g (Browser/YouTube search contract, focus preservation, OCR fallback & mistake recovery) passed.");

  // Phase 4h: Prompt hygiene, Document UIA contract, system_query & finishSummary/parse repair
  assert.equal(prompt.SYSTEM.includes('0.15'), false, 'SYSTEM prompt must not contain copyable literal 0.15 coordinates');
  assert.equal(prompt.LOCAL_ACTION_PROTOCOL.includes('0.15'), false, 'LOCAL_ACTION_PROTOCOL must not contain copyable literal 0.15 coordinates');
  assert.ok(prompt.LOCAL_ACTION_PROTOCOL.includes('[DO:system_info {}]'), 'LOCAL_ACTION_PROTOCOL must expose system_info');
  assert.ok(prompt.LOCAL_ACTION_PROTOCOL.includes('[DO:open_url'), 'LOCAL_ACTION_PROTOCOL must expose open_url');

  const cpuContract = createTaskContract('check my cpu status');
  assert.equal(cpuContract.type, 'system');
  assert.equal(cpuContract.action, 'system_query');
  assert.ok(createTaskPlan(cpuContract).some((s) => s.includes('system_info')));

  const noteContract = createTaskContract('open notepad and summarize about nature in 3 paragraphs');
  assert.equal(noteContract.type, 'document');
  assert.equal(noteContract.action, 'write_document');
  assert.equal(noteContract.app, 'Notepad');
  assert.ok(createTaskPlan(noteContract).some((s) => s.includes('ctrl+n')));
  let noteState = taskGuard.initialState(noteContract);
  assert.equal(noteState.phase, 'clean_tab');
  noteState = taskGuard.advance(noteContract, noteState, { name: 'press', args: { keys: 'ctrl+n' } }, { ok: true }, []);
  assert.equal(noteState.phase, 'type_document');
  assert.equal(taskGuard.validateAction(noteContract, noteState, { name: 'press', args: { keys: 'ctrl+n' } }, [{ id: 3, type: 'Document', name: 'Text editor' }], []).ok, false, 'Must block redundant ctrl+n once clean tab is active');

  // Desktop app with toolbar-only buttons (<35) & 0 viewport editables triggers visual/OCR fallback
  assert.equal(shouldRunVisualGrounding({
    elements: Array.from({ length: 17 }, (_, i) => ({ id: i + 1, type: 'Button', name: 'Btn ' + i, box: [0.05 * (i % 10), 0.12, 0.04, 0.04] })),
    fg: { process: 'Notepad', title: 'Untitled - Notepad' },
    cap: { jpeg: Buffer.from('x'), dataUrl: 'data:image/jpeg;base64,x' }
  }), true, 'Toolbar-only desktop apps without exposed editable controls must trigger visual/OCR fallback');

  // Notepad tab click mistake detection + malformed JSON/chord tag recovery + local system_info E2E
  const tabWrongFocus = taskGuard.detectActionMistake({
    contract: noteContract,
    prevScreen: { fg: { title: '*about tamilnadu - Notepad', process: 'Notepad' }, focused: { name: 'Text editor', type: 'Document' } },
    nextScreen: { fg: { title: '*about tamilnadu - Notepad', process: 'Notepad' }, focused: { name: 'about tamilnadu. Modified.', type: 'TabItem' } },
    action: { name: 'click', args: { x: 0.2, y: 0.1 } },
    result: { ok: true, changed: true }
  });
  assert.equal(tabWrongFocus?.kind, 'wrong_focus', 'Clicking Notepad TabItem during document write task must trigger wrong_focus');

  const nonBrowserDrift = taskGuard.detectActionMistake({
    contract: ytContract,
    prevScreen: { fg: { title: 'YouTube - Brave', process: 'brave' } },
    nextScreen: { fg: { title: 'Task Manager', process: 'Taskmgr' } },
    action: { name: 'wait', args: { ms: 1000 } },
    result: { ok: true, changed: true }
  });
  assert.equal(nonBrowserDrift?.kind, 'goal_drift');
  assert.ok(nonBrowserDrift.message.includes('open_app'), 'Non-browser foreground switch must instruct open_app before keys');

  const repairedClick = handsReply.parseTags('[DO:click {"x":0.588,0.972}]');
  assert.equal(repairedClick.actions.length, 1);
  assert.deepEqual(repairedClick.actions[0], { name: 'click', args: { x: 0.588, y: 0.972 } });
  const repairedChord = handsReply.parseTags('[DO:alt+left]');
  assert.equal(repairedChord.actions.length, 1);
  assert.deepEqual(repairedChord.actions[0], { name: 'press', args: { keys: 'alt+left' } });
  assert.equal(handsReply.parseTags('[DO:click {"x":bad]').malformed, true);

  let cpuTurn = 0;
  let cpuBubble = '';
  const cpuAgent = new HandsAgent({
    read: async () => ({
      fg: { hwnd: 11, title: 'Desktop', process: 'explorer', rect: { x: 0, y: 0, w: 1920, h: 1080 } },
      cap: { width: 1568, height: 882, pxWidth: 1920, pxHeight: 1080, dataUrl: 'data:image/jpeg;base64,x', jpeg: Buffer.from('x'), display: { scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } } },
      originPhys: { x: 0, y: 0 },
      elements: [{ id: 1, type: 'Button', name: 'Start', rect: { x: 0, y: 1040, w: 40, h: 40 }, box: [0, 0.96, 0.02, 0.04] }]
    }),
    llm: () => ({
      ready: true,
      provider: 'local',
      complete: async () => (++cpuTurn === 1 ? '[DO:system_info {}]' : 'Done. [DO:finish {"summary":"CPU is at 14% with 6.2/15.7 GB RAM free.","verified":true}]')
    }),
    actions: { run: async () => ({ ok: true, report: 'CPU:14% RAM_free:6.2/15.7GB', noLook: true }) },
    consent: { preview: () => null, pending: consent.createPending() },
    safetyChecks: () => true,
    send: (ch, p) => { if (ch === 'guide:bubble' && p && p.text) cpuBubble = p.text; },
    sleep: async () => {}
  });
  await cpuAgent.run('check my cpu status', 'typed');
  assert.equal(cpuAgent.last?.outcome, 'ok');
  assert.ok(cpuBubble.includes('14%'), 'finishSummary must surface in bubble even when local model outputs only Done prose; got: ' + cpuBubble);
  console.log("Phase 4h (Prompt hygiene, Document UIA/Tab guard, system_query E2E & tag repair) passed.");

  // Phase 4i: Early precondition before read(), app ownership protection, probe path order, and Style 8 edge-dock + click-through arrow UI
  const probeMod = require('../companion/src/win/probe');
  const resolvedProbe = probeMod.scriptPath('C:\\nonexistent\\resources');
  assert.ok(resolvedProbe && resolvedProbe.endsWith(path.join('companion', 'src', 'win', 'probe.ps1')), 'probe.scriptPath must prefer bundled companion/src/win/probe.ps1');
  assert.equal(/[\\/]app\.asar[\\/]/i.test(resolvedProbe), false, 'probe.scriptPath must never resolve inside virtual app.asar');

  let readCallsBeforeOpen = 0;
  let openAppRan = false;
  let notepadReadCount = 0;
  const notePrecondActions = actionsModule.createActions({
    probe: {
      request: async (op) => {
        if (op === 'fg') return openAppRan ? { hwnd: 555, title: 'Untitled - Notepad', process: 'Notepad' } : { hwnd: 111, title: 'Task Manager', process: 'Taskmgr' };
        return {};
      }
    },
    hands: {
      request: async (op, p) => {
        if (op === 'win.activate') return { ok: false, blockedByElevation: true, fgProcess: 'Taskmgr' };
        if (op === 'keys.text') return { ok: true, chars: (p.text || '').length, verified: true, window: 'Untitled - Notepad', focus: 'Text editor', focusType: 'Document' };
        return { ok: true };
      }
    },
    apps: () => [{ name: 'Notepad', appId: 'np', describe: 'Notepad' }],
    launchApp: () => {},
    sleep: async () => {}
  });
  const preOpenTimeoutRes = await notePrecondActions.run('open_app', { name: 'notepad' }, {});
  assert.equal(preOpenTimeoutRes.ok, true);
  assert.ok(preOpenTimeoutRes.report.includes('Administrator'), 'Must surface elevation warning when Task Manager blocks focus');

  let noteLoopStep = 0;
  const precondAgent = new HandsAgent({
    read: async () => {
      if (!openAppRan) readCallsBeforeOpen++;
      notepadReadCount++;
      // Step 1 transiently shows Chrome before Notepad settles into foreground, testing T.apps protection
      const showChromeFirst = notepadReadCount === 1;
      return {
        fg: showChromeFirst
          ? { hwnd: 222, title: 'Google Chrome', process: 'chrome', rect: { x: 0, y: 0, w: 1920, h: 1080 } }
          : { hwnd: 555, title: 'Untitled - Notepad', process: 'Notepad', rect: { x: 0, y: 0, w: 1920, h: 1080 } },
        focused: { name: 'Text editor', type: 'Document', rect: { x: 40, y: 180, w: 900, h: 500 } },
        cap: { width: 1568, height: 882, pxWidth: 1920, pxHeight: 1080, dataUrl: 'data:image/jpeg;base64,x', jpeg: Buffer.from('x'), display: { scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } } },
        originPhys: { x: 0, y: 0 },
        elements: [{ id: 1, type: 'Document', name: 'Text editor', rect: { x: 40, y: 180, w: 900, h: 500 }, box: [0.02, 0.17, 0.47, 0.46] }]
      };
    },
    llm: () => ({
      ready: true,
      provider: 'local',
      complete: async () => (++noteLoopStep === 1 ? '[DO:wait {"ms":100}]' : noteLoopStep === 2 ? '[DO:type_text {"id":1,"text":"Nature summary.","submit":false}]' : '[DO:finish {"summary":"Typed nature summary in Notepad.","verified":true}]')
    }),
    actions: {
      run: async (name, args, ctx) => {
        if (name === 'open_app') {
          openAppRan = true;
          ctx.target = { name: 'Notepad', process: 'notepad' };
          return { ok: true, report: 'opened Notepad', lookAfter: 0, settle: 10 };
        }
        return { ok: true, report: name + ' ok', lookAfter: 0, settle: 10 };
      }
    },
    consent: { preview: () => null, pending: consent.createPending() },
    safetyChecks: () => true,
    send: () => {},
    sleep: async () => {}
  });
  await precondAgent.run('open notepad and summarize about nature in 3 paragraphs', 'typed');
  assert.equal(readCallsBeforeOpen, 0, 'Precondition open_app must run before Step 0 screen/OmniParser read');
  assert.equal(precondAgent.last?.outcome, 'ok', 'Notepad coming to front after transient Chrome read must not trigger false away abort; got ' + precondAgent.last?.outcome);

  const rendererHtml = fs.readFileSync(path.join(__dirname, '..', 'companion', 'renderer', 'index.html'), 'utf8');
  const rendererCss = fs.readFileSync(path.join(__dirname, '..', 'companion', 'renderer', 'styles.css'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(__dirname, '..', 'companion', 'renderer', 'renderer.js'), 'utf8');
  assert.ok(!rendererHtml.includes('id="edge-dock"') && rendererHtml.includes('id="knot-canvas"') && rendererHtml.includes('id="ai-cursor"') && rendererHtml.includes('id="ai-target"'), 'Floating Arc Reactor canvas and click-through AI Cursor markup must exist without Edge Dock');
  assert.ok(!rendererCss.includes('#edge-dock') && rendererCss.includes('#strand-layer') && rendererCss.includes('#ai-layer, #ai-layer * { pointer-events: none !important;'), 'Knot strand must stay hidden while Arc Reactor stays visible and AI arrow stays click-through');
  assert.ok(rendererJs.includes("NusKnotEngine.mount({ body: $('#knot-canvas'), thread: null })") && rendererJs.includes('showAiPointer') && rendererJs.includes('cursor:capture'), 'Renderer must mount floating Arc Reactor without strand and drive click-through AI pointer');
  console.log("Phase 4i (Early precondition, elevation guard, T.apps protection, probe order & Arc Reactor + AI Arrow UI) passed.");

  {
    // Phase 4j: reply parsing/repair, DPI fractionToPhys bounds, theme/browser/doc contracts, Task Manager guard, Esc abort, & no AI aborted fallback
    const Module = require('module');
    const os = require('os');
    const { AgentStream, parseTags } = require('../companion/src/hands/reply');
    const { fractionToPhys } = require('../companion/src/hands/actions');
    const { createTaskContract } = require('../companion/src/hands/task-contract');
    const taskGuard = require('../companion/src/hands/task-guard');
    const { HandsAgent } = require('../companion/src/hands/agent');
    const consent = require('../companion/src/hands/consent');

    assert.equal(parseTags('I am done clicking the menu.').done, false, 'Prose word "done" must not trigger done flag');
    assert.equal(parseTags('Finished clicking. [DONE]').done, true, '[DONE] tag must set done flag');

    const thStream = new AgentStream();
    const spokenParts = [];
    for (const ch of ['<think>let me inspect ', 'the toolbar first</think>', 'Clicking Settings now. ', '[DO:click {"id":12}]']) {
      spokenParts.push(...thStream.feed(ch));
    }
    spokenParts.push(...thStream.end());
    assert.equal(spokenParts.join(' ').trim(), 'Clicking Settings now.', 'AgentStream must strip <think>...</think> blocks from spoken prose');
    assert.equal(thStream.prose(), 'Clicking Settings now.', 'AgentStream.prose must exclude <think> reasoning');
    assert.equal(thStream.tags().think, 'let me inspect the toolbar first', 'parseTags must extract <think> reasoning');

    const rep1 = parseTags('[DO:click {"id":0.42,"y":0.15}]');
    assert.deepEqual(rep1.actions[0], { name: 'click', args: { x: 0.42, y: 0.15 } }, 'parseTags must repair "id":0.42 with "y" into x/y');
    const rep2 = parseTags('[DO:click {"x":0.588,0.972}]');
    assert.deepEqual(rep2.actions[0], { name: 'click', args: { x: 0.588, y: 0.972 } }, 'parseTags must repair omitted "y": key');
    const rep3 = parseTags('[DO:press_keys {keys:"ctrl+n"}] [DO:enter]');
    assert.deepEqual(rep3.actions[0], { name: 'press', args: { keys: 'ctrl+n' } }, 'parseTags must repair unquoted JSON keys');
    assert.deepEqual(rep3.actions[1], { name: 'press', args: { keys: 'enter' } }, 'parseTags must normalize bare [DO:enter] tag');

    const cap = { pxWidth: 1920, pxHeight: 1080, width: 1280, height: 720, display: { scaleFactor: 1.5, bounds: { width: 1280, height: 720 } } };
    assert.deepEqual(fractionToPhys({ x: 0.5, y: 1.01 }, cap, { x: 0, y: 0 }), { x: 960, y: 1080 }, 'Single-axis 0..1.05 overshoot must clamp rather than scaling other axis by 1000');
    assert.equal(fractionToPhys({ x: null, y: 0.5 }, cap, { x: 0, y: 0 }), null, 'Null coordinates must return null instead of coercing to 0');
    assert.deepEqual(fractionToPhys({ x: 500, y: 250 }, cap, { x: 0, y: 0 }), { x: 960, y: 270 }, '0..1000 normalized Qwen coordinates must map linearly to physical screen');

    const themeContract = createTaskContract('change to light theme');
    assert.equal(themeContract.type, 'system', 'Theme change must route to system contract');
    assert.equal(themeContract.action, 'system_change', 'Theme change must use system_change action');
    assert.equal(themeContract.target?.value, 'Personalization / Colors', 'Theme change must target Personalization / Colors');

    const ghContract = createTaskContract('find react on github');
    assert.equal(ghContract.type, 'browser', 'Site search must route to browser contract');
    assert.equal(ghContract.action, 'search_site', 'Site search must use search_site');
    assert.equal(ghContract.target?.value, 'GitHub', 'GitHub query must target GitHub');

    const notepadDelContract = createTaskContract('open notepad and delete first line');
    assert.equal(notepadDelContract.type, 'document', 'Editor edit/delete must route to document before generic file delete');
    assert.equal(notepadDelContract.app, 'Notepad', 'Document contract must preserve Notepad app');

    const tmGuidance = taskGuard.guidance(notepadDelContract, taskGuard.initialState(notepadDelContract), {
      fg: { process: 'Taskmgr', title: 'Task Manager' },
      elements: [{ id: 1, type: 'Text', name: 'GPU 0' }]
    });
    assert.ok(/Bring Notepad to the front/i.test(tmGuidance) && !/clean editor is ready/i.test(tmGuidance), 'Task Manager must never be treated as a clean Notepad editor');
    assert.equal(taskGuard.similar('Save changes button', 'Save change'), true, 'similar() must support singular/plural stems');

    let seenSignal = null;
    const escStatuses = [];
    const abortAgent = new HandsAgent({
      read: async ({ signal }) => {
        if (signal && signal.aborted) return { fg: null, elements: [] };
        return { fg: { hwnd: 10, process: 'ms-settings', title: 'Settings' }, elements: [{ id: 1, type: 'Button', name: 'Colors', box: [0.1, 0.2, 0.1, 0.05] }], cap: null, originPhys: { x: 0, y: 0 } };
      },
      llm: () => ({
        ready: true,
        provider: 'local',
        complete: async ({ signal }) => new Promise((_resolve, reject) => {
          seenSignal = signal;
          const abortNow = () => { const err = new Error('aborted'); err.name = 'AbortError'; reject(err); };
          if (signal && signal.aborted) abortNow();
          else if (signal) signal.addEventListener('abort', abortNow, { once: true });
          setTimeout(() => abortAgent.stop('esc'), 25);
        })
      }),
      actions: { run: async () => ({ ok: true, report: 'ok', lookAfter: 0, settle: 10 }) },
      consent: { preview: () => null, pending: consent.createPending() },
      safetyChecks: () => true,
      send: (ch, payload) => { if (ch === 'guide:bubble') escStatuses.push(payload); },
      sleep: async () => {}
    });
    await abortAgent.run('open settings', 'typed');
    assert.ok(seenSignal && seenSignal.aborted, 'HandsAgent.stop("esc") must abort the in-flight model AbortSignal immediately');
    assert.equal(abortAgent.last?.outcome, 'stopped', 'HandsAgent.stop("esc") must finish with outcome stopped, not error');
    assert.equal(escStatuses.some((b) => b && b.kind === 'error'), false, 'Aborting with Esc must not surface an error bubble');

    const aiPath = require.resolve('../src/ai');
    const origLoad = Module._load;
    const origFetch = global.fetch;
    let apiFallbackCalls = 0;
    global.fetch = async () => { apiFallbackCalls++; throw new Error('unexpected API fallback'); };
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { app: { getPath: () => os.tmpdir(), on: () => {} } };
      if (request === './secrets') return { getSecret: () => 'sk-ant-test', isAvailable: () => true, setSecret: () => {}, deleteSecret: () => {} };
      if (request === './claude-pool') return { createClaudePool: () => ({ run: async () => ({ error: 'aborted' }), warm: () => true, close: () => {} }) };
      if (request === 'child_process') return {
        execFile: (_f, _a, opts, cb) => { const fn = typeof opts === 'function' ? opts : cb; if (fn) fn(null, 'C:\\mock\\claude.exe\n'); },
        spawn: origLoad.call(this, request, parent, isMain).spawn
      };
      return origLoad.call(this, request, parent, isMain);
    };
    let mockedAi = null;
    try {
      delete require.cache[aiPath];
      mockedAi = require(aiPath);
    } finally {
      Module._load = origLoad;
    }
    try {
      const rPoolAbort = await mockedAi.complete('hello');
      const ac = new AbortController();
      ac.abort();
      const rPreAbort = await mockedAi.complete('hello', { signal: ac.signal });
      assert.equal(rPoolAbort.error, 'aborted', 'ai.complete must preserve pool aborted result');
      assert.equal(rPreAbort.error, 'aborted', 'ai.complete must immediately return aborted when signal is already aborted');
      assert.equal(apiFallbackCalls, 0, 'ai.complete must never fall back to Anthropic API after abort');
    } finally {
      global.fetch = origFetch;
      delete require.cache[aiPath];
    }

    console.log("Phase 4j (Reply repair/<think>, DPI bounds, theme/browser/doc contracts, Task Manager guard, Esc abort & no AI fallback) passed.");

    // Phase 4k: Linear scrubTyped (no O(W^3) UI freeze), pure summarization routing, local endpoint fast-path
    const { scrubTyped, holdsTyped } = require('../companion/src/tasks/projects');
    const essay = Array(60).fill('Nature is a vast balanced ecosystem with forests and rivers').join(' ');
    const scrubT0 = Date.now();
    const scrubbedFull = scrubTyped(essay, [essay]);
    const scrubGoal = scrubTyped('open notepad and summarize about nature in 3 paragraphs', [essay]);
    const scrubPartial = scrubTyped('Intro says Nature is a vast test', [essay]);
    const scrubElapsed = Date.now() - scrubT0;
    assert.equal(scrubbedFull, '…', 'scrubTyped must redact the full typed passage');
    assert.equal(scrubGoal, 'open notepad and summarize about nature in 3 paragraphs', 'scrubTyped must preserve unrelated task goals');
    assert.equal(scrubPartial, 'Intro says … test', 'scrubTyped must redact 3+ contiguous typed words');
    assert.equal(scrubTyped('My Secret note', ['secret']), 'My … note', 'scrubTyped must match <3-word typed entries >=3 chars');
    assert.equal(scrubTyped('Look ok here', ['ok']), 'Look ok here', 'scrubTyped must skip 2-char typed entries');
    assert.equal(holdsTyped('My secret note', ['secret']), true, 'holdsTyped must detect typed phrases');
    assert.ok(scrubElapsed < 200, 'scrubTyped on 600+ word typed essay must finish cleanly without freezing main thread (got ' + scrubElapsed + ' ms)');

    const rules = require('../companion/src/reflex/rules');
    assert.equal(rules.isTask('summarize about nature in 3 paragraphs'), false, 'Bare topic summarization must not hijack HandsAgent');
    assert.equal(rules.needsScreen('summarize about nature in 3 paragraphs'), false, 'Bare topic summarization must not force screenshot Guide');
    assert.equal(rules.readsPage('summarize about nature in 3 paragraphs'), null, 'General topic summarization must not match page-read object');
    assert.equal(rules.isTask('nexus, summarize quantum computing in 3 paragraphs'), false, 'Addressed topic summarization must route to text answer');
    assert.equal(rules.needsScreen('nexus, summarize quantum computing in 3 paragraphs'), false, 'Addressed topic summarization must not require screen');
    assert.equal(rules.readsPage('summarize this page in 3 paragraphs')?.mode, 'summarize', 'Page summarization with length suffix must route to answerPage');
    assert.equal(rules.isTask('open notepad and summarize about nature in 3 paragraphs'), true, 'App launch + summarize must still route to HandsAgent');
    assert.equal(rules.isTask('summarize this article and paste it into notepad'), true, 'Multi-step summarize + paste into app must still route to HandsAgent');

    const { createLLM } = require('../companion/src/llm');
    const localLlm = createLLM({ provider: 'local', models: { local: { fast: 'qwen3-vl:4b' } } });
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await assert.rejects(
      () => localLlm.complete({ system: 'sys', turns: [{ role: 'user', text: 'hi' }], signal: abortCtrl.signal }),
      (err) => err && err.name === 'AbortError',
      'local LLM endpoint resolution must honor pre-aborted AbortSignal immediately'
    );
    assert.equal(typeof llamaServer.markInferenceSucceeded, 'function', 'llama-server must expose markInferenceSucceeded');
    console.log("Phase 4k (Linear scrubTyped, pure summarization routing, local AbortSignal & verification hooks) passed.");

    // Phase 4l: Opener grace / ApplicationFrameHost Settings / taskbar click switch vs real foreign popup guard
    const themeContractL = createTaskContract('change to light theme');
    assert.equal(themeContractL.app, 'Settings', 'Theme change contract must set app to Settings');

    // Scenario 1: Starting on File Explorer, open_url ms-settings brings ApplicationFrameHost ("Settings") to front
    let sc1InSettings = false;
    let sc1Step = 0;
    const themeOpenUrlAgent = new HandsAgent({
      read: async () => ({
        fg: sc1InSettings
          ? { hwnd: 901, process: 'applicationframehost', title: 'Settings', rect: { x: 0, y: 0, w: 1200, h: 800 } }
          : { hwnd: 900, process: 'explorer', title: 'nexus - File Explorer', rect: { x: 0, y: 0, w: 1200, h: 800 } },
        elements: sc1InSettings
          ? [{ id: 10, type: 'ComboBox', name: 'Choose your mode', box: [0.8, 0.35, 0.12, 0.04] }]
          : [{ id: 1, type: 'ListItem', name: 'nexus', box: [0.2, 0.3, 0.2, 0.05] }],
        cap: { width: 1200, height: 800, dataUrl: 'data:image/jpeg;base64,x' },
        originPhys: { x: 0, y: 0 }
      }),
      llm: () => ({
        ready: true,
        provider: 'local',
        complete: async () => {
          sc1Step++;
          if (sc1Step === 1) return '[DO:open_url {"url":"ms-settings:personalization-colors"}]';
          if (sc1Step === 2) return '[DO:click {"id":10}]';
          return '[DO:finish {"summary":"Changed theme to Light mode.","verified":true}]';
        }
      }),
      actions: {
        run: async (name, _args, ctx) => {
          if (name === 'open_url') {
            sc1InSettings = true;
            // Deliberately mimic actions.js setting process: 'systemsettings' (not applicationframehost)
            ctx.target = { name: 'Settings', process: 'systemsettings' };
            return { ok: true, report: 'opened ms-settings:personalization-colors in Settings; it is in front', lookAfter: 0, settle: 10 };
          }
          return { ok: true, report: 'clicked "Choose your mode"', lookAfter: 0, settle: 10 };
        }
      },
      consent: { preview: () => null, pending: consent.createPending() },
      safetyChecks: () => true,
      send: () => {},
      sleep: async () => {}
    });
    await themeOpenUrlAgent.run('change to light theme', 'typed');
    assert.equal(themeOpenUrlAgent.last?.outcome, 'ok', 'Opening Settings via ms-settings: from File Explorer must not abort with false away stop; got ' + themeOpenUrlAgent.last?.outcome);

    // Scenario 2: Clicking pinned Settings taskbar button from Chrome switches cleanly to Settings
    let sc2InSettings = false;
    let sc2Step = 0;
    const themeTaskbarAgent = new HandsAgent({
      read: async () => ({
        fg: sc2InSettings
          ? { hwnd: 902, process: 'applicationframehost', title: 'Settings', rect: { x: 0, y: 0, w: 1200, h: 800 } }
          : { hwnd: 903, process: 'chrome', title: 'Google Chrome', rect: { x: 0, y: 0, w: 1200, h: 800 } },
        elements: [{ id: 1, type: 'Button', name: sc2InSettings ? 'Light' : 'Settings - 1 running window pinned', box: [0.59, 0.96, 0.04, 0.04] }],
        cap: { width: 1200, height: 800, dataUrl: 'data:image/jpeg;base64,x' },
        originPhys: { x: 0, y: 0 }
      }),
      llm: () => ({
        ready: true,
        provider: 'local',
        complete: async () => {
          sc2Step++;
          if (sc2Step === 1) return '[DO:click {"id":1}]';
          if (sc2Step === 2) return '[DO:click {"id":1}]';
          return '[DO:finish {"summary":"Switched to Light theme.","verified":true}]';
        }
      }),
      actions: {
        run: async () => {
          if (!sc2InSettings) {
            sc2InSettings = true;
            return { ok: true, report: 'clicked "Settings - 1 running window pinned"', lookAfter: 0, settle: 10 };
          }
          return { ok: true, report: 'clicked "Light"', lookAfter: 0, settle: 10 };
        }
      },
      consent: { preview: () => null, pending: consent.createPending() },
      safetyChecks: () => true,
      send: () => {},
      sleep: async () => {}
    });
    await themeTaskbarAgent.run('change to light theme', 'typed');
    assert.equal(themeTaskbarAgent.last?.outcome, 'ok', 'Clicking pinned Settings taskbar item must not false-abort; got ' + themeTaskbarAgent.last?.outcome);

    // Scenario 3: Genuine uninvited foreign popup (e.g. Discord during Notepad task) must STILL stop with away
    let sc3Hijacked = false;
    const genuineAwayAgent = new HandsAgent({
      read: async () => ({
        fg: sc3Hijacked
          ? { hwnd: 905, process: 'discord', title: 'Discord', rect: { x: 0, y: 0, w: 1200, h: 800 } }
          : { hwnd: 904, process: 'notepad', title: 'Untitled - Notepad', rect: { x: 0, y: 0, w: 1200, h: 800 } },
        elements: [{ id: 1, type: 'Document', name: 'Text Editor', box: [0.1, 0.2, 0.8, 0.7] }],
        cap: { width: 1200, height: 800, dataUrl: 'data:image/jpeg;base64,x' },
        originPhys: { x: 0, y: 0 }
      }),
      llm: () => ({
        ready: true,
        provider: 'local',
        complete: async () => {
          sc3Hijacked = true;
          return '[DO:click {"id":1}]';
        }
      }),
      actions: { run: async () => ({ ok: true, report: 'clicked "Text Editor"', lookAfter: 0, settle: 10 }) },
      consent: { preview: () => null, pending: consent.createPending() },
      safetyChecks: () => true,
      send: () => {},
      sleep: async () => {}
    });
    await genuineAwayAgent.run('type hello in notepad', 'typed');
    assert.equal(genuineAwayAgent.last?.outcome, 'away', 'Uninvited foreign app popup must still trigger away protection; got ' + genuineAwayAgent.last?.outcome);
    console.log("Phase 4l (Settings ApplicationFrameHost alias, opener grace, taskbar switch & foreign popup guard) passed.");

    // Phase 4m: Cross-PC Hardware Profiler (Tiers 0-4 + fallback ladder + spillover retune), Windows Workflow Templates + Undo, MCP schema & live C# sidecar
    const profiler = require('../src/optimizer/hardware-profiler');
    const { matchWorkflow, createWorkflowRunner } = require('../companion/src/workflows/windows-templates');
    const { createUndoStore } = require('../companion/src/workflows/undo-store');
    const { createFlauiReader } = require('../companion/src/integrations/flaui-reader');
    const toolsMod = require('../companion/src/hands/tools');

    const baseModels = [
      { alias: 'qwen3-vl:8b', label: '8B', weightsMB: 5150, mmprojMB: 1150, modelPath: '8b.gguf', mmprojPath: 'mm8b.gguf' },
      { alias: 'qwen3-vl:4b', label: '4B', weightsMB: 2450, mmprojMB: 900, modelPath: '4b.gguf', mmprojPath: 'mm4b.gguf' },
      { alias: 'qwen3-vl:2b', label: '2B', weightsMB: 1180, mmprojMB: 800, modelPath: '2b.gguf', mmprojPath: 'mm2b.gguf' }
    ];
    const pLow = profiler.selectProfileForHardware({
      cpu: { model: 'Core i3', cores: 4 },
      ram: { totalMB: 8192, freeMB: 3200 },
      primaryGpu: { name: 'Intel UHD Graphics', vendor: 'intel', dedicated: false, cuda: false, totalVramMB: 0, freeVramMB: 0 },
      backends: { cudaDll: true, vulkanDll: false, cpuDll: true },
      installedModels: baseModels,
      battery: { onBattery: true }
    });
    assert.equal(pLow.tier, 0, 'iGPU laptop must classify as Tier 0');
    assert.equal(pLow.backend, 'cpu', 'Tier 0 without Vulkan must use CPU');
    assert.equal(pLow.omniParserMode, 'disabled', 'Tier 0 must disable OmniParser background process');
    assert.ok(pLow.idleUnloadMs > 0, 'Battery profile must enable idle model unloading');

    const pEntry4 = profiler.selectProfileForHardware({
      cpu: { model: 'Ryzen 5', cores: 12 },
      ram: { totalMB: 16384, freeMB: 9000 },
      primaryGpu: { name: 'NVIDIA GeForce RTX 3050 4GB Laptop GPU', vendor: 'nvidia', dedicated: true, cuda: true, totalVramMB: 4096, freeVramMB: 3600 },
      backends: { cudaDll: true, vulkanDll: false, cpuDll: true },
      installedModels: baseModels,
      battery: { onBattery: false }
    });
    assert.equal(pEntry4.tier, 1, '4GB RTX 3050 must classify as Tier 1');
    assert.equal(pEntry4.modelAlias, 'qwen3-vl:2b', '4GB RTX should pick Qwen3-VL 2B when available');
    assert.ok(pEntry4.estimatedVramMB <= pEntry4.usableVramMB, 'Tier 1 estimated VRAM must fit inside usable VRAM');

    const pMid6 = profiler.selectProfileForHardware({
      cpu: { model: 'i7', cores: 16 },
      ram: { totalMB: 16384, freeMB: 8500 },
      primaryGpu: { name: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU', vendor: 'nvidia', dedicated: true, cuda: true, totalVramMB: 6144, freeVramMB: 5300 },
      backends: { cudaDll: true, vulkanDll: false, cpuDll: true },
      installedModels: baseModels,
      battery: { onBattery: false }
    });
    assert.equal(pMid6.tier, 2, '6GB RTX 3050 must classify as Tier 2');
    assert.equal(pMid6.modelAlias, 'qwen3-vl:4b', '6GB RTX should pick Qwen3-VL 4B');

    const pHigh16 = profiler.selectProfileForHardware({
      cpu: { model: 'Ryzen 9', cores: 24 },
      ram: { totalMB: 32768, freeMB: 24000 },
      primaryGpu: { name: 'NVIDIA GeForce RTX 4080', vendor: 'nvidia', dedicated: true, cuda: true, totalVramMB: 16384, freeVramMB: 15200 },
      backends: { cudaDll: true, vulkanDll: true, cpuDll: true },
      installedModels: baseModels,
      battery: { onBattery: false }
    });
    assert.equal(pHigh16.tier, 4, '16GB RTX 4080 must classify as Tier 4');
    assert.equal(pHigh16.modelAlias, 'qwen3-vl:8b', '16GB RTX 4080 should unlock Qwen3-VL 8B');
    assert.equal(pHigh16.omniParserMode, 'cuda', '16GB RTX should run OmniParser on CUDA');

    // Fallback ladder test
    let stepDown = Object.assign({}, pMid6, { vulkanFallbackAvailable: true });
    const seenSteps = [];
    for (let k = 0; k < 8 && stepDown; k++) { seenSteps.push(stepDown.backend + ':' + stepDown.context + ':' + stepDown.offloadMmproj); stepDown = profiler.nextFallbackProfile(stepDown, 'OOM'); }
    assert.ok(seenSteps.some((s) => s.startsWith('cpu:')), 'Fallback ladder must safely degrade to CPU mode');

    // Calibration persistence + spillover retune test
    const calDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cal-'));
    let benchCalls = 0;
    const calRes = await profiler.runCalibration({
      userDataPath: calDir,
      minDurationMs: 0,
      execFn: async (f) => f === 'nvidia-smi' ? { ok: true, stdout: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU, 6144, 5300, 560.70' } : { ok: true, stdout: '' },
      liveBenchmarkFn: async () => {
        benchCalls++;
        if (benchCalls === 1) return { ok: true, tokensPerSec: 4.2, spilloverDetected: true };
        return { ok: true, tokensPerSec: 34.5, spilloverDetected: false };
      }
    });
    assert.equal(benchCalls, 2, 'Shared-RAM spillover during calibration must trigger auto-retune retry');
    assert.ok(calRes.benchmark && calRes.benchmark.retuned, 'Calibrated profile must record retuned status');
    assert.equal(profiler.loadProfile(calDir)?.tier, 2, 'Calibration must persist device-profile.json');
    try { fs.rmSync(calDir, { recursive: true, force: true }); } catch (_) {}

    // Windows Workflow Templates & Undo store E2E
    assert.equal(matchWorkflow('change to light theme')?.id, 'set_theme');
    assert.equal(matchWorkflow('set volume to 45%')?.params?.volume, 45);
    assert.equal(matchWorkflow('mute my mic')?.params?.flow, 'capture');
    assert.equal(matchWorkflow('fix my internet')?.id, 'network_repair');
    assert.equal(matchWorkflow('install vlc with winget')?.confirm, true);
    assert.equal(matchWorkflow('restart my computer')?.firm, true);

    const undoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-undo-'));
    const undoFile = path.join(undoDir, 'undo.json');
    const undoStore = createUndoStore(undoFile);
    const flauiCalls = [];
    const runner = createWorkflowRunner({
      flaui: {
        available: () => true,
        call: async (args) => { flauiCalls.push(args); return { ok: true, previous: 'dark', mode: args[1] }; }
      },
      undoStore
    });
    const rLight = await runner.runWorkflow(matchWorkflow('change to light theme'));
    assert.equal(rLight.ok, true);
    const rUndo = await runner.runWorkflow(matchWorkflow('undo that'));
    assert.equal(rUndo.ok, true);
    assert.deepEqual(flauiCalls, [['theme', 'light'], ['theme', 'dark']], 'Undo must reverse theme change back to dark');
    try { fs.rmSync(undoDir, { recursive: true, force: true }); } catch (_) {}

    // Live upgraded C# FlaUIReader sidecar & MCP schema exports
    const mcpTools = toolsMod.getMCPTools();
    const jsonSchema = toolsMod.buildLocalToolJsonSchema();
    assert.ok(Array.isArray(mcpTools) && mcpTools.every((t) => t.name && t.inputSchema), 'getMCPTools must export standard MCP tool schemas');
    assert.equal(jsonSchema.additionalProperties, false, 'buildLocalToolJsonSchema must constrain unknown top-level fields');
    const liveFlaui = createFlauiReader();
    if (liveFlaui.available()) {
      const gpuOut = await liveFlaui.call(['gpu']);
      const themeOut = await liveFlaui.call(['theme', 'get']);
      const audioOut = await liveFlaui.call(['audio', 'get']);
      assert.equal(gpuOut?.ok, true, 'Live C# FlaUI sidecar gpu command must return ok: true');
      assert.equal(themeOut?.ok, true, 'Live C# FlaUI sidecar theme get command must return ok: true');
      assert.equal(audioOut?.ok, true, 'Live C# FlaUI sidecar audio get command must return ok: true');
    }
    console.log("Phase 4m (Cross-PC 15s Optimizer, Fallback Ladder, Windows Workflows + Undo, MCP & C# Sidecar) passed.");
  }

  // Phase 4n: Model Manager, Optimizer Controller, Persistent FlaUI Pipe, Expanded Workflows + Undo, JSON Grammar Schema + Retry
  {
    const http = require("http");
    const EventEmitter = require("events");
    const modelManager = require("../src/optimizer/model-manager");
    const { createOptimizerController } = require("../src/optimizer/optimizer-controller");
    const { createUndoStore } = require("../companion/src/workflows/undo-store");
    const { matchWorkflow, createWorkflowRunner } = require("../companion/src/workflows/windows-templates");
    const { createFlauiReader } = require("../companion/src/integrations/flaui-reader");
    const { streamOpenAI } = require("../companion/src/llm");

    // 1. Model Manager: HF tree resolution + tier installation
    const treeCalls = [];
    const mockGetJson = async (url) => {
      treeCalls.push(url);
      if (url.includes("Qwen/Qwen3-VL-2B-Instruct-GGUF")) {
        return [{ path: "Qwen3-VL-2B-Instruct-Q4_K_M.gguf" }, { path: "mmproj-Qwen3-VL-2B-Instruct-F16.gguf" }];
      }
      if (url.includes("Qwen/Qwen3-VL-8B-Instruct-GGUF")) {
        throw new Error("simulated primary mirror error");
      }
      if (url.includes("unsloth/Qwen3-VL-8B-Instruct-GGUF")) {
        return [{ path: "Qwen3-VL-8B-Instruct-Q4_K_M.gguf" }, { path: "mmproj-F16.gguf" }];
      }
      if (url.includes("api.github.com/repos/ggml-org/llama.cpp")) {
        return { tag_name: "b5000", assets: [{ name: "llama-b5000-bin-win-vulkan-x64.zip", browser_download_url: "https://example.invalid/vulkan.zip" }] };
      }
      throw new Error("Unexpected URL: " + url);
    };
    const r2b = await modelManager.resolveModelFilesFromHub("qwen3-vl:2b", { getJson: mockGetJson });
    assert.equal(r2b.repo, "Qwen/Qwen3-VL-2B-Instruct-GGUF");
    assert.ok(r2b.modelUrl.endsWith("/Qwen3-VL-2B-Instruct-Q4_K_M.gguf"));
    assert.ok(r2b.mmprojUrl.endsWith("/mmproj-Qwen3-VL-2B-Instruct-F16.gguf"));

    const r8b = await modelManager.resolveModelFilesFromHub("qwen3-vl:8b", { getJson: mockGetJson });
    assert.equal(r8b.repo, "unsloth/Qwen3-VL-8B-Instruct-GGUF", "Must fall back to unsloth mirror if Qwen repo fails");

    const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-mm-"));
    const dlUrls = [];
    const instRes = await modelManager.installModelTier("qwen3-vl:2b", {
      targetDir: dlDir,
      getJson: mockGetJson,
      downloader: async (url, dest, { onProgress }) => {
        dlUrls.push(url);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, "gguf-stub", "utf8");
        onProgress({ gotBytes: 9, totalBytes: 9, pct: 100 });
        return { ok: true, path: dest, bytes: 9 };
      }
    });
    assert.equal(instRes.ok, true);
    assert.equal(dlUrls.length, 2, "Must download both GGUF weights and mmproj projector");
    assert.ok(fs.existsSync(instRes.modelPath) && fs.existsSync(instRes.mmprojPath));
    // Re-running skips already-present files
    const instAgain = await modelManager.installModelTier("qwen3-vl:2b", {
      targetDir: dlDir,
      getJson: mockGetJson,
      downloader: async () => { throw new Error("Should not re-download existing files"); }
    });
    assert.equal(instAgain.ok, true);
    try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch (_) {}

    // 2. Optimizer Controller: power events & profile application
    const optDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-optctl-"));
    const optEvents = [];
    const fakePower = new EventEmitter();
    let storedProfile = { tier: 2, tierName: "Mid-Low RTX (6GB)", backend: "cuda", context: 16384, kvType: "q8_0", onBattery: false, idleUnloadMs: 0, whisperThreads: 4, captureMaxWidth: 1280, omniParserMode: "cpu-lazy" };
    const fakeLlama = {
      setDeviceProfile: (p) => { storedProfile = p; },
      getDeviceProfile: () => storedProfile,
      findModelFiles: () => null,
      getStatus: async () => ({ ready: true })
    };
    const optCtrl = createOptimizerController({
      userData: optDir,
      resourcesPath: optDir,
      screen: { getAllDisplays: () => [{ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1 }] },
      powerMonitor: fakePower,
      store: { getSettings: () => ({ enabledProviders: { local: false } }) },
      llamaServer: fakeLlama,
      send: (ch, val) => optEvents.push({ ch, val })
    });
    optCtrl.applyProfile(storedProfile);
    optCtrl.wirePowerEvents();
    fakePower.emit("on-battery");
    assert.equal(storedProfile.onBattery, true, "on-battery must flip profile to battery mode");
    assert.equal(storedProfile.idleUnloadMs, 240000, "on-battery must enable 4m idle unload");
    fakePower.emit("on-ac");
    assert.equal(storedProfile.onBattery, false, "on-ac must restore AC power state");
    assert.ok(optEvents.some((e) => e.ch === "home:optimizer"), "Power events must push home:optimizer updates");
    try { fs.rmSync(optDir, { recursive: true, force: true }); } catch (_) {}

    // 3. Persistent C# FlaUI Pipe + Audio Device List & Task Scheduler COM
    const pipeFlaui = createFlauiReader();
    if (pipeFlaui.available()) {
      const [gRes, adRes, scRes] = await Promise.all([
        pipeFlaui.request({ op: "gpu" }),
        pipeFlaui.request({ op: "audio-devices", action: "list", flow: "render" }),
        pipeFlaui.request({ op: "schedule", action: "list" })
      ]);
      assert.equal(gRes?.ok, true, "Persistent FlaUI pipe gpu call must succeed with reqId correlation");
      assert.equal(adRes?.ok, true, "Persistent FlaUI audio-devices list must succeed");
      assert.ok(Array.isArray(adRes.devices), "audio-devices list must return device array");
      assert.equal(scRes?.ok, true, "Persistent FlaUI schedule list must succeed");
      assert.equal(await pipeFlaui.act(0, { action: "invoke" }), null, "Invalid hwnd act must return null");
      pipeFlaui.close();
    }

    // 4. Expanded Windows Workflows + Batch Rename Undo + Home Sandboxing
    assert.equal(matchWorkflow("list audio devices")?.id, "audio_switch");
    assert.equal(matchWorkflow("switch audio to headphones")?.params?.flow, "render");
    assert.equal(matchWorkflow("switch microphone to headset")?.params?.flow, "capture");
    assert.equal(matchWorkflow("extend display")?.params?.mode, "extend");
    assert.equal(matchWorkflow("duplicate screen")?.params?.mode, "clone");
    assert.equal(matchWorkflow("second screen only")?.params?.mode, "external");
    assert.equal(matchWorkflow("pc screen only")?.params?.mode, "internal");
    assert.equal(matchWorkflow("list scheduled tasks")?.params?.action, "list");
    assert.equal(matchWorkflow('schedule daily task Backup at 08:30 to run "C:\\Windows\\notepad.exe"')?.confirm, true);
    assert.equal(matchWorkflow("delete scheduled task Backup")?.params?.action, "delete");
    assert.equal(matchWorkflow("create a system restore point")?.firm, true);
    assert.equal(matchWorkflow("read pdf Documents/sample.pdf")?.id, "read_pdf");

    const wfHome = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-wfhome-"));
    const renameDir = path.join(wfHome, "docs");
    fs.mkdirSync(renameDir, { recursive: true });
    fs.writeFileSync(path.join(renameDir, "foo_1.txt"), "a");
    fs.writeFileSync(path.join(renameDir, "foo_2.txt"), "b");
    const samplePdf = path.join(wfHome, "docs", "test.pdf");
    fs.writeFileSync(samplePdf, "%PDF-1.4 stub");
    const execCalls = [];
    const reqCalls = [];
    const wfUndo = createUndoStore(path.join(wfHome, "undo.json"));
    const wfRunner = createWorkflowRunner({
      homedir: wfHome,
      undoStore: wfUndo,
      execFn: async (f, a) => { execCalls.push([f, a]); return { ok: true, stdout: "", stderr: "" }; },
      pdfParseFn: async () => ({ text: "Quarterly financial summary", numpages: 2 }),
      flaui: {
        available: () => true,
        request: async (op) => {
          reqCalls.push(op);
          if (op.op === "audio-devices" && op.action === "switch") {
            return { ok: true, flow: op.flow, previousId: "prev-id", previousName: "Speakers", currentId: "next-id", currentName: op.target };
          }
          return { ok: true };
        }
      }
    });

    const swAudio = await wfRunner.runWorkflow(matchWorkflow("switch audio to headphones"));
    assert.equal(swAudio.ok, true);
    const swUndo = await wfRunner.runWorkflow(matchWorkflow("undo that"));
    assert.equal(swUndo.ok, true);
    assert.equal(reqCalls[1]?.target, "prev-id", "Audio switch undo must restore previous audio endpoint ID");

    const dispRes = await wfRunner.runWorkflow(matchWorkflow("extend display"));
    assert.equal(dispRes.ok, true);
    assert.deepEqual(execCalls[0], ["DisplaySwitch.exe", ["/extend"]], "Display mode must invoke DisplaySwitch.exe");

    const renRes = await wfRunner.runWorkflow(matchWorkflow("batch rename files in docs from foo to bar"));
    assert.equal(renRes.ok, true);
    assert.ok(fs.existsSync(path.join(renameDir, "bar_1.txt")) && !fs.existsSync(path.join(renameDir, "foo_1.txt")));
    const renUndo = await wfRunner.runWorkflow(matchWorkflow("undo that"));
    assert.equal(renUndo.ok, true);
    assert.ok(fs.existsSync(path.join(renameDir, "foo_1.txt")) && fs.existsSync(path.join(renameDir, "foo_2.txt")), "Batch rename undo must restore original filenames");

    const outsideRename = await wfRunner.runWorkflow(matchWorkflow("batch rename files in ../Windows from a to b"));
    assert.equal(outsideRename.ok, false, "Batch rename outside homedir must be blocked");

    const pdfOk = await wfRunner.runWorkflow(matchWorkflow("read pdf docs/test.pdf"));
    assert.equal(pdfOk.ok, true);
    assert.ok(pdfOk.message.includes("Quarterly financial summary"), "read_pdf must return extracted text preview");
    const pdfBlocked = await wfRunner.runWorkflow(matchWorkflow("read pdf ../../secret.pdf"));
    assert.equal(pdfBlocked.ok, false, "read_pdf must block path traversal outside homedir");
    try { fs.rmSync(wfHome, { recursive: true, force: true }); } catch (_) {}

    // 5. JSON Grammar Structured Tool Parsing + AgentStream Suppression + streamOpenAI HTTP 400 Retry
    const jsonParsed = handsReply.parseTags('{"think":"Select Search box","action":"click","args":{"element_id":14,"button":"double"}}');
    assert.equal(jsonParsed.think, "Select Search box");
    assert.equal(jsonParsed.actions.length, 1);
    assert.equal(jsonParsed.actions[0].name, "click");
    assert.equal(jsonParsed.actions[0].args.id, 14);
    assert.equal(jsonParsed.actions[0].args.double, true);

    const fencedFinish = handsReply.parseTags('```json\n{"action":"finish","args":{"summary":"All clear","verified":true}}\n```');
    assert.equal(fencedFinish.done, true);
    assert.equal(fencedFinish.finishSummary, "All clear");
    assert.equal(fencedFinish.verified, true);

    const jsonStream = new handsReply.AgentStream();
    const spokenJson = [];
    for (const tok of ['{"', 'think":"step",', '"action":"click",', '"args":{"element_id":1}}']) {
      spokenJson.push(...jsonStream.feed(tok));
    }
    spokenJson.push(...jsonStream.end());
    assert.equal(spokenJson.length, 0, "AgentStream must never speak raw JSON schema tokens");

    const seenPayloads = [];
    const mockServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d.toString("utf8"); });
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        seenPayloads.push(parsed);
        if (seenPayloads.length === 1) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "response_format json_schema rejected" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write('data: {"id":"1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"{\\"action\\":\\"wait\\",\\"args\\":{\\"seconds\\":1}}"},"finish_reason":null}]}\n\n');
        res.write('data: {"id":"1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n');
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    try {
      const port = mockServer.address().port;
      const streamedRes = await streamOpenAI({
        apiKey: "test-key",
        model: "qwen3-vl:4b",
        baseURL: `http://127.0.0.1:${port}/v1`,
        system: "sys",
        turns: [{ role: "user", text: "go" }],
        maxTokens: 64,
        jsonSchema: tools.buildLocalToolJsonSchema()
      });
      assert.equal(seenPayloads.length, 2, "streamOpenAI must retry once when response_format returns HTTP 400");
      assert.equal(seenPayloads[0].response_format?.type, "json_schema");
      assert.equal(seenPayloads[1].response_format, undefined, "Retry payload must omit response_format");
      const streamedText = typeof streamedRes === "string" ? streamedRes : streamedRes.text;
      assert.equal(handsReply.parseTags(streamedText).actions[0]?.name, "wait");
    } finally {
      try { if (typeof mockServer.closeAllConnections === "function") mockServer.closeAllConnections(); } catch (_) {}
      mockServer.close();
    }

    console.log("Phase 4n (Model Manager, Optimizer Controller, Persistent Pipe, Workflows + Undo, JSON Schema Fallback) passed.");
  }

  // Phase 4o: Voice/UI Calibration Probes, UI-TARS Parsing, Remaining Workflows + Tidy Undo, Native Bridge, CDP AX Tree, Modular Exports & Electron 33 Runtime
  {
    const http = require("http");
    const crypto = require("crypto");
    const EventEmitter = require("events");
    const modelManager = require("../src/optimizer/model-manager");
    const { createOptimizerController } = require("../src/optimizer/optimizer-controller");
    const { createUndoStore } = require("../companion/src/workflows/undo-store");
    const { PLAYBOOK_SPECS, matchWorkflow, createWorkflowRunner } = require("../companion/src/workflows/windows-templates");
    const { createNativeBridge } = require("../companion/src/integrations/native-bridge");
    const { createProbe } = require("../companion/src/win/probe");
    const { observeBrowser, actBrowserControl } = require("../companion/src/hands/browser-cdp");
    const { createFileSearch } = require("../companion/src/tools/desktop-helpers");
    const { dispatchToolCall } = require("../companion/src/tools/mcp-adapter");
    const { dataDirFromArgv } = require("../src/core/instance-manager");

    // 1. UI-TARS HF resolution (middle .mmproj- filename) & optimizer voice/UI probe execution
    const tarsFiles = await modelManager.resolveModelFilesFromHub("ui-tars:7b", {
      getJson: async () => [{ path: "UI-TARS-1.5-7B-Q4_K_M.gguf" }, { path: "UI-TARS-1.5-7B.mmproj-f16.gguf" }]
    });
    assert.equal(tarsFiles.modelFile, "UI-TARS-1.5-7B-Q4_K_M.gguf");
    assert.equal(tarsFiles.mmprojFile, "UI-TARS-1.5-7B.mmproj-f16.gguf", "Must match middle .mmproj- filename");

    const calProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-opt4o-"));
    const calCtrl = createOptimizerController({
      userData: calProbeDir,
      resourcesPath: path.resolve(__dirname, "../resources"),
      screen: {
        getAllDisplays: () => [{ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1.25 }],
        getPrimaryDisplay: () => ({ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1.25 })
      },
      powerMonitor: new EventEmitter(),
      store: { getSettings: () => ({ enabledProviders: { local: false } }) },
      llamaServer: { setDeviceProfile: () => {}, getDeviceProfile: () => null, findModelFiles: () => null, getStatus: async () => ({ ready: false }) },
      send: () => {}
    });
    const probeState = await calCtrl.calibrate("unit-4o", 0);
    assert.ok(probeState.profile?.voiceStats, "Calibration must record voice & ONNX embedding subsystem telemetry");
    assert.ok(probeState.profile?.uiStats && probeState.profile.uiStats.primaryScaleFactor === 1.25, "Calibration must record UI/DPI probe telemetry");
    try { fs.rmSync(calProbeDir, { recursive: true, force: true }); } catch (_) {}

    // 2. Remaining Playbook Registry + Workflows (Night Light, Brightness, WiFi, Snap, DOCX, Tidy + Undo)
    assert.ok(Array.isArray(PLAYBOOK_SPECS) && PLAYBOOK_SPECS.length >= 25, "Declarative PLAYBOOK_SPECS must cover full Windows suite");
    assert.equal(matchWorkflow("turn on night light")?.id, "night_light");
    assert.equal(matchWorkflow("open night light settings")?.id, "open_night_light");
    assert.equal(matchWorkflow("set brightness to 70%")?.params?.level, 70);
    assert.equal(matchWorkflow("apply coding workspace layout")?.params?.layout, "coding");
    assert.equal(matchWorkflow("coding workspace layout")?.params?.layout, "coding");
    assert.equal(matchWorkflow("list saved wifi profiles")?.id, "wifi_profile");
    assert.equal(matchWorkflow("read docx Documents/report.docx")?.id, "read_docx");
    assert.equal(matchWorkflow("tidy downloads")?.id, "tidy_folder");
    assert.equal(matchWorkflow("close unresponsive apps")?.confirm, true);
    assert.equal(matchWorkflow("send notification Build complete")?.id, "toast_notify");

    const tidyHome = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-tidy-"));
    const dlSub = path.join(tidyHome, "Downloads");
    fs.mkdirSync(dlSub, { recursive: true });
    fs.writeFileSync(path.join(dlSub, "photo.png"), "png");
    fs.writeFileSync(path.join(dlSub, "notes.pdf"), "pdf");
    fs.writeFileSync(path.join(dlSub, "archive.zip"), "zip");
    fs.writeFileSync(path.join(dlSub, "app.js"), "js");
    fs.writeFileSync(path.join(dlSub, "spec.docx"), "docx");
    const snapCalls = [];
    const cmdCalls = [];
    const tidyRunner = createWorkflowRunner({
      homedir: tidyHome,
      undoStore: createUndoStore(path.join(tidyHome, "undo.json")),
      execFn: async (f, a) => { cmdCalls.push([f, a]); return { ok: true, stdout: "All User Profile : HomeWiFi\n", stderr: "" }; },
      mammothFn: { extractRawText: async () => ({ value: "DOCX Project Roadmap" }) },
      flaui: {
        available: () => true,
        request: async (op) => { snapCalls.push(op); return { ok: true, count: 2 }; }
      }
    });
    const tidyRes = await tidyRunner.runWorkflow(matchWorkflow("tidy Downloads"));
    assert.equal(tidyRes.ok, true);
    assert.ok(fs.existsSync(path.join(dlSub, "Images", "photo.png")) && fs.existsSync(path.join(dlSub, "Code", "app.js")));
    const tidyUndo = await tidyRunner.runWorkflow(matchWorkflow("undo that"));
    assert.equal(tidyUndo.ok, true);
    assert.ok(fs.existsSync(path.join(dlSub, "photo.png")) && fs.existsSync(path.join(dlSub, "app.js")), "Tidy undo must restore every file back cleanly");
    const rootTidy = await tidyRunner.runWorkflow(matchWorkflow("tidy ~"));
    assert.equal(rootTidy.ok, false, "Tidy must refuse organizing root homedir directly");

    const docxOk = await tidyRunner.runWorkflow(matchWorkflow("read docx Downloads/spec.docx"));
    assert.ok(docxOk.ok && docxOk.message.includes("DOCX Project Roadmap"), "read_docx must extract text safely");
    const docxBlocked = await tidyRunner.runWorkflow(matchWorkflow("read docx ../secret.docx"));
    assert.equal(docxBlocked.ok, false, "read_docx must block path traversal");

    const snapOk = await tidyRunner.runWorkflow(matchWorkflow("apply coding layout"));
    assert.ok(snapOk.ok && snapCalls[0]?.op === "win.snap" && snapCalls[0]?.layout === "coding");
    const wifiOk = await tidyRunner.runWorkflow(matchWorkflow("list saved wifi"));
    assert.ok(wifiOk.ok && wifiOk.message.includes("HomeWiFi"));
    try { fs.rmSync(tidyHome, { recursive: true, force: true }); } catch (_) {}

    // 3. UI-TARS Coordinate Parser + AgentStream Mute + Native Bridge ReadOnly Isolation
    const tarsClick = handsReply.parseTags("Thought: Double click icon\nAction: left_double(start_box='(450,250)')");
    assert.equal(tarsClick.think, "Double click icon");
    assert.equal(tarsClick.actions[0]?.name, "click");
    assert.equal(tarsClick.actions[0]?.args?.double, true);
    assert.equal(tarsClick.actions[0]?.args?.x, 0.45);
    assert.equal(tarsClick.actions[0]?.args?.y, 0.25);
    const tarsDone = handsReply.parseTags("Thought: Done\nAction: finished(content='Task completed')");
    assert.equal(tarsDone.done, true);
    const tarsStream = new handsReply.AgentStream();
    assert.equal(tarsStream.feed("Thought: check\nAction: click(start_box='(10,10)')").length + tarsStream.end().length, 0, "UI-TARS markup must not be spoken aloud");

    const roView = createNativeBridge({ env: { NEXUS_FLAUI_HELPER: "C:\\nonexistent.exe" } }).readOnlyView();
    assert.equal(roView.inputClick, undefined, "Probe readOnlyView must NEVER expose inputClick");
    assert.equal(roView.inputText, undefined, "Probe readOnlyView must NEVER expose inputText");
    const fastProbe = createProbe({
      nativeReadOnly: {
        available: () => true,
        fg: async () => ({ ok: true, hwnd: 123, process: "notepad", title: "Notes" }),
        winList: async () => ({ ok: true, windows: [{ hwnd: 123, process: "notepad" }] })
      }
    });
    const fastFg = await fastProbe.request("fg");
    assert.equal(fastFg.process, "notepad", "probe must serve fg via readOnly native view before PS warmup");

    // 4. CDP Accessibility.getFullAXTree + DOM.resolveNode click & password guard
    const cdpSockets = new Set();
    let axCalled = false;
    let resolveCalled = false;
    const cdpServer = http.createServer((req, res) => {
      if (req.url === "/json/list") {
        const port = cdpServer.address().port;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify([{ type: "page", title: "Test Portal", url: "http://127.0.0.1/portal", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/page/1` }]));
        return;
      }
      res.writeHead(404); res.end();
    });
    const sendWsFrame = (sock, str) => {
      const payload = Buffer.from(str, "utf8");
      const hdr = payload.length < 126
        ? Buffer.from([0x81, payload.length])
        : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
      sock.write(Buffer.concat([hdr, payload]));
    };
    cdpServer.on("upgrade", (req, socket) => {
      cdpSockets.add(socket);
      socket.on("close", () => cdpSockets.delete(socket));
      const accept = crypto.createHash("sha1").update(String(req.headers["sec-websocket-key"] || "") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      let buf = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let offset = 2;
          if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); offset = 4; }
          if (buf.length < offset + (masked ? 4 : 0) + len) break;
          const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
          offset += masked ? 4 : 0;
          const data = Buffer.from(buf.subarray(offset, offset + len));
          if (maskKey) for (let i = 0; i < data.length; i++) data[i] ^= maskKey[i & 3];
          buf = buf.subarray(offset + len);
          if (data.length === 0) continue;
          const msg = JSON.parse(data.toString("utf8"));
          if (msg.method === "Runtime.evaluate") {
            sendWsFrame(socket, JSON.stringify({ id: msg.id, result: { result: { value: { title: "Test Portal", text: "Welcome", controls: [{ id: 1, role: "button", name: "Continue", box: [0.1, 0.1, 0.1, 0.05] }] } } } }));
          } else if (msg.method === "Accessibility.enable") {
            sendWsFrame(socket, JSON.stringify({ id: msg.id, result: {} }));
          } else if (msg.method === "Accessibility.getFullAXTree") {
            axCalled = true;
            sendWsFrame(socket, JSON.stringify({ id: msg.id, result: { nodes: [
              { nodeId: "10", role: { value: "button" }, name: { value: "AX Submit" }, backendDOMNodeId: 777 },
              { nodeId: "11", role: { value: "textbox" }, name: { value: "User Password" }, backendDOMNodeId: 888 }
            ] } }));
          } else if (msg.method === "DOM.resolveNode") {
            resolveCalled = true;
            sendWsFrame(socket, JSON.stringify({ id: msg.id, result: { object: { objectId: "obj-777" } } }));
          } else if (msg.method === "Runtime.callFunctionOn") {
            sendWsFrame(socket, JSON.stringify({ id: msg.id, result: { result: { value: { ok: true, label: "AX Submit" } } } }));
          }
        }
      });
    });
    await new Promise((resolve) => cdpServer.listen(0, "127.0.0.1", resolve));
    try {
      const cdpUrl = `http://127.0.0.1:${cdpServer.address().port}`;
      const obs = await observeBrowser(cdpUrl, { activeTitle: "Test Portal" });
      assert.ok(axCalled && obs.ok, "observeBrowser must query CDP Accessibility.getFullAXTree");
      const axBtn = obs.tabs[0].controls.find((c) => c.ref === "ax-777");
      assert.ok(axBtn && axBtn.name === "AX Submit", "AX Tree interactive node must merge into controls");
      assert.equal(obs.tabs[0].controls.some((c) => /password/i.test(c.name)), false, "AX Tree must filter password fields");
      const actAx = await actBrowserControl(cdpUrl, { activeTitle: "Test Portal", action: "click", controlId: "ax-777" });
      assert.ok(resolveCalled && actAx.ok && actAx.label === "AX Submit", "actBrowserControl must resolve backendDOMNodeId for ax-* refs");
    } finally {
      for (const s of cdpSockets) { try { s.destroy(); } catch (_) {} }
      try { if (typeof cdpServer.closeAllConnections === "function") cdpServer.closeAllConnections(); } catch (_) {}
      cdpServer.close();
    }

    // 5. Modular Exports & Electron 33 Package Verification
    assert.equal(typeof createFileSearch, "function");
    assert.equal(dataDirFromArgv(["node", "app", "--data-dir=C:\\tmp\\nx"]), "C:\\tmp\\nx");
    const fakeActRes = await dispatchToolCall({ name: "wait", args: { seconds: 1 } }, { run: async (n, a) => ({ ok: true, report: n + ":" + a.seconds }) });
    assert.equal(fakeActRes.report, "wait:1", "MCP adapter dispatchToolCall must route normalized action");
    const rootPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8"));
    const elVer = String(rootPkg.devDependencies?.electron || "");
    const elMajor = parseInt(elVer.replace(/^\D+/, ""), 10);
    assert.ok(elMajor >= 33, "package.json Electron devDependency must be >= 33 (got " + elVer + ")");
    assert.ok(rootPkg.build && rootPkg.build.win && fs.existsSync(path.resolve(__dirname, "elevated-run.ps1")), "NSIS/portable build config and UAC helper must exist");

    console.log("Phase 4o (Subsystem Probes, Full Workflows + Tidy Undo, UI-TARS, CDP AXTree, Modular Core & Electron 33) passed.");
  }

  const res = await autodream.autoDream({ memory: sampleMemory, chats: sampleChats, profilePath: tmpProfile, log: console.log });
  assert.ok(res.ok, "autoDream should return ok: true");
  assert.ok(fs.existsSync(tmpProfile), "profile.md must exist on disk");
  const loaded = autodream.loadDistilledProfile(tmpProfile);
  assert.ok(loaded.includes("Prasanth"), "Profile must contain user name");
  assert.ok(loaded.includes("Light Theme"), "Profile must contain synthesized theme preference");
  assert.ok(loaded.includes("WhatsApp"), "Profile must contain frequently used app");
  assert.ok(loaded.includes("Frequent Contacts"), "Profile must extract frequent contacts dynamically");
  console.log("Phase 5 assertions passed.");
  try { fs.unlinkSync(tmpProfile); } catch (_) {}

  // Phase 4p: End-to-End 8-Stage Upgrades (Imported Catalogs, Semantic Router, Chrome Extension Bridge, Office CodeAct, Working Memory, Decomposer, AppLearner, Model Profiles)
  {
    const os = require("os");
    const { findMatchingLocalFiles } = require("../companion/src/workflows/explorer-workflows");
    const { createBrowserExtensionBridge } = require("../companion/src/hands/browser-ext-bridge");
    const { observeBrowser, actBrowserControl } = require("../companion/src/hands/browser-cdp");
    const { createExcelWorkbook, summarizeExcelWorkbook } = require("../companion/src/workflows/office-codeact");
    const { createWorkingMemory } = require("../companion/src/workflows/working-memory");
    const { runCompoundPlan } = require("../companion/src/workflows/task-decomposer");
    const { createAppLearner } = require("../companion/src/workflows/app-learner");
    const { formatPlaybookHint } = require("../companion/src/workflows/app-playbooks");
    const { getModelProfiles } = require("../src/providers/model-profiles");
    const { createWorkflowRouter } = require("../companion/src/app/router");
    const { cleanVoiceTranscript } = require("../companion/src/app/voice-loop");
    const { createCaptureCoordinator } = require("../companion/src/app/capture-coordinator");
    const { matchWorkflow, createWorkflowRunner } = require("../companion/src/workflows/windows-templates");

    // 1. Imported Stage 1 Catalogs
    const winApps = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../companion/src/workflows/imported/winutil-apps.json"), "utf8"));
    const winUris = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../companion/src/workflows/imported/ms-settings-uris.json"), "utf8"));
    const appShortcuts = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../companion/src/workflows/imported/app-shortcuts.json"), "utf8"));
    assert.ok(Array.isArray(winApps.apps) && winApps.apps.length >= 150, "winutil-apps catalog must contain >=150 normalized WinGet apps");
    assert.ok(Array.isArray(winUris.uris) && winUris.uris.length >= 40, "ms-settings-uris catalog must contain >=40 URIs");
    assert.ok(Object.keys(appShortcuts.apps || {}).length >= 20, "app-shortcuts must index >=20 Windows apps");

    // 2. Semantic Router + Whisper Slip + Strict PDF vs DOCX
    assert.equal(cleanVoiceTranscript("Change to Light Team"), "Change to Light theme");
    assert.equal(matchWorkflow("change to light team")?.params?.mode, "light");
    assert.equal(matchWorkflow("check cpu and gpu status")?.id, "hardware_status");
    assert.equal(matchWorkflow("install vlc")?.params?.query, "VideoLAN.VLC");

    const pTmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-4p-"));
    const pDl = path.join(pTmp, "Downloads");
    fs.mkdirSync(pDl, { recursive: true });
    fs.writeFileSync(path.join(pDl, "Prasanth_M_Resume.docx"), "doc");
    fs.writeFileSync(path.join(pDl, "Prasanth_B_Tech_Resume.pdf"), "pdf");
    const pdfHits = findMatchingLocalFiles({ query: "prasanth resume", extList: [".pdf"], folder: pDl, homedir: pTmp });
    assert.equal(pdfHits.length, 1);
    assert.equal(pdfHits[0].name, "Prasanth_B_Tech_Resume.pdf");

    const wm = createWorkingMemory();
    const runner4p = createWorkflowRunner({ homedir: pTmp, workingMemory: wm });
    const semReady = await runner4p.initSemantic();
    assert.ok(semReady, "Offline all-MiniLM-L6-v2 semantic router must initialize locally");
    const semMatch = await runner4p.matchWorkflowAsync("could you switch windows to a darker look please");
    assert.equal(semMatch?.id, "set_theme");
    assert.equal(semMatch?.params?.mode, "dark");

    // 3. Compound Multi-Step Plan + Working Memory Pronoun Binding + Office CodeAct
    const compRes = await runCompoundPlan({
      rawText: "create an excel spreadsheet named OpsMetrics and summarize it",
      matchWorkflowAsync: runner4p.matchWorkflowAsync,
      runWorkflow: runner4p.runWorkflow,
      workingMemory: wm
    });
    assert.ok(compRes && compRes.ok && compRes.steps === 2, "Compound excel create + summarize must pass");
    assert.ok(wm.resolveCommand("convert it to pdf").includes("OpsMetrics.xlsx"), "WorkingMemory must resolve 'it' to OpsMetrics.xlsx");
    const summary4p = await summarizeExcelWorkbook(path.join(pTmp, "Documents", "OpsMetrics.xlsx"));
    assert.ok(summary4p.includes("=SUM("), "Generated workbook must preserve Excel SUM formula");

    // 4. Chrome MV3 Extension WebSocket Bridge + dom_select + dom_scroll
    const pairingKey = require('crypto').randomBytes(32).toString('hex');
    const origin = 'chrome-extension://eangopmkdbieglnilnomgagopmjcackk';
    const extBridge = createBrowserExtensionBridge({ ports: [41955], pairingKey });
    const bPort = await extBridge.start();
    assert.equal(bPort, 41955);
    const WS = require('ws');
    const url = 'ws://127.0.0.1:' + bPort;
    const denied = new WS(url, {origin:'https://example.invalid'});
    await new Promise(resolve => denied.once('error', resolve));
    assert.equal(extBridge.isConnected(), false);
    const unpaired = new WS(url, {origin});
    unpaired.on('open', () => unpaired.send(JSON.stringify({hello:'nexus-chrome-ext'})));
    await new Promise(resolve => unpaired.once('close', resolve));
    assert.equal(extBridge.isConnected(), false);
    const mockExtSock = new WS(url,{origin});
    const client = require('crypto').randomBytes(32).toString('hex');
    const ready = new Promise((resolve,reject) => {
      mockExtSock.on('error',reject);
      mockExtSock.on('open',()=>mockExtSock.send(JSON.stringify({client})));
      mockExtSock.on('message', raw => {
        const req = JSON.parse(raw);
        if (req.challenge) {
          const proof = role => require('crypto').createHmac('sha256',Buffer.from(pairingKey,'hex')).update([role,client,req.challenge,origin].join('|')).digest('hex');
          assert.equal(req.proof,proof('server'));
          mockExtSock.send(JSON.stringify({proof:proof('client')}));
        } else if (req.ready) resolve();
        else {
          const value = req.op === 'page.read' ? {title:'Docs',text:'Hi',controls:[{id:1,role:'select',name:'Sort'}]} : {ok:true,label:'Newest'};
          mockExtSock.send(JSON.stringify({id:req.id,ok:true,tab:{id:1,title:'Docs',url:'https://example.com'},result:{result:{value},nodes:[]}}));
        }
      });
    });
    await ready;
    const capCoord = createCaptureCoordinator({ observeBrowser, getExtensionBridge: () => extBridge });
    const extObs = await capCoord.observeActiveBrowser("", { activeTitle: "Docs" });
    assert.ok(extObs.ok && extObs.viaExtension);
    const extSel = await actBrowserControl("", { extensionBridge: extBridge, action: "select", controlId: 1, text: "Newest" });
    assert.ok(extSel.ok && extSel.label === "Newest");
    mockExtSock.close();
    extBridge.close();

    // 5. HandsAgent Win+E launcher grace + double_click + AppPlaybooks + ModelProfiles
    const { HandsAgent } = require("../companion/src/hands/agent");
    const { createActions } = require("../companion/src/hands/actions");
    const handsReplyMod = require("../companion/src/hands/reply");
    assert.equal(handsReplyMod.parseTags('[DO:double_click {"x":0.2,"y":0.3}]').actions[0]?.name, "double_click");
    assert.ok(formatPlaybookHint("explorer.exe").includes("win+e"));
    assert.ok(getModelProfiles().some((m) => m.alias === "ui-tars:7b"));

    let fg4p = { hwnd: 10, process: "chrome", title: "Chrome" };
    let dblRan = false;
    const learner4p = createAppLearner({ userDataDir: pTmp });
    const acts4p = createActions({
      probe: { request: async () => fg4p },
      hands: {
        request: async (op, args) => {
          if (op === "keys.press") fg4p = { hwnd: 20, process: "explorer", title: "Home - File Explorer" };
          if (op === "mouse.click" && args.double) dblRan = true;
          return { ok: true, window: fg4p.title };
        }
      },
      sleep: async () => {}
    });
    let st4p = 0;
    const rep4p = ['[DO:press_keys {"keys":"win+e"}]', '[DO:double_click {"x":0.16,"y":0.42}]', '[DO:finish {"summary":"Opened","verified":true}]'];
    const ag4p = new HandsAgent({
      read: async () => ({ fg: fg4p, cap: { width: 1280, height: 720, pxWidth: 1920, pxHeight: 1080, dataUrl: "data:image/jpeg;base64,AA==" }, elements: [{ id: 1, name: "Prasanth_B_Tech_Resume.pdf", type: "ListItem", box: [0.1, 0.4, 0.2, 0.03], rect: { x: 200, y: 400, w: 200, h: 30 } }] }),
      llm: () => ({ ready: true, provider: "openai", complete: async () => ({ text: rep4p[Math.min(st4p++, rep4p.length - 1)] }) }),
      actions: acts4p,
      consent: { preview: () => null, pending: { ask: async () => ({ answered: true, yes: true }) } },
      send: () => {},
      speak: () => {},
      memoryBlock: () => "",
      appLearner: learner4p,
      sleep: async () => {}
    });
    await ag4p.run("open resume", "typed");
    const deadline4p = Date.now() + 3000;
    while (ag4p.state !== "idle" && Date.now() < deadline4p) await new Promise((r) => setTimeout(r, 20));
    assert.equal(ag4p.last?.outcome, "ok");
    assert.ok(dblRan, "double_click action must execute via hands bridge");

    const wfRouter = createWorkflowRouter({ getWorkflowRunner: () => runner4p, workingMemory: wm });
    const rt = await wfRouter.tryRouteWorkflow("create an excel spreadsheet named Budget2", "typed");
    assert.ok(rt.handled);

    // 6. Stabilization & Final Wiring Verifications (audio master vs app, archive selection, window snaps, providers facade)
    const localEngine = require("../src/providers/local-engine");
    assert.equal(typeof localEngine.getStatusWithProfiles, "function", "src/providers/local-engine must expose getStatusWithProfiles");
    assert.equal(matchWorkflow("Mute the system audio")?.id, "audio_control");
    assert.equal(matchWorkflow("Set the system volume to 35%")?.id, "audio_control");
    assert.equal(matchWorkflow("Increase the system volume by 10%")?.params?.action, "delta");
    assert.equal(matchWorkflow("Set microphone volume to 70%")?.params?.flow, "capture");
    assert.equal(matchWorkflow("Compress the selected files into a ZIP archive")?.id, "explorer_selection_op");
    assert.equal(matchWorkflow("Empty the Recycle Bin")?.confirm, true);
    assert.equal(matchWorkflow("Minimize the active window")?.params?.layout, "minimize");
    assert.equal(matchWorkflow("Move the current window to the left half of the screen")?.params?.layout, "left");

    fs.rmSync(pTmp, { recursive: true, force: true });
    console.log("Phase 4p (8-Stage Upgrade: Catalogs, MiniLM Semantic Router, Extension Bridge, Office CodeAct, Working Memory, Win+E Grace) passed.");
  }

  // Phase 4q: Cross-layer Typing, WhatsApp Flow, UIA Collapse, Reflex Slots, & Transient Overlay Regression Suite
  console.log("=== Phase 4q: Cross-layer Typing & Stability Regressions ===");
  {
    const { createTaskContract } = require("../companion/src/hands/task-contract");
    const taskGuard = require("../companion/src/hands/task-guard");
    const { createActions, frontIs } = require("../companion/src/hands/actions");
    const { parseTags } = require("../companion/src/hands/reply");
    const promptMod = require("../companion/src/hands/prompt");
    const { HandsAgent } = require("../companion/src/hands/agent");
    const consent = require("../companion/src/hands/consent");
    const rules = require("../companion/src/reflex/rules");
    const reflexRouter = require("../companion/src/reflex/router");
    const { createExecutor } = require("../companion/src/reflex/executor");

    // 1. Communication "send <recipient> that ..." parsing & non-message "send" exclusion
    const waSend = createTaskContract("open whatsapp and send terrorrist that the ai is working properly");
    assert.equal(waSend.type, "communication");
    assert.equal(waSend.app, "WhatsApp");
    assert.equal(waSend.target?.value, "terrorrist");
    assert.equal(waSend.content, "the ai is working properly");
    assert.notEqual(createTaskContract("send notification Build complete").type, "communication");

    // 2. Document edit vs blank tab differentiation
    const docEdit = createTaskContract("open notepad and edit the second paragraph");
    assert.equal(docEdit.type, "document");
    assert.equal(docEdit.action, "edit_document");
    assert.equal(taskGuard.initialState(docEdit).phase, "edit_document");
    assert.ok(!/press ctrl\+n/i.test(taskGuard.guidance(docEdit, taskGuard.initialState(docEdit), { fg: { process: "notepad", title: "notes.txt - Notepad" } })));

    // OCR can suggest a location but cannot prove who is in the active chat.
    assert.equal(taskGuard.similar("terrorrist", "XTERRORISTÄ"), true, "similar() must match noisy OCR / 1-char typo");
    const waGuard0 = taskGuard.initialState(waSend);
    const chatOcr = { id: 207, type: "ocr_text", name: "XTERRORISTÄ", rect: { x: 120, y: 260, w: 140, h: 30 } };
    assert.equal(taskGuard.validateAction(waSend, waGuard0, { name: "click", args: { id: 207 } }, [], [chatOcr]).ok, false);
    const waGuard1 = taskGuard.advance(waSend, waGuard0, { name: "click", args: { id: 207 } }, { ok: true }, [], [chatOcr]);
    assert.equal(waGuard1.phase, "check_header", "Only fresh evidence can permit drafting");

    // 4. Unified frontIs() alias matching & type() target/bbox handling
    assert.equal(frontIs({ process: "whatsapp", title: "WhatsApp" }, { name: "WhatsApp", process: "whatsapp.root" }), true, "WhatsApp alias process mismatch must never block");
    assert.equal(frontIs({ process: "olk", title: "Inbox - Outlook" }, { name: "Outlook", process: "outlook" }), true, "New Outlook olk.exe must match Outlook target");
    const clickedPoints = [];
    const regActions = createActions({
      probe: { request: async (op) => op === "fg" ? { hwnd: 55, process: "whatsapp", title: "WhatsApp" } : { element: null } },
      hands: {
        request: async (op, p) => {
          if (op === "mouse.click") clickedPoints.push(p);
          return { ok: true, verified: null, how: "paste", submitted: Boolean(p && p.enter) };
        }
      },
      shell: { openExternal: async () => {} },
      selfPid: 9999
    });
    const bboxType = await regActions.run("type", { bounding_box: [0.3, 0.9, 0.7, 0.96], text: "hi", submit: true }, {
      fg: { hwnd: 55, process: "whatsapp", title: "WhatsApp" },
      target: { name: "WhatsApp", process: "whatsapp.root" },
      cap: { width: 1000, height: 1000, pxWidth: 1000, pxHeight: 1000 },
      elements: [{ id: 1, type: "Text", name: "Static Heading", rect: { x: 10, y: 10, w: 50, h: 20 } }]
    });
    assert.equal(bboxType.ok, true, "type() must support bounding_box center + WhatsApp process aliases");
    assert.deepEqual(clickedPoints[0], { x: 500, y: 930, button: "left" });

    // 5. Reply doubled verb repair & UI-TARS parens/finish support
    assert.equal(parseTags('[DO:clickclick {"id":7}]').actions[0]?.name, "click");
    assert.equal(parseTags('[DO:typetype {"text":"abc"}]').actions[0]?.name, "type");
    const tarsFn = parseTags("Action: finish(content='Completed (2 items)')");
    assert.equal(tarsFn.done, true);
    assert.equal(tarsFn.finishSummary, "Completed (2 items)");
    const tarsType = parseTags("Action: type(content='hello (world)')");
    assert.equal(tarsType.actions[0]?.args?.text, "hello (world)");

    // 6. Prompt busy UI ListItem retention & local compact trimming
    const busyEls = [
      ...Array.from({ length: 85 }, (_, i) => ({ id: i + 1, type: "Button", name: "Btn " + i, box: [0.05, 0.05, 0.05, 0.04] })),
      ...Array.from({ length: 20 }, (_, i) => ({ id: 86 + i, type: "ListItem", name: "Chat Row " + i, box: [0.1, 0.2, 0.2, 0.05] }))
    ];
    const ocr40 = Array.from({ length: 40 }, (_, i) => ({ id: 201 + i, name: "OCR " + i, box: [0.1, 0.1, 0.1, 0.03] }));
    const listTurn = promptMod.userTurn({ goal: "select chat", elements: busyEls, ocrElements: ocr40 });
    assert.ok(listTurn.includes("ListItem | \"Chat Row 0\""), "Busy desktop prompt must retain ListItem rows");
    const compactTurn = promptMod.userTurn({
      goal: "select chat",
      elements: busyEls,
      ocrElements: ocr40,
      compact: true
    });
    assert.ok(compactTurn.length < listTurn.length, "compact local prompt must stay strictly smaller than full prompt");

    // 7. Reflex rules, slotText, splitClauses, and executor hwnd/selfPid wiring
    assert.equal(rules.isTask("on whatsapp send terrorrist that hi"), true);
    assert.equal(rules.handsTakes("on whatsapp send terrorrist that hi", { hands: true }), true);
    const writeOnApp = rules.ruleAnswers("write hello on whatsapp", { apps: [] });
    assert.notEqual(writeOnApp.intent.choice, "type_text", "Destined write command must not hijack into blind type_text");

    assert.deepEqual(reflexRouter.splitClauses("type Hi, open the door and close it"), ["type Hi, open the door and close it"]);
    const sayDec = reflexRouter.decide("type Please say hello!", rules.ruleAnswers("type Please say hello!"), { final: true, apps: [] });
    assert.equal(sayDec.text, "Please say hello!", "type prefix must beat SAYS and preserve terminal punctuation");
    const calledDec = reflexRouter.decide("type it is called report.pdf", rules.ruleAnswers("type it is called report.pdf"), { final: true, apps: [] });
    assert.equal(calledDec.text, "it is called report.pdf", "SAYS must not discard words before 'called' when prefixed with type");

    let recordedKeysReq = null;
    const regExec = createExecutor({
      probe: { request: async () => ({ hwnd: 4242, process: "notepad", title: "Untitled - Notepad" }) },
      hands: { request: async (op, payload) => { recordedKeysReq = { op, payload }; return { ok: true, how: "paste", verified: true }; } },
      shell: { openExternal: async () => {} },
      selfPid: 7777
    });
    const exType = await regExec.run({ intent: "type_text", text: "Hello!" });
    assert.equal(exType.ok, true);
    assert.equal(recordedKeysReq?.payload?.hwnd, 4242);
    assert.equal(recordedKeysReq?.payload?.selfPid, 7777);

    // 8. Transient Notification Center shell overlay & UIA control collapse recovery
    let agStep = 0;
    const denseControls = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, type: i === 5 ? "Edit" : "Button", name: i === 5 ? "Search" : "Btn " + i, rect: { x: 10, y: 10, w: 40, h: 20 }, box: [0.1, 0.1, 0.04, 0.04] }));
    const toastAgent = new HandsAgent({
      read: async () => {
        agStep++;
        if (agStep === 2) {
          return { fg: { hwnd: 333, process: "ShellExperienceHost", title: "New notification" }, elements: [{ id: 1, type: "Pane", name: "Toast", box: [0.8, 0.8, 0.2, 0.15] }], cap: { width: 1000, height: 1000, pxWidth: 1000, pxHeight: 1000, dataUrl: "data:image/jpeg;base64,x" }, originPhys: { x: 0, y: 0 } };
        }
        return {
          fg: { hwnd: 99, process: "whatsapp", title: "WhatsApp", rect: { x: 0, y: 0, w: 1000, h: 1000 } },
          elements: agStep === 1 ? denseControls : [{ id: 1, type: "Pane", name: "App", rect: { x: 0, y: 0, w: 1000, h: 1000 }, box: [0, 0, 1, 1] }],
          cap: { width: 1000, height: 1000, pxWidth: 1000, pxHeight: 1000, dataUrl: "data:image/jpeg;base64,x", jpeg: Buffer.from("x") },
          originPhys: { x: 0, y: 0 }
        };
      },
      ocrData: async () => ({ text: agStep === 2 ? "XTERRORISTÄ" : "Type a message", imageWidth: 1000, imageHeight: 1000, boxes: [{ text: agStep === 2 ? "XTERRORISTÄ" : "Type a message", x: 300, y: agStep === 2 ? 240 : 920, w: 400, h: 40 }] }),
      llm: () => ({
        ready: true,
        provider: "local",
        complete: async ({ turns }) => {
          if (agStep === 1) return '[DO:click {"id":6}]';
          if (agStep === 2) return '[DO:click {"id":201}]';
          if (agStep === 3) {
            assert.ok(turns[0].text.includes("controls dropped"), "Agent must warn when UIA controls collapse sharply");
            return '[DO:type_text {"x":0.5,"y":0.94,"text":"hi","submit":true}]';
          }
          return '[DO:finish {"summary":"Sent message.","verified":true}]';
        }
      }),
      actions: { run: async (n) => n === "type" ? { ok: true, opaque: true, unverified: true, report: "typed 2 chars", lookAfter: 0, settle: 10 } : { ok: true, report: "ok", lookAfter: 0, settle: 10 } },
      consent: { preview: () => null, pending: consent.createPending() },
      safetyChecks: () => true,
      send: () => {},
      sleep: async () => {}
    });
    await toastAgent.run("open whatsapp and send terrorrist that hi", "typed");
    assert.ok(['guarded', 'error', 'stuck', 'away'].includes(toastAgent.last?.outcome), 'A lost UI tree cannot verify a send: ' + toastAgent.last?.outcome);

    console.log("Phase 4q (Typing Pipeline, WhatsApp Flow, UIA Collapse, Reflex Slots & Toast Recovery) passed.");
  }

  console.log("\n=========================================");
  console.log("Selected NEXUS regression checks passed.");
  console.log("=========================================\n");
})().catch(err => {
  console.error("Test failed:", err);
  process.exit(1);
});
