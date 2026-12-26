'use strict';

// NEXUS attaches to a browser launched with a local CDP endpoint, or whenever a
// Chromium browser is in the foreground and CDP is active.
const CHROMIUM_PROCS = /^(?:chrome|msedge|brave|opera|arc)(?:\.exe)?$/i;

function browserPolicy(contract, env = process.env, fg = null) {
  const proc = String(fg && fg.process || '').trim();
  const isBrowserTask = Boolean(contract && contract.type === 'browser');
  const isChromiumFront = Boolean(proc && CHROMIUM_PROCS.test(proc));
  if (!isBrowserTask && !isChromiumFront) return { mode: 'desktop-ui', reason: 'not a browser task' };
  const endpoint = String(env.NEXUS_BROWSER_CDP_URL || '').trim();
  if (!/^ws:\/\/127\.0\.0\.1:|^http:\/\/127\.0\.0\.1:/i.test(endpoint)) return { mode: 'desktop-ui', reason: 'no local CDP endpoint configured' };
  return { mode: 'browser-cdp', endpoint, reason: 'local endpoint configured' };
}

module.exports = { browserPolicy };
