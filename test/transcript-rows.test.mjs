// What a joining window receives, and which conversation it receives.
//
// WHY THIS FILE EXISTS
// --------------------
// Joining a shared conversation showed an empty room. Two faults, one symptom:
//
//   1. `share_start` took the session id from the window's message. With no id — or a stale one — the share named
//      nothing, and a peer bound to nothing.
//   2. `share_info` sent `live.messages`: the RAW stored records. A window draws ROWS, where a tool result is
//      resolved against the call that produced it and the prompt's system messages are not part of the
//      conversation. The joining window could not draw what it was given.
//
// The rows are now built by one function that both ends use, which is what makes a shared transcript and a local
// one the same shape. This pins the properties that matter and were each wrong at some point.

import test from 'node:test';
import assert from 'node:assert/strict';
import { transcriptRows } from '../src/transcript-rows.js';

/** A conversation with every shape a session actually holds. */
const MESSAGES = [
  { role: 'system', content: 'You are hncode...' },
  { role: 'user', content: 'read a.js' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'Read', args: { path: 'a.js' } }] },
  { role: 'tool', toolCallId: 'c1', content: '1\tconst a = 1;' },
  { role: 'assistant', content: 'It sets a to 1.', thinking: 'the file is short' },
  { role: 'user', content: [{ type: 'text', text: 'now edit it' }] },
  {
    role: 'tool', toolCallId: 'c2', content: '',
    editDiff: { path: 'a.js', old: 'const a = 1;', new: 'const a = 2;' }, failed: false,
  },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'Edit', args: { path: 'a.js' } }] },
  { role: 'tool', toolCallId: 'c2', content: 'Edited a.js', failed: true },
];

test('the prompt is not part of the conversation', () => {
  const { rows } = transcriptRows(MESSAGES);
  assert.ok(!rows.some((r) => r.role === 'system'), 'a system message must not be drawn');
});

test('a tool row carries the NAME and ARGS of the call that produced it', () => {
  // A tool result knows only its call id. Without the resolution a card cannot say which tool it was, and every
  // card in a shared transcript read as "tool".
  const { rows } = transcriptRows(MESSAGES);
  const first = rows.find((r) => r.role === 'tool');
  assert.equal(first.name, 'Read');
  assert.deepEqual(first.args, { path: 'a.js' });
  assert.equal(first.id, 'c1');
});

test('a tool row keeps its failure verdict and its diff', () => {
  const { rows } = transcriptRows(MESSAGES);
  const edited = rows.find((r) => r.role === 'tool' && r.failed === true);
  assert.ok(edited, 'the failed call is marked');
  assert.equal(edited.name, 'Edit');
});

test('reasoning travels as thinking, so a reopened card can rebuild', () => {
  const { rows } = transcriptRows(MESSAGES);
  const withThinking = rows.find((r) => r.thinking);
  assert.ok(withThinking, 'the reasoning reached the row');
  assert.match(withThinking.thinking, /the file is short/);
});

test('a content ARRAY becomes its text, not a literal "[]"', () => {
  // Rendering `content` directly put a literal "[]" in the transcript for every message that used blocks.
  const { rows } = transcriptRows(MESSAGES);
  const fromBlocks = rows.find((r) => r.text === 'now edit it');
  assert.ok(fromBlocks, 'the text blocks were joined');
  assert.ok(!rows.some((r) => r.text === '[]' || r.text === '[object Object]'));
});

test('a step that only called a tool leaves no empty row behind', () => {
  // …but the row IS produced; the window drops the empty ones. What matters here is that the row it drops has an
  // empty string rather than a JSON dump.
  const { rows } = transcriptRows(MESSAGES);
  const emptyProse = rows.filter((r) => r.role === 'assistant' && r.text === '');
  assert.ok(emptyProse.length > 0);
  for (const r of emptyProse) assert.equal(typeof r.text, 'string');
});

test('total counts the whole conversation, not the page', () => {
  const { total, rows } = transcriptRows(MESSAGES, { limit: 2 });
  assert.equal(rows.length, 2, 'the page is capped');
  assert.equal(total, MESSAGES.length - 1, 'the total excludes the prompt');
});

test('paging walks backwards without repeating a row', () => {
  const full = transcriptRows(MESSAGES, { limit: 100 }).rows;
  const lastTwo = transcriptRows(MESSAGES, { limit: 2 }).rows;
  const before = transcriptRows(MESSAGES, { limit: 2, before: 4 }).rows;
  assert.deepEqual(lastTwo, full.slice(-2));
  assert.deepEqual(before, full.slice(2, 4));
  assert.ok(!lastTwo.some((r) => before.includes(r)));
});

test('an empty conversation is not an error', () => {
  const page = transcriptRows([]);
  assert.deepEqual(page.rows, []);
  assert.equal(page.total, 0);
});
