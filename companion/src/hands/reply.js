'use strict';
// The agent's streamed reply: spoken prose first, then tags.
//
//   [GOAL: find remote design jobs on indeed]   opens a task that runs until [DONE]
//   [DO:click {"id": 12}]                       an action; several may follow each other
//   [DONE]                                      the goal is met (checked before it is believed)
//
// Prose before the first tag streams to the voice as sentences; everything
// from the first tag on is parsed when the reply is complete. Malformed tags
// are dropped. Tool-call markup written as text mutes the rest.

const SENTENCE_END = /[.!?…]+["'”’)\]]*\s+/;
const { mapToolCallToNEXUSAction } = require('./tools');
const TAG_START = /(?:\[\s*(?:DO\s*:|DONE\b|GOAL\s*:|THINK\s*:)|<\s*(?:tool_call|think(?:ing)?)\b)/i;
const GOAL_OPEN = /\[\s*GOAL\b/i;
const GOAL_RE = /\[\s*GOAL\s*:\s*([^\]]{1,200})\]/i;
const THINK_START = /(?:\[\s*THINK\s*:|^\s*THINK\s*:|<\s*think(?:ing)?\s*>)/im;
const THINK_RE = /(?:\[\s*THINK\s*:\s*([\s\S]{1,1500}?)\s*\]|^\s*THINK\s*:\s*([^\n]{1,1500}))/im;
const XML_THINK_RE = /<\s*think(?:ing)?\s*>([\s\S]*?)<\/\s*think(?:ing)?\s*>/gi;
const XML_THINK_STRIP = /<\s*think(?:ing)?\s*>[\s\S]*?(?:<\/\s*think(?:ing)?\s*>|$)/gi;
const DONE_RE = /\[\s*DONE\s*\]/i;
const DO_HEAD = /\[\s*DO\s*:\s*([a-z][a-z_]{1,40})\s*/gi;
const TOOL_CALL_RE = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/gi;
const LEAK_RE = /<\s*(?:[\w-]+:)?(?:function_calls\s*>|invoke\s+name\s*=|parameter\s+name\s*=|tool_(?:use|code)\b)/i;
const MIN_CHUNK = 24;

function jsonEnd(raw, start) {
  let depth = 0, inString = false, escape = false;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (inString) { if (escape) escape = false; else if (c === '\\') escape = true; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true; else if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

function normalizeTagArgs(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  if (obj.x == null && obj.y != null && obj.id != null && (!Number.isInteger(Number(obj.id)) || Number(obj.id) === 0)) {
    obj.x = obj.id;
    delete obj.id;
  }
  return obj;
}

function parseTagJson(rawJson) {
  try {
    return normalizeTagArgs(JSON.parse(rawJson));
  } catch (_) {
    // Repair common small-VLM JSON hiccups: omitted "y": key, "id":0.42 + "y":0.1 -> "x":0.42, unquoted keys, trailing commas.
    let fixed = String(rawJson || '')
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":')
      .replace(/("x"\s*:\s*-?\d+(?:\.\d+)?\s*,\s*)(-?\d+(?:\.\d+)?)\s*(?=[},])/i, '$1"y":$2')
      .replace(/"id"\s*:\s*(0?\.\d+)(?=\s*,\s*"y"\s*:)/i, '"x":$1');
    try { return normalizeTagArgs(JSON.parse(fixed)); } catch (_) { return null; }
  }
}

// Every [DO:name {json}] in order, plus goal and done.
function parseTags(raw) {
  const s = String(raw || '');
  const out = { goal: null, think: null, done: false, actions: [], muted: false, emptyType: false, malformed: false };
  const leak = LEAK_RE.exec(s);
  const preLeak = leak ? s.slice(0, leak.index) : s;
  if (leak) out.muted = true;
  const xmlTh = [];
  XML_THINK_RE.lastIndex = 0;
  let xm;
  while ((xm = XML_THINK_RE.exec(preLeak))) {
    const chunk = String(xm[1] || '').replace(/\s+/g, ' ').trim();
    if (chunk) xmlTh.push(chunk);
  }
  const text = preLeak.replace(XML_THINK_STRIP, '').trim();
  const g = GOAL_RE.exec(text); if (g) out.goal = g[1].replace(/\s+/g, ' ').trim();
  const th = THINK_RE.exec(text);
  const inlineTh = th ? (th[1] || th[2] || '').replace(/\s+/g, ' ').trim() : '';
  if (inlineTh || xmlTh.length) out.think = (inlineTh || xmlTh.join(' ')).slice(0, 1500);
  out.done = DONE_RE.test(text);
  // A type with nothing to type is the model not knowing what the user wants
  // said (live 2026-10-11: [DO:type {"text": ""}]). It is dropped here and
  // flagged, so the agent tells the model to ask instead.
  const collapseActionName = (rawName) => {
    const clean = String(rawName || '').trim().toLowerCase();
    if (clean.length >= 6 && clean.length % 2 === 0) {
      const half = clean.slice(0, clean.length / 2);
      if (half + half === clean) return half;
    }
    return clean;
  };
  const push = (name, args) => {
    name = collapseActionName(name);
    if (name === 'finish' || name === 'finished') {
      out.done = true;
      if (args && args.summary) out.finishSummary = args.summary;
      if (args && Object.prototype.hasOwnProperty.call(args, 'verified')) out.verified = args.verified === true;
      return;
    }
    if (name === 'type_text') name = 'type';
    if (name === 'press_keys') name = 'press';
    if (name === 'type' && !String(args.text == null ? '' : args.text).trim()) {
      out.emptyType = true;
      return;
    }
    out.actions.push({ name, args });
  };
  const jsonCandidate = text.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').trim();
  if (jsonCandidate.startsWith('{') && jsonCandidate.endsWith('}')) {
    const jObj = parseTagJson(jsonCandidate);
    if (jObj && typeof jObj === 'object' && typeof jObj.action === 'string' && jObj.action.trim()) {
      if (!out.think && typeof jObj.think === 'string' && jObj.think.trim()) {
        out.think = jObj.think.replace(/\s+/g, ' ').trim().slice(0, 1500);
      }
      if (!out.goal && typeof jObj.goal === 'string' && jObj.goal.trim()) {
        out.goal = jObj.goal.replace(/\s+/g, ' ').trim().slice(0, 200);
      }
      const rawArgs = jObj.args && typeof jObj.args === 'object' && !Array.isArray(jObj.args) ? normalizeTagArgs({ ...jObj.args }) : {};
      const mapped = mapToolCallToNEXUSAction({ name: jObj.action.trim().toLowerCase(), args: rawArgs });
      if (mapped) push(mapped.name, mapped.args || {});
      return out;
    }
  }
  DO_HEAD.lastIndex = 0;
  let m;
  let sawDoTag = false;
  const BARE_KEYS = new Set(['enter', 'return', 'esc', 'escape', 'tab', 'backspace', 'delete', 'del', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown']);
  while ((m = DO_HEAD.exec(text))) {
    sawDoTag = true;
    const name = m[1].toLowerCase();
    const i = m.index + m[0].length;
    if (text[i] === ']') {
      if (BARE_KEYS.has(name)) push('press', { keys: name });
      else push(name, {});
      continue;
    }
    if (text[i] !== '{') continue;
    const end = jsonEnd(text, i);
    if (end < 0) break;
    const args = parseTagJson(text.slice(i, end));
    if (args && typeof args === 'object') push(name, args);
    DO_HEAD.lastIndex = end;
  }
  if (!out.actions.length) {
    const chordRe = /\[\s*DO\s*:\s*((?:ctrl|control|alt|shift)\+[a-z0-9+]{1,20})\s*\]/gi;
    let cm;
    while ((cm = chordRe.exec(text))) {
      sawDoTag = true;
      push('press', { keys: cm[1].toLowerCase() });
    }
  }
  if (!out.actions.length) {
    TOOL_CALL_RE.lastIndex = 0;
    let tc;
    while ((tc = TOOL_CALL_RE.exec(text))) {
      sawDoTag = true;
      const obj = parseTagJson(tc[1]);
      if (obj) {
        const name = String(obj && obj.name || '').toLowerCase();
        const args = (obj && (obj.arguments || obj.args)) || {};
        if (name && typeof args === 'object') push(name, args);
      }
    }
  }
  if (!out.actions.length && !out.done) {
    const thUi = text.match(/^\s*Thought\s*:\s*([\s\S]*?)(?=\bAction\s*:)/i);
    if (thUi && !out.think) out.think = thUi[1].replace(/\s+/g, ' ').trim().slice(0, 1500);
    const uiHead = text.match(/\bAction\s*:\s*([a-z_]+)\s*\(/i);
    let uiMatch = null;
    if (uiHead) {
      const openIdx = uiHead.index + uiHead[0].length - 1;
      let depth = 0, quote = '', esc = false, closeIdx = -1;
      for (let i = openIdx; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === quote) quote = '';
          continue;
        }
        if (ch === '\'' || ch === '"') quote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (depth === 0) { closeIdx = i; break; } }
      }
      if (closeIdx > openIdx) uiMatch = [uiHead[0], uiHead[1], text.slice(openIdx + 1, closeIdx)];
    }
    if (uiMatch) {
      const verb = collapseActionName(uiMatch[1]);
      const rawParams = uiMatch[2] || '';
      const boxMatch = rawParams.match(/\((\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\)/)
        || rawParams.match(/<\s*point\s*>\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*<\/\s*point\s*>/i);
      const normCoord = (val) => { const n = Number(val); return n > 1.5 ? +(n / 1000).toFixed(4) : n; };
      const ptArgs = boxMatch ? { x: normCoord(boxMatch[1]), y: normCoord(boxMatch[2]) } : {};
      const strParam = (key) => {
        const mStr = rawParams.match(new RegExp('\\b' + key + "\\s*=\\s*(['\"])((?:\\\\[\\s\\S]|(?!\\1)[\\s\\S])*)\\1", 'i'));
        return mStr ? mStr[2].replace(/\\(['"\\])/g, '$1') : '';
      };
      if (verb === 'click' || verb === 'left_single') push('click', ptArgs);
      else if (verb === 'left_double' || verb === 'double_click') push('click', Object.assign({ double: true }, ptArgs));
      else if (verb === 'right_single' || verb === 'right_click') push('click', Object.assign({ button: 'right' }, ptArgs));
      else if (verb === 'type') push('type', Object.assign({ text: strParam('content') || strParam('text') }, ptArgs));
      else if (verb === 'hotkey') push('press', { keys: (strParam('key') || strParam('keys')).trim().replace(/\s+/g, '+') });
      else if (verb === 'scroll') push('scroll', Object.assign({ direction: strParam('direction') || 'down' }, ptArgs));
      else if (verb === 'wait') push('wait', { seconds: 2 });
      else if (verb === 'finished' || verb === 'finish') push('finish', { summary: strParam('content') || strParam('summary') || 'Done.', verified: true });
    }
  }
  if (sawDoTag && !out.actions.length && !out.done && !out.emptyType) {
    out.malformed = true;
  }
  return out;
}

// Streams the prose that comes before the first tag, sentence by sentence.
class AgentStream {
  constructor() { this.buf = ''; this.raw = ''; this.pending = ''; this.spoken = []; this.tagged = false; this.ended = false; }
  feed(piece) {
    if (this.ended || !piece) return [];
    this.raw += piece;
    if (this.tagged) return [];
    this.buf += piece;
    const out = [];
    // The goal and think tags are bookkeeping/reasoning, not speech: once complete
    // they are cut out so the prose after keeps streaming without speaking markup.
    const g = this.buf.search(GOAL_OPEN);
    if (g >= 0) {
      const close = this.buf.indexOf(']', g);
      if (close < 0) { const head = this.buf.slice(0, g); this.pending += head; this.buf = this.buf.slice(g); out.push(...this.release(false)); return out; }
      this.buf = this.buf.slice(0, g) + this.buf.slice(close + 1);
    }
    for (;;) {
      const xmlIdx = this.buf.search(/<\s*think(?:ing)?\s*>/i);
      if (xmlIdx >= 0) {
        const endXml = this.buf.slice(xmlIdx).search(/<\/\s*think(?:ing)?\s*>/i);
        if (endXml < 0) {
          this.pending += this.buf.slice(0, xmlIdx);
          this.buf = this.buf.slice(xmlIdx);
          out.push(...this.release(false));
          return out;
        }
        const closeTagEnd = xmlIdx + endXml + this.buf.slice(xmlIdx + endXml).indexOf('>') + 1;
        this.buf = this.buf.slice(0, xmlIdx) + this.buf.slice(closeTagEnd);
        continue;
      }
      const thIdx = this.buf.search(THINK_START);
      if (thIdx >= 0) {
        const isBracket = this.buf[thIdx] === '[';
        const closeIdx = isBracket ? this.buf.indexOf(']', thIdx) : this.buf.indexOf('\n', thIdx);
        if (closeIdx < 0) {
          const head = this.buf.slice(0, thIdx);
          this.pending += head;
          this.buf = this.buf.slice(thIdx);
          out.push(...this.release(false));
          return out;
        }
        this.buf = this.buf.slice(0, thIdx) + this.buf.slice(closeIdx + 1);
        continue;
      }
      break;
    }
    if (!this.pending && !this.spoken.length && /^\s*(?:```(?:json)?\s*)?\{/i.test(this.buf)) {
      if (/^\s*(?:```(?:json)?\s*)?\{\s*"(?:think|action|args|goal)"/i.test(this.buf)) {
        this.tagged = true;
        this.buf = '';
        return out;
      }
      if (this.buf.length < 48) return out;
    }
    if (!this.pending && !this.spoken.length && /^\s*(?:Thought|Action)\s*:/i.test(this.buf)) {
      this.tagged = true;
      this.buf = '';
      return out;
    }
    const at = this.buf.search(TAG_START);
    if (at >= 0) { this.pending += this.buf.slice(0, at); this.buf = ''; this.tagged = true; out.push(...this.release(true)); return out; }
    // A lone "[" or "<" at the tail may be a tag starting: hold it.
    const tailB = this.buf.lastIndexOf('['), tailX = this.buf.lastIndexOf('<');
    const tail = Math.max(tailB, tailX);
    const safe = tail >= 0 && this.buf.length - tail < 12 ? tail : this.buf.length;
    this.pending += this.buf.slice(0, safe); this.buf = this.buf.slice(safe);
    out.push(...this.release(false));
    return out;
  }
  end() {
    if (this.ended) return [];
    this.ended = true;
    if (!this.tagged) {
      if (!this.pending && !this.spoken.length && /^\s*(?:```(?:json)?\s*)?\{/i.test(this.buf)) {
        const parsed = parseTags(this.raw);
        if (parsed.actions.length || parsed.done || parsed.emptyType) this.buf = '';
      }
      this.pending += this.buf;
      this.buf = '';
    }
    return this.release(true);
  }
  release(final) {
    const out = [];
    let chunk = '';
    for (;;) {
      const m = SENTENCE_END.exec(this.pending);
      if (!m) break;
      chunk += this.pending.slice(0, m.index + m[0].length);
      this.pending = this.pending.slice(m.index + m[0].length);
      if (chunk.trim().length >= MIN_CHUNK) { out.push(...this.emit(chunk)); chunk = ''; }
    }
    if (chunk) this.pending = chunk + this.pending;
    if (final) { out.push(...this.emit(this.pending)); this.pending = ''; }
    return out;
  }
  emit(text) {
    const t = String(text).replace(/\s+/g, ' ').trim();
    if (!t || LEAK_RE.test(t)) return [];
    this.spoken.push(t);
    return [t];
  }
  tags() { return parseTags(this.raw); }
  prose() {
    let p = this.spoken.join(' ').trim();
    p = p.replace(/(?:\[\s*THINK\b[^\]]*\]|^\s*THINK\s*:[^\n]*\n?)/gim, '').trim();
    return p;
  }
}

module.exports = { AgentStream, parseTags, jsonEnd };
