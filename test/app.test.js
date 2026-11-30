'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../src/app');
const { Events, Phase, KickReason } = require('../src/constants');
const { seededRng } = require('./helpers/seededRng');

/** Opens a room through the HTTP API and returns its code. */
async function openRoom(url, body = { game: 'old-maid' }) {
  const res = await fetch(`${url}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201);
  return (await res.json()).code;
}

/** Resolves with the next `event` payload matching `predicate`. */
function next(socket, event, predicate = () => true) {
  return new Promise((resolve) => {
    const handler = (payload) => {
      if (predicate(payload)) {
        socket.off(event, handler);
        resolve(payload);
      }
    };
    socket.on(event, handler);
  });
}

describe('app (Socket.IO integration)', () => {
  let server;
  let io;
  let rooms;
  let url;
  const sockets = [];

  /** Connects a client to a room and waits for its first state. */
  const join = async (code, name) => {
    const socket = connect(url, { forceNew: true, transports: ['websocket'], auth: { room: code, name } });
    sockets.push(socket);
    socket.state = await next(socket, Events.STATE);
    socket.on(Events.STATE, (state) => { socket.state = state; });
    return socket;
  };

  before(async () => {
    ({ server, io, rooms } = createApp({
      rng: seededRng(9), hostKickVotes: 2, oneVotePerIp: false, createRoomLimit: { capacity: 100, perSecond: 1 },
    }));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
  });

  after(async () => {
    sockets.forEach((s) => s.disconnect());
    rooms.dispose();
    await new Promise((resolve) => io.close(resolve));
  });

  it('serves the home page and the room page', async () => {
    const home = await fetch(url);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /<title>Cards<\/title>/);
    const room = await fetch(`${url}/room/ABC234`);
    assert.equal(room.status, 200);
    assert.match(await room.text(), /id="room-code"/);
  });

  it('tidies room links: upper-cases codes and sends bad ones home', async () => {
    const lower = await fetch(`${url}/room/abc234`, { redirect: 'manual' });
    assert.equal(lower.status, 302);
    assert.equal(lower.headers.get('location'), '/room/ABC234');
    const bad = await fetch(`${url}/room/not-a-code`, { redirect: 'manual' });
    assert.equal(bad.status, 302);
    assert.equal(bad.headers.get('location'), '/');
  });

  it('opens rooms and looks them up by code', async () => {
    const code = await openRoom(url);
    const res = await fetch(`${url}/api/rooms/${code.toLowerCase()}`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      code, game: { id: 'old-maid', name: 'Old Maid' }, players: 0, maxPlayers: 10, phase: Phase.LOBBY, host: null,
    });
    const missing = await fetch(`${url}/api/rooms/ZZZZZZ`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'no-room');
  });

  it('rejects bad room requests with JSON errors', async () => {
    const post = (body, headers = { 'Content-Type': 'application/json' }) => fetch(`${url}/api/rooms`, { method: 'POST', headers, body });
    const unknown = await post(JSON.stringify({ game: 'chess' }));
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error, 'unknown-game');
    const malformed = await post('{"game":');
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error, 'bad-request');
    const huge = await post(JSON.stringify({ game: 'x'.repeat(5000) }));
    assert.equal(huge.status, 413);
    const nowhere = await fetch(`${url}/api/nothing-here`);
    assert.equal(nowhere.status, 404);
  });

  it('turns away clients with a code no room has', async () => {
    const socket = connect(url, { forceNew: true, transports: ['websocket'], reconnection: false, auth: { room: 'ZZZZZZ' } });
    sockets.push(socket);
    assert.deepEqual(await next(socket, Events.KICKED), { reason: KickReason.NO_ROOM });
  });

  it('keeps rooms apart', async () => {
    const [codeA, codeB] = [await openRoom(url), await openRoom(url)];
    const a = await join(codeA, 'Ana');
    const b = await join(codeB, 'Ana');
    assert.equal(a.state.room.code, codeA);
    assert.equal(b.state.room.code, codeB);
    assert.equal(b.state.you.name, 'Ana'); // names only need to be unique within a room
    assert.equal(b.state.members.length, 1);
    a.disconnect();
    b.disconnect();
  });

  it('runs the lobby, ready-ups, kicks, votes and a game end to end', async () => {
    const code = await openRoom(url);
    const host = await join(code, 'Hana');
    assert.equal(host.state.you.isHost, true);
    assert.equal(host.state.you.name, 'Hana');
    const guest1 = await join(code);
    const guest2 = await join(code);
    assert.equal(guest1.state.you.isHost, false);
    assert.equal(guest1.state.host, 'Hana');
    assert.equal((await (await fetch(`${url}/api/rooms/${code}`)).json()).players, 3);

    // Guests can't use host controls.
    guest1.emit(Events.START_GAME);
    assert.equal((await next(guest1, Events.ERROR)).code, 'not-host');

    // Host changes settings; everyone sees them.
    host.emit(Events.UPDATE_SETTINGS, { cardsPerPlayer: 6 });
    await next(guest2, Events.STATE, (s) => s.settings.cardsPerPlayer === 6);

    // Host kicks a guest, who is told why.
    const guest3 = await join(code);
    const kickedNotice = next(guest3, Events.KICKED);
    host.emit(Events.KICK_PLAYER, guest3.state.you.id);
    assert.deepEqual(await kickedNotice, { reason: KickReason.HOST });

    // The host can't start until every guest is ready.
    host.emit(Events.START_GAME);
    assert.equal((await next(host, Events.ERROR)).code, 'not-ready');
    guest1.emit(Events.SET_READY, true);
    guest2.emit(Events.SET_READY, true);
    await next(host, Events.STATE, (s) => s.canStart);

    // Start: everyone is dealt in and someone has the turn.
    host.emit(Events.START_GAME);
    const playing = await next(guest1, Events.STATE, (s) => s.phase === Phase.PLAYING);
    assert.equal(playing.game.seats.length, 3);
    assert.equal(playing.game.drawPile.count, 51 - 18);

    // Whoever's turn it is draws from the pile.
    const players = [host, guest1, guest2];
    await Promise.all(players.map((s) => (s.state.phase === Phase.PLAYING
      ? null : next(s, Events.STATE, (st) => st.phase === Phase.PLAYING))));
    const current = players.find((s) => s.state.game.isYourTurn);
    current.emit(Events.DRAW_FROM_PILE);
    await next(current, Events.STATE, (s) => s.game.drawPile.count === 51 - 18 - 1);

    // Guests vote out the host (threshold 2 in this test); the game carries on.
    const hostKicked = next(host, Events.KICKED);
    const newHostState = next(guest1, Events.STATE, (s) => s.you.isHost);
    guest1.emit(Events.VOTE_KICK_HOST);
    await next(guest2, Events.STATE, (s) => s.hostVote.votes === 1);
    guest2.emit(Events.VOTE_KICK_HOST);
    assert.deepEqual(await hostKicked, { reason: KickReason.VOTE });
    const after = await newHostState;
    assert.equal(after.phase, Phase.PLAYING);
    assert.equal(after.game.seats.length, 2);
    assert.equal(rooms.get(code).members.size, 2);
  });

  it('rejects malformed input without crashing', async () => {
    const socket = await join(await openRoom(url));
    socket.emit(Events.UPDATE_SETTINGS, null);
    assert.ok((await next(socket, Events.ERROR)).message);
    socket.emit(Events.DRAW_FROM_PLAYER, { evil: true });
    assert.ok((await next(socket, Events.ERROR)).message);
  });
});

describe('app security', () => {
  let server;
  let io;
  let rooms;
  let room;
  let url;
  const sockets = [];
  const connectWith = (options = {}) => {
    const socket = connect(url, {
      forceNew: true, transports: ['websocket'], reconnection: false, auth: { room: room.code }, ...options,
    });
    sockets.push(socket);
    return socket;
  };

  before(async () => {
    ({ server, io, rooms } = createApp({ maxConnectionsPerIp: 2, createRoomLimit: { capacity: 3, perSecond: 0.001 } }));
    await new Promise((resolve) => server.listen(0, resolve));
    url = `http://localhost:${server.address().port}`;
    room = rooms.get(await openRoom(url));
  });

  after(async () => {
    sockets.forEach((s) => s.disconnect());
    rooms.dispose();
    await new Promise((resolve) => io.close(resolve));
  });

  it('sends security headers', async () => {
    const res = await fetch(url);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  it('refuses connections opened by another website', async () => {
    const socket = connectWith({ extraHeaders: { Origin: 'https://evil.example' } });
    const error = await new Promise((resolve) => socket.on('connect_error', resolve));
    assert.ok(error);
    assert.equal(room.members.size, 0);
  });

  it('accepts connections from its own origin', async () => {
    const socket = connectWith({ extraHeaders: { Origin: url } });
    await next(socket, Events.STATE);
    socket.disconnect();
  });

  it('limits connections per address', async () => {
    await until(() => room.members.size === 0);
    const first = connectWith();
    const second = connectWith();
    await Promise.all([next(first, Events.STATE), next(second, Events.STATE)]);
    const third = connectWith();
    assert.deepEqual(await next(third, Events.KICKED), { reason: KickReason.TOO_MANY_CONNECTIONS });
    assert.equal(room.members.size, 2);
  });

  it('refuses to open rooms for another website', async () => {
    const res = await fetch(`${url}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ game: 'old-maid' }),
    });
    assert.equal(res.status, 403);
  });

  it('limits how many rooms one address can open', async () => {
    await openRoom(url); // the room opened in before() used the first of 3
    await openRoom(url);
    const res = await fetch(`${url}/api/rooms`, { method: 'POST' });
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error, 'rate-limited');
  });

  it('rate-limits a client that floods messages', async () => {
    const socket = sockets.find((s) => s.connected);
    const limited = next(socket, Events.ERROR, (e) => e.code === 'rate-limited');
    for (let i = 0; i < 50; i += 1) socket.emit(Events.DRAW_FROM_PILE);
    assert.equal((await limited).code, 'rate-limited');
  });
});

/** Polls until `condition` is true. */
async function until(condition, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
