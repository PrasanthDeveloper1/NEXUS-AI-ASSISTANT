'use strict';

/**
 * Multi-Turn Working Memory & Anaphora Resolver (Stage 6)
 *
 * Tracks structured entities produced by deterministic workflows and HandsAgent
 * across conversation turns so follow-up commands ("open the PDF one",
 * "move it to Documents", "convert that to PDF", "attach it to an email to HR")
 * resolve deterministically without losing context.
 */

const path = require('path');

function createWorkingMemory({ maxHistory = 12 } = {}) {
  const state = {
    lastFile: null,
    lastFiles: [],
    lastFolder: null,
    lastApp: null,
    lastHwnd: null,
    lastTabUrl: null,
    lastTabTitle: null,
    lastContact: null,
    lastAction: null,
    history: []
  };

  function record(patch = {}) {
    if (!patch || typeof patch !== 'object') return state;
    if (patch.lastFile) state.lastFile = patch.lastFile;
    if (Array.isArray(patch.lastFiles) && patch.lastFiles.length) {
      state.lastFiles = patch.lastFiles.slice(0, 12);
      if (!patch.lastFile) state.lastFile = state.lastFiles[0];
    }
    if (patch.lastFolder) state.lastFolder = patch.lastFolder;
    if (patch.lastApp) state.lastApp = patch.lastApp;
    if (patch.lastHwnd) state.lastHwnd = patch.lastHwnd;
    if (patch.lastTabUrl) state.lastTabUrl = patch.lastTabUrl;
    if (patch.lastTabTitle) state.lastTabTitle = patch.lastTabTitle;
    if (patch.lastContact) state.lastContact = patch.lastContact;
    if (patch.lastAction) state.lastAction = patch.lastAction;
    state.history.push({ ts: Date.now(), ...patch });
    if (state.history.length > maxHistory) state.history.shift();
    return state;
  }

  function pickFileByHint(hint = '') {
    const extMatch = String(hint || '').toLowerCase().match(/\b(pdf|docx?|xlsx?|pptx?|txt|png|jpe?g|zip)\b/);
    if (extMatch && state.lastFiles.length) {
      const want = '.' + extMatch[1].replace(/^doc$/, 'docx').replace(/^xls$/, 'xlsx').replace(/^ppt$/, 'pptx');
      const found = state.lastFiles.find((f) => String(f).toLowerCase().endsWith(want.slice(0, 4)));
      if (found) return found;
    }
    return state.lastFile;
  }

  /**
   * Resolves conversational references ("the PDF one", "that file", "it", "that folder")
   * when concrete entities are stored in Working Memory.
   */
  function resolveCommand(rawText) {
    let text = String(rawText || '').trim();
    if (!text) return text;

    // 1. "open the pdf one" / "open the docx one" -> open "<resolvedPath>"
    const pickExtOne = text.match(/^(?:open|read|convert|summarize)\s+(?:the\s+)?(pdf|docx?|word|excel|xlsx|pptx?)\s+one$/i);
    if (pickExtOne) {
      const chosen = pickFileByHint(pickExtOne[1]);
      if (chosen) {
        const verb = text.split(/\s+/)[0].toLowerCase();
        if (verb === 'read' && chosen.toLowerCase().endsWith('.pdf')) return `read pdf ${chosen}`;
        if (verb === 'read' && chosen.toLowerCase().endsWith('.docx')) return `read docx ${chosen}`;
        return `${verb} ${chosen}`;
      }
    }

    // 2. "convert it to pdf" / "export that to pdf" / "read it" / "summarize it"
    if (state.lastFile) {
      if (/^(?:convert|export|save)\s+(?:it|that|this|that\s+(?:file|doc|document))\s+(?:to|as)\s+pdf$/i.test(text)) {
        return `convert ${state.lastFile} to pdf`;
      }
      if (/^(?:read|open|summarize)\s+(?:it|that|that\s+file)$/i.test(text)) {
        const low = state.lastFile.toLowerCase();
        if (/^read\b/i.test(text) && low.endsWith('.pdf')) return `read pdf ${state.lastFile}`;
        if (/^read\b/i.test(text) && low.endsWith('.docx')) return `read docx ${state.lastFile}`;
        if (/^summarize\b/i.test(text) && low.endsWith('.xlsx')) return `summarize excel ${state.lastFile}`;
        return `open ${state.lastFile}`;
      }
      if (/^move\s+(?:it|that|that\s+file)\s+to\s+(downloads?|documents?|desktop|pictures?|videos?)$/i.test(text)) {
        const dst = text.match(/\bto\s+([a-z]+)$/i)[1];
        return `move "${state.lastFile}" to ${dst}`;
      }
    }

    // 3. "tidy that folder" / "open it in file explorer" / "create file inside it"
    if (state.lastFolder) {
      if (/^(?:tidy(?:\s+up)?|organize)\s+(?:that\s+folder|it|there)$/i.test(text)) {
        return `tidy ${state.lastFolder}`;
      }
      if (/^open\s+(?:it|that\s+folder|the\s+extracted\s+folder)(?:\s+in\s+file\s+explorer)?$/i.test(text)) {
        return `open folder "${state.lastFolder}"`;
      }
      const mkInside = text.match(/^(?:create|make|new)\s+(?:a\s+)?(?:new\s+)?(?:text\s+)?file\s+(?:named|called)\s+(.+?)\s+(?:in|inside|into)\s+(?:it|that\s+folder)$/i);
      if (mkInside) {
        return `create file "${mkInside[1].trim()}" in "${state.lastFolder}"`;
      }
    }

    // 4. "close that window" / "maximize it" / "snap it left"
    if (state.lastApp) {
      if (/^(?:maximize|minimize|restore)\s+(?:it|that\s+window)$/i.test(text)) {
        const verb = text.split(/\s+/)[0].toLowerCase();
        return `snap window ${verb}`;
      }
      if (/^snap\s+(?:it|that\s+window)\s+(left|right|top-left|top-right|bottom-left|bottom-right)$/i.test(text)) {
        const dir = text.match(/\b(left|right|top-left|top-right|bottom-left|bottom-right)$/i)[1];
        return `snap window to ${dir}`;
      }
      if (/^close\s+(?:it|that\s+(?:window|app|folder))$/i.test(text)) {
        const targetName = path.basename(state.lastApp, path.extname(state.lastApp));
        return `close active window`;
      }
    }

    return text;
  }

  function get() {
    return { ...state };
  }

  function clear() {
    state.lastFile = null;
    state.lastFiles = [];
    state.lastFolder = null;
    state.lastApp = null;
    state.lastHwnd = null;
    state.lastTabUrl = null;
    state.lastTabTitle = null;
    state.lastContact = null;
    state.lastAction = null;
    state.history = [];
  }

  return { record, resolveCommand, pickFileByHint, get, clear };
}

module.exports = { createWorkingMemory };
