// What a tool description must carry, and what it must not say twice: the assertions are
// semantic anchors so rewording passes, and the cost ceilings pin the de-duplication, since a
// rule stated in both the description and a parameter is paid twice on every request.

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
  const d = descOf(editSpec);
  assert.match(d, /read.*first/i, 'read before editing');
  assert.match(d, /inclusive/i, 'inclusive bounds');
  assert.match(d, /one edit at a time/i, 'one edit at a time');
  assert.match(d, /CRLF/i, 'the line-ending trap');
  assert.match(d, /delete/i, 'how to delete a line');
});

test('Edit does not state the same rule in the description and in a parameter', () => {
  const d = descOf(editSpec);
  const p = paramText(editSpec);
  assert.ok(/verbatim/i.test(p), 'the verbatim rule lives with new_string');
  assert.ok(!/verbatim/i.test(d), 'and is not repeated in the description');
  assert.ok(!/inclusive/i.test(p), 'the bounds rule is not repeated per parameter');
});

test('Edit stays within a schema cost the whole turn can carry', () => {
  const total = descOf(editSpec).length + paramText(editSpec).length;
  assert.ok(total < 1700, `Edit's schema text is ${total} chars`);
});

test('Read states the bounds rule once, in the description', () => {
  const d = descOf(readSpec);
  assert.match(d, /inclusive/i, 'the description carries it');
  const p = paramText(readSpec);
  assert.ok(!/inclusive/i.test(p), 'the parameters do not repeat it');
  assert.match(p, /count from the end/i, 'the negative-index rule survives');
});

test('Write keeps its warning: overwriting destroys what was not read', () => {
  const d = descOf(writeSpec);
  assert.match(d, /DESTRUCTIVE/i);
  assert.match(d, /read/i);
  assert.match(d, /Prefer Edit/i);
  assert.match(d, /workspace/i);
});

test('Memory says what it is for AND what it is not for', () => {
  const d = descOf(memorySpec);
  assert.match(d, /future session/i);
  assert.match(d, /not for/i);
  assert.match(d, /TodoList/);
  assert.match(d, /stale|remove/i, 'removal is part of the contract');
});

test('AgentSwarm keeps the permission rule and the one-call rule', () => {
  const d = descOf(swarmSpec);
  assert.match(d, /unasked/i);
  assert.match(d, /only|sole/i, 'the single-call rule');
  assert.match(d, /swarm mode/i, 'and that it only exists in swarm mode');
});

test('Bash points at the dedicated tools instead of doing their job', () => {
  const d = descOf(bashSpec);
  assert.match(d, /Read, Grep and Edit/, 'it names the tools to prefer');
  assert.match(d, /fails? loudly/i, 'and asks for output that shows what broke');
});

test('no tool description is empty', () => {
  const all = { edit: editSpec, read: readSpec, write: writeSpec, memory: memorySpec, swarm: swarmSpec, bash: bashSpec };
  for (const [name, spec] of Object.entries(all)) {
    assert.ok(descOf(spec).trim().length > 40, `${name} has no usable description`);
  }
});
