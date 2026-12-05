// The Working row says WHAT it is doing with COLOUR, not only with words.
//
// WHAT THIS PINS
// --------------
// A running compaction is the one moment the session is doing something expensive, and the
// row used to keep the Working orange and only change its words — so it looked identical
// to ordinary work. Blue separates it, and it is the same blue the context bar uses for
// the segments a compaction is about to rewrite.
//
// THE SWITCH IS INTERPOLATED, not swapped: an instant jump from orange to blue reads as a
// state change on a row that is otherwise animating. The fade runs over COMPACT_FADE_MS in
// both directions, so starting AND ending a compaction are smooth.

import test from 'node:test';
import assert from 'node:assert/strict';

const { composeFrame, makeState, setUiLang } = await import('../src/tui.js');
const { setTheme } = await import('../src/colors.js');

setUiLang('en');
setTheme('dark');

const cfg = { model: 'p/a', raw: { models: {}, providers: {} } };

function workingRow(mutate) {
  const state = makeState({ cfg, session: { id: 's', workspace: '/w', messages: [] }, opts: {} });
  state.cols = 90;
  state.rows = 20;
  state.chat = [];
  state.menuOpen = false;
  state.running = true;
  state.turnStart = Date.now() - 5000;
  state.spin = 40;
  state.workMsg = 'Working...';
  mutate(state);
  const frame = composeFrame(state, 90, 20);
  for (const line of frame.lines) {
    const plain = String(line).replace(/\x1b\[[0-9;]*m/g, '');
    if (!/Working|Compacting/.test(plain)) continue;
    const m = /38;2;(\d+);(\d+);(\d+)/.exec(String(line));
    return { plain, rgb: m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null };
  }
  return null;
}

const ORANGE = [255, 140, 0];
const BLUE = [90, 124, 255];

test('a working row is orange', () => {
  const row = workingRow((s) => { s.compacting = false; });
  assert.ok(row, 'the row is drawn');
  assert.deepEqual(row.rgb, ORANGE, `working is orange: ${JSON.stringify(row.rgb)}`);
});

test('a compacting row settles on blue', () => {
  const row = workingRow((s) => { s.compacting = true; s.compactingSince = Date.now() - 2000; });
  assert.ok(row, 'the row is drawn');
  assert.match(row.plain, /Compacting/, 'the words say what is happening');
  assert.deepEqual(row.rgb, BLUE, `compacting is blue: ${JSON.stringify(row.rgb)}`);
});

test('the change is INTERPOLATED, not swapped', () => {
  // One frame in: still orange. Halfway: neither. Settled: blue. A jump would fail the
  // middle sample.
  const start = workingRow((s) => { s.compacting = true; s.compactingSince = Date.now(); });
  const mid = workingRow((s) => { s.compacting = true; s.compactingSince = Date.now() - 300; });
  assert.deepEqual(start.rgb, ORANGE, 'the first frame has not moved yet');
  assert.notDeepEqual(mid.rgb, ORANGE, 'halfway through, the colour has moved');
  assert.notDeepEqual(mid.rgb, BLUE, 'halfway through, it has not arrived either');
  // A blend of orange and blue: the red channel is between the two.
  assert.ok(mid.rgb[0] < ORANGE[0] && mid.rgb[0] > BLUE[0],
    `the red channel is between orange and blue: ${mid.rgb[0]}`);
});

test('the return to orange fades too, rather than snapping', () => {
  // Compaction just ended: the stamp is still fresh, so the colour is on its way back.
  const row = workingRow((s) => {
    s.compacting = false;
    s.compactingSince = Date.now() - 300;
  });
  assert.ok(row.rgb[0] > BLUE[0] && row.rgb[0] < ORANGE[0],
    `on the way back the red channel is between blue and orange: ${row.rgb[0]}`);
});

test('a compaction is not painted as a stalled model', () => {
  // THE STALL WARNING IS FOR A MODEL THAT WENT QUIET. A manual /compact runs its summariser
  // as a separate one-shot request, so `lastTokenAt` is never stamped and the row looked
  // stalled for the whole round trip — the spinner glyph turned the warning red while the
  // one thing that was actually happening was working normally.
  const row = workingRow((s) => {
    s.compacting = true;
    s.compactingSince = Date.now() - 5000;
    s.lastTokenAt = Date.now() - 20000;   // no output for twenty seconds
    s.hasActiveTools = false;
  });
  assert.deepEqual(row.rgb, BLUE, `the glyph stays on the compaction blue: ${JSON.stringify(row.rgb)}`);
  assert.match(row.plain, /Compacting/, 'and the words say what is happening');
});

test('a quiet WORKING turn still turns the glyph toward the warning colour', () => {
  // The other half of the rule: silencing the warning for a compaction must not silence it
  // for the case it was written for.
  const row = workingRow((s) => {
    s.compacting = false;
    s.lastTokenAt = Date.now() - 20000;
    s.hasActiveTools = false;
  });
  assert.ok(row.rgb[0] > 200, `the glyph moved toward red: ${JSON.stringify(row.rgb)}`);
});
