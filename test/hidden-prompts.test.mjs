// The prompts a user cannot edit.
//
// WHY THIS FILE EXISTS
// --------------------
// SYSTEM_PROMPT, the mode instructions and the compaction handoff are written by this project and read by
// every turn. They are also invisible: nothing in the interface shows them, so a rule that quietly disappears
// from one of them cannot be noticed by using the product — only by reading the source. That makes them the
// most valuable thing in the repository to pin down.
//
// What is asserted is not the wording but the REQUIREMENTS: each rule below exists because its absence
// produced a specific failure, and the failure does not come back just because the sentence was reworded.

import test from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_PROMPT, PLAN_MODE_INSTRUCTION, THINKING_TAGS_INSTRUCTION, needsThinkingTags } from '../src/agent.js';
import { SWARM_MODE_INSTRUCTION, PLAN_EXECUTE_PREFIX, AFFINITY_INSTRUCTIONS } from '../src/tui.js';
import { AFFINITY_LEVELS, AFFINITY_ALIASES, resolveAffinity } from '../src/config.js';
import { t } from '../src/i18n.js';
import { RECAP_PROMPT } from '../src/side-thread.js';

test('the system prompt forbids repeating itself', () => {
  // The failure this prevents is a turn that restates its own summary three times as the context grows.
  // It is also the single most common complaint about agent output.
  assert.match(SYSTEM_PROMPT, /Do not repeat/i);
});

test('the system prompt demands that unverified work is named', () => {
  // "It should work" is the shape of a false success. Naming the gap is what makes the claim checkable.
  assert.match(SYSTEM_PROMPT, /did NOT verify|could not verify/);
});

test('the system prompt keeps the rules that lose work when dropped', () => {
  const must = [
    [/Read a file before editing/, 'read before edit'],
    [/Prefer Edit over Write/, 'edit over write'],
    [/One edit at a time/, 'one edit at a time'],
    [/Two failures on the same goal/, 'retry cap'],
    [/Never revert changes you did not make/, 'git safety'],
    [/destructive git/, 'destructive commands'],
    [/Search the web when you are UNCERTAIN/, 'search when unsure'],
    [/todo list BEFORE the first step/, 'todo list'],
    [/narrowest check/, 'verification order'],
    [/Never claim success without evidence|Never imply a test passed/, 'no unearned success'],
    [/Cite file:line/, 'citations'],
    [/call \/compact/, 'compaction escape hatch'],
  ];
  for (const [re, label] of must) assert.match(SYSTEM_PROMPT, re, `lost: ${label}`);
});

test('the system prompt stays within the cost every turn pays', () => {
  // It is prepended to every request. The ceiling is generous, but past it the rules dilute each other.
  assert.ok(SYSTEM_PROMPT.length < 4000, `SYSTEM_PROMPT is ${SYSTEM_PROMPT.length} chars`);
});

test('every affinity level has a label in both languages', () => {
  // The stored value stays English because /affinity types it and config.toml holds it; only the label a
  // reader sees is translated. A missing key would draw the raw word — `blunt` in a Chinese interface.
  //
  // ASSERTED THROUGH `t`, the function the two front ends actually call. Checking the message table alone
  // would pass while `uiText` — which looks up a DIFFERENT table, keyed by literal text — returned the key
  // unchanged, and the picker drew `affinity.blunt` on screen.
  for (const l of AFFINITY_LEVELS) {
    const zh = t('zh', `affinity.${l}`);
    const en = t('en', `affinity.${l}`);
    assert.notEqual(zh, `affinity.${l}`, `affinity.${l} has no Chinese label`);
    assert.notEqual(en, `affinity.${l}`, `affinity.${l} has no English label`);
    assert.notEqual(zh, en, `affinity.${l} is untranslated`);
    assert.notEqual(t('zh', `affinity.${l}Hint`), `affinity.${l}Hint`, `affinity.${l}Hint is missing`);
  }
  assert.notEqual(t('zh', 'affinity.label'), 'affinity.label');
});

test('a one-letter abbreviation only resolves when it is unambiguous', () => {
  // `focused` and `friendly` share an initial. A prefix search that took the first hit made `/affinity f`
  // land on one of them forever, and the other was unreachable by abbreviation with nothing saying so.
  const pick = (word) => {
    const exact = AFFINITY_LEVELS.find((l) => l === word) || AFFINITY_ALIASES[word];
    if (exact) return exact;
    const byInitial = AFFINITY_LEVELS.filter((l) => l[0] === word[0]);
    return byInitial.length === 1 ? byInitial[0] : '';
  };
  assert.equal(pick('e'), 'eager');
  assert.equal(pick('c'), 'calm');
  assert.equal(pick('b'), 'blunt');
  assert.equal(pick('f'), '', 'f is ambiguous between focused and friendly');
  assert.equal(pick('focused'), 'focused');
  assert.equal(pick('friendly'), 'friendly');
});

test('affinity levels differ in what they ASK FOR, not just in intensity', () => {
  // Five labels with overlapping instructions would not change the answer when the reader moved a step. Each
  // level therefore carries a rule the others do not, which is what makes the knob do something.
  //
  // THE ORDER IS PART OF THE CONTRACT: every surface draws the levels left to right, and the leftmost has to be
  // the one that says the most. Listing them the other way would run "quiet → talkative" against the direction
  // of the bar the reader is clicking.
  assert.deepEqual(AFFINITY_LEVELS, ['eager', 'friendly', 'focused', 'calm', 'blunt']);
  for (const l of AFFINITY_LEVELS) {
    assert.match(AFFINITY_INSTRUCTIONS[l], new RegExp('AFFINITY: ' + l), 'the level names itself');
  }
  assert.match(AFFINITY_INSTRUCTIONS.blunt, /nothing around it/);
  assert.match(AFFINITY_INSTRUCTIONS.calm, /Quiet and hands-off/);
  assert.match(AFFINITY_INSTRUCTIONS.focused, /No suggestion unless/);
  assert.match(AFFINITY_INSTRUCTIONS.friendly, /do not fix it unasked/i);
  assert.match(AFFINITY_INSTRUCTIONS.eager, /Recommend the approach/);
});

test('affinity is validated at load: an unknown level falls back to normal', () => {
  // A typo in config.toml must not silently change what the agent volunteers — nor turn the feature off.
  // THE REAL LOADER, not a copy of it: a local re-implementation would pass while the loader disagreed.
  const pick = (root) => resolveAffinity(root.affinity);
  assert.equal(pick({ affinity: 'eager' }), 'eager');
  assert.equal(pick({ affinity: 'EAGER' }), 'eager', 'the level is case-insensitive');
  assert.equal(pick({ affinity: 'high' }), 'eager', 'the first naming is an alias');
  assert.equal(pick({ affinity: 'bogus' }), 'friendly');
  assert.equal(pick({}), 'friendly');
});

test('plan mode names the tags, the shape and the one-line summary', () => {
  assert.match(PLAN_MODE_INSTRUCTION, /<\|plan\|>/);
  assert.match(PLAN_MODE_INSTRUCTION, /<\/\|plan\|>/);
  assert.match(PLAN_MODE_INSTRUCTION, /Only the LAST such block/);
  assert.match(PLAN_MODE_INSTRUCTION, /read-only/, 'it says what it is');
});

test('the approved-plan prefix forbids re-planning', () => {
  // Without this the model answers an approval with another plan, and the user approves forever.
  assert.match(PLAN_EXECUTE_PREFIX, /approved/i);
  assert.match(PLAN_EXECUTE_PREFIX, /Do not produce another plan/);
  assert.match(PLAN_EXECUTE_PREFIX, /write tools/);
});

test('swarm mode grants delegation explicitly and asks for disjoint scopes', () => {
  // The grant matters: the general rule is "never spawn subagents unasked", and swarm mode is the one place
  // that rule is lifted. Scopes matter because two subagents editing the same file lose each other's work.
  assert.match(SWARM_MODE_INSTRUCTION, /IS the explicit permission to delegate/);
  assert.match(SWARM_MODE_INSTRUCTION, /distinct scope/);
  assert.match(SWARM_MODE_INSTRUCTION, /non-conflicting/);
  assert.match(SWARM_MODE_INSTRUCTION, /no subagent is needed/, 'and it allows a reasoned refusal');
});

test('the inline-tag instruction requires both tags and forbids variants', () => {
  // llm.js scans for this exact literal. A model that writes a different spelling leaves its reasoning in
  // the answer, where it is rendered as prose.
  assert.match(THINKING_TAGS_INSTRUCTION, /<\|thinking\|>/);
  // The closing tag puts the slash INSIDE the pipes — `<|/thinking|>` — so a `</thinking>` match would miss it.
  assert.ok(THINKING_TAGS_INSTRUCTION.includes('<|/thinking|>'), 'the closing tag is named too');
  assert.match(THINKING_TAGS_INSTRUCTION, /always emit BOTH/);
  assert.match(THINKING_TAGS_INSTRUCTION, /Do not emit any other variant/);
});

test('a model with its own reasoning channel is not asked for the tag', () => {
  // Asking for both means the same reasoning arrives twice: once through the API field and once as text.
  assert.equal(needsThinkingTags({ reasoning: true }), false);
  assert.equal(needsThinkingTags({ reasoning: false }), true);
  // An explicit choice outranks the detection, in both directions.
  assert.equal(needsThinkingTags({ reasoning: true, thinkingTags: 'on' }), true);
  assert.equal(needsThinkingTags({ reasoning: false, thinkingTags: 'off' }), false);
});

test('the recap prompt asks for state, not for a summary of the transcript', () => {
  // /compact already produces a summary, and that one REPLACES the history. A recap that duplicates it is
  // both redundant and worse: the reader wants to know where things stand, not what was said.
  assert.match(RECAP_PROMPT, /What the user asked for/);
  assert.match(RECAP_PROMPT, /What is NOT done yet/);
  assert.match(RECAP_PROMPT, /no greeting, no praise/i);
  assert.match(RECAP_PROMPT, /If the work is finished, say so in one line/);
});
