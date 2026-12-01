// The stylesheet drives every surface in the window, and a typo in it fails silently: an
// undefined variable renders as nothing, an undeclared keyframe simply does not animate. These
// checks are cheap and catch the two mistakes that are invisible without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const css = fs.readFileSync(path.join(root, 'hncode-gui/src/style.css'), 'utf8');

test('every css variable used is defined', () => {
  const defined = new Set([...css.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
  const missing = [...used].filter((v) => !defined.has(v));
  assert.deepEqual(missing, [], 'undefined variables: ' + missing.join(', '));
});

test('braces balance', () => {
  let depth = 0;
  for (const c of css) { if (c === '{') depth++; if (c === '}') depth--; }
  assert.equal(depth, 0);
});

test('every animation name is declared', () => {
  const declared = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
  const missing = [];
  for (const m of css.matchAll(/animation:\s*([^;]+);/g)) {
    // Strip parenthesised timing functions first: `steps(48, end)` would otherwise contribute
    // "end" as if it were an animation name.
    const cleaned = m[1].replace(/(cubic-bezier|steps)\([^)]*\)/g, ' ');
    for (const part of cleaned.split(',')) {
      const name = part.trim().split(/\s+/)[0];
      if (!name || /^[\d.]/.test(name) || name === 'none') continue;
      if (!declared.has(name)) missing.push(name);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'undeclared animations: ' + missing.join(', '));
});

test('native controls are brought into the interface', () => {
  assert.ok(css.includes('select'), 'select must be styled');
  assert.ok(/button, input, textarea, select/.test(css), 'select must inherit the page font');
  assert.ok(css.includes('::-webkit-scrollbar'), 'the scrollbar must be skinned');
});
