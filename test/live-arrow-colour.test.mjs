// A running command's `↳` must be as readable as a finished one's.
//
// WHAT BROKE
// ----------
// The live-output block emitted a bare `'↳ '` on a `raw: true` row, which means it was
// written exactly as given — no colour wrapped around it. It therefore took the terminal's
// DEFAULT foreground, which on a dark page is dark, while the finished result's arrow came
// from rows-tool-result.js and DID use the structural colour. The same glyph was bright
// before the command finished and dark while it ran.
//
// The unit is the paint itself: this asserts what colour is in force at the arrow, on both
// rows, and that they agree.

import test from 'node:test';
import assert from 'node:assert/strict';

const { composeFrame, makeState, setUiLang } = await import('../src/tui.js');
const { setTheme } = await import('../src/colors.js');

setUiLang('en');
const cfg = { model: 'p/a', raw: { models: {}, providers: {} } };

/** The colour in force at the first `↳` of any row that also contains `needle`. */
function arrowColour(state, needle) {
  const lines = composeFrame(state, 100, 24).lines;
  for (const line of lines) {
    const src = String(line);
    if (!src.includes('↳') || !src.includes(needle)) continue;
    let colour = null;
    const idx = src.indexOf('↳');
    for (let i = 0; i <= idx; i++) {
      if (src[i] === '\x1b') {
        const m = /^\x1b\[([0-9;]*)m/.exec(src.slice(i));
        if (m) { colour = m[1]; i += m[0].length - 1; }
      }
    }
    return colour;
  }
  return null;
}

function stateWith(chatEntry) {
  const s = makeState({ cfg, session: { id: 's', workspace: '/w', messages: [] }, opts: {} });
  s.cols = 100;
  s.rows = 24;
  s.menuOpen = false;
  s.running = true;
  s.turnStart = Date.now() - 5000;
  s.spin = 40;
  s.chat = [chatEntry];
  return s;
}

for (const theme of ['dark', 'light']) {
  test(`a running command's arrow is the structural colour (${theme})`, () => {
    setTheme(theme);
    const running = stateWith({
      role: 'tool', toolName: 'Bash', pending: true,
      text: '', toolArgs: { command: 'npm test' },
      liveOutput: 'line one\nline two\n', startAt: Date.now() - 3000,
    });
    const colour = arrowColour(running, 'line one');
    assert.ok(colour && colour !== 'default',
      `the live arrow carries a colour, not the terminal default: ${colour}`);
    assert.match(colour, /^38;2;/, `and it is a truecolour foreground: ${colour}`);
  });
}

test('the live arrow and the finished arrow are the same colour', () => {
  setTheme('dark');
  const live = arrowColour(stateWith({
    role: 'tool', toolName: 'Bash', pending: true,
    text: '', toolArgs: { command: 'npm test' },
    liveOutput: 'same line\n', startAt: Date.now() - 3000,
  }), 'same line');

  const done = arrowColour(stateWith({
    role: 'tool_result', toolName: 'Bash',
    text: 'same line\n', failed: false,
  }), 'same line');

  assert.ok(live && done, `both rows draw an arrow: live=${live} done=${done}`);
  assert.equal(live, done, 'the marker does not change colour when the command finishes');
});
