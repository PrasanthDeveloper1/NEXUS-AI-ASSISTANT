'use strict';

/**
 * Local Inference Engine Provider Facade (Stage 7)
 *
 * Exposes llama-server lifecycle alongside `model-profiles.js` so `src/`
 * provider selection stays modular and uniform across Electron & tests.
 */

const llamaServer = require('../llama-server');
const { LOCAL_MODEL_PROFILES, getModelProfile, getModelProfiles } = require('./model-profiles');

async function getStatusWithProfiles(activeAlias = '') {
  const st = await llamaServer.getStatus();
  const alias = activeAlias || (st && st.alias) || llamaServer.DEFAULT_MODEL_ALIAS || 'qwen3-vl:4b';
  return {
    ...st,
    activeProfile: getModelProfile(alias),
    profiles: getModelProfiles()
  };
}

module.exports = {
  ...llamaServer,
  LOCAL_MODEL_PROFILES,
  getModelProfile,
  getModelProfiles,
  getStatusWithProfiles
};
