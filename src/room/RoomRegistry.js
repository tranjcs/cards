'use strict';

const { generateRoomCode, normalizeRoomCode } = require('./roomCode');
const { GameType, GAME_TYPES } = require('../game/GameSettings');
const { ActionError } = require('../errors');

const DEFAULT_MAX_ROOMS = 500;
const DEFAULT_EMPTY_ROOM_TTL_MS = 5 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 100;

/**
 * All open rooms, by code. A room is created empty (its creator joins a moment later,
 * from the room page) and is closed once it has been empty for `emptyRoomTtlMs`, which
 * also gives everyone time to reload the page without losing the room.
 */
class RoomRegistry {
  /**
   * @param {object} options
   * @param {(code: string, game: string) => import('./Room').Room} options.createRoom
   * @param {number} [options.maxRooms] - open rooms at once
   * @param {number} [options.emptyRoomTtlMs] - how long an empty room is kept
   * @param {import('../random').Rng} [options.rng]
   */
  constructor({
    createRoom,
    maxRooms = DEFAULT_MAX_ROOMS,
    emptyRoomTtlMs = DEFAULT_EMPTY_ROOM_TTL_MS,
    rng,
  }) {
    this.createRoom = createRoom;
    this.maxRooms = maxRooms;
    this.emptyRoomTtlMs = emptyRoomTtlMs;
    this.rng = rng;
    /** @type {Map<string, import('./Room').Room>} */
    this.rooms = new Map();
  }

  get size() {
    return this.rooms.size;
  }

  /**
   * Opens a new, empty room. The host can still switch games in the lobby.
   * @param {unknown} [game] - untrusted; one of GameType
   * @returns {import('./Room').Room}
   * @throws {ActionError} 'unknown-game' or 'too-many-rooms'
   */
  create(game = GameType.OLD_MAID) {
    if (!GAME_TYPES.includes(game)) throw new ActionError('unknown-game', "That game isn't available.");
    if (this.rooms.size >= this.maxRooms) this.sweep();
    if (this.rooms.size >= this.maxRooms) {
      throw new ActionError('too-many-rooms', 'Too many rooms are open right now. Try again in a few minutes.');
    }
    const code = this.unusedCode();
    const room = this.createRoom(code, /** @type {string} */ (game));
    this.rooms.set(code, room);
    return room;
  }

  /**
   * @param {unknown} code - untrusted; case doesn't matter
   * @returns {import('./Room').Room|undefined}
   */
  get(code) {
    const normalized = normalizeRoomCode(code);
    return normalized ? this.rooms.get(normalized) : undefined;
  }

  /** Closes rooms that have been empty for too long. */
  sweep(now = Date.now()) {
    for (const [code, room] of this.rooms) {
      if (room.isEmpty && now - room.emptySince >= this.emptyRoomTtlMs) {
        room.dispose();
        this.rooms.delete(code);
      }
    }
  }

  /** Stops every room's timers. Call on shutdown. */
  dispose() {
    for (const room of this.rooms.values()) room.dispose();
    this.rooms.clear();
  }

  /** @private */
  unusedCode() {
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      const code = generateRoomCode(this.rng);
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Could not find an unused room code');
  }
}

module.exports = { RoomRegistry, DEFAULT_MAX_ROOMS, DEFAULT_EMPTY_ROOM_TTL_MS };
