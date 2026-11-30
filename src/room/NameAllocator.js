'use strict';

const MAX_NAME_LENGTH = 16;
// Server-issued default names; a reconnecting tab may reclaim its old one.
const PLAYER_NAME = /^Player ([1-9]\d{0,5})$/;
// Letters, combining marks, digits, spaces and a little punctuation. Everything else
// (markup, emoji, control and invisible characters, bidi overrides) is dropped.
const DISALLOWED = /[^\p{L}\p{M}\p{N} '._-]/gu;

/**
 * Cleans an untrusted display name.
 * @param {unknown} value
 * @returns {string} at most MAX_NAME_LENGTH characters; '' if nothing usable is left
 */
function cleanName(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .slice(0, 64)
    .normalize('NFC')
    .replace(DISALLOWED, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...cleaned].slice(0, MAX_NAME_LENGTH).join('').trim();
}

/**
 * Hands out unique names. Players may pick their own (cleaned, and numbered if someone
 * already has it); everyone else gets "Player N". A reconnecting tab asks for the name
 * it had, so it gets it back if nobody took it meanwhile.
 */
class NameAllocator {
  constructor() {
    this.highest = 0;
  }

  /**
   * @param {unknown} requested - untrusted name the player picked or had before reconnecting
   * @param {(name: string) => boolean} isTaken
   * @returns {string}
   */
  allocate(requested, isTaken) {
    const name = cleanName(requested);
    const match = PLAYER_NAME.exec(name);
    if (match) {
      if (isTaken(name)) return this.nextDefault(isTaken);
      // Keep new numbers above any reclaimed one so they never collide.
      this.highest = Math.max(this.highest, Number(match[1]));
      return name;
    }
    if (!name) return this.nextDefault(isTaken);
    if (!isTaken(name)) return name;
    for (let n = 2; ; n += 1) {
      const suffix = ` ${n}`;
      const candidate = `${[...name].slice(0, MAX_NAME_LENGTH - suffix.length).join('').trimEnd()}${suffix}`;
      if (!isTaken(candidate)) return candidate;
    }
  }

  /** @private */
  nextDefault(isTaken) {
    let name;
    do {
      this.highest += 1;
      name = `Player ${this.highest}`;
    } while (isTaken(name));
    return name;
  }
}

module.exports = { NameAllocator, cleanName, MAX_NAME_LENGTH };
