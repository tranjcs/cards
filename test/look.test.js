'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// public/js/look.js is a browser script that sets window.LookControls; its maths needs no DOM.
const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'look.js'), 'utf8'), context);
const { aim, tiltFrom } = context.window.LookControls;

const RAD = Math.PI / 180;
const LANDSCAPE = 90; // screen turned a quarter anticlockwise

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.01, `${message}: ${actual} ≠ ${expected}`);

/**
 * The deviceorientation reading for a phone held in landscape whose back camera looks
 * `pitch` degrees down towards compass `heading`, twisted `roll` degrees like a steering wheel.
 */
function reading({ heading, pitch, roll = 0 }) {
  const [h, p, r] = [heading, pitch, roll].map((deg) => deg * RAD);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const forward = [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), -Math.sin(p)];
  const up0 = [Math.sin(h) * Math.sin(p), Math.cos(h) * Math.sin(p), Math.cos(p)];
  const right0 = cross(forward, up0);
  const up = up0.map((v, i) => v * Math.cos(r) + right0[i] * Math.sin(r));
  const right = right0.map((v, i) => v * Math.cos(r) - up0[i] * Math.sin(r));
  // In landscape the device's x axis points up the screen and its y axis to the left.
  const column = { x: up, y: right.map((v) => -v), z: forward.map((v) => -v) };
  // Undo R = Rz(alpha)·Rx(beta)·Ry(gamma) (R[row][col] = column[col][row]).
  const beta = Math.asin(column.y[2]);
  const gamma = Math.atan2(-column.x[2], column.z[2]);
  const alpha = Math.atan2(-column.y[0], column.y[1]);
  return [alpha, beta, gamma].map((rad) => rad / RAD);
}

test('a phone held upright in portrait looks at the horizon', () => {
  const { pitch, heading } = aim(0, 90, 0, 0);
  near(pitch, 0, 'pitch');
  near(heading, 0, 'heading');
});

test('pitch and heading follow a phone held sideways', () => {
  for (const pose of [{ heading: 0, pitch: 10 }, { heading: 75, pitch: 35 }, { heading: -120, pitch: 50 }]) {
    const { pitch, heading } = aim(...reading(pose), LANDSCAPE);
    near(pitch, pose.pitch, 'pitch');
    near(heading, pose.heading, 'heading');
  }
});

test('turning left lowers the heading', () => {
  const [alpha, beta, gamma] = reading({ heading: 40, pitch: 30 });
  const turned = aim(alpha + 10, beta, gamma, LANDSCAPE);
  near(turned.heading, 30, 'heading');
});

test('twisting the phone like a steering wheel does not turn the view', () => {
  for (const roll of [-15, -5, 5, 15]) {
    const { pitch, heading } = aim(...reading({ heading: 30, pitch: 40, roll }), LANDSCAPE);
    near(pitch, 40, `pitch with ${roll}° of twist`);
    near(heading, 30, `heading with ${roll}° of twist`);
  }
});

test('the heading stays put as the phone is laid flat', () => {
  for (const pitch of [60, 75, 85, 89.9]) {
    near(aim(...reading({ heading: 30, pitch }), LANDSCAPE).heading, 30, `heading at ${pitch}° down`);
  }
});

test('small wobbles do not tilt the view, and larger tilts are scaled down', () => {
  near(tiltFrom(0), 0, 'resting');
  near(tiltFrom(1.5), 0, 'wobbling down 1.5°');
  near(tiltFrom(-2), 0, 'wobbling up 2°');
  near(tiltFrom(12), 6, 'tilting down 12°');
  near(tiltFrom(-12), -6, 'tilting up 12°');
});
