// The host OBJECT `dispatch` receives must answer every name dispatch asks of it.
//
// WHY THIS IS SEPARATE FROM tui-scope.test.mjs
// --------------------------------------------
// That file proves no module-level function calls a startTUI-only name. Inside `dispatch`,
// `addChat` is bound by `const { addChat, … } = h`, so the scan treats it as a local and skips
// it — correctly, because the name IS bound. What it cannot see is whether the OBJECT passed as
// `h` actually has it. It did not: `/goal status` threw `addChat is not a function`, and the same
// hole silently covered saveSession, sendPrompt, quit, reloadConfig, reloadPlugins and
// replaceSession.
//
// So this test reads both halves and compares them: what dispatch asks of `h`, against what
// startTUI's `cmdHost` literal provides (plus what it inherits from SessionHost).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(root, 'src', 'tui.js'), 'utf8');
const hostSrc = fs.readFileSync(path.join(root, 'src', 'session-host.js'), 'utf8');

/** The body of `dispatch`, comments removed. */
function dispatchBody() {
  const start = src.indexOf('export async function dispatch(');
  assert.ok(start > 0, 'dispatch is declared');
  const end = src.indexOf('async function runTurn(', start);
  assert.ok(end > start, 'runTurn follows dispatch');
  return src.slice(start, end).replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Every name dispatch reads off its `h` parameter. */
function hostRequirements() {
  const body = dispatchBody();
  const names = new Set();
  // `const { a, b: c } = h;` — the binding is `a` and `c`.
  for (const m of body.matchAll(/\bconst\s*\{([^}]*)\}\s*=\s*h\s*;/g)) {
    for (const part of m[1].split(',')) {
      const raw = part.trim();
      if (!raw) continue;
      const bound = raw.includes(':') ? raw.split(':').pop().trim() : raw;
      if (/^[A-Za-z_$][\w$]*$/.test(bound)) names.add(bound);
    }
  }
  // `h.something` — read or called directly.
  for (const m of body.matchAll(/\bh\.([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  return names;
}

/** Keys the `cmdHost` object literal declares. */
function cmdHostKeys() {
  const start = src.indexOf('const cmdHost = Object.assign(');
  assert.ok(start > 0, 'cmdHost is built');
  const end = src.indexOf('});', start);
  assert.ok(end > start, 'cmdHost literal closes');
  const literal = src.slice(start, end);
  const keys = new Set();
  for (const line of literal.split('\n')) {
    // `name,` shorthand or `name: value`.
    const m = /^\s*([A-Za-z_$][\w$]*)\s*[,:]/.exec(line);
    if (m) keys.add(m[1]);
  }
  return keys;
}

/** Methods SessionHost provides, which cmdHost inherits through Object.create. */
function inheritedMethods() {
  const names = new Set();
  for (const m of hostSrc.matchAll(/^  (?:get )?([A-Za-z_][\w]*)\s*\(/gm)) names.add(m[1]);
  // `this.x = …` in the constructor is a property, not a method, but still reachable.
  for (const m of hostSrc.matchAll(/this\.([A-Za-z_][\w]*)\s*=/g)) names.add(m[1]);
  return names;
}

test('the harness found both halves it compares', () => {
  // A control: if either regex stopped matching, every assertion below would pass vacuously.
  const need = hostRequirements();
  assert.ok(need.size > 10, `dispatch asks its host for a real surface (${need.size})`);
  assert.ok(need.has('notice'), 'notice is one of them');
  assert.ok(need.has('addChat'), 'addChat is one of them — its absence crashed /goal');
  const keys = cmdHostKeys();
  assert.ok(keys.size > 8, `cmdHost declares a real surface (${keys.size})`);
});

test('cmdHost answers every name dispatch asks of it', () => {
  const have = new Set([...cmdHostKeys(), ...inheritedMethods()]);
  const missing = [...hostRequirements()].filter((n) => !have.has(n)).sort();
  assert.deepEqual(missing, [],
    `dispatch reads these off its host, and cmdHost does not provide them:\n  ${missing.join('\n  ')}`);
});

test('runTurn is handed the same host dispatch needs', () => {
  // `runTurn` calls dispatch with `cmdHost`, resolved from `deps.cmdHost || host`. The TUI's
  // binding of that call is what has to pass it; a runAgent that forgot would leave every
  // command run from inside a turn with the SessionHost alone.
  const m = /runTurn\(\{([^}]*)\}/.exec(src);
  assert.ok(m, 'runAgent calls runTurn with an object literal');
  assert.ok(/cmdHost/.test(m[1]), 'the literal passes cmdHost');
});
