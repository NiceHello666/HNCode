// The bytes the terminal receives must occupy exactly the columns the grid holds.
//
// A wide glyph takes two columns in the grid and two in the terminal, so the two have to
// agree on WHICH glyphs are wide — and a run has to start on a character's FIRST half
// rather than on the spacer beside it.
import test from 'node:test';
import assert from 'node:assert/strict';

const { createScreen, pools } = await import('../src/screen.js');
const { paintRows } = await import('../src/screen-paint.js');
const { diffScreens } = await import('../src/screen-diff.js');
const { charWidth, setAmbiguousWide, visualWidth } = await import('../src/term.js');

setAmbiguousWide(true);

const W = 40;
const H = 1;

/** The visible width of a string, ignoring the escape sequences in it. */
function writtenWidth(text) {
  const plain = String(text)
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  let w = 0;
  for (const ch of plain) w += charWidth(ch);
  return w;
}

/** The first row of a painted frame, with its escapes removed. */
function firstRow(out) {
  const after = out.split(/\x1b\[\d+;1H/)[1] || '';
  return after.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
}

test('a row with wide characters is written at exactly its own width', () => {
  const row = 'Using Bash 中文测试 done';
  const { charPool, stylePool } = pools();
  const screen = createScreen(W, H, charPool, stylePool);
  paintRows(screen, [row], stylePool);

  const plain = firstRow(diffScreens(null, screen, [], {}));
  // The row is padded to the full width, so the written run is exactly that wide — a run
  // narrower than the row would leave the previous frame's characters showing.
  assert.equal(writtenWidth(plain), W,
    `the written run fills the row: ${writtenWidth(plain)} vs ${W}`);
  assert.equal(plain.trimEnd(), row, 'the row reads exactly as it was composed');
});

test('a run that starts in the second half of a wide character still lands right', () => {
  // The case that produced `BBash`: the changed range began on the spacer beside a wide
  // glyph, and the writer emitted the following character into the middle of it.
  const before = '中文中文中文';
  const after = '中文X中文中文';
  // ONE pool pair for both frames: the diff compares style IDs, and two pools would give
  // the same text two different IDs and make every cell look changed.
  const { charPool, stylePool } = pools();
  const a = createScreen(W, H, charPool, stylePool);
  const b = createScreen(W, H, charPool, stylePool);
  paintRows(a, [before], stylePool);
  paintRows(b, [after], stylePool);

  // The changed cell is the wide character's second half.
  let spacerCol = -1;
  for (let x = 0; x < W; x++) {
    if (b.isSpacer(x, 0)) { spacerCol = x; break; }
  }
  assert.ok(spacerCol > 0, 'the row holds a wide character');

  const plain = firstRow(diffScreens(a, b, [], {}));
  // The run has to start at the wide character's first half, so the glyph is written whole
  // and the text comes out as the row reads.
  assert.equal(plain.trimEnd(), after,
    `the run carries the row's text: ${JSON.stringify(plain)}`);
});
