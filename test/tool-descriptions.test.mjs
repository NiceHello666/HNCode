// What a tool description must say, and what it must not say twice.
//
// WHY THIS FILE EXISTS
// --------------------
// A tool description is paid for on EVERY request, whether or not the tool is ever called: it is part of the
// schema sent with the conversation. So the cost is real, but the fix is not "write less" — a rule that only a
// parameter carries is read at the moment that argument is filled in, which is later and weaker than the
// description. What is genuinely wasted is the SAME rule stated in both places.
//
// The Edit tool had five such overlaps (verbatim, inclusive bounds, read-first, CRLF, uniqueness), which is most
// of why its schema ran to 1120 characters. The assertions below keep the duplication from coming back while
// pinning the rules that must survive it: a destructive tool that stops saying it is destructive is a worse
// trade than the tokens it saves.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spec as editSpec } from '../src/tools/edit.js';
import { spec as readSpec } from '../src/tools/read.js';
import { spec as writeSpec } from '../src/tools/write.js';
import { spec as memorySpec } from '../src/tools/memory.js';
import { spec as swarmSpec } from '../src/tools/agent-swarm.js';
import { spec as bashSpec } from '../src/tools/bash.js';

/** The tool-level description, whatever shape the file declares it in. */
const descOf = (spec) => String(spec.description || '');

/** All parameter descriptions, flattened. */
function paramText(spec) {
  const props = (spec.parameters && spec.parameters.properties) || {};
  return Object.values(props).map((p) => String((p && p.description) || '')).join('\n');
}

test('Edit still says what makes it safe to call', () => {
  // The three rules that, if lost, produce a silently corrupted file rather than an error.
  const d = descOf(editSpec);
  assert.match(d, /Read the file first/, 'read before editing');
  assert.match(d, /BOTH BOUNDS ARE INCLUSIVE/, 'inclusive bounds');
  assert.match(d, /ONE EDIT AT A TIME/, 'one edit at a time');
  assert.match(d, /CRLF/, 'the line-ending trap');
  assert.match(d, /[Tt]o delete a line/, 'how to delete a line');
});

test('Edit does not state the same rule in the description and in a parameter', () => {
  const d = descOf(editSpec);
  const p = paramText(editSpec);
  // `verbatim` is the rule most easily duplicated: it belongs in the parameter, where the value is written.
  assert.ok(/verbatim/i.test(p), 'the verbatim rule lives with new_string');
  assert.ok(!/verbatim/i.test(d), 'and is not repeated in the description');
  // The inclusive-bounds rule is the description's, because it decides which MODE to use.
  assert.ok(!/inclusive/i.test(p), 'the bounds rule is not repeated per parameter');
});

test('Edit stays within a schema cost the whole turn can carry', () => {
  // Measured before the de-duplication: 1120 in the description alone plus ~700 across the parameters.
  const total = descOf(editSpec).length + paramText(editSpec).length;
  assert.ok(total < 1700, `Edit's schema text is ${total} chars`);
});

test('Read states the bounds rule once, in the description', () => {
  const d = descOf(readSpec);
  assert.match(d, /BOTH BOUNDS ARE INCLUSIVE/, 'the description carries it');
  const p = paramText(readSpec);
  assert.ok(!/INCLUSIVE/i.test(p), 'the parameters do not repeat it');
  // What each parameter still has to say on its own: where it starts, and how to count from the end.
  assert.match(p, /negative value to count from the end/, 'the negative-index rule survives');
});

test('Write keeps its warning: overwriting destroys what was not read', () => {
  const d = descOf(writeSpec);
  assert.match(d, /OVERWRITE IS DESTRUCTIVE/);
  assert.match(d, /Read it first/);
  assert.match(d, /Prefer Edit/);
  assert.match(d, /Stay inside the workspace/);
});

test('Memory says what it is for AND what it is not for', () => {
  // A memory tool that only lists examples gets used for the current task's progress, which is the one thing
  // it must not hold — that is TodoList's job and this file outlives the task.
  const d = descOf(memorySpec);
  assert.match(d, /FUTURE sessions/);
  assert.match(d, /Not for:/);
  assert.match(d, /TodoList/);
  assert.match(d, /stale rule/i, 'removal is part of the contract');
});

test('AgentSwarm keeps the permission rule and the one-call rule', () => {
  // Both are safety conditions: spawning agents unasked, or alongside other calls, is how a turn runs away.
  const d = descOf(swarmSpec);
  assert.match(d, /Never start one unasked/);
  assert.match(d, /ONLY tool call in the response/);
  assert.match(d, /swarm mode is on/, 'and that it only exists in swarm mode');
});

test('Bash points at the dedicated tools instead of doing their job', () => {
  // A shell `cat` or `grep` returns text but registers no read snapshot, so the edit that follows is refused as
  // stale — and its output never renders as a diff. Naming the alternative is what prevents that.
  const d = descOf(bashSpec);
  assert.match(d, /use Read, Grep and Edit/, 'it names the tools to prefer');
  assert.match(d, /fails loudly/, 'and asks for output that shows what broke');
});

test('no tool description is empty', () => {
  const all = { edit: editSpec, read: readSpec, write: writeSpec, memory: memorySpec, swarm: swarmSpec, bash: bashSpec };
  for (const [name, spec] of Object.entries(all)) {
    assert.ok(descOf(spec).trim().length > 40, `${name} has no usable description`);
  }
});
