// The travelling light has to look like a light PASSING OVER, not a square lighting up.
//
// WHY THIS FILE EXISTS
// --------------------
// On a four-character tool name the light's shoulder, the part of the band where a character is neither lit nor
// dark, was 0.75 characters wide, narrower than the distance between two characters. A neighbour of the character
// being lit therefore never sat in the shoulder at all: it was either fully lit or fully dark, and the sweep read as
// one square lighting up and then the next. That is the one-character-after-another sweep a reader described.
//
// The fix is geometric, and this pins it: the core is a third of the band, the fade is the rest, and a neighbour is
// always somewhere in the middle of its own rise rather than waiting for its turn.

import test from 'node:test';
import assert from 'node:assert/strict';
import { lightAt } from '../src/animate.js';

const FRAME = 1000 / 30;
const STEP = 90;   // TOOL_STEP_MS

/** Every character's brightness across one crossing. */
function trace(n, frames = 60) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let f = 0; f < frames; f++) row.push(lightAt(f * FRAME, i, n, 'cosine', STEP));
    out.push(row);
  }
  return out;
}

test('a character arrives over many frames, not three', () => {
  const [c0] = trace(4);
  // The frames it takes to cross from "barely lit" to "fully lit".
  const lit = c0.map((v) => v > 0.05);
  const first = lit.indexOf(true);
  const full = c0.findIndex((v) => v >= 0.99);
  assert.ok(full > first + 4, `the rise takes ${full - first} frames — a square lighting up is three`);
});

test('a neighbour is already rising while the first is still lit', () => {
  const [c0, c1] = trace(4);
  // The frame at which the SECOND character starts to be visibly lit.
  const c1Starts = c1.findIndex((v) => v > 0.02);
  // The frame at which the FIRST is fully lit.
  const c0Full = c0.findIndex((v) => v >= 0.99);
  assert.ok(c1Starts < c0Full,
    `the neighbour begins at frame ${c1Starts} and the first is only full at ${c0Full} — that is a queue, not a sweep`);
});

test('two characters are lit at the same time for a good part of the crossing', () => {
  const [c0, c1, c2, c3] = trace(4);
  let frames = 0;
  for (let f = 0; f < c0.length; f++) {
    const lit = [c0, c1, c2, c3].filter((r) => r[f] > 0.05).length;
    if (lit > 1) frames++;
  }
  assert.ok(frames > c0.length / 3,
    `only ${frames} of ${c0.length} frames have more than one character lit`);
});

test('the shoulder is wider than the distance between two characters', () => {
  // The geometry, stated directly: at the moment the first character is at half brightness, the second must be
  // measurably above nothing rather than at zero.
  const [c0, c1] = trace(4);
  const half = c0.findIndex((v) => v >= 0.5);
  assert.ok(half >= 0);
  assert.ok(c1[half] > 0.01, `the neighbour is at ${c1[half]} while the first is at half`);
});

test('a longer name is lit the same way — the shape does not depend on the length', () => {
  for (const n of [3, 4, 8, 16]) {
    const [a, b] = trace(n);
    const bStarts = b.findIndex((v) => v > 0.02);
    const aFull = a.findIndex((v) => v >= 0.99);
    assert.ok(bStarts < aFull, `a ${n}-character name does not overlap its neighbour`);
  }
});
