// Guard the config keys the desktop writes and the CLI reads for prompts. If a key is renamed on
// one side, the desktop's Prompt pane would silently stop affecting the agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const cfgRead = fs.readFileSync(path.join(root, 'hncode-gui/src/config-read.cjs'), 'utf8');
const cliCfg = fs.readFileSync(path.join(root, 'src/config.js'), 'utf8');
const cliIndex = fs.readFileSync(path.join(root, 'src/index.js'), 'utf8');

const promptKeys = ['system_prompt', 'append_system_prompt', 'plan_instructions', 'focus_instructions', 'swarm_instructions'];
for (const key of promptKeys) {
  test('prompt key writable and read: ' + key, () => {
    assert.ok(cfgRead.includes("'" + key + "'"), 'desktop writable key missing');
    assert.ok(cliCfg.includes(key), 'CLI config reader missing');
  });
}
test('headless prompt uses the configured system prompt and personal notes', () => {
  assert.ok(cliIndex.includes('cfg.systemPrompt'), 'system prompt ignored');
  assert.ok(cliIndex.includes('readPersonalPrompt'), 'personal notes ignored');
});
