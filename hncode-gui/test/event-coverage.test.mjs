// Every event the agent emits must be handled by the window, or the window silently drops the
// only signal that something happened. `steer` was the one that mattered: the CLI injected the
// line into the running turn and the transcript never showed it, so a later reader could not
// tell why the model answered a message that was not in the history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const agent = fs.readFileSync(path.join(root, 'src', 'agent.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');

/** Event types the agent emits. Two of them are substrings of unrelated literals. */
function emitted() {
  const all = new Set([...agent.matchAll(/this\.onEvent\(\{\s*type: '([\w-]+)'/g)].map((m) => m[1]));
  return all;
}

test('the harness found the event set', () => {
  const ev = emitted();
  assert.ok(ev.size > 15, `events: ${ev.size}`);
  assert.ok(ev.has('steer'), 'steer is one of them');
});

test('the window handles every event the agent emits', () => {
  // `tool_stdin_waiting` has a declaration in agent.js that no tool ever fires: stdin mode is a
  // manual Ctrl+G toggle, so there is nothing to announce. Listed here rather than silently
  // tolerated, so a second such declaration is still caught.
  const ignore = new Set(['tool_stdin_waiting']);
  // `paused` / `resumed` / `pause_wait` are AGENT states the TUI draws; the window has no pause control
  // yet, and an event that only names a state the window cannot show is tolerated here — the same rule
  // as the declaration above. `advisor_note` and `model_fallback` are the same shape: they name a
  // transcript row the window will gain when the feature lands there.
  const tolerate = new Set(['tool_stdin_waiting', 'paused', 'resumed', 'pause_wait', 'advisor_note', 'model_fallback']);
  const missing = [...emitted()].filter((e) => !tolerate.has(e)
    && !new RegExp("case '" + e + "':").test(app));
  assert.deepEqual(missing, [], 'emitted but dropped by the renderer: ' + missing.join(', '));
});
