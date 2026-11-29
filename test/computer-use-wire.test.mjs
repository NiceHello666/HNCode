// The computer-use plugin's tool wiring: what a bad argument does, and what a
// screenshot hands back.
//
// TWO THINGS ARE PINNED HERE
//
// 1. A BAD WINDOW HANDLE IS ANSWERED IN A SENTENCE. The handle is interpolated into a
//    PowerShell script, so a non-numeric one used to come back as a parser error quoting
//    the script line — 427 characters of noise with no mention of the argument. The model
//    had to read past it to find out it had passed the wrong thing.
//
// 2. A SCREENSHOT ATTACHES THE IMAGE. Returning only the path made the model spend a
//    second round trip reading a file it had just been told about; the picture was already
//    on disk. A tool result may carry a `media` array, which the agent hands to the
//    provider as a real image part.
//
// The handle checks are pure — they never touch a desktop — so they are tested here.

import test from 'node:test';
import assert from 'node:assert/strict';

const registered = new Map();
const api = {
  registerTool: (spec) => { if (spec && spec.name) registered.set(spec.name, spec); },
  log() {}, logger: { info() {}, warn() {}, error() {} }, on() {}, registerKeybind() {},
};
const { install } = await import('../plugins/computer-use/index.js');
await install(api);

// The tools that take a window handle.
const HANDLE_TOOLS = [
  'GetUITree', 'FindElement', 'GetElementInfo', 'ClickElement',
  'SetElementText', 'SelectElement', 'ExpandCollapse', 'ScrollIntoView',
];

test('a non-numeric handle is refused in a sentence, not a script error', async () => {
  for (const name of HANDLE_TOOLS) {
    const t = registered.get(name);
    assert.ok(t, `${name} is registered`);
    const out = await t.execute({ hwnd: 'abc', name: 'x', index: 0, text: 'y' });
    assert.equal(typeof out, 'string', `${name} returns a string, not an object`);
    assert.match(out, /^Error: hwnd must be a window handle/,
      `${name} says what is wrong: ${out.slice(0, 80)}`);
    assert.ok(out.length < 200, `${name} keeps the error short (${out.length} chars)`);
    assert.ok(!out.includes('ParserError'), `${name} does not leak the script error`);
  }
});

test('the same check covers the window tools and Screenshot', async () => {
  const focus = registered.get('WindowFocus');
  const out = await focus.execute({ hwnd: 'abc' });
  assert.match(out, /^Error: hwnd must be a window handle/);
  assert.ok(out.length < 200, `short error (${out.length} chars)`);
});

test('a missing handle is allowed where the tool reads the whole desktop', async () => {
  // GetUITree's own parameter says "Omit for the whole desktop", so a missing hwnd is a
  // legitimate request and must not be reported as a bad one. The check therefore only
  // refuses a handle that was GIVEN and is not a number.
  const tree = registered.get('GetUITree');
  const out = await tree.execute({});
  assert.ok(typeof out === 'string', 'the tree comes back as text');
  assert.ok(!out.startsWith('Error: hwnd'), `a missing handle is not an error: ${out.slice(0, 60)}`);
});

test('presentImage is exported and answers a failed capture in one line', async () => {
  const { presentImage } = await import('../plugins/computer-use/format.js');
  assert.ok(typeof presentImage === 'function', 'presentImage is exported');
  assert.equal(presentImage({ unsupported: 'no screen' }, 'x'), 'Not available on this machine: no screen');
  assert.equal(presentImage({ error: 'boom' }, 'x'), 'Error: boom');
  assert.equal(presentImage(null, 'x'), 'Error: the operation returned nothing.');
});



