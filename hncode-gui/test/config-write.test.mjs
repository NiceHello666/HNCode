// Setting one key must not damage the rest of config.toml.
//
// The writer edits text rather than re-serialising a parsed document, so a bug in the edit
// silently mangles whatever it did not mean to touch — and this file holds every provider, every
// model entry and the permission rules. A loss here is a user's whole setup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('saving one key preserves every other key, array and table', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hncfg-'));
  const dir = path.join(home, '.hncode');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'config.toml');
  fs.writeFileSync(file, [
    'model = "p/m"',
    'theme = "nord"',
    '',
    '[providers.p]',
    'base_url = "https://api.example.com/v1"',
    'api_key = "sk-1"',
    '',
    '[permissions]',
    'allow = ["Bash(npm test)"]',
    '',
    '[models."p/m"]',
    'effort = "high"',
    '',
  ].join('\n'));

  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, HNCODE_HOME: process.env.HNCODE_HOME };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.HNCODE_HOME = dir;
  try {
    const mod = require(path.resolve(import.meta.dirname, '../src/config-read.cjs'));
    assert.equal(mod.saveSetting('system_prompt', 'You are terse.'), true);
    const after = fs.readFileSync(file, 'utf8');
    for (const needle of [
      'model = "p/m"', 'theme = "nord"', '[providers.p]', 'sk-1',
      'Bash(npm test)', '[models."p/m"]', 'system_prompt',
    ]) {
      assert.ok(after.includes(needle), 'lost: ' + needle);
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});
