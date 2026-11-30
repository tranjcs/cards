'use strict';

const { OldMaidGame } = require('./OldMaidGame');

/**
 * @typedef {object} GameType
 * @property {string} id - stable id used in URLs and the API
 * @property {string} name - shown to players
 * @property {typeof OldMaidGame} Game - the rules (a CardGame subclass)
 */

/** Games a room can be created for. Add new games here and to the home page. */
const GAMES = Object.freeze({
  'old-maid': Object.freeze({ id: 'old-maid', name: 'Old Maid', Game: OldMaidGame }),
});

const DEFAULT_GAME_ID = 'old-maid';

/**
 * @param {unknown} id - untrusted
 * @returns {GameType|null}
 */
function findGame(id) {
  return typeof id === 'string' && Object.hasOwn(GAMES, id) ? GAMES[id] : null;
}

module.exports = { GAMES, DEFAULT_GAME_ID, findGame };
