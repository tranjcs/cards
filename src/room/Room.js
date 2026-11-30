'use strict';

const { Player } = require('./Player');
const { NameAllocator } = require('./NameAllocator');
const { KickVote } = require('./KickVote');
const { OldMaidGame } = require('../game/OldMaidGame');
const { PusoyDosGame } = require('../game/PusoyDosGame');
const { GoFishGame } = require('../game/GoFishGame');
const { MafiaGame } = require('../game/MafiaGame');
const { GameSettings, GameType } = require('../game/GameSettings');
const { GAMES, gameFor } = require('../game/games');
const { ActionError } = require('../errors');
const { Phase, KickReason } = require('../constants');

const DEFAULT_HOST_KICK_VOTES = 5;
const DEFAULT_TURN_TIMEOUT_MS = 30000;
const DEFAULT_MAX_MEMBERS = 50;
const DEFAULT_KICK_BAN_MS = 5 * 60 * 1000;
const ACTIVITY_LIMIT = 5;

/**
 * One room, joined with its code.
 *
 * The first person in is the host; everyone else is a guest. When the host leaves,
 * the longest-connected guest becomes host. The host picks the game and its settings,
 * starts it and can kick anyone. Guests can vote to kick the host; it takes at least
 * `hostKickVotes` votes, counted once per IP address so one person with several tabs
 * can't outvote everyone. A kicked player's address can't rejoin for `kickBanMs`.
 *
 * In the lobby, guests mark themselves ready (the host always is), and the first game
 * can only start once everyone who'd be dealt in is ready. Starting a game clears the
 * ready marks, so going back to the lobby needs a fresh round; a rematch straight from
 * a finished game doesn't. Everyone in the room when a game starts is dealt in (up to
 * the game's maximum); later arrivals watch until the next game.
 *
 * Independent of Socket.IO so it can be unit tested: `onChange` is called after every
 * change so the caller can push fresh state, and `onKick` to disconnect someone.
 */
class Room {
  /**
   * @param {object} options
   * @param {() => void} options.onChange
   * @param {string|null} [options.code] - the room code players join with
   * @param {string} [options.game] - the game picked when the room was opened (one of GameType)
   * @param {(id: string, reason: string) => void} [options.onKick]
   * @param {number} [options.hostKickVotes] - votes needed to kick the host
   * @param {number} [options.turnTimeoutMs] - turn time in turn-based games; a player who takes
   *   longer gets a random move
   * @param {number} [options.maxMembers] - room capacity
   * @param {number} [options.kickBanMs] - how long a kicked player's address is refused; 0 for never
   * @param {boolean} [options.oneVotePerAddress] - count host-kick votes per IP address, not per tab
   * @param {import('../random').Rng} [options.rng]
   */
  constructor({
    onChange,
    code = null,
    game = GameType.OLD_MAID,
    onKick = () => {},
    hostKickVotes = DEFAULT_HOST_KICK_VOTES,
    turnTimeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    maxMembers = DEFAULT_MAX_MEMBERS,
    kickBanMs = DEFAULT_KICK_BAN_MS,
    oneVotePerAddress = true,
    rng,
  }) {
    this.code = code;
    this.onChange = onChange;
    this.onKick = onKick;
    this.turnTimeoutMs = turnTimeoutMs;
    this.maxMembers = maxMembers;
    this.kickBanMs = kickBanMs;
    this.oneVotePerAddress = oneVotePerAddress;
    this.rng = rng;
    /** @type {Map<string, number>} address -> Date.now() until which it may not join */
    this.bans = new Map();
    /** @type {Map<string, Player>} by connection id, in join order */
    this.members = new Map();
    /** @type {string|null} */
    this.hostId = null;
    this.settings = new GameSettings({ game });
    /** @type {OldMaidGame|PusoyDosGame|GoFishGame|MafiaGame|null} */
    this.game = null;
    /** @type {Set<string>} guests who are ready for the next game (the host always is) */
    this.ready = new Set();
    /** @type {number|null} Date.now() since when nobody has been in the room */
    this.emptySince = Date.now();
    /** Counts games started, so a new game always restarts the countdown. */
    this.gamesStarted = 0;
    this.hostKickVote = new KickVote(hostKickVotes);
    this.names = new NameAllocator();
    this.publicIdCounter = 0;
    /** Names of people who left mid-game, so the game log can still name them. */
    this.departedNames = new Map();
    /** @type {string[]} recent room events, newest last */
    this.activity = [];
    this.turnTimer = null;
    this.turnKey = null;
    /** @type {number|null} Date.now() at which the current turn (or night, or day) times out */
    this.turnDeadline = null;
    /** @type {number|null} how long the current countdown runs in total */
    this.turnLimitMs = null;
  }

  get phase() {
    if (!this.game) return Phase.LOBBY;
    return this.game.isOver ? Phase.FINISHED : Phase.PLAYING;
  }

  /** @returns {string[]} connection ids of everyone in the room */
  get memberIds() {
    return [...this.members.keys()];
  }

  get isEmpty() {
    return this.members.size === 0;
  }

  /** @returns {string[]} who would be dealt in if the chosen game started now: the earliest arrivals */
  get nextPlayerIds() {
    return this.memberIds.slice(0, gameFor(this.settings.game).Game.MAX_PLAYERS);
  }

  /** @param {string} id */
  isReady(id) {
    return id === this.hostId || this.ready.has(id);
  }

  // ---- joining and leaving -------------------------------------------------

  /**
   * @param {string} id - connection id
   * @param {unknown} [requestedName] - untrusted; the name the player picked, or had before reconnecting
   * @param {string} [address] - the client's IP address
   * @returns {Player}
   * @throws {ActionError} 'banned' or 'room-full'
   */
  join(id, requestedName, address = id) {
    const existing = this.members.get(id);
    if (existing) return existing;
    if (this.isBanned(address)) {
      throw new ActionError('banned', 'You were kicked from this room. Try again in a few minutes.');
    }
    if (this.members.size >= this.maxMembers) throw new ActionError('room-full', 'The room is full.');
    const name = this.names.allocate(requestedName, (n) => this.isNameTaken(n));
    this.publicIdCounter += 1;
    const player = new Player({ id, publicId: `p${this.publicIdCounter}`, name, address });
    this.members.set(id, player);
    this.emptySince = null;
    if (this.hostId === null) {
      this.hostId = id;
      this.announce(`${name} joined and is the host.`);
    } else {
      this.announce(`${name} joined.`);
    }
    this.changed();
    return player;
  }

  /** @param {string} id */
  leave(id) {
    const player = this.members.get(id);
    if (!player) return;
    this.announce(`${player.name} left.`);
    this.remove(player);
    this.changed();
  }

  // ---- host actions --------------------------------------------------------

  /**
   * @param {string} id - must be the host
   * @param {unknown} changes - untrusted, e.g. { game: 'mafia' } or { cardsPerPlayer: 7 }
   */
  updateSettings(id, changes) {
    this.assertHost(id);
    if (this.phase === Phase.PLAYING) {
      throw new ActionError('game-running', "Settings can't change during a game.");
    }
    this.settings = this.settings.with(changes);
    this.changed();
  }

  /**
   * @param {string} id - must be the host. From the lobby, everyone who'd be dealt in must be
   *   ready; a rematch from a finished game doesn't wait for ready-ups.
   */
  startGame(id) {
    this.assertHost(id);
    if (this.phase === Phase.PLAYING) throw new ActionError('game-running', 'A game is already running.');
    const { title, Game } = gameFor(this.settings.game);
    const playerIds = this.nextPlayerIds;
    // Too few players is the more useful complaint; the game's constructor makes it.
    const checkReady = this.phase === Phase.LOBBY && playerIds.length >= Game.MIN_PLAYERS;
    const notReady = checkReady ? playerIds.filter((playerId) => !this.isReady(playerId)) : [];
    if (notReady.length > 0) {
      const names = notReady.map((playerId) => this.nameOf(playerId)).join(', ');
      throw new ActionError('not-ready', `Waiting for ${names} to get ready.`);
    }
    const game = new Game({ playerIds, settings: this.settings, rng: this.rng });
    this.departedNames.clear();
    this.ready.clear();
    this.game = game;
    this.gamesStarted += 1;
    this.announce(`${this.nameOf(id)} started a game of ${title}.`);
    this.changed();
  }

  /** Abandons the current game and returns everyone to the lobby. */
  endGame(id) {
    this.assertHost(id);
    if (!this.game) throw new ActionError('no-game', 'There is no game to end.');
    this.game = null;
    this.announce(`${this.nameOf(id)} ended the game.`);
    this.changed();
  }

  /**
   * @param {string} id - must be the host
   * @param {unknown} targetPublicId - untrusted
   */
  kick(id, targetPublicId) {
    this.assertHost(id);
    const target = this.memberByPublicId(targetPublicId);
    if (target.id === id) throw new ActionError('kick-self', "You can't kick yourself.");
    // Players sharing the host's address (same household, or local testing) aren't
    // banned: the ban would lock out the host's own network too.
    if (this.kickBanMs > 0 && target.address !== this.members.get(id).address) {
      this.bans.set(target.address, Date.now() + this.kickBanMs);
    }
    this.announce(`${this.nameOf(id)} kicked ${target.name}.`);
    this.remove(target);
    this.changed();
    this.onKick(target.id, KickReason.HOST);
  }

  // ---- guest actions -------------------------------------------------------

  /**
   * Marks the caller ready (or not) for the first game from the lobby.
   * @param {string} id - must be a guest
   * @param {unknown} ready - untrusted
   */
  setReady(id, ready) {
    this.assertMember(id);
    if (typeof ready !== 'boolean') throw new ActionError('invalid-ready', 'Ready must be true or false.');
    if (id === this.hostId) throw new ActionError('host-ready', 'The host is always ready.');
    if (this.phase !== Phase.LOBBY) throw new ActionError('not-in-lobby', 'You can only get ready in the lobby.');
    if (ready === this.ready.has(id)) return;
    if (ready) this.ready.add(id);
    else this.ready.delete(id);
    this.changed();
  }

  /**
   * Casts or withdraws the caller's vote to kick the host.
   * @param {string} id - must be a guest
   */
  voteKickHost(id) {
    this.assertMember(id);
    if (id === this.hostId) throw new ActionError('host-vote', "The host can't vote to kick themselves.");
    const key = this.oneVotePerAddress ? this.members.get(id).address : id;
    const voting = this.hostKickVote.toggle(id, key);
    const { count, needed } = this.hostKickVote;
    this.announce(`${this.nameOf(id)} ${voting ? 'voted' : 'withdrew their vote'} to kick the host (${count}/${needed}).`);
    if (this.hostKickVote.passed) {
      const host = this.members.get(this.hostId);
      this.announce(`The guests voted out ${host.name}.`);
      this.remove(host);
      this.changed();
      this.onKick(host.id, KickReason.VOTE);
      return;
    }
    this.changed();
  }

  // ---- game actions --------------------------------------------------------

  /** Old Maid. @param {string} id @param {unknown} index - untrusted */
  drawFromPlayer(id, index) {
    this.requireGame(OldMaidGame).drawFromPlayer(id, index);
    this.changed();
  }

  /** Old Maid. @param {string} id */
  drawFromPile(id) {
    this.requireGame(OldMaidGame).drawFromPile(id);
    this.changed();
  }

  /** Pusoy Dos. @param {string} id @param {unknown} cardIds - untrusted */
  playCards(id, cardIds) {
    this.requireGame(PusoyDosGame).play(id, cardIds);
    this.changed();
  }

  /** Pusoy Dos. @param {string} id */
  pass(id) {
    this.requireGame(PusoyDosGame).pass(id);
    this.changed();
  }

  /** Go Fish. @param {string} id @param {unknown} request - untrusted `{ seat, rank }` */
  ask(id, request) {
    this.requireGame(GoFishGame).ask(id, request);
    this.changed();
  }

  /** Go Fish. @param {string} id */
  goFish(id) {
    this.requireGame(GoFishGame).goFish(id);
    this.changed();
  }

  /** Mafia. @param {string} id @param {unknown} targetPublicId - untrusted */
  nightPick(id, targetPublicId) {
    const game = this.requireGame(MafiaGame);
    game.nightPick(id, this.memberByPublicId(targetPublicId).id);
    this.changed();
  }

  /** Mafia. @param {string} id @param {unknown} targetPublicId - untrusted; null votes for nobody */
  dayVote(id, targetPublicId) {
    const game = this.requireGame(MafiaGame);
    game.dayVote(id, targetPublicId === null ? null : this.memberByPublicId(targetPublicId).id);
    this.changed();
  }

  /** Plays for whoever ran out of time. */
  timeOutTurn() {
    const game = this.game;
    if (!game || game.isOver) return;
    try {
      // Turn-based games play a random move and say who for; Mafia ends the night or day.
      const id = game.timeOut();
      if (id) {
        const move = game instanceof OldMaidGame ? 'a card was drawn' : 'a move was made';
        this.announce(`${this.nameOf(id)} ran out of time; ${move} for them.`);
      }
    } catch (error) {
      // A bug, not a player's doing. This runs from a timer, where a throw would crash the
      // server; log it and leave the game as it is (the host can still end it).
      console.error('Error timing out a turn:', error);
    }
    this.changed();
  }

  // ---- views ---------------------------------------------------------------

  /** Everything one client needs to render, with only what they're allowed to see. */
  stateFor(id) {
    const me = this.members.get(id);
    if (!me) return null;
    const isHost = id === this.hostId;
    const phase = this.phase;
    const { title, Game } = gameFor(this.settings.game);
    const nextPlayers = this.nextPlayerIds;
    const readyCount = nextPlayers.filter((playerId) => this.isReady(playerId)).length;
    const waitingForReady = phase === Phase.LOBBY && readyCount < nextPlayers.length;
    const playerCount = Math.min(this.members.size, OldMaidGame.MAX_PLAYERS);
    const mafiaPlayerCount = Math.min(this.members.size, MafiaGame.MAX_PLAYERS);
    const seated = new Set(this.game ? this.game.playerIds : []);

    return {
      phase,
      room: { code: this.code, game: { type: this.settings.game, title } },
      you: { id: me.publicId, name: me.name, isHost, ready: this.isReady(id) },
      host: this.hostId ? this.nameOf(this.hostId) : null,
      members: [...this.members.values()].map((p) => ({
        id: p.publicId,
        name: p.name,
        isHost: p.id === this.hostId,
        isYou: p.id === id,
        ready: this.isReady(p.id),
        inGame: seated.has(p.id),
      })),
      settings: {
        ...this.settings.toJSON(),
        maxCardsPerPlayer: OldMaidGame.maxCardsPerPlayer(playerCount),
        maxMafia: MafiaGame.maxMafia(mafiaPlayerCount),
        autoMafia: MafiaGame.mafiaCountFor(mafiaPlayerCount),
      },
      games: Object.entries(GAMES).map(([type, { title, Game: G }]) => ({
        type,
        title,
        minPlayers: G.MIN_PLAYERS,
        maxPlayers: G.MAX_PLAYERS,
      })),
      limits: { minPlayers: Game.MIN_PLAYERS, maxPlayers: Game.MAX_PLAYERS },
      ready: { count: readyCount, needed: nextPlayers.length },
      canStart: isHost && phase !== Phase.PLAYING && this.members.size >= Game.MIN_PLAYERS && !waitingForReady,
      hostVote: {
        votes: this.hostKickVote.count,
        needed: this.hostKickVote.needed,
        youVoted: this.hostKickVote.hasVoted(id),
      },
      activity: [...this.activity],
      game: this.game && {
        ...this.game.viewFor(
          id,
          (gameId) => this.nameOf(gameId),
          (gameId) => this.members.get(gameId)?.publicId ?? null,
        ),
        // Relative, so it doesn't depend on the client's clock being right.
        turnRemainingMs: this.turnDeadline ? Math.max(0, this.turnDeadline - Date.now()) : null,
        turnTimeoutMs: this.turnLimitMs ?? this.turnTimeoutMs,
      },
    };
  }

  /** What anyone with the code may see before joining. */
  summary() {
    const { title, Game } = gameFor(this.settings.game);
    return {
      code: this.code,
      game: { type: this.settings.game, title },
      players: this.members.size,
      maxPlayers: Game.MAX_PLAYERS,
      phase: this.phase,
      host: this.hostId ? this.nameOf(this.hostId) : null,
    };
  }

  /** Stops pending timers. Call on shutdown or when the room closes. */
  dispose() {
    this.stopTurnTimer();
  }

  // ---- internals -----------------------------------------------------------

  /** @private Removes a member from the room and any game, handing on the host role. */
  remove(player) {
    const { id } = player;
    this.members.delete(id);
    this.ready.delete(id);
    this.hostKickVote.withdraw(id);
    if (this.game?.isSeated(id)) {
      this.departedNames.set(id, player.name);
      this.game.removePlayer(id);
    }
    if (id === this.hostId) {
      this.hostId = this.memberIds[0] ?? null;
      this.ready.delete(this.hostId);
      this.hostKickVote.reset();
      if (this.hostId) this.announce(`${this.nameOf(this.hostId)} is now the host.`);
    }
    if (this.members.size === 0) {
      this.game = null;
      this.emptySince = Date.now();
    }
  }

  /** @private */
  changed() {
    this.syncTurnTimer();
    this.onChange();
  }

  /** @private Restarts the countdown whenever the game moves to a new timed step (a turn, a night...). */
  syncTurnTimer() {
    const step = this.game?.timerKey ?? null;
    if (step === null) {
      this.stopTurnTimer();
      return;
    }
    const key = `${this.gamesStarted}:${step}`;
    if (key === this.turnKey) return;
    this.stopTurnTimer();
    this.turnKey = key;
    this.turnLimitMs = this.game.timeLimitMs ?? this.turnTimeoutMs;
    this.turnDeadline = Date.now() + this.turnLimitMs;
    this.turnTimer = setTimeout(() => this.timeOutTurn(), this.turnLimitMs);
    this.turnTimer.unref?.(); // a pending turn shouldn't keep the process alive on shutdown
  }

  /** @private */
  stopTurnTimer() {
    clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this.turnKey = null;
    this.turnDeadline = null;
    this.turnLimitMs = null;
  }

  /**
   * @private
   * @template {typeof OldMaidGame | typeof PusoyDosGame | typeof GoFishGame | typeof MafiaGame} G
   * @param {G} Game - the game the action belongs to
   * @returns {InstanceType<G>}
   */
  requireGame(Game) {
    if (!this.game) throw new ActionError('no-game', 'No game is running.');
    if (!(this.game instanceof Game)) throw new ActionError('wrong-game', "That move isn't part of this game.");
    return /** @type {InstanceType<G>} */ (this.game);
  }

  /** @private @param {unknown} publicId - untrusted @returns {Player} */
  memberByPublicId(publicId) {
    const player = [...this.members.values()].find((p) => p.publicId === publicId);
    if (!player) throw new ActionError('no-such-player', 'That player is no longer here.');
    return player;
  }

  /** @private */
  assertMember(id) {
    if (!this.members.has(id)) throw new ActionError('not-in-room', "You're not in the room.");
  }

  /** @private */
  assertHost(id) {
    this.assertMember(id);
    if (id !== this.hostId) throw new ActionError('not-host', 'Only the host can do that.');
  }

  /** @private Also forgets expired bans. */
  isBanned(address) {
    const now = Date.now();
    for (const [banned, until] of this.bans) {
      if (until <= now) this.bans.delete(banned);
    }
    return this.bans.has(address);
  }

  /** @private Case-insensitive, so "alex" and "Alex" can't both be in the room. */
  isNameTaken(name) {
    const wanted = name.toLowerCase();
    return [...this.members.values()].some((p) => p.name.toLowerCase() === wanted);
  }

  /** @private */
  nameOf(id) {
    return this.members.get(id)?.name ?? this.departedNames.get(id) ?? 'Someone';
  }

  /** @private */
  announce(message) {
    this.activity.push(message);
    if (this.activity.length > ACTIVITY_LIMIT) this.activity.shift();
  }
}

module.exports = { Room, DEFAULT_HOST_KICK_VOTES, DEFAULT_TURN_TIMEOUT_MS, DEFAULT_MAX_MEMBERS, DEFAULT_KICK_BAN_MS };
