/* global MafiaView */
'use strict';

/**
 * What the table view draws for each game that has one, built from the server's view
 * of the game. Exposed as `window.TableGames`. Each game's function returns the model
 * `TableView.render` takes; see public/js/tableview.js.
 *
 * The context each function gets:
 * - `status`, `lastDraw`: the same lines the normal layout shows
 * - `result`: `{ text, lost }` once the game is over
 * - `host`: `{ isYou, name, canStart, startLabel }`
 * - `act`: the moves, `{ take(index), draw(), goFish(), ask(seat, rank), pick(id), vote(id),
 *   play(), pass() }`
 * - `arrange(cards)`: your hand in the order you chose (value, suit or your own)
 * - `selection`: the cards you've picked to play, `{ has(id), size, toggle(id), clear() }`
 * - `rankPlural(rank)`: "Kings"
 * - `rerender()`: draws the table again after a choice that stays on this device
 */
window.TableGames = (() => {
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  /** Points to whoever's turn it is when they're out of view. */
  function turnEdge(game) {
    const seat = game.result ? null : game.seats.find((s) => s.isTurn && !s.isYou);
    return seat ? { name: seat.name, text: `${seat.name}'s turn` } : null;
  }

  function common(game, ctx) {
    return { status: ctx.status, say: ctx.lastDraw, result: ctx.result, host: ctx.host, log: game.log };
  }

  // ---- Old Maid ----------------------------------------------------------------

  function oldMaid(game, ctx) {
    const target = game.seats.find((seat) => seat.isTarget);
    const took = game.lastDraw?.you === 'took' ? game.lastDraw : null;
    const hand = ctx.arrange(game.hand ?? []);
    return {
      ...common(game, ctx),
      seats: game.seats.map((seat) => {
        let detail = String(seat.cardCount);
        if (seat.isSafe) detail = '✓ safe';
        if (seat.isLoser) detail = '👵 Old Maid';
        return {
          name: seat.name,
          isYou: seat.isYou,
          turn: seat.isTurn && !game.result,
          ring: seat.isLoser ? 'lost' : null,
          highlight: seat.isTarget,
          heldOut: seat.isTarget,
          tag: seat.isTarget ? 'Take a card' : '',
          detail,
          tone: seat.isSafe ? 'good' : '',
          dim: seat.isSafe,
          cards: { count: seat.cardCount, faces: seat.hand },
          onCard: seat.isTarget ? (index) => ctx.act.take(index) : null,
          cardLabel: (index) => `Take card ${index + 1} of ${seat.cardCount} from ${seat.name}`,
        };
      }),
      piles: {
        draw: { count: game.drawPile.count, active: game.canDrawFromPile, onTap: ctx.act.draw },
        discard: game.discardPile,
      },
      hand: {
        cards: hand,
        label: `Your hand · ${hand.length}`,
        fresh: took && { card: took.card, key: JSON.stringify([took, game.drawPile.count, game.discardPile.count]) },
      },
      // The player you take from holds their cards out; your hand makes way for them.
      reach: true,
      edge: target ? { name: target.name, text: `${target.name} · take a card`, strong: true } : turnEdge(game),
    };
  }

  // ---- Go Fish -----------------------------------------------------------------

  /** Who you're about to ask, remembered by name across updates. */
  let askTarget = null;

  function goFish(game, ctx) {
    const targets = game.seats.filter((seat) => seat.isTarget);
    const asking = Boolean(game.isYourTurn && targets.length && game.askableRanks.length);
    if (!targets.some((seat) => seat.name === askTarget)) askTarget = targets[0]?.name ?? null;
    const chosen = asking ? targets.find((seat) => seat.name === askTarget) : null;
    const hand = ctx.arrange(game.hand ?? []);
    const yourBooks = game.seats.find((seat) => seat.isYou)?.books ?? [];
    const bookText = (books) => (books.length ? `${plural(books.length, 'book')}: ${books.join(' ')}` : '');

    return {
      ...common(game, ctx),
      seats: game.seats.map((seat) => {
        const canAsk = asking && seat.isTarget;
        const isChosen = seat === chosen;
        const books = bookText(seat.books);
        return {
          name: seat.name,
          isYou: seat.isYou,
          turn: seat.isTurn && !game.result,
          ring: seat.isWinner ? 'won' : null,
          highlight: isChosen,
          tag: canAsk ? (isChosen ? 'Asking' : 'Ask') : '',
          tagTone: isChosen ? '' : 'soft',
          detail: [seat.isOut ? 'out' : String(seat.cardCount), books].filter(Boolean).join(' · '),
          dim: seat.isOut,
          cards: { count: seat.cardCount },
          onTap: canAsk && !isChosen ? () => {
            askTarget = seat.name;
            ctx.rerender();
          } : null,
          tapLabel: `Ask ${seat.name}`,
        };
      }),
      piles: {
        draw: { count: game.drawPile.count, active: game.canGoFish, onTap: ctx.act.goFish, label: 'Pond', name: 'The pond', verb: 'go fish' },
      },
      hand: {
        cards: hand,
        label: [`Your hand · ${hand.length}`, bookText(yourBooks)].filter(Boolean).join(' · '),
        fresh: game.lastFish && { card: game.lastFish, key: JSON.stringify([game.lastFish, game.drawPile.count]) },
      },
      actions: chosen ? {
        prompt: `Ask ${chosen.name} for…`,
        buttons: game.askableRanks.map((rank) => ({
          label: ctx.rankPlural(rank),
          ariaLabel: `Ask ${chosen.name} for ${ctx.rankPlural(rank)}`,
          onClick: () => ctx.act.ask(chosen.seat, rank),
        })),
      } : null,
      lowerHand: Boolean(chosen),
      edge: chosen ? { name: chosen.name, text: `Ask ${chosen.name}`, strong: true } : turnEdge(game),
    };
  }

  // ---- Pusoy Dos ---------------------------------------------------------------

  function pusoyPrompt({ table, mustInclude }) {
    if (mustInclude) return 'Your lead! Your first play must include this card:';
    if (!table) return 'Your lead! Play anything: a single, pair, three of a kind or five cards.';
    return `Beat ${table.byYou ? 'your' : `${table.by}'s`} ${table.name} with ${plural(table.cards.length, 'card')}, or pass:`;
  }

  function pusoyDos(game, ctx) {
    const hand = ctx.arrange(game.hand ?? []);
    const { table } = game;
    const canAct = Boolean(game.isYourTurn && !game.result);
    const picked = ctx.selection;
    const played = table && `${table.byYou ? 'You' : table.by} played ${table.name === 'single' ? 'a single' : `a ${table.name}`}`;

    const prompt = pusoyPrompt(game);

    const buttons = [{
      label: picked.size ? `Play ${plural(picked.size, 'card')}` : 'Play',
      disabled: picked.size === 0,
      onClick: ctx.act.play,
    }];
    if (game.canPass) buttons.push({ label: 'Pass', onClick: ctx.act.pass });
    if (picked.size) buttons.push({ label: 'Clear', local: true, onClick: () => picked.clear() });

    return {
      ...common(game, ctx),
      seats: game.seats.map((seat) => ({
        name: seat.name,
        isYou: seat.isYou,
        turn: seat.isTurn && !game.result,
        ring: seat.isWinner ? 'won' : null,
        detail: [String(seat.cardCount), seat.hasPassed ? 'passed' : '', seat.isLeader ? 'on the table' : ''].filter(Boolean).join(' · '),
        dim: seat.hasPassed,
        cards: { count: seat.cardCount, faces: seat.hand },
      })),
      piles: { trick: { cards: table?.cards ?? [], label: played ?? (game.result ? '' : 'The table is clear') } },
      hand: {
        cards: hand,
        label: [`Your hand · ${hand.length}`, picked.size ? `${picked.size} picked` : ''].filter(Boolean).join(' · '),
        // Pick cards by tapping them; you can line up a play before your turn comes.
        onCard: game.result ? null : (card) => picked.toggle(card.id),
        isSelected: (card) => picked.has(card.id),
      },
      actions: canAct ? { prompt, cards: game.mustInclude ? [game.mustInclude] : table?.cards ?? [], buttons } : null,
      edge: turnEdge(game),
    };
  }

  // ---- Mafia -------------------------------------------------------------------

  // Short prompts: you choose by tapping someone at the table.
  const NIGHT_PROMPTS = {
    kill: 'Tap who to kill.',
    protect: 'Tap who to protect tonight.',
    investigate: "Tap who to investigate. You'll learn at dawn whether they're Mafia.",
    suspect: 'Tap who you suspect. Everyone picks, so nobody can tell who has a role.',
  };
  const NIGHT_VERBS = { kill: 'Kill', protect: 'Protect', investigate: 'Investigate', suspect: 'Suspect' };

  function mafiaStatus(game) {
    if (game.result || !game.isPlaying || !game.you.isAlive) return MafiaView.statusText(game);
    const stage = MafiaView.stageTitle(game);
    if (game.night) return game.night.pick ? `${stage}: waiting for the others to pick…` : `${stage}: make your pick.`;
    if (game.day.hasVoted) return `${stage}: you voted. ${game.day.votesCast} of ${game.day.voters} votes are in.`;
    return `${stage}: talk it over, then vote.`;
  }

  function mafia(game, ctx) {
    const { night, day, you } = game;
    const voting = Boolean(day?.canVote);
    const choice = night ? night.pick : day?.vote ?? null;
    const choices = new Set(night ? night.choices : voting ? day.choices : []);
    const verb = night ? NIGHT_VERBS[night.action] : 'Vote for';
    const choose = (id) => (night ? ctx.act.pick(id) : ctx.act.vote(id));
    const me = game.seats.find((seat) => seat.isYou);

    const buttons = [];
    if (me?.id && choices.has(me.id)) {
      buttons.push({ label: 'Yourself', pressed: choice === me.id, ariaLabel: `${verb} yourself`, onClick: () => choose(me.id) });
    }
    if (voting) {
      buttons.push({
        label: `Nobody (${day.nobodyVotes})`,
        pressed: day.hasVoted && day.vote === null,
        ariaLabel: `Vote for nobody (${plural(day.nobodyVotes, 'vote')} so far)`,
        onClick: () => choose(null),
      });
    }

    const notes = [];
    if (night?.lastProtected) notes.push(`Not ${night.lastProtected}: you protected them last night.`);
    for (const { name, pick } of night?.team ?? []) notes.push(`${name} picked ${pick ?? 'nobody yet'}`);
    for (const { round, name, isMafia } of game.investigations) {
      notes.push(`Night ${round}: ${name} ${isMafia ? 'is Mafia!' : 'is not Mafia.'}`);
    }

    return {
      ...common(game, ctx),
      status: mafiaStatus(game),
      say: game.headline ?? '',
      seats: game.seats.map((seat) => {
        const chosen = seat.id !== null && seat.id === choice;
        const canChoose = !seat.isYou && seat.id !== null && choices.has(seat.id);
        const detail = [];
        if (seat.hasLeft) detail.push('left');
        else if (!seat.isAlive) detail.push('out');
        if (seat.role) detail.push(MafiaView.roleName(seat.role));
        if (day && seat.isAlive) detail.push(plural(seat.votes, 'vote'));
        return {
          name: seat.name,
          isYou: seat.isYou,
          highlight: chosen,
          tag: chosen ? (night ? 'Your pick' : 'Your vote') : '',
          detail: detail.join(' · '),
          tone: seat.role === 'mafia' ? 'bad' : '',
          dim: !seat.isAlive,
          cards: seat.card ? { faces: [seat.card] } : { count: 1 },
          onTap: canChoose && !chosen ? () => choose(seat.id) : null,
          tapLabel: `${verb} ${seat.name}`,
        };
      }),
      feltTitle: MafiaView.stageTitle(game),
      hand: you ? { cards: [you.card], label: MafiaView.roleLine(game) } : null,
      actions: night || voting ? { prompt: night ? NIGHT_PROMPTS[night.action] : 'Talk it over, then tap who to vote out.', buttons } : null,
      lowerHand: Boolean(night || voting),
      notes,
      night: game.stage === 'night',
    };
  }

  return { 'old-maid': oldMaid, 'go-fish': goFish, 'pusoy-dos': pusoyDos, mafia };
})();
