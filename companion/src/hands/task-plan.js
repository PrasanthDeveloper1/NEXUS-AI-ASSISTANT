'use strict';

// A compact, application-owned plan. Adapted from Microsoft UFO2's separation of
// a task planner from UI execution, naming concrete milestones & recovery paths.
function createTaskPlan(contract) {
  const c = contract || {};
  if (c.type === 'communication') return [
    c.app ? 'Bring ' + c.app + ' to the foreground and wait until loaded (no splash screen).' : 'Use the communication app already in front.',
    'Locate recipient "' + (c.target && c.target.value || 'contact') + '" using the Search control ID or Ctrl+F.',
    'Select one exact contact by ID and verify the chat header.',
    c.content ? 'Click or focus the compose field and type ONLY "' + c.content + '".' : 'Verify the conversation is open.',
    c.content ? 'Verify the separate draft. The application handles any approval and submission.' : 'Verify completion.'
  ];
  if (c.type === 'file') return ['Search or read file paths directly via native file tools when possible.', 'Verify exact target path before modifying or deleting.', 'Execute operation and verify result.'];
  if (c.type === 'system') {
    if (c.action === 'system_query') {
      return [
        'Call [DO:system_info {}] immediately to read live CPU, RAM, Disk, and Battery values.',
        'Read the values returned in "So far" and call [DO:finish {"summary":"<actual numbers>","verified":true}].'
      ];
    }
    return ['For Windows light/dark theme call [DO:open_url {"url":"ms-settings:personalization-colors"}] (or ms-settings:display / ms-settings:network-wifi for other settings).', 'Select or toggle the requested setting and confirm any safety card.', 'Verify resulting state visually or via command output before finishing.'];
  }
  if (c.type === 'document') {
    return [
      'Ensure ' + (c.app || 'the text editor') + ' is in the front window.',
      'Only if Front window shows unrelated existing text or a modified tab ("*..."), open one clean tab via press_keys ctrl+n (skip this step if already on an Untitled/blank tab).',
      'Generate the full requested text now and pass it into [DO:type_text {"id":<editor_id>,"text":"<generated text>","submit":false}] targeting the editor control ("Text editor" or Edit).',
      'Confirm the generated text is visible in the editor before calling finish.'
    ];
  }
  if (c.type === 'browser') {
    if (c.action === 'search_site' && c.target && c.target.value) {
      const site = c.target.value;
      const q = c.content || 'query';
      return [
        'Ensure ' + site + ' is open in the browser (use open_url ' + (c.target.url || site) + ' if not already on ' + site + ').',
        'Focus ' + site + '\'s own Search box inside the webpage (y > 0.11, DOM/OCR box, or "/" on YouTube — NEVER browser Address bar or ctrl+k).',
        'Type ONLY "' + q + '" into ' + site + '\'s search box and submit.',
        'Verify ' + site + ' search results for "' + q + '" appear before finishing.'
      ];
    }
    return ['Focus browser window or inspect DOM via local CDP/page controls.', 'Navigate or act using exact DOM/OCR coordinates inside webpage viewport.', 'Verify target page or result on screen.'];
  }
  if (c.type === 'application') return ['Open or focus the requested application.', 'Verify it is in the foreground and loaded.'];
  return ['Inspect front window controls/OCR/screenshot.', 'Take one high-signal action (native tool, shortcut, or click).', 'Verify screen change before finishing.'];
}

function promptBlock(plan, guardState) {
  if (!Array.isArray(plan) || !plan.length) return [];
  const phaseIdx = { locate_recipient: 1, choose_recipient: 2, draft_message: 3, ready_to_send: 4, clean_tab: 1, type_document: 2, verify_document: 3 }[guardState && guardState.phase];
  return ['Application plan (outcomes, not hardcoded clicks):'].concat(
    plan.slice(0, 6).map((step, index) => {
      const marker = phaseIdx == null ? '' : (index < phaseIdx ? '[done] ' : index === phaseIdx ? '[NOW] ' : '');
      return (index + 1) + '. ' + marker + step;
    })
  );
}

module.exports = { createTaskPlan, promptBlock };
