'use strict';

// UI Automation identities alone can authorize a draft. OCR and screen coordinates
// help the planner navigate, but are never evidence of an account or recipient.
const norm = s => String(s || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const editable = e => e && !e.isPassword && /^(edit|searchbox|textbox|combobox|document)$/i.test(e.type);
const search = e => editable(e) && /^(?:search\b|find\b|to:?$|recipient\b)/i.test(e.name) && !/address|web search/i.test(e.name);
const composer = e => editable(e) && /^(?:type a message|write a message|message|compose|reply|message body|enter message)(?:[.… ]*)$/i.test(e.name);
const header = e => /^(?:header|heading|title)$/i.test(e.type) ||
  (!/^(?:listitem|treeitem|dataitem)$/i.test(e.type) && /(?:chat|conversation|recipient|contact)[_-]?(?:header|title)$/i.test(e.automationId || ''));
const row = e => /^(?:listitem|dataitem|treeitem|button)$/i.test(e.type) && !header(e);
const exactly = (items, test) => { const found = items.filter(test); return found.length === 1 ? found[0] : null; };
const stable = value => /^(?:\+\d{8,15}|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(value);
const deny = reason => ({ ok: false, reason });

function observe(contract, elements = []) {
  const recipient = norm(contract.target?.value);
  const same = e => recipient && norm(e.name) === recipient;
  const rows = elements.filter(e => row(e) && same(e));
  const title = exactly(elements, e => header(e) && same(e));
  const field = exactly(elements, composer);
  const verified = !!title && !!field && rows.length <= 1;
  return { verified, title, field, unique: verified && stable(recipient), ambiguous: rows.length > 1,
    result: rows.length === 1 ? rows[0] : null, search: exactly(elements, search) };
}
function validate(c, state, action, elements = [], focused) {
  const a = action.args || {}, name = action.name;
  const view = observe(c, elements);
  if (c.extraction?.needsClarification || !c.target?.value) return deny('Please clarify the recipient and message.');
  if (name === 'wait' || name === 'look') return { ok: true };
  if (view.ambiguous) return deny('More than one contact matches. Please choose the exact account.');
  if (name === 'press' && /^ctrl\+f$/i.test(a.keys) && state.phase === 'locate_recipient') return { ok: true };
  if (a.element_id != null && a.id != null && a.id !== a.element_id) return deny('Conflicting control IDs.');
  if (!['type','click'].includes(name) || a.submit || a.double || a.button && a.button !== 'left'
      || a.x != null || a.y != null || a.bbox || a.bounding_box || a.text_target) return deny('Use a named control. Sending requires a separate verified draft.');
  const id = a.id ?? a.element_id;
  const el = id != null ? exactly(elements, e => String(e.id) === String(id)) : null;
  if (name === 'click') {
    if (el && (el === view.result || el === view.search && state.phase === 'locate_recipient')) return { ok: true };
    return deny('Select one exact contact or the search field by control ID.');
  }
  const field = id == null ? focused : el;
  const okField = target => target && field && norm(field.name) === norm(target.name) && target.type === field.type;
  if (state.phase === 'locate_recipient' && okField(view.search) && norm(a.text) === norm(c.target.value)) {
    return { ok: true, expectedField: field.name, replaceSearch: true };
  }
  if (state.phase === 'draft_message' && view.verified && okField(view.field) && a.text === c.content && !!c.content) {
    return { ok: true, expectedField: field.name, replaceSearch: false };
  }
  return deny('Search accepts only the recipient. A draft requires the exact chat header and message field.');
}
function guidance(c, state) {
  if (state.phase === 'draft_message') return 'Use type_text with the composer ID and exact message only, submit false.';
  if (state.phase === 'choose_recipient') return 'Choose one exact matching result by ID. Never press Enter.';
  return 'Use the search edit ID to type only the recipient, submit false. Never use coordinates or type message content in search.';
}
module.exports = { observe, validate, guidance, composer, search };
