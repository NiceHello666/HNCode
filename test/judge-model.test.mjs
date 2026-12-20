import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-judge-config-'));
process.env.HNCODE_HOME = home;
const { resolveConfig } = await import('../src/config.js');

fs.mkdirSync(path.join(home, '.hncode'), { recursive: true });
fs.writeFileSync(path.join(home, '.hncode', 'config.toml'), [
  'provider = "main"',
  'model = "main/solver"',
  'effort = "auto"',
  'judge_model = "judge/fast"',
  '[providers.main]',
  'base_url = "https://main.example/v1"',
  'api_key = "main-key"',
  'protocol = "responses"',
  '[providers.judge]',
  'base_url = "https://judge.example/v1"',
  'api_key = "judge-key"',
  'protocol = "openai"',
  '[models."main/solver"]',
  'provider = "main"',
  'model = "solver"',
  'reasoning = true',
  'efforts = ["low", "medium", "high"]',
  '[models."judge/fast"]',
  'provider = "judge"',
  'model = "fast-judge"',
  'reasoning = false',
].join('\n') + '\n');

const cfg = resolveConfig();
test('judge_model resolves to an independent provider config', () => {
  assert.equal(cfg.judgeModel, 'judge/fast');
  assert.equal(cfg.judgeCfg.model, 'judge/fast');
  assert.equal(cfg.judgeCfg.provider, 'judge');
  assert.equal(cfg.judgeCfg.innerModel, 'fast');
  assert.equal(cfg.judgeCfg.endpoint, 'https://judge.example/v1/chat/completions');
  assert.equal(cfg.judgeCfg.apiKey, 'judge-key');
  assert.equal(cfg.judgeCfg.protocol, 'openai');
  assert.equal(cfg.judgeCfg.reasoning, false);
});

fs.rmSync(home, { recursive: true, force: true });
