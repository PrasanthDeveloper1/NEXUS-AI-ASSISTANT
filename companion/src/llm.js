const DEBUG = false; // Set to false to disable debug logging
// LLM factory: OpenAI / Anthropic / Gemini behind one streaming interface.
// stream({ system, turns:[{role,text}], imageDataUrl, maxTokens, onToken, tools }) -> Promise<ResultWithToolCalls>

function stripDataUrl(dataUrl) {
  const m = /^data:(.+?);base64,(.*)$/s.exec(dataUrl || '');
  return m ? { mime: m[1], b64: m[2] } : null;
}

function makeResult(text, toolCalls = []) {
  const strText = String(text || '');
  if (!toolCalls || !toolCalls.length) {
    return strText;
  }
  return {
    text: strText,
    toolCalls: Array.isArray(toolCalls) ? toolCalls : [],
    toString() { return this.text; },
    [Symbol.toPrimitive](_hint) { return this.text; }
  };
}

// ── Gemini model fallback ──────────────────────────────────────────────
const GEMINI_FALLBACK_CHAIN = [
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
];
let _verifiedGeminiModel = null;

function isModelNotFound(err) {
  const msg = String((err && err.message) || err);
  return /\b404\b/.test(msg) && /not.found|no.longer|not.supported/i.test(msg);
}

function nextFallbackModel(currentModel) {
  const idx = GEMINI_FALLBACK_CHAIN.indexOf(currentModel);
  if (idx >= 0 && idx < GEMINI_FALLBACK_CHAIN.length - 1) {
    return GEMINI_FALLBACK_CHAIN[idx + 1];
  }
  for (const m of GEMINI_FALLBACK_CHAIN) {
    if (m !== currentModel) return m;
  }
  return GEMINI_FALLBACK_CHAIN[0];
}

// ── Thinking config ────────────────────────────────────────────────────
function flashThinkingConfig(allowThinking = false) {
  return { thinkingConfig: { thinkingBudget: allowThinking ? 1024 : 0 } };
}

async function resolveLocalEndpoint(model, signal = null) {
  const engine = require('../../src/llama-server');
  const state = await engine.ensureAndVerify(model, { signal });
  if (!state.ok || state.model !== model) throw new Error(state.error || 'Local model identity check failed.');
  if (state.port !== engine.PORT) throw new Error('Unexpected local AI port.');
  return { baseURL: 'http://127.0.0.1:' + state.port + '/v1', apiKey: engine.inferenceKey(), model };
}

    async function streamOpenAI({ apiKey, model, system, turns, imageDataUrl, maxTokens, temperature, onToken = () => { }, baseURL, signal, tools, jsonSchema, responseFormat }) {
      if (DEBUG) console.log('[DEBUG LLM] streamOpenAI called', { model, baseURL, hasImage: !!imageDataUrl, maxTokens, toolsCount: tools?.length });
      const OpenAI = require('openai');
      const client = new OpenAI({ apiKey, baseURL });
      const isGroq = typeof baseURL === 'string' && /groq\.com/i.test(baseURL);
      const useImage = imageDataUrl && !isGroq;
      const messages = [{ role: 'system', content: system }];
      turns.forEach((t, i) => {
        const last = i === turns.length - 1;
        if (last && useImage && t.role === 'user') {
          messages.push({
            role: 'user', content: [
              { type: 'text', text: t.text ?? t.content ?? '' },
              { type: 'image_url', image_url: { url: imageDataUrl } }
            ]
          });
        } else {
          messages.push({ role: t.role, content: t.text ?? t.content ?? '' });
        }
      });

      let openAITools = undefined;
      if (Array.isArray(tools) && tools.length > 0) {
        openAITools = tools.map(t => {
          if (t.type === 'function') return t;
          return {
            type: 'function',
            function: {
              name: t.name,
              description: t.description || '',
              parameters: t.parameters || t.input_schema || { type: 'object', properties: {} }
            }
          };
        });
      }

      const fmt = responseFormat || (jsonSchema ? {
        type: 'json_schema',
        json_schema: { name: 'nexus_action', strict: true, schema: jsonSchema }
      } : undefined);

      const local = baseURL?.startsWith('http://127.0.0.1:');
      const requestParams = {
        ...(local ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        model,
        messages,
        stream: true,
        max_tokens: local ? Math.min(2048, maxTokens || 512) : maxTokens,
        ...(Number.isFinite(temperature) ? { temperature } : {}),
        ...(openAITools ? { tools: openAITools, tool_choice: 'auto' } : {}),
        ...(fmt ? { response_format: fmt } : {})
      };

      const runAttempt = async (paramsToSend) => {
        const stream = await client.chat.completions.create(paramsToSend, signal ? { signal } : undefined);
        let full = '';
        let reasoning = '';
        const toolCallsMap = new Map();
        for await (const part of stream) {
          if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
          if (local && part.choices?.[0]?.finish_reason === 'length') throw new Error('Local response exceeded the output limit. Try a smaller step.');
          const delta = part.choices && part.choices[0] && part.choices[0].delta;
          if (delta && (delta.reasoning_content || delta.reasoning)) {
            reasoning += (delta.reasoning_content || delta.reasoning);
          }
          if (delta && delta.content) {
            full += delta.content;
            onToken(delta.content);
          }
          if (delta && delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!toolCallsMap.has(idx)) {
                toolCallsMap.set(idx, { id: tc.id || `call_${idx}`, name: tc.function?.name || '', rawArgs: '' });
              }
              const item = toolCallsMap.get(idx);
              if (tc.id) item.id = tc.id;
              if (tc.function?.name) item.name += tc.function.name;
              if (tc.function?.arguments) item.rawArgs += tc.function.arguments;
            }
          }
        }
        if (!local && reasoning.trim() && !/<\s*think(?:ing)?\s*>|\[\s*THINK\s*:/i.test(full)) {
          full = '<think>' + reasoning.trim() + '</think>\n' + full;
        }
        if (local && !full.trim() && !toolCallsMap.size) throw new Error('Local model produced no answer.');
        const toolCalls = [];
        const dedupeName = (raw) => {
          const s = String(raw || '').trim();
          if (s.length >= 4 && s.length % 2 === 0 && s.slice(0, s.length / 2) === s.slice(s.length / 2)) {
            return s.slice(0, s.length / 2);
          }
          return s;
        };
        for (const item of toolCallsMap.values()) {
          let args = {};
          try { args = JSON.parse(item.rawArgs || '{}'); } catch (_) { }
          toolCalls.push({ id: item.id, name: dedupeName(item.name), args });
        }
        if (DEBUG) console.log('[DEBUG LLM] streamOpenAI finished successfully, total length:', full.length, 'toolCalls:', toolCalls.length);
        if ((full.trim() || toolCalls.length > 0) && typeof baseURL === 'string' && /^http:\/\/127\.0\.0\.1:11435\b/i.test(baseURL)) {
          try {
            const path = require('path');
            const llamaServer = require(path.join(__dirname, '..', '..', 'src', 'llama-server'));
            if (llamaServer && typeof llamaServer.markInferenceSucceeded === 'function') {
              llamaServer.markInferenceSucceeded(model, Date.now() - t0, Number(new URL(baseURL).port));
            }
          } catch (_) { /* optional */ }
        }
        return makeResult(full, toolCalls);
      };

      if (DEBUG) console.log('[DEBUG LLM] streamOpenAI sending request to OpenAI SDK with messages count:', messages.length);
      const t0 = Date.now();
      try {
        return await runAttempt(requestParams);
      } catch (err) {
        const isSchemaReject = Boolean(requestParams.response_format) && !(signal && signal.aborted) &&
          (err && (err.status === 400 || /\b400\b|response_format|json_schema|grammar/i.test(String(err.message || ''))));
        if (isSchemaReject) {
          if (DEBUG) console.warn('[DEBUG LLM] response_format rejected (400), retrying without schema:', err.message);
          const fallbackParams = Object.assign({}, requestParams);
          delete fallbackParams.response_format;
          return await runAttempt(fallbackParams);
        }
        if (DEBUG) console.error('[DEBUG LLM] streamOpenAI error:', err);
        throw err;
      }
    }

    async function streamAnthropic({ apiKey, model, system, turns, imageDataUrl, maxTokens, onToken = () => { }, effort, signal, onUsage, assignment, tools }) {
      if (DEBUG) console.log('[DEBUG LLM] streamAnthropic called', { model, hasImage: !!imageDataUrl, maxTokens, toolsCount: tools?.length });
      const Anthropic = require('@anthropic-ai/sdk');
      const client = new Anthropic({ apiKey, ...(assignment ? { maxRetries: 0, timeout: 60000 } : {}) });
      const messages = turns.map((t, i) => {
        const last = i === turns.length - 1;
        if (last && imageDataUrl && t.role === 'user') {
          const img = stripDataUrl(imageDataUrl);
          const content = [];
          if (img) content.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.b64 } });
          content.push({ type: 'text', text: t.text });
          return { role: 'user', content };
        }
        return { role: t.role, content: t.text };
      });

      let anthropicTools = undefined;
      if (Array.isArray(tools) && tools.length > 0) {
        anthropicTools = tools.map((t, idx) => {
          const isLast = idx === tools.length - 1;
          const schema = t.input_schema || t.parameters || { type: 'object', properties: {} };
          const item = {
            name: t.name,
            description: t.description || '',
            input_schema: schema
          };
          if (isLast) {
            item.cache_control = { type: 'ephemeral' };
          }
          return item;
        });
      }

      // System prompt caching: ephemeral cache control on static system prompt
      const cachedSystem = system
        ? [{ type: 'text', text: String(system), cache_control: { type: 'ephemeral' } }]
        : undefined;

      const request = {
        model,
        max_tokens: assignment ? Number(maxTokens) || 4096 : Math.max(Number(maxTokens) || 0, 4096),
        system: cachedSystem,
        messages,
        stream: true,
        ...(anthropicTools ? { tools: anthropicTools, tool_choice: { type: 'auto' } } : {})
      };
      if (effort && !/haiku/i.test(model)) request.output_config = { effort: String(effort) };

      if (DEBUG) console.log('[DEBUG LLM] streamAnthropic sending request to Anthropic SDK with messages count:', messages.length);
      try {
        const stream = await client.messages.create(request, { signal });
        let full = '';
        let usage = {}, stopReason = '';
        const toolCalls = [];
        let currentTool = null;

        for await (const ev of stream) {
          if (ev.type === 'message_start' && ev.message?.usage) {
            usage = { ...usage, ...ev.message.usage };
          }
          if (ev.type === 'message_delta') {
            usage = { ...usage, ...ev.usage };
            stopReason = ev.delta?.stop_reason || stopReason;
            if (onUsage && usage.input_tokens != null && usage.output_tokens != null) {
              onUsage(usage);
            }
          }
          if (ev.type === 'content_block_start') {
            if (ev.content_block && ev.content_block.type === 'tool_use') {
              currentTool = {
                id: ev.content_block.id,
                name: ev.content_block.name,
                rawArgs: ''
              };
            }
          }
          if (ev.type === 'content_block_delta') {
            if (ev.delta && ev.delta.type === 'text_delta') {
              full += ev.delta.text;
              onToken(ev.delta.text);
            } else if (ev.delta && ev.delta.type === 'input_json_delta' && currentTool) {
              currentTool.rawArgs += ev.delta.partial_json;
            }
          }
          if (ev.type === 'content_block_stop') {
            if (currentTool) {
              let args = {};
              try { args = JSON.parse(currentTool.rawArgs || '{}'); } catch (_) { }
              toolCalls.push({ id: currentTool.id, name: currentTool.name, args });
              currentTool = null;
            }
          }
        }

        if (usage.cache_read_input_tokens || usage.cache_creation_input_tokens) {
          console.log(`[llm] Anthropic cache hit: read=${usage.cache_read_input_tokens || 0}, created=${usage.cache_creation_input_tokens || 0}, input=${usage.input_tokens}, output=${usage.output_tokens}`);
        }

        if (assignment && stopReason && stopReason !== 'end_turn') {
          throw new Error('incomplete model reply: ' + stopReason);
        }
        if (DEBUG) console.log('[DEBUG LLM] streamAnthropic finished successfully, total length:', full.length, 'toolCalls:', toolCalls.length);
        return makeResult(full, toolCalls);
      } catch (err) {
        if (DEBUG) console.error('[DEBUG LLM] streamAnthropic error:', err);
        throw err;
      }
    }

    async function streamGemini(args) {
      const { apiKey, system, turns, imageDataUrl, maxTokens, onToken = () => { }, signal, json, onUsage, assignment, tools } = args;
      let model = _verifiedGeminiModel || args.model || 'gemini-3.8-flash';
      if (DEBUG) console.log('[DEBUG LLM] streamGemini called', { model, hasImage: !!imageDataUrl, maxTokens });
      const { GoogleGenAI } = require('@google/genai');
      const ai = new GoogleGenAI({ apiKey });
      const contents = turns.map((t, i) => {
        const last = i === turns.length - 1;
        const parts = [{ text: t.text }];
        if (last && imageDataUrl && t.role === 'user') {
          const img = stripDataUrl(imageDataUrl);
          if (img) parts.push({ inlineData: { mimeType: img.mime, data: img.b64 } });
        }
        return { role: t.role === 'assistant' ? 'model' : 'user', parts };
      });

      let geminiTools = undefined;
      if (Array.isArray(tools) && tools.length > 0) {
        geminiTools = [{
          functionDeclarations: tools.map(t => ({
            name: t.name,
            description: t.description || '',
            parameters: t.parameters || t.input_schema || { type: 'object', properties: {} }
          }))
        }];
      }

      const runStream = async (targetModel) => {
        const config = { systemInstruction: system };
        if (signal) config.abortSignal = signal;
        if (maxTokens) config.maxOutputTokens = Math.max(Number(maxTokens) || 0, 1024);
        if (json) config.responseMimeType = 'application/json';
        if (!assignment && /flash/i.test(String(targetModel))) Object.assign(config, flashThinkingConfig(Boolean(args.thinking)));
        if (geminiTools) config.tools = geminiTools;

        const stream = await ai.models.generateContentStream({ model: targetModel, contents, config });
        let full = '';
        let lastFinishReason = 'UNKNOWN';
        let usage = null;
        const toolCalls = [];

        for await (const chunk of stream) {
          if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
          const t = chunk && chunk.text;
          if (t) { full += t; onToken(t); }
          if (chunk && chunk.functionCalls && Array.isArray(chunk.functionCalls)) {
            for (const fc of chunk.functionCalls) {
              toolCalls.push({ name: fc.name, args: fc.args || {} });
            }
          }
          if (chunk && chunk.candidates && chunk.candidates[0] && chunk.candidates[0].finishReason) {
            lastFinishReason = chunk.candidates[0].finishReason;
          }
          const u = chunk && chunk.usageMetadata;
          if (u && Number.isFinite(u.promptTokenCount) && Number.isFinite(u.candidatesTokenCount)) {
            usage = { input_tokens: u.promptTokenCount, output_tokens: u.candidatesTokenCount };
          }
        }
        if (usage && onUsage) onUsage(usage);
        if (assignment && lastFinishReason && !/^(STOP|UNKNOWN)$/.test(lastFinishReason)) {
          throw new Error('incomplete model reply: ' + lastFinishReason);
        }
        _verifiedGeminiModel = targetModel;
        return makeResult(full, toolCalls);
      };

      try {
        return await runStream(model);
      } catch (err) {
        if (isModelNotFound(err)) {
          const fallback = nextFallbackModel(model);
          console.log('[llm] streamGemini: ' + model + ' 404, falling back to ' + fallback);
          return await runStream(fallback);
        }
        if (DEBUG) console.error('[DEBUG LLM] streamGemini error:', err);
        throw err;
      }
    }

    async function completeGemini(args) {
      const { apiKey, system, imageDataUrl, maxTokens, json, onDelta, signal, tools } = args;
      let model = _verifiedGeminiModel || args.model || 'gemini-3.8-flash';
      const { GoogleGenAI } = require('@google/genai');
      const ai = new GoogleGenAI({ apiKey });
      const contents = args.turns.map((t, i) => {
        const last = i === args.turns.length - 1;
        const parts = [{ text: t.text }];
        if (last && imageDataUrl && t.role === 'user') {
          const img = stripDataUrl(imageDataUrl);
          if (img) parts.push({ inlineData: { mimeType: img.mime, data: img.b64 } });
        }
        return { role: t.role === 'assistant' ? 'model' : 'user', parts };
      });

      let geminiTools = undefined;
      if (Array.isArray(tools) && tools.length > 0) {
        geminiTools = [{
          functionDeclarations: tools.map(t => ({
            name: t.name,
            description: t.description || '',
            parameters: t.parameters || t.input_schema || { type: 'object', properties: {} }
          }))
        }];
      }

      const runCall = async (targetModel) => {
        const config = { systemInstruction: system, maxOutputTokens: Math.max(Number(maxTokens) || 0, 1024), temperature: args.temperature != null ? args.temperature : 0.2 };
        if (/flash/i.test(String(targetModel))) Object.assign(config, flashThinkingConfig(Boolean(args.thinking)));
        if (json) config.responseMimeType = 'application/json';
        if (signal) config.abortSignal = signal;
        if (geminiTools) config.tools = geminiTools;

        if (typeof onDelta === 'function' && !json) {
          const doStream = async () => {
            const stream = await ai.models.generateContentStream({ model: targetModel, contents, config });
            let full = '';
            const toolCalls = [];
            for await (const chunk of stream) {
              if (signal && signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
              const t = chunk && chunk.text;
              if (t) { full += t; onDelta(t); }
              if (chunk && chunk.functionCalls && Array.isArray(chunk.functionCalls)) {
                for (const fc of chunk.functionCalls) {
                  toolCalls.push({ name: fc.name, args: fc.args || {} });
                }
              }
            }
            _verifiedGeminiModel = targetModel;
            return makeResult(full, toolCalls);
          };
          try {
            return await doStream();
          } catch (e) {
            if (signal && signal.aborted) throw e;
            if (/\b(?:429|503|RESOURCE_EXHAUSTED|UNAVAILABLE)\b/i.test(String(e && e.message || e))) {
              await new Promise((resolve, reject) => {
                if (signal && signal.aborted) { const a = new Error('aborted'); a.name = 'AbortError'; reject(a); return; }
                const t = setTimeout(() => { cleanup(); resolve(); }, 3500);
                const onAb = () => { clearTimeout(t); cleanup(); const a = new Error('aborted'); a.name = 'AbortError'; reject(a); };
                const cleanup = () => { if (signal) { try { signal.removeEventListener('abort', onAb); } catch (_) { } } };
                if (signal) { try { signal.addEventListener('abort', onAb, { once: true }); } catch (_) { } }
              });
              if (signal && signal.aborted) { const a = new Error('aborted'); a.name = 'AbortError'; throw a; }
              return await doStream();
            }
            throw e;
          }
        }
        const res = await ai.models.generateContent({ model: targetModel, contents, config });
        _verifiedGeminiModel = targetModel;
        const toolCalls = [];
        if (res && res.functionCalls && Array.isArray(res.functionCalls)) {
          for (const fc of res.functionCalls) {
            toolCalls.push({ name: fc.name, args: fc.args || {} });
          }
        }
        const text = (res && typeof res.text === 'string') ? res.text : (res && res.text) || '';
        return makeResult(text, toolCalls);
      };

      try {
        return await runCall(model);
      } catch (e) {
        if (isModelNotFound(e)) {
          const fallback = nextFallbackModel(model);
          console.log('[llm] completeGemini: ' + model + ' 404, falling back to ' + fallback);
          return await runCall(fallback);
        }
        throw e;
      }
    }

    function createLLM(settings) {
      const envClaude = settings.provider === 'anthropic' && process.env.NUS_COMPANION_CLAUDE_API === '1' && !!process.env.ANTHROPIC_API_KEY;
      const provider = envClaude ? 'anthropic' : (settings.provider || 'local');
      const enabled = settings.enabledProviders || {};
      const isEnabled = enabled[provider] !== false;
      const keys = settings.apiKeys || {};
      const apiKey = envClaude ? process.env.ANTHROPIC_API_KEY : (keys[provider] || (provider === 'local' ? 'nexus-standalone' : ''));
      const tier = settings.smart ? 'smart' : 'fast';
      const model = envClaude ? (process.env.NUS_COMPANION_CLAUDE_MODEL || 'claude-sonnet-5') : (((settings.models && settings.models[provider]) || {})[tier] || (provider === 'local' ? 'qwen3.5:4b' : ''));

      const maxTokens = 4096;

      const isReady = isEnabled && (provider === 'local' ? true : (!!apiKey && !!model));

      if (DEBUG) console.log('[DEBUG LLM] createLLM initialized:', { provider, model, isKeyPresent: !!apiKey, ready: isReady });

      return {
        provider, model, apiKey,
        ready: isReady,
        disabled: !isEnabled,
        async stream(params) {
          if (!isEnabled) throw new Error((provider === 'local' ? 'Local AI' : provider) + ' is turned off in Settings.');
          if (DEBUG) console.log('[DEBUG LLM] stream() invoked for provider:', provider);
          const args = { apiKey, model, maxTokens, ...params };
          if (provider === 'local') {
            const ep = await resolveLocalEndpoint(model, args.signal);
            return streamOpenAI({ ...args, model: ep.model || model, apiKey: ep.apiKey, baseURL: ep.baseURL });
          }
          if (provider === 'openai') return streamOpenAI(args);
          if (provider === 'groq') return streamOpenAI({ ...args, baseURL: 'https://api.groq.com/openai/v1' });
          if (provider === 'nvidia') return streamOpenAI({ ...args, baseURL: 'https://integrate.api.nvidia.com/v1' });
          if (provider === 'anthropic') return streamAnthropic(args);
          if (provider === 'gemini') return streamGemini(args);
          throw new Error('unknown provider: ' + provider);
        },
        async complete(params) {
          if (!isEnabled) throw new Error((provider === 'local' ? 'Local AI' : provider) + ' is turned off in Settings.');
          const args = { apiKey, maxTokens: params.maxTokens || 512, ...params, model: params.model || model, onToken: params.onToken || params.onDelta || (() => { }) };
          if (provider === 'gemini') return completeGemini(args);
          if (provider === 'groq') return streamOpenAI({ ...args, baseURL: 'https://api.groq.com/openai/v1' });
          if (provider === 'local') {
            const ep = await resolveLocalEndpoint(model, args.signal);
            return streamOpenAI({ ...args, model: ep.model || args.model, apiKey: ep.apiKey, baseURL: ep.baseURL });
          }
          if (provider === 'openai') return streamOpenAI(args);
          if (provider === 'nvidia') return streamOpenAI({ ...args, baseURL: 'https://integrate.api.nvidia.com/v1' });
          if (provider === 'anthropic') return streamAnthropic(args);
          throw new Error('unknown provider: ' + provider);
        }
      };
    }

    module.exports = { createLLM, streamOpenAI };
