// The rail pages by index, so two listings of the same directory must return the same order —
// including among sessions that share a timestamp, which is common enough to matter.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listSessions } from '../src/session.js';

function writeSession(dir, id, updatedAt) {
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({
    id, title: id, createdAt: updatedAt, updatedAt,
    messages: [{ role: 'user', content: 'x' }],
  }), 'utf8');
}

test('sessions that share a timestamp keep a stable order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-order-'));
  const stamp = 1_700_000_000_000;
  // Five records on the same millisecond, which is what a batch import looks like.
  for (const id of ['e', 'a', 'c', 'b', 'd']) writeSession(dir, id, stamp);

  const first = listSessions(dir).map((s) => s.id);
  const second = listSessions(dir).map((s) => s.id);
  assert.deepEqual(first, second, 'two listings agree');
  assert.equal(first.length, 5, 'all five are listed');
  // The tie-break is the id, so the order is not the directory's.
  assert.deepEqual(first, ['a', 'b', 'c', 'd', 'e'], 'ties are broken by id');
  fs.rmSync(dir, { recursive: true, force: true });
});
