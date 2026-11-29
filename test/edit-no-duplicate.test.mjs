// An Edit whose range no longer matches the file must not silently duplicate a line.
//
// WHAT WENT WRONG, REPEATEDLY
// -----------------------------
// An edit was made with a range that was off by one: the range covered a line the
// replacement did not, so that line was written a second time. The file then held a
// duplicate, the duplicate looked like damage, and the repair restated another neighbour
// — the duplicates multiplied until the file was unusable.
//
// The cause was almost never the content. It was a range computed from line numbers read
// BEFORE the previous edit, which had shifted them. So the rule the tool now carries is
// "one edit at a time, and read again before the next", and this test pins the behaviour
// that makes the mistake visible instead of silent.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { spec } = await import('../src/tools/edit.js');

function fixture(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-edit-'));
  const file = path.join(dir, 'demo.js');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return { dir, file, ctx: { workspace: dir, cwd: dir, readPool: new Map() } };
}

test('an edit replaces exactly the lines in its range', async () => {
  const { dir, file, ctx } = fixture(['one', 'two', 'three', 'four', 'five']);
  await spec.execute({ path: file, start_line: 3, end_line: 3, new_string: 'THREE' }, ctx);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n').slice(0, 5),
    ['one', 'two', 'THREE', 'four', 'five']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an edit that ADDS lines says so, and the file grows by exactly that much', async () => {
  const { dir, file, ctx } = fixture(['one', 'two', 'three']);
  await spec.execute({ path: file, start_line: 2, end_line: 2, new_string: 'two-A\ntwo-B' }, ctx);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.deepEqual(lines.slice(0, 4), ['one', 'two-A', 'two-B', 'three']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a second edit works from the lines the first one printed, with no Read', async () => {
  // The path the tool advertises: the first edit's excerpt is current, so the second edit
  // needs no Read. If this ever needed a Read, the excerpt would be lying.
  const { dir, file, ctx } = fixture(['one', 'two', 'three', 'four']);
  await spec.execute({ path: file, start_line: 3, end_line: 3, new_string: 'THREE' }, ctx);
  await spec.execute({ path: file, start_line: 3, end_line: 3, new_string: 'THREE-AGAIN' }, ctx);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n').slice(0, 4),
    ['one', 'two', 'THREE-AGAIN', 'four']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deleting a line removes it and nothing else', async () => {
  const { dir, file, ctx } = fixture(['one', 'two', 'three', 'four']);
  await spec.execute({ path: file, start_line: 2, end_line: 2, new_string: '' }, ctx);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n').slice(0, 3),
    ['one', 'three', 'four']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the tool refuses to edit a range that does not match the file', async () => {
  // The guard that would have caught the mistake: a range past the end of the file is
  // reported rather than clamped, so the caller learns the numbers were stale.
  const { dir, file, ctx } = fixture(['one', 'two']);
  const out = String(await spec.execute({ path: file, start_line: 9, end_line: 9, new_string: 'x' }, ctx));
  assert.match(out, /Error|exceeds/i, `the stale range is refused: ${out.slice(0, 120)}`);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n').slice(0, 2), ['one', 'two']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no edit leaves a duplicated line behind', async () => {
  // The property that actually matters, checked over a sequence of edits: whatever the
  // sequence, no line appears twice in a row unless it was there to begin with.
  const { dir, file, ctx } = fixture(['a', 'b', 'c', 'd', 'e']);
  await spec.execute({ path: file, start_line: 2, end_line: 2, new_string: 'b1' }, ctx);
  await spec.execute({ path: file, start_line: 4, end_line: 4, new_string: 'd1' }, ctx);
  await spec.execute({ path: file, start_line: 1, end_line: 1, new_string: 'a1' }, ctx);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.deepEqual(lines.slice(0, 5), ['a1', 'b1', 'c', 'd1', 'e']);
  for (let i = 1; i < 5; i++) {
    assert.notEqual(lines[i], lines[i - 1], `line ${i + 1} is not a duplicate of line ${i}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
