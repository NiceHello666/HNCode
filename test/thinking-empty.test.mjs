// An empty reasoning block: drawn, as one honest row.
//
// Why this matters: a thinking block is finalised when a tool call starts, and the
// next `think` event opens a NEW block. That new block can be empty — the model
// emitted a think event with no text, or the protocol sent a delta frame with none.
// Three things must hold:
//
//   * a FINISHED empty block draws `(no data)` — hiding it made the turn look as if it
//     never reasoned at all, which is a different fact from "reasoned and said nothing";
//   * a LIVE empty block keeps its spinner, because "thinking, nothing yet" is what is
//     actually happening;
//   * the block stays in `state.chat`, so a later `think` event APPENDS to it and its
//     content appears in full.
//
// The third is the one a naive "delete empty blocks" fix would break, so it is
// asserted directly.

import test from 'node:test';
import assert from 'node:assert/strict';
import { composeFrame, makeState, makeThinkingLineForTest } from '../src/tui.js';

const cfg = () => ({ model: 'p/m', raw: { providers: {}, models: { 'p/m': {} } }, maxContextTokens: 100000 });
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const at = (n) => new Date(2026, 0, 1, 0, 0, n);

test('an empty finished block renders the no-data row', () => {
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  const msg = { role: 'thinking', text: '', pending: false };
  const rows = makeThinkingLineForTest(state, msg);
  assert.equal(rows.length, 1, 'exactly one row');
  assert.match(plain(rows[0].text), /no data/);
  assert.match(rows[0].ind, /●/, 'the marker is on the row');
});

test('a whitespace-only block renders the no-data row too', () => {
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  for (const text of ['\n', '   ', '\n\n\n', ' \n ']) {
    const rows = makeThinkingLineForTest(state, { role: 'thinking', text, pending: false });
    assert.equal(rows.length, 1, `text ${JSON.stringify(text)}`);
    assert.match(plain(rows[0].text), /no data/);
  }
});

test('a PENDING empty block keeps its spinner', () => {
  // "Thinking, nothing yet" is a real state and the reader is watching it happen.
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  const rows = makeThinkingLineForTest(state, { role: 'thinking', text: '', pending: true });
  assert.equal(rows.length, 1);
  assert.match(plain(rows[0].text), /thinking/);
});

test('a block with content renders exactly as before', () => {
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  const rows = makeThinkingLineForTest(state, { role: 'thinking', text: 'a real thought', pending: false });
  assert.ok(rows.length >= 1);
  assert.match(plain(rows[0].text), /a real thought/);
  assert.match(rows[0].ind, /●/, 'the marker is on the first line');
});

test('the empty block STAYS in the transcript, so later text can land in it', () => {
  // The state-preservation contract. Dropping the message would mean the next `think`
  // opens a second block and the transcript gains a spurious empty entry — and the
  // row cache keys on the message, so removing one mid-stream would invalidate the
  // layout of everything after it.
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  state.chat = [
    { role: 'user', text: 'hi' },
    { role: 'thinking', text: '', pending: true },
  ];
  const before = state.chat.length;
  composeFrame(state, 60, 20);
  assert.equal(state.chat.length, before, 'the render pass did not remove the block');
  assert.equal(state.chat[1].role, 'thinking');

  // Now it receives text, as the next `think` event would give it.
  state.chat[1].text = 'now there is something to say';
  const frame = composeFrame(state, 60, 20);
  const shown = frame.lines.map(plain).join('\n');
  assert.match(shown, /now there is something to say/, 'the block appears once it has content');
});

test('an empty finished block takes one row in the frame', () => {
  // One row is what the reader is owed: the turn reasoned, and produced nothing. The
  // scroll maths has to reserve that row, or the viewport drifts.
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  state.tip = '';
  state.chat = [{ role: 'user', text: 'hi' }];
  const withNone = composeFrame(state, 60, 24).lines.map(plain).join('\n');
  state.chat.push({ role: 'thinking', text: '', pending: false });
  const withEmpty = composeFrame(state, 60, 24).lines.map(plain).join('\n');
  assert.notEqual(withEmpty, withNone, 'the empty block is reported');
  assert.match(withEmpty, /no data/);
});

test('a tool boundary leaves the empty block visible without losing it', () => {
  // The sequence the user described: think, call a tool (which finalises the block),
  // then think again with nothing to say. The second block keeps its spinner while live,
  // and it must still be the block a THIRD think event appends to.
  const state = makeState({ cfg: cfg(), session: { messages: [] }, opts: {} });
  state.tip = '';
  state.chat = [
    { role: 'user', text: 'do it' },
    { role: 'thinking', text: 'first I should look', pending: false },   // finalised by the tool
    { role: 'tool', toolName: 'Read', text: 'file contents', pending: false },
    { role: 'thinking', text: '', pending: true },                       // the empty one
  ];
  const frame = composeFrame(state, 64, 24);
  const shown = frame.lines.map(plain).join('\n');
  assert.match(shown, /first I should look/, 'the earlier reasoning is still shown');
  assert.match(shown, /thinking/, 'the live empty block shows its spinner');
  // It is still the last message, which is what `appendThinking` appends to.
  assert.equal(state.chat.at(-1).role, 'thinking');
  assert.equal(state.chat.at(-1).pending, true);
});
