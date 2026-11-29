'use strict';

/**
 * Where the player is looking at the card table, in degrees: `pitch` below the
 * horizon and `yaw` to the right of straight ahead. Exposed as `window.LookControls`.
 *
 * The phone's motion sensor moves the view when there is one (iPhones ask for
 * permission first). Dragging and the arrow keys work everywhere and add to it.
 * However the phone is held when the view opens, or when the player recenters,
 * counts as looking straight ahead.
 */
window.LookControls = (() => {
  const RAD = Math.PI / 180;
  const DRAG_DEG_PER_PX = 0.11; // per scene pixel
  const DRAG_THRESHOLD_PX = 8;
  const KEY_STEP_DEG = 6;
  // How the phone's tilt maps to the view's. A hand holding a phone wobbles, so the view
  // ignores small wobbles around the resting angle, tilts less than the phone does, and
  // follows the sensor smoothly instead of jumping with every reading.
  const TILT_GAIN = 0.6; // degrees the view tilts per degree the phone tilts
  const TILT_DEADZONE = 2; // degrees either side of the resting angle that don't tilt the view
  const SENSOR_SMOOTHING_S = 0.15; // how quickly the view catches up with the sensor
  const EASE_PER_SECOND = 7;
  const SENSOR_WAIT_MS = 1000;
  // A phone lying flat when the view opens starts out looking at the table, not at the floor.
  const MAX_BASE_PITCH = 60;

  /**
   * @typedef {'waiting'|'on'|'needs-permission'|'off'} MotionState
   * @typedef {{ pitch: number, yaw: number }} View
   * @typedef {{ pitchMin: number, pitchMax: number, yawMax: number }} Limits
   */

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoothstep = (lo, hi, v) => {
    const t = clamp((v - lo) / (hi - lo), 0, 1);
    return t * t * (3 - 2 * t);
  };
  /** Wraps an angle into -180..180. */
  const wrap = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

  /** How far the screen is turned from the phone's natural (portrait) orientation. */
  function screenAngle() {
    const angle = window.screen.orientation?.angle ?? window.orientation ?? 0;
    return ((Number(angle) % 360) + 360) % 360;
  }

  /**
   * Which way the phone's back camera points, from a `deviceorientation` reading.
   * @param {number} alpha
   * @param {number} beta
   * @param {number} gamma
   * @param {number} angle - screen angle from `screenAngle()`
   * @returns {{ pitch: number, heading: number }} degrees below the horizon, and compass
   *   heading (clockwise from north)
   */
  function aim(alpha, beta, gamma, angle) {
    const [a, b, g, t] = [alpha, beta, gamma, angle].map((deg) => deg * RAD);
    const [ca, sa, cb, sb, cg, sg] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(g), Math.sin(g)];
    // Columns of the device-to-earth rotation Rz(alpha)·Rx(beta)·Ry(gamma). Earth axes
    // are east, north and up; device axes are right, up and out of the portrait screen.
    const right = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
    const top = [-sa * cb, ca * cb, sb];
    const out = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
    // The view looks out of the back of the phone, with "up" at the top of the screen as held.
    const forward = out.map((v) => -v);
    const up = right.map((v, i) => Math.sin(t) * v + Math.cos(t) * top[i]);
    // The heading comes from where the camera points, which ignores the phone being turned
    // like a steering wheel. As the phone lies flat that direction fades away, so the top of
    // the screen, which then points the same way, takes over.
    const flat = smoothstep(0.75, 0.97, Math.max(0, -forward[2]));
    const lean = (v, weight) => {
      const length = Math.hypot(v[0], v[1]);
      return length > 1e-6 ? [(v[0] / length) * weight, (v[1] / length) * weight] : [0, 0];
    };
    const [fx, fy] = lean(forward, 1 - flat);
    const [ux, uy] = lean(up, flat);
    return {
      pitch: Math.asin(clamp(-forward[2], -1, 1)) / RAD,
      heading: Math.atan2(fx + ux, fy + uy) / RAD,
    };
  }

  /** How far the view tilts when the phone tilts `deg` from its resting angle. */
  function tiltFrom(deg) {
    return Math.sign(deg) * Math.max(0, Math.abs(deg) - TILT_DEADZONE) * TILT_GAIN;
  }

  /**
   * @param {HTMLElement} surface - element the player drags and focuses to look around
   * @param {object} options
   * @param {Limits} options.limits
   * @param {() => number} [options.sceneScale] - screen pixels per scene pixel, for dragging
   * @param {(view: View) => void} options.onChange - called each frame the view moves
   * @param {(state: MotionState) => void} [options.onMotion]
   */
  function create(surface, { limits, sceneScale = () => 1, onChange, onMotion }) {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sensor = { reading: null, base: null, rebase: true };
    const motion = { pitch: 0, yaw: 0 }; // from the sensor, relative to its base, smoothed
    const offset = { pitch: 0, yaw: 0 }; // from dragging, keys and taps
    const target = { pitch: 0, yaw: 0 }; // where `offset` is easing to
    /** @type {View|null} */
    let view = null;
    /** @type {MotionState} */
    let motionState = 'off';
    let running = false;
    let frameId = 0;
    let lastFrame = 0;
    let waitTimer = 0;
    let drag = null;
    let swallowClick = false;

    const limit = (pitch, yaw) => ({
      pitch: clamp(pitch, limits.pitchMin, limits.pitchMax),
      yaw: clamp(yaw, -limits.yawMax, limits.yawMax),
    });
    const current = () => view ?? limit(motion.pitch + offset.pitch, motion.yaw + offset.yaw);
    const needsPermission = () => typeof window.DeviceOrientationEvent?.requestPermission === 'function';

    function setMotionState(state) {
      if (state === motionState) return;
      motionState = state;
      onMotion?.(state);
    }

    function waitForSensor(fallback) {
      clearTimeout(waitTimer);
      setMotionState('waiting');
      waitTimer = setTimeout(() => {
        if (motionState === 'waiting') setMotionState(fallback);
      }, SENSOR_WAIT_MS);
    }

    function onOrientation(event) {
      const { alpha, beta, gamma } = event;
      if (![alpha, beta, gamma].every(Number.isFinite)) return; // no sensor: some browsers send nulls
      const now = aim(alpha, beta, gamma, screenAngle());
      if (sensor.rebase) {
        sensor.rebase = false;
        sensor.base = { pitch: Math.min(now.pitch, MAX_BASE_PITCH), heading: now.heading };
      }
      const reading = { pitch: tiltFrom(now.pitch - sensor.base.pitch), yaw: wrap(now.heading - sensor.base.heading) };
      if (!sensor.reading || sensor.base !== sensor.reading.base) {
        // A new base would make the view jump; hold it still and let the offset ease it over.
        offset.pitch += motion.pitch - reading.pitch;
        offset.yaw += motion.yaw - reading.yaw;
        Object.assign(motion, { pitch: reading.pitch, yaw: reading.yaw });
      }
      sensor.reading = { ...reading, base: sensor.base };
      setMotionState('on');
    }

    function frame(time) {
      frameId = requestAnimationFrame(frame);
      const dt = lastFrame ? Math.min(0.05, (time - lastFrame) / 1000) : 0;
      lastFrame = time;
      if (sensor.reading) {
        const k = 1 - Math.exp(-dt / SENSOR_SMOOTHING_S);
        motion.pitch += (sensor.reading.pitch - motion.pitch) * k;
        motion.yaw = wrap(motion.yaw + wrap(sensor.reading.yaw - motion.yaw) * k);
      }
      if (!drag?.moved) {
        const k = reduceMotion.matches ? 1 : 1 - Math.exp(-dt * EASE_PER_SECOND);
        offset.pitch += (target.pitch - offset.pitch) * k;
        offset.yaw += (target.yaw - offset.yaw) * k;
      }
      const next = limit(motion.pitch + offset.pitch, motion.yaw + offset.yaw);
      if (!view || Math.abs(next.pitch - view.pitch) > 0.01 || Math.abs(next.yaw - view.yaw) > 0.01) {
        view = next;
        onChange(view);
      }
    }

    // ---- dragging and keys --------------------------------------------------

    surface.addEventListener('pointerdown', (event) => {
      if (!running || drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
      swallowClick = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: current(), moved: false };
    });
    window.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const scale = sceneScale() || 1;
      const dx = (event.clientX - drag.x) / scale;
      const dy = (event.clientY - drag.y) / scale;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        drag.moved = true;
        surface.classList.add('is-dragging');
      }
      // Grab-and-pull, like a photo sphere: drag up to look down, left to look right.
      const want = limit(drag.from.pitch - dy * DRAG_DEG_PER_PX, drag.from.yaw - dx * DRAG_DEG_PER_PX);
      offset.pitch = target.pitch = want.pitch - motion.pitch;
      offset.yaw = target.yaw = want.yaw - motion.yaw;
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      swallowClick = drag.moved;
      drag = null;
      surface.classList.remove('is-dragging');
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    // A drag that ends on a card shouldn't also take it.
    surface.addEventListener('click', (event) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    surface.addEventListener('keydown', (event) => {
      const step = {
        ArrowLeft: [0, -KEY_STEP_DEG],
        ArrowRight: [0, KEY_STEP_DEG],
        ArrowUp: [-KEY_STEP_DEG, 0],
        ArrowDown: [KEY_STEP_DEG, 0],
      }[event.key];
      if (!running || !step || event.target !== surface) return;
      event.preventDefault();
      // Step from where the view is heading, so quick presses add up.
      const goal = limit(motion.pitch + target.pitch, motion.yaw + target.yaw);
      const want = limit(goal.pitch + step[0], goal.yaw + step[1]);
      target.pitch = want.pitch - motion.pitch;
      target.yaw = want.yaw - motion.yaw;
    });

    // ---- api -------------------------------------------------------------------

    /** Starts listening; the view opens looking straight ahead. */
    function start() {
      if (running) return;
      running = true;
      for (const v of [motion, offset, target]) Object.assign(v, { pitch: 0, yaw: 0 });
      Object.assign(sensor, { reading: null, base: null, rebase: true });
      view = null;
      lastFrame = 0;
      window.addEventListener('deviceorientation', onOrientation);
      waitForSensor(needsPermission() ? 'needs-permission' : 'off');
      frameId = requestAnimationFrame(frame);
    }

    function stop() {
      if (!running) return;
      running = false;
      window.removeEventListener('deviceorientation', onOrientation);
      cancelAnimationFrame(frameId);
      clearTimeout(waitTimer);
      drag = null;
      surface.classList.remove('is-dragging');
      setMotionState('off');
    }

    /** Eases back to straight ahead, taking however the phone is held now as the new centre. */
    function recenter() {
      sensor.rebase = true;
      target.pitch = 0;
      target.yaw = 0;
    }

    /**
     * Eases to a pose; leave out `pitch` or `yaw` to keep it.
     * @param {Partial<View>} pose
     */
    function setPose({ pitch, yaw }) {
      if (pitch !== undefined) target.pitch = clamp(pitch, limits.pitchMin, limits.pitchMax) - motion.pitch;
      if (yaw !== undefined) target.yaw = clamp(yaw, -limits.yawMax, limits.yawMax) - motion.yaw;
    }

    /** Asks for the motion sensor (iPhone). Call it straight from a tap. */
    function enableMotion() {
      if (!needsPermission()) return;
      window.DeviceOrientationEvent.requestPermission().then((answer) => {
        if (answer !== 'granted') {
          setMotionState('off');
          return;
        }
        sensor.rebase = true;
        window.removeEventListener('deviceorientation', onOrientation);
        if (running) window.addEventListener('deviceorientation', onOrientation);
        waitForSensor('off');
      }, () => setMotionState('off'));
    }

    return {
      start,
      stop,
      recenter,
      setPose,
      turnTo: (yaw) => setPose({ yaw }),
      enableMotion,
      get view() { return current(); },
      get motionState() { return motionState; },
    };
  }

  return { create, aim, tiltFrom };
})();
