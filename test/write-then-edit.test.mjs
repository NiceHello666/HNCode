// Write registers a snapshot, and the Edit that follows it is accepted without a Read.
//
// WHY THIS FILE EXISTS
// --------------------
// Write now returns the file it wrote and records a read-pool snapshot, so the model does not have to Read a file
// it just produced. Edit checks that snapshot for staleness — it compares its own hash of the file against the one
// recorded. The first version of this used a different digest (sha256 hex) than the Read tool (FNV-1a, base36), so
// every snapshot written here looked like a DIFFERENT file and the follow-up edit was refused as stale against
// content it had itself just written. That is a failure mode which only shows up when the two are used in sequence,
// which is exactly what a coding agent does.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spec as writeSpec } from '../src/tools/write.js';
import { spec as editSpec } from '../src/tools/edit.js';
import { hashStr } from '../src/tools/read.js';

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-we-'));
  return { dir, ctx: { cwd: dir, workspace: dir, readPool: new Map() } };
}

test('the snapshot uses the SAME digest Read records', async () => {
  const { dir, ctx } = workspace();
  await writeSpec.execute({ path: 'a.js', content: 'one\ntwo\n' }, ctx);
  const snap = ctx.readPool.get(path.join(dir, 'a.js'));
  assert.equal(snap.fileHash, hashStr('one\ntwo\n'), 'Edit compares against this exact function');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an Edit straight after a Write is accepted, with no Read in between', async () => {
  const { dir, ctx } = workspace();
  await writeSpec.execute({ path: 'b.js', content: 'const a = 1;\nconst b = 2;\n' }, ctx);
  const out = await editSpec.execute({ path: 'b.js', old_string: 'const b = 2;', new_string: 'const b = 42;' }, ctx);
  assert.ok(!/^(Error|Edit rejected)/i.test(String(out)), 'the edit landed instead of being refused as stale:\n' + out);
  assert.equal(fs.readFileSync(path.join(dir, 'b.js'), 'utf8'), 'const a = 1;\nconst b = 42;\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Write over a file invalidates the OLD snapshot', async () => {
  // Two writes in a row: the second replaces the file, so the snapshot from the first must not survive as if the
  // content were unchanged.
  const { dir, ctx } = workspace();
  await writeSpec.execute({ path: 'c.js', content: 'first\n' }, ctx);
  const first = ctx.readPool.get(path.join(dir, 'c.js')).fileHash;
  await writeSpec.execute({ path: 'c.js', content: 'second\n' }, ctx);
  const second = ctx.readPool.get(path.join(dir, 'c.js')).fileHash;
  assert.notEqual(first, second, 'the snapshot follows the file');
  fs.rmSync(dir, { recursive: true, force: true });
});
