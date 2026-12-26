'use strict';
// The Hands loop: read the screen, think, ask first when it matters, act,
// wait for the screen to settle, look again, until the goal is met or the
// person stops it.
//
//   idle -> running -> (asking -> running)* -> done | stopped
//
// Pure JS with injected dependencies so it runs in tests without Electron:
//   read()                     -> { fg, cap, elements (with physical rects and box fractions), originPhys }
//   llm()                      -> { ready, provider, complete({system, turns, imageDataUrl, onDelta}) }
//   actions                    -> createActions(): run(name, args, ctx)
//   consent                    -> { preview, pending: createPending() }
//   send(channel, payload)     -> the overlay renderer
//   speak(text, first)         -> early speech for voice asks (main decides)
//   watcher                    -> ScreenWatcher: waitForChange(ms, baseline, isStale)
//   fingerprint(cap)           -> the gray print of a capture, the watcher's baseline
//   retract()                  -> bring the thread home
//   memoryBlock()              -> what NEXUS knows about the person, for the prompt
//   ledger, log, now, sleep
const { SYSTEM, LOCAL_ACTION_PROTOCOL, userTurn } = require('./prompt');
const { AgentStream } = require('./reply');
const { settleSignature } = require('../guide/settle');
const { plainAskError } = require('../ask-error');
const { detectNegativeSignals } = require('../guide/verify');
const communication = require('./communication');
const { launchClause } = require('../reflex/rules');
const { createTaskContract } = require('./task-contract');
const taskGuard = require('./task-guard');
const { createTrajectory } = require('./trajectory');
const { createTaskPlan } = require('./task-plan');
const { browserPolicy } = require('./browser-policy');
const { shouldRunVisualGrounding } = require('./observation-policy');
const { formatPlaybookHint } = require('../workflows/app-playbooks');
const {
  DESKTOP_TOOLS,
  getAnthropicTools,
  getOpenAITools,
  getGeminiTools,
  buildLocalToolJsonSchema,
  mapToolCallToNEXUSAction
} = require('./tools');

function buildOcrElements(ocrRes, cap, originPhys) {
  const boxes = ocrRes && Array.isArray(ocrRes.boxes) ? ocrRes.boxes : [];
  if (!boxes.length || !cap) return [];
  const iw = Number(ocrRes.imageWidth) || cap.width || 1568;
  const ih = Number(ocrRes.imageHeight) || cap.height || 882;
  const ox = originPhys ? originPhys.x : 0;
  const oy = originPhys ? originPhys.y : 0;
  const pw = cap.pxWidth || iw;
  const ph = cap.pxHeight || ih;
  return boxes.slice(0, 60).map((b, i) => {
    const fx = Math.max(0, Math.min(1, b.x / iw));
    const fy = Math.max(0, Math.min(1, b.y / ih));
    const fw = Math.max(0.005, Math.min(1 - fx, b.w / iw));
    const fh = Math.max(0.005, Math.min(1 - fy, b.h / ih));
    return {
      id: 201 + i,
      type: 'ocr_text',
      name: String(b.text || '').trim().slice(0, 80),
      rect: { x: Math.round(ox + fx * pw), y: Math.round(oy + fy * ph), w: Math.max(4, Math.round(fw * pw)), h: Math.max(4, Math.round(fh * ph)) },
      box: [fx, fy, fw, fh]
    };
  }).filter((e) => e.name);
}

const MAX_STEPS = 1000;
const EXTRA_STEPS = 500;           // uncapped for long workflows; Esc / "stop" / consent still apply
const MODEL_TIMEOUT_MS = 120000;
const LOCAL_MODEL_TIMEOUT_MS = 240000; // first local load can take longer than hosted-model calls
const REPEAT_LIMIT = 3;
const DONE_REJECTIONS = 2;
const RESUME_WINDOW_MS = 5 * 60 * 1000;
const FOLLOW_UP_WINDOW_MS = 2 * 60 * 1000;
const HISTORY_CARRY = 6;           // steps carried into a "keep going" run

function clip(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// Windows' own Alt+Tab switcher ("Task Switching", explorer.exe) was read as
// the front window twice live 2026-10-11. It is never the app the task is
// about: the reader skips it and looks again.
const SWITCHER_TITLES = /^(?:task switching|task view|snap assist|search|start|windows input experience|notification center|notifications|action center|new notification|toast notification|quick settings|volume control|system tray overflow window)$/i;
function isSwitcher(fg) {
  if (!fg) return false;
  const title = String(fg.title || '').trim();
  const proc = String(fg.process || '').toLowerCase();
  if (SWITCHER_TITLES.test(title) && (!proc || /^(?:explorer|searchhost|startmenuexperiencehost|shellexperiencehost|textinputhost|lockapp|credentialuibroker)$/.test(proc))) return true;
  if (/^(?:shellexperiencehost|searchhost|startmenuexperiencehost|textinputhost)$/i.test(proc) && /notification|action center|search|quick settings/i.test(title)) return true;
  return false;
}

// The apps a task may act in: the one in front when it started, and any that
// Hands itself opened. Live 2026-10-22: mid "select the first one" in Firefox,
// Word and then the Claude app came to the front, and Hands clicked "Table
// Grid" in Word and a row in Claude, then called it done. A window it did not
// open coming to the front now stops the task instead.
const OPENERS = new Set(['open_app', 'open_url', 'web_search', 'open_file', 'window_control', 'double_click']);
const OPEN_GRACE_READS = 3;        // looks after an opener in which a new app may come to the front
const LAUNCHER_HOTKEY_RE = /^(?:win|win\+[eriansx]|win\+tab|alt\+tab|ctrl\+shift\+esc(?:ape)?)$/i;
const LAUNCHER_HOTKEY_TARGETS = {
  'win+e': ['explorer'],
  'win+r': ['explorer'],
  'win+i': ['systemsettings', 'applicationframehost'],
  'ctrl+shift+escape': ['taskmgr'],
  'ctrl+shift+esc': ['taskmgr']
};
const { appOf, appMatchesName } = require('./app-identity');
const { frontIs } = require('./actions');

function sameDestination(before, after, contract) {
  return !!before?.hwnd && after?.hwnd === before.hwnd &&
    before.pid === after.pid && before.hostPid === after.hostPid &&
    appOf(before) === appOf(after) &&
    (contract.type !== 'communication' || !contract.app || appMatchesName(after, contract.app));
}

function abortError(message) {
  const err = new Error(message || 'aborted');
  err.name = 'AbortError';
  return err;
}

function withTimeout(promise, ms, label, signal) {
  if (signal && signal.aborted) return Promise.reject(abortError(label + ' aborted'));
  let t;
  let onAbort;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(label + ' timed out')), ms);
    if (t.unref) t.unref();
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => reject(abortError(label + ' aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(t);
    if (signal && onAbort && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  });
}

function abortableSleep(sleepFn, ms, signal) {
  if (signal && signal.aborted) return Promise.resolve();
  let onAbort;
  return Promise.race([
    Promise.resolve(sleepFn(ms)),
    new Promise((resolve) => {
      if (signal && typeof signal.addEventListener === 'function') {
        onAbort = () => resolve();
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }),
  ]).finally(() => {
    if (signal && onAbort && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  });
}

async function fetchVisualAndOcr(deps, cap, { runSignal, needOmniParser, needOcr, currentVisual }) {
  let visAc = null;
  let onVisRunAbort = null;
  let visDone = false;
  let visPromise = Promise.resolve(null);
  if (!currentVisual && needOmniParser && typeof deps.visualObserve === 'function') {
    visAc = typeof AbortController === 'function' ? new AbortController() : null;
    if (visAc && runSignal) {
      if (runSignal.aborted) visAc.abort();
      else { onVisRunAbort = () => visAc.abort(); runSignal.addEventListener('abort', onVisRunAbort, { once: true }); }
    }
    const visSignal = visAc ? visAc.signal : runSignal;
    visPromise = withTimeout(
      Promise.resolve().then(() => deps.visualObserve(cap.jpeg, { signal: visSignal })),
      6000,
      'visualObserve',
      visSignal
    ).then((r) => { visDone = true; return r; }).catch(() => null).finally(() => {
      if (!visDone && visAc) { try { visAc.abort(); } catch (_) {} }
      if (runSignal && onVisRunAbort) { try { runSignal.removeEventListener('abort', onVisRunAbort); } catch (_) {} }
    });
  }
  const ocrPromise = needOcr
    ? (typeof deps.ocrData === 'function'
      ? withTimeout(Promise.resolve().then(() => deps.ocrData(cap, { signal: runSignal })), 2000, 'ocrData', runSignal).catch(() => null)
      : (typeof deps.ocr === 'function' ? withTimeout(Promise.resolve().then(() => deps.ocr(cap, { signal: runSignal })), 2000, 'ocr', runSignal).then((t) => ({ text: t || '', boxes: [] })).catch(() => null) : Promise.resolve(null)))
    : Promise.resolve(null);
  return Promise.all([visPromise, ocrPromise]);
}

class HandsAgent {
  constructor(deps) {
    this.d = Object.assign({ log: () => {}, now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), speak: () => {}, retract: () => {}, memoryBlock: () => '', onActive: () => {}, maxSteps: MAX_STEPS }, deps);
    this.state = 'idle';
    this.gen = 0;
    this.runId = 0;
    this.task = null;
    this.runAbort = null;
  }

  active() { return this.state !== 'idle'; }
  // The id its bubbles carry, so a dismiss from an earlier run's bubble is told apart.
  bubbleId() { return 'hands:' + this.runId; }
  asking() { return this.state === 'asking'; }
  status() { return { state: this.state, goal: this.task ? this.task.goal : null, steps: this.task ? this.task.history.length : 0 }; }

  setState(state) {
    if (this.state === state) return;
    const was = this.state;
    this.state = state;
    if (was === 'idle') { try { this.d.onActive(true); } catch (_) { /* a hook never breaks the loop */ } }
    this.d.send('guide:state', { state: state === 'running' ? 'thinking' : state === 'asking' ? 'pointing' : state === 'idle' ? 'idle' : 'thinking', task: 'hands' });
  }

  // The person stopped it: Esc, "stop", a dismiss, a new ask.
  stop(reason) {
    if (!this.active()) return;
    this.d.log('stop: ' + reason);
    this.gen++;
    // Cut both the run-wide controller (screen read, OCR, actions, settle) and the in-flight model request.
    if (this.runAbort) { try { this.runAbort.abort(); } catch (_) { /* already done */ } this.runAbort = null; }
    if (this.abort) { try { this.abort.abort(); } catch (_) { /* already done */ } this.abort = null; }
    if (this.d.consent && this.d.consent.pending) this.d.consent.pending.cancel(reason);
    this.finish('stopped', reason === 'esc' || reason === 'voice' || reason === 'pill-stop' ? '' : 'Okay, stopped.');
  }

  // The focus guard closed what this run is working in: it ends on the guard's
  // own line, and "keep going" does not take it back.
  refuse(line) {
    if (!this.active()) return;
    this.d.log('refused: ' + line);
    this.gen++;
    if (this.runAbort) { try { this.runAbort.abort(); } catch (_) { /* already done */ } this.runAbort = null; }
    if (this.abort) { try { this.abort.abort(); } catch (_) { /* already done */ } this.abort = null; }
    if (this.d.consent && this.d.consent.pending) this.d.consent.pending.cancel('focus guard');
    this.finish('guarded', line);
  }

  // A card button, or a spoken answer while a card is up.
  answer(yes) { return this.d.consent && this.d.consent.pending ? this.d.consent.pending.answer(Boolean(yes), 'button') : false; }
  spoken(text, opts) { return this.d.consent && this.d.consent.pending ? this.d.consent.pending.spoken(text, opts) : null; }

  // "Keep going" after the step budget ran out: the same task, picking up
  // where it stopped, for a few minutes after.
  canResume() { return Boolean(this.last && (this.last.outcome === 'budget' || this.last.outcome === 'away') && this.d.now() - this.last.endedAt < RESUME_WINDOW_MS); }
  resume(source, opts = {}) {
    if (!this.canResume()) return false;
    const L = this.last;
    this.last = null;
    return this.run(L.request, source || L.source, Object.assign({}, opts, { goal: L.goal, history: L.history }));
  }

  // "Enter the recipient as ..." just after a run: more of the same task, with
  // what was done so far, not a new one. Not after a stop, a no or a failure.
  canFollowUp() { return Boolean(this.last && ['ok', 'budget', 'away', 'asked'].includes(this.last.outcome) && this.d.now() - this.last.endedAt < FOLLOW_UP_WINDOW_MS); }
  followUp(words, source, opts = {}) {
    if (!this.canFollowUp()) return false;
    const L = this.last;
    this.last = null;
    return this.run(words, source || L.source, Object.assign({}, opts, { goal: L.goal + '. Now also: ' + String(words || '').trim(), history: L.history }));
  }

  async run(request, source, opts = {}) {
    const owner = this.d.foregroundOwner;
    const lease = owner?.acquire('hands', request);
    if (owner && !lease) { this.d.send('status', { message: 'Another task is active.' }); return false; }
    try { return await this.runOwned(request, source, opts); }
    finally { lease?.release(); }
  }

  async runOwned(request, source, opts) {
    const text = String(request || '').trim();
    if (!text) return false;
    if (this.active()) { this.d.send('status', { message: 'Still on the last task. Esc stops it.' }); return false; }
    const gen = ++this.gen;
    this.runId++;
    if (this.runAbort) { try { this.runAbort.abort(); } catch (_) { /* stale */ } }
    this.runAbort = typeof AbortController === 'function' ? new AbortController() : null;
    const t0 = this.d.now();
    const goal = opts.goal || text;
    const contract = opts.contract || createTaskContract(goal);
    this.task = { request: text, goal, contract, plan: createTaskPlan(contract), browserPolicy: browserPolicy(contract), source: source || 'typed', askedAt: opts.askedAt || t0, history: Array.isArray(opts.history) ? opts.history.slice() : [], steps: 0, spoke: false, apps: new Set(), openGrace: 0, repeats: new Map(), cooldown: new Map(), failed: new Set(), lastWindowKey: null, failedStreak: 0, noEffectStreak: 0, parseRetries: 0, noActionRetries: 0, forceVisual: false, retryTemp: null, pendingCheck: null, launchChecked: false, budget: this.d.maxSteps, rejections: 0, lastSig: null, sameScreen: 0, files: null, outcome: 'ok', note: '', guardState: taskGuard.initialState(contract), trajectory: createTrajectory() };
    this.setState('running');
    this.d.log('run: ' + text);
    this.d.log('task contract: ' + contract.type + '/' + contract.action + ' target=' + clip(contract.target && contract.target.value, 80));
    try {
      this.task.verifiedSteps = [];
      if (this.d.handsOn?.() === false) { this.finish('guarded', 'Hands is off.'); return false; }
      const {readsScreen, requestsSubmit, readScreen} = require('./screen-request');
      if (readsScreen(text)) {
        const answer = await readScreen(text,this.d.read,this.d.llm,this.runAbort?.signal);
        if (gen === this.gen) this.finish('ok',answer);
        return true;
      }
      if (requestsSubmit(text)) {
        await this.submitOnce(text,gen);
        return true;
      }
      if (contract.type === 'communication' && (text.length > 1400 || /[\r\n]/.test(text) || contract.content?.length >= 1000 || contract.target?.value?.length > 140)) {
        this.finish('guarded', 'Please use a shorter, single-line message so I can verify it exactly.'); return false;
      }
      if (contract.extraction?.needsClarification) {
        const answer = await this.askFirst({ title: 'Message ' + contract.target.value + '?', detail: contract.content, mandatory: true, firm: true }, { name: 'confirm_split', args: {} }, gen);
        if (gen !== this.gen) return false;
        if (!answer) { this.finish('guarded', contract.extraction.question); return false; }
        this.task.contract = { ...contract, extraction: { ...contract.extraction, needsClarification: false } };
      }
      await this.loop(gen);
    }
    catch (e) {
      if (gen === this.gen && !(e && e.name === 'AbortError')) {
        this.d.log('loop failed: ' + e.message);
        this.finish('error', 'I could not keep going (' + clip(e.message, 120) + ').');
      }
    }
    return true;
  }

  async submitOnce(request, gen) {
    const signal = this.runAbort.signal;
    const inspect = async () => {
      const screen = await this.d.read({signal});
      const buttons = screen.elements.filter(e => /^submit$/i.test(e.name || '') && /^(?:push)?button$/i.test(e.type || '') && e.rect);
      return {screen, target: buttons.length === 1 ? buttons[0] : null};
    };
    const first = await inspect();
    if (gen !== this.gen) return;
    const {fg} = first.screen;
    const target = first.target;
    const requestedForm = request.match(/\bform\s+([a-z0-9_-]+)[.!?]?$/i);
    if (!target || !fg?.hwnd || !fg.title || (requestedForm && ![fg.title,...first.screen.elements.map(e=>e.name)].some(name =>
      String(name || '').toLowerCase().split(/[^a-z0-9_-]+/).some((word,i,words) => word === 'form' && words[i+1] === requestedForm[1].toLowerCase())))) {
      this.finish('guarded','I could not verify a unique Submit button on the requested form.'); return;
    }
    const action = {name:'click',args:{id:target.id}};
    const yes = await this.askFirst({title:'Click Submit?',detail:fg.title,mandatory:true,firm:true},action,gen);
    if (gen !== this.gen) return;
    if (!yes) { this.finish('declined','Okay, not doing that.'); return; }
    const fresh = await inspect();
    if (gen !== this.gen) return;
    if (!fresh.target || !sameDestination(fg,fresh.screen.fg,this.task.contract) || fg.title !== fresh.screen.fg.title ||
        ['x','y','w','h'].some(k => target.rect[k] !== fresh.target.rect[k]) || this.d.handsOn?.() === false) {
      this.finish('guarded','The target changed. I stopped before acting.'); return;
    }
    const result = await this.d.actions.run('click',{id:fresh.target.id},{...fresh.screen,signal,approvedButton:target.name,guardPoint:true});
    if (gen === this.gen) this.finish(result.ok?'ok':'guarded',result.ok?'Clicked Submit once.':result.report);
  }

  async loop(gen) {
    const T = this.task;
    for (let step = 0; gen === this.gen && this.active(); step++) {
      if (step > T.budget + 8) { this.finish('stuck', 'This window is not ready. Try again when it finishes loading.'); return; }
      if (T.steps >= T.budget) { this.finish('budget', 'That is as far as I got in one go. Say "keep going" to continue.'); return; }
      // Launch precondition runs BEFORE heavy screen capture/OmniParser on Step 0,
      // preventing 40s stalls on unrelated elevated foreground windows (e.g. Task Manager).
      if (!T.launchChecked && T.history.length === 0) {
        T.launchChecked = true;
        const launch = T.contract.type === 'communication' ? (T.contract.app && { app: T.contract.app })
          : T.contract.type === 'application' && T.contract.action === 'open_app' ? {app:T.contract.target.value}
          : launchClause(T.goal || T.request);
        if (launch && launch.app) {
          const preCtx = { elements: [], cap: null, originPhys: { x: 0, y: 0 }, fg: null, focused: null, contract: T.contract, files: T.files, browser: T.browser || null, target: T.target || null, signal: this.runAbort ? this.runAbort.signal : undefined };
          this.d.log('precondition: opening requested app "' + clip(launch.app, 50) + '"');
          const openAction = { name: 'open_app', args: { name: launch.app } };
          const openCard = this.cardFor(openAction, preCtx);
          if (openCard && !await this.askFirst(openCard, openAction, gen)) {
            if (gen === this.gen) this.finish('declined', 'Launch cancelled.');
            return;
          }
          if (gen !== this.gen) return;
          if (this.d.handsOn?.() === false) { this.finish('guarded', 'Hands is off.'); return; }
          const opened = await this.d.actions.run('open_app', { name: launch.app }, preCtx);
          if (gen !== this.gen) return;
          const result = Object.assign({ action: 'open_app' }, opened || {});
          this.d.log('do open_app ' + JSON.stringify({ name: launch.app }) + ' -> ' + (result.ok ? 'ok' : 'FAILED') + ': ' + clip(result.report, 180));
          T.history.push({ prose: 'Opening ' + launch.app + '.', results: [result], modelMs: 0 });
          T.steps++;
          if (!result.ok) { this.finish('error', 'I could not open ' + clip(launch.app, 50) + ': ' + clip(result.report, 120)); return; }
          if (preCtx.target && preCtx.target.process) T.apps.add(String(preCtx.target.process).toLowerCase());
          if (preCtx.fg && preCtx.fg.process) T.apps.add(String(preCtx.fg.process).toLowerCase());
          if (/^[a-z0-9._-]+$/i.test(launch.app.trim())) T.apps.add(launch.app.trim().toLowerCase());
          if (T.contract && T.contract.app) T.apps.add(String(T.contract.app).toLowerCase());
          T.target = preCtx.target;
          if (preCtx.target) T.awaitingLaunch = preCtx.target;
          T.browser = preCtx.browser;
          T.openGrace = OPEN_GRACE_READS;
          T.note = (result.report && /not in front|elevated|blocking/i.test(result.report))
            ? result.report
            : 'The requested app has been opened. Inspect its current screen and continue the rest of the user\'s goal one action at a time.';
          if (!result.noLook) await this.settle(result, { cap: null }, gen);
          if (gen !== this.gen) return;
          continue;
        }
      }
      // A browser opened by this run may have enabled its local CDP endpoint.
      // Re-evaluate the route after each observed action instead of freezing
      // the initial no-browser state for the whole task.
      const runSignal = this.runAbort ? this.runAbort.signal : undefined;
      const startedStep = this.d.now();
      const screen = await this.d.read({ signal: runSignal });
      if (gen !== this.gen) return;
      // Do not feed a different app to the model while a launch is pending.
      if (T.awaitingLaunch) {
        if (!screen.fg?.hwnd || !frontIs(screen.fg,T.awaitingLaunch)) {
          if (--T.openGrace > 0) { await abortableSleep(this.d.sleep, 350, runSignal); continue; }
          const seen = appOf(screen.fg) || 'no active window';
          this.finish('guarded', 'Waiting for ' + T.awaitingLaunch.name + ' failed. Windows reported ' + seen + '. No input sent.');
          return;
        }
        if (T.contract.type === 'application' && T.contract.action === 'open_app') {
          this.finish('ok', T.awaitingLaunch.name + ' is open.'); return;
        }
        T.awaitingLaunch = null;
        T.openGrace = 0;
      }
      T.browserPolicy = browserPolicy(T.contract, process.env, screen.fg);
      if (T.browserPolicy && T.browserPolicy.mode === 'browser-cdp' && typeof this.d.browserObserve === 'function') {
        screen.browser = await this.d.browserObserve(T.browserPolicy.endpoint, { activeTitle: screen.fg && screen.fg.title, extensionBridge: this.d.extensionBridge || null, signal: runSignal });
        if (gen !== this.gen) return;
      }
      const desktopOnly = screen.fg && /^(?:program manager|desktop)$/i.test(String(screen.fg.title || '').trim());
      const uiaCount = Array.isArray(screen.elements) ? screen.elements.length : 0;
      const explicitVisual = Boolean(T.forceVisual || T.failedStreak > 0);
      const wantVisual = shouldRunVisualGrounding({
        elements: screen.elements,
        fg: screen.fg,
        cap: screen.cap,
        forceVisual: T.forceVisual || T.failedStreak > 0 || T.noEffectStreak > 0 || T.sameScreen >= 1
      });
      T.forceVisual = false;
      const needOmniParser = wantVisual && (uiaCount < 8 || explicitVisual);
      if ((wantVisual || uiaCount < 25 || T.steps === 0) && !desktopOnly && screen.fg && screen.fg.hwnd && screen.cap && screen.cap.jpeg) {
        const [visRes, ocrRes] = await fetchVisualAndOcr(this.d, screen.cap, { runSignal, needOmniParser, needOcr: true });
        if (gen !== this.gen) return;
        if (gen !== this.gen) return;
        if (visRes) screen.visualElements = visRes;
        if (ocrRes && typeof ocrRes.text === 'string') {
          screen.ocrText = ocrRes.text;
          screen.ocrElements = buildOcrElements(ocrRes, screen.cap, screen.originPhys);
        }
      }
      // Post-action mistake & goal-drift critic (inspects before/after screen without extra capture latency).
      if (T.pendingCheck) {
        const chk = T.pendingCheck;
        T.pendingCheck = null;
        const mistake = taskGuard.detectActionMistake({
          contract: T.contract,
          prevScreen: chk.screenBefore,
          nextScreen: screen,
          action: chk.action,
          result: chk.result
        });
        if (mistake) {
          const field = taskGuard.elementFor(chk.action, chk.screenBefore.elements || [], []);
          const processName = chk.screenBefore.fg?.process;
          this.d.appLearner?.recordFailure?.({ processName, contract: T.contract, steps: [{ processName, name: chk.action.name, field: field?.name, controlType: field?.type }] });
          this.d.log('mistake detected (' + mistake.kind + '): ' + clip(mistake.message, 180));
          T.note = (T.note ? T.note + ' ' : '') + mistake.message;
          T.retryTemp = 0.25;
          if (typeof T.trajectory.updateLastMistake === 'function') T.trajectory.updateLastMistake(mistake.kind);
          if (mistake.kind === 'no_effect') T.noEffectStreak += 1;
          else T.noEffectStreak = 0;
          if ((mistake.kind === 'goal_drift' || mistake.kind === 'wrong_focus' || T.noEffectStreak >= 2) && chk.key) {
            T.cooldown.set(chk.key, T.steps + 3);
          }
          // Ensure OCR/visual detections exist right on this recovery turn if not yet fetched.
          if (!desktopOnly && !screen.ocrElements && screen.fg && screen.fg.hwnd && screen.cap && screen.cap.jpeg) {
            const [visRec, ocrRec] = await fetchVisualAndOcr(this.d, screen.cap, { runSignal, needOmniParser: uiaCount < 8 || explicitVisual, needOcr: true, currentVisual: screen.visualElements });
            if (gen !== this.gen) return;
            if (visRec) screen.visualElements = visRec;
            if (ocrRec && typeof ocrRec.text === 'string') {
              screen.ocrText = ocrRec.text;
              screen.ocrElements = buildOcrElements(ocrRec, screen.cap, screen.originPhys);
            }
          }
        } else {
          T.noEffectStreak = 0;
          if (chk.result?.ok && !chk.result.unverified && !chk.result.blocked &&
              (chk.result.changed === true || chk.result.verified === true)) {
            const e = taskGuard.elementFor(chk.action, chk.screenBefore.elements, []);
            T.verifiedSteps.push({ name: chk.action.name, field: e?.name, controlType: e?.type,
              processName: chk.screenBefore.fg?.process, verified: true });
          }
          if (chk.result && chk.result.ok && T.failedStreak === 0) T.retryTemp = null;
        }
      }
      // Wait briefly once if an app just launched and shows an initialization/splash screen (e.g. WhatsApp connecting).
      if (!T.splashWaited && T.steps <= 2 && screen.ocrText && (screen.elements || []).length < 6 && /\b(?:end-to-end encrypted|connecting|loading|starting)\b/i.test(screen.ocrText) && !(screen.ocrElements || []).some((e) => /\b(chats|search|inbox|new chat)\b/i.test(e.name))) {
        T.splashWaited = true;
        await abortableSleep(this.d.sleep, 1600, runSignal);
        if (gen !== this.gen) return;
        continue;
      }
      T.trajectory.observe(screen);
      // A window with no readable controls (the phantom "Settings" seen at the
      // start of voice tasks) or the bare desktop neither becomes the task's
      // app nor stops it.
      const app = appOf(screen.fg);
      const transientOverlay = isSwitcher(screen.fg);
      const windowKey = String(app || '') + '|' + String((screen.fg && (screen.fg.hwnd || screen.fg.title)) || '');
      if (!transientOverlay) {
        if (T.lastWindowKey && windowKey !== T.lastWindowKey) {
          T.repeats.clear();
          T.cooldown.clear();
          T.failedStreak = 0;
          if (T.failed) T.failed.clear();
        }
        T.lastWindowKey = windowKey;
        const liveIds = new Set([...(screen.elements || []), ...(screen.ocrElements || [])].map((e) => Number(e && e.id)).filter(Number.isFinite));
        if (T.prevUiaCount != null && T.prevUiaCount >= 12 && uiaCount <= 5) {
          for (const ck of Array.from(T.cooldown.keys())) {
            const mId = ck.match(/"id"\s*:\s*(\d+)/);
            if (mId && !liveIds.has(Number(mId[1]))) T.cooldown.delete(ck);
          }
          T.note = (T.note ? T.note + ' ' : '') + 'Note: visible UIA controls dropped from ' + T.prevUiaCount + ' to ' + uiaCount + '; old numeric control IDs are no longer present. Use current OCR IDs (201+) or x,y coordinates from the screenshot.';
        }
        T.prevUiaCount = uiaCount;
      }
      const real = app && !isSwitcher(screen.fg) && !/^program manager$/i.test(String(screen.fg.title || '').trim()) && (screen.elements || []).length > 0;
      const isRequestedApp = Boolean(
        app && (
          T.apps.has(app)
          || appMatchesName(screen.fg, T.target && T.target.process)
          || appMatchesName(screen.fg, T.target && T.target.name)
          || appMatchesName(screen.fg, T.contract && T.contract.app)
        )
      );
      const elevatedSysApp = /^(?:taskmgr|regedit|mmc|perfmon|resmon)(?:\.exe)?$/i.test(String(app || ''));
      const prevHist = T.history.length ? T.history[T.history.length - 1] : null;
      const prevRes = prevHist && Array.isArray(prevHist.results) && prevHist.results[0];
      const clickedWindowSwitch = Boolean(
        !elevatedSysApp
        && prevRes && prevRes.ok && prevRes.action === 'click'
        && prevRes.report && /\b(?:running window|pinned)\b/i.test(prevRes.report)
      );
      if (real) {
        if ((isRequestedApp || !elevatedSysApp) && (!T.apps.size || T.openGrace > 0 || isRequestedApp || clickedWindowSwitch)) T.apps.add(app);
        else if (!T.apps.has(app)) {
          this.d.log('away: "' + clip(screen.fg.title, 60) + '" (' + app + ') came to the front; this task works in ' + Array.from(T.apps).join(', '));
          this.finish('away', 'I stopped: ' + clip(screen.fg.title || app, 50) + ' came to the front, and I did not open it. Say "keep going" to carry on there.');
          return;
        }
      }
      if (T.openGrace > 0) T.openGrace--;
      const sig = (screen.fg ? (screen.fg.title || '') + '|' : '') + settleSignature(screen.elements);
      T.sameScreen = sig === T.lastSig ? T.sameScreen + 1 : 0;
      T.lastSig = sig;
      let note = T.note; T.note = '';
      if (T.contract && T.contract.type === 'document' && T.contract.action !== 'edit_document' && T.guardState && T.guardState.phase === 'clean_tab') {
        const fgTitle = String(screen.fg && screen.fg.title || '');
        const cleanTitle = !fgTitle || /^notepad$/i.test(fgTitle) || /^untitled\b/i.test(fgTitle) || /^document\d*\b/i.test(fgTitle);
        if (cleanTitle) T.guardState = Object.assign({}, T.guardState, { phase: 'type_document' });
      }
      if (T.contract.type === 'communication') {
        if (!screen.fg?.hwnd || T.contract.app && !appMatchesName(screen.fg, T.contract.app)) {
          if (T.openGrace > 0) { await abortableSleep(this.d.sleep, 300, runSignal); continue; }
          this.finish('guarded', 'I could not verify the requested app. Open the correct window and try again.'); return;
        }
        const view = communication.observe(T.contract, screen.elements);
        if (view.ambiguous) { this.finish('guarded', 'Multiple matches. Select the exact contact and try again.'); return; }
        if (T.guardState.phase === 'locate_recipient' && !view.verified && !view.search && !view.result &&
            (T.searchWaits = (T.searchWaits || 0) + 1) <= 2) {
          await abortableSleep(this.d.sleep,350,runSignal);
          continue;
        }
        if (T.guardState.phase === 'check_draft') {
          if (screen.fg.hwnd !== T.chatWindow || !view.verified || !T.draftReadBack) { this.finish('guarded', 'Check the draft manually. I could not verify the exact message. Nothing was sent.'); return; }
          if (T.contract.action === 'draft_message') { this.finish('ok', 'Draft verified. Nothing sent.'); return; }
          if (!view.unique || T.draftConfirmed) { this.finish('guarded', 'Draft ready. Send it manually because the chat does not show a unique phone number or email.'); return; }
          const send = { name: 'press', args: { keys: 'enter' } };
          const approved = await this.askFirst({ title: 'Send to ' + T.contract.target.value + '?', detail: T.contract.content, mandatory: true, firm: true }, send, gen);
          if (gen !== this.gen) return;
          if (!approved) { this.finish('declined', 'Draft left unsent.'); return; }
          const fresh = await this.d.read({ signal: runSignal });
          if (gen !== this.gen) return;
          const confirmed = communication.observe(T.contract, fresh.elements);
          const button = fresh.elements.filter(e => /^button$/i.test(e.type) && /^send(?: message)?$/i.test(e.name));
          if (!sameDestination(screen.fg,fresh.fg,T.contract) || !confirmed.unique || button.length !== 1 || !communication.composer(fresh.focused) || this.d.handsOn?.() === false) {
            this.finish('guarded', 'I could not recheck the destination and Send control. Draft left unsent.'); return;
          }
          const validateSend = async () => {
            const now = await this.d.read({ signal: runSignal });
            if (gen !== this.gen || runSignal?.aborted || this.d.handsOn?.() === false || !sameDestination(fresh.fg,now.fg,T.contract)) return false;
            const view = communication.observe(T.contract, now.elements);
            return view.unique && communication.composer(now.focused) && now.focused.name === view.field.name &&
              now.elements.filter(e => /^button$/i.test(e.type) && /^send(?: message)?$/i.test(e.name)).length === 1;
          };
          const outcome = await this.d.actions.run('press', send.args, { ...fresh, signal: runSignal, contract: T.contract, confirmedDraft: T.contract.content, validateSend });
          if (gen !== this.gen) return;
          this.finish('guarded', outcome.ok ? 'Send requested once. Check the chat for delivery.' : 'I could not verify the send. Check the chat before retrying.'); return;
        }
        if (view.verified) {
          if (!T.contract.content) { this.finish('ok', 'Conversation open.'); return; }
          if (!view.unique && !T.draftConfirmed) {
            const yes = await this.askFirst({ title: 'Is this the correct chat for ' + T.contract.target.value + '?', detail: 'Name only. Prepare a draft for manual sending?', firm: true, mandatory: true }, { name: 'confirm_chat', args: {} }, gen);
            if (gen !== this.gen) return;
            if (!yes) { this.finish('declined', 'No draft created.'); return; }
            T.draftConfirmed = true;
          }
          T.guardState.phase = 'draft_message';
          T.chatWindow ??= screen.fg.hwnd;
          if (T.chatWindow !== screen.fg.hwnd) { this.finish('guarded', 'The conversation window changed.'); return; }
        } else if (T.guardState.phase === 'choose_recipient' && !view.result) {
          if ((T.rowWaits = (T.rowWaits || 0) + 1) <= 2) { await abortableSleep(this.d.sleep, 350, runSignal); continue; }
          this.finish('guarded', 'No exact contact found. Check the name or select the conversation manually. Nothing sent.'); return;
        } else if (['check_header','draft_message'].includes(T.guardState.phase)) {
          if (T.guardState.phase === 'check_header' && (T.headerWaits = (T.headerWaits || 0) + 1) <= 2) { await abortableSleep(this.d.sleep, 350, runSignal); continue; }
          this.finish('guarded', 'I cannot verify the chat header. No message typed.'); return;
        }
      }
      const contractGuidance = taskGuard.guidance(T.contract, T.guardState, screen);
      const recoveryGuidance = T.trajectory.reflection(T.contract);
      if (contractGuidance) note = (note ? note + ' ' : '') + contractGuidance;
      if (recoveryGuidance) note = (note ? note + ' ' : '') + recoveryGuidance;

      // Phase 3: Negative signal detection on screen
      const negSignal = detectNegativeSignals(screen);
      if (negSignal) {
        this.d.log('negative signal on screen: ' + negSignal.source + ' -> ' + negSignal.text);
        note = (note ? note + ' ' : '') + 'Warning: A failure or error was detected on screen (' + clip(negSignal.text, 80) + '). Verify what went wrong and fix it.';
      }

      if (T.sameScreen >= 2) {
        note = (note ? note + ' ' : '') + 'Nothing on screen has changed for two steps: do something genuinely different (click inside the viewport by OCR/x,y, press Escape or alt+left, or refocus window), or stop and say what is in the way.';
      }
      const activeCooldowns = [];
      for (const [ck, until] of T.cooldown.entries()) {
        if (until > T.steps) activeCooldowns.push(ck);
        else T.cooldown.delete(ck);
      }
      if (activeCooldowns.length) {
        note = (note ? note + ' ' : '') + 'DISABLED ACTIONS (do NOT output these): ' + activeCooldowns.slice(-4).join('; ') + '.';
      }
      const llm = this.d.llm();
      if (!llm || !llm.ready) { this.finish('error', 'No AI is set up, so I cannot do that. Add a key or sign in to Claude Code in Settings.'); return; }
      const fgProc = screen.fg && screen.fg.process ? String(screen.fg.process).toLowerCase() : '';
      if (fgProc && this.d.appLearner && typeof this.d.appLearner.ensureInspected === 'function' && T.steps === 0) {
        this.d.appLearner.ensureInspected(fgProc, screen.fg.hwnd).catch(() => {});
      }
      const playbookHint = fgProc ? formatPlaybookHint(fgProc, 8) : '';
      const learnedHint = (fgProc && this.d.appLearner && typeof this.d.appLearner.formatLearnedHint === 'function')
        ? this.d.appLearner.formatLearnedHint(fgProc, T.goal, screen)
        : '';
      const prompt = userTurn({ goal: T.goal, request: T.request, contract: T.contract, plan: T.plan, guardState: T.guardState, browser: screen.browser, observation: screen.observation, window: screen.fg ? { title: screen.fg.title, process: screen.fg.process } : null, openWindows: screen.openWindows || [], focused: screen.focused || null, elements: screen.elements, visualElements: screen.visualElements, ocrElements: screen.ocrElements, ocrText: screen.ocrText || '', history: T.history, note, memory: this.d.memoryBlock(), playbookHint, learnedHint, compact: llm.provider === 'local' });
      const rs = new AgentStream();
      let said = 0;
      const onDelta = (piece) => { if (gen !== this.gen) return; for (const s of rs.feed(piece)) this.d.speak(s, said++ === 0); };
      const t0 = this.d.now();
      let raw;
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      let onRunAbortLlm = null;
      if (ac && runSignal) {
        if (runSignal.aborted) ac.abort();
        else { onRunAbortLlm = () => ac.abort(); runSignal.addEventListener('abort', onRunAbortLlm, { once: true }); }
      }
      this.abort = ac;
      const turns = [{ role: 'user', text: prompt }];

      // Select provider-tailored tools (Phase 1 & Phase 2)
      // llama.cpp's function-call decoder can duplicate a local Qwen tool name
      // (for example, `clickclick`).  Local models already receive the compact
      // one-action [DO:...] protocol below, which is parsed reliably and uses
      // less of the small 4K context.  Keep native tools for hosted providers.
      let providerTools = undefined;
      if (llm.provider === 'anthropic') {
        providerTools = getAnthropicTools();
      } else if (llm.provider === 'openai' || llm.provider === 'groq' || llm.provider === 'nvidia') {
        providerTools = getOpenAITools();
      } else if (llm.provider === 'gemini') {
        providerTools = getGeminiTools();
      }

      const useLocalJsonSchema = llm.provider === 'local' && process.env.NEXUS_LOCAL_JSON_SCHEMA === '1';
      try {
        raw = await withTimeout(
          llm.complete({
            system: llm.provider === 'local'
              ? (useLocalJsonSchema
                ? SYSTEM + '\n\nRespond strictly as a JSON object {"think":"...","action":"...","args":{...}}.'
                : LOCAL_ACTION_PROTOCOL)
              : SYSTEM,
            turns,
            imageDataUrl: screen.cap ? screen.cap.dataUrl : undefined,
            json: false,
            jsonSchema: useLocalJsonSchema ? buildLocalToolJsonSchema() : undefined,
            maxTokens: llm.provider === 'local' ? (T.contract.type === 'document' ? 1536 : 640) : 8192,
            temperature: T.retryTemp != null ? T.retryTemp : 0.15,
            thinking: llm.provider !== 'local',
            tools: providerTools,
            onDelta,
            signal: ac ? ac.signal : runSignal
          }),
          llm.provider === 'local' ? LOCAL_MODEL_TIMEOUT_MS : MODEL_TIMEOUT_MS,
          'model',
          ac ? ac.signal : runSignal
        );
      }
      catch (e) { if (gen !== this.gen || (e && e.name === 'AbortError')) return; this.d.log('model failed: ' + clip(e.message, 400)); this.finish('error', plainAskError(llm && llm.provider, e)); return; }
      finally {
        if (this.abort === ac) this.abort = null;
        if (onRunAbortLlm && runSignal) { try { runSignal.removeEventListener('abort', onRunAbortLlm); } catch (_) {} }
      }
      if (gen !== this.gen) return;
      for (const s of rs.end()) this.d.speak(s, said++ === 0);

      // A provider that did not stream hands the whole reply back at once:
      // read it through a fresh stream so it is spoken and parsed the same way.
      const rawText = (raw && typeof raw.text === 'string') ? raw.text : (typeof raw === 'string' ? raw : '');
      let reply = rs;
      if (!rs.raw && rawText) {
        reply = new AgentStream();
        for (const s of reply.feed(rawText).concat(reply.end())) this.d.speak(s, said++ === 0);
      }
      const tags = reply.tags();
      // Native tool calls can contain a finish summary. Declare prose before
      // dispatch so that finish calls don't hit the temporal dead zone below.
      let prose = reply.prose() || clip(String(rawText || '').replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '').replace(/(?:\[\s*THINK\b[^\]]*\]|^\s*THINK\s*:[^\n]*\n?)/gim, '').replace(/\[[^\]]*\]/g, ''), 200);

      // Phase 1: Native Tool Calling Dispatch
      const nativeCalls = (raw && Array.isArray(raw.toolCalls)) ? raw.toolCalls : [];
      if (nativeCalls.length > 0) {
        this.d.log('step ' + (T.steps + 1) + ' native tools called: ' + nativeCalls.map(t => t.name).join(', '));
        tags.actions = [];
        for (const tc of nativeCalls) {
          const act = mapToolCallToNEXUSAction(tc);
          if (!act) continue;
          if (act.done) {
            tags.done = true;
            if (act.args?.summary) prose = act.args.summary;
            tags.verified = act.args?.verified === true;
          } else {
            tags.actions.push(act);
          }
        }
      }

      prose = prose.replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '').replace(/(?:\[\s*THINK\b[^\]]*\]|^\s*THINK\s*:[^\n]*\n?)/gim, '').trim();
      const modelMs = this.d.now() - t0;
      this.d.log('step ' + (T.steps + 1) + ' model ' + modelMs + ' ms, window "' + clip(screen.fg && screen.fg.title, 60) + '", ' + screen.elements.length + ' controls: ' + clip(String(rawText || reply.raw || ''), 300));
      if (tags.think) this.d.log('step ' + (T.steps + 1) + ' think: ' + clip(tags.think, 200));
      // The contract retains the original user goal across retries.
      if (tags.muted) this.d.log('model wrote tool markup as text; the rest of that reply was dropped');
      if (tags.emptyType) { this.d.log('model sent an empty type; dropped'); T.note = 'You sent [DO:type] with no text. Never do that: if you do not know what the user wants typed, ask them in one sentence, with no action.'; }

      // Structured actions are the only executable model output. Never convert
      // ordinary prose into clicks, key presses, or typed text.
      const safetyChecks = typeof this.d.safetyChecks === "function" ? this.d.safetyChecks() !== false : true;
      if (tags.actions.length > 0) { T.parseRetries = 0; T.noActionRetries = 0; }
      // Re-observe after every action so the next decision uses the real result.
      if (tags.actions.length > 1) {
        tags.actions = tags.actions.slice(0, 1);
        T.note = "One action was run. Inspect the fresh screen before choosing the next action.";
      }

      // Carry out the actions in order; a card or a failure ends the chain.
      const ctx = { elements: screen.elements, ocrElements: screen.ocrElements || [], cap: screen.cap, originPhys: screen.originPhys, fg: screen.fg, focused: screen.focused || null, contract: T.contract, files: T.files, browser: T.browser || null, browserEndpoint: T.browserPolicy && T.browserPolicy.endpoint, extensionBridge: this.d.extensionBridge || null, target: T.target || null, signal: runSignal };
      const altHint = (() => {
        const ed = (ctx.elements || []).find((e) => /(?:edit|document|combobox|search)/i.test(String(e && e.type || '')) && !/address\s*(?:and|&)\s*search/i.test(String(e && e.name || '')));
        const ocrEd = (ctx.ocrElements || []).find((e) => /\b(?:search|type a message|message|chats)\b/i.test(String(e && e.name || '')));
        if (T.contract && T.contract.action === 'system_query') return 'use [DO:system_info {}]';
        if (ed) return 'use [DO:type_text {"id":' + ed.id + ',"text":"..."}] or [DO:click {"id":' + ed.id + '}]' + (T.contract && T.contract.type === 'document' && T.contract.action !== 'edit_document' ? ' or [DO:press_keys {"keys":"ctrl+n"}]' : '');
        if (ocrEd) return 'use [DO:click {"id":' + ocrEd.id + '}] or [DO:click {"x":...,"y":...}] on the screenshot';
        return 'pick a currently listed control/OCR id, click by normalized x,y from the screenshot, or [DO:press_keys {"keys":"alt+left"}]';
      })();
      const results = [];
      let halted = false, changed = null;
      for (const action of tags.actions) {
        if (gen !== this.gen) return;
        const key = action.name + ' ' + JSON.stringify(action.args || {});
        if ((T.cooldown.get(key) || 0) > T.steps) {
          const reason = 'that action (' + clip(key, 60) + ') is disabled on cooldown because it previously failed, drifted, or repeated; ' + altHint;
          this.d.log('blocked ' + action.name + ' (cooldown) -> ' + reason);
          results.push({ action: action.name, ok: false, report: reason, blocked: true });
          T.trajectory.record(action, { ok: false, blocked: true });
          T.failedStreak++;
          T.forceVisual = true;
          T.retryTemp = 0.25;
          T.note = reason;
          halted = true;
          break;
        }
        const permitted = taskGuard.validateAction(T.contract, T.guardState, action, ctx.elements, ctx.ocrElements, ctx.focused);
        if (!permitted.ok) {
          this.d.log('blocked ' + action.name + ' ' + JSON.stringify(action.args || {}) + ' -> ' + clip(permitted.reason, 180));
          results.push({ action: action.name, ok: false, report: permitted.reason, guarded: true, blocked: true });
          T.trajectory.record(action, { ok: false, blocked: true });
          T.cooldown.set(key, T.steps + 3);
          T.failedStreak++;
          T.forceVisual = true;
          T.retryTemp = 0.25;
          T.note = permitted.reason + ' Do not repeat this blocked action; choose a different approach.';
          halted = true;
          break;
        }
        const n = (T.repeats.get(key) || 0) + 1; T.repeats.set(key, n);
        const repeatedFail = n >= 2 && T.trajectory.hasRepeatedIneffective(action.name, JSON.stringify((action && action.args) || {}).slice(0, 80));
        if (n >= REPEAT_LIMIT || repeatedFail) {
          const reason = 'that same action repeated without making progress; instead, ' + altHint;
          this.d.log('blocked ' + action.name + ' (repeat) -> ' + reason);
          results.push({ action: action.name, ok: false, report: reason, blocked: true });
          T.trajectory.record(action, { ok: false, blocked: true });
          T.cooldown.set(key, T.steps + 3);
          T.failedStreak++;
          T.forceVisual = true;
          T.retryTemp = 0.25;
          T.note = reason;
          halted = true;
          break;
        }
        if (T.failed && T.failed.has(key)) {
          const reason = 'that exact action already failed; instead, ' + altHint;
          this.d.log('blocked ' + action.name + ' (already failed) -> ' + reason);
          results.push({ action: action.name, ok: false, report: reason, blocked: true });
          T.trajectory.record(action, { ok: false, blocked: true });
          T.cooldown.set(key, T.steps + 3);
          T.failedStreak++;
          T.forceVisual = true;
          T.retryTemp = 0.25;
          T.note = reason;
          halted = true;
          break;
        }
        const domId = action.args?.control_id ?? action.args?.id;
        const tab = screen.browser?.tabs?.[0];
        ctx.domTarget = action.name === 'dom_click' ? tab?.controls?.find(e => String(e.id) === String(domId)) : null;
        ctx.domUrl = tab?.url;
        if (action.name === 'dom_click' && (!ctx.domTarget?.name || ctx.domTarget.backendNodeId || !ctx.domUrl)) {
          this.finish('guarded','I could not verify the browser control.'); return;
        }
        const card = this.cardFor(action, ctx);
        if (card && (safetyChecks || card.mandatory !== false)) {
          const answered = await this.askFirst(card, action, gen);
          if (gen !== this.gen) return;
          if (!answered) { T.outcome = 'declined'; this.finish('declined', 'Okay, not doing that.'); return; }
        } else if (card && !safetyChecks) {
          this.d.log('safety checks off: approval bypassed for ' + action.name);
        }
        if (gen !== this.gen || runSignal?.aborted) return;
        if (this.d.handsOn?.() === false) { this.finish('guarded', 'Hands is off.'); return; }
        if (T.contract.type === 'communication' || card?.mandatory) {
          const recheck = async (focus) => {
            const fresh = await this.d.read({ signal: runSignal });
            if (gen !== this.gen || !sameDestination(ctx.fg, fresh.fg, T.contract) || runSignal?.aborted) return false;
            const before = taskGuard.elementFor(action, ctx.elements, []);
            const after = taskGuard.elementFor(action, fresh.elements, []);
            if ((action.args?.id ?? action.args?.element_id) != null && (!before || !after || after.name !== before.name || after.type !== before.type ||
              ['x','y','w','h'].some(k => before.rect?.[k] !== after.rect?.[k]))) return false;
            if (T.contract.type !== 'communication') return fresh.fg.title === ctx.fg.title;
            const check = communication.validate(T.contract, T.guardState, action, fresh.elements, fresh.focused);
            return check.ok && (!focus || (fresh.focused?.name === focus.name && check.expectedField === focus.name));
          };
          if (!await recheck()) { if (gen === this.gen) this.finish('guarded', 'The target changed. I stopped before acting.'); return; }
          if (gen !== this.gen || runSignal?.aborted || this.d.handsOn?.() === false) {
            if (gen === this.gen) this.finish('guarded', 'Hands stopped.');
            return;
          }
          ctx.expectedField = permitted.expectedField;
          ctx.replaceSearch = permitted.replaceSearch;
          ctx.validateField = recheck;
        }
        ctx.guardPoint = true;
        ctx.approvedButton = card?.mandatory && ['click','right_click','double_click'].includes(action.name)
          ? this.d.actions.findElement?.(action.args,ctx.elements,ctx.ocrElements)?.name : null;
        const r = await this.d.actions.run(action.name, action.args, ctx);
        if ((r && r.aborted) || (runSignal && runSignal.aborted) || gen !== this.gen) return;
        if (gen !== this.gen) return;
        const actionResult = Object.assign({ action: action.name }, r || {});
        results.push(actionResult);
        this.d.log('do ' + action.name + ' ' + JSON.stringify(action.args || {}) + ' -> ' + (actionResult.ok ? 'ok' : 'FAILED') + ': ' + clip(actionResult.report, 180));
        if (ctx.files) T.files = ctx.files;
        if (ctx.browser) T.browser = ctx.browser;
        if (ctx.target) T.target = ctx.target;
        if (T.contract.type === 'communication' && action.name === 'type') {
          T.draftReadBack = r.ok && r.verified === true;
          if (!T.draftReadBack) { this.finish('guarded', 'I could not verify the typed text. Check the field. I will not repeat it.'); return; }
        }
        if (r.guarded) { T.history.push({ prose, results, modelMs }); this.finish('guarded', r.report); return; }
        if (!r.ok) { (T.failed || (T.failed = new Set())).add(key); T.cooldown.set(key, T.steps + 3); T.failedStreak++; T.forceVisual = true; T.retryTemp = 0.25; if (typeof T.trajectory.record === 'function') T.trajectory.record(action, r); if (!T.note) T.note = r.report || clip(r.error || 'Last action did not succeed.', 140); halted = true; break; }
        T.failedStreak = 0;
        if (r.unverified && !r.opaque) {
          T.note = 'The text did not appear in the field. Inspect the screen before retrying.';
          halted = true;
          if (r.unverified) {
            const lastExec = (results && results.length && tags.actions && tags.actions[results.length - 1]) ? tags.actions[results.length - 1] : (tags.actions && tags.actions[0] ? tags.actions[0] : null);
      T.history.push({ stepNum: T.steps, action: lastExec ? { name: lastExec.name, args: lastExec.args } : null, prose, results, modelMs });
            T.steps++;
            this.finish('error', 'I stopped because I could not verify the text entered the field.');
            return;
          }
        } else if (r.opaque) {
          T.note = 'Custom field cannot report value via UIA; verify the screenshot or OCR text on this fresh screen before sending or finishing.';
        }
        const pressKeyNorm = action.name === 'press' ? String(action.args && action.args.keys || '').replace(/\s+/g, '').toLowerCase() : '';
        const isLauncherHotkey = action.name === 'press' && LAUNCHER_HOTKEY_RE.test(pressKeyNorm);
        if (r.ok && (OPENERS.has(action.name) || isLauncherHotkey)) {
          if (ctx.fg && ctx.fg.process) T.apps.add(String(ctx.fg.process).toLowerCase());
          if (ctx.target && ctx.target.process) T.apps.add(String(ctx.target.process).toLowerCase());
          if (isLauncherHotkey && LAUNCHER_HOTKEY_TARGETS[pressKeyNorm]) {
            for (const pName of LAUNCHER_HOTKEY_TARGETS[pressKeyNorm]) T.apps.add(pName);
          }
          if (action.name !== 'window_control' || /^(?:focus|restore|maximize|snap_left|snap_right)$/i.test(String(action.args && action.args.action || ''))) {
            T.openGrace = OPEN_GRACE_READS;
          }
          if (r.report && /not in front/i.test(r.report)) {
            T.note = 'The app was opened, but its window is not in front yet. Look at the screen or use open_app to bring it to the front before taking actions inside it.';
            halted = true;
            break;
          }
        }
        if (!r.noLook) changed = await this.settle(r, screen, gen);
        if (gen !== this.gen) return;
        actionResult.changed = changed;
        T.pendingCheck = { action, result: actionResult, screenBefore: screen, key };
        T.guardState = taskGuard.advance(T.contract, T.guardState, action, actionResult, ctx.elements, ctx.ocrElements);
        T.trajectory.record(action, actionResult);
      }
      const lastExec = (results && results.length && tags.actions && tags.actions[results.length - 1]) ? tags.actions[results.length - 1] : (tags.actions && tags.actions[0] ? tags.actions[0] : null);
      T.history.push({ stepNum: T.steps, action: lastExec ? { name: lastExec.name, args: lastExec.args } : null, prose, results, modelMs });
      T.steps++;
      T.spoke = said > 0;
      if (this.d.ledger) { try { this.d.ledger.record({ feature: 'hands', provider: llm.provider || '', outcome: results.every((x) => x.ok) ? 'ok' : 'step-failed', model: llm.model, ms: this.d.now() - startedStep, timings: { looked: t0 - startedStep, model_done: modelMs, first_speech: said ? 1 : null }, warm: typeof llm.warmHint === 'function' ? llm.warmHint() === true : undefined }); } catch (_) { /* never breaks a step */ } }

      // A clearly progressing task earns a few more steps, once.
      if (T.steps === T.budget - 2 && results.length && results.every((x) => x.ok) && T.budget < MAX_STEPS + EXTRA_STEPS) T.budget += 5;

      if (T.failedStreak >= 3) {
        const lastFailure = results.findLast ? results.findLast((r) => r && r.ok === false) : results.slice().reverse().find((r) => r && r.ok === false);
        this.finish('error', 'I stopped after three steps failed or were blocked in a row. ' + clip(lastFailure && lastFailure.report || 'The current screen did not provide a usable control.', 140));
        return;
      }

      if (tags.done && !halted) {
        if (T.contract.type === 'communication') {
          if (T.pendingCheck) continue;
          this.finish('guarded', 'The conversation or draft is still unverified. Nothing sent.'); return;
        }
        if (tags.verified !== true) {
          T.rejections++;
          if (T.rejections <= DONE_REJECTIONS) {
            T.note = 'Use the finish tool with verified=true only after checking the current screen and confirming the goal is complete.';
            continue;
          }
          this.finish('error', 'I could not confirm completion from the current screen.');
          return;
        }
        // Phase 3: Gate the finish tool!
        // The model must NOT call finish on the same turn it clicks/types/acts.
        // It must execute the action, inspect the resulting screen change, and verify completion on the next turn.
        if (results.length > 0 && results.some(r => ['click', 'double_click', 'right_click', 'type', 'press', 'open_app', 'open_url', 'open_file', 'scroll', 'dom_click', 'dom_type', 'dom_select', 'dom_scroll', 'uia_act', 'browser_tab'].includes(r.action))) {
          this.d.log('finish gated: actions executed on this turn; deferring completion to next turn for verification glance');
          T.note = 'Your action was executed on screen. Now visually verify on this fresh screen that the action succeeded completely before calling finish.';
          continue;
        }

        // Phase 3: Negative signal detection before believing finish
        const neg = detectNegativeSignals(screen);
        if (neg && T.rejections >= DONE_REJECTIONS) { this.finish('error', 'The screen still shows a problem. I stopped.'); return; }
        if (neg && T.rejections < DONE_REJECTIONS) {
          T.rejections++;
          T.note = 'Cannot finish: an error dialog or failure signal was detected on screen (' + clip(neg.text, 60) + '). Resolve it or report the issue.';
          continue;
        }

        // If no actions have ever been taken, reject premature done!
        const lastAction = [...T.history].reverse().find(h => h.results?.length)?.results?.at(-1);
        const hasVerifiedAction = lastAction?.ok && !lastAction.blocked && !lastAction.unverified && !lastAction.guarded && (lastAction.changed !== false || lastAction.verified || lastAction.noLook) && !T.noEffectStreak;
        if (!hasVerifiedAction) {
          if (T.rejections < DONE_REJECTIONS) {
            T.rejections++;
            T.note = 'You have not verified any action yet. Take one concrete action or explain what prevents progress; do not claim success.';
            continue;
          }
          this.finish('error', 'I could not verify that the requested task was completed.');
          return;
        }
        // Believe "done" only when the last action reported fine and, after a click, the screen moved.
        const lastRes = results.length ? results[results.length - 1] : null;
        const lastClick = lastRes && ['click', 'press', 'type'].includes(lastRes.action);
        if (lastClick && changed === false && T.rejections < DONE_REJECTIONS) { T.rejections++; T.note = 'You said done, but the screen did not change after that step. Check it actually worked.'; continue; }
        // Only reject finish on type if UIA explicitly returned false (opaque custom controls are visually verified on the next turn).
        if (lastRes && lastRes.action === 'type' && lastRes.unverified && !lastRes.opaque && T.rejections < DONE_REJECTIONS) { T.rejections++; T.note = 'You said done, but the text you typed could not be confirmed in the box. Look at the screen: if it is not there, type it again.'; continue; }
        const genericProse = !prose || /^(?:done|finished|completed|okay|ok)\.?$/i.test(prose.trim());
        const doneProse = (genericProse && tags.finishSummary) ? tags.finishSummary : (prose || tags.finishSummary || 'Done.');
        this.finish('ok', doneProse, { quiet: T.spoke && !genericProse });
        return;
      }
      if (!tags.actions.length) {
        if (tags.malformed && !halted && T.parseRetries < 2) {
          T.parseRetries++;
          T.retryTemp = 0.2;
          T.note = 'Your last [DO:...] action had invalid syntax. Return valid JSON such as [DO:click {"id":1}], [DO:press_keys {"keys":"ctrl+n"}], or [DO:system_info {}].';
          this.d.log('malformed [DO:...] syntax; nudging retry ' + T.parseRetries);
          continue;
        }
        if (!halted && T.steps > 0 && T.noActionRetries < 1 && !/\?\s*$/.test(prose)) {
          T.noActionRetries++;
          T.retryTemp = 0.2;
          T.note = 'You explained in prose without emitting a [DO:...] or [DONE:...] tag. Emit one concrete [DO:...] tag for the next step, or [DONE:...] if the task is finished.';
          this.d.log('missing [DO:...] tag mid-task; nudging retry ' + T.noActionRetries);
          continue;
        }
        // No action and no done: the model stopped to ask or to explain. That ends the task with its words.
        const readableProse = /[\p{L}\p{N}]{3}/u.test(prose) ? prose : 'I could not read a usable next step from the model, so I stopped without taking another action.';
        this.finish(halted ? 'stuck' : 'asked', readableProse || 'I need something from you before I can go on.', { quiet: T.spoke && !halted });
        return;
      }
    }
  }

  cardFor(action, ctx) {
    let targetName = '', fieldName = '', toName = '', fileName = '';
    try {
      // A type step names its box with text_target (its text is the words to
      // type); a click names it with text. Same lookup the action itself uses.
      if (action.name === 'click' || action.name === 'double_click' || action.name === 'right_click') { const el = this.d.actions.findElement ? this.d.actions.findElement({ id: action.args.id, text: action.args.text, near: action.args.near }, ctx.elements, ctx.ocrElements) : null; if (el) { targetName = el.name || ''; fieldName = el.name || ''; } }
      if (action.name === 'type') { const el = this.d.actions.findElement ? this.d.actions.findElement({ id: action.args.id, text: action.args.text_target, near: action.args.near }, ctx.elements, ctx.ocrElements) : null; if (el) { targetName = el.name || ''; fieldName = el.name || ''; } }
      if (action.name === 'drag') { const el = this.d.actions.findElement ? this.d.actions.findElement({ id: action.args.to_id, text: action.args.to_text }, ctx.elements, ctx.ocrElements) : null; if (el) toName = el.name || ''; }
      if (action.name === 'open_file') {
        const hit = ctx.files && ctx.files[Number(action.args.index) - 1];
        if (hit) fileName = hit.name || '';
        else if (action.args && action.args.path) fileName = require('path').basename(String(action.args.path));
      }
    } catch (_) { /* a name is a courtesy */ }
    if (action.name === 'dom_click') targetName = ctx.domTarget?.name || targetName;
    const card = this.d.consent.preview(action, { communication: ctx.contract?.type === 'communication', targetName, fieldName, toName, fileName, windowTitle: ctx.fg ? ctx.fg.title : '', nearby: '' });
    return card;
  }

  // The card by the Knot: Yes or Not now, or a spoken answer. Resolves true on yes.
  async askFirst(card, action, gen) {
    const T = this.task;
    this.setState('asking');
    const spoken = card.title + (card.detail ? ' ' + card.detail : '') + (card.firm ? ' Press Yes to go ahead.' : ' Say yes to go ahead.');
    this.d.send('guide:bubble', { text: card.title, hint: card.detail || '', kicker: 'ask first', anchor: 'knot', task: 'hands', actions: [{ id: 'hands-yes', label: 'Yes', primary: true }, { id: 'hands-no', label: 'Not now' }], sessionId: this.bubbleId(), speak: T.source === 'voice' ? spoken : undefined });
    const ans = await this.d.consent.pending.ask(card, action, {});
    if (gen !== this.gen) return false;
    this.setState('running');
    if (!ans.answered) { this.d.log('card ' + (ans.reason || 'unanswered')); return false; }
    this.d.log('card answered ' + (ans.yes ? 'yes' : 'no') + ' (' + ans.how + ')');
    return ans.yes;
  }

  // After an action: wait for the screen to move and hold still (watcher), up to
  // the action's own cap. A screen that has not moved at all by `giveUp` is not
  // going to (live 2026-10-11: clicks and page opens sat out their whole 4 to
  // 5 s cap on a screen that never changed). -> true (moved), false (did not),
  // null (no watcher).
  async settle(r, screen, gen) {
    const runSignal = this.runAbort ? this.runAbort.signal : undefined;
    if ((runSignal && runSignal.aborted) || gen !== this.gen) return null;
    const ms = Math.max(300, Number(r.settle) || 1500);
    const giveUpMs = Math.min(ms, Math.max(300, Number(r.giveUp) || Math.min(ms, 1200)));
    if (r.lookAfter) await abortableSleep(this.d.sleep, r.lookAfter, runSignal);
    if ((runSignal && runSignal.aborted) || gen !== this.gen) return null;
    if (!this.d.watcher) { await abortableSleep(this.d.sleep, Math.min(ms, 800), runSignal); return null; }
    const baseline = this.d.fingerprint && screen.cap ? this.d.fingerprint(screen.cap) : null;
    try { const out = await this.d.watcher.waitForChange(ms, baseline, () => gen !== this.gen || Boolean(runSignal && runSignal.aborted), { giveUpMs, signal: runSignal, displayId: screen.cap?.display?.id }); return Boolean(out.changed); }
    catch (_) { return null; }
  }

  finish(outcome, text, opts = {}) {
    const T = this.task;
    if (!T) return;
    T.outcome = outcome;
    if (outcome === 'ok' && this.d.appLearner && typeof this.d.appLearner.recordSuccess === 'function') {
      const proc = (T.target && T.target.process) || Array.from(T.apps || [])[0] || '';
      const steps = T.verifiedSteps || [];
      try { if (steps.length) this.d.appLearner.recordSuccess({ processName: steps.at(-1).processName || proc, contract: T.contract, steps }); } catch (_) {}
    }
    this.runAbort = null;
    this.d.retract();
    if (text) this.d.send('guide:bubble', { text, anchor: 'knot', task: 'hands', kicker: outcome === 'ok' ? 'done' : outcome === 'declined' || outcome === 'away' || outcome === 'guarded' ? 'stopped' : '', kind: outcome === 'error' ? 'error' : '', actions: [{ id: 'dismiss', label: 'OK' }], sessionId: this.bubbleId(), speak: T.source === 'voice' && !opts.quiet ? text : undefined });
    this.d.log('finish ' + outcome + ' after ' + T.history.length + ' steps: ' + clip(text, 80));
    this.gen++;
    this.state = 'idle';
    this.last = { goal: T.goal, request: T.request, source: T.source, outcome, steps: T.history.length, history: T.history.slice(-HISTORY_CARRY), endedAt: this.d.now() };
    this.task = null;
    this.d.send('guide:state', { state: 'idle', task: 'hands' });
    try { this.d.onActive(false); } catch (_) { /* a hook never breaks the loop */ }
  }
}

module.exports = { HandsAgent, isSwitcher, MAX_STEPS, EXTRA_STEPS, REPEAT_LIMIT, DONE_REJECTIONS, RESUME_WINDOW_MS };
