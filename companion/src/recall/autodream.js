'use strict';
// AutoDream: Background Memory Consolidation (Phase 5)
// Reference: Anthropic Claude Code services/autoDream/consolidationPrompt.ts
//
// Periodically (idle / shutdown) reviews recent transcripts, facts, and settings,
// resolves contradictions, prunes outdated information, and distills user preferences
// into a clean Markdown profile (~/.nexus/profile.md or userData/profile.md).
// On session boot, this file is loaded instantly, avoiding slow raw history scans.

const fs = require('fs');
const path = require('path');

const MAX_PROFILE_LINES = 100;
const MAX_PROFILE_BYTES = 25000;

function defaultProfilePath(userDataDir) {
  const dir = userDataDir || (process.env.APPDATA ? path.join(process.env.APPDATA, 'NEXUS') : path.join(require('os').homedir(), '.nexus'));
  return path.join(dir, 'profile.md');
}

/**
 * Loads the pre-compiled, distilled Markdown profile directly from disk.
 * Runs instantly at session start.
 */
function loadDistilledProfile(profilePath) {
  try {
    if (fs.existsSync(profilePath)) {
      const content = fs.readFileSync(profilePath, 'utf8').trim();
      if (content.length > 0 && content.length <= MAX_PROFILE_BYTES) {
        return content;
      }
    }
  } catch (_) {}
  return null;
}

/**
 * AutoDream consolidation pass:
 * Reads recent transcripts, memory facts, and user actions to distill
 * a unified, contradiction-free user profile.
 */
async function autoDream({ memory, chats, profilePath, log = () => {} }) {
  log('[autoDream] Starting background memory consolidation...');
  try {
    const facts = memory && typeof memory.facts === 'object' ? memory.facts : [];
    const prof = memory && typeof memory.profile === 'function' ? memory.profile() : {};
    
    // Gather recent chat signals
    let recentChats = [];
    if (chats && typeof chats.recent === 'function') {
      try {
        recentChats = chats.recent(0, 30);
      } catch (_) {}
    }

    // Extract preferred apps, contacts, and UI settings dynamically (Letta MemFS / Claude Code autoDream style)
    const appCounts = new Map();
    const contactCounts = new Map();
    let preferredTheme = null;
    const appVerbRe = /\b(?:open|launch|start|switch to|message|text)\s+([a-z][a-z0-9+._ -]{2,26})/gi;
    const stopAppWords = new Set(['the', 'app', 'file', 'folder', 'tab', 'window', 'page', 'it', 'that', 'this', 'my', 'your']);

    for (const c of recentChats) {
      const text = String((c.title || '') + ' ' + (c.messages || []).map(m => m.text).join(' '));
      const lower = text.toLowerCase();
      if (/\b(?:light theme|light mode)\b/.test(lower)) preferredTheme = 'Light Theme';
      if (/\b(?:dark theme|dark mode)\b/.test(lower)) preferredTheme = 'Dark Theme';

      const knownApps = ['whatsapp', 'chrome', 'notepad', 'calculator', 'spotify', 'settings', 'edge', 'word', 'excel', 'discord', 'slack', 'telegram', 'teams', 'code', 'terminal', 'explorer'];
      for (const a of knownApps) {
        if (lower.includes(a)) appCounts.set(a, (appCounts.get(a) || 0) + 1);
      }
      appVerbRe.lastIndex = 0;
      let am;
      while ((am = appVerbRe.exec(text))) {
        const candidate = am[1].trim().split(/\s+(?:and|then|to|that|saying|with)\b/i)[0].trim().toLowerCase();
        if (candidate && candidate.length >= 3 && candidate.length <= 24 && !stopAppWords.has(candidate) && !/^(?:\d+|yes|no|here)$/.test(candidate)) {
          if (/\b(?:message|text)\s+/i.test(am[0])) {
            contactCounts.set(candidate, (contactCounts.get(candidate) || 0) + 1);
          } else {
            appCounts.set(candidate, (appCounts.get(candidate) || 0) + 1);
          }
        }
      }
    }

    const CANONICAL_APP_NAMES = {
      whatsapp: 'WhatsApp', chrome: 'Google Chrome', notepad: 'Notepad', calculator: 'Calculator',
      spotify: 'Spotify', settings: 'Windows Settings', edge: 'Microsoft Edge', word: 'Microsoft Word',
      excel: 'Microsoft Excel', discord: 'Discord', slack: 'Slack', telegram: 'Telegram',
      teams: 'Microsoft Teams', code: 'Visual Studio Code', terminal: 'Windows Terminal', explorer: 'File Explorer'
    };

    const sortedApps = Array.from(appCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(e => CANONICAL_APP_NAMES[e[0]] || (e[0].charAt(0).toUpperCase() + e[0].slice(1)));

    const sortedContacts = Array.from(contactCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(e => e[0].replace(/\b\w/g, (ch) => ch.toUpperCase()));

    const lines = [
      '# NEXUS Distilled User Profile',
      '*Consolidated background memory for rapid session context.*',
      '',
      '## Identity & Contact',
    ];

    if (prof['name.full']) lines.push(`- **Full Name**: ${prof['name.full']}`);
    if (prof.email) lines.push(`- **Email**: ${prof.email}`);
    if (prof.phone) lines.push(`- **Phone**: ${prof.phone}`);
    if (prof.school || prof.major) lines.push(`- **Education**: ${[prof.school, prof.major].filter(Boolean).join(' - ')}`);
    if (prof.company || prof.title) lines.push(`- **Professional**: ${[prof.title, prof.company].filter(Boolean).join(' at ')}`);
    if (sortedContacts.length > 0) lines.push(`- **Frequent Contacts**: ${sortedContacts.join(', ')}`);

    lines.push('', '## System & Workflow Preferences');
    if (preferredTheme) lines.push(`- **Desktop Mode**: ${preferredTheme}`);
    if (sortedApps.length > 0) lines.push(`- **Frequently Used Apps**: ${sortedApps.slice(0, 8).join(', ')}`);
    lines.push('- **Response Style**: Concise spoken progress (max 5 words), step-by-step native tool execution.');

    // Deduplicate newest non-sensitive durable facts
    const seenFacts = new Set();
    const durableFacts = [];
    for (let i = facts.length - 1; i >= 0; i--) {
      const f = facts[i];
      if (!f || f.sensitive || !f.value) continue;
      const norm = String(f.value).trim().toLowerCase();
      if (!norm || seenFacts.has(norm)) continue;
      seenFacts.add(norm);
      durableFacts.push(f);
      if (durableFacts.length >= 18) break;
    }
    if (durableFacts.length > 0) {
      lines.push('', '## Durable Facts & Directives');
      for (const f of durableFacts.reverse()) {
        lines.push(`- ${f.key && f.key !== 'note' ? f.key + ': ' : ''}${f.value}`);
      }
    }

    lines.push('', `*Last Dream Synthesis: ${new Date().toISOString()}*`);

    const resultMarkdown = lines.slice(0, MAX_PROFILE_LINES).join('\n');
    const targetPath = profilePath || defaultProfilePath();
    const targetDir = path.dirname(targetPath);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    fs.writeFileSync(targetPath, resultMarkdown, 'utf8');
    log(`[autoDream] Successfully consolidated profile into: ${targetPath} (${resultMarkdown.length} bytes)`);
    return { ok: true, path: targetPath, bytes: resultMarkdown.length };
  } catch (err) {
    log(`[autoDream] Consolidation error: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

module.exports = {
  autoDream,
  loadDistilledProfile,
  defaultProfilePath
};
