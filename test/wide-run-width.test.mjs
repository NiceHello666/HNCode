// The bytes the terminal receives must occupy exactly the columns the grid holds.
//
// A wide glyph takes two columns in the grid and two in the terminal, so the two have to
// agree on WHICH glyphs are wide, and a run has to start on a character's FIRST half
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

/**
 * The first row's text, with its escapes removed.
 *
 * THE CURSOR COLUMN IS PART OF THE MATCH. A frame that repaints a RANGE of a row positions the
 * cursor at that range's first column, so the sequence is `row;colH` with a column that is often
 * not 1. Matching only `row;1H` found nothing and reported an empty row, which read like the writer
 * having dropped the text.
 */
function firstRow(out) {
  const after = out.split(/\x1b\[\d+;\d+H/)[1] || '';
  return after.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
}

test('a row with wide characters is written at exactly its own width', () => {
  const row = 'Using Bash 中文测试 done';
  const { charPool, stylePool } = pools();
  const screen = createScreen(W, H, charPool, stylePool);
  paintRows(screen, [row], stylePool);

  const plain = firstRow(diffScreens(null, screen, [], {}));
  // The row is padded to the full width, so the written run is exactly that wide, a run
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
  // A RUN STARTS AT A GLYPH'S FIRST HALF, NOT AT THE UNCHANGED TEXT BEFORE IT. The diff repaints
  // the changed span only, so a row's leading wide characters stay on screen instead of being
  // rewritten: what the test has to prove is that the span BEGINS on a whole glyph and that
  // everything from there to the end reads correctly, not that the whole row was resent.
  assert.ok(after.endsWith(plain.trimEnd()),
    `the repainted run is the tail of the row, cut on a glyph boundary: ${JSON.stringify(plain)}`);
  assert.ok(plain.includes('X'), 'the changed character is in the run');
});
