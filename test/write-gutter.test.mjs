// A streaming Write preview must re-lay out when its line count crosses a digit.
//
// WHAT BROKE
// ----------
// The preview pads its gutter to the width of the TOTAL line count, so `1` and `10` start
// their file text in the same column. Crossing 9 -> 10 therefore changes the SHAPE of every
// row — but not its text. The layout cache keyed on the text, so it declared the message
// unchanged, kept the previous frame's rows, and the narrower gutter stayed on screen under
// the rows now being drawn. What a reader saw was the numbers stepping one column to the
// right while the old ones were still there.
//
// The line count is now part of both keys: the per-message layout key (`streamLines`) and
// the whole-transcript signature (`messageSignature`), which is what decides whether the
// transcript is walked at all.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { renderChatLines, makeState, messageSignature } = await import('../src/tui.js');
const { visualWidth } = await import('../src/term.js');

// A Go file of twenty lines, inline: the fixture must not depend on a path outside the test.
const text = [
  'package main', '', 'import "fmt"', '', 'func main() {',
  '\ta := 1', '\tb := 2', '\tc := 3', '\td := 4', '\te := 5',
  '\tf := 6', '\tg := 7', '\th := 8', '\ti := 9', '\tj := 10',
  '\tk := 11', '\tl := 12',
  '\tfmt.Println(a + b + c + d + e + f + g + h + i + j + k + l)',
  '}',
].join('\n');
const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

const cfg = { model: 'p/a', raw: { models: {}, providers: {} } };

function preview(streamLines) {
  const state = makeState({ cfg, session: { id: 's', workspace: '/w', messages: [] }, opts: {} });
  state.cols = 100;
  state.rows = 60;
  state.menuOpen = false;
  const msg = {
    role: 'tool', toolName: 'Write', pending: true,
    streamContent: text, _streamLineCount: streamLines,
    toolArgs: { path: 'demo.go', content: text },
  };
  state.chat = [msg];
  const rows = renderChatLines(state, 100, { bodyH: 40, scroll: 0 }).map(strip);
  return { msg, rows };
}

/** Where the FILE text begins on a numbered row, in display columns. */
function textColumn(row) {
  const m = /^(↳ | {2,})(\d+) (.)/.exec(row);
  if (!m) return null;
  return visualWidth(m[1]) + visualWidth(m[2]) + 1;
}

test('the signature of a preview moves when its line count crosses a digit', () => {
  // Same text, different count: the layout differs, so the signature must too.
  const a = { role: 'tool', text: '', streamContent: 'x', _streamLineCount: 9 };
  const b = { role: 'tool', text: '', streamContent: 'x', _streamLineCount: 10 };
  assert.notEqual(messageSignature(a), messageSignature(b),
    'a 9-line and a 10-line preview are not the same layout');
});

test('crossing 9 -> 10 re-lays out the preview instead of reusing the old rows', () => {
  const { msg, rows: first } = preview(9);
  // The stream advances: ten lines now, same text prefix.
  msg._streamLineCount = 10;
  const state = makeState({ cfg, session: { id: 's', workspace: '/w', messages: [] }, opts: {} });
  state.cols = 100;
  state.rows = 60;
  state.menuOpen = false;
  state.chat = [msg];
  const second = renderChatLines(state, 100, { bodyH: 40, scroll: 0 }).map(strip);

  const cols = [...new Set(second.map(textColumn).filter((c) => c != null))];
  assert.equal(cols.length, 1, `every row of the new frame agrees on the column: ${cols.join(',')}`);

  // And it is WIDER than the old one: the gutter grew by the extra digit.
  const oldCols = [...new Set(first.map(textColumn).filter((c) => c != null))];
  assert.ok(oldCols.length >= 1, 'the first frame has numbered rows');
  assert.ok(Math.max(...cols) > Math.min(...oldCols),
    `the gutter widened (${Math.min(...oldCols)} -> ${Math.max(...cols)})`);
});
