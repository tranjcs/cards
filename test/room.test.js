'use strict';

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { Room } = require('../src/room/Room');
const { Phase, KickReason } = require('../src/constants');
const { ActionError } = require('../src/errors');
const { seededRng } = require('./helpers/seededRng');

describe('Room', () => {
  let room;
  let changes;
  let kicked;

  const create = (options = {}) => {
    changes = 0;
    kicked = [];
    room = new Room({
      onChange: () => { changes += 1; },
      onKick: (id, reason) => kicked.push({ id, reason }),
      rng: seededRng(42),
      ...options,
    });
    return room;
  };
  const joinAll = (...ids) => ids.forEach((id) => room.join(id));
  const readyUp = (...ids) => ids.forEach((id) => room.setReady(id, true));
  const publicIdOf = (id) => room.members.get(id).publicId;

  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    create();
  });

  afterEach(() => {
    room.dispose();
    mock.timers.reset();
  });

  describe('joining', () => {
    it('makes the first person the host and everyone else a guest', () => {
      joinAll('a', 'b', 'c');
      assert.equal(room.hostId, 'a');
      assert.equal(room.stateFor('a').you.isHost, true);
      assert.equal(room.stateFor('b').you.isHost, false);
      assert.equal(room.stateFor('b').host, 'Player 1');
      assert.equal(room.phase, Phase.LOBBY);
      assert.equal(changes, 3);
    });

    it('gives unique names and lets a reconnecting player reclaim theirs', () => {
      room.join('a');
      room.join('b', 'Player 7');
      room.join('c', 'Player 7'); // taken
      room.join('d', '');
      assert.deepEqual(room.stateFor('a').members.map((m) => m.name), ['Player 1', 'Player 7', 'Player 8', 'Player 9']);
    });

    it('lets players pick a name, numbering duplicates', () => {
      room.join('a', 'Alex');
      room.join('b', 'alex'); // names are unique regardless of case
      room.join('c', '  Sam\u202E <b>Lee</b>  '); // markup and bidi overrides are dropped
      room.join('d', 'A very long name indeed');
      assert.deepEqual(room.stateFor('a').members.map((m) => m.name), ['Alex', 'alex 2', 'Sam bLeeb', 'A very long name']);
      room.leave('b');
      room.join('b2', 'alex 2'); // a reconnecting tab gets its numbered name back
      assert.equal(room.members.get('b2').name, 'alex 2');
    });

    it('ignores a second join from the same connection', () => {
      room.join('a');
      room.join('a');
      assert.equal(room.members.size, 1);
    });

    it('hands the host role to the longest-connected guest when the host leaves', () => {
      joinAll('a', 'b', 'c');
      room.leave('a');
      assert.equal(room.hostId, 'b');
      room.leave('b');
      room.leave('c');
      assert.equal(room.hostId, null);
      room.join('d');
      assert.equal(room.hostId, 'd');
    });

    it('does not reveal connection ids to other clients', () => {
      joinAll('secret-a', 'secret-b');
      assert.equal(JSON.stringify(room.stateFor('secret-b')).includes('secret-a'), false);
    });
  });

  describe('host controls', () => {
    beforeEach(() => {
      joinAll('a', 'b', 'c');
      readyUp('b', 'c');
    });

    it('lets only the host change settings', () => {
      room.updateSettings('a', { cardsPerPlayer: 5 });
      assert.equal(room.stateFor('b').settings.cardsPerPlayer, 5);
      assert.equal(room.stateFor('b').settings.maxCardsPerPlayer, 17);
      assert.throws(() => room.updateSettings('b', { cardsPerPlayer: 3 }), { code: 'not-host' });
      assert.throws(() => room.updateSettings('a', { cardsPerPlayer: 99 }), { code: 'invalid-settings' });
    });

    it('lets only the host start the game, with at least two players', () => {
      assert.throws(() => room.startGame('b'), { code: 'not-host' });
      room.startGame('a');
      assert.equal(room.phase, Phase.PLAYING);
      assert.deepEqual(room.game.playerIds, ['a', 'b', 'c']);
      assert.throws(() => room.startGame('a'), { code: 'game-running' });
      assert.throws(() => room.updateSettings('a', { cardsPerPlayer: 3 }), { code: 'game-running' });
    });

    it('refuses to start alone', () => {
      create();
      room.join('a');
      assert.equal(room.stateFor('a').canStart, false);
      assert.throws(() => room.startGame('a'), ActionError);
    });

    it('deals the chosen number of cards', () => {
      room.updateSettings('a', { cardsPerPlayer: 4 });
      room.startGame('a');
      assert.equal(room.game.drawPile.size, 51 - 12);
    });

    it('can kick a guest, who is removed and disconnected', () => {
      room.kick('a', publicIdOf('b'));
      assert.equal(room.members.has('b'), false);
      assert.deepEqual(kicked, [{ id: 'b', reason: KickReason.HOST }]);
    });

    it('rejects kicks by guests, of yourself, or of unknown players', () => {
      assert.throws(() => room.kick('b', publicIdOf('c')), { code: 'not-host' });
      assert.throws(() => room.kick('a', publicIdOf('a')), { code: 'kick-self' });
      assert.throws(() => room.kick('a', 'p999'), { code: 'no-such-player' });
      assert.deepEqual(kicked, []);
    });

    it('can kick a player mid-game; their cards go to the next player', () => {
      room.startGame('a');
      room.kick('a', publicIdOf('b'));
      const { game } = room;
      assert.equal(game.isSeated('b'), false);
      const held = game.playerIds.reduce((sum, id) => sum + game.handOf(id).size, 0);
      assert.equal(held + game.drawPile.size + game.discardPile.size, 51); // no cards lost
    });

    it('can end a game and start another', () => {
      room.startGame('a');
      room.endGame('a');
      assert.equal(room.phase, Phase.LOBBY);
      assert.throws(() => room.endGame('a'), { code: 'no-game' });
      readyUp('b', 'c');
      room.startGame('a');
      assert.equal(room.phase, Phase.PLAYING);
    });
  });

  describe('readiness', () => {
    beforeEach(() => joinAll('a', 'b', 'c'));

    it('counts the host as ready and guests as not ready until they say so', () => {
      const state = room.stateFor('b');
      assert.deepEqual(state.members.map((m) => m.ready), [true, false, false]);
      assert.deepEqual(state.ready, { count: 1, needed: 3 });
      assert.equal(state.you.ready, false);
      room.setReady('b', true);
      assert.equal(room.stateFor('b').you.ready, true);
      assert.deepEqual(room.stateFor('a').ready, { count: 2, needed: 3 });
    });

    it('only starts once everyone is ready', () => {
      room.setReady('b', true);
      assert.equal(room.stateFor('a').canStart, false);
      assert.throws(() => room.startGame('a'), { code: 'not-ready', message: 'Waiting for Player 3 to get ready.' });
      room.setReady('c', true);
      assert.equal(room.stateFor('a').canStart, true);
      room.startGame('a');
      assert.equal(room.phase, Phase.PLAYING);
    });

    it('lets a guest take back their ready', () => {
      readyUp('b', 'c');
      room.setReady('c', false);
      assert.throws(() => room.startGame('a'), { code: 'not-ready' });
    });

    it('validates ready changes', () => {
      assert.throws(() => room.setReady('b', 'yes'), { code: 'invalid-ready' });
      assert.throws(() => room.setReady('a', true), { code: 'host-ready' });
      assert.throws(() => room.setReady('nobody', true), { code: 'not-in-room' });
      readyUp('b', 'c');
      room.startGame('a');
      assert.throws(() => room.setReady('b', false), { code: 'game-running' });
    });

    it('does not announce a change that changes nothing', () => {
      room.setReady('b', true);
      const before = changes;
      room.setReady('b', true);
      assert.equal(changes, before);
    });

    it('clears ready marks when a game starts, so a rematch needs new ones', () => {
      readyUp('b', 'c');
      room.startGame('a');
      while (!room.game.isOver) mock.timers.tick(room.turnTimeoutMs);
      assert.equal(room.phase, Phase.FINISHED);
      assert.deepEqual(room.stateFor('a').ready, { count: 1, needed: 3 });
      readyUp('b', 'c'); // allowed between games
      assert.equal(room.stateFor('a').canStart, true);
    });

    it('forgets the ready mark of someone who leaves, and of a guest who becomes host', () => {
      readyUp('b', 'c');
      room.leave('a');
      assert.equal(room.hostId, 'b');
      assert.equal(room.ready.has('b'), false);
      room.join('d');
      assert.deepEqual(room.stateFor('b').ready, { count: 2, needed: 3 });
    });

    it('only waits for the people who would be dealt in', () => {
      create();
      const ids = Array.from({ length: 11 }, (_, i) => `p${i}`);
      joinAll(...ids);
      readyUp(...ids.slice(1, 10)); // p10 is the 11th: over the 10-player limit
      assert.deepEqual(room.stateFor('p0').ready, { count: 10, needed: 10 });
      room.startGame('p0');
      assert.equal(room.game.playerIds.includes('p10'), false);
    });
  });

  describe('room info', () => {
    it('describes itself for people about to join', () => {
      create({ code: 'ABC234' });
      joinAll('a', 'b');
      assert.deepEqual(room.summary(), {
        code: 'ABC234',
        game: { id: 'old-maid', name: 'Old Maid' },
        players: 2,
        maxPlayers: 10,
        phase: Phase.LOBBY,
        host: 'Player 1',
      });
      assert.deepEqual(room.stateFor('b').room, { code: 'ABC234', game: { id: 'old-maid', name: 'Old Maid' } });
    });

    it('rejects an unknown game', () => {
      assert.throws(() => create({ gameId: 'chess' }), RangeError);
    });

    it('remembers since when it has been empty', () => {
      assert.equal(room.isEmpty, true);
      assert.equal(room.emptySince, 0);
      mock.timers.tick(1000);
      room.join('a');
      assert.equal(room.emptySince, null);
      mock.timers.tick(1000);
      room.leave('a');
      assert.equal(room.emptySince, 2000);
    });
  });

  describe('limits', () => {
    it('refuses to join beyond capacity', () => {
      create({ maxMembers: 2 });
      joinAll('a', 'b');
      assert.throws(() => room.join('c'), { code: 'room-full' });
      room.leave('b');
      room.join('c');
    });

    it('bans a kicked player\'s address for a while', () => {
      create({ kickBanMs: 60000 });
      room.join('a', null, '1.1.1.1');
      room.join('b', null, '2.2.2.2');
      room.kick('a', publicIdOf('b'));
      assert.throws(() => room.join('b2', null, '2.2.2.2'), { code: 'banned' });
      room.join('c', null, '3.3.3.3'); // others unaffected
      mock.timers.tick(60000);
      room.join('b3', null, '2.2.2.2');
      assert.equal(room.members.has('b3'), true);
    });

    it('does not ban an address the host shares', () => {
      room.join('a', null, '1.1.1.1');
      room.join('b', null, '1.1.1.1');
      room.kick('a', publicIdOf('b'));
      room.join('b2', null, '1.1.1.1');
      assert.equal(room.members.has('b2'), true);
    });

    it('does not ban when the ban is turned off', () => {
      create({ kickBanMs: 0 });
      room.join('a', null, '1.1.1.1');
      room.join('b', null, '2.2.2.2');
      room.kick('a', publicIdOf('b'));
      room.join('b2', null, '2.2.2.2');
    });
  });

  describe('voting to kick the host', () => {
    it('counts one vote per address, so extra tabs do not help', () => {
      create({ hostKickVotes: 2 });
      room.join('h', null, '1.1.1.1');
      room.join('g1', null, '2.2.2.2');
      room.join('g1-tab2', null, '2.2.2.2');
      room.voteKickHost('g1');
      room.voteKickHost('g1-tab2');
      assert.equal(room.hostId, 'h');
      assert.equal(room.stateFor('g1').hostVote.votes, 1);
      room.join('g2', null, '3.3.3.3');
      room.voteKickHost('g2');
      assert.equal(room.hostId, 'g1');
    });

    it('needs at least 5 votes by default', () => {
      joinAll('h', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6');
      for (const id of ['g1', 'g2', 'g3', 'g4']) room.voteKickHost(id);
      assert.equal(room.hostId, 'h');
      assert.deepEqual(room.stateFor('g1').hostVote, { votes: 4, needed: 5, youVoted: true });
      room.voteKickHost('g5');
      assert.equal(room.members.has('h'), false);
      assert.deepEqual(kicked, [{ id: 'h', reason: KickReason.VOTE }]);
      assert.equal(room.hostId, 'g1');
      assert.equal(room.stateFor('g1').hostVote.votes, 0); // votes reset for the new host
    });

    it('lets a guest withdraw their vote', () => {
      joinAll('h', 'g1');
      room.voteKickHost('g1');
      room.voteKickHost('g1');
      assert.equal(room.stateFor('g1').hostVote.votes, 0);
    });

    it('drops the vote of a guest who leaves', () => {
      joinAll('h', 'g1', 'g2');
      room.voteKickHost('g1');
      room.leave('g1');
      assert.equal(room.stateFor('g2').hostVote.votes, 0);
    });

    it('does not let the host vote', () => {
      joinAll('h', 'g1');
      assert.throws(() => room.voteKickHost('h'), { code: 'host-vote' });
    });

    it('uses a configurable threshold', () => {
      create({ hostKickVotes: 2 });
      joinAll('h', 'g1', 'g2');
      room.voteKickHost('g1');
      room.voteKickHost('g2');
      assert.equal(room.hostId, 'g1');
    });

    it('keeps the game going after the host is voted out mid-game', () => {
      create({ hostKickVotes: 1 });
      joinAll('h', 'g1', 'g2');
      readyUp('g1', 'g2');
      room.startGame('h');
      room.voteKickHost('g1');
      assert.equal(room.phase, Phase.PLAYING);
      assert.deepEqual(room.game.playerIds, ['g1', 'g2']);
    });
  });

  describe('playing', () => {
    beforeEach(() => {
      joinAll('a', 'b', 'c');
      readyUp('b', 'c');
      room.startGame('a');
    });

    it('passes moves to the game and rejects moves out of turn', () => {
      const current = room.game.currentPlayerId;
      const other = ['a', 'b', 'c'].find((id) => id !== current);
      assert.throws(() => room.drawFromPlayer(other, 0), { code: 'not-your-turn' });
      room.drawFromPlayer(current, 0);
      assert.equal(room.game.turnCount, 1);
    });

    it('seats only people present at the start; later arrivals watch', () => {
      room.join('d');
      const state = room.stateFor('d');
      assert.equal(state.game.isPlaying, false);
      assert.equal(state.members.find((m) => m.isYou).inGame, false);
    });

    it('plays a random card for a player who runs out of time', () => {
      const first = room.game.currentPlayerId;
      assert.ok(room.stateFor('a').game.turnRemainingMs > 0);
      mock.timers.tick(room.turnTimeoutMs);
      assert.equal(room.game.turnCount, 1);
      assert.notEqual(room.game.currentPlayerId, first);
    });

    it('restarts the countdown on every turn', () => {
      mock.timers.tick(room.turnTimeoutMs - 1000);
      room.drawFromPlayer(room.game.currentPlayerId, 0);
      assert.equal(room.stateFor('a').game.turnRemainingMs, room.turnTimeoutMs);
    });

    it('finishes, and the host can start a rematch', () => {
      while (!room.game.isOver) mock.timers.tick(room.turnTimeoutMs);
      assert.equal(room.phase, Phase.FINISHED);
      assert.ok(room.stateFor('a').game.result.loser);
      readyUp('b', 'c');
      assert.equal(room.stateFor('a').canStart, true);
      room.startGame('a');
      assert.equal(room.phase, Phase.PLAYING);
    });

    it('still names a player who left in the game log', () => {
      room.leave('b');
      const log = room.stateFor('a').game.log.join('\n');
      assert.match(log, /Player 2 left/);
    });

    it('returns to the lobby when everyone leaves', () => {
      ['a', 'b', 'c'].forEach((id) => room.leave(id));
      assert.equal(room.phase, Phase.LOBBY);
    });
  });
});
