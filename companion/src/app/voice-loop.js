'use strict';

/**
 * Voice & Spoken Clause Preprocessing Helper (Stage 7)
 *
 * Normalizes Whisper STT phonetic slips ("light team" -> "light theme",
 * "nordpad" -> "notepad", etc.) before routing to workflows or HandsAgent.
 */

const { normalizeSpokenQuery } = require('../workflows/semantic-router');

function cleanVoiceTranscript(rawText) {
  return normalizeSpokenQuery(String(rawText || '').trim());
}

module.exports = { cleanVoiceTranscript, normalizeSpokenQuery };
