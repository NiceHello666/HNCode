// The TOML parser must survive the shapes the app itself writes.
//
// One bug made the whole config unreadable: `model = ""` followed by any [table] threw
// "unterminated basic string", because the triple-quote lookahead CONSUMED the quotes it was
// testing. A config in that state reads as "no config", so every provider and model entry
// silently disappears — the failure looks like data loss, not a parse error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const { parse } = await import('file:///' + path.join(root, 'src/toml.js').replace(/\\/g, '/'));

test('an empty string before a table parses', () => {
  const d = parse('model = ""\n\n[t]\nb = "y"\n');
  assert.equal(d.model, '');
  assert.equal(d.t.b, 'y');
});

test('consecutive empty strings parse', () => {
  const d = parse('a = ""\nb = ""\n[t]\nc = ""\n');
  assert.equal(d.a, '');
  assert.equal(d.b, '');
  assert.equal(d.t.c, '');
});

test('an empty literal string parses', () => {
  const d = parse("a = ''\n[t]\nb = ''\n");
  assert.equal(d.a, '');
  assert.equal(d.t.b, '');
});

test('multiline strings keep their content, quotes included', () => {
  const d = parse('a = """\nline1\nline2\n"""\n');
  assert.ok(d.a.includes('line1') && d.a.includes('line2'));
  const q = parse('a = """\nhe said ""hi""\n"""\n');
  assert.ok(q.a.includes('""hi""'), 'a doubled quote inside was dropped: ' + JSON.stringify(q.a));
  const lit = parse("a = '''\nx\ny\n'''\n");
  assert.ok(lit.a.includes('x') && lit.a.includes('y'));
});

test('a full config of the shape the app writes round-trips', () => {
  const d = parse([
    'model = ""',
    'theme = "nord"',
    '',
    '[providers."p"]',
    'base_url = "https://api.example.com/v1/openai"',
    'api_key = "sk-x"',
    'known = true',
    'catalog = "p"',
    '',
    '[models."p/meta/llama-3"]',
    'provider = "p"',
    'model = "meta/llama-3"',
    'context_length = 131072',
    'efforts = [ "low", "high" ]',
    'cost_input = 0.23',
    '',
    '[permissions]',
    'allow = ["Bash(npm test)"]',
    '',
  ].join('\n'));
  assert.equal(d.model, '');
  assert.equal(d.providers.p.base_url, 'https://api.example.com/v1/openai');
  assert.equal(d.providers.p.known, true);
  assert.deepEqual(d.models['p/meta/llama-3'].efforts, ['low', 'high']);
  assert.equal(d.models['p/meta/llama-3'].cost_input, 0.23);
  assert.deepEqual(d.permissions.allow, ['Bash(npm test)']);
});
