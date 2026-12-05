// Which language the interface starts in.
//
// THE RULE
// --------
// An EXPLICIT choice is never second-guessed: HNCODE_LANG first, then a `lang` key in
// config.toml (which /lang writes). Only when neither says anything does the system's own
// region decide — a first launch on a Chinese machine used to come up in English, and the
// user had to know that /lang existed to fix it.
//
// "Chinese" means a `zh` region: `zh`, `zh-CN`, `zh-TW`, `zh_CN`. Everything else is
// English, which is what the UI is authored in.

import test from 'node:test';
import assert from 'node:assert/strict';

const { systemLanguage } = await import('../src/config.js');

test('a Chinese region selects Chinese', () => {
  for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-Hans', 'zh_CN', 'ZH-CN', 'zh-Hant-HK']) {
    assert.equal(systemLanguage(tag), 'zh', `"${tag}" is Chinese`);
  }
});

test('every other region selects English', () => {
  for (const tag of ['en', 'en-US', 'ja-JP', 'de-DE', 'fr', 'ko-KR', 'ru-RU', '']) {
    assert.equal(systemLanguage(tag), 'en', `"${tag}" is not Chinese`);
  }
});

test('the host locale is read when none is passed', () => {
  const host = systemLanguage();
  assert.ok(host === 'zh' || host === 'en', `a definite answer: ${host}`);
});

test('an explicit setting beats the region', async () => {
  // The env var is the highest-priority explicit choice.
  const { resolveConfig } = await import('../src/config.js');
  const prev = process.env.HNCODE_LANG;
  try {
    process.env.HNCODE_LANG = 'en';
    assert.equal(resolveConfig().lang, 'en', 'forces English whatever the region is');
    process.env.HNCODE_LANG = 'zh';
    assert.equal(resolveConfig().lang, 'zh', 'forces Chinese');
  } finally {
    if (prev === undefined) delete process.env.HNCODE_LANG;
    else process.env.HNCODE_LANG = prev;
  }
});

test('an unrecognised explicit value falls back to the region', async () => {
  // A typo must not pin the UI to a language nobody asked for; the region decides.
  const { resolveConfig } = await import('../src/config.js');
  const prev = process.env.HNCODE_LANG;
  try {
    process.env.HNCODE_LANG = 'klingon';
    assert.equal(resolveConfig().lang, systemLanguage(), 'the region decided');
  } finally {
    if (prev === undefined) delete process.env.HNCODE_LANG;
    else process.env.HNCODE_LANG = prev;
  }
});
