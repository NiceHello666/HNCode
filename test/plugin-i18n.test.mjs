// A plugin's own copy, translated once and read by both front ends.
//
// WHY THIS FILE EXISTS
// --------------------
// A plugin writes its own command descriptions, panel titles and notices, so hncode cannot
// translate them — it has never seen the strings. Without a way to hand over the translations, a
// plugin's UI reads in whatever language its author wrote and stays there.
//
// Two properties matter and both fail quietly:
//
//   * a registered key is readable through the SAME lookup the built-in strings use, so a plugin
//     does not need a second translation call of its own;
//   * unloading takes exactly that plugin's keys away. A key left behind is worse than a missing
//     one: a disabled plugin's text keeps appearing in a UI nobody can trace back to it.
import assert from 'node:assert/strict';
import test from 'node:test';

const i18n = await import('../src/i18n.js');
const { registerPluginMessages, pluginMessageKeys, t } = i18n;

test('a registered key is readable in both languages', () => {
  const off = registerPluginMessages('demo', {
    'demo.hello': { zh: '你好', en: 'Hello' },
    'demo.bye': { zh: '再见', en: 'Bye' },
  });
  try {
    assert.equal(t('zh', 'demo.hello'), '你好');
    assert.equal(t('en', 'demo.hello'), 'Hello');
    assert.equal(t('en', 'demo.bye'), 'Bye');
  } finally { off(); }
});

test('placeholders are filled by the same lookup the built-ins use', () => {
  const off = registerPluginMessages('demo', {
    'demo.count': { zh: '{n} 个', en: '{n} item(s)' },
  });
  try {
    assert.equal(t('zh', 'demo.count', { n: 3 }), '3 个');
    assert.equal(t('en', 'demo.count', { n: 3 }), '3 item(s)');
  } finally { off(); }
});

test('unloading removes exactly the keys that plugin added', () => {
  const off = registerPluginMessages('demo', { 'demo.only': { zh: '只', en: 'only' } });
  assert.ok(pluginMessageKeys().includes('demo.only'));
  off();
  assert.equal(pluginMessageKeys().includes('demo.only'), false, 'the key is gone');
  // A missing key falls back to the KEY ITSELF, which is how a missing string shows up on screen
  // instead of rendering as `undefined`.
  assert.equal(t('zh', 'demo.only'), 'demo.only');
});

test('a built-in string is untouched by a plugin registering beside it', () => {
  const before = t('zh', 'status.turnsOne', { n: 1 });
  const off = registerPluginMessages('demo', { 'demo.x': { zh: 'x', en: 'x' } });
  try {
    assert.equal(t('zh', 'status.turnsOne', { n: 1 }), before);
  } finally { off(); }
});

test('two plugins may claim one key and the survivor keeps it', () => {
  // Sharing a prefix is normal; dropping the key because ONE owner unloaded would blank the
  // other plugin's text, which is a bug the user cannot diagnose.
  const a = registerPluginMessages('a', { 'shared.key': { zh: '来自A', en: 'from A' } });
  const b = registerPluginMessages('b', { 'shared.key': { zh: '来自B', en: 'from B' } });
  assert.equal(t('zh', 'shared.key'), '来自B', 'the later registration wins, as an override should');
  a();
  assert.equal(t('zh', 'shared.key'), '来自B', 'b still claims it, so it stays');
  b();
  assert.equal(pluginMessageKeys().includes('shared.key'), false, 'the last owner took it away');
});

test('a malformed table is ignored rather than stored', () => {
  const off = registerPluginMessages('demo', { 'demo.bad': 'not an object', 'demo.null': null });
  try {
    assert.equal(pluginMessageKeys().includes('demo.bad'), false);
    assert.equal(pluginMessageKeys().includes('demo.null'), false);
  } finally { off(); }
});
