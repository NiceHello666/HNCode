// Which transcript events survive an undo, tested on its own.
//
// WHY THIS FILE EXISTS
// --------------------
// `undo` cuts the message list back to just before the chosen prompt and filters the transcript and shell history
// to match. The filter was `Number(ev.anchor) < cutAt`, and `Number(undefined)` is NaN: every comparison against
// NaN is false, so an event that carried no anchor at all was DROPPED — a rewind quietly erased parts of the
// transcript that had nothing to do with the turns being removed. An event with no position cannot be shown to
// belong to those turns, so it is kept.

import test from 'node:test';
import assert from 'node:assert/strict';
import { eventBeforeCut } from '../src/serve.js';

test('an event before the cut is kept', () => {
  assert.equal(eventBeforeCut({ anchor: 3 }, 10), true);
});

test('an event at or after the cut is dropped', () => {
  assert.equal(eventBeforeCut({ anchor: 10 }, 10), false);
  assert.equal(eventBeforeCut({ anchor: 11 }, 10), false);
});

test('an event with no anchor is KEPT, not silently dropped', () => {
  // The bug: NaN comparisons are false, so these vanished.
  assert.equal(eventBeforeCut({}, 10), true);
  assert.equal(eventBeforeCut({ anchor: undefined }, 10), true);
  assert.equal(eventBeforeCut({ anchor: null }, 10), true);
  assert.equal(eventBeforeCut(null, 10), true);
});

test('a non-numeric anchor is treated as no anchor', () => {
  assert.equal(eventBeforeCut({ anchor: 'abc' }, 10), true);
});

test('a numeric string anchor still compares', () => {
  assert.equal(eventBeforeCut({ anchor: '3' }, 10), true);
  assert.equal(eventBeforeCut({ anchor: '12' }, 10), false);
});
