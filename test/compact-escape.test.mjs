// Esc must stop a manual /compact.
//
// WHAT BROKE
// ----------
// `/compact` sets `state.running` while it summarises, but it has NO agent — the summariser
// is its own one-shot LLM request. Two escape branches exist for a running state, and the
// earlier one required `state.agent`:
//
//   if (t.key === 'escape' && state.running && state.agent && …)   <- skipped, no agent
//
// so the later branch took it:
//
//   if (t.key === 'escape' && state.running && …) { if (state.agent) interrupt(); return; }
//
// Inside that branch `state.agent` was null, nothing was interrupted, and it returned
// having done NOTHING. Esc was dead for the whole summariser round trip — the operation a
// user most wants to stop, since it can take a minute on a long history.
//
// The fix: that branch also aborts the summariser and sets the flag the /compact handler
// checks before it trims. Both must be present, or Esc either does nothing or drops
// history with nothing to replace it.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/tui.js', import.meta.url), 'utf8');

// The branch that catches Esc while `state.running` and no overlay is open.
const branchAt = src.indexOf("if (t.key === 'escape' && state.running && !state.menuOpen && !state.picker && !state.form");
assert.ok(branchAt > 0, 'the escape branch exists');
// Slice to the branch's own closing brace, not a fixed number of characters: the block
// carries a long comment and a fixed slice cut it off before the code that matters.
let depth = 0;
let end = branchAt;
for (let i = branchAt; i < src.length; i++) {
  if (src[i] === '{') depth++;
  else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
}
const branch = src.slice(branchAt, end + 1);
assert.ok(branch.includes('_compactLlm'), 'the slice reached the abort code');

test('that branch aborts the manual compaction summariser', () => {
  assert.match(branch, /state\._compactLlm/, 'the branch reaches the summariser');
  assert.match(branch, /state\._compactAborted = true/, 'it flags the abort');
  assert.match(branch, /_compactLlm\.abort\(\)/, 'it actually aborts the request');
});

test('the /compact handler checks the flag before it trims', () => {
  const handlerAt = src.indexOf("case 'compact': {");
  assert.ok(handlerAt > 0, 'the /compact handler exists');
  const handler = src.slice(handlerAt, handlerAt + 8000);
  assert.match(handler, /if \(state\._compactAborted\) \{/, 'the flag is checked');
  // The check must come BEFORE the trim, or the history is dropped anyway.
  const checkAt = handler.indexOf('_compactAborted');
  const trimAt = handler.indexOf('session.messages = [summaryMsg, ...kept]');
  assert.ok(checkAt > 0 && trimAt > 0, 'both steps are present');
  assert.ok(checkAt < trimAt, 'the abort is checked BEFORE the history is replaced');
});

test('the abort path clears the running state, so the next turn works', () => {
  const at = src.indexOf('if (state._compactAborted) {');
  const path = src.slice(at, at + 600);
  assert.match(path, /state\.compacting = false/, 'the Working row stops saying Compacting');
  assert.match(path, /state\.running = false/, 'the session is idle again');
});
