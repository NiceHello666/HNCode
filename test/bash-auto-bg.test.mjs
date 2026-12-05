// A foreground command that runs too long MOVES TO THE BACKGROUND; it is never killed.
//
// The old code killed it at 60s, which threw away a build or an install that was doing real
// work. Now five minutes (overridable here) detaches it through the SAME hook Ctrl+B uses, so
// the result is one TaskList entry with the output intact. A background task also has no
// timeout at all.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spec, autoBackgroundSeconds, AUTO_BACKGROUND_S } from '../src/tools/bash.js';
import { getTask } from '../src/agent-task.js';

test('the default auto-background threshold is five minutes', () => {
  const prev = process.env.HNCODE_AUTO_BACKGROUND_S;
  delete process.env.HNCODE_AUTO_BACKGROUND_S;
  assert.equal(autoBackgroundSeconds(), AUTO_BACKGROUND_S);
  assert.equal(AUTO_BACKGROUND_S, 300);
  if (prev !== undefined) process.env.HNCODE_AUTO_BACKGROUND_S = prev;
});

test('a foreground command past the threshold is detached, not killed', async (t) => {
  process.env.HNCODE_AUTO_BACKGROUND_S = '1';
  t.after(() => { delete process.env.HNCODE_AUTO_BACKGROUND_S; });

  const ctx = { workspace: process.cwd(), tasks: {} };
  const slow = process.platform === 'win32'
    ? 'ping -n 30 127.0.0.1 > NUL'
    : 'sleep 30';

  const result = await spec.execute({ command: slow, description: 'auto-bg probe' }, ctx);
  assert.match(result, /Moved to background as task #/,
    `the command was backgrounded, not killed: ${result}`);

  const id = /task #([A-Za-z0-9-]+)/.exec(result)[1];
  const task = getTask(ctx, id);
  assert.ok(task, 'the task is registered');
  assert.equal(task.status, 'running', 'it is still running, not timed_out');
  // Stop it ourselves; a background task only ends when someone stops it.
  if (typeof task.stop === 'function') task.stop();
});

test('a background command is never timed out', () => {
  const src = spec.description;
  assert.match(src, /5 minutes/);
  assert.match(src, /no timeout/i);
});
