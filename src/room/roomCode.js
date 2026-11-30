'use strict';

const { randomInt, secureRandom } = require('../random');

// No 0/O or 1/I, so codes read out loud or copied by hand don't get mixed up.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/**
 * A random room code like "6A8FMA". 32^6 ≈ 1 billion codes, so they can't be guessed.
 * @param {import('../random').Rng} [rng]
 * @returns {string}
 */
function generateRoomCode(rng = secureRandom) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length, rng)];
  return code;
}

/**
 * Validates an untrusted code, ignoring case and surrounding spaces.
 * @param {unknown} value
 * @returns {string|null} the code in upper case, or null if it isn't a valid code
 */
function normalizeRoomCode(value) {
  if (typeof value !== 'string' || value.length > 32) return null;
  const code = value.trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}

module.exports = { generateRoomCode, normalizeRoomCode, CODE_ALPHABET, CODE_LENGTH };
