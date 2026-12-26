import test from 'node:test';
import assert from 'node:assert/strict';
import { PasteBurst } from '../src/paste-burst.js';

const now = (ms) => ms;

test('normal typing below interval is not a paste', () => {
  const pb = new PasteBurst();
  assert.equal(pb.onChar(now(0)), 'hold');
  assert.equal(pb.onChar(now(100)), 'hold');   // slow second char: no burst
  pb.clearWindow();
  assert.equal(pb.flushIfDue(now(160)), null);
});

test('fast chars begin a burst', () => {
  const pb = new PasteBurst();
  assert.equal(pb.onChar(now(0)), 'hold');
  assert.equal(pb.onChar(now(4)), 'append');   // second fast char: begin from pending
  assert.equal(pb.onChar(now(8)), 'append');
});

test('enter inside suppress window is a paste newline', () => {
  const pb = new PasteBurst();
  pb.onChar(now(0));
  pb.onChar(now(4));       // burst active
  assert.equal(pb.appendControl('\n', now(6)), true);
  assert.equal(pb.newlineIsPaste(now(7)), true);
  assert.equal(pb.newlineIsPaste(now(500)), false);
});

test('flush emits one pasted string then resets', () => {
  const pb = new PasteBurst();
  pb.onChar(now(0));
  pb.onChar(now(4));
  pb.appendControl('a', now(6));
  pb.appendControl('\n', now(8));
  const r = pb.flushIfDue(now(200));
  assert.ok(r && r.pasted && r.pasted.length >= 2, 'buffer emitted as one paste');
  assert.equal(pb.active, false);
  assert.equal(pb.flushIfDue(now(300)), null);
});

test('held char releases when no burst follows', () => {
  const pb = new PasteBurst();
  assert.equal(pb.onChar(now(0)), 'hold');
  const r = pb.flushIfDue(now(20));
  assert.ok(r, 'held slot released');
  assert.equal(pb.pendingFirst, null);
});
