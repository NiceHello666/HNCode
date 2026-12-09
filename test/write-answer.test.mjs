// What Write answers with, and what it leaves behind for the next Edit.
//
// WHY THIS FILE EXISTS
// --------------------
// The answer used to be one sentence — "Wrote a.txt." — which told the model what it had asked for and nothing about
// what the file says. Every follow-up edit therefore began with a Read of the same file: a round trip whose only
// purpose was to learn something the write already knew. Edit already returns its region this way; Write now does
// the same and registers the snapshot, so the "no second Read" path is real for it too.
//
// The three properties that matter, each of which was wrong in an earlier shape:
//   1. the answer is the FILE, numbered the way Read numbers it
//   2. a long file is capped in the ANSWER but registered WHOLE, so an edit anywhere is still authorised
//   3. the answer is never EMPTY — some providers reject a tool message with no content at all

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spec } from '../src/tools/write.js';

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-write-'));
  return { dir, ctx: { cwd: dir, workspace: dir, readPool: new Map() } };
}

test('the answer is the file it wrote, numbered', async () => {
  const { dir, ctx } = workspace();
  const out = await spec.execute({ path: 'a.js', content: 'one\ntwo\nthree\n' }, ctx);
  assert.match(out, /^1\tone$/m);
  assert.match(out, /^2\ttwo$/m);
  assert.match(out, /^3\tthree$/m);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the snapshot is registered, so a follow-up edit needs no Read', async () => {
  const { dir, ctx } = workspace();
  await spec.execute({ path: 'b.js', content: 'alpha\nbeta\n' }, ctx);
  const snap = ctx.readPool.get(path.join(dir, 'b.js'));
  assert.ok(snap, 'the read pool has an entry for the file');
  assert.equal(snap.lines, 2);
  assert.ok(snap.fileHash, 'and a hash for the staleness check');
  assert.ok(snap.regions.length, 'and the region that was shown');
  assert.equal(snap.regions[0].start, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a long file is capped in the answer and whole in the snapshot', async () => {
  const { dir, ctx } = workspace();
  const big = Array.from({ length: 200 }, (_, i) => 'x' + i).join('\n') + '\n';
  const out = await spec.execute({ path: 'c.js', content: big }, ctx);
  const lines = out.split('\n');
  assert.equal(lines.length, 61, 'sixty lines plus the note about the rest');
  assert.match(lines[60], /more line\(s\)/);
  assert.equal(ctx.readPool.get(path.join(dir, 'c.js')).lines, 200, 'the snapshot covers all of it');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an empty file still answers something', async () => {
  // A provider rejects a tool message with no content, and a model that reads nothing back cannot tell a
  // successful write from a call that was dropped.
  const { dir, ctx } = workspace();
  const out = await spec.execute({ path: 'd.js', content: '' }, ctx);
  assert.ok(out.length > 0, 'the answer is not empty');
  assert.equal(fs.readFileSync(path.join(dir, 'd.js'), 'utf8'), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('append mode registers the file as it now stands', async () => {
  const { dir, ctx } = workspace();
  await spec.execute({ path: 'e.js', content: 'first\n' }, ctx);
  const out = await spec.execute({ path: 'e.js', content: 'second\n', mode: 'append' }, ctx);
  assert.match(out, /^1\tfirst$/m);
  assert.match(out, /^2\tsecond$/m);
  assert.equal(ctx.readPool.get(path.join(dir, 'e.js')).lines, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});
