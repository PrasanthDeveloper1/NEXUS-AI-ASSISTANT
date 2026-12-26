'use strict';

// Persistent Undo checkpoint store for NEXUS Windows workflows.
// Saves pre-change state before applying system/audio/theme/power/file workflows
// so "undo that" / "revert" restores previous Windows configuration cleanly.

const fs = require('fs');
const path = require('path');

const MAX_UNDO_ITEMS = 30;

function createUndoStore(file) {
  function readAll() {
    if (!file || !fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(parsed && parsed.items) ? parsed.items : [];
    } catch (_) {
      return [];
    }
  }

  function writeAll(items) {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ items: items.slice(-MAX_UNDO_ITEMS) }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (_) {}
  }

  function push(entry) {
    if (!entry || !entry.kind) return null;
    const item = Object.assign({
      id: 'undo_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      at: new Date().toISOString()
    }, entry);
    const list = readAll();
    list.push(item);
    writeAll(list);
    return item;
  }

  function peek() {
    const list = readAll();
    return list.length ? list[list.length - 1] : null;
  }

  function pop() {
    const list = readAll();
    if (!list.length) return null;
    const item = list.pop();
    writeAll(list);
    return item;
  }

  function list() {
    return readAll().slice().reverse();
  }

  function clear() {
    writeAll([]);
  }

  return { push, peek, pop, list, clear };
}

module.exports = { createUndoStore };
