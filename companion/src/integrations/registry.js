'use strict';

// One inventory for the downloaded research repositories. It keeps optional
// dependencies from silently becoming parallel agent loops inside NEXUS.
const fs = require('fs');
const path = require('path');
const { helperPath } = require('./flaui-reader');
const { resolveRuntime: resolveOmniRuntime } = require('./omniparser');

function repositoryRoot(env = process.env) {
  return env.NEXUS_REPOSITORIES_DIR || path.join(env.USERPROFILE || '', 'Downloads', 'NEXUS-Git-Repositories');
}
function exists(root, name) { return Boolean(root && fs.existsSync(path.join(root, name))); }

function createIntegrationRegistry({ env = process.env, resourcesPath = process.resourcesPath } = {}) {
  const root = repositoryRoot(env);
  const configured = (key) => Boolean(env[key] && String(env[key]).trim());
  const flauiHelper = helperPath(env, resourcesPath);
  const flauiReady = fs.existsSync(flauiHelper);
  const omni = resolveOmniRuntime(env, resourcesPath);
  const omniReady = omni.ready;
  const browserPython = env.NEXUS_BROWSER_USE_PYTHON || path.resolve(__dirname, '../../../resources/browser-use-venv/Scripts/python.exe');
  const browserReady = fs.existsSync(browserPython);
  function status() {
    return {
      root,
      ufo: { repository: exists(root, 'UFO'), adapted: true, active: true, runtime: 'nexus-planner', role: 'task decomposition and planner boundaries' },
      agentS: { repository: exists(root, 'Agent-S'), adapted: true, active: true, runtime: 'nexus-trajectory', role: 'trajectory reflection and recovery' },
      flaui: { repository: exists(root, 'FlaUI'), adapted: flauiReady, active: flauiReady, executable: flauiReady ? flauiHelper : null, runtime: flauiReady ? 'flaui-reader' : 'windows-uia', role: 'fallback Windows UIA reader' },
      omniParser: { repository: exists(root, 'OmniParser'), adapted: true, active: omniReady, model: omniReady ? omni.model : null, runtime: omniReady ? 'omniparser-detector' : 'not-installed', role: 'optional visual control fallback' },
      browserUse: { repository: exists(root, 'browser-use'), adapted: browserReady, installed: browserReady, active: false, runtime: browserReady ? 'installed-reference-package' : 'not-installed', python: browserReady ? browserPython : null, role: 'reference package; independent agent remains disabled so it cannot bypass NEXUS safety' },
      browserCdp: { adapted: true, active: configured('NEXUS_BROWSER_CDP_URL'), runtime: configured('NEXUS_BROWSER_CDP_URL') ? 'nexus-readonly-cdp' : 'desktop-ui', role: 'optional read-only page text/control observation; actions stay with Hands' },
      windowsAgentArena: { repository: exists(root, 'WindowsAgentArena'), adapted: true, active: true, runtime: 'nexus-evaluator', role: 'evaluation scenario source' }
    };
  }
  return { status };
}

module.exports = { createIntegrationRegistry, repositoryRoot };
