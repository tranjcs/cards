'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { RoomRegistry } = require('../src/room/RoomRegistry');
const { generateRoomCode, normalizeRoomCode, CODE_ALPHABET } = require('../src/room/roomCode');
const { Room } = require('../src/room/Room');
const { seededRng } = require('./helpers/seededRng');

describe('room codes', () => {
  it('are six characters without look-alikes such as 0/O and 1/I', () => {
    const rng = seededRng(1);
    for (let i = 0; i < 200; i += 1) assert.match(generateRoomCode(rng), /^[A-HJ-NP-Z2-9]{6}$/);
    assert.equal(CODE_ALPHABET.length, 32);
  });

  it('are matched regardless of case and surrounding spaces', () => {
    assert.equal(normalizeRoomCode(' abc234 '), 'ABC234');
    for (const bad of ['ABC23', 'ABC2345', 'ABCO23', 'ABC-23', '', null, 42, { code: 'ABC234' }, 'A'.repeat(1000)]) {
      assert.equal(normalizeRoomCode(bad), null, String(bad));
    }
  });
});

describe('RoomRegistry', () => {
  let rooms;
  let now;

  const createRegistry = (options = {}) => {
    rooms = new RoomRegistry({
      rng: seededRng(7),
      createRoom: (code, game) => new Room({ code, game, onChange: () => {} }),
      ...options,
    });
    return rooms;
  };

  beforeEach(() => {
    now = Date.now();
    createRegistry();
  });

  it('opens rooms with unique codes and finds them by code', () => {
    const a = rooms.create('mafia');
    const b = rooms.create();
    assert.notEqual(a.code, b.code);
    assert.equal(a.settings.game, 'mafia');
    assert.equal(b.settings.game, 'old-maid');
    assert.equal(rooms.get(a.code), a);
    assert.equal(rooms.get(a.code.toLowerCase()), a);
    assert.equal(rooms.get('ZZZZZZ'), undefined);
    assert.equal(rooms.get(undefined), undefined);
    assert.equal(rooms.size, 2);
  });

  it('refuses unknown games', () => {
    assert.throws(() => rooms.create('chess'), { code: 'unknown-game' });
    assert.throws(() => rooms.create({ toString: () => 'old-maid' }), { code: 'unknown-game' });
  });

  it('closes rooms that stay empty, but keeps busy ones', () => {
    createRegistry({ emptyRoomTtlMs: 1000 });
    const empty = rooms.create();
    const busy = rooms.create();
    busy.join('a');
    rooms.sweep(now + 999);
    assert.equal(rooms.size, 2);
    rooms.sweep(now + 60000);
    assert.equal(rooms.get(empty.code), undefined);
    assert.equal(rooms.get(busy.code), busy);
  });

  it('limits how many rooms are open, making room by closing stale ones first', () => {
    createRegistry({ maxRooms: 2, emptyRoomTtlMs: 0 });
    rooms.create().join('a');
    rooms.create().join('b');
    assert.throws(() => rooms.create(), { code: 'too-many-rooms' });
    const [first] = rooms.rooms.values();
    first.leave('a'); // now empty, and the TTL is 0
    rooms.create();
    assert.equal(rooms.size, 2);
  });
});
