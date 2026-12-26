'use strict';

// Provider policy informed by Microsoft UFO2, FlaUI, and OmniParser:
// Native Windows UIA comes first; when sparse (< SPARSE_UI_THRESHOLD), inside
// Chromium/hybrid apps lacking viewport editable controls, or recovering from a
// failed/stalled turn, FlaUI, OmniParser visual detections, and Windows OCR
// boxes are fused in.
const SPARSE_UI_THRESHOLD = 8;
const HYBRID_VISUAL_THRESHOLD = 24;
const HYBRID_APP_RE = /^(?:msedge|chrome|brave|opera|firefox|arc|whatsapp(?:\.root)?|discord|slack|teams|ms-teams|code|obsidian|notion|spotify)(?:\.exe)?$/i;

function isAddressBarControl(el) {
  return /\b(?:address\s*(?:and|&)\s*search\s*bar|address\s*bar|omnibox|location\s*bar|search\s+or\s+enter\s+web\s+address)\b/i.test(String(el && el.name || ''));
}

function viewportEditableCount(elements) {
  return (Array.isArray(elements) ? elements : []).filter((el) => {
    const type = String(el && el.type || '');
    const inContentY = !Array.isArray(el && el.box) || el.box[1] > 0.105;
    return inContentY && !isAddressBarControl(el) && /(?:edit|combobox|search|document|textbox)/i.test(type);
  }).length;
}

function shouldRunVisualGrounding({ elements, fg, cap, forceVisual } = {}) {
  if (!cap || !cap.jpeg) return false;
  if (forceVisual) return true;
  const list = Array.isArray(elements) ? elements : [];
  if (list.length < SPARSE_UI_THRESHOLD) return true;
  const proc = String(fg && fg.process || '').trim();
  if (viewportEditableCount(list) === 0 && (HYBRID_APP_RE.test(proc) || list.length <= 35)) {
    return true;
  }
  if (HYBRID_APP_RE.test(proc) && list.length < HYBRID_VISUAL_THRESHOLD) {
    return true;
  }
  return false;
}

function describeObservation({ elements, cap, nativeAvailable, flauiAvailable, omniAvailable, ocrAvailable } = {}) {
  const count = Array.isArray(elements) ? elements.length : 0;
  const visual = Boolean(cap && cap.dataUrl);
  const sparse = count < SPARSE_UI_THRESHOLD;
  const providers = [];
  if (nativeAvailable !== false) providers.push('windows-uia');
  if (flauiAvailable) providers.push('flaui');
  if (omniAvailable) providers.push('omniparser');
  if (ocrAvailable) providers.push('windows-ocr');
  return {
    providers,
    primary: count ? 'windows-uia' : (visual ? (omniAvailable ? 'omniparser' : 'screenshot') : 'none'),
    visualFallback: visual && sparse,
    sparseNative: visual && count > 0 && sparse,
    viewportEditables: viewportEditableCount(elements),
    controls: count,
    hasScreenshot: visual
  };
}

function promptLine(observation) {
  if (!observation) return '';
  if (observation.sparseNative) {
    return 'Observation: only ' + observation.controls + ' native controls were exposed (custom/Electron UI). Use OCR/visual candidates, keyboard shortcuts, or x,y coordinates from the screenshot.';
  }
  if (observation.visualFallback) return 'Observation: no usable native controls were found. Use OCR/visual candidates, keyboard shortcuts, or x,y coordinates from the screenshot.';
  if (observation.viewportEditables === 0) {
    return 'Observation: ' + observation.controls + ' UIA controls found, but NO webpage/content text inputs exposed below the top bar. Use OCR box IDs, OmniParser visual candidates, or x,y coordinates inside the page (y > 0.11).';
  }
  return 'Observation: ' + observation.controls + ' native controls from ' + (observation.primary || 'the screen') + ' are available.';
}

module.exports = { describeObservation, promptLine, shouldRunVisualGrounding, isAddressBarControl, viewportEditableCount, SPARSE_UI_THRESHOLD, HYBRID_VISUAL_THRESHOLD };
