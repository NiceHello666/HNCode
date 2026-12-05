// Every command the palette offers must actually have a branch, and every branch must be
// offered. Half-landed commits broke this once already: `notice` was wired into the runner's
// signature while the `case 'compact':` body that used it was never written, so the command was
// listed and did nothing — and the commit message claimed otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const src = fs.readFileSync(path.join(root, 'hncode-gui/src/command-runner.js'), 'utf8');

/** Names in the NATIVE_COMMANDS set. */
function listed() {
  const m = /NATIVE_COMMANDS = new Set\(\[([\s\S]*?)\]\)/.exec(src);
  assert.ok(m, 'the set is declared');
  return new Set([...m[1].matchAll(/'([\w-]+)'/g)].map((x) => x[1]));
}

/** Names with a `case 'x':` in the runner body. */
function handled() {
  return new Set([...src.matchAll(/^\s*case '([\w-]+)':/gm)].map((x) => x[1]));
}

test('the harness found both sides', () => {
  assert.ok(listed().size > 10, `listed: ${listed().size}`);
  assert.ok(handled().size > 10, `handled: ${handled().size}`);
});

test('every listed command has a branch', () => {
  const branches = handled();
  const missing = [...listed()].filter((n) => !branches.has(n)).sort();
  assert.deepEqual(missing, [], 'listed but not handled: ' + missing.join(', '));
});

test('every branch is listed', () => {
  const names = listed();
  const extra = [...handled()].filter((n) => !names.has(n)).sort();
  assert.deepEqual(extra, [], 'handled but not listed: ' + extra.join(', '));
});

test('every name the runner destructures resolves in the renderer', () => {
  // `notice` was passed as a bare identifier that did not exist: the runner called it and
  // threw a ReferenceError the moment /compact ran. Passing a name is not the same as having
  // one — and an alias (`notice: showContextNotice`) is satisfied by the VALUE it names.
  //
  // Plain substring searches rather than a RegExp: `$` is special in a pattern AND in a
  // replacement string, and a guard that silently matches nothing is worse than none.
  const app = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const sig = /createCommandRunner\(\{([\s\S]*?)\}\)/.exec(src);
  const call = /createCommandRunner\(\{([\s\S]*?)\}\)/.exec(app);
  assert.ok(sig && call, 'both sides found');
  const names = sig[1].split(',').map((x) => x.trim()).filter(Boolean);
  const handed = new Map();
  for (const entry of call[1].split(',').map((x) => x.trim()).filter(Boolean)) {
    const parts = entry.split(':').map((s) => s.trim());
    handed.set(parts[0], parts[1] || parts[0]);
  }
  const declared = (n) => [
    'function ' + n + '(', 'const ' + n + ' =', 'let ' + n + ' =', 'var ' + n + ' =',
    'import {' + n, ', ' + n + ',', '{ ' + n + ' ',
  ].some((needle) => app.includes(needle));
  const missing = [];
  for (const name of names) {
    const value = handed.get(name);
    if (!value) { missing.push(name + ' (not passed)'); continue; }
    if (!declared(value)) missing.push(name + ' -> ' + value);
  }
  assert.deepEqual(missing, [], 'unresolvable: ' + missing.join(', '));
});

test('every name the runner destructures is really passed by the renderer', () => {
  const sig = /createCommandRunner\(\{([^}]*)\}\)/.exec(src);
  assert.ok(sig, 'signature found');
  const want = sig[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean);
  const app = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const call = /createCommandRunner\(\{([\s\S]*?)\}\)/.exec(app);
  assert.ok(call, 'call site found');
  const have = call[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean);
  const missing = want.filter((n) => !have.includes(n));
  assert.deepEqual(missing, [], 'destructured but not passed: ' + missing.join(', '));
});
