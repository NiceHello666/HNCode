// What every system-prompt preset must contain, and what none of them may.
//
// WHY THIS FILE EXISTS
// --------------------
// The presets were weaker than the built-in SYSTEM_PROMPT they replace: loading one to "customise" the
// agent silently dropped the git-safety rule, the search-when-unsure rule, the todo-list rule and the
// verification-order rule. A preset is presented as a starting point, so losing a hard constraint while
// choosing one is the worst possible moment for it — the reader thinks they are picking a style.
//
// Two kinds of assertion here. The first is coverage: a rule that loses work must appear in EVERY family,
// because families differ in packaging, never in what they require. The second is what must NOT appear:
// the inline-reasoning tag in a family that owns its own reasoning channel would ask for the same
// reasoning twice, once through the API field and once as literal text in the answer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { FAMILIES, TASKS, buildPreset } from '../src/prompt-presets.js';

const bodies = FAMILIES.map((f) => ({ id: f.id, text: f.build() }));

/** Does every family body match this pattern? */
function inAllFamilies(re) {
  return bodies.filter((b) => !re.test(b.text)).map((b) => b.id);
}

test('every family forbids reverting changes the agent did not make', () => {
  // The one rule that destroys work rather than merely wasting a turn. It is stated in the singular
  // because the wording differs per family; what has to survive is the requirement itself.
  const missing = inAllFamilies(/did not make/);
  assert.deepEqual(missing, [], `these families lost the git-safety rule: ${missing.join(', ')}`);
});

test('every family says to search when uncertain, not only when asked', () => {
  // The failure this prevents is confident nonsense about an API that moved. The rule used to exist only
  // in the built-in prompt, so loading any preset removed it.
  const missing = inAllFamilies(/uncertain/i);
  assert.deepEqual(missing, [], `these families lost the search rule: ${missing.join(', ')}`);
});

test('every family requires the narrowest check first, then a wider one', () => {
  const missing = inAllFamilies(/narrowest/i);
  assert.deepEqual(missing, [], `these families lost the verification-order rule: ${missing.join(', ')}`);
});

test('every family forbids claiming success without evidence', () => {
  // The rule is worded per family. What matters is that "I ran it" is required before "it works".
  const missing = bodies.filter((b) => !/evidence|run it|Verified|verification/i.test(b.text)).map((b) => b.id);
  assert.deepEqual(missing, [], `these families do not demand evidence: ${missing.join(', ')}`);
});

test('every family says to read before editing', () => {
  const missing = inAllFamilies(/[Rr]ead[^\n]{0,40}before editing|Read before editing/);
  assert.deepEqual(missing, [], `these families lost the read-before-edit rule: ${missing.join(', ')}`);
});

test('every family caps retries at two attempts on one goal', () => {
  // Without a cap the agent varies the same failing call until the turn is gone.
  const missing = inAllFamilies(/2 failed attempts|Two failures/i);
  assert.deepEqual(missing, [], `these families have no retry cap: ${missing.join(', ')}`);
});

test('every family requires a todo list for a multi-step task', () => {
  const missing = bodies.filter((b) => !/todo list/i.test(b.text)).map((b) => b.id);
  assert.deepEqual(missing, [], `these families do not ask for a todo list: ${missing.join(', ')}`);
});

test('only the no-channel fallback names the inline reasoning tag', () => {
  // llm.js scans for this literal to split reasoning out of the content stream. A family whose provider
  // already sends reasoning on its own channel must not be asked to write it into the answer as well.
  const TAG = '<|thinking|>';
  for (const b of bodies) {
    if (b.id === 'universal') {
      assert.ok(b.text.includes(TAG), 'the universal fallback needs the tag: it has no reasoning channel');
    } else {
      assert.ok(!b.text.includes(TAG),
        `${b.id} must not name the inline tag — its provider owns the reasoning channel`);
    }
  }
});

test('the Qwen preset never asks for an OPENING reasoning tag', () => {
  // Qwen3's chat template inserts the opening tag itself; asking for both produces a duplicate.
  const qwen = FAMILIES.find((f) => f.id === 'qwen').build();
  assert.match(qwen, /[Cc]lose your reasoning block/);
  assert.match(qwen, /Do not add an opening reasoning tag/);
});

test('a preset is not shorter than the built-in prompt it replaces', () => {
  // The measurement that started this: 2348 characters against a 2805-character built-in, i.e. choosing a
  // preset dropped rules. Coverage of the individual rules is asserted above; this guards the total.
  for (const b of bodies) {
    assert.ok(b.text.length >= 3000,
      `${b.id} is ${b.text.length} chars — shorter than the built-in prompt it replaces`);
  }
});

test('a preset stays within a cost a whole turn can carry', () => {
  // Every request pays this in input tokens. The ceiling is generous but real: past it the rules start to
  // dilute each other, which is the failure the length limit exists to prevent.
  for (const b of bodies) {
    assert.ok(b.text.length <= 6000, `${b.id} is ${b.text.length} chars — long enough to dilute itself`);
  }
});

test('no family repeats a whole rule verbatim', () => {
  for (const b of bodies) {
    const rules = b.text.split('\n').map((l) => l.trim()).filter((l) => l.length > 40 && !l.startsWith('#'));
    const dupes = rules.filter((l, i) => rules.indexOf(l) !== i);
    assert.deepEqual(dupes, [], `${b.id} repeats: ${dupes[0]}`);
  }
});

test('the review and security tasks keep their filter for what counts as a finding', () => {
  // Those two tasks are the ones whose output is a report, and a report without a filter is a list of
  // style notes. Their rubric is the most valuable part of the file, so losing it must fail loudly.
  const review = TASKS.find((t) => t.id === 'review').append;
  const security = TASKS.find((t) => t.id === 'security').append;
  assert.match(review, /Do NOT report/);
  assert.match(review, /Cite file and line/);
  assert.match(security, /ATTACK PATH/);
  assert.match(security, /Say plainly when a suspected issue is NOT exploitable/);
});

test('a preset is assembled from a family plus an optional task', () => {
  const general = buildPreset('universal', 'general');
  const debug = buildPreset('universal', 'debug');
  assert.ok(general.length > 0);
  assert.ok(debug.length > general.length, 'the task section is appended');
  assert.match(debug, /## This task: debugging/);
  assert.equal(buildPreset('nope', 'general'), '', 'an unknown family yields nothing, not half a prompt');
});
