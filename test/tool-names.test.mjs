// The name table and the registry must never drift: a tool in one and not the other either
// vanishes from /context's breakdown or is advertised without existing.
import assert from 'node:assert/strict';
import test from 'node:test';

test('tool-names.js matches the real registry exactly', async () => {
  const staticTable = (await import('../src/tool-names.js')).toolNames();
  const registry = (await import('../src/tools/index.js')).toolNames();
  assert.deepEqual(staticTable.sort(), registry.slice().sort(),
    'a tool was added to one table and not the other');
});
