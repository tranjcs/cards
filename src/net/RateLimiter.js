'use strict';

/**
 * Token bucket: allows bursts of up to `capacity` events, refilled at `perSecond`.
 * One per socket, so a single client can't flood the server.
 */
class RateLimiter {
  /**
   * @param {object} options
   * @param {number} options.capacity - largest burst
   * @param {number} options.perSecond - sustained rate
   * @param {() => number} [options.now] - clock in ms, injectable for tests
   */
  constructor({ capacity, perSecond, now = Date.now }) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.now = now;
    this.tokens = capacity;
    this.updatedAt = now();
  }

  /** @returns {boolean} whether the event is allowed (and consumes a token if so) */
  tryConsume() {
    const now = this.now();
    const refill = ((now - this.updatedAt) / 1000) * this.perSecond;
    this.tokens = Math.min(this.capacity, this.tokens + refill);
    this.updatedAt = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Whether the bucket has refilled completely, i.e. the limiter has no memory worth keeping. */
  get isFull() {
    const refill = ((this.now() - this.updatedAt) / 1000) * this.perSecond;
    return this.tokens + refill >= this.capacity;
  }
}

/**
 * One RateLimiter per key (an IP address, say). Limiters that have refilled completely
 * are forgotten once there are many keys, so the map can't grow without bound.
 */
class KeyedRateLimiter {
  /**
   * @param {object} options - as for RateLimiter, plus:
   * @param {number} [options.pruneAbove] - start forgetting idle keys past this many
   */
  constructor({ pruneAbove = 1000, ...options }) {
    this.options = options;
    this.pruneAbove = pruneAbove;
    /** @type {Map<string, RateLimiter>} */
    this.limiters = new Map();
  }

  /** @param {string} key */
  tryConsume(key) {
    let limiter = this.limiters.get(key);
    if (!limiter) {
      if (this.limiters.size >= this.pruneAbove) this.prune();
      limiter = new RateLimiter(this.options);
      this.limiters.set(key, limiter);
    }
    return limiter.tryConsume();
  }

  /** Forgets keys whose limiter has refilled. */
  prune() {
    for (const [key, limiter] of this.limiters) {
      if (limiter.isFull) this.limiters.delete(key);
    }
  }
}

module.exports = { RateLimiter, KeyedRateLimiter };
