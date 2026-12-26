import test from 'node:test';
import assert from 'node:assert/strict';
import { KillRing } from '../src/kill-ring.js';
import { UndoStack } from '../src/undo-stack.js';

test('kill ring: separate kills make separate entries', () => {
  const kr = new KillRing();
  kr.push('one');
  kr.push('two');
  assert.equal(kr.yank(), 'two');
  assert.equal(kr.yankPop(), 'one');
});

test('kill ring: consecutive kills accumulate into one entry', () => {
  const kr = new KillRing();
  kr.push('foo');
  kr.push('bar', { accumulate: true });
  assert.equal(kr.yank(), 'foobar');
});

test('kill ring: yank cycles older entries and wraps', () => {
  const kr = new KillRing();
  kr.push('a');
  kr.push('b');
  kr.push('c');
  assert.equal(kr.yank(), 'c');
  assert.equal(kr.yankPop(), 'b');
  assert.equal(kr.yankPop(), 'a');
  assert.equal(kr.yankPop(), 'c');   // wraps
});

test('kill ring: fresh kill resets the yank cycle', () => {
  const kr = new KillRing();
  kr.push('a');
  kr.push('b');
  kr.yank();
  kr.yankPop();
  kr.push('fresh');
  assert.equal(kr.yank(), 'fresh');
  assert.equal(kr.yankPop(), 'b');   // cycle resumes over the old ring
});

test('undo stack: pop restores the pre-edit snapshot', () => {
  const us = new UndoStack();
  us.push({ input: 'before', caret: 3 });
  const snap = us.pop();
  assert.deepEqual(snap, { input: 'before', caret: 3 });
  assert.equal(us.length, 0);
});

test('undo stack: snapshots are detached clones', () => {
  const us = new UndoStack();
  const st = { input: 'x', meta: { sel: [1, 2] } };
  us.push(st);
  st.input = 'mutated';
  st.meta.sel[0] = 99;
  const snap = us.pop();
  assert.equal(snap.input, 'x');
  assert.deepEqual(snap.meta.sel, [1, 2]);
});

test('undo stack: respects the limit', () => {
  const us = new UndoStack(2);
  us.push({ n: 1 });
  us.push({ n: 2 });
  us.push({ n: 3 });
  assert.equal(us.length, 2);
  assert.equal(us.pop().n, 3);
  assert.equal(us.pop().n, 2);
});
