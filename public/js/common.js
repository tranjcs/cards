'use strict';

/**
 * Helpers shared by the home and room pages. Exposed as `window.Cards`.
 */
window.Cards = (() => {
  const NAME_KEY = 'cards:name';
  const MAX_NAME_LENGTH = 16;
  // Keep in sync with src/room/roomCode.js.
  const CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  /** Storage can throw in private windows or with site data blocked; the site works without it. */
  function attempt(fn, fallback) {
    try { return fn(); } catch { return fallback; }
  }

  /** The name this browser plays under. null until the player has been asked once. */
  const prefs = {
    getName() { return attempt(() => localStorage.getItem(NAME_KEY), null); },
    setName(name) { attempt(() => localStorage.setItem(NAME_KEY, name)); },
  };

  /** Collapses spaces and trims; the server does the real cleaning. */
  function tidyName(value) {
    return [...String(value ?? '').replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME_LENGTH).join('').trim();
  }

  /**
   * Reads a room code from what someone typed or pasted: a code, or an invite link.
   * @returns {string|null} the code in upper case, or null
   */
  function parseRoomCode(input) {
    const text = String(input ?? '').trim();
    const fromLink = /\/room\/([^/?#\s]+)/i.exec(text);
    const code = (fromLink ? fromLink[1] : text).replace(/[\s-]/g, '').toUpperCase();
    return CODE_PATTERN.test(code) ? code : null;
  }

  /** Creates an element with a class and optional text. */
  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** An icon from the page's SVG sprite (`<symbol id="i-NAME">`). */
  function icon(name, className = 'n-icon') {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  }

  return { prefs, tidyName, parseRoomCode, make, icon, MAX_NAME_LENGTH };
})();
