'use strict';

const express = require('express');
const { ActionError } = require('./errors');
const { KeyedRateLimiter } = require('./net/RateLimiter');
const { clientAddress, isSameOrigin } = require('./net/requests');

// Bursts of 5 new rooms, then one every 12 seconds, per IP address.
const CREATE_ROOM_LIMIT = Object.freeze({ capacity: 5, perSecond: 1 / 12 });

/** HTTP status for each ActionError code the API can raise. */
const STATUS = Object.freeze({
  'unknown-game': 400,
  'too-many-rooms': 503,
});

/** Sends `{ error, message }`, the API's error shape. */
function fail(res, status, error, message) {
  res.status(status).json({ error, message });
}

/**
 * JSON API under /api:
 *   POST /api/rooms        { game } -> 201 room summary   Opens a room; its creator joins next.
 *   GET  /api/rooms/:code           -> 200 room summary   Checks a code before joining.
 *
 * @param {object} options
 * @param {import('./room/RoomRegistry').RoomRegistry} options.rooms
 * @param {number} [options.trustedProxyHops]
 * @param {{ capacity: number, perSecond: number }} [options.createRoomLimit]
 * @returns {express.Router}
 */
function createApi({ rooms, trustedProxyHops = 0, createRoomLimit = CREATE_ROOM_LIMIT }) {
  const router = express.Router();
  const createLimiter = new KeyedRateLimiter(createRoomLimit);
  router.use(express.json({ limit: '1kb' }));

  router.post('/rooms', (req, res) => {
    // A form or script on another website could otherwise open rooms as its visitors.
    if (!isSameOrigin(req)) return fail(res, 403, 'cross-origin', 'Requests from other websites are not allowed.');
    if (!createLimiter.tryConsume(clientAddress(req, trustedProxyHops))) {
      return fail(res, 429, 'rate-limited', "You've opened a lot of rooms. Wait a minute and try again.");
    }
    const room = rooms.create(req.body?.game);
    return res.status(201).json(room.summary());
  });

  router.get('/rooms/:code', (req, res) => {
    const room = rooms.get(req.params.code);
    if (!room) return fail(res, 404, 'no-room', 'No open room has that code.');
    return res.json(room.summary());
  });

  router.use((req, res) => fail(res, 404, 'not-found', 'Not found.'));

  // Express recognises error handlers by their four parameters.
  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    if (error instanceof ActionError) return fail(res, STATUS[error.code] ?? 400, error.code, error.message);
    // Malformed or oversized JSON bodies from express.json().
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
      return fail(res, error.status, 'bad-request', 'Bad request.');
    }
    console.error('API error:', error);
    return fail(res, 500, 'internal', 'Something went wrong.');
  });

  return router;
}

module.exports = { createApi, CREATE_ROOM_LIMIT };
