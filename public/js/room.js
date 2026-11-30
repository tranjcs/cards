/* global io, CardView, Cards */
'use strict';

/** Room page: the lobby (code, players, ready-ups, settings) and the card table. */
(() => {
  const { make, icon, prefs, tidyName, parseRoomCode } = Cards;

  // Keep in sync with src/constants.js.
  const Phase = { LOBBY: 'lobby', PLAYING: 'playing', FINISHED: 'finished' };
  const Events = {
    STATE: 'state',
    ERROR: 'action-error',
    KICKED: 'kicked',
    UPDATE_SETTINGS: 'update-settings',
    SET_READY: 'set-ready',
    START_GAME: 'start-game',
    END_GAME: 'end-game',
    KICK_PLAYER: 'kick-player',
    VOTE_KICK_HOST: 'vote-kick-host',
    DRAW_FROM_PLAYER: 'draw-from-player',
    DRAW_FROM_PILE: 'draw-from-pile',
    ACTIVE: 'active',
  };
  const KICK_MESSAGES = {
    host: 'The host removed you from the room.',
    vote: 'The other players voted you out as host.',
    idle: 'You were disconnected for being inactive.',
    banned: 'You were kicked from this room recently. Try again in a few minutes.',
    'room-full': 'The room is full. Try again later.',
    'too-many-connections': 'Too many tabs are open from your network. Close one and rejoin.',
    'no-room': "This room doesn't exist. It may have closed, or the code is wrong.",
  };
  // Refusals where trying the same room again won't help.
  const FINAL_KICKS = new Set(['no-room', 'banned']);
  const HEARTBEAT_MS = 60 * 1000;
  const TOAST_MS = 3500;
  const DEAL_ALL = 0;
  const AVATAR_COLORS = 8;

  const code = parseRoomCode(window.location.pathname);
  if (!code) {
    window.location.replace('/');
    return;
  }
  const inviteUrl = `${window.location.origin}/room/${code}`;

  // The name this tab was given in this room, so a reload or reconnect gets it back.
  // sessionStorage is per tab, so each tab is its own player.
  const seatKey = `cards:seat:${code}`;
  const seat = {
    get() {
      try { return sessionStorage.getItem(seatKey); } catch { return null; }
    },
    set(value) {
      try { sessionStorage.setItem(seatKey, value); } catch { /* ignore */ }
    },
  };

  const $ = (id) => document.getElementById(id);
  const ui = {
    me: $('me'),
    roomTitle: $('room-title'),
    roomGame: $('room-game'),
    playerCount: $('player-count'),
    roomCode: $('room-code'),
    copyCode: $('copy-code'),
    copyLink: $('copy-link'),
    share: $('share'),
    status: $('status'),
    lobbyGrid: $('lobby-grid'),
    watchers: $('watchers'),
    table: $('table'),
    timer: $('timer'),
    timerFill: $('timer-fill'),
    seats: $('seats'),
    drawPile: $('draw-pile'),
    drawCount: $('draw-count'),
    discardPile: $('discard-pile'),
    discardCount: $('discard-count'),
    pick: $('pick'),
    pickLabel: $('pick-label'),
    pickCards: $('pick-cards'),
    lastDraw: $('last-draw'),
    hand: $('hand'),
    handCount: $('hand-count'),
    result: $('result'),
    log: $('log'),
    rulesText: $('rules-text'),
    cardsPerPlayer: $('cards-per-player'),
    cardsPerPlayerValue: $('cards-per-player-value'),
    readyMeter: $('ready-meter'),
    readyCount: $('ready-count'),
    readyNeeded: $('ready-needed'),
    ready: $('ready'),
    hostActions: $('host-actions'),
    start: $('start'),
    startLabel: $('start-label'),
    end: $('end'),
    startHint: $('start-hint'),
    vote: $('vote'),
    voteText: $('vote-text'),
    voteKick: $('vote-kick'),
    playersCard: $('players-card'),
    peopleCount: $('people-count'),
    players: $('players'),
    activity: $('activity'),
    toast: $('toast'),
    joinDialog: $('join-dialog'),
    joinForm: $('join-form'),
    joinCode: $('join-code'),
    joinTitle: $('join-title'),
    joinSub: $('join-sub'),
    joinName: $('join-name'),
    kicked: $('kicked'),
    kickedMessage: $('kicked-message'),
    rejoin: $('rejoin'),
  };

  /** @type {import('socket.io-client').Socket|null} */
  let socket = null;
  let latest = null;
  /** The name typed into the join dialog, in case storage is blocked. */
  let typedName = null;
  const send = (event, payload) => socket?.emit(event, payload);

  /** Replaces a list's items with one <li> per string. */
  function renderList(listEl, lines) {
    listEl.replaceChildren(...lines.map((line) => make('li', '', line)));
  }

  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  // ---- avatars -------------------------------------------------------------

  /** "Player 7" -> "7", "alex" -> "A". */
  function initial(name) {
    const number = /^Player (\d+)$/.exec(name);
    return number ? number[1] : ([...name][0] ?? '?').toUpperCase();
  }

  /** A stable colour per name. */
  function colorIndex(name) {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
    return hash % AVATAR_COLORS;
  }

  function avatar(name, size = '') {
    const el = make('span', `avatar avatar--c${colorIndex(name)} ${size}`.trim(), initial(name));
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  // ---- timer -------------------------------------------------------------

  let timerInterval = null;

  function renderTimer(game) {
    clearInterval(timerInterval);
    const running = game && !game.result && game.turnRemainingMs !== null;
    ui.timer.hidden = !running;
    ui.timerFill.parentElement.hidden = !running;
    if (!running) return;
    const deadline = Date.now() + game.turnRemainingMs;
    const tick = () => {
      const remaining = Math.max(0, deadline - Date.now());
      const who = game.isYourTurn ? 'Your turn' : `${game.turn}'s turn`;
      ui.timer.textContent = `${who} · ${Math.ceil(remaining / 1000)}s`;
      ui.timerFill.style.width = `${(remaining / game.turnTimeoutMs) * 100}%`;
      ui.timerFill.classList.toggle('turn-timer__fill--low', remaining < 5000);
      if (remaining === 0) clearInterval(timerInterval);
    };
    tick();
    timerInterval = setInterval(tick, 250);
  }

  // ---- status ------------------------------------------------------------

  /** Who still has to get ready, for messages. */
  function waitingText(state) {
    const missing = state.ready.needed - state.ready.count;
    return `Waiting for ${plural(missing, 'player')} to get ready.`;
  }

  function lobbyText(state) {
    const { you, ready, limits } = state;
    if (state.members.length < limits.minPlayers) {
      return you.isHost ? 'Share the room code so your friends can join.' : `Waiting for more players to join ${state.host}.`;
    }
    const allReady = ready.count === ready.needed;
    if (you.isHost) return allReady ? 'Everyone is ready. Start the game when your group is set.' : waitingText(state);
    if (!you.ready) return 'Tap Ready when you’re set to play.';
    return allReady ? `Everyone is ready. Waiting for ${state.host} to start.` : waitingText(state);
  }

  function statusText(state) {
    const { game, phase } = state;
    if (phase === Phase.LOBBY) return lobbyText(state);
    if (phase === Phase.FINISHED) {
      if (!game.result.loser) return 'Game over: not enough players.';
      return game.result.youLost ? "You're stuck with the Old Maid! 👵" : `${game.result.loser} is stuck with the Old Maid!`;
    }
    if (!game.isPlaying) return `Watching: ${game.turn}'s turn. You'll be dealt in next game.`;
    if (game.isYourTurn) {
      if (game.target && game.canDrawFromPile) return `Your turn! Take a card from ${game.target.name} or draw from the pile.`;
      if (game.target) return `Your turn! Take a card from ${game.target.name}.`;
      return 'Your turn! Draw from the pile.';
    }
    if (game.safe.includes(state.you.name)) return "You're safe! 🎉 Watch the others finish.";
    return `${game.turn}'s turn…`;
  }

  // ---- header and room code ------------------------------------------------

  function renderHeader(state) {
    const title = state.host ? `${state.host}'s Room` : 'Room';
    ui.roomTitle.textContent = title;
    document.title = `${title} · ${state.room.game.name}`;
    ui.roomGame.textContent = state.room.game.name;
    const { maxPlayers } = state.limits;
    const people = state.members.length;
    const watching = Math.max(0, people - maxPlayers);
    ui.playerCount.textContent = `${Math.min(people, maxPlayers)}/${maxPlayers} players${watching ? ` · ${watching} watching` : ''}`;

    ui.me.replaceChildren(avatar(state.you.name, 'avatar--xs'), make('span', 'me__name', state.you.name));
    if (state.you.isHost) ui.me.appendChild(make('span', 'tag tag--host', 'Host'));
  }

  async function copy(text, message) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(message);
    } catch {
      showToast(`Couldn't copy automatically. The room code is ${code}.`);
    }
  }

  // ---- lobby -------------------------------------------------------------

  function kickButton(member, className) {
    const button = make('button', className);
    button.type = 'button';
    button.title = `Kick ${member.name}`;
    button.setAttribute('aria-label', `Kick ${member.name}`);
    button.appendChild(icon('x'));
    button.addEventListener('click', () => {
      if (window.confirm(`Kick ${member.name} from the room?`)) send(Events.KICK_PLAYER, member.id);
    });
    return button;
  }

  function seatTile(member, state) {
    const li = make('li', 'seat-tile');
    li.classList.toggle('seat-tile--ready', member.ready);
    li.classList.toggle('seat-tile--you', member.isYou);
    li.classList.toggle('seat-tile--host', member.isHost);

    if (member.isHost) {
      const crown = make('span', 'seat-tile__crown');
      crown.appendChild(icon('crown'));
      li.appendChild(crown);
    }
    const face = avatar(member.name, 'avatar--lg');
    face.appendChild(make('span', 'avatar__dot'));
    const name = make('span', 'seat-tile__name', member.name);
    if (member.isYou) name.appendChild(make('span', 'seat-tile__you', ' (you)'));
    let label = member.ready ? 'Ready' : 'Not ready';
    if (member.isHost) label = 'Host · Ready';
    const status = make('span', 'seat-tile__status', label);
    li.append(face, name, status);
    // Spoken as one line: "Alex, host, ready".
    li.setAttribute('aria-label', [member.name, member.isYou && 'you', member.isHost && 'host', member.ready ? 'ready' : 'not ready']
      .filter(Boolean).join(', '));
    if (state.you.isHost && !member.isYou) li.appendChild(kickButton(member, 'seat-tile__kick'));
    return li;
  }

  function renderLobbyGrid(state) {
    const show = state.phase === Phase.LOBBY;
    ui.lobbyGrid.hidden = !show;
    ui.watchers.hidden = true;
    if (!show) return;
    const { maxPlayers } = state.limits;
    const seated = state.members.slice(0, maxPlayers);
    const tiles = seated.map((member) => seatTile(member, state));
    for (let i = seated.length; i < maxPlayers; i += 1) {
      const empty = make('li', 'seat-tile seat-tile--empty');
      empty.appendChild(make('span', 'seat-tile__waiting', 'Waiting…'));
      empty.setAttribute('aria-label', 'Empty seat');
      tiles.push(empty);
    }
    ui.lobbyGrid.replaceChildren(...tiles);

    const extra = state.members.slice(maxPlayers);
    ui.watchers.hidden = extra.length === 0;
    ui.watchers.textContent = `The table is full. Watching: ${extra.map((m) => m.name).join(', ')}.`;
  }

  /** The compact list shown next to the table during and after a game. */
  function renderPlayers(state) {
    ui.playersCard.hidden = state.phase === Phase.LOBBY;
    if (ui.playersCard.hidden) return;
    ui.peopleCount.textContent = `(${state.members.length})`;
    ui.players.replaceChildren(...state.members.map((member) => {
      const li = make('li', 'player');
      li.appendChild(avatar(member.name, 'avatar--sm'));
      const name = make('span', 'player__name', member.name);
      if (member.isHost) name.appendChild(make('span', 'tag tag--host', 'Host'));
      if (member.isYou) name.appendChild(make('span', 'tag', 'you'));
      if (state.game && !member.inGame) name.appendChild(make('span', 'tag', 'watching'));
      if (state.phase === Phase.FINISHED && member.ready) name.appendChild(make('span', 'tag tag--ready', 'ready'));
      li.appendChild(name);
      if (state.you.isHost && !member.isYou) li.appendChild(kickButton(member, 'icon-button icon-button--sm icon-button--danger'));
      return li;
    }));
  }

  function rulesText(state) {
    return `Pair up matching ranks and pass cards around. The Q♣ is out, so one queen can never be paired: whoever is left holding it loses. ${state.limits.minPlayers}–${state.limits.maxPlayers} players.`;
  }

  function renderSettings(state) {
    const { you, phase, settings } = state;
    const editable = you.isHost && phase !== Phase.PLAYING;
    ui.cardsPerPlayer.hidden = !editable;
    ui.cardsPerPlayerValue.hidden = editable;
    ui.cardsPerPlayerValue.textContent = settings.cardsPerPlayer === DEAL_ALL ? 'All cards' : String(settings.cardsPerPlayer);
    if (!editable) return;

    const options = [[DEAL_ALL, 'All cards (classic)']];
    for (let n = 1; n <= settings.maxCardsPerPlayer; n += 1) options.push([n, String(n)]);
    // Keep a saved value visible even if more players joined and it's now above the cap.
    if (settings.cardsPerPlayer > settings.maxCardsPerPlayer) {
      options.push([settings.cardsPerPlayer, `${settings.cardsPerPlayer} (capped to ${settings.maxCardsPerPlayer})`]);
    }
    ui.cardsPerPlayer.replaceChildren(...options.map(([value, text]) => {
      const option = make('option', '', text);
      option.value = String(value);
      return option;
    }));
    ui.cardsPerPlayer.value = String(settings.cardsPerPlayer);
  }

  function renderControls(state) {
    const { you, phase, ready } = state;
    const betweenGames = phase !== Phase.PLAYING;
    const allReady = ready.count === ready.needed;
    ui.rulesText.textContent = rulesText(state);
    renderSettings(state);

    ui.readyMeter.hidden = !betweenGames;
    ui.readyMeter.classList.toggle('ready-meter--all', allReady);
    ui.readyCount.textContent = String(ready.count);
    ui.readyNeeded.textContent = String(ready.needed);

    ui.ready.hidden = you.isHost || !betweenGames;
    ui.ready.setAttribute('aria-pressed', String(you.ready));
    ui.ready.replaceChildren(...(you.ready ? [icon('check'), 'Ready'] : ["I'm ready"]));

    ui.hostActions.hidden = !you.isHost;
    ui.start.hidden = !betweenGames;
    ui.start.disabled = !state.canStart;
    ui.startLabel.textContent = phase === Phase.FINISHED ? 'Play again' : 'Start game';
    ui.end.hidden = !state.game;
    ui.end.textContent = phase === Phase.PLAYING ? 'End game' : 'Back to lobby';

    let hint = '';
    if (betweenGames) {
      hint = lobbyText(state);
      if (!you.isHost && you.ready) hint = allReady ? `Waiting for ${state.host} to start.` : `${waitingText(state)} Tap again if you're not ready.`;
    }
    ui.startHint.textContent = hint;
    ui.startHint.classList.toggle('start-hint--go', betweenGames && allReady && state.members.length >= state.limits.minPlayers);

    const { hostVote } = state;
    ui.vote.hidden = you.isHost;
    if (!you.isHost) {
      ui.voteText.textContent = `Host not responding? ${hostVote.needed} votes remove ${state.host} as host.`;
      ui.voteKick.textContent = `${hostVote.youVoted ? 'Withdraw vote' : 'Vote to kick host'} (${hostVote.votes}/${hostVote.needed})`;
      ui.voteKick.setAttribute('aria-pressed', String(hostVote.youVoted));
    }
  }

  // ---- table -------------------------------------------------------------

  function renderSeats(game) {
    ui.seats.replaceChildren(...game.seats.map((seatView) => {
      const li = make('li', 'seat');
      li.classList.toggle('seat--turn', seatView.isTurn);
      li.classList.toggle('seat--you', seatView.isYou);
      li.classList.toggle('seat--target', seatView.isTarget);
      li.classList.toggle('seat--safe', seatView.isSafe);
      li.classList.toggle('seat--loser', seatView.isLoser);

      const head = make('span', 'seat__head');
      head.append(avatar(seatView.name, 'avatar--xs'), make('span', 'seat__name', seatView.isYou ? `${seatView.name} (you)` : seatView.name));
      const count = make('span', 'seat__count', plural(seatView.cardCount, 'card'));
      const fan = make('div', 'seat__fan');
      if (seatView.hand) {
        seatView.hand.forEach((card) => fan.appendChild(CardView.face(card, 'card--mini')));
      } else {
        const shown = Math.min(seatView.cardCount, 8);
        for (let i = 0; i < shown; i += 1) fan.appendChild(CardView.back({ extraClass: 'card--mini' }));
      }
      const badges = [];
      if (seatView.isTurn) badges.push('▶ turn');
      if (seatView.isSafe) badges.push('✓ safe');
      if (seatView.isLoser) badges.push('👵 old maid');
      li.append(head, count, fan);
      if (badges.length) li.appendChild(make('span', 'seat__badge', badges.join(' · ')));
      return li;
    }));
  }

  function renderPiles(game) {
    ui.drawPile.replaceChildren();
    if (game.drawPile.count > 0) ui.drawPile.appendChild(CardView.back());
    ui.drawPile.disabled = !game.canDrawFromPile;
    ui.drawPile.classList.toggle('pile__stack--active', game.canDrawFromPile);
    ui.drawPile.setAttribute('aria-label', `Draw pile, ${game.drawPile.count} cards${game.canDrawFromPile ? ': click to draw' : ''}`);
    ui.drawCount.textContent = `Draw pile · ${game.drawPile.count}`;

    ui.discardPile.replaceChildren(...game.discardPile.top.map((card) => CardView.face(card)));
    ui.discardCount.textContent = `Discards · ${game.discardPile.count}`;
  }

  function renderPick(game) {
    const show = Boolean(game.isYourTurn && game.target);
    ui.pick.hidden = !show;
    if (!show) return;
    const { name, cardCount } = game.target;
    ui.pickLabel.textContent = `Pick a card from ${name}:`;
    ui.pickCards.replaceChildren(...Array.from({ length: cardCount }, (_, index) => CardView.back({
      extraClass: 'card--pickable',
      label: `Take card ${index + 1} of ${cardCount} from ${name}`,
      onClick: () => send(Events.DRAW_FROM_PLAYER, index),
    })));
  }

  function lastDrawText(lastDraw) {
    if (!lastDraw) return '';
    const card = CardView.label(lastDraw.card);
    if (lastDraw.you === 'took') return lastDraw.from ? `You took ${card} from ${lastDraw.from}.` : `You drew ${card}.`;
    return `${lastDraw.to} took your ${card}.`;
  }

  function renderHand(game) {
    const cards = game.hand ?? [];
    ui.hand.closest('.hand-wrap').hidden = !game.isPlaying;
    ui.handCount.textContent = `(${cards.length})`;
    ui.hand.replaceChildren(...cards.map((card) => CardView.face(card)));
    if (game.isPlaying && cards.length === 0) {
      ui.hand.appendChild(make('p', 'hint', game.result ? 'No cards left.' : 'No cards — you can still draw from the pile.'));
    }
  }

  function renderResult(game) {
    ui.result.hidden = !game.result;
    if (!game.result) return;
    ui.result.classList.toggle('result--lost', game.result.youLost);
    ui.result.textContent = game.result.loser
      ? (game.result.youLost ? 'You lost — you hold the Old Maid! 👵' : `${game.result.loser} holds the Old Maid! 👵`)
      : 'Game over: everyone else left.';
  }

  function renderTable(state) {
    const { game } = state;
    ui.table.hidden = !game;
    renderTimer(game);
    if (!game) return;
    renderSeats(game);
    renderPiles(game);
    renderPick(game);
    ui.lastDraw.textContent = lastDrawText(game.lastDraw);
    renderHand(game);
    renderResult(game);
    renderList(ui.log, [...game.log].reverse());
  }

  // ---- render --------------------------------------------------------------

  function render(state) {
    latest = state;
    document.body.dataset.phase = state.phase;
    ui.status.textContent = statusText(state);
    renderHeader(state);
    renderLobbyGrid(state);
    renderTable(state);
    renderControls(state);
    renderPlayers(state);
    renderList(ui.activity, [...state.activity].reverse());
  }

  let toastTimer = null;
  function showToast(message) {
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, TOAST_MS);
  }

  function showRemoved(reason) {
    ui.kickedMessage.textContent = KICK_MESSAGES[reason] ?? 'You were removed from the room.';
    ui.rejoin.hidden = FINAL_KICKS.has(reason);
    ui.kicked.hidden = false;
    clearInterval(timerInterval);
  }

  // ---- events --------------------------------------------------------------

  ui.copyCode.addEventListener('click', () => copy(code, 'Room code copied'));
  ui.copyLink.addEventListener('click', () => copy(inviteUrl, 'Invite link copied'));
  if (typeof navigator.share === 'function') {
    ui.share.hidden = false;
    ui.share.addEventListener('click', () => {
      const game = latest?.room.game.name ?? 'cards';
      navigator.share({ title: document.title, text: `Join my ${game} room. Code: ${code}`, url: inviteUrl }).catch(() => {});
    });
  }

  ui.drawPile.addEventListener('click', () => send(Events.DRAW_FROM_PILE));
  ui.cardsPerPlayer.addEventListener('change', () => {
    send(Events.UPDATE_SETTINGS, { cardsPerPlayer: Number(ui.cardsPerPlayer.value) });
  });
  ui.ready.addEventListener('click', () => send(Events.SET_READY, ui.ready.getAttribute('aria-pressed') !== 'true'));
  ui.start.addEventListener('click', () => send(Events.START_GAME));
  ui.end.addEventListener('click', () => {
    const running = document.body.dataset.phase === Phase.PLAYING;
    if (!running || window.confirm('End the game for everyone?')) send(Events.END_GAME);
  });
  ui.voteKick.addEventListener('click', () => send(Events.VOTE_KICK_HOST));
  ui.rejoin.addEventListener('click', () => {
    ui.kicked.hidden = true;
    socket?.connect();
  });

  // Tell the server someone is still using this tab, at most once a minute.
  let lastHeartbeat = 0;
  const heartbeat = () => {
    const now = Date.now();
    if (now - lastHeartbeat < HEARTBEAT_MS || !socket?.connected) return;
    lastHeartbeat = now;
    socket.emit(Events.ACTIVE);
  };
  for (const type of ['pointerdown', 'keydown', 'scroll']) {
    window.addEventListener(type, heartbeat, { passive: true });
  }

  // ---- joining -------------------------------------------------------------

  function connect() {
    // Ask for the name this tab had here, else the name the player picked.
    socket = io({ auth: (cb) => cb({ room: code, name: seat.get() ?? prefs.getName() ?? typedName ?? '' }) });
    socket.on(Events.STATE, (state) => {
      if (!state) return;
      seat.set(state.you.name);
      render(state);
    });
    socket.on(Events.ERROR, ({ message }) => showToast(message));
    socket.on(Events.KICKED, ({ reason }) => showRemoved(reason));
    socket.on('connect', () => { ui.status.textContent = 'Connected.'; });
    socket.on('disconnect', () => {
      ui.status.textContent = 'Disconnected. Reconnecting…';
      clearInterval(timerInterval);
    });
  }

  /** Asks a first-time visitor (someone who followed an invite link) for their name. */
  function askName(summary) {
    ui.joinCode.textContent = code;
    if (summary) {
      ui.joinTitle.textContent = summary.host ? `Join ${summary.host}'s room` : 'Join the room';
      ui.joinSub.textContent = `${summary.game.name} · ${summary.players}/${summary.maxPlayers} players`;
    }
    ui.joinDialog.hidden = false;
    ui.joinName.focus();
    return new Promise((resolve) => {
      ui.joinForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const name = tidyName(ui.joinName.value);
        prefs.setName(name);
        ui.joinDialog.hidden = true;
        resolve(name);
      }, { once: true });
    });
  }

  async function start() {
    ui.roomCode.textContent = code;
    let summary = null;
    try {
      const res = await fetch(`/api/rooms/${code}`);
      if (res.status === 404) {
        ui.status.textContent = 'Room not found.';
        showRemoved('no-room');
        return;
      }
      if (res.ok) summary = await res.json();
    } catch {
      // Offline or the server is restarting; Socket.IO will keep trying.
    }
    if (seat.get() === null && prefs.getName() === null) typedName = await askName(summary);
    connect();
  }

  start();
})();
