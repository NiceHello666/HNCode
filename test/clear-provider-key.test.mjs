// clearProviderKey removes the key line and nothing else — models and other fields must survive.
//
// WHY THIS FILE EXISTS
// --------------------
// There was no way to delete a stored credential from the window: a blank key field means "leave it alone", and
// `addProvider` deliberately reads the existing value back so an untouched field cannot wipe a working key. The
// obvious fix — remove the provider and add it back — is worse: `removeProvider` also deletes every
// `[models."name/…"]` entry for that provider, so "clear my key" silently threw away the model list too.
//
// `HNCODE_HOME` is read once when the config module loads, so each case imports a FRESH copy of the module with
// its own home already in place. That is why the imports below carry a query string.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONFIG = [
  'model = "p/m"',
  '',
  '[providers."p"]',
  'base_url = "http://x"',
  'api_key = "secret-123"',
  'protocol = "openai"',
  '',
  '[models."p/m"]',
  'name = "m"',
  'context = 100000',
  '',
  '[providers."q"]',
  'api_key = "other"',
  '',
].join('\n');

let seq = 0;

/** Run `fn(file, mod)` against a fresh temp home, with a freshly imported config module. */
async function withConfig(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-ck-'));
  fs.mkdirSync(path.join(home, '.hncode'), { recursive: true });
  const file = path.join(home, '.hncode', 'config.toml');
  fs.writeFileSync(file, CONFIG);
  const prev = process.env.HNCODE_HOME;
  process.env.HNCODE_HOME = home;
  try {
    const mod = await import(`../src/config.js?case=${++seq}`);
    return await fn(file, mod);
  } finally {
    if (prev === undefined) delete process.env.HNCODE_HOME; else process.env.HNCODE_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('the key line goes', async () => {
  await withConfig((file, mod) => {
    mod.clearProviderKey('p');
    assert.ok(!/secret-123/.test(fs.readFileSync(file, 'utf8')));
  });
});

test('the rest of the provider block stays', async () => {
  await withConfig((file, mod) => {
    mod.clearProviderKey('p');
    const after = fs.readFileSync(file, 'utf8');
    assert.match(after, /base_url = "http:\/\/x"/);
    assert.match(after, /protocol = "openai"/);
    assert.match(after, /\[providers\."p"\]/, 'the table itself survives');
  });
});

test('the provider\'s models are NOT deleted', async () => {
  // This is the loss that made `removeProvider` the wrong tool.
  await withConfig((file, mod) => {
    mod.clearProviderKey('p');
    const after = fs.readFileSync(file, 'utf8');
    assert.match(after, /\[models\."p\/m"\]/);
    assert.match(after, /context = 100000/);
  });
});

test('another provider keeps its key', async () => {
  await withConfig((file, mod) => {
    mod.clearProviderKey('p');
    assert.match(fs.readFileSync(file, 'utf8'), /api_key = "other"/);
  });
});

test('a missing config file is not an error', async () => {
  await withConfig((file, mod) => {
    fs.rmSync(file, { force: true });
    assert.doesNotThrow(() => mod.clearProviderKey('nothing'));
  });
});
