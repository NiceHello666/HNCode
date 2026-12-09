// What a tool result draws, and what it must not draw.
//
// WHY THIS FILE EXISTS
// --------------------
// A Write now answers with the file it wrote, and Edit with the region it changed. Neither belongs under the tool
// line: the Write row already streamed that content, and an Edit's diff already shows the change in place. The
// renderer has to draw NOTHING for a successful call of either — an empty body used to leave a dangling `↳ ` in the
// transcript, which reads as a card that failed to render.
//
// A FAILURE is the opposite case: the text is the reason the call did not land, and it is the only place the reason
// appears, so it must be drawn.

import test from 'node:test';
import assert from 'node:assert/strict';
import { toolResultRows } from '../src/rows-tool-result.js';

const rows = (m) => toolResultRows(m, 80, false);
// The Read path syntax-colours its lines, so the assertion is about the TEXT, not the escape codes.
const plain = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const text = (rs) => plain(rs.map((r) => r.text).join('\n'));

test('a successful Write draws no body', async () => {
  // The content was on the tool row while it streamed; drawing it again here is the same lines twice.
  const rs = rows({ role: 'tool_result', text: '', toolName: 'Write', failed: false });
  assert.equal(rs.length, 0, 'nothing at all, not an empty `↳`');
});

test('a failed Edit draws its reason', async () => {
  const rs = rows({ role: 'tool_result', text: 'Error: old_string not found in a.js.', toolName: 'Edit', failed: true });
  assert.equal(rs.length, 1);
  assert.match(text(rs), /old_string not found/);
});

test('a silent Bash keeps its one empty row', async () => {
  // Only Bash has a result area big enough for the reader to expect a blank line where the output would be.
  const rs = rows({ role: 'tool_result', text: '', toolName: 'Bash', failed: false });
  assert.equal(rs.length, 1);
});

test('a Read result is drawn', async () => {
  const rs = rows({ role: 'tool_result', text: '1\tconst a = 1;', toolName: 'Read', readPath: 'a.js', failed: false });
  assert.ok(rs.length >= 1);
  assert.match(text(rs), /const a = 1/);
});
