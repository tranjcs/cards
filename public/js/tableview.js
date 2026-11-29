/* global CardView */
'use strict';

/**
 * A first-person card table for phones held sideways. Exposed as `window.TableView`.
 *
 * Plain DOM with CSS 3D transforms: the table and the other players sit in a 3D
 * "world" that turns with the camera, while your hand and the controls are flat
 * overlays that stay put. Seats go clockwise from you, so the next player (the one
 * you take from) sits on your left.
 */
window.TableView = (() => {
  const RAD = Math.PI / 180;

  // Scene units are CSS pixels in a scene SCENE_H tall, scaled to fill the screen.
  // Seat sizes and positions inside a seat live in tableview.css.
  const SCENE_H = 390;
  const LENS = 380; // CSS perspective: how far the eye is from the screen
  const EYE = 250; // how far the table top is below your eyes
  const TO_CENTER = 600; // from your eyes to the middle of the table
  const TABLE_RADIUS = 460;
  const PILES_TOWARD_YOU = 60;
  const SEAT_RADIUS = 530; // seats sit on this circle around the middle of the table
  const SEAT_W = 260;
  const SEAT_H = EYE + 60; // heads sit at your eye line
  const FAN_MAX = 8;
  const TARGET_FAN_MAX = 12;
  const EDGE_MARGIN = 9; // degrees: point to a player once they're this close to the screen edge
  // Degrees a seat can reach past the edge of the screen; seats further round are out of view and hidden.
  const SEAT_REACH = 25;
  const RAIL_RANGE = 90; // the seat bar spans this far either side of straight ahead
  const HINT_MS = 4500;
  const HAND_COVERS = 32; // degrees either side of the middle of the screen that your raised hand hides
  const REACH_DROP = 0.9; // how far your hand lowers to let you reach the other player's cards

  /** How far you can look, in degrees: pitch below the horizon, yaw right of straight ahead. */
  const LIMITS = Object.freeze({ pitchMin: -6, pitchMax: 38, yawMax: 62 });
  const Pose = Object.freeze({
    HAND: Object.freeze({ pitch: 0, yaw: 0 }), // phone held up: your hand fills the bottom
    TABLE: Object.freeze({ pitch: 13 }), // tilted down a little: the piles come into view
  });

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    recenter: [['circle', { cx: 12, cy: 12, r: 7 }], ['path', { d: 'M12 2v4M12 18v4M2 12h4M18 12h4' }]],
    log: [['path', { d: 'M5 7h14M5 12h14M5 17h9' }]],
    flat: [['rect', { x: 3.5, y: 5, width: 7, height: 14, rx: 1.5 }], ['rect', { x: 13.5, y: 5, width: 7, height: 14, rx: 1.5 }]],
    fullscreen: [['path', { d: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5' }]],
    motion: [['rect', { x: 7, y: 3, width: 10, height: 18, rx: 2 }], ['path', { d: 'M3 9a8 8 0 0 0 0 6M21 9a8 8 0 0 1 0 6' }]],
  };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoothstep = (lo, hi, v) => {
    const t = clamp((v - lo) / (hi - lo), 0, 1);
    return t * t * (3 - 2 * t);
  };

  /** 0 = your hand is held up, 1 = lowered to a strip (looking down, or turned to someone). */
  function handDrop({ pitch, yaw }) {
    return Math.max(smoothstep(3, 15, pitch), 0.9 * smoothstep(18, 40, Math.abs(yaw)));
  }

  /** "Player 3" → "3": the stand-in when no avatar is given. */
  function initial(name) {
    const el = make('span', 'avatar', name.replace(/\D/g, '') || name.charAt(0));
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  /** Seats clockwise, starting with the player after you. */
  function othersClockwise(seats) {
    const me = seats.findIndex((seat) => seat.isYou);
    return me === -1 ? seats : [...seats.slice(me + 1), ...seats.slice(0, me)];
  }

  /**
   * Where everyone else sits, evenly around the table with you at the near edge.
   * Far players are drawn a little larger so their names stay readable.
   * @param {number} playerCount - including you
   */
  function seatLayout(playerCount) {
    const crowd = clamp(6 / playerCount, 0.75, 1);
    return Array.from({ length: playerCount - 1 }, (_, i) => {
      const angle = ((i + 1) * 2 * Math.PI) / playerCount;
      const x = -SEAT_RADIUS * Math.sin(angle);
      const z = -TO_CENTER + SEAT_RADIUS * Math.cos(angle);
      return {
        x,
        z,
        yaw: Math.atan2(x, -z) / RAD,
        scale: crowd * clamp(Math.hypot(x, z) / 820, 1, 1.3),
      };
    });
  }

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function button(className, label, onClick) {
    const el = make('button', className);
    el.type = 'button';
    if (label) el.setAttribute('aria-label', label);
    el.addEventListener('click', onClick);
    return el;
  }

  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const base = { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    for (const [key, value] of Object.entries(base)) svg.setAttribute(key, String(value));
    for (const [tag, attrs] of ICONS[name]) {
      const shape = document.createElementNS(SVG_NS, tag);
      for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, String(value));
      svg.appendChild(shape);
    }
    return svg;
  }

  /** Sets text only when it changes, so live regions don't repeat themselves. */
  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  /**
   * @param {HTMLElement} root - empty element to fill; it should cover the screen
   * @param {object} handlers - take(index), draw(), turnTo(yaw), handTap(lowered),
   *   recenter(), enableMotion(), flat(), playAgain(), backToLobby()
   * @param {object} [options]
   * @param {(name: string) => HTMLElement} [options.avatar] - a player's avatar, as the room list
   *   shows it; it should set `--hue`, which colours their seat
   */
  function create(root, handlers = {}, { avatar = initial } = {}) {
    const call = (name, ...args) => handlers[name]?.(...args);
    root.classList.add('tv');

    const scene = make('div', 'tv-scene');
    scene.tabIndex = 0;
    scene.setAttribute('role', 'group');
    scene.setAttribute('aria-label', 'Card table. Tilt the phone or drag to look around; the arrow keys work too.');
    scene.style.perspective = `${LENS}px`;

    // ---- the room -------------------------------------------------------------

    // The room's glow follows the horizon; it slides rather than repainting.
    const room = make('div', 'tv-room');
    // The table and the seats turn together, but the table is drawn on its own layer underneath.
    // Seats sit outside its rim, so it never needs to cover them, and sorting the flat table and
    // the upright seats as one 3D scene makes browsers cut pieces out of the seats.
    const tableWorld = make('div', 'tv-world');
    const world = make('div', 'tv-world');
    const felt = make('div', 'tv-felt');
    felt.style.width = `${2 * TABLE_RADIUS}px`;
    felt.style.height = `${2 * TABLE_RADIUS}px`;
    felt.style.margin = `${-TABLE_RADIUS}px 0 0 ${-TABLE_RADIUS}px`;
    felt.style.transform = `translate3d(0, ${EYE}px, ${-TO_CENTER}px) rotateX(90deg)`;
    const piles = make('div', 'tv-piles');
    piles.style.setProperty('--tv-piles-y', `${PILES_TOWARD_YOU}px`);
    const drawPile = button('tv-pile tv-pile--draw', 'Draw pile', () => {
      if (claim()) call('draw');
    });
    const drawSlot = make('span', 'tv-pile__slot');
    const drawGlow = make('span', 'tv-pile__glow');
    const drawLabel = make('span', 'tv-pile__label');
    drawPile.append(drawSlot, drawLabel);
    const discardPile = make('div', 'tv-pile tv-pile--discard');
    const discardSlot = make('span', 'tv-pile__slot');
    const discardLabel = make('span', 'tv-pile__label');
    discardPile.append(discardSlot, discardLabel);
    piles.append(drawPile, discardPile);
    felt.append(piles);
    tableWorld.append(felt);

    // ---- your hand --------------------------------------------------------------

    const hand = make('div', 'tv-hand');
    const fan = make('div', 'tv-hand__fan');
    hand.append(fan);
    hand.addEventListener('click', () => call('handTap', drop > 0.5));

    // ---- controls ---------------------------------------------------------------

    const hud = make('div', 'tv-hud');
    const top = make('div', 'tv-top');
    const topLeft = make('div', 'tv-top__left');
    const status = make('div', 'tv-status');
    const statusText = make('p', 'tv-status__text');
    statusText.setAttribute('role', 'status');
    const timerBar = make('div', 'tv-status__bar');
    const timerFill = make('div', 'tv-status__fill');
    timerBar.append(timerFill);
    timerBar.hidden = true;
    status.append(statusText, timerBar);
    const say = make('p', 'tv-say');
    say.setAttribute('aria-live', 'polite');
    topLeft.append(status, say);

    const rail = make('div', 'tv-rail');
    rail.setAttribute('role', 'group');
    rail.setAttribute('aria-label', 'Seats around the table');
    const railView = make('div', 'tv-rail__view');
    rail.append(make('div', 'tv-rail__track'), railView);

    const tools = make('div', 'tv-tools');
    const toolButton = (name, label, onClick) => {
      const el = button('tv-tool', label, onClick);
      el.title = label;
      el.append(icon(name));
      return el;
    };
    const logButton = toolButton('log', 'Game log', () => toggleLog());
    logButton.setAttribute('aria-pressed', 'false');
    tools.append(toolButton('recenter', 'Recenter', () => call('recenter')), logButton);
    if (document.fullscreenEnabled) tools.append(toolButton('fullscreen', 'Full screen', toggleFullscreen));
    tools.append(toolButton('flat', 'Flat view', () => call('flat')));
    top.append(topLeft, rail, tools);

    const edge = button('tv-edge', '', () => call('turnTo', Number(edge.dataset.yaw)));
    edge.hidden = true;

    const log = make('div', 'tv-log');
    log.hidden = true;
    const logList = make('ol', 'tv-log__list');
    log.append(make('p', 'tv-log__title', 'Game log'), logList);

    const result = make('div', 'tv-result');
    result.hidden = true;
    const resultText = make('p', 'tv-result__text');
    const resultActions = make('div', 'tv-result__actions');
    result.append(resultText, resultActions);

    const handLabel = make('span', 'tv-handlabel');
    const motionButton = button('tv-motion', '', () => call('enableMotion'));
    motionButton.append(icon('motion'), make('span', '', 'Turn on motion'));
    motionButton.hidden = true;
    const hint = make('p', 'tv-hint');
    hint.hidden = true;

    hud.append(top, edge, log, result, handLabel, motionButton, hint);
    scene.append(room, tableWorld, world, hand, hud);
    root.append(scene);

    // ---- state ------------------------------------------------------------------

    let game = null;
    let view = { pitch: 0, yaw: 0 };
    let scale = 1;
    let halfFov = 45;
    let pending = false;
    let seats = [];
    let seatKey = '';
    let handKey = '';
    let drawKey = '';
    let pileKey = '';
    let edgeKey = '';
    let hintTimer = 0;
    let drop = 0;
    let dropTimer = 0;

    /** One move at a time: ignore taps until the server answers. */
    function claim() {
      if (pending) return false;
      pending = true;
      root.classList.add('tv--pending');
      return true;
    }

    function clearPending() {
      pending = false;
      root.classList.remove('tv--pending');
    }

    const railPercent = (deg) => ((clamp(deg, -RAIL_RANGE, RAIL_RANGE) + RAIL_RANGE) / (2 * RAIL_RANGE)) * 100;

    function buildSeats(others, playerCount) {
      for (const seat of seats) {
        seat.el.remove();
        seat.dot.remove();
      }
      const layout = seatLayout(playerCount);
      seats = others.map((player, i) => {
        const spot = layout[i];
        const face = avatar(player.name);
        const el = make('div', 'tv-seat');
        el.style.setProperty('--hue', face.style.getPropertyValue('--hue') || String((i * 67) % 360));
        el.style.transform = `translate3d(${spot.x - SEAT_W / 2}px, ${EYE - SEAT_H}px, ${spot.z}px) rotateY(${-spot.yaw}deg) scale(${spot.scale})`;
        const head = make('div', 'tv-seat__head');
        const ring = make('div', 'tv-seat__ring');
        head.append(ring, face);
        const plate = make('div', 'tv-seat__plate');
        const cards = make('div', 'tv-seat__fan');
        const chip = make('div', 'tv-seat__chip', 'Take a card');
        chip.hidden = true;
        el.append(make('div', 'tv-seat__body'), head, plate, cards, chip);
        world.append(el);

        const dot = button('tv-rail__dot', `Look at ${player.name}`, () => call('turnTo', spot.yaw));
        dot.append(avatar(player.name));
        dot.style.left = `${railPercent(spot.yaw)}%`;
        rail.append(dot);

        return { name: player.name, yaw: spot.yaw, el, ring, plate, cards, chip, dot, fanKey: '', behind: null, isTurn: false, isTarget: false };
      });
      rail.classList.toggle('tv-rail--crowded', seats.length > 6);
    }

    function fanCards(player) {
      const cards = player.hand
        ? player.hand.map((card) => CardView.face(card, 'tv-fan__card'))
        : Array.from({ length: Math.min(player.cardCount, player.isTarget ? TARGET_FAN_MAX : FAN_MAX) }, (_, index) => (
          player.isTarget
            ? CardView.back({
              extraClass: 'tv-fan__card',
              label: `Take card ${index + 1} of ${player.cardCount} from ${player.name}`,
              onClick: () => { if (claim()) call('take', index); },
            })
            : CardView.back({ extraClass: 'tv-fan__card' })
        ));
      const spread = cards.length > 1 ? Math.min(11, 70 / (cards.length - 1)) : 0;
      cards.forEach((el, i) => {
        el.style.transform = `rotate(${(i - (cards.length - 1) / 2) * spread}deg)`;
      });
      return cards;
    }

    function renderSeats() {
      const others = othersClockwise(game.seats);
      const key = game.seats.map((seat) => seat.name).join('\n');
      if (key !== seatKey) {
        seatKey = key;
        buildSeats(others, game.seats.length);
      }
      others.forEach((player, i) => {
        const seat = seats[i];
        seat.isTurn = player.isTurn && !game.result;
        seat.isTarget = player.isTarget;
        seat.el.classList.toggle('tv-seat--turn', seat.isTurn);
        seat.el.classList.toggle('tv-seat--target', player.isTarget);
        seat.el.classList.toggle('tv-seat--safe', player.isSafe);
        seat.el.classList.toggle('tv-seat--loser', player.isLoser);
        seat.chip.hidden = !player.isTarget;
        let detail = String(player.cardCount);
        if (player.isSafe) detail = '✓ safe';
        if (player.isLoser) detail = '👵 Old Maid';
        seat.plate.replaceChildren(make('b', '', player.name), make('span', '', ` · ${detail}`));
        const fanKey = [player.cardCount, player.isTarget, player.hand ? player.hand.map(CardView.label).join() : ''].join('|');
        if (fanKey !== seat.fanKey) {
          seat.fanKey = fanKey;
          seat.cards.replaceChildren(...fanCards(player));
        }
        seat.dot.classList.toggle('tv-rail__dot--turn', seat.isTurn);
        seat.dot.classList.toggle('tv-rail__dot--target', player.isTarget);
      });
    }

    function renderPiles() {
      const count = game.drawPile.count;
      const canDraw = game.canDrawFromPile;
      const key = [count > 0, ...game.discardPile.top.map(CardView.label)].join('|');
      if (key !== pileKey) {
        pileKey = key;
        drawSlot.replaceChildren(drawGlow, ...(count > 0 ? [CardView.back()] : []));
        discardSlot.replaceChildren(...game.discardPile.top.map((card) => CardView.face(card)));
      }
      drawPile.disabled = !canDraw;
      drawPile.classList.toggle('tv-pile--active', canDraw);
      drawPile.setAttribute('aria-label', `Draw pile, ${count} cards${canDraw ? ': tap to draw' : ''}`);
      setText(drawLabel, `Draw · ${count}`);
      setText(discardLabel, `Discards · ${game.discardPile.count}`);
    }

    function renderHand() {
      const cards = game.hand ?? [];
      // The card you just took lifts in once, if it didn't make a pair.
      const draw = JSON.stringify([game.lastDraw, game.drawPile.count, game.discardPile.count]);
      const fresh = draw !== drawKey && game.lastDraw?.you === 'took' ? game.lastDraw.card : null;
      drawKey = draw;
      setText(handLabel, `Your hand · ${cards.length}`);
      const key = cards.map(CardView.label).join();
      if (key === handKey) return;
      handKey = key;
      const spread = cards.length > 1 ? Math.min(8, 64 / (cards.length - 1)) : 0;
      hand.classList.toggle('tv-hand--many', cards.length > 10);
      fan.replaceChildren(...cards.map((card, i) => {
        const slot = make('div', 'tv-hand__card');
        slot.style.transform = `rotate(${(i - (cards.length - 1) / 2) * spread}deg)`;
        const el = CardView.face(card);
        if (fresh && card.rank === fresh.rank && card.suit === fresh.suit) el.classList.add('tv-card--fresh');
        slot.append(el);
        return slot;
      }));
    }

    function renderResult(text, host) {
      result.hidden = !game.result;
      if (!game.result) return;
      hint.hidden = true;
      result.classList.toggle('tv-result--lost', Boolean(game.result.youLost));
      setText(resultText, text);
      const actions = [];
      if (host.isYou) {
        if (host.canStart) {
          const again = button('button button--go', '', () => call('playAgain'));
          again.textContent = host.startLabel ?? 'Play again';
          actions.push(again);
        }
        const lobby = button('button', '', () => call('backToLobby'));
        lobby.textContent = 'Back to lobby';
        actions.push(lobby);
      } else if (host.name) {
        actions.push(make('p', 'tv-result__wait', `Waiting for ${host.name} to start the next game.`));
      }
      resultActions.replaceChildren(...actions);
    }

    function updateEdge() {
      if (!game) return;
      const target = seats.find((seat) => seat.isTarget);
      const turn = seats.find((seat) => seat.isTurn);
      const focus = (!pending && target) || turn || null;
      const rel = focus ? focus.yaw - view.yaw : 0;
      const off = Boolean(focus) && Math.abs(rel) > halfFov - EDGE_MARGIN;
      const text = focus === target ? `${focus?.name} · take a card` : `${focus?.name}'s turn`;
      const key = off ? [focus.name, rel < 0, text].join('|') : '';
      if (key === edgeKey) return;
      edgeKey = key;
      edge.hidden = !off;
      if (!off) return;
      edge.className = `tv-edge tv-edge--${rel < 0 ? 'left' : 'right'}${focus === target ? ' tv-edge--strong' : ''}`;
      edge.textContent = rel < 0 ? `← ${text}` : `${text} →`;
      edge.dataset.yaw = String(focus.yaw);
      edge.setAttribute('aria-label', `Look at ${focus.name}`);
    }

    // ---- api ----------------------------------------------------------------------

    /**
     * @param {object} model
     * @param {object} model.game - the `game` part of the server state
     * @param {string} model.status - what's happening, as the flat view says it
     * @param {string} model.lastDraw - the last card you took or lost, or ''
     * @param {string} model.result - the end-of-game message, or ''
     * @param {{ isYou: boolean, name: string|null, canStart: boolean, startLabel?: string }} model.host
     */
    function render(model) {
      game = model.game;
      clearPending();
      renderSeats();
      renderPiles();
      renderHand();
      setText(statusText, model.status);
      say.hidden = !model.lastDraw;
      setText(say, model.lastDraw);
      logList.replaceChildren(...[...game.log].reverse().map((line) => make('li', '', line)));
      renderResult(model.result, model.host);
      edgeKey = '';
      setView(view);
    }

    /** How far your hand is lowered. On your turn it gets out of the way of the cards you take from. */
    function handDropFor(v) {
      const target = seats.find((seat) => seat.isTarget);
      const reaching = target && Math.abs(target.yaw - v.yaw) < HAND_COVERS ? REACH_DROP : 0;
      return Math.max(handDrop(v), reaching);
    }

    /** @param {{ pitch: number, yaw: number }} next */
    function setView(next) {
      view = next;
      const camera = `translateZ(${LENS}px) rotateX(${-view.pitch}deg) rotateY(${view.yaw}deg)`;
      tableWorld.style.transform = camera;
      world.style.transform = camera;
      room.style.transform = `translateY(${-LENS * Math.tan(view.pitch * RAD)}px)`;
      const nextDrop = handDropFor(view);
      if (Math.abs(nextDrop - drop) > 0.2) {
        // A turn starting or ending moves the hand at once; ease that instead of jumping.
        fan.classList.add('tv-hand__fan--easing');
        clearTimeout(dropTimer);
        dropTimer = setTimeout(() => fan.classList.remove('tv-hand__fan--easing'), 400);
      }
      drop = nextDrop;
      fan.style.transform = `translateY(${drop * 112}px) rotateX(${drop * 28}deg)`;
      for (const seat of seats) {
        const behind = Math.abs(seat.yaw - view.yaw) > halfFov + SEAT_REACH;
        if (behind !== seat.behind) {
          seat.behind = behind;
          seat.el.hidden = behind;
        }
      }
      const left = railPercent(view.yaw - halfFov);
      railView.style.left = `${left}%`;
      railView.style.width = `${railPercent(view.yaw + halfFov) - left}%`;
      updateEdge();
    }

    /** @param {number|null} fraction - turn time left, or null when no turn is running */
    function setTimer(fraction, low = false) {
      timerBar.hidden = fraction === null;
      if (fraction !== null) {
        timerFill.style.width = `${fraction * 100}%`;
        timerFill.classList.toggle('tv-status__fill--low', low);
      }
      for (const seat of seats) {
        seat.ring.style.setProperty('--tv-left', String(fraction !== null && seat.isTurn ? fraction : 1));
      }
    }

    /** @param {'waiting'|'on'|'needs-permission'|'off'} state */
    function setMotion(state) {
      motionButton.hidden = state !== 'needs-permission';
      if (state === 'on') showHint('Tilt and turn your phone to look around.');
      else if (state !== 'waiting') showHint('Drag to look around.');
    }

    function showHint(text) {
      setText(hint, text);
      hint.hidden = false;
      hint.classList.remove('tv-hint--show');
      void hint.offsetWidth; // restart the fade
      hint.classList.add('tv-hint--show');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => { hint.hidden = true; }, HINT_MS);
    }

    function toggleLog(open = log.hidden) {
      log.hidden = !open;
      logButton.setAttribute('aria-pressed', String(open));
    }

    function toggleFullscreen() {
      if (document.fullscreenElement) {
        exitFullscreen();
        return;
      }
      try {
        document.documentElement.requestFullscreen({ navigationUI: 'hide' })
          // Keep the phone from flipping to portrait while it's tilted flat.
          .then(() => window.screen.orientation?.lock?.('landscape'))
          .catch(() => {});
      } catch { /* not allowed here; the view works without it */ }
    }

    function exitFullscreen() {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }

    /** Scales the scene to the screen: always SCENE_H tall, as wide as the screen allows. */
    function layout() {
      const { clientWidth: width, clientHeight: height } = root;
      if (!width || !height) return;
      scale = height / SCENE_H;
      const sceneWidth = width / scale;
      scene.style.width = `${sceneWidth}px`;
      scene.style.transform = `scale(${scale})`;
      root.style.setProperty('--tv-s', String(scale));
      halfFov = Math.atan(sceneWidth / 2 / LENS) / RAD;
      setView(view);
    }
    new ResizeObserver(layout).observe(root);

    return {
      /** The element to drag and focus to look around. */
      surface: scene,
      /** Screen pixels per scene pixel. */
      get scale() { return scale; },
      render,
      setView,
      setTimer,
      setMotion,
      setStatus: (text) => setText(statusText, text),
      showHint,
      clearPending,
      closeLog: () => toggleLog(false),
      exitFullscreen,
    };
  }

  return { create, LIMITS, Pose };
})();
