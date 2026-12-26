'use strict';

// A small, deterministic interpretation of a desktop request.  This is not a
// workflow or an app script: it gives every planner the same named slots so a
// recipient is never confused with the text intended for that recipient.

function clean(value, limit) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return limit && text.length > limit ? text.slice(0, limit).trim() : text;
}

function quotedOrTail(value) {
  const text = clean(value, 1200);
  const quote = text.match(/^["“](.*)["”]$/);
  return clean(quote ? quote[1] : text, 1000);
}

function appFrom(text) {
  const found = String(text || '').match(/\b(whats(?:app)?|telegram|slack|microsoft\s+teams|teams|discord|gmail|outlook|mail)\b/i);
  if (!found) return null;
  const name = found[1].toLowerCase().replace(/\s+/g, ' ');
  const names = {
    whats: 'WhatsApp', whatsapp: 'WhatsApp', telegram: 'Telegram', slack: 'Slack',
    teams: 'Microsoft Teams', 'microsoft teams': 'Microsoft Teams', discord: 'Discord',
    gmail: 'Gmail', outlook: 'Outlook', mail: 'Mail'
  };
  return names[name] || null;
}

function communication(text) {
  // Delimiters make a multi-word recipient unambiguous.  A legacy short form
  // ("message Prasanth working properly") remains useful for voice commands,
  // but its target must be visibly verified before any draft is made.
  const app = appFrom(text.split(/(?:[:,“"]|\s+(?:that|saying)\s+)/i)[0]);
  const source = clean(text, 1400)
    .replace(/^(?:please\s+)?(?:(?:open|launch|start|on|in|via|using)\s+)?(?:whatsapp|telegram|slack|(?:microsoft\s+)?teams|discord|gmail|outlook|mail)[,\s]+(?:(?:and|then)\s+)*(?=(?:send|text|message|tell|email|draft)\s)/i, '')
    .replace(/^(?:please\s+)?draft\s+(?:a\s+)?(?:message|text|email)\s+/i, 'message ')
    .replace(/^((?:please\s+)?(?:send\s+(?:a\s+)?(?:message|text|email)|message|text|email))\s+(?:on|using|via|in)\s+(?:whatsapp|telegram|slack|(?:microsoft\s+)?teams|discord|gmail|outlook|mail)\s+to\s+/i, '$1 to ')
    .replace(/^((?:please\s+)?send)\s+([^:,“"]{1,100}?)\s+(?:a|an)\s+(?:message|text|email)(?=\s*(?:[:,“"]|(?:saying|that)\s|$))/i, '$1 a message to $2');
  if (/\b(?:search|find|filter|check|read|open)\s+(?:for\s+)?(?:an?\s+)?(?:email|mail|messages?|texts?|chats?)\b/i.test(source)
    && !/\b(?:send|reply|write|compose)\b/i.test(source)) {
    return null;
  }
  const verb = '(?:send\\s+(?:a\\s+)?(?:message|text|whatsapp\\s+message|email)|message|text|whatsapp|email|tell|send)';
  const prefix = '^(?:please\\s+)?(?:(?:open|launch|start|go\\s+to)\\s+(?:the\\s+)?(?:[\\w ]+?)\\s+(?:and\\s+)?(?:then\\s+)?)?';
  const stripAppTail = (s) => clean(String(s || '').replace(/^(?:and|then)\s+/i, '').replace(/\s+(?:on|in|via|using)\s+(?:whats(?:app)?|telegram|slack|teams|discord|gmail|outlook|mail)\s*$/i, ''));
  const nonMessageSend = /\bsend\s+(?:a\s+|an\s+|the\s+|this\s+)?(?:notification|toast|alert|file|folder|document|report|log|feedback|screenshot)\b|\bsend\s+.{0,40}?\s+to\s+(?:the\s+)?(?:trash|recycle\s+bin|downloads|desktop|documents|printer|clipboard)\b/i;

  let match = source.match(new RegExp(prefix + verb + '\\s+(?:to\\s+)?([^,:"]+?)\\s+["“](.+)["”]$', 'i'));
  if (match && !nonMessageSend.test(source)) return { app, recipient: stripAppTail(match[1]), content: match[2], confidence: 0.98, verifyRecipient: true };
  match = source.match(new RegExp(prefix + verb + '\\s+(?:to\\s+)?(.+?)\\s*(?:[:,]|\\s+(?:saying|that(?:\\s+says)?|telling\\s+(?:him|her|them)|with(?:\\s+(?:the\\s+)?)?message)\\s+)\\s*(.+)$', 'i'));
  if (match && !(new RegExp('^' + prefix + 'send\\b', 'i').test(source) && nonMessageSend.test(source))) {
    return { app, recipient: stripAppTail(match[1].replace(/^to\s+/i, '')), content: quotedOrTail(match[2]), confidence: 0.96, needsClarification: false, verifyRecipient: true };
  }

  // "open whatsapp and message/send <person> that <message>" (indirect speech delimiter)
  match = source.match(new RegExp(prefix + verb + '\\s+(?:to\\s+)?([^,:]+?)\\s+that\\s+(.+)$', 'i'));
  if (match && match[1].trim().split(/\s+/).length <= 4 && !(new RegExp('^' + prefix + 'send\\b', 'i').test(source) && nonMessageSend.test(source))) {
    return { app, recipient: stripAppTail(match[1].replace(/^to\s+/i, '')), content: quotedOrTail(match[2]), confidence: 0.78, needsClarification: false, verifyRecipient: true };
  }

  // "tell <message> to <person>"
  match = source.match(new RegExp(prefix + '(?:tell|say)\\s+(.+?)\\s+to\\s+([^,:]+?)$', 'i'));
  if (match && match[2].trim().split(/\s+/).length <= 4) {
    return { app, recipient: stripAppTail(match[2]), content: quotedOrTail(match[1]), confidence: 0.78, needsClarification: false, verifyRecipient: true };
  }

  // The common natural command: "Open WhatsApp and message Prasanth working properly".
  match = source.match(new RegExp(prefix + verb + '\\s+(.+)$', 'i'));
  if (!match) return null;
  if (new RegExp('^' + prefix + 'send\\b', 'i').test(source) && nonMessageSend.test(source)) return null;
  const tail = stripAppTail(match[1].replace(/^(?:and|then|to)\s+/i, ''));
  const words = tail.split(' ');
  if (words.length >= 2) {
    return { app, recipient: words[0], content: quotedOrTail(words.slice(1).join(' ')), confidence: 0.62, needsClarification: true, verifyRecipient: true };
  }
  return { app, recipient: stripAppTail(tail) || null, content: null, confidence: 0.82, needsClarification: false, verifyRecipient: Boolean(tail) };
}

const SITE_URLS = {
  youtube: 'https://www.youtube.com',
  google: 'https://www.google.com',
  gmail: 'https://mail.google.com',
  github: 'https://github.com',
  reddit: 'https://www.reddit.com',
  amazon: 'https://www.amazon.com',
  wikipedia: 'https://en.wikipedia.org',
  linkedin: 'https://www.linkedin.com',
  netflix: 'https://www.netflix.com',
  spotify: 'https://open.spotify.com',
  bing: 'https://www.bing.com',
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai'
};

function browserFrom(text) {
  const m = String(text || '').match(/\b((?:microsoft\s+)?edge|msedge|google\s+chrome|chrome|firefox|brave|opera|safari|browser)\b/i);
  if (!m) return null;
  const raw = m[1].toLowerCase().replace(/\s+/g, ' ');
  if (/edge/.test(raw)) return 'Edge';
  if (/chrome/.test(raw)) return 'Chrome';
  if (/firefox/.test(raw)) return 'Firefox';
  if (/brave/.test(raw)) return 'Brave';
  if (/opera/.test(raw)) return 'Opera';
  return 'Browser';
}

function siteFrom(text) {
  const keys = Object.keys(SITE_URLS).join('|');
  const m = String(text || '').match(new RegExp('\\b(' + keys + ')\\b', 'i'));
  if (!m) return null;
  const key = m[1].toLowerCase();
  const labels = { youtube: 'YouTube', google: 'Google', gmail: 'Gmail', github: 'GitHub', reddit: 'Reddit', amazon: 'Amazon', wikipedia: 'Wikipedia', linkedin: 'LinkedIn', netflix: 'Netflix', spotify: 'Spotify', bing: 'Bing', chatgpt: 'ChatGPT', claude: 'Claude' };
  return { key, name: labels[key] || m[1], url: SITE_URLS[key] };
}

function browserTask(text) {
  const source = clean(text, 1400);
  const browser = browserFrom(source);
  const site = siteFrom(source);
  const searchOnSite = source.match(/\b(?:search|look\s+up|look\s+for|find|play|watch)\s+(?:for\s+)?(.+?)\s+(?:on|in|inside|at)\s+(youtube|google|github|reddit|amazon|wikipedia|linkedin|netflix|spotify|bing)\b/i)
    || source.match(/\b(?:search|look\s+up|find)\s+(youtube|google|github|reddit|amazon|wikipedia|bing)\s+(?:for\s+)?(.+)$/i)
    || source.match(/\b(youtube|google|github|reddit|amazon|wikipedia|bing)\s+(?:search(?:\s+for)?|for)\s+(.+)$/i);
  if (searchOnSite) {
    const firstIsSite = Object.prototype.hasOwnProperty.call(SITE_URLS, searchOnSite[1].toLowerCase());
    const siteKey = (firstIsSite ? searchOnSite[1] : searchOnSite[2]).toLowerCase();
    const query = clean(firstIsSite ? searchOnSite[2] : searchOnSite[1], 300);
    const siteInfo = siteFrom(siteKey) || site;
    return {
      action: 'search_site',
      browser,
      site: siteInfo,
      query
    };
  }
  if (browser || site || /\b(website|web\s*page|url|https?:\/\/|search\s+online)\b/i.test(source)) {
    const queryMatch = source.match(/\b(?:search(?:\s+online|\s+the\s+web)?|google|look\s+up)\s+(?:for\s+)?(.+)$/i);
    return {
      action: site ? 'navigate' : 'browser_task',
      browser,
      site,
      query: queryMatch ? clean(queryMatch[1], 300) : null
    };
  }
  return null;
}

function createTaskContract(request) {
  const original = clean(request, 1400);
  const lower = original.toLowerCase();
  // Treat a trailing instruction outside quotes as a delivery constraint.
  // Quoted message text, including "don't send", stays verbatim.
  const draftSuffix = /(?:[,.;]\s*|\s+)(?:(?:and|but|then)\s+)?(?:please\s+)?(?:stop before sending|do not send|don't send|don’t send|draft only)(?:\s+it)?[.!]?$/i;
  const draftOnly = draftSuffix.test(original);
  const message = communication(original.replace(draftSuffix, '').trim());
  const base = {
    version: 1,
    request: original,
    type: 'desktop',
    action: 'computer_task',
    app: appFrom(original),
    target: { kind: 'unknown', value: null },
    content: null,
    constraints: ['Use visible evidence and verify each action before continuing.'],
    expectedResult: 'The requested visible computer state is confirmed.',
    risk: 'none',
    requiresConfirmation: false,
    extraction: { confidence: 0.45, needsClarification: false, question: null }
  };

  if (message) {
    const wantsSend = Boolean(message.content);
    return Object.assign(base, {
      type: 'communication',
      action: wantsSend ? (draftOnly || /\bdraft\b/i.test(original.split(/message|text|email/i)[0]) ? 'draft_message' : 'send_message') : 'open_conversation',
      app: message.app || null,
      target: { kind: 'recipient', value: message.recipient },
      content: message.content,
      constraints: [
        'Search or select using only the recipient name.',
        'Never type the whole request or message content into a search or recipient field.',
        'Type only the message content in the conversation compose field.',
        message.verifyRecipient ? 'Verify the visible recipient name before typing the message.' : 'Verify the visible recipient name before continuing.'
      ],
      expectedResult: wantsSend
        ? 'The correct recipient conversation shows a draft containing only the requested message.'
        : 'The correct recipient conversation is open.',
      risk: wantsSend ? 'send' : 'none',
      requiresConfirmation: wantsSend,
      extraction: { confidence: message.confidence, needsClarification: !!message.needsClarification,
        question: message.needsClarification ? 'Please separate the name and message with a colon. For example, message ' + message.recipient + ': ' + message.content : null }
    });
  }

  const editorAppMatch = original.match(/\b(notepad|wordpad|microsoft\s+word|winword|onenote|sticky\s+notes)\b/i);
  const writeVerbMatch = original.match(/\b(write|summari[sz]e|draft|type|compose|generate|essay|paragraphs?|note|letter|poem|story|outline|list|edit|delete|remove)\b/i);
  if (editorAppMatch && writeVerbMatch) {
    const appRaw = editorAppMatch[1].toLowerCase().replace(/\s+/g, ' ');
    const editorNames = { notepad: 'Notepad', wordpad: 'WordPad', 'microsoft word': 'Word', winword: 'Word', onenote: 'OneNote', 'sticky notes': 'Sticky Notes' };
    const isEditOnly = /\b(edit|delete|remove|erase|replace|fix|modify)\b/i.test(original)
      && !/(?:\b(?:write|summari[sz]e|draft|compose|generate|essay|story|poem)\b|\b\d+\s+paragraphs?\b)/i.test(original);
    return Object.assign(base, {
      type: 'document',
      action: isEditOnly ? 'edit_document' : 'write_document',
      app: editorNames[appRaw] || editorAppMatch[1],
      target: { kind: 'editor', value: 'Text editor' },
      content: original,
      constraints: isEditOnly
        ? [
            'Inspect the active editor content first and edit the existing file directly in place.',
            'Edit or delete only the requested text and verify the visible result before finishing.'
          ]
        : [
            'Only if an unrelated or modified document tab (*...) is currently open, press ctrl+n ONCE for a blank tab; if "Untitled" is already open, skip ctrl+n.',
            'Generate the complete requested text and pass it directly into [DO:type_text {"id":<editor_id>,"text":"...","submit":false}] (never click tab titles and never type the prompt instruction literally).'
          ],
      expectedResult: isEditOnly ? 'The requested document edit is visibly confirmed.' : 'A clean editor document shows the generated text.',
      extraction: { confidence: 0.88, needsClarification: false, question: null }
    });
  }

  // A bare browser launch completes on verified focus. Only navigation or
  // follow-up work needs a page snapshot and a model turn.
  const browserLaunch = original.match(/^(?:please\s+)?(?:open|start|launch)\s+((?:microsoft\s+)?edge|msedge|(?:google\s+)?chrome|(?:mozilla\s+)?firefox|brave|opera)(?:\s+browser)?[.!]?$/i);
  if (browserLaunch) {
    return {...base, type:'application', action:'open_app', target:{kind:'application',value:browserLaunch[1]},
      expectedResult:'The requested browser is in the foreground.',extraction:{confidence:0.95,needsClarification:false,question:null}};
  }
  const web = browserTask(original);
  if (web) {
    const siteName = web.site ? web.site.name : null;
    const siteUrl = web.site ? web.site.url : null;
    const constraints = web.action === 'search_site' && siteName
      ? [
          'First ensure ' + siteName + ' itself is open (use open_url ' + siteUrl + ' or click the ' + siteName + ' link on the page).',
          'Never type "' + (web.query || 'the query') + '" into the browser Address and search bar and never press ctrl+k (that leaves ' + siteName + ' for Bing/Google).',
          'Focus ' + siteName + '\'s own Search input inside the page viewport (y > 0.11 or "/" shortcut on YouTube/GitHub/Reddit), type ONLY "' + (web.query || '') + '", and submit.',
          'Verify ' + siteName + ' search results for "' + (web.query || '') + '" are visible before finishing.'
        ]
      : ['Use visible page controls, OCR/DOM IDs, or x,y inside the webpage viewport (do not confuse browser address bar with page search inputs).'];
    return Object.assign(base, {
      type: 'browser',
      action: web.action,
      app: web.browser || base.app,
      target: { kind: siteName ? 'site' : 'web_page', value: siteName, url: siteUrl },
      content: web.query || null,
      constraints,
      expectedResult: web.action === 'search_site' && siteName
        ? siteName + ' shows search results for "' + (web.query || '') + '".'
        : 'The requested web page action is visibly confirmed.',
      extraction: { confidence: web.action === 'search_site' ? 0.9 : 0.72, needsClarification: false, question: null }
    });
  }

  if (/\b(delete|remove|erase|trash)\b/.test(lower)) {
    return Object.assign(base, {
      type: 'file', action: 'file_operation', target: { kind: 'file_or_folder', value: null },
      risk: 'delete', requiresConfirmation: true,
      constraints: ['Find the exact target first.', 'Show the exact deletion target and require confirmation before deleting.'],
      expectedResult: 'The exact requested file or folder deletion is confirmed.'
    });
  }
  if (/\b(registry|regedit|settings?|control\s+panel|restore\s+point|(?:light|dark)\s+(?:theme|mode)|(?:color|windows)\s+theme|wallpaper|night\s+light|wi-?fi|bluetooth|display\s+scale|brightness)\b/.test(lower)) {
    const themeReq = /\b(?:light|dark)\s+(?:theme|mode)|theme\b/i.test(lower);
    const settingsReq = themeReq || /\b(?:settings?|wallpaper|night\s+light|wi-?fi|bluetooth|display\s+scale|brightness)\b/.test(lower);
    const highRisk = /\b(registry|regedit|restore\s+point)\b/.test(lower);
    return Object.assign(base, {
      type: 'system', action: 'system_change',
      app: base.app || (settingsReq ? 'Settings' : null),
      target: { kind: 'system_setting', value: themeReq ? 'Personalization / Colors' : null },
      risk: highRisk ? 'system' : 'none', requiresConfirmation: highRisk,
      constraints: themeReq
        ? ['Open Windows personalization settings directly via [DO:open_url {"url":"ms-settings:personalization-colors"}] instead of clicking unrelated windows.', 'Choose Light or Dark mode / theme and verify the setting is visible.']
        : ['Find the exact setting or registry value first.', 'Verify the resulting visible value.'],
      expectedResult: 'The requested system setting is visibly confirmed.',
      extraction: { confidence: 0.84, needsClarification: false, question: null }
    });
  }
  // "Open my resume" and named documents shouldn't trigger a Start menu launch.
  if (/\b(file|folder|rename|copy|move|find)\b/.test(lower) ||
      /^(?:please )?open (?:my |the )?(?:r[eé]sum[eé]|cv|document|spreadsheet|presentation|pdf|photo|picture|video|report|invoice|downloads|documents|pictures|music|videos|desktop|this pc)\b/iu.test(lower)) {
    return Object.assign(base, { type: 'file', action: 'file_operation', target: { kind: 'file_or_folder', value: null }, extraction: { confidence: 0.65, needsClarification: false, question: null } });
  }
  if (/\b(cpu|processor|ram|memory|disk(?:\s+space)?|storage|battery|uptime|system\s+(?:status|info|health|usage|utili[sz]ation|load|specs?))\b/i.test(lower) && !editorAppMatch) {
    return Object.assign(base, {
      type: 'system',
      action: 'system_query',
      target: { kind: 'system_info', value: 'CPU / RAM / Disk / Battery' },
      constraints: [
        'Call [DO:system_info {}] immediately instead of clicking arbitrary windows.',
        'Include the exact reported numbers in the finish summary.'
      ],
      expectedResult: 'Live CPU, RAM, Disk, and Battery values are read and reported.',
      extraction: { confidence: 0.9, needsClarification: false, question: null }
    });
  }
  const open = original.match(/^\s*(?:please\s+)?(?:open|start|launch)\s+([^,.]+?)\s*[.!]?$/i);
  if (open && !/\b(?:and|then)\b/i.test(open[1])) {
    return Object.assign(base, { type: 'application', action: 'open_app', target: { kind: 'application', value: clean(open[1], 140) }, expectedResult: 'The requested application is open and in the foreground.', extraction: { confidence: 0.9, needsClarification: false, question: null } });
  }
  return base;
}

module.exports = { createTaskContract, appFrom, browserFrom, siteFrom };
