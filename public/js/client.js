/* global io, CardView, TableView, LookControls */
'use strict';

(() => {
  // Keep in sync with src/constants.js.
  const Phase = { LOBBY: 'lobby', PLAYING: 'playing', FINISHED: 'finished' };
  const Events = {
    STATE: 'state',
    ERROR: 'action-error',
    KICKED: 'kicked',
    UPDATE_SETTINGS: 'update-settings',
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
  };
  const NAME_KEY = 'cards:name';
  const VIEW_KEY = 'cards:view';
  const HEARTBEAT_MS = 60 * 1000;
  const TOAST_MS = 3500;
  const DEAL_ALL = 0;

  // sessionStorage is per tab, so each tab is its own player. It can throw in
  // private windows or with storage blocked; the game works without it.
  const storage = {
    get() {
      try { return sessionStorage.getItem(NAME_KEY); } catch { return null; }
    },
    set(value) {
      try { sessionStorage.setItem(NAME_KEY, value); } catch { /* ignore */ }
    },
  };

  // Whether a phone held sideways shows the table view or the flat layout. Kept per
  // browser; without storage the table view is used.
  const viewPreference = {
    get() {
      try { return localStorage.getItem(VIEW_KEY); } catch { return null; }
    },
    set(value) {
      try { localStorage.setItem(VIEW_KEY, value); } catch { /* ignore */ }
    },
  };

  // Send the saved name on every (re)connect so the server can give it back.
  const socket = io({ auth: (cb) => cb({ name: storage.get() }) });

  const $ = (id) => document.getElementById(id);
  const ui = {
    me: $('me'),
    status: $('status'),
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
    players: $('players'),
    playerCount: $('player-count'),
    hostControls: $('host-controls'),
    cardsPerPlayer: $('cards-per-player'),
    start: $('start'),
    end: $('end'),
    guestControls: $('guest-controls'),
    waitingHost: $('waiting-host'),
    voteKick: $('vote-kick'),
    activity: $('activity'),
    toast: $('toast'),
    kicked: $('kicked'),
    kickedMessage: $('kicked-message'),
    rejoin: $('rejoin'),
    viewTable: $('view-table'),
    tableView: $('table-view'),
  };

  /** Creates an element with a class and optional text. */
  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Replaces a list's items with one <li> per string. */
  function renderList(listEl, lines) {
    listEl.replaceChildren(...lines.map((line) => make('li', '', line)));
  }

  // ---- timer -------------------------------------------------------------

  let timerInterval = null;

  function renderTimer(game) {
    clearInterval(timerInterval);
    const running = game && !game.result && game.turnRemainingMs !== null;
    ui.timer.hidden = !running;
    ui.timerFill.parentElement.hidden = !running;
    if (!running) {
      tableView.setTimer(null);
      return;
    }
    const deadline = Date.now() + game.turnRemainingMs;
    const tick = () => {
      const remaining = Math.max(0, deadline - Date.now());
      const who = game.isYourTurn ? 'Your turn' : `${game.turn}'s turn`;
      ui.timer.textContent = `${who} · ${Math.ceil(remaining / 1000)}s`;
      ui.timerFill.style.width = `${(remaining / game.turnTimeoutMs) * 100}%`;
      ui.timerFill.classList.toggle('turn-timer__fill--low', remaining < 5000);
      tableView.setTimer(remaining / game.turnTimeoutMs, remaining < 5000);
      if (remaining === 0) clearInterval(timerInterval);
    };
    tick();
    timerInterval = setInterval(tick, 250);
  }

  // ---- status ------------------------------------------------------------

  function statusText(state) {
    const { game, phase } = state;
    if (phase === Phase.LOBBY) {
      if (state.members.length < state.limits.minPlayers) return 'Waiting for more players to join…';
      return state.you.isHost ? 'Pick the settings and start the game.' : `Waiting for ${state.host} to start the game…`;
    }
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

  // ---- table -------------------------------------------------------------

  function renderSeats(game) {
    ui.seats.replaceChildren(...game.seats.map((seat) => {
      const li = make('li', 'seat');
      li.classList.toggle('seat--turn', seat.isTurn);
      li.classList.toggle('seat--you', seat.isYou);
      li.classList.toggle('seat--target', seat.isTarget);
      li.classList.toggle('seat--safe', seat.isSafe);
      li.classList.toggle('seat--loser', seat.isLoser);

      const name = make('span', 'seat__name', seat.isYou ? `${seat.name} (you)` : seat.name);
      const count = make('span', 'seat__count', `${seat.cardCount} ${seat.cardCount === 1 ? 'card' : 'cards'}`);
      const fan = make('div', 'seat__fan');
      if (seat.hand) {
        seat.hand.forEach((card) => fan.appendChild(CardView.face(card, 'card--mini')));
      } else {
        const shown = Math.min(seat.cardCount, 8);
        for (let i = 0; i < shown; i += 1) fan.appendChild(CardView.back({ extraClass: 'card--mini' }));
      }
      const badges = [];
      if (seat.isTurn) badges.push('▶ turn');
      if (seat.isSafe) badges.push('✓ safe');
      if (seat.isLoser) badges.push('👵 old maid');
      li.append(name, count, fan);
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
      onClick: () => socket.emit(Events.DRAW_FROM_PLAYER, index),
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

  function resultText(result) {
    if (!result) return '';
    if (!result.loser) return 'Game over: everyone else left.';
    return result.youLost ? 'You lost — you hold the Old Maid! 👵' : `${result.loser} holds the Old Maid! 👵`;
  }

  function renderResult(game) {
    ui.result.hidden = !game.result;
    if (!game.result) return;
    ui.result.classList.toggle('result--lost', game.result.youLost);
    ui.result.textContent = resultText(game.result);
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

  // ---- lobby -------------------------------------------------------------

  function renderPlayers(state) {
    ui.playerCount.textContent = `(${state.members.length})`;
    ui.players.replaceChildren(...state.members.map((member) => {
      const li = make('li', 'player');
      li.appendChild(make('span', 'avatar', member.name.replace(/\D/g, '') || member.name.charAt(0)));
      const name = make('span', 'player__name', member.name);
      if (member.isHost) name.appendChild(make('span', 'tag tag--host', '👑 host'));
      if (member.isYou) name.appendChild(make('span', 'tag', 'you'));
      if (state.game && !member.inGame) name.appendChild(make('span', 'tag', 'watching'));
      li.appendChild(name);
      if (state.you.isHost && !member.isYou) {
        const kick = make('button', 'button button--small button--danger', 'Kick');
        kick.type = 'button';
        kick.setAttribute('aria-label', `Kick ${member.name}`);
        kick.addEventListener('click', () => {
          if (window.confirm(`Kick ${member.name} from the room?`)) socket.emit(Events.KICK_PLAYER, member.id);
        });
        li.appendChild(kick);
      }
      return li;
    }));
  }

  function renderHostControls(state) {
    const { you, phase, settings } = state;
    ui.hostControls.hidden = !you.isHost;
    if (!you.isHost) return;
    const playing = phase === Phase.PLAYING;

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
    ui.cardsPerPlayer.disabled = playing;

    ui.start.hidden = playing;
    ui.start.disabled = !state.canStart;
    ui.start.textContent = phase === Phase.FINISHED ? 'Play again' : 'Start game';
    ui.end.hidden = !state.game;
    ui.end.textContent = playing ? 'End game' : 'Back to lobby';
  }

  function renderGuestControls(state) {
    const { you, hostVote } = state;
    ui.guestControls.hidden = you.isHost;
    if (you.isHost) return;
    ui.waitingHost.textContent = `${state.host} is the host. At least ${hostVote.needed} votes are needed to kick them.`;
    ui.voteKick.textContent = `${hostVote.youVoted ? 'Withdraw vote' : 'Vote to kick host'} (${hostVote.votes}/${hostVote.needed})`;
    ui.voteKick.setAttribute('aria-pressed', String(hostVote.youVoted));
  }

  // ---- table view (phones held sideways) ----------------------------------------

  const landscapePhone = window.matchMedia('(orientation: landscape) and (pointer: coarse) and (max-height: 500px)');
  let latestState = null;
  let tableOn = false;

  const tableView = TableView.create(ui.tableView, {
    take: (index) => socket.emit(Events.DRAW_FROM_PLAYER, index),
    draw: () => socket.emit(Events.DRAW_FROM_PILE),
    turnTo: (yaw) => look.turnTo(yaw),
    handTap: (lowered) => look.setPose(lowered ? TableView.Pose.HAND : TableView.Pose.TABLE),
    recenter: () => look.recenter(),
    enableMotion: () => look.enableMotion(),
    flat: () => {
      viewPreference.set('flat');
      syncTableView();
    },
    playAgain: () => socket.emit(Events.START_GAME),
    backToLobby: () => socket.emit(Events.END_GAME),
  });

  const look = LookControls.create(tableView.surface, {
    limits: TableView.LIMITS,
    sceneScale: () => tableView.scale,
    onChange: (view) => tableView.setView(view),
    onMotion: (motion) => tableView.setMotion(motion),
  });

  /** Shows the table view to players on a phone held sideways, unless they chose the flat view. */
  function syncTableView() {
    const available = Boolean(landscapePhone.matches && latestState?.game?.isPlaying);
    const on = available && viewPreference.get() !== 'flat';
    ui.viewTable.hidden = !available || on;
    if (on !== tableOn) {
      tableOn = on;
      ui.tableView.hidden = !on;
      document.body.dataset.view = on ? 'table' : 'flat';
      if (on) {
        look.start();
      } else {
        look.stop();
        tableView.closeLog();
        tableView.exitFullscreen();
      }
    }
    if (on) renderTableView(latestState);
  }

  function renderTableView(state) {
    const { game } = state;
    tableView.render({
      game,
      status: statusText(state),
      lastDraw: lastDrawText(game.lastDraw),
      result: resultText(game.result),
      host: { isYou: state.you.isHost, name: state.host, canStart: state.canStart },
    });
  }

  // ---- render --------------------------------------------------------------

  function render(state) {
    ui.me.textContent = `You are ${state.you.name}${state.you.isHost ? ' · 👑 host' : ''}`;
    ui.status.textContent = statusText(state);
    document.body.dataset.phase = state.phase;
    renderTable(state);
    renderPlayers(state);
    renderHostControls(state);
    renderGuestControls(state);
    renderList(ui.activity, [...state.activity].reverse());
    latestState = state;
    syncTableView();
  }

  let toastTimer = null;
  function showToast(message) {
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, TOAST_MS);
  }

  // ---- events --------------------------------------------------------------

  ui.drawPile.addEventListener('click', () => socket.emit(Events.DRAW_FROM_PILE));
  ui.cardsPerPlayer.addEventListener('change', () => {
    socket.emit(Events.UPDATE_SETTINGS, { cardsPerPlayer: Number(ui.cardsPerPlayer.value) });
  });
  ui.hostControls.addEventListener('submit', (event) => {
    event.preventDefault();
    socket.emit(Events.START_GAME);
  });
  ui.end.addEventListener('click', () => {
    const running = document.body.dataset.phase === Phase.PLAYING;
    if (!running || window.confirm('End the game for everyone?')) socket.emit(Events.END_GAME);
  });
  ui.voteKick.addEventListener('click', () => socket.emit(Events.VOTE_KICK_HOST));
  ui.viewTable.addEventListener('click', () => {
    viewPreference.set('table');
    syncTableView();
  });
  landscapePhone.addEventListener('change', syncTableView);
  ui.rejoin.addEventListener('click', () => {
    ui.kicked.hidden = true;
    socket.connect();
  });

  socket.on(Events.STATE, (state) => {
    if (!state) return;
    storage.set(state.you.name);
    render(state);
  });
  socket.on(Events.ERROR, ({ message }) => {
    showToast(message);
    tableView.clearPending();
  });
  socket.on(Events.KICKED, ({ reason }) => {
    ui.kickedMessage.textContent = KICK_MESSAGES[reason] ?? 'You were removed from the room.';
    ui.kicked.hidden = false;
  });
  socket.on('connect', () => { ui.status.textContent = 'Connected.'; });
  socket.on('disconnect', () => {
    ui.status.textContent = 'Disconnected. Reconnecting…';
    tableView.setStatus('Disconnected. Reconnecting…');
    clearInterval(timerInterval);
  });

  // Tell the server someone is still using this tab, at most once a minute.
  let lastHeartbeat = 0;
  const heartbeat = () => {
    const now = Date.now();
    if (now - lastHeartbeat < HEARTBEAT_MS || !socket.connected) return;
    lastHeartbeat = now;
    socket.emit(Events.ACTIVE);
  };
  for (const type of ['pointerdown', 'keydown', 'scroll']) {
    window.addEventListener(type, heartbeat, { passive: true });
  }
})();
