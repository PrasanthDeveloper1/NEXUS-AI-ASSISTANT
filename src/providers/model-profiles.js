'use strict';

/**
 * Local VLM Model Profiles & Protocol Configurations (Stage 7)
 *
 * Centralizes hardware tiers, VRAM estimates, HuggingFace aliases, and per-model
 * action/thinking formats (Qwen3-VL `[DO:...]` / JSON Schema vs UI-TARS `Thought:/Action:`).
 */

const LOCAL_MODEL_PROFILES = [
  { alias: 'qwen3.5:4b', label: 'Qwen3.5 4B', minVramGB: 6, protocol: 'do_tag', supportsJsonSchema: true, ctxDefault: 8192 },
  {
    alias: 'qwen3-vl:2b',
    label: 'Qwen3-VL 2B (Ultra-Fast / 2-4 GB VRAM)',
    minVramGB: 2,
    protocol: 'do_tag',
    supportsJsonSchema: true,
    ctxDefault: 8192
  },
  {
    alias: 'qwen3-vl:4b',
    label: 'Qwen3-VL 4B Q4 (Balanced / 6 GB RTX 3050)',
    minVramGB: 5,
    protocol: 'do_tag',
    supportsJsonSchema: true,
    ctxDefault: 16384
  },
  {
    alias: 'qwen3-vl:4b-q8',
    label: 'Qwen3-VL 4B Q8 (Higher Precision / 8+ GB VRAM)',
    minVramGB: 7,
    protocol: 'do_tag',
    supportsJsonSchema: true,
    ctxDefault: 16384
  },
  {
    alias: 'qwen3-vl:8b',
    label: 'Qwen3-VL 8B (High Reasoning / 10-12+ GB VRAM)',
    minVramGB: 9,
    protocol: 'do_tag',
    supportsJsonSchema: true,
    ctxDefault: 16384
  },
  {
    alias: 'ui-tars:7b',
    label: 'UI-TARS 7B (Specialist GUI Grounding / 8-10+ GB VRAM)',
    minVramGB: 8,
    protocol: 'ui_tars',
    supportsJsonSchema: false,
    ctxDefault: 8192
  }
];

function getModelProfile(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  return LOCAL_MODEL_PROFILES.find(p => p.alias === id) || LOCAL_MODEL_PROFILES.find((p) => id.includes(p.alias.split(':')[0]) && id.includes(p.alias.split(':')[1])) || LOCAL_MODEL_PROFILES[0];
}

function getModelProfiles() {
  return LOCAL_MODEL_PROFILES.map((p) => ({ ...p }));
}

module.exports = { LOCAL_MODEL_PROFILES, getModelProfile, getModelProfiles };
