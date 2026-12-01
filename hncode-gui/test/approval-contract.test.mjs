// End-to-end: the desktop's approval dialog must receive the real tool name and arguments, so
// the person can see exactly what is being approved before answering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const BIN = path.resolve(import.meta.dirname, '../../bin/hncode');

test('approval request carries the tool arguments', { timeout: 120000 }, () => new Promise((resolve, reject) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-approval-'));
  const child = spawn(process.execPath, [
    BIN, '-p', 'Write hello to a.txt using the Write tool.',
    '--output-format', 'stream-json', '--approval',
  ], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  let seen = null;
  let buffer = '';
  child.stdout.on('data', (d) => {
    buffer += d.toString('utf8');
    for (const line of buffer.split('\n').slice(0, -1)) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type === 'approval-request' && !seen) {
        seen = e;
        child.stdin.write(JSON.stringify({ id: e.id, approved: true }) + '\n');
      }
    }
    buffer = buffer.split('\n').pop();
  });
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 60000);
  child.on('close', () => {
    clearTimeout(timer);
    try {
      assert.ok(seen, 'CLI emitted an approval request');
      assert.equal(seen.name, 'Write');
      assert.ok(seen.args && seen.args.path, 'approval carries the tool arguments');
      resolve();
    } catch (e) { reject(e); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}));
