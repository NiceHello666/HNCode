// A bridge with no caller is a channel nobody uses: it inflates the surface a compromised
// renderer could reach, and it reads as a feature that exists. Three had accumulated (the
// providers list, the highlight language lookup, and the old canvas image saver) before an
// audit found them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const srcDir = path.join(root, 'hncode-gui/src');
const preload = fs.readFileSync(path.join(srcDir, 'preload.cjs'), 'utf8');
const modules = fs.readdirSync(srcDir)
  .filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(srcDir, f), 'utf8'))
  .join('\n');

/** `name: (...) => ipcRenderer.invoke('channel', …)` entries in the bridge object. */
function bridges() {
  return [...preload.matchAll(/^\s{4}([\w]+):\s*\([^)]*\)\s*=>\s*ipcRenderer\.invoke\('([^']+)'/gm)]
    .map((m) => ({ name: m[1], channel: m[2] }));
}

test('the harness found the bridge table', () => {
  assert.ok(bridges().length > 40, `bridges: ${bridges().length}`);
});

test('every bridge is called somewhere in the renderer', () => {
  const dead = bridges()
    .filter((b) => !new RegExp('\\.' + b.name + '\\s*\\(').test(modules))
    .map((b) => b.name + ' -> ' + b.channel);
  assert.deepEqual(dead, [], 'bridged but never called: ' + dead.join(', '));
});
