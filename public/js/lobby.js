/* global Cards */
'use strict';

/**
 * The room's lobby: room code and invite link, player tiles with ready marks, the
 * host's game settings, and Ready / Start. Shown while the room's phase is "lobby";
 * the card table (client.js) takes over once a game starts. Exposed as `window.LobbyView`.
 */
window.LobbyView = (() => {
  const { make, icon, prefs, tidyName } = Cards;

  // Keep in sync with src/game/GameSettings.js.
  const GameType = { OLD_MAID: 'old-maid', PUSOY_DOS: 'pusoy-dos', GO_FISH: 'go-fish', MAFIA: 'mafia' };
  const DEAL_ALL = 0;
  const AUTO_MAFIA = 0;
  const DAY_MINUTES = [1, 2, 3, 5, 7, 10];
  const RULES = {
    [GameType.OLD_MAID]: 'Pair up matching ranks and pass cards around. The Q♣ is out, so one queen can never be paired: whoever is left holding it loses.',
    [GameType.PUSOY_DOS]: 'Beat the cards on the table with a higher play of the same size, or pass. 3 is low, 2 is high. First to empty their hand wins.',
    [GameType.GO_FISH]: 'Ask any player for a rank you hold; if they have none, go fish. Collect books of four. Most books wins.',
    [GameType.MAFIA]: 'Secret roles are dealt as cards. Talk in person or on a call: the app runs the night and counts the day’s votes.',
  };
  const AVATAR_COLORS = 8;
  // Empty seats shown before the table looks full enough; more appear as people join.
  const MIN_SLOTS = 10;

  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
    const el = make('span', `n-avatar n-avatar--c${colorIndex(name)} ${size}`.trim(), initial(name));
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  /** Replaces a <select>'s options with [value, text] pairs and selects `value`. */
  function fillSelect(select, options, value) {
    select.replaceChildren(...options.map(([optionValue, text]) => {
      const option = make('option', '', text);
      option.value = String(optionValue);
      return option;
    }));
    select.value = String(value);
  }

  /**
   * @param {object} options
   * @param {string} options.code - this room's code
   * @param {(message: string) => void} options.toast
   * @param {object} options.act - what the lobby's controls do
   * @param {(ready: boolean) => void} options.act.setReady
   * @param {() => void} options.act.start
   * @param {(changes: object) => void} options.act.updateSettings
   * @param {(publicId: string) => void} options.act.kick
   * @param {() => void} options.act.voteKickHost
   */
  function create({ code, toast, act }) {
    const $ = (id) => document.getElementById(id);
    const ui = {
      title: $('lobby-title'),
      game: $('lobby-game'),
      playerCount: $('lobby-player-count'),
      me: $('lobby-me'),
      code: $('lobby-code'),
      copyCode: $('lobby-copy-code'),
      copyLink: $('lobby-copy-link'),
      share: $('lobby-share'),
      grid: $('lobby-grid'),
      watchers: $('lobby-watchers'),
      rules: $('lobby-rules'),
      settingsForm: $('lobby-settings'),
      gameType: $('lobby-game-type'),
      dealRow: $('lobby-deal-row'),
      cardsPerPlayer: $('lobby-cards-per-player'),
      mafiaOptions: $('lobby-mafia'),
      mafiaCount: $('lobby-mafia-count'),
      doctor: $('lobby-doctor'),
      detective: $('lobby-detective'),
      dayMinutes: $('lobby-day-minutes'),
      settingsView: $('lobby-settings-view'),
      readyMeter: $('lobby-ready-meter'),
      readyCount: $('lobby-ready-count'),
      readyNeeded: $('lobby-ready-needed'),
      ready: $('lobby-ready'),
      hostActions: $('lobby-host-actions'),
      start: $('lobby-start'),
      hint: $('lobby-hint'),
      vote: $('lobby-vote'),
      voteText: $('lobby-vote-text'),
      voteKick: $('lobby-vote-kick'),
      howTo: $('lobby-how-to'),
      activity: $('lobby-activity'),
      joinDialog: $('join-dialog'),
      joinForm: $('join-form'),
      joinCode: $('join-code'),
      joinTitle: $('join-title'),
      joinSub: $('join-sub'),
      joinName: $('join-name'),
    };
    const inviteUrl = `${window.location.origin}/room/${code}`;
    let latest = null;
    ui.code.textContent = code;

    async function copy(text, message) {
      try {
        await navigator.clipboard.writeText(text);
        toast(message);
      } catch {
        toast(`Couldn't copy automatically. The room code is ${code}.`);
      }
    }

    ui.copyCode.addEventListener('click', () => copy(code, 'Room code copied'));
    ui.copyLink.addEventListener('click', () => copy(inviteUrl, 'Invite link copied'));
    if (typeof navigator.share === 'function') {
      ui.share.hidden = false;
      ui.share.addEventListener('click', () => {
        const game = latest?.room.game.title ?? 'cards';
        navigator.share({ title: document.title, text: `Join my ${game} room. Code: ${code}`, url: inviteUrl }).catch(() => {});
      });
    }

    ui.ready.addEventListener('click', () => act.setReady(ui.ready.getAttribute('aria-pressed') !== 'true'));
    ui.start.addEventListener('click', () => act.start());
    ui.voteKick.addEventListener('click', () => act.voteKickHost());
    ui.gameType.addEventListener('change', () => act.updateSettings({ game: ui.gameType.value }));
    ui.cardsPerPlayer.addEventListener('change', () => act.updateSettings({ cardsPerPlayer: Number(ui.cardsPerPlayer.value) }));
    ui.mafiaCount.addEventListener('change', () => act.updateSettings({ mafiaCount: Number(ui.mafiaCount.value) }));
    ui.doctor.addEventListener('change', () => act.updateSettings({ doctor: ui.doctor.checked }));
    ui.detective.addEventListener('change', () => act.updateSettings({ detective: ui.detective.checked }));
    ui.dayMinutes.addEventListener('change', () => act.updateSettings({ dayMinutes: Number(ui.dayMinutes.value) }));

    // ---- text ----------------------------------------------------------------

    function waitingText(state) {
      return `Waiting for ${plural(state.ready.needed - state.ready.count, 'player')} to get ready.`;
    }

    function hintText(state) {
      const { you, ready, limits } = state;
      if (state.members.length < limits.minPlayers) {
        const more = limits.minPlayers - state.members.length;
        return `${state.room.game.title} needs ${plural(more, 'more player')}. Share the room code to invite friends.`;
      }
      const allReady = ready.count === ready.needed;
      if (you.isHost) return allReady ? 'Everyone is ready. Start the game when your group is set.' : waitingText(state);
      if (!you.ready) return `Tap Ready when you’re set to play.`;
      return allReady ? `Everyone is ready. Waiting for ${state.host} to start.` : `${waitingText(state)} Tap again if you’re not ready.`;
    }

    function settingsSummary(state) {
      const { settings } = state;
      const rows = [['Game', state.room.game.title]];
      if (settings.game === GameType.OLD_MAID) {
        rows.push(['Cards per player', settings.cardsPerPlayer === DEAL_ALL ? 'All cards' : String(settings.cardsPerPlayer)]);
      }
      if (settings.game === GameType.MAFIA) {
        rows.push(['Mafia members', settings.mafiaCount === AUTO_MAFIA ? `Auto (${settings.autoMafia})` : String(settings.mafiaCount)]);
        rows.push(['Doctor', settings.doctor ? 'On' : 'Off'], ['Detective', settings.detective ? 'On' : 'Off']);
        rows.push(['Day length', `${settings.dayMinutes} min`]);
      }
      return rows;
    }

    // ---- pieces ----------------------------------------------------------------

    function renderHeader(state) {
      const title = state.host ? `${state.host}'s Room` : 'Room';
      ui.title.textContent = title;
      document.title = `${title} · ${state.room.game.title}`;
      ui.game.textContent = state.room.game.title;
      const { maxPlayers } = state.limits;
      const people = state.members.length;
      const watching = Math.max(0, people - maxPlayers);
      ui.playerCount.textContent = `${Math.min(people, maxPlayers)}/${maxPlayers} players${watching ? ` · ${watching} watching` : ''}`;
      ui.me.replaceChildren(avatar(state.you.name, 'n-avatar--xs'), make('span', 'n-me__name', state.you.name));
      if (state.you.isHost) ui.me.appendChild(make('span', 'n-tag n-tag--host', 'Host'));
    }

    function seatTile(member, state) {
      const li = make('li', 'n-seat');
      li.classList.toggle('n-seat--ready', member.ready);
      li.classList.toggle('n-seat--you', member.isYou);
      li.classList.toggle('n-seat--host', member.isHost);
      if (member.isHost) {
        const crown = make('span', 'n-seat__crown');
        crown.appendChild(icon('crown'));
        li.appendChild(crown);
      }
      const face = avatar(member.name, 'n-avatar--lg');
      face.appendChild(make('span', 'n-avatar__dot'));
      const name = make('span', 'n-seat__name', member.name);
      if (member.isYou) name.appendChild(make('span', 'n-seat__you', ' (you)'));
      let label = member.ready ? 'Ready' : 'Not ready';
      if (member.isHost) label = 'Host · Ready';
      li.append(face, name, make('span', 'n-seat__status', label));
      // Spoken as one line: "Alex, you, host, ready".
      li.setAttribute('aria-label', [member.name, member.isYou && 'you', member.isHost && 'host', member.ready ? 'ready' : 'not ready']
        .filter(Boolean).join(', '));
      if (state.you.isHost && !member.isYou) {
        const kick = make('button', 'n-seat__kick');
        kick.type = 'button';
        kick.title = `Kick ${member.name}`;
        kick.setAttribute('aria-label', `Kick ${member.name}`);
        kick.appendChild(icon('x'));
        kick.addEventListener('click', () => {
          if (window.confirm(`Kick ${member.name} from the room?`)) act.kick(member.id);
        });
        li.appendChild(kick);
      }
      return li;
    }

    function renderGrid(state) {
      const { maxPlayers } = state.limits;
      const seated = state.members.slice(0, maxPlayers);
      const slots = Math.min(maxPlayers, Math.max(seated.length + 1, MIN_SLOTS));
      const tiles = seated.map((member) => seatTile(member, state));
      for (let i = seated.length; i < slots; i += 1) {
        const empty = make('li', 'n-seat n-seat--empty');
        empty.appendChild(make('span', 'n-seat__waiting', 'Waiting…'));
        empty.setAttribute('aria-label', 'Empty seat');
        tiles.push(empty);
      }
      ui.grid.replaceChildren(...tiles);
      const extra = state.members.slice(maxPlayers);
      ui.watchers.hidden = extra.length === 0;
      ui.watchers.textContent = `The table is full for ${state.room.game.title}. Watching: ${extra.map((m) => m.name).join(', ')}.`;
    }

    function renderSettings(state) {
      const { you, settings } = state;
      ui.rules.textContent = `${RULES[settings.game] ?? ''} ${state.limits.minPlayers}–${state.limits.maxPlayers} players.`;
      ui.settingsForm.hidden = !you.isHost;
      ui.settingsView.hidden = you.isHost;
      if (!you.isHost) {
        ui.settingsView.replaceChildren(...settingsSummary(state).map(([label, value]) => {
          const row = make('div', 'n-setting');
          row.append(make('span', 'n-setting__label', label), make('span', 'n-setting__value', value));
          return row;
        }));
        return;
      }
      fillSelect(ui.gameType, state.games.map((game) => [game.type, `${game.title} (${game.minPlayers}–${game.maxPlayers})`]), settings.game);
      ui.dealRow.hidden = settings.game !== GameType.OLD_MAID;
      ui.mafiaOptions.hidden = settings.game !== GameType.MAFIA;

      const deals = [[DEAL_ALL, 'All cards (classic)']];
      for (let n = 1; n <= settings.maxCardsPerPlayer; n += 1) deals.push([n, String(n)]);
      // Keep a saved value visible even if more players joined and it's now above the cap.
      if (settings.cardsPerPlayer > settings.maxCardsPerPlayer) {
        deals.push([settings.cardsPerPlayer, `${settings.cardsPerPlayer} (capped to ${settings.maxCardsPerPlayer})`]);
      }
      fillSelect(ui.cardsPerPlayer, deals, settings.cardsPerPlayer);

      const counts = [[AUTO_MAFIA, `Auto (${settings.autoMafia})`]];
      for (let n = 1; n <= settings.maxMafia; n += 1) counts.push([n, String(n)]);
      if (settings.mafiaCount > settings.maxMafia) counts.push([settings.mafiaCount, `${settings.mafiaCount} (capped to ${settings.maxMafia})`]);
      fillSelect(ui.mafiaCount, counts, settings.mafiaCount);
      ui.doctor.checked = settings.doctor;
      ui.detective.checked = settings.detective;
      const minutes = [...new Set([...DAY_MINUTES, settings.dayMinutes])].sort((a, b) => a - b);
      fillSelect(ui.dayMinutes, minutes.map((n) => [n, `${n} min`]), settings.dayMinutes);
    }

    function renderControls(state) {
      const { you, ready, hostVote } = state;
      const allReady = ready.count === ready.needed;
      ui.readyMeter.classList.toggle('n-ready-meter--all', allReady);
      ui.readyCount.textContent = String(ready.count);
      ui.readyNeeded.textContent = String(ready.needed);

      ui.ready.hidden = you.isHost;
      ui.ready.setAttribute('aria-pressed', String(you.ready));
      ui.ready.replaceChildren(...(you.ready ? [icon('check'), 'Ready'] : ["I'm ready"]));
      ui.hostActions.hidden = !you.isHost;
      ui.start.disabled = !state.canStart;

      ui.hint.textContent = hintText(state);
      ui.hint.classList.toggle('n-start-hint--go', allReady && state.members.length >= state.limits.minPlayers);

      ui.vote.hidden = you.isHost;
      if (!you.isHost) {
        ui.voteText.textContent = `Host not responding? ${hostVote.needed} votes remove ${state.host} as host.`;
        ui.voteKick.textContent = `${hostVote.youVoted ? 'Withdraw vote' : 'Vote to kick host'} (${hostVote.votes}/${hostVote.needed})`;
        ui.voteKick.setAttribute('aria-pressed', String(hostVote.youVoted));
      }
    }

    /** The full rules for the chosen game, borrowed from the drawer's copy (room.html). */
    function renderHowTo(state) {
      const source = document.querySelector(`#drawer .rules[data-game="${state.settings.game}"] ul`);
      const summary = make('summary', '', `How to play ${state.room.game.title}`);
      ui.howTo.replaceChildren(summary, ...(source ? [source.cloneNode(true)] : []));
    }

    let howToGame = null;

    /** Draws the lobby from the server's state; only while the room is in the lobby. */
    function render(state) {
      latest = state;
      if (state.phase !== 'lobby') return;
      renderHeader(state);
      renderGrid(state);
      renderSettings(state);
      renderControls(state);
      if (howToGame !== state.settings.game) {
        howToGame = state.settings.game;
        renderHowTo(state);
      }
      ui.activity.replaceChildren(...[...state.activity].reverse().map((line) => make('li', '', line)));
    }

    /** Asks a first-time visitor (someone who followed an invite link) for their name. */
    function askName(summary) {
      ui.joinCode.textContent = code;
      if (summary) {
        ui.joinTitle.textContent = summary.host ? `Join ${summary.host}'s room` : 'Join the room';
        ui.joinSub.textContent = `${summary.game.title} · ${summary.players}/${summary.maxPlayers} players`;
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

    return { render, askName };
  }

  return { create };
})();
