/* global CardView */
'use strict';

/**
 * A first-person card table for phones held sideways. Exposed as `window.TableView`.
 *
 * Plain DOM with CSS 3D transforms: the table and the other players sit in a 3D
 * "world" that turns with the camera, while your hand and the controls are flat
 * overlays that stay put. Seats go clockwise from you, so the next player sits on
 * your left.
 *
 * It knows no game's rules: each game describes what to draw (see `render`), and
 * public/js/tablegames.js does that for the games that have a table view.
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
  const HELD_OUT_FAN_MAX = 12;
  const EDGE_MARGIN = 9; // degrees: point to a player once they're this close to the screen edge
  // Degrees a seat can reach past the edge of the screen; seats further round are out of view and hidden.
  const SEAT_REACH = 25;
  const RAIL_RANGE = 90; // the seat bar spans this far either side of straight ahead
  const HINT_MS = 4500;
  const LOWERED = 0.9; // how far your hand lowers to make room
  // Held up, your hand fills the screen like cards held in front of your face; lowered, it's a strip.
  const HAND_OVERHANG = 20; // the cards' bottoms sit this far below the screen
  const HAND_STRIP = 50; // how much of the lowered hand shows
  const HAND_CORNER = 0.21; // share of each card's width left showing, so its corner can be read
  const HAND_MIN_W = 200;
  const HAND_MAX_W = 290; // tall enough to reach the top of the screen
  const HAND_LEAN = 5; // degrees the outermost cards lean out
  const CARD_RATIO = 94 / 66; // height / width, as in style.css
  /** The most players a table seats; bigger games use the normal layout. */
  const MAX_PLAYERS = 10;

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

  const cardsKey = (cards) => (cards ?? []).map(CardView.label).join();

  /**
   * @param {HTMLElement} root - empty element to fill; it should cover the screen
   * @param {object} handlers - turnTo(yaw), handTap(lowered), recenter(), enableMotion(), flat(),
   *   playAgain(), backToLobby(). A game's own moves come with what it asks to draw.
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
      const draw = model?.piles?.draw;
      if (draw?.onTap && claim()) draw.onTap();
    });
    const drawSlot = make('span', 'tv-pile__slot');
    const drawGlow = make('span', 'tv-pile__glow');
    const drawLabel = make('span', 'tv-pile__label');
    drawPile.append(drawSlot, drawLabel);
    const discardPile = make('div', 'tv-pile tv-pile--discard');
    const discardSlot = make('span', 'tv-pile__slot');
    const discardLabel = make('span', 'tv-pile__label');
    discardPile.append(discardSlot, discardLabel);
    // The cards played this round, face up (Pusoy Dos).
    const trickArea = make('div', 'tv-trick');
    const trickCards = make('div', 'tv-trick__cards');
    const trickLabel = make('p', 'tv-trick__label');
    trickArea.append(trickCards, trickLabel);
    const feltTitle = make('p', 'tv-felt__title');
    piles.append(drawPile, discardPile, trickArea, feltTitle);
    felt.append(piles);
    tableWorld.append(felt);
    // Darkens the room at night (Mafia).
    const dusk = make('div', 'tv-dusk');

    // ---- your hand --------------------------------------------------------------

    const hand = make('div', 'tv-hand');
    const fan = make('div', 'tv-hand__fan');
    fan.style.bottom = `${-HAND_OVERHANG}px`;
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

    // A game's choices that aren't a tap on the table: ranks to ask for, "Nobody", "Yourself".
    const actions = make('div', 'tv-actions');
    actions.hidden = true;
    actions.setAttribute('role', 'group');
    const actionsPrompt = make('p', 'tv-actions__prompt');
    const actionsCards = make('div', 'tv-actions__cards');
    const actionsButtons = make('div', 'tv-actions__buttons');
    actions.append(actionsPrompt, actionsCards, actionsButtons);

    const bottomLeft = make('div', 'tv-bottom-left');
    const notes = make('ul', 'tv-notes');
    const handLabel = make('span', 'tv-handlabel');
    bottomLeft.append(notes, handLabel);
    const motionButton = button('tv-motion', '', () => call('enableMotion'));
    motionButton.append(icon('motion'), make('span', '', 'Turn on motion'));
    motionButton.hidden = true;
    const hint = make('p', 'tv-hint');
    hint.hidden = true;

    hud.append(top, edge, log, actions, result, bottomLeft, motionButton, hint);
    scene.append(room, tableWorld, world, dusk, hand, hud);
    root.append(scene);

    // ---- state ------------------------------------------------------------------

    let model = null;
    let view = { pitch: 0, yaw: 0 };
    let scale = 1;
    let halfFov = 45;
    let sceneWidth = 0;
    // How the hand shrinks and drops as it lowers: `k` is its lowered scale, `ty` its drop.
    let handFold = { k: 1, ty: 0 };
    let pending = false;
    let seats = [];
    let seatKey = '';
    let handKey = '';
    let freshKey = '';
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

    /** Runs a game's move, unless one is already on its way. */
    const act = (move) => () => { if (claim()) move(); };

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
        const chip = make('div', 'tv-seat__chip');
        chip.hidden = true;
        // Over everything else, for games where you tap a player rather than their cards.
        const hit = button('tv-seat__hit', '', () => seat.onTap?.());
        hit.hidden = true;
        el.append(make('div', 'tv-seat__body'), head, plate, cards, chip, hit);
        world.append(el);

        const dot = button('tv-rail__dot', `Look at ${player.name}`, () => call('turnTo', spot.yaw));
        dot.append(avatar(player.name));
        dot.style.left = `${railPercent(spot.yaw)}%`;
        rail.append(dot);

        const seat = { name: player.name, yaw: spot.yaw, el, ring, plate, cards, chip, hit, dot, fanKey: '', behind: null, turn: false, highlight: false, onTap: null };
        return seat;
      });
      rail.classList.toggle('tv-rail--crowded', seats.length > 6);
    }

    function fanCards(player) {
      const { count = 0, faces = null } = player.cards ?? {};
      const max = player.heldOut ? HELD_OUT_FAN_MAX : FAN_MAX;
      const cards = faces
        ? faces.map((card) => CardView.face(card, 'tv-fan__card'))
        : Array.from({ length: Math.min(count, max) }, (_, index) => (
          player.onCard
            ? CardView.back({
              extraClass: 'tv-fan__card',
              label: player.cardLabel?.(index) ?? `Card ${index + 1} of ${count}`,
              onClick: act(() => player.onCard(index)),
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
      const others = othersClockwise(model.seats);
      const key = model.seats.map((seat) => seat.name).join('\n');
      if (key !== seatKey) {
        seatKey = key;
        buildSeats(others, model.seats.length);
      }
      others.forEach((player, i) => {
        const seat = seats[i];
        seat.turn = Boolean(player.turn);
        seat.highlight = Boolean(player.highlight);
        seat.onTap = player.onTap ? act(player.onTap) : null;
        const { classList } = seat.el;
        classList.toggle('tv-seat--turn', seat.turn);
        classList.toggle('tv-seat--highlight', seat.highlight);
        classList.toggle('tv-seat--held-out', Boolean(player.heldOut));
        classList.toggle('tv-seat--choosable', Boolean(player.onTap));
        classList.toggle('tv-seat--dim', Boolean(player.dim));
        classList.toggle('tv-seat--lost', player.ring === 'lost');
        classList.toggle('tv-seat--won', player.ring === 'won');
        seat.chip.hidden = !player.tag;
        setText(seat.chip, player.tag ?? '');
        seat.chip.classList.toggle('tv-seat__chip--soft', player.tagTone === 'soft');
        const detail = make('span', player.tone ? `tv-seat__detail--${player.tone}` : '', player.detail ? ` · ${player.detail}` : '');
        seat.plate.replaceChildren(make('b', '', player.name), detail);
        seat.hit.hidden = !player.onTap;
        if (player.onTap) seat.hit.setAttribute('aria-label', player.tapLabel ?? player.name);
        const { count = 0, faces = null } = player.cards ?? {};
        const fanKey = [count, Boolean(player.onCard), Boolean(player.heldOut), cardsKey(faces)].join('|');
        if (fanKey !== seat.fanKey) {
          seat.fanKey = fanKey;
          seat.cards.replaceChildren(...fanCards(player));
        }
        seat.dot.classList.toggle('tv-rail__dot--turn', seat.turn);
        seat.dot.classList.toggle('tv-rail__dot--target', seat.highlight);
      });
    }

    function renderPiles() {
      const { draw = null, discard = null, trick = null } = model.piles ?? {};
      const key = [draw ? draw.count > 0 : '-', discard ? cardsKey(discard.top) : '-', trick ? cardsKey(trick.cards) : '-'].join('|');
      if (key !== pileKey) {
        pileKey = key;
        drawSlot.replaceChildren(drawGlow, ...(draw?.count > 0 ? [CardView.back()] : []));
        discardSlot.replaceChildren(...(discard?.top ?? []).map((card) => CardView.face(card)));
        trickCards.replaceChildren(...(trick?.cards ?? []).map((card) => CardView.face(card)));
      }
      drawPile.hidden = !draw;
      discardPile.hidden = !discard;
      trickArea.hidden = !trick;
      setText(trickLabel, trick?.label ?? '');
      feltTitle.hidden = !model.feltTitle;
      setText(feltTitle, model.feltTitle ?? '');
      if (draw) {
        const active = Boolean(draw.active && draw.onTap);
        drawPile.disabled = !active;
        drawPile.classList.toggle('tv-pile--active', active);
        drawPile.setAttribute('aria-label', `${draw.name ?? 'Draw pile'}, ${draw.count} cards${active ? `: tap to ${draw.verb ?? 'draw'}` : ''}`);
        setText(drawLabel, `${draw.label ?? 'Draw'} · ${draw.count}`);
      }
      if (discard) setText(discardLabel, `Discards · ${discard.count}`);
    }

    function renderHand(force = false) {
      const { cards = [], label = '', fresh = null, onCard = null, isSelected = null, locked = false } = model.hand ?? {};
      // The card you just got lifts in once.
      const lift = fresh && fresh.key !== freshKey ? fresh.card : null;
      freshKey = fresh?.key ?? '';
      setText(handLabel, label);
      handLabel.hidden = !label;
      const picks = onCard ? cards.map((card) => (isSelected?.(card) ? 1 : 0)).join('') : '-';
      const key = [cardsKey(cards), picks, locked, sceneWidth].join('|');
      if (key === handKey && !force) return;
      handKey = key;

      // Held up, the cards are as big as fit across the screen with every corner showing, so
      // up to about eight cards fill it; bigger hands get a little smaller. The leftmost card's
      // corner stays clear of the screen edge (and a phone's notch), leaning included.
      const n = cards.length;
      const margin = Math.max(16, bottomLeft.offsetLeft);
      const room = sceneWidth - 2 * margin;
      const leanRoom = CARD_RATIO * Math.sin(HAND_LEAN * RAD); // per unit of card width
      const width = clamp(n > 1 ? room / (1 + leanRoom + HAND_CORNER * (n - 1)) : HAND_MAX_W, HAND_MIN_W, HAND_MAX_W);
      const height = width * CARD_RATIO;
      const lean = height * Math.sin(HAND_LEAN * RAD);
      const step = n > 1 ? Math.min(width * 0.92, (room - width - lean) / (n - 1)) : 0;
      const span = (n - 1) * step + width + lean;
      // Where the first card's middle goes, from the middle of the screen; the fan is centred.
      const first = -sceneWidth / 2 + margin + Math.max(0, (room - span) / 2) + lean + width / 2;
      hand.style.setProperty('--card-w', `${width}px`);
      hand.style.setProperty('--card-h', `${height}px`);
      // Lowered, it shrinks to a strip of cards about as wide as on the normal layout.
      const k = (n > 10 ? 76 : 92) / width;
      handFold = { k, ty: SCENE_H - HAND_STRIP - (SCENE_H + HAND_OVERHANG) + k * height };

      const half = Math.max(1, sceneWidth / 2);
      fan.replaceChildren(...cards.map((card, i) => {
        const x = n > 1 ? first + i * step : 0;
        const slot = make('div', 'tv-hand__card');
        // A gentle arc: the outer cards sit a little lower and lean out.
        const reach = clamp(x / (half - margin - width / 2 || 1), -1, 1);
        slot.style.transform = `translate(${x}px, ${reach ** 2 * 30}px) rotate(${reach * HAND_LEAN}deg)`;
        const el = onCard
          ? CardView.selectable(card, {
            selected: Boolean(isSelected?.(card)),
            disabled: locked,
            onClick: (event) => {
              event.stopPropagation();
              // A tap on the lowered strip lifts your hand; held up, it picks the card.
              if (drop > 0.5) call('handTap', true);
              else onCard(card);
            },
          })
          : CardView.face(card);
        if (lift && card.rank === lift.rank && card.suit === lift.suit) el.classList.add('tv-card--fresh');
        slot.append(el);
        return slot;
      }));
    }

    function renderActions() {
      const bar = model.actions;
      actions.hidden = !bar;
      if (!bar) return;
      setText(actionsPrompt, bar.prompt ?? '');
      actionsPrompt.hidden = !bar.prompt;
      actions.setAttribute('aria-label', bar.prompt ?? 'Choices');
      actionsCards.hidden = !bar.cards?.length;
      actionsCards.replaceChildren(...(bar.cards ?? []).map((card) => CardView.face(card)));
      actionsButtons.replaceChildren(...(bar.buttons ?? []).map((choice) => {
        // Moves wait for the server; `local` choices (like clearing a selection) don't.
        const el = button('tv-choice', choice.ariaLabel ?? '', choice.local ? choice.onClick : act(choice.onClick));
        el.textContent = choice.label;
        el.disabled = Boolean(choice.disabled);
        if (choice.pressed !== undefined) el.setAttribute('aria-pressed', String(choice.pressed));
        return el;
      }));
    }

    function renderResult() {
      const outcome = model.result;
      result.hidden = !outcome;
      if (!outcome) return;
      hint.hidden = true;
      result.classList.toggle('tv-result--lost', Boolean(outcome.lost));
      setText(resultText, outcome.text);
      const { host = {} } = model;
      const buttons = [];
      if (host.isYou) {
        if (host.canStart) {
          const again = button('button button--go', '', () => call('playAgain'));
          again.textContent = host.startLabel ?? 'Play again';
          buttons.push(again);
        }
        const lobby = button('button', '', () => call('backToLobby'));
        lobby.textContent = 'Back to lobby';
        buttons.push(lobby);
      } else if (host.name) {
        buttons.push(make('p', 'tv-result__wait', `Waiting for ${host.name} to start the next game.`));
      }
      resultActions.replaceChildren(...buttons);
    }

    function updateEdge() {
      const focus = model?.edge && !(pending && model.edge.strong) ? model.edge : null;
      const seat = focus ? seats.find((s) => s.name === focus.name) : null;
      const rel = seat ? seat.yaw - view.yaw : 0;
      const off = Boolean(seat) && Math.abs(rel) > halfFov - EDGE_MARGIN;
      const key = off ? [focus.name, rel < 0, focus.text, Boolean(focus.strong)].join('|') : '';
      if (key === edgeKey) return;
      edgeKey = key;
      edge.hidden = !off;
      if (!off) return;
      edge.className = `tv-edge tv-edge--${rel < 0 ? 'left' : 'right'}${focus.strong ? ' tv-edge--strong' : ''}`;
      edge.textContent = rel < 0 ? `← ${focus.text}` : `${focus.text} →`;
      edge.dataset.yaw = String(seat.yaw);
      edge.setAttribute('aria-label', `Look at ${focus.name}`);
    }

    // ---- api ----------------------------------------------------------------------

    /**
     * Draws the table. Every field but `seats` is optional.
     * @param {object} next
     * @param {object[]} next.seats - everyone, you included, clockwise:
     *   `{ name, isYou, turn, ring: 'lost'|'won', highlight, heldOut, tag, tagTone: 'soft',
     *   detail, tone: 'good'|'bad', dim, cards: { count, faces }, onCard(index), cardLabel(index),
     *   onTap(), tapLabel }`. `heldOut` has them hold their cards out to you; `onCard` makes those
     *   cards tappable, `onTap` the whole seat.
     * @param {string} next.status - what's happening
     * @param {string} [next.say] - the latest news for you
     * @param {{ draw?: object, discard?: object }} [next.piles] - draw: `{ count, active, onTap,
     *   label, name, verb }`; discard: `{ count, top }`
     * @param {string} [next.feltTitle] - big words on the felt when there are no piles
     * @param {{ cards: object[], label: string, fresh?: { card: object, key: string },
     *   onCard?: (card: object) => void, isSelected?: (card: object) => boolean, locked?: boolean }} [next.hand]
     *   - `onCard` makes your cards tappable (to select them)
     * @param {{ trick?: { cards: object[], label: string } }} [next.piles] - also the cards played
     *   this round, face up
     * @param {{ prompt: string, cards?: object[], buttons: object[] }} [next.actions] - buttons:
     *   `{ label, onClick, pressed, disabled, local, ariaLabel }`
     * @param {string[]} [next.notes] - things only you know
     * @param {boolean} [next.night] - darkens the room
     * @param {boolean} [next.lowerHand] - keeps your hand lowered, to make room for the choices
     * @param {boolean} [next.reach] - lowers your hand when the highlighted player is behind it
     * @param {{ name: string, text: string, strong?: boolean }} [next.edge] - who to point to
     *   when they're out of view
     * @param {{ text: string, lost: boolean }} [next.result]
     * @param {{ isYou: boolean, name: string|null, canStart: boolean, startLabel?: string }} [next.host]
     * @param {string[]} [next.log]
     */
    function render(next) {
      model = next;
      clearPending();
      renderSeats();
      renderPiles();
      renderHand();
      renderActions();
      setText(statusText, model.status ?? '');
      say.hidden = !model.say;
      setText(say, model.say ?? '');
      notes.hidden = !model.notes?.length;
      notes.replaceChildren(...(model.notes ?? []).map((line) => make('li', '', line)));
      root.classList.toggle('tv--night', Boolean(model.night));
      logList.replaceChildren(...[...(model.log ?? [])].reverse().map((line) => make('li', '', line)));
      renderResult();
      edgeKey = '';
      setView(view);
    }

    /** How far your hand is lowered: by how you look, or to make room for what you need to tap. */
    function handDropFor(v) {
      let needed = model?.lowerHand ? LOWERED : 0;
      if (model?.reach) {
        // Held up, your hand covers the whole screen, so it makes way whenever they're in view.
        const target = seats.find((seat) => seat.highlight);
        if (target && Math.abs(target.yaw - v.yaw) < halfFov + 8) needed = LOWERED;
      }
      return Math.max(handDrop(v), needed);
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
      const shrink = 1 + (handFold.k - 1) * drop;
      fan.style.transform = `translateY(${handFold.ty * drop}px) scale(${shrink}) rotateX(${drop * 28}deg)`;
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

    /** @param {number|null} fraction - time left, or null when nothing is timed */
    function setTimer(fraction, low = false) {
      timerBar.hidden = fraction === null;
      if (fraction !== null) {
        timerFill.style.width = `${fraction * 100}%`;
        timerFill.classList.toggle('tv-status__fill--low', low);
      }
      for (const seat of seats) {
        seat.ring.style.setProperty('--tv-left', String(fraction !== null && seat.turn ? fraction : 1));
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
      const resized = Math.round(width / scale) !== Math.round(sceneWidth);
      sceneWidth = width / scale;
      scene.style.width = `${sceneWidth}px`;
      scene.style.transform = `scale(${scale})`;
      root.style.setProperty('--tv-s', String(scale));
      halfFov = Math.atan(sceneWidth / 2 / LENS) / RAD;
      if (resized && model) renderHand(true);
      setView(view);
    }
    new ResizeObserver(layout).observe(root);
    // Browsers scroll even a clipped box to show a focused element; the table must never move.
    root.addEventListener('scroll', (event) => {
      event.target.scrollTop = 0;
      event.target.scrollLeft = 0;
    }, true);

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

  return { create, LIMITS, Pose, MAX_PLAYERS };
})();
