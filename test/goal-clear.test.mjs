// The Goal tool's clear, and the loop's response to a failed turn.
//
// TWO DEADLOCKS, BOTH REAL
// ------------------------
// 1. `clear` against a user-set goal refused outright, while the continuation prompt told the model to call it
//    when the work was done. The model reported honestly, stopped, and the loop restarted it — for ever. The
//    tool now stands the loop DOWN (paused) without erasing the user's words.
// 2. A failed turn paused the goal, so after fixing the cause (no credit, dead endpoint) the reader had to run
//    /goal resume before the work they had already asked for would continue. The goal now stays active and only
//    that turn declines to restart.

import test from 'node:test';
import assert from 'node:assert/strict';
import { installGoalStore, getGoal, getGoalOwner } from '../src/tools/goal.js';

// The store is module-level singletons, so each test installs its own.
function store({ goal = '', owner = 'user', paused = false } = {}) {
  const s = { goal, owner, paused };
  return s;
}

test('the real tool: clear on a user goal pauses and keeps the words', async () => {
  const s = store({ goal: 'ship the export panel', owner: 'user' });
  const mod = await import('../src/tools/goal.js');
  mod.installGoalStore({
    get: () => s.goal,
    set: (g, who) => { s.goal = String(g || ''); s.owner = who; s.paused = false; },
    owner: () => s.owner,
    pause: () => { s.paused = true; },
  });
  const out = mod.spec.execute({ action: 'clear' });
  assert.match(out, /Not cleared/i, 'the answer says the goal was not erased');
  assert.equal(s.goal, 'ship the export panel', 'the user\'s words survive');
  assert.equal(s.paused, true, 'the loop is paused, so the turn does not restart');
});

test('clear on an agent goal still erases it', async () => {
  const s = store({ goal: 'finish the refactor', owner: 'agent' });
  const mod = await import('../src/tools/goal.js');
  mod.installGoalStore({
    get: () => s.goal,
    set: (g, who) => { s.goal = String(g || ''); s.owner = who; s.paused = false; },
    owner: () => s.owner,
    pause: () => { s.paused = true; },
  });
  const out = mod.spec.execute({ action: 'clear' });
  assert.match(out, /Goal cleared/i);
  assert.equal(s.goal, '');
});

test('a failed turn does not pause the goal', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/tui.js', import.meta.url), 'utf8');
  // The failure branch: it says the goal is still active and does NOT set goalPaused.
  const at = src.indexOf('[goal] not restarted: the turn failed');
  assert.ok(at > 0, 'the failure notice exists');
  const block = src.slice(at, at + 400);
  assert.match(block, /still active/, 'the notice says the goal stays active');
  assert.ok(!/state\.goalPaused = true/.test(block),
    'the failure must not pause the goal — the reader should not need /goal resume');
});

test('the continuation prompt matches what clear can actually do', async () => {
  // The prompt tells the model to call clear when done; the tool must be able to answer that without a deadlock.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/tools/goal.js', import.meta.url), 'utf8');
  assert.match(src, /writeGoalPause\(\)/, 'clear on a user goal pauses the loop');
  assert.match(src, /The loop has been paused/, 'and says so, so the model does not try again');
});
