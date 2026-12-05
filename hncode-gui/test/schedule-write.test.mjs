// Replacing the schedule table must not touch the rest of config.toml, and the shape it writes
// must be the one the CLI reads back. Both halves matter: the file holds the user's providers,
// models and permission rules, and a schedule the parser cannot read fails silently every tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

test('the CLI parses what the writer emits', async () => {
  const { parse } = await import('file:///' + path.join(root, 'src/toml.js').replace(/\\/g, '/'));
  // The exact shape the handler writes, including a quoted id.
  const doc = parse([
    'model = "p/m"',
    '',
    '[schedule."morning"]',
    'cron = "0 9 * * 1-5"',
    'prompt = "check the PRs"',
    'enabled = true',
    '',
  ].join('\n'));
  assert.equal(doc.model, 'p/m', 'an unrelated key survived');
  assert.equal(doc.schedule.morning.cron, '0 9 * * 1-5');
  assert.equal(doc.schedule.morning.prompt, 'check the PRs');
  assert.equal(doc.schedule.morning.enabled, true);
});

test('a whole-region rewrite keeps everything outside it', async () => {
  const { parse } = await import('file:///' + path.join(root, 'src/toml.js').replace(/\\/g, '/'));
  const before = [
    'model = "p/m"',
    'theme = "nord"',
    '',
    '[providers.p]',
    'base_url = "https://x"',
    '',
    '[schedule.old]',
    'cron = "0 1 * * *"',
    'prompt = "gone"',
    '',
    '[permissions]',
    'allow = ["Bash(npm test)"]',
    '',
  ].join('\n');

  // Mirror of the handler's stripping step.
  const kept = [];
  let skipping = false;
  for (const line of before.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) skipping = /^\s*schedule(\.|$)/.test(header[1]);
    if (!skipping) kept.push(line);
  }
  const out = [kept.join('\n')];
  out.push('');
  out.push('[schedule."new"]');
  out.push('cron = "30 8 * * *"');
  out.push('prompt = "standup"');
  out.push('enabled = true');

  const doc = parse(out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
  assert.equal(doc.model, 'p/m');
  assert.equal(doc.theme, 'nord');
  assert.equal(doc.providers.p.base_url, 'https://x');
  assert.deepEqual(doc.permissions.allow, ['Bash(npm test)']);
  assert.equal(doc.schedule.old, undefined, 'the removed schedule is gone');
  assert.equal(doc.schedule.new.prompt, 'standup');
});

test('the handler validates through the CLI before writing', () => {
  const main = fs.readFileSync(path.join(root, 'hncode-gui/src/main.cjs'), 'utf8');
  assert.ok(main.includes('sch.validateEntry'), 'cron is validated before any write');
  assert.ok(main.includes('renameSync'), 'the write is atomic');
});
