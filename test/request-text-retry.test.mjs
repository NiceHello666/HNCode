// requestText is the internal one-shot call behind compaction summaries and titles.
// requestText retries with the same budget as request, and a responses summary request
// declares tools while forbidding their use.

import test from 'node:test';
import assert from 'node:assert/strict';
import { LLM, setToolsList } from '../src/llm.js';

setToolsList([{ name: 'Bash', description: 'run', parameters: { type: 'object', properties: {} } }]);

/** A cfg for the responses protocol pointed at a URL the stub ignores. */
function cfgFor(extra = {}) {
  return {
    protocol: 'responses',
    endpoint: 'http://stub.invalid/responses',
    innerModel: 'm',
    apiKey: 'k',
    stream: false,
    maxOutputTokens: 4096,
    model: 'p/m',
    sessionId: 's1',
    ...extra,
  };
}

/** An LLM carrying the noop tool the summariser registers. */
function summariser(cfg) {
  const llm = new LLM(cfg);
  llm._tools = [{ name: 'noop', description: 'refuse tool use', parameters: { type: 'object', properties: {} } }];
  return llm;
}

/** Run fn with fetch replaced, restoring it afterwards. */
async function withFetch(stub, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

const ASK = [{ role: 'system', content: 'summarise' }, { role: 'user', content: 'old history' }];

test('requestText retries up to maxRetries attempts on a failing round-trip', async () => {
  const bodies = [];
  const out = await withFetch(async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response('nope', { status: 500, headers: { 'content-type': 'text/plain' } });
  }, () => summariser(cfgFor()).requestText(ASK, { noReasoning: true, toolChoice: 'none' }));
  assert.equal(out, null);
  assert.equal(bodies.length, 3, 'the default budget is three attempts');
});

test('requestText honours a configured maxRetries', async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return new Response('x', { status: 503 }); },
    () => summariser(cfgFor({ maxRetries: 5 })).requestText(ASK, { noReasoning: true, toolChoice: 'none' }));
  assert.equal(calls, 5);
});

test('the responses body declares tools and forbids their use under toolChoice none', async () => {
  const bodies = [];
  await withFetch(async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      id: 'r', status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'summary' }] }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }, () => summariser(cfgFor()).requestText(ASK, { noReasoning: true, toolChoice: 'none' }));
  assert.equal(bodies.length, 1, 'a healthy answer returns on the first attempt');
  assert.equal(bodies[0].tool_choice, 'none');
  assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length === 1, 'the refusal needs the tools declared');
});

test('a function_call-only responses answer is not text', async () => {
  const out = await withFetch(async () => new Response(JSON.stringify({
    id: 'r', status: 'completed',
    output: [{ type: 'function_call', name: 'noop', call_id: 'c1', arguments: '{}' }],
  }), { status: 200, headers: { 'content-type': 'application/json' } }),
  () => summariser(cfgFor()).requestText(ASK, { noReasoning: true, toolChoice: 'none' }));
  assert.equal(out, null);
});
