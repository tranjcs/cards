'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// public/js/tablegames.js is a browser script that sets window.TableGames. Mafia's wording
// comes from MafiaView, which needs the page, so a stand-in gives the same shapes.
const context = {
  window: {},
  MafiaView: {
    stageTitle: (game) => `${game.stage} ${game.round}`,
    roleName: (role) => role,
    roleLine: (game) => `You're ${game.you.role}`,
    statusText: () => 'status',
    result: () => ({ text: 'over', lost: false }),
  },
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'tablegames.js'), 'utf8'), context);
const TableGames = context.window.TableGames;

const card = (rank, suit) => ({ rank, suit });

/** The context the client passes, recording each move. */
function makeContext() {
  const moves = [];
  const record = (name) => (...args) => moves.push([name, ...args]);
  const counts = { rerenders: 0 };
  return {
    moves,
    counts,
    ctx: {
      status: 'status',
      lastDraw: '',
      result: null,
      host: { isYou: true, name: 'Player 1', canStart: false },
      rankPlural: (rank) => `${rank}s`,
      act: {
        take: record('take'), draw: record('draw'), goFish: record('goFish'), ask: record('ask'),
        pick: record('pick'), vote: record('vote'), play: record('play'), pass: record('pass'),
      },
      arrange: (cards) => [...cards].reverse(),
      selection: {
        picked: new Set(),
        has(id) { return this.picked.has(id); },
        get size() { return this.picked.size; },
        toggle(id) { moves.push(['toggle', id]); },
        clear() { moves.push(['clear']); },
      },
      rerender: () => { counts.rerenders += 1; },
    },
  };
}

test('Old Maid: the player you take from holds their cards out, and tapping one takes it', () => {
  const { ctx, moves } = makeContext();
  const game = {
    seats: [
      { name: 'Player 1', isYou: true, cardCount: 3, isTurn: true },
      { name: 'Player 2', cardCount: 4, isTarget: true },
      { name: 'Player 3', cardCount: 0, isSafe: true },
    ],
    hand: [card('3', 'hearts'), card('7', 'spades'), card('Q', 'hearts')],
    drawPile: { count: 5 },
    discardPile: { count: 10, top: [] },
    canDrawFromPile: true,
    lastDraw: null,
    log: [],
  };
  const model = TableGames['old-maid'](game, ctx);
  const [, target, safe] = model.seats;
  assert.equal(target.heldOut, true);
  assert.equal(target.tag, 'Take a card');
  assert.equal(safe.detail, '✓ safe');
  assert.equal(safe.dim, true);
  target.onCard(2);
  model.piles.draw.onTap();
  assert.deepEqual(moves, [['take', 2], ['draw']]);
  assert.equal(model.hand.label, 'Your hand · 3');
  assert.equal(model.edge.name, 'Player 2');
});

function goFishGame() {
  return {
    seats: [
      { seat: 0, name: 'Player 1', isYou: true, cardCount: 4, books: ['K'], isTurn: true },
      { seat: 1, name: 'Player 2', cardCount: 5, books: [], isTarget: true },
      { seat: 2, name: 'Player 3', cardCount: 3, books: ['7', 'A'], isTarget: true },
    ],
    isYourTurn: true,
    askableRanks: ['3', '9'],
    canGoFish: false,
    hand: [card('3', 'hearts'), card('9', 'clubs')],
    drawPile: { count: 20 },
    lastFish: null,
    log: [],
  };
}

test('Go Fish: you pick who to ask at the table and the rank from the bar', () => {
  const { ctx, moves, counts } = makeContext();
  let model = TableGames['go-fish'](goFishGame(), ctx);
  const [, first, second] = model.seats;
  assert.equal(first.tag, 'Asking');
  assert.equal(second.tag, 'Ask');
  assert.equal(first.onTap, null, 'the player you are asking is already picked');
  assert.equal(second.detail, '3 · 2 books: 7 A');
  assert.equal(model.actions.prompt, 'Ask Player 2 for…');
  assert.deepEqual(model.actions.buttons.map((b) => b.label), ['3s', '9s']);
  assert.equal(model.hand.label, 'Your hand · 2 · 1 book: K');

  second.onTap();
  assert.equal(counts.rerenders, 1);
  model = TableGames['go-fish'](goFishGame(), ctx);
  assert.equal(model.actions.prompt, 'Ask Player 3 for…');
  model.actions.buttons[1].onClick();
  assert.deepEqual(moves, [['ask', 2, '9']]);
});

test('Go Fish: with nobody to ask, the pond is the move', () => {
  const { ctx, moves } = makeContext();
  const game = { ...goFishGame(), askableRanks: [], canGoFish: true };
  game.seats = game.seats.map((seat) => ({ ...seat, isTarget: false }));
  const model = TableGames['go-fish'](game, ctx);
  assert.equal(model.actions, null);
  assert.equal(model.piles.draw.active, true);
  model.piles.draw.onTap();
  assert.deepEqual(moves, [['goFish']]);
});

function pusoyGame(overrides) {
  return {
    seats: [
      { name: 'Player 1', isYou: true, cardCount: 3, isTurn: true },
      { name: 'Player 2', cardCount: 7, hasPassed: true },
      { name: 'Player 3', cardCount: 5, isLeader: true },
    ],
    hand: [{ ...card('4', 'clubs'), id: 'c1' }, { ...card('9', 'hearts'), id: 'c2' }, { ...card('9', 'spades'), id: 'c3' }],
    isYourTurn: true,
    table: { by: 'Player 3', byYou: false, name: 'pair', cards: [card('8', 'clubs'), card('8', 'hearts')] },
    canPass: true,
    mustInclude: null,
    log: [],
    result: null,
    ...overrides,
  };
}

test('Pusoy Dos: tap cards in your hand to pick them, then play or pass from the bar', () => {
  const { ctx, moves } = makeContext();
  ctx.selection.picked.add('c2');
  ctx.selection.picked.add('c3');
  const model = TableGames['pusoy-dos'](pusoyGame(), ctx);
  // Your hand is in the order you arranged it.
  assert.deepEqual([...model.hand.cards].map((c) => c.id), ['c3', 'c2', 'c1']);
  assert.equal(model.hand.isSelected({ id: 'c2' }), true);
  assert.equal(model.hand.isSelected({ id: 'c1' }), false);
  assert.equal(model.hand.label, 'Your hand · 3 · 2 picked');
  model.hand.onCard({ id: 'c1' });
  assert.equal(model.piles.trick.label, 'Player 3 played a pair');
  assert.equal(model.actions.prompt, "Beat Player 3's pair with 2 cards, or pass:");
  assert.equal(model.actions.cards.length, 2);
  const labels = [...model.actions.buttons].map((b) => b.label);
  assert.deepEqual(labels, ['Play 2 cards', 'Pass', 'Clear']);
  const [play, pass, clear] = model.actions.buttons;
  assert.equal(clear.local, true, 'clearing the selection needs no server');
  play.onClick();
  pass.onClick();
  clear.onClick();
  assert.deepEqual(moves, [['toggle', 'c1'], ['play'], ['pass'], ['clear']]);
  assert.equal(model.seats[1].detail, '7 · passed');
  assert.equal(model.seats[2].detail, '5 · on the table');
});

test('Pusoy Dos: leading, nothing picked yet, and not your turn', () => {
  const { ctx } = makeContext();
  let model = TableGames['pusoy-dos'](pusoyGame({ table: null, canPass: false, mustInclude: card('3', 'clubs') }), ctx);
  assert.equal(model.actions.prompt, 'Your lead! Your first play must include this card:');
  assert.equal(model.actions.buttons.length, 1);
  assert.equal(model.actions.buttons[0].disabled, true, 'nothing picked to play');
  assert.equal(model.piles.trick.label, 'The table is clear');
  model = TableGames['pusoy-dos'](pusoyGame({ isYourTurn: false }), ctx);
  assert.equal(model.actions, null);
  assert.ok(model.hand.onCard, 'you can line up a play before your turn');
});

function mafiaGame(overrides) {
  return {
    stage: 'night',
    round: 1,
    seats: [
      { id: 'a', name: 'Player 1', isYou: true, isAlive: true, role: 'doctor', card: card('Q', 'hearts'), votes: 0 },
      { id: 'b', name: 'Player 2', isAlive: true, role: null, card: null, votes: 0 },
      { id: 'c', name: 'Player 3', isAlive: false, role: 'villager', card: card('7', 'clubs'), votes: 0 },
      { id: 'd', name: 'Player 4', isAlive: true, role: null, card: null, votes: 0 },
    ],
    isPlaying: true,
    you: { role: 'doctor', card: card('Q', 'hearts'), isAlive: true },
    night: { action: 'protect', choices: ['a', 'b', 'd'], pick: 'b', team: [], lastProtected: 'Player 4' },
    day: null,
    investigations: [],
    headline: null,
    log: [],
    ...overrides,
  };
}

test('Mafia at night: tap a player to pick them, and "Yourself" where you may', () => {
  const { ctx, moves } = makeContext();
  const model = TableGames.mafia(mafiaGame(), ctx);
  const [, picked, dead, other] = model.seats;
  assert.equal(model.night, true);
  assert.equal(picked.tag, 'Your pick');
  assert.equal(picked.onTap, null, 'already picked');
  assert.equal(dead.dim, true);
  assert.equal(dead.onTap, null);
  // Objects made inside the script come from another realm, so compare them as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(dead.cards)), { faces: [card('7', 'clubs')] });
  assert.equal(dead.detail, 'out · villager');
  other.onTap();
  assert.deepEqual([...model.actions.buttons].map((b) => b.label), ['Yourself']);
  model.actions.buttons[0].onClick();
  assert.deepEqual(moves, [['pick', 'd'], ['pick', 'a']]);
  assert.deepEqual([...model.notes], ['Not Player 4: you protected them last night.']);
  assert.equal(model.hand.label, "You're doctor");
});

test('Mafia by day: tap a player to vote, or vote for nobody', () => {
  const { ctx, moves } = makeContext();
  const day = { canVote: true, choices: ['b', 'd'], hasVoted: false, vote: null, nobodyVotes: 1, votesCast: 1, voters: 3 };
  const model = TableGames.mafia(mafiaGame({ stage: 'day', night: null, day }), ctx);
  assert.equal(model.night, false);
  assert.equal(model.seats[1].detail, '0 votes');
  model.seats[3].onTap();
  const nobody = model.actions.buttons.find((b) => b.label.startsWith('Nobody'));
  assert.equal(nobody.label, 'Nobody (1)');
  nobody.onClick();
  assert.deepEqual(moves, [['vote', 'd'], ['vote', null]]);
});
