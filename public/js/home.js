/* global Cards, CardView */
'use strict';

/** Home page: pick a game and open a room, or join one with a code. */
(() => {
  const { prefs, tidyName, parseRoomCode } = Cards;
  const $ = (id) => document.getElementById(id);
  const ui = {
    name: $('name'),
    joinForm: $('join-form'),
    code: $('code'),
    join: $('join'),
    joinError: $('join-error'),
    createError: $('create-error'),
  };

  ui.name.value = prefs.getName() ?? '';
  const saveName = () => {
    ui.name.value = tidyName(ui.name.value);
    prefs.setName(ui.name.value);
  };
  ui.name.addEventListener('change', saveName);

  // Card art: data-fan="Q:hearts Q:spades" -> face-up cards.
  for (const fan of document.querySelectorAll('[data-fan]')) {
    fan.replaceChildren(...fan.dataset.fan.split(' ').map((spec) => {
      const [rank, suit] = spec.split(':');
      return CardView.face({ rank, suit });
    }));
  }

  /** Fetches JSON; network failures and non-JSON bodies become `{ ok: false }`. */
  async function api(path, options) {
    try {
      const res = await fetch(path, options);
      const body = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, body };
    } catch {
      return { ok: false, status: 0, body: {} };
    }
  }

  function setBusy(button, busy) {
    button.disabled = busy;
    button.setAttribute('aria-busy', String(busy));
  }

  const OFFLINE = "Couldn't reach the server. Check your connection and try again.";

  for (const button of document.querySelectorAll('[data-create]')) {
    button.addEventListener('click', async () => {
      saveName();
      ui.createError.textContent = '';
      setBusy(button, true);
      const { ok, status, body } = await api('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game: button.dataset.create }),
      });
      if (ok) {
        window.location.assign(`/room/${body.code}`);
        return;
      }
      ui.createError.textContent = status === 0 ? OFFLINE : (body.message ?? "Couldn't open a room. Try again.");
      setBusy(button, false);
    });
  }

  ui.code.addEventListener('input', () => { ui.joinError.textContent = ''; });

  ui.joinForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = parseRoomCode(ui.code.value);
    if (!code) {
      ui.joinError.textContent = 'Room codes are 6 letters and numbers, like 6A8FMA.';
      ui.code.focus();
      return;
    }
    saveName();
    ui.code.value = code;
    setBusy(ui.join, true);
    const { ok, status } = await api(`/api/rooms/${code}`);
    if (ok) {
      window.location.assign(`/room/${code}`);
      return;
    }
    if (status === 404) ui.joinError.textContent = `No open room has the code ${code}. Check it and try again.`;
    else ui.joinError.textContent = status === 0 ? OFFLINE : 'Something went wrong. Try again.';
    setBusy(ui.join, false);
    ui.code.focus();
  });

  // Coming back with the browser's Back button can restore a disabled button.
  window.addEventListener('pageshow', () => {
    for (const button of document.querySelectorAll('[data-create], #join')) setBusy(button, false);
  });
})();
