(() => {
  'use strict';
  const api = window.home;
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let view = 'start', saved = 'history', selectedSession = null, currentStatus = null, currentSettings = null, searchSeq = 0;
  const titles = { start: 'Dashboard', map: 'Map', saved: 'Saved', folders: 'Folders', settings: 'Settings' };
  // Apple review fix 7: a plain "Saved" is a toast that fades after 3 s; an
  // error stays, next to the control that caused it when there is one.
  let toastTimer = null;
  function toast(text) { const t = $('#toast'); clearTimeout(toastTimer); t.textContent = text || ''; t.hidden = !text; if (text) toastTimer = setTimeout(() => { t.hidden = true; }, 3000); }
  function notice(text, error = false) { if (!error) { clearNotice(); toast(text); return; } $('#notice').textContent = text; $('#notice').classList.add('error'); }
  function clearNotice() { $('#notice').textContent = ''; $('#notice').classList.remove('error'); $$('.row-error').forEach(el => el.remove()); }
  const ROW = '.key-row,.check,.field,.memory-import,.memory-form,.folder-actions,.start-actions,.item-head,form';
  const rowOf = el => el && el.closest ? el.closest(ROW) : null;
  function rowError(el, text) { const row = rowOf(el); if (!row || !row.closest('main')) return false; const next = row.nextElementSibling; const p = next && next.classList.contains('row-error') ? next : document.createElement('p'); p.className = 'row-error'; p.setAttribute('role', 'alert'); p.textContent = text; row.after(p); return true; }
  async function run(fn, button) {
    if (button && button.tagName === 'BUTTON') button.disabled = true;
    try { const r = await fn(); const row = rowOf(button), next = row && row.nextElementSibling; if (next && next.classList.contains('row-error')) next.remove(); return r; }
    catch (e) { const text = String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /,''); if (!rowError(button, text)) notice(text, true); }
    finally { if (button && button.tagName === 'BUTTON') button.disabled = false; }
  }
  const chord = s => String(s || 'Unavailable').replace(/CommandOrControl|Control/g,'Ctrl').replace(/Return/g,'Enter');
  function paintLocalAi(local, s) {
    const cfg = s || currentSettings || {};
    const enabled = cfg.enabledProviders || {};
    const localEnabled = enabled.local !== false;
    const localActive = !cfg.provider || cfg.provider === 'local';
    const info = local || {};
    const stateEl = $('#local-state');
    const noteEl = $('#local-status');
    const dashEl = $('#d-local');
    if (stateEl) {
      stateEl.classList.remove('set', 'ok', 'bad');
      if (!localEnabled) {
        stateEl.textContent = 'Off';
        if (noteEl) noteEl.textContent = 'Local AI is turned off.';
      } else if (info.starting) {
        stateEl.textContent = 'Loading…';
        stateEl.classList.add('set');
        if (noteEl) noteEl.textContent = 'Loading local model (' + (info.model || info.alias || 'Qwen3-VL') + ') and verifying automatically…';
      } else if (info.verifying) {
        stateEl.textContent = 'Verifying…';
        stateEl.classList.add('set');
        if (noteEl) noteEl.textContent = 'Server started; verifying local model inference automatically…';
      } else if (info.ready && info.verified) {
        const prefix = localActive ? 'Active' : 'Ready';
        stateEl.textContent = prefix + ' · Verified' + (info.verifyMs != null ? ' (' + info.verifyMs + ' ms)' : '');
        stateEl.classList.add('set', 'ok');
        if (noteEl) noteEl.textContent = info.backend === 'NEXUS llama.cpp'
          ? 'Verified local model ready on 127.0.0.1:11435 · ' + (info.model || info.alias || 'model loaded')
          : 'Verified local AI server responding on 127.0.0.1:11434.';
      } else if (info.ready) {
        stateEl.textContent = (localActive ? 'Active · ' : 'Ready · ') + (info.backend || 'Local');
        stateEl.classList.add('set', 'ok');
        if (noteEl) noteEl.textContent = (info.backend || 'Local AI') + ' connected on localhost.';
      } else {
        stateEl.textContent = info.available ? 'Failed' : 'Model unavailable';
        if (info.available || info.externalReady) stateEl.classList.add('set');
        stateEl.classList.add('bad');
        if (noteEl) noteEl.textContent = info.error || (info.available ? 'Model assets found; the inference server failed to start.' : 'Local model assets are not installed.');
      }
    }
    if (dashEl) {
      dashEl.classList.remove('ok', 'bad');
      if (!localEnabled) {
        dashEl.hidden = true;
        dashEl.textContent = '';
      } else {
        dashEl.hidden = false;
        if (info.starting) {
          dashEl.textContent = 'Local AI: Loading ' + (info.model || 'local LLM') + ' and verifying automatically…';
        } else if (info.verifying) {
          dashEl.textContent = 'Local AI: Verifying model inference…';
        } else if (info.ready && info.verified) {
          dashEl.textContent = 'Local AI: Verified & ready (' + (info.model || info.alias || 'local model') + (info.verifyMs != null ? ' · ' + info.verifyMs + ' ms' : '') + ')';
          dashEl.classList.add('ok');
        } else if (info.ready) {
          dashEl.textContent = 'Local AI: Ready (' + (info.backend || 'localhost') + ')';
          dashEl.classList.add('ok');
        } else {
          dashEl.textContent = 'Local AI not loaded: ' + (info.error || 'Server failed to start');
          dashEl.classList.add('bad');
        }
      }
    }
  }
  function paintOptimizer(opt) {
    const badge = $('#optimizer-tier');
    const noteEl = $('#optimizer-status');
    const btn = $('#calibrate-pc');
    const installModelBtn = $('#install-matched-model');
    const installVulkanBtn = $('#install-vulkan-btn');
    if (!badge || !noteEl) return;
    const info = opt || {};
    badge.classList.remove('set', 'ok', 'bad');
    if (info.running || info.installing) {
      badge.textContent = (info.installing ? 'Downloading ' : 'Scanning ') + (info.pct || 0) + '%';
      badge.classList.add('set');
      noteEl.textContent = info.detail || 'Running 15s hardware scan & memory benchmark...';
      if (btn) btn.disabled = true;
      if (installModelBtn) installModelBtn.disabled = true;
      if (installVulkanBtn) installVulkanBtn.disabled = true;
      return;
    }
    if (btn) btn.disabled = false;
    if (installModelBtn) installModelBtn.disabled = false;
    if (installVulkanBtn) installVulkanBtn.disabled = false;
    const p = info.profile;
    if (p) {
      const speed = p.benchmark && p.benchmark.tokensPerSec ? ' · ' + p.benchmark.tokensPerSec + ' tok/s' : '';
      const mode = p.onBattery ? ' · Battery Saver' : '';
      badge.textContent = 'Tier ' + p.tier + ' · ' + String(p.backend || 'cpu').toUpperCase();
      badge.classList.add('set', 'ok');
      noteEl.textContent = p.tierName + ' · ' + (p.primaryGpuName || 'CPU') + ' (' + (p.totalVramMB ? (p.totalVramMB / 1024).toFixed(1) + ' GB VRAM' : (p.hardwareSummary?.ramGB || '?') + ' GB RAM') + ') · ctx ' + p.context + ' (' + p.kvType + ')' + speed + mode;
      if (installModelBtn) {
        const recAlias = p.modelAlias === 'qwen3.5:4b' ? p.modelAlias : p.tier <= 1 ? 'qwen3-vl:2b' : p.tier >= 4 ? 'qwen3-vl:8b' : 'qwen3-vl:4b';
        const needsModel = !p.modelPath || (p.tier <= 1 && !/2b/i.test(p.modelAlias || '')) || (p.tier >= 4 && !/8b/i.test(p.modelAlias || ''));
        installModelBtn.hidden = !needsModel;
        installModelBtn.dataset.alias = recAlias;
        installModelBtn.textContent = p.modelPath ? ('Switch to ' + recAlias) : ('Install ' + recAlias);
      }
      if (installVulkanBtn) {
        installVulkanBtn.hidden = !(p.backend === 'cpu' && !p.vulkanFallbackAvailable);
      }
    } else if (info.stage === 'error') {
      badge.textContent = 'Retry';
      badge.classList.add('bad');
      noteEl.textContent = info.detail || 'Calibration failed; click Calibrate PC (15s) to retry.';
      if (installModelBtn) installModelBtn.hidden = true;
      if (installVulkanBtn) installVulkanBtn.hidden = true;
    } else {
      badge.textContent = 'Not calibrated';
      noteEl.textContent = 'Click Calibrate PC (15s) to tune VRAM, context, voice, and capture settings.';
      if (installModelBtn) installModelBtn.hidden = true;
      if (installVulkanBtn) installVulkanBtn.hidden = true;
    }
  }
  function paintStatus(s) {
    currentStatus = s;
    if (s.version) $('#app-version').textContent = s.version;
    $('#companion-state').textContent = s.capturing ? 'Listening to a session' : s.running ? 'NEXUS is ready' : 'NEXUS is off';
    $('#capture-toggle').textContent = s.capturing ? 'Stop listening' : 'Start listening';
    if (s.voice) paintVoice(s.voice);
    if (s.localAI) paintLocalAi(s.localAI, currentSettings);
  }
  // The Knot's own voice row: the switch reflects the setting; the note says
  // installed, downloading (with progress), or how big the one-time download is.
  function paintVoice(v) {
    const box = $('#own-voice'), note = $('#own-voice-note'), prog = $('#own-voice-progress');
    if (!box) return;
    box.checked = v.voice !== 'system';
    if (v.downloading) {
      const pct = v.downloading.total ? Math.round(100 * v.downloading.got / v.downloading.total) : 0;
      prog.hidden = false; prog.textContent = 'Downloading the voice… ' + pct + '% (' + Math.round(v.downloading.got / 1048576) + ' of ' + Math.round(v.downloading.total / 1048576) + ' MB)';
      box.disabled = true;
      return;
    }
    box.disabled = false; prog.hidden = true;
    note.textContent = v.installed ? (v.ready ? 'Fable is loaded and speaking.' : 'Fable is installed. It loads the moment you press the talk key.') : 'Fable, a soft British voice that runs on this computer. One download of about ' + Math.round((v.modelBytes || 349906910) / 1048576) + ' MB the first time; nothing leaves your machine. Off, the Windows voice speaks.';
  }
  $('#own-voice').onchange = e => run(async () => {
    const on = e.target.checked;
    if (!on) { await api.settingsSet({ voice: 'system' }); paintVoice(await api.voiceStatus()); notice('Back to the Windows voice.'); return; }
    let v = await api.voiceStatus();
    if (!v.installed) { notice('Downloading Fable. The switch turns on by itself when it is in.'); v = await api.voiceInstall('fable'); }
    if (v.installed) { await api.settingsSet({ voice: 'fable' }); notice('Fable is on.'); }
    paintVoice(await api.voiceStatus());
  });
  api.on('home:voice', v => paintVoice(v));
  async function setView(next) {
    view = next;
    $$('.view').forEach(el => el.classList.toggle('active',el.id==='view-'+next));
    $$('nav button').forEach(el => { el.classList.toggle('active',el.dataset.view===next); if(el.dataset.view===next)el.setAttribute('aria-current','page'); else el.removeAttribute('aria-current'); });
    $('#view-title').textContent=titles[next];
    document.body.classList.toggle('home-view',next==='start');
    clearNotice(); toast('');
    if(next==='start'){await renderStart();await homeView.refresh();}
    else if(next==='settings')await settings();
    else if(next==='saved')await renderSaved();
    else if(next==='folders')await renderFolders();
    else await renderMap();
  }
  async function setSaved(next) {
    saved = next;
    $$('.saved-view').forEach(el=>el.classList.toggle('active',el.id==='saved-'+next));
    $$('[data-saved]').forEach(el=>{el.classList.toggle('active',el.dataset.saved===next);el.setAttribute('aria-selected',String(el.dataset.saved===next));});
    await renderSaved();
  }
  async function settings() {
    const [s,status,intents,opt] = await Promise.all([api.settingsGet(),api.status(),api.intents(),api.optimizerStatus ? api.optimizerStatus() : Promise.resolve(null)]);
    currentSettings = s;
    paintStatus(status);
    if (opt) paintOptimizer(opt);
    const enabled = s.enabledProviders || {};
    for(const key of ['typesafe','groq','gemini','openai','nvidia','anthropic','cli','local']) {
      const isOn = enabled[key] !== false;
      const btn = $('[data-toggle-ai="'+key+'"]');
      if(btn) {
        btn.textContent = isOn ? 'ON' : 'OFF';
        btn.classList.toggle('on', isOn);
        btn.classList.toggle('off', !isOn);
        btn.closest('.key-row')?.classList.toggle('ai-disabled', !isOn);
      }
    }
    for(const key of ['typesafe','groq','gemini','openai','nvidia','anthropic']) {
      const isEnabled = enabled[key] !== false;
      const stateEl = $('#'+key+'-state');
      if(!isEnabled) {
        stateEl.textContent = 'Off';
        stateEl.classList.remove('set', 'ok', 'bad');
      } else {
        const set = key === 'typesafe' ? status.reflex.key : s.keys[key];
        stateEl.textContent = set ? 'Set'+(key==='typesafe'?' · '+status.reflex.keySource:'') : 'Not set';
        stateEl.classList.toggle('set', !!set);
      }
    }
    const cliEnabled = enabled.cli !== false;
    if(!cliEnabled) {
      $('#cli-state').textContent = 'Off';
      $('#cli-state').classList.remove('set', 'ok', 'bad');
    } else {
      $('#cli-state').textContent = status.ai.cli ? 'Found' : 'Not found';
      $('#cli-state').classList.toggle('set', !!status.ai.cli);
    }
    $('#claude-status').textContent = !cliEnabled ? 'Claude Code is turned off.' : status.ai.cli ? 'Claude Code is installed. If it is signed in, it answers and points with no key.' : 'Not installed. Not needed if you have a Groq, Gemini, OpenAI, Nvidia or Anthropic key.';
    const localEnabled = enabled.local !== false;
    paintLocalAi(status.localAI, s);
    const voiceOk = enabled.typesafe !== false && !!status.reflex.key;
    const answersOk = (enabled.local !== false && s.provider === 'local') ||
                      (enabled.groq !== false && s.keys.groq) ||
                      (enabled.gemini !== false && s.keys.gemini) ||
                      (enabled.openai !== false && s.keys.openai) ||
                      (enabled.nvidia !== false && s.keys.nvidia) ||
                      (enabled.anthropic !== false && s.keys.anthropic) ||
                      (enabled.cli !== false && status.ai.cli);
    $('#step-voice').textContent = voiceOk ? 'Ready' : (enabled.typesafe === false ? 'Off' : 'Not set');
    $('#step-voice').classList.toggle('set', voiceOk);
    $('#step-answers').textContent = answersOk ? 'Ready · ' + (s.provider === 'local' ? 'Local AI' : s.provider === 'groq' ? 'Groq' : s.provider === 'openai' ? 'OpenAI' : s.provider === 'anthropic' ? 'Anthropic' : s.provider === 'nvidia' ? 'Nvidia' : s.keys.groq ? 'Groq' : s.keys.gemini ? 'Gemini' : status.ai.cli ? 'Claude Code' : s.provider) : 'Not set';
    $('#step-answers').classList.toggle('set', answersOk);
    const activeProvider = s.provider || 'local';
    $('#provider-select').value = activeProvider;
    for(const opt of $('#provider-select').options) {
      const p = opt.value;
      const isOff = enabled[p] === false;
      opt.textContent = (p === 'local' ? 'Local AI' : p.charAt(0).toUpperCase() + p.slice(1)) + (isOff ? ' (Off)' : '');
      opt.disabled = isOff;
    }
    $('#smart-mode-home').checked=!!s.smart;
    const pModels=(s.models&&s.models[activeProvider])||{};
    if(document.activeElement!==$('#model-fast-home'))$('#model-fast-home').value=pModels.fast||'';
    if(document.activeElement!==$('#model-smart-home'))$('#model-smart-home').value=pModels.smart||'';
    $('#voice-status').textContent='Whisper engine: '+(status.voice.whisper?'found':'missing')+' · Speech model: '+(status.voice.model?'found':'missing');
    $('#ptt-live').textContent=chord(status.ptt.accelerator);
    $('#ptt-input').placeholder=chord(status.ptt.accelerator);
    $('#open-mic').checked=!!s.openMic;
    $('#english-commands').checked=s.englishCommands!==false;
    $('#persist-transcripts-home').checked=s.persistTranscripts!==false;
    $('#save-audio-home').checked=!!s.saveAudio;
    $('#retention-days').value=s.audioRetentionDays||30;
    $('#knot-display').innerHTML='<option value="">Primary display</option>'+status.displays.map(d=>'<option value="'+d.id+'">'+esc(d.label)+'</option>').join('');
    $('#knot-display').value=s.knotDisplayId??'';
    $('#hide-from-capture').checked=!!status.contentProtection;$('#hide-from-capture').disabled=!!status.captureForcedOff;
    $('#stealth-mode-home').checked=!!s.stealth;
    $('#protection-state').textContent=status.captureForcedOff?'Forced off for this launch by the environment.':status.contentProtection?'On. Overlay says "hidden from shares".':'Off. Overlay says "visible in shares".';
    $('#speak-replies-home').checked=!!s.speakReplies;$('#sounds').checked=s.sounds!==false;
    $('#focus-guard').checked=s.focusGuard===true;$('#hands').checked=s.hands===true;$('#safety-checks').checked=s.safetyChecks!==false;$('#tasks').checked=s.tasks===true;$('#assignment-autostart').checked=s.assignmentAutoStart===true;$('#knot-island').checked=s.knotIsland===true;if(document.activeElement!==$('#focus-feeds'))$('#focus-feeds').value=(Array.isArray(s.focusGuardFeeds)?s.focusGuardFeeds:[]).join(', ');
    if(document.activeElement!==$('#resume-context-home'))$('#resume-context-home').value=s.resumeContext||'';
    if(document.activeElement!==$('#pack-path-home'))$('#pack-path-home').value=s.packPath||'';
    if(document.activeElement!==$('#spar-path-home'))$('#spar-path-home').value=s.sparPath||'';
    const spend=status.assignmentSpend;
    // Today's requests from the usage ledger, in front of the assignment-mode usage line.
    const u=status.usage;
    const usageLine=u&&u.requests?'Today: '+u.requests+' model request'+(u.requests===1?'':'s')+(u.failed?' ('+u.failed+' failed)':'')+(u.medianFirstTokenMs!=null?', first word in '+(u.medianFirstTokenMs/1000).toFixed(1)+' s (median)':'')+(u.costUsd?', about $'+u.costUsd.toFixed(2)+' at API prices':'')+'. ':'';
    $('#assignment-spend').textContent=usageLine+(spend&&spend.attempts?'Assignment mode today: '+spend.attempts+' model calls, about $'+spend.usd.toFixed(2)+' (unlimited).':'Assignment mode has no daily spend or call cap.');
    const keys=[['Talk',status.ptt.accelerator],['Assist / Plan',status.hotkeys.assist||'Ctrl+Enter'],['Select and ask','Ctrl+Shift+T'],['LeetCode / Coding','Ctrl+H'],['Show or hide','Ctrl+Shift+Space'],['Hide now','Ctrl+Shift+X']];
    $('#hotkeys').innerHTML=keys.map(([label,key])=>'<dt>'+esc(label)+'</dt><dd>'+esc(chord(key))+'</dd>').join('');
    $('#intent-list').innerHTML=Object.entries(intents).filter(([key])=>key!=='none').map(([key,label])=>'<dt>'+esc(key.replaceAll('_',' '))+'</dt><dd>'+esc(label)+'</dd>').join('');
    await renderMemory();
  }
  // What NEXUS knows: one row per fact, sources in small print, private ones masked.
  async function renderMemory(panel) {
    const p=panel||await api.memoryPanel();
    const rows=p.facts||[];
    $('#memory-list').innerHTML=rows.length?rows.map(f=>'<div class="item-head memory-row"><p><strong>'+esc(f.label)+'</strong> '+esc(f.value)+(f.sensitive?' <span class="badge">private</span>':'')+'<br><small class="muted">'+esc((f.sources||[]).join(', '))+'</small></p><button data-memory-remove="'+esc(f.id)+'" class="quiet">Forget</button></div>').join(''):'<p class="empty">Nothing saved yet. Add a fact below, or say "remember ..." to NEXUS.</p>';
    const imports=Object.entries(p.imports||{});
    $('#memory-forget-source').hidden=!imports.length;
    if(imports.length)$('#memory-forget-source').textContent='Remove imported ('+imports.map(([s,i])=>s+' '+i.added).join(', ')+')';
    await renderRecall();
  }
  // Your notes and AI chats (companion/src/recall): counts, the notes folder, imports.
  const SOURCE_NAMES={claude:'Claude',chatgpt:'ChatGPT',gemini:'Gemini',keep:'Google Keep','apple-notes':'Apple Notes',ai:'other'};
  const when=iso=>iso?new Date(iso).toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}):'never';
  const onDay=iso=>iso?new Date(iso).toLocaleDateString(undefined,{month:'long',day:'numeric',year:'numeric'}):'none';
  async function renderRecall(panel) {
    const p=panel||await api.recallPanel();
    const c=p.chats||{}, v=p.vault||{};
    const by=Object.entries(c.bySource||{}).map(([s,n])=>(SOURCE_NAMES[s]||s)+' '+n).join(', ');
    const notes=!p.vaultPath?'Not set':v.building&&!v.indexedAt?'Reading your notes...':v.error?v.error:(v.files||0).toLocaleString()+' notes searchable'+(v.building?' (refreshing)':'');
    const rows=[['Notes folder',p.vaultPath||'None chosen'],['Notes',notes],['Chats imported',(c.conversations||0).toLocaleString()+(by?' ('+by+')':'')],['Messages',(c.messages||0).toLocaleString()],['Newest chat',onDay(c.newestChat)],['Last import',when(c.lastImport)]];
    $('#recall-counts').innerHTML=rows.map(([k,val])=>'<dt>'+esc(k)+'</dt><dd>'+esc(val)+'</dd>').join('');
    $('#recall-vault').textContent=p.vaultPath?'Change notes folder':'Choose notes folder';
    $('#recall-import-folder').disabled=!p.vaultPath;
    $('#recall-forget').hidden=!c.conversations;
    const vec=p.vectors||{};
    if(c.conversations){const line=!vec.available?'Keywords only ('+(vec.reason||'model not installed')+')':vec.embedded>=vec.passages?'On, all '+(vec.passages||0).toLocaleString()+' passages':(vec.running?'Reading ':'Waiting: ')+(vec.embedded||0).toLocaleString()+' of '+(vec.passages||0).toLocaleString()+' passages';$('#recall-counts').insertAdjacentHTML('beforeend','<dt>Search by meaning</dt><dd>'+esc(line)+'</dd>');}
    const w=p.watch||{};
    $('#recall-watch').checked=w.on!==false;
    $('#recall-watch-where').textContent=w.on===false?'Off.':'Watching '+(w.downloads||'Downloads')+(w.folder?' and '+w.folder:'')+'.';
    $('#recall-watch-folder').textContent=w.folder?'Stop watching '+w.folder.split(/[\\/]/).pop():'Also watch a folder';
    return p;
  }
  const imported=r=>r&&r.result?(r.result.conversations?'Imported '+r.result.conversations+' chats, '+r.result.messages+' messages.':'No chats found there. Claude and ChatGPT exports are a conversations.json file (unzip the export first).'):'';
  async function history() {
    const seq=++searchSeq, q=$('#history-search').value.trim();
    let sessions=await api.sessions();
    if(q){const hits=await api.search(q);const ids=new Set(hits.map(h=>h.session_id));sessions=sessions.filter(s=>ids.has(s.id));}
    if(seq!==searchSeq)return;
    // Empty: say what actually starts a conversation (Apple review fix 5), with the live talk key.
    const talk=chord(currentStatus&&currentStatus.ptt&&currentStatus.ptt.accelerator);
    $('#history-sessions').innerHTML=sessions.length?sessions.map(s=>'<button class="history-session'+(selectedSession===s.id?' active':'')+'" data-session="'+s.id+'"><strong>'+esc((s.title||s.first_line||'Session').slice(0,80))+'</strong><small>'+esc(new Date(s.started_at).toLocaleString())+' · '+s.message_count+' lines</small></button>').join(''):(q?'<p class="empty">No matching sessions.</p>':'<div class="empty"><p>Hold '+esc(talk)+' and ask NEXUS something. Conversations show up here.</p><button data-show-knot class="quiet">Show NEXUS</button></div>');
  }
  async function detail(id) {
    selectedSession=Number(id);await history();
    const [messages,sessions]=await Promise.all([api.messages(selectedSession),api.sessions()]);
    const session=sessions.find(s=>s.id===selectedSession);
    if(!session)return;
    const names={you:'Me',them:'Them',nus:'NEXUS'};
    $('#history-detail').innerHTML='<div class="hist-head"><div><h3>'+esc(session.title||'Session')+'</h3><small>'+esc(new Date(session.started_at).toLocaleString())+(session.audio_path?' · Audio retained':'')+'</small></div><button id="export-session">Export</button></div>'+messages.map(m=>'<div class="hist-line"><span class="hist-who">'+esc(names[m.channel]||m.channel)+'</span><span class="hist-time">'+esc(new Date(m.ts).toLocaleTimeString())+'</span><p>'+esc(m.text)+'</p></div>').join('');
  }
  // Reminders and timers the Knot is holding: what, when, and a remove button.
  function paintReminders(rows) {
    $('#reminder-list').innerHTML=rows&&rows.length?rows.map(r=>'<div class="item-head reminder-row"><p><strong>'+esc(r.title)+'</strong><br><small class="muted">'+esc(r.when)+'</small></p><button data-reminder-remove="'+esc(r.id)+'" class="quiet">Remove</button></div>').join(''):'<p class="empty">None set. Say "remind me in 20 minutes to stretch" or "set a timer for 10 minutes".</p>';
  }
  async function renderSaved() {
    paintReminders(await api.reminders());
    if(saved==='history'){await history();return;}
    if(saved==='keeps') {
      const rows=await api.keeps(), groups=new Map();
      for(const row of rows){const name=row.app.process;if(!groups.has(name))groups.set(name,[]);groups.get(name).push(row);}
      $('#saved-keeps').innerHTML=rows.length?[...groups].map(([app,items])=>'<article class="card glass saved-item" data-app="'+esc(app)+'"><h3>'+esc(app)+'</h3>'+items.map(w=>'<div class="item-head"><p>'+esc(w.task)+'<br><small class="muted">'+w.steps+' steps'+(w.stale?' · Needs a fresh walkthrough':'')+'</small></p><button data-forget="'+esc(w.key)+'">Forget</button></div>').join('')+'</article>').join(''):'<p class="empty">Choose Keep after a walkthrough to remember its steps.</p>';
    } else if(saved==='routines') {
      const rows=await api.routines();
      $('#saved-routines').innerHTML=rows.length?rows.map(r=>'<article class="card glass saved-item" data-routine="'+esc(r.savedAt)+'"><div class="item-head"><h3>'+esc(r.name)+'</h3><button data-delete-routine="'+esc(r.savedAt)+'">Delete</button></div><ol>'+r.steps.map(s=>'<li>'+esc(s.label||s.intent.replaceAll('_',' '))+'</li>').join('')+'</ol><p class="muted">Say “run my routine” to replay the latest saved routine.</p></article>').join(''):'<p class="empty">After a sequence of commands, say yes when NEXUS offers to save it.</p>';
    } else if(saved==='activity') {
      // What the Knot asked an AI for, newest first: when, what, how it went, how long, which AI, cost.
      const a=await api.activity();
      $('#saved-activity').innerHTML='<p class="activity-today">'+esc(a.today.line)+'</p>'+(a.rows.length?'<div class="activity-scroll"><table class="activity-table"><thead><tr><th>When</th><th>What</th><th>Result</th><th>Took</th><th>AI</th><th>Cost</th><th>Details</th></tr></thead><tbody>'+a.rows.map(r=>'<tr class="'+(r.ok?'':'not-ok')+'"><td>'+esc(r.when)+'</td><td>'+esc(r.feature)+'</td><td>'+esc(r.outcome)+'</td><td>'+esc(r.seconds)+'</td><td>'+esc(r.model)+'</td><td>'+esc(r.cost)+'</td><td class="activity-note">'+esc(r.note)+'</td></tr>').join('')+'</tbody></table></div><p class="muted">The last '+a.rows.length+' requests. Kept only on this computer. Cost is an estimate at API prices; Claude Code on your own plan and free Gemini keys are not charged per request.</p>':'<p class="empty">Nothing yet. Ask NEXUS something and it shows up here.</p>');
    } else {
      const rows=await api.notes();$('#saved-notes').innerHTML=rows.length?rows.map(n=>'<p class="card glass note">'+esc(n.replace(/^- /,''))+'</p>').join(''):'<p class="empty">Say “remember that” followed by your note.</p>';
    }
  }
  async function renderFolders() {
    const rows=await api.folders();
    $('#folder-list').innerHTML=rows.length?rows.map(f=>'<article class="card glass folder-card" data-folder="'+esc(f.id)+'"><div class="item-head"><h3>'+esc(f.label)+'</h3><span class="badge '+(f.enabled?'set':'')+'">'+(f.enabled?'Enabled':'Off')+'</span></div><p class="folder-path">'+esc(f.path)+'</p><p class="folder-meta">'+f.files+' files · '+(f.bytes/1024).toLocaleString(undefined,{maximumFractionDigits:0})+' KB · '+(f.indexedAt?'Indexed '+esc(new Date(f.indexedAt).toLocaleString()):'Not indexed')+'</p><div class="folder-actions"><label class="check"><input type="checkbox" data-folder-toggle="'+esc(f.id)+'" '+(f.enabled?'checked':'')+'>Use as context</label><button data-reindex="'+esc(f.id)+'">Reindex</button><button data-remove="'+esc(f.id)+'">Remove</button></div></article>').join(''):'<div class="card glass empty">Your memory starts here.<br>Add a folder of things you want NEXUS to know.</div>';
  }
  async function renderMap() {
    const [folders,routines,keeps,sessions,prefs]=await Promise.all([api.folders(),api.routines(),api.keeps(),api.sessions(),api.mapGet()]);
    window.companionMap.render({folders,routines,keeps,sessions,preferences:{companion_map_layout:prefs.layout,companion_map_viewport:prefs.viewport}});
  }
  window.openMapNode=async node=>run(async()=>{
    if(node.type==='core'){await setView('settings');return;}
    if(node.type==='folder'||node.type==='source'){await setView('folders');const item=$$('[data-folder]').find(e=>e.dataset.folder===node.folderId);item?.scrollIntoView({block:'center'});item?.classList.add('highlight');return;}
    await setView('saved');await setSaved(node.type==='session'?'history':node.type==='routine'?'routines':'keeps');
    if(node.sessionId)await detail(node.sessionId);
    else {const item=node.type==='routine'?$$('[data-routine]').find(e=>e.dataset.routine===node.savedAt):$$('[data-app]').find(e=>e.dataset.app===node.app);item?.scrollIntoView({block:'center'});item?.classList.add('highlight');}
  });
  $$('nav button').forEach(b=>b.onclick=()=>run(()=>setView(b.dataset.view)));
  $$('[data-saved]').forEach(b=>b.onclick=()=>run(()=>setSaved(b.dataset.saved)));
  $$('[data-url]').forEach(b=>b.onclick=()=>run(()=>api.openExternal(b.dataset.url)));
  $('#show-knot').onclick=()=>run(()=>api.control('show'));
  $('#tutorial').onclick=()=>run(()=>api.control('tutorial'));
  $('#capture-toggle').onclick=e=>run(async()=>paintStatus(await api.control('capture')),e.currentTarget);
  $('#key-form').onsubmit=e=>{e.preventDefault();run(async()=>{
    const keys={};for(const k of ['typesafe','groq','gemini','openai','nvidia','anthropic']){const input=$('#key-'+k+'-home');if(input.value.trim())keys[k]=input.value.trim();}
    if(Object.keys(keys).length)await api.settingsSet({apiKeys:keys});
    for(const k of ['typesafe','groq','gemini','openai','nvidia','anthropic'])$('#key-'+k+'-home').value='';
    await settings();notice(Object.keys(keys).length?'Keys saved. Checking them now.':'Nothing to save.');
    // A bad key is caught at entry, not on the next ask.
    for(const k of Object.keys(keys))await testKey(k);
  },e.submitter);};
  $$('[data-clear]').forEach(b=>b.onclick=()=>run(async()=>{await api.settingsSet({apiKeys:{[b.dataset.clear]:''}});await settings();notice(b.dataset.clear==='typesafe'?'Saved TypeSafe key cleared. An environment key, if present, still takes priority.':'Saved key cleared.');},b));
  // Test buttons: one round trip per key, the result lands on that row's badge.
  const testLabels={typesafe:'Voice',groq:'Groq',gemini:'Gemini',openai:'OpenAI',nvidia:'Nvidia',anthropic:'Anthropic',cli:'Claude Code',local:'Local AI'};
  async function testKey(which){
    const badge=$('#'+(which==='cli'?'cli-state':which+'-state'));
    // The note sits directly under the row it is about.
    $('[data-test="'+which+'"]').closest('.key-row').after($('#test-note'));
    badge.textContent='Testing…';badge.classList.remove('ok','bad');$('#test-note').textContent='';
    const r=(await api.keysTest(which))[which];
    badge.textContent=r.ok?'Working · '+r.ms+' ms':r.error==='no key'?'Not set':r.error==='not installed'?'Not found':'Failed';
    badge.classList.toggle('ok',!!r.ok);badge.classList.toggle('bad',!r.ok&&r.error!=='no key'&&r.error!=='not installed');
    // One plain sentence (Apple review fix 4); the provider's own text only behind Details.
    if(!r.ok&&r.error&&r.error!=='no key'&&r.error!=='not installed')$('#test-note').innerHTML=esc(testLabels[which]+': '+(r.message||r.error))+(r.message?'<details><summary>Details</summary><span>'+esc(r.error)+'</span></details>':'');
  }
  $$('[data-test]').forEach(b=>b.onclick=()=>run(()=>testKey(b.dataset.test),b));
  $$('[data-toggle-ai]').forEach(btn => {
    btn.onclick = () => run(async () => {
      const which = btn.dataset.toggleAi;
      const curSettings = await api.settingsGet();
      const curEnabled = curSettings.enabledProviders || {};
      const nextState = curEnabled[which] === false ? true : false;
      const nextEnabled = { ...curEnabled, [which]: nextState };
      const patch = { enabledProviders: nextEnabled };
      if (!nextState && curSettings.provider === which) {
        const valid = ['local', 'groq', 'nvidia', 'gemini', 'openai', 'anthropic'];
        const keys = curSettings.keys || {};
        const fallback = valid.find(p => p !== which && nextEnabled[p] !== false && (p === 'local' || keys[p]));
        if (fallback) patch.provider = fallback;
      } else if (nextState && !curSettings.provider) {
        patch.provider = which;
      }
      await api.settingsSet(patch);
      await settings();
      const labels = {
        typesafe: 'TypeSafe Voice reflexes',
        groq: 'Groq',
        gemini: 'Gemini',
        openai: 'OpenAI',
        nvidia: 'Nvidia',
        anthropic: 'Anthropic',
        cli: 'Claude Code',
        local: 'Local AI'
      };
      notice((labels[which] || which) + ' turned ' + (nextState ? 'ON.' : 'OFF.'));
    }, btn);
  });
  // -------- Get started: the tour (companion/src/tour.js, run by the Knot) --------
  // One card. The tour itself runs on the overlay, over the person's screen.
  function paintStartNav(st){$('#tour-card').hidden=!(st&&(st.show||st.running));}
  function paintTour(st){paintStartNav(st);$('#tour-state').textContent=st.running?'The tour is running on your screen, step '+st.step+' of '+(st.of||11)+'.':st.done?'Tour done. Quick tour in the corner starts it again.':'';$('#tour-start').textContent=st.running?'Show the tour':st.done?'Take it again':'Start the tour';$('#tour-skip').hidden=!!(st.done||st.running);}
  async function renderStart(){paintTour(await api.tourState());}
  $('#tour-start').onclick=e=>run(async()=>{paintTour(await api.tourStart());},e.currentTarget);
  $('#tour-skip').onclick=e=>run(async()=>{paintTour(await api.tourSkip());await setView('start');},e.currentTarget);
  api.on('home:tour',st=>{paintTour(st);});
  api.on('home:view',p=>run(async()=>{await setView(p&&p.view==='settings'?'settings':view);const target=p&&p.section==='keys'?$('#keys-card'):null;if(target)target.scrollIntoView({block:'start',behavior:'smooth'});}));
  $('#ptt-form').onsubmit=e=>{e.preventDefault();run(async()=>{const r=await api.setPtt($('#ptt-input').value);if(!r.ok)throw new Error(r.error||'No talk key could be registered.');await settings();notice(r.fallback?'Requested key was unavailable. Live key: '+chord(r.accelerator):'Talk key updated.');},e.submitter);};
  const fields={'english-commands':['englishCommands',e=>e.checked],'open-mic':['openMic',e=>e.checked],'speak-replies-home':['speakReplies',e=>e.checked],'sounds':['sounds',e=>e.checked],'focus-guard':['focusGuard',e=>e.checked],'hands':['hands',e=>e.checked],'safety-checks':['safetyChecks',e=>e.checked],'tasks':['tasks',e=>e.checked],'assignment-autostart':['assignmentAutoStart',e=>e.checked],'knot-island':['knotIsland',e=>e.checked],'smart-mode-home':['smart',e=>e.checked],'stealth-mode-home':['stealth',e=>e.checked],'focus-feeds':['focusGuardFeeds',e=>e.value.split(',').map(x=>x.trim()).filter(Boolean)],'hide-from-capture':['hideFromCapture',e=>e.checked],'persist-transcripts-home':['persistTranscripts',e=>e.checked],'save-audio-home':['saveAudio',e=>e.checked],'retention-days':['audioRetentionDays',e=>Number(e.value)],'knot-display':['knotDisplayId',e=>e.value?Number(e.value):null]};
  for(const [id,[key,value]] of Object.entries(fields))$('#'+id).onchange=e=>run(async()=>{await api.settingsSet({[key]:value(e.target)});notice('Saved.');},e.target);
  $('#provider-select').onchange=e=>run(async()=>{await api.settingsSet({provider:e.target.value});await settings();notice('Active provider updated.');},e.target);
  if ($('#local-model-preset')) $('#local-model-preset').onchange = e => {
    const val = e.currentTarget.value;
    if (val) { $('#model-fast-home').value = val; $('#model-smart-home').value = val; }
  };
  if ($('#install-preset-btn')) $('#install-preset-btn').onclick = e => run(async () => {
    const alias = $('#local-model-preset') ? $('#local-model-preset').value : '';
    if (!alias) return;
    await api.settingsSet({ provider: 'local', models: { local: { fast: alias, smart: alias } } });
    await api.optimizerInstallModel(alias);
    await settings();
    notice('Selected & installing ' + alias + '...');
  }, e.currentTarget);
  $('#models-save').onclick=e=>run(async()=>{const p=$('#provider-select').value;await api.settingsSet({models:{[p]:{fast:$('#model-fast-home').value.trim(),smart:$('#model-smart-home').value.trim()}}});await settings();notice('Model IDs saved.');},e.currentTarget);
  $('#career-save').onclick=e=>run(async()=>{await api.settingsSet({resumeContext:$('#resume-context-home').value,packPath:$('#pack-path-home').value.trim(),sparPath:$('#spar-path-home').value.trim()});await settings();notice('Résumé and briefing packs saved.');},e.currentTarget);
  $('#knot-move').onchange=e=>run(async()=>{const corner=e.target.value;e.target.value='';if(corner){await api.control('move-'+corner);notice('Moving the floating icon.');}});
  let searchTimer;$('#history-search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>run(history),220);};
  $('#history-sessions').onclick=e=>{if(e.target.closest('[data-show-knot]')){run(()=>api.control('show'));return;}const b=e.target.closest('[data-session]');if(b)run(()=>detail(b.dataset.session));};
  $('#history-detail').onclick=e=>{const b=e.target.closest('#export-session');if(b)run(async()=>{const r=await api.exportSession(selectedSession);if(r.ok)notice('Exported to '+r.path);},b);};
  $('#saved-keeps').onclick=e=>{const b=e.target.closest('[data-forget]');if(b)run(async()=>{await api.forgetKeep(b.dataset.forget);await renderSaved();},b);};
  $('#reminder-list').onclick=e=>{const b=e.target.closest('[data-reminder-remove]');if(b)run(async()=>{paintReminders(await api.removeReminder(b.dataset.reminderRemove));notice('Reminder removed.');},b);};
  api.on('home:reminders',rows=>paintReminders(rows));
  $('#saved-routines').onclick=e=>{const b=e.target.closest('[data-delete-routine]');if(b)run(async()=>{await api.deleteRoutine(b.dataset.deleteRoutine);await renderSaved();},b);};
  // What NEXUS knows: add, forget one, copy the import prompt, import a paste, drop an import.
  $('#memory-add').onsubmit=e=>{e.preventDefault();run(async()=>{const v=$('#memory-value').value.trim();if(!v)return;await renderMemory(await api.memoryAdd($('#memory-key').value,v));$('#memory-value').value='';$('#memory-note').textContent='Saved.';},e.submitter);};
  $('#memory-list').onclick=e=>{const b=e.target.closest('[data-memory-remove]');if(b)run(async()=>{await renderMemory(await api.memoryRemove(b.dataset.memoryRemove));$('#memory-note').textContent='Forgotten.';},b);};
  $('#memory-prompt').onclick=e=>run(async()=>{await api.memoryPrompt();$('#memory-note').textContent='Prompt copied. Paste it into your assistant, then paste its answer above.';},e.currentTarget);
  $('#memory-import').onclick=e=>run(async()=>{const text=$('#memory-paste').value.trim();if(!text){$('#memory-note').textContent='Paste the answer first.';return;}const p=await api.memoryImport($('#memory-source').value,text);await renderMemory(p);$('#memory-paste').value='';const i=p.imports&&p.imports[$('#memory-source').value];$('#memory-note').textContent=i?'Imported '+i.added+' of '+i.count+' facts.':'Imported.';},e.currentTarget);
  $('#recall-vault').onclick=e=>run(async()=>{const p=await api.recallVault();if(p&&p.canceled)return;await renderRecall(p);$('#recall-note').textContent='Notes folder set. Reading it in the background.';},e.currentTarget);
  $('#recall-import-folder').onclick=e=>run(async()=>{$('#recall-note').textContent='Importing...';const p=await api.recallImportFolder();await renderRecall(p);$('#recall-note').textContent=imported(p);},e.currentTarget);
  $('#recall-import-file').onclick=e=>run(async()=>{const p=await api.recallImportFile();if(p&&p.canceled)return;await renderRecall(p);$('#recall-note').textContent=imported(p);},e.currentTarget);
  $('#tasks-delete').onclick=e=>run(async()=>{const note=$('#tasks-delete-note');note.hidden=true;if(!confirm('Delete all tasks and projects? A running task stops first. Every request, project and the Hands log are removed from this computer. This cannot be undone.'))return;await api.tasksDelete();note.textContent='Tasks and projects deleted.';note.hidden=false;},e.currentTarget);
  $('#recall-forget').onclick=e=>run(async()=>{if(!confirm('Forget all imported chats? They are removed from this computer. Your notes folder and the facts above stay.'))return;const p=await api.recallForget();await renderRecall(p);$('#recall-note').textContent='Forgot '+p.result.removed+' imported chats.';},e.currentTarget);
  api.on('home:recall',p=>{renderRecall(p).catch(()=>{});});
  $('#recall-watch').onchange=e=>run(async()=>{await renderRecall(await api.recallWatch(e.currentTarget.checked));});
  $('#recall-watch-folder').onclick=e=>run(async()=>{const cur=(await api.recallPanel()).watch||{};const p=await api.recallWatchFolder(Boolean(cur.folder));if(p&&p.canceled)return;await renderRecall(p);},e.currentTarget);
  // Topics (beta): a nested list, one group per topic, chats inside. One-off chats share a group at the end.
  const month=d=>d?new Date(d+'T12:00:00').toLocaleDateString(undefined,{month:'short',year:'numeric'}):'';
  async function renderTopics(){
    const m=await api.recallTopics();
    const topics=m.topics||[];
    $('#topics-method').textContent=topics.length?(m.method==='meaning'?'Grouped by meaning.':'Grouped by keywords for now.'):'';
    if(!topics.length){$('#topics-list').innerHTML='<p class="empty">Import some chats first.</p>';return;}
    const groups=topics.filter(t=>t.count>1), single=topics.filter(t=>t.count===1);
    if(single.length)groups.push({label:'One chat each',count:single.length,from:single.map(t=>t.from).sort()[0],to:single.map(t=>t.to).sort().pop(),conversations:single.flatMap(t=>t.conversations).sort((a,b)=>b.date.localeCompare(a.date))});
    const span=t=>t.from&&t.to?(month(t.from)===month(t.to)?month(t.to):month(t.from)+' to '+month(t.to)):'';
    $('#topics-list').innerHTML=groups.map(t=>'<details class="topic"><summary><strong>'+esc(t.label)+'</strong> <span class="muted">'+t.count+' chat'+(t.count===1?'':'s')+(span(t)?', '+esc(span(t)):'')+'</span></summary><ul>'+t.conversations.map(c=>'<li>'+esc(c.title)+' <small class="muted">'+esc(c.date||'')+(c.source?', '+esc(SOURCE_NAMES[c.source]||c.source):'')+'</small></li>').join('')+'</ul></details>').join('');
  }
  $('#topics-refresh').onclick=e=>run(renderTopics,e.currentTarget);
  $('#memory-forget-source').onclick=e=>run(async()=>{await renderMemory(await api.memoryForgetSource($('#memory-source').value));$('#memory-note').textContent='Imported facts from '+$('#memory-source').value+' removed.';},e.currentTarget);
  $('#add-folder').onclick=e=>run(async()=>{await api.addFolder();await renderFolders();},e.currentTarget);
  $('#folder-list').onclick=e=>{const b=e.target.closest('[data-reindex],[data-remove]');if(b)run(async()=>{if(b.dataset.reindex)await api.reindexFolder(b.dataset.reindex);else await api.removeFolder(b.dataset.remove);await renderFolders();},b);};
  $('#folder-list').onchange=e=>{const b=e.target.closest('[data-folder-toggle]');if(b)run(async()=>{await api.toggleFolder(b.dataset.folderToggle,b.checked);await renderFolders();});};
  api.on('home:indexing',s=>{$('#indexing-status').textContent=s.message;$('#add-folder').disabled=!s.done;});
  api.on('home:save-state',s=>{if(s.ok===false)notice(s.message||'Your latest changes could not be saved.',true);});
  api.on('home:state',s=>{paintStatus(s);homeView.onStatus(s);if(view==='settings'&&s.ptt)$('#ptt-live').textContent=chord(s.ptt.accelerator);});
  // The live home view (now.js): the same state as the pill, and the mirror's way in.
  const homeView=window.NusDashHome.create({doc:document,api,panel:window.NusTaskPanel,options:window.NusQuickOptions,
    knot:()=>{if(window.NusKnotEngine)window.NusKnotEngine.mount({body:$('#d-knot'),thread:null,light:{treatment:'none'},pauseWhenHidden:true});},
    openSaved:()=>run(()=>setView('saved')),
    openSession:id=>run(async()=>{await setView('saved');await setSaved('history');await detail(id);}),
    openSettings:section=>run(async()=>{await setView('settings');if(section==='voice'){const box=$('#own-voice');if(box)box.closest('.card').scrollIntoView({block:'start'});}}),
    onError:e=>notice(e.message||String(e),true)});
  // A switch flipped anywhere: the home row and the Settings page both follow.
  function mirrorSettings(s){currentSettings=s;homeView.onSettings(s);if(currentStatus&&currentStatus.localAI)paintLocalAi(currentStatus.localAI,s);if(view!=='settings')return;for(const [id,on] of [['open-mic',!!s.openMic],['sounds',s.sounds!==false],['hands',s.hands===true],['safety-checks',s.safetyChecks!==false],['tasks',s.tasks===true],['knot-island',s.knotIsland===true],['hide-from-capture',s.hideFromCapture!==false],['speak-replies-home',!!s.speakReplies]]){const box=$('#'+id);if(box&&box!==document.activeElement)box.checked=on;}}
  api.on('home:settings',mirrorSettings);
  api.on('home:tasks',p=>homeView.onTask(p));
  api.on('home:knot',w=>homeView.onKnot(w));
  api.on('home:voice',v=>homeView.onVoice(v));
  api.on('home:local-ai',local=>{if(currentStatus)currentStatus.localAI=local;paintLocalAi(local,currentSettings);});
  api.on('home:optimizer',opt=>{paintOptimizer(opt);});
  if ($('#calibrate-pc')) $('#calibrate-pc').onclick = e => run(() => api.optimizerCalibrate(), e.currentTarget);
  if ($('#install-matched-model')) $('#install-matched-model').onclick = e => run(() => api.optimizerInstallModel(e.currentTarget.dataset.alias || ''), e.currentTarget);
  if ($('#install-vulkan-btn')) $('#install-vulkan-btn').onclick = e => run(() => api.optimizerInstallVulkan(), e.currentTarget);
  window.addEventListener('focus',()=>run(async()=>{const [stData,cfg]=await Promise.all([api.status(),api.settingsGet()]);currentSettings=cfg;paintStatus(stData);if(view==='saved')await renderSaved();if(view==='settings')await settings();if(view==='start'){await renderStart();await homeView.refresh();}}));
  // The mark in the rail is the Knot itself: the overlay's engine, body only, at
  // rest. The canvas is 116 px because that is the frame the engine draws. It
  // stops drawing while this window is hidden or in the background.
  const mark=window.NusKnotEngine&&window.NusKnotEngine.mount({body:$('#brand-knot'),thread:null,light:{treatment:'none'},pauseWhenHidden:true});
  if(mark){window.addEventListener('blur',()=>mark.knot.pause());window.addEventListener('focus',()=>mark.knot.resume());}
  run(async()=>{const [stData,cfg]=await Promise.all([api.status(),api.settingsGet()]);currentSettings=cfg;paintStatus(stData);const st=await api.tourState();paintTour(st);await setView('start');});
})();
