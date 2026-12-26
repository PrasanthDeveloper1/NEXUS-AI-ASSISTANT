'use strict';

/**
 * Browser & Multimodal Capture Coordinator Helper (Stage 7)
 *
 * Bridges live Chrome MV3 Extension (`chrome.debugger`) + port CDP observation
 * and visual OmniParser/UIA read assembly cleanly out of companion/index.js.
 */

function createCaptureCoordinator({ observeBrowser, getExtensionBridge, getOmniParser, log = () => {} } = {}) {
  async function observeActiveBrowser(endpoint, options = {}) {
    const extensionBridge = typeof getExtensionBridge === 'function' ? getExtensionBridge() : null;
    try {
      return await observeBrowser(endpoint, { ...options, extensionBridge });
    } catch (e) {
      log('[capture-coordinator] browserObserve error: ' + e.message);
      return { ok: false, reason: 'Browser observation error' };
    }
  }

  async function observeVisualControls(jpeg, opts = {}) {
    const parser = typeof getOmniParser === 'function' ? getOmniParser() : null;
    if (!parser || typeof parser.observe !== 'function') return null;
    return parser.observe(jpeg, opts);
  }

  return { observeActiveBrowser, observeVisualControls };
}

module.exports = { createCaptureCoordinator };
