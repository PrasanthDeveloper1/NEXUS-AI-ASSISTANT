'use strict';
const el = id => document.getElementById(id);
const scopes = ['tabs','history','bookmarks'];
chrome.storage.local.get(scopes).then(values => scopes.forEach(id => el(id).checked = !!values[id]));
el('save').onclick = async () => {
  const key = el('key').value.trim();
  const old = await chrome.storage.local.get('pairingKey');
  if (!/^[a-f0-9]{64}$/.test(key || old.pairingKey || '')) { el('status').textContent = 'Enter the 64-character pairing code.'; return; }
  await chrome.storage.local.set({pairingKey:key || old.pairingKey, ...Object.fromEntries(scopes.map(id => [id, el(id).checked]))});
  el('key').value = ''; el('status').textContent = 'Saved.';
};
el('forget').onclick = async () => { await chrome.storage.local.clear(); location.reload(); };
