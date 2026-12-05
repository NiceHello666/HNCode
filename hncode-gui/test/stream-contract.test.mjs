// End-to-end: the stream-json contract the desktop consumes must carry real tool arguments and
// a structured edit diff, and the CLI must run in the workspace it was launched from.
//
// OPT-IN, BECAUSE IT SPENDS REAL MONEY. This is the only test in the suite that runs the model:
// every invocation is a live completion against whatever provider config.toml names. Running it
// once per file per verification pass turned into hundreds of paid turns. Set HNCODE_LIVE_TEST=1
// to run it deliberately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const BIN = path.resolve(import.meta.dirname, '../../bin/hncode');
const LIVE = process.env.HNCODE_LIVE_TEST === '1';

test('stream-json forwards tool args and edit diffs from the real workspace', {
  timeout: 120000,
  skip: LIVE ? false : 'set HNCODE_LIVE_TEST=1 to spend a real completion',
}, () => new Promise((resolve, reject) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-stream-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  const child = spawn(process.execPath, [
    BIN, '-p', 'Use Edit to replace "one" with "two" in a.txt, then reply OK.',
    '--output-format', 'stream-json', '--yolo',
  ], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString('utf8'); });
  child.on('close', () => {
    try {
      const events = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const edit = events.find((e) => e.type === 'tool_use' && e.name === 'Edit');
      assert.ok(edit, 'the agent called Edit');
      assert.ok(edit.args && edit.args.path, 'tool_use carries args');
      assert.match(edit.args.path, /a\.txt$/, 'the tool ran in the workspace');
      const result = events.find((e) => e.type === 'tool_result' && e.name === 'Edit');
      assert.ok(result, 'Edit produced a result');
      assert.ok(result.editDiff, 'tool_result carries an edit diff');
      assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').trim(), 'two');
      resolve();
    } catch (e) {
      reject(e);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}));
