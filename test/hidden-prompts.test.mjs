// The prompts a user cannot edit, checked against RULES not wording: the anchors are the
// loosest regex that still proves a requirement is present, so rewording passes and only a
// real loss fails. SYSTEM_PROMPT_RULES lives beside the prompt itself, in src/agent.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYSTEM_PROMPT, SYSTEM_PROMPT_RULES,
  PLAN_MODE_INSTRUCTION, THINKING_TAGS_INSTRUCTION, needsThinkingTags,
} from '../src/agent.js';
import { SWARM_MODE_INSTRUCTION, PLAN_EXECUTE_PREFIX, AFFINITY_INSTRUCTIONS } from '../src/tui.js';
import { AFFINITY_LEVELS, AFFINITY_ALIASES, resolveAffinity } from '../src/config.js';
import { t } from '../src/i18n.js';
import { RECAP_PROMPT } from '../src/side-thread.js';

test('the system prompt carries every rule the anchor table lists', () => {
  for (const [label, re] of SYSTEM_PROMPT_RULES) {
    assert.match(SYSTEM_PROMPT, re, `lost: ${label}`);
  }
});

test('the system prompt stays within the cost every turn pays', () => {
  assert.ok(SYSTEM_PROMPT.length < 4000, `SYSTEM_PROMPT is ${SYSTEM_PROMPT.length} chars`);
});

/** The rules whose loss loses work; each must stay in the anchor table itself. */
const TABLE_MUST = ['read before edit', 'prefer Edit over Write', 'one edit at a time', 'retry cap',
  'git safety', 'no destructive git unasked', 'narrowest check first', 'no unearned success'];

test('the anchor table itself covers the rules whose loss loses work', () => {
  const labels = SYSTEM_PROMPT_RULES.map(([l]) => l);
  for (const must of TABLE_MUST) {
    assert.ok(labels.includes(must), `the anchor table lost: ${must}`);
  }
});

test('every affinity level has a label in both languages', () => {
  // The stored value stays English because /affinity types it and config.toml holds it; only the label a
  // reader sees is translated. A missing key would draw the raw word, `blunt` in a Chinese interface.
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
  assert.deepEqual(AFFINITY_LEVELS, ['eager', 'friendly', 'focused', 'calm', 'blunt']);
  const wants = {
    blunt: /nothing around it|no preamble/i,
    calm: /quiet|hands-off/i,
    focused: /no suggestion/i,
    friendly: /do not fix it unasked/i,
    eager: /recommend/i,
  };
  for (const l of AFFINITY_LEVELS) {
    assert.match(AFFINITY_INSTRUCTIONS[l], new RegExp('AFFINITY: ' + l), 'the level names itself');
    assert.match(AFFINITY_INSTRUCTIONS[l], wants[l], `${l} carries its own distinct rule`);
  }
});

test('affinity is validated at load: an unknown level falls back to normal', () => {
  const pick = (root) => resolveAffinity(root.affinity);
  assert.equal(pick({ affinity: 'eager' }), 'eager');
  assert.equal(pick({ affinity: 'EAGER' }), 'eager', 'the level is case-insensitive');
  assert.equal(pick({ affinity: 'high' }), 'eager', 'the first naming is an alias');
  assert.equal(pick({ affinity: 'bogus' }), 'friendly');
  assert.equal(pick({}), 'friendly');
});

test('plan mode names the tags, claims read-only, and marks one block as the answer', () => {
  assert.ok(PLAN_MODE_INSTRUCTION.includes('<|plan|>'), 'the open tag');
  assert.ok(PLAN_MODE_INSTRUCTION.includes('</|plan|>'), 'the close tag');
  assert.match(PLAN_MODE_INSTRUCTION, /last/i, 'only one block is used');
  assert.match(PLAN_MODE_INSTRUCTION, /read-only/i, 'it says what it is');
});

test('the approved-plan prefix forbids re-planning and grants the write tools', () => {
  assert.match(PLAN_EXECUTE_PREFIX, /approved/i);
  assert.match(PLAN_EXECUTE_PREFIX, /another plan/i);
  assert.match(PLAN_EXECUTE_PREFIX, /write tools/i);
});

test('swarm mode grants delegation explicitly and asks for disjoint scopes', () => {
  assert.match(SWARM_MODE_INSTRUCTION, /delegat/i, 'the grant is named');
  assert.match(SWARM_MODE_INSTRUCTION, /scope/i, 'each subagent gets its own');
  assert.match(SWARM_MODE_INSTRUCTION, /subagent/i, 'and a refusal stays possible');
});

test('the inline-tag instruction requires both tags and forbids variants', () => {
  assert.ok(THINKING_TAGS_INSTRUCTION.includes('<|thinking|>'), 'the open tag');
  assert.ok(THINKING_TAGS_INSTRUCTION.includes('<|/thinking|>'), 'the closing tag, slash inside the pipes');
  assert.match(THINKING_TAGS_INSTRUCTION, /both/i, 'both tags, always');
  assert.match(THINKING_TAGS_INSTRUCTION, /variant/i, 'no other spelling');
});

test('a model with its own reasoning channel is not asked for the tag', () => {
  assert.equal(needsThinkingTags({ reasoning: true }), false);
  assert.equal(needsThinkingTags({ reasoning: false }), true);
  assert.equal(needsThinkingTags({ reasoning: true, thinkingTags: 'on' }), true);
  assert.equal(needsThinkingTags({ reasoning: false, thinkingTags: 'off' }), false);
});

test('the recap prompt asks for state, not a transcript summary', () => {
  assert.match(RECAP_PROMPT, /asked for/i);
  assert.match(RECAP_PROMPT, /not done|uncertain/i);
  assert.match(RECAP_PROMPT, /no greeting|no praise/i);
  assert.match(RECAP_PROMPT, /finished/i);
});
