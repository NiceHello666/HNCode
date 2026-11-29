// Inline markdown must survive a line break.
//
// WHAT BROKE
// ----------
// The renderer wrapped the SOURCE text first and parsed the inline markdown afterwards. A
// marker that straddled the break — `**bold**` split across two lines — then matched no
// pattern, so the asterisks were printed exactly as they were written. The reader saw a
// literal `**` in the middle of a sentence.
//
// It was most visible on a table cell and on a long line in a narrow terminal: the line
// broke exactly where the emphasis was, and the emphasis was lost.
//
// The fix is the ORDER: render the inline markdown first, then wrap the RENDERED text, so
// the wrap measures what the terminal shows and never cuts a marker in half.

import test from 'node:test';
import assert from 'node:assert/strict';

const { renderMdText } = await import('../src/markdown.js');
const { wrapStyled } = await import('../src/text.js');

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

const LONG = 'The Chrome Root Store is not reading self-signed certs injected into the Windows trusted root store';

test('a bold marker survives a line break', () => {
  // Narrow enough that the line has to break somewhere inside the emphasised run.
  const rows = renderMdText(`**${LONG}**`, 40, '\x1b[37m', '\x1b[36m');
  const text = rows.map(strip).join('\n');
  assert.ok(!text.includes('**'), `no literal asterisks: ${text.slice(0, 120)}`);
  assert.ok(rows.some((r) => /\x1b\[1m/.test(String(r))), 'the run is bold');
  assert.ok(text.includes('Chrome Root Store'), 'the words are all there');
});

test('the same holds for a line that starts with a pipe', () => {
  // This is the shape the bug was reported in: a table-ish line whose single cell holds
  // the whole sentence.
  const rows = renderMdText(`| **${LONG}**`, 40, '\x1b[37m', '\x1b[36m');
  const text = rows.map(strip).join('\n');
  assert.ok(!text.includes('**'), `no literal asterisks: ${text.slice(0, 120)}`);
  assert.ok(rows.some((r) => /\x1b\[1m/.test(String(r))), 'the run is bold');
});

test('a table cell renders its bold and keeps the column aligned', () => {
  const rows = renderMdText('| a | b |\n|---|---|\n| **bold cell** | plain |', 40, '\x1b[37m', '\x1b[36m');
  const text = rows.map(strip).join('\n');
  assert.ok(!text.includes('**'), 'no literal asterisks in the cell');
  assert.ok(text.includes('bold cell'), 'the words are there');
  // Every row of the table is the same width, or the borders do not line up.
  const widths = new Set(rows.map((r) => strip(r).length));
  assert.equal(widths.size, 1, `the rows share a width: ${[...widths].join(', ')}`);
});

test('wrapStyled measures the rendered width and does not cut an escape sequence', () => {
  const styled = '\x1b[1mbold text\x1b[0m plain';
  const lines = wrapStyled(styled, 20);
  for (const line of lines) {
    // Every escape sequence in the output is complete.
    assert.equal((String(line).match(/\x1b\[[0-9;]*m/g) || []).length % 2, 0,
      `the escapes are paired: ${JSON.stringify(line)}`);
  }
  assert.ok(lines.join(' ').includes('bold text'), 'the words survive');
});
