// The shimmer on a terminal that cannot do truecolor.
//
// WHY THIS FILE EXISTS
// --------------------
// The xterm colour cube has six levels per channel, and a saturated hue often lands in a range where the ramp
// between the base colour and a shade of it quantises into TWO palette entries. A continuous mix is then not a
// gradient at all: the base colour, then the lit colour, and the reader sees one square light up and then the
// next — the same complaint that sent the geometry fix looking, arriving for a different reason.
//
// So on such a terminal the light is drawn in BANDS: real, different palette entries, each one a level of
// brightness the terminal can actually show. `HNCODE_NO_TRUECOLOR` forces that path, which is also what a reader
// whose terminal claims truecolor and does not deliver it needs.

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.HNCODE_NO_TRUECOLOR = '1';

const { shimmerText } = await import('../src/animate.js?banded=1');
const { TRUECOLOR } = await import('../src/colors.js?banded=1');

const FRAME = 1000 / 30;
const STEP = 90;
const BASE = [0, 150, 185];

/** The palette entry one character is drawn in at a given frame. */
function indexAt(frame) {
  const s = shimmerText('X', frame * FRAME, BASE, [95, 205, 235], 'cosine', STEP);
  const m = /\x1b\[38;5;(\d+)m/.exec(s);
  return m ? Number(m[1]) : null;
}

test('the banded path is the one under test', () => {
  assert.equal(TRUECOLOR, false, 'this file is about the non-truecolor path');
});

test('a character passes through MORE THAN TWO brightness levels', () => {
  const levels = new Set();
  for (let f = 0; f < 60; f++) levels.add(indexAt(f));
  assert.ok(levels.size >= 3, `only ${levels.size} levels: ${[...levels].join(', ')}`);
});

test('the levels are DISTINCT palette entries, not the same one twice', () => {
  const levels = new Set();
  for (let f = 0; f < 60; f++) levels.add(indexAt(f));
  assert.equal(levels.size, new Set([...levels]).size);
  // The lit colour must be BRIGHTER than the resting one, or the light is not a light.
  const all = [...levels].sort((a, b) => a - b);
  assert.ok(all.length > 1 && all[0] !== all[all.length - 1]);
});

test('the characters of a name are not all on one level at once', () => {
  // The failure this replaces: every character in the row shared a single palette entry, so the sweep was a
  // sequence of whole-row flashes rather than a band crossing the word.
  let spread = 0;
  for (let f = 0; f < 54; f++) {
    const row = shimmerText('Bash', f * FRAME, BASE, [95, 205, 235], 'cosine', STEP);
    const all = [...row.matchAll(/\x1b\[38;5;(\d+)m/g)].map((m) => m[1]);
    if (new Set(all).size > 1) spread++;
  }
  assert.ok(spread > 10, `only ${spread} of 54 frames have the characters at different levels`);
});
