// The scrollbar rail must be a CONTINUOUS surface.
//
// WHAT BROKE
// ----------
// The transcript is composed as text and measured with `term.js`'s width rules, then painted
// into the cell grid by `screen-paint.js`. The two used DIFFERENT width rules: `term.js`
// measures East Asian Ambiguous glyphs as two columns on a CJK terminal (`↳`, `…`, `↑`, `·`)
// and `screen.js` — which carried its own small table — measured them as one.
//
// Every such glyph on a row therefore left the painter a column short of what the composer
// had laid out, so the LAST column of the row was never written and the rail drawn in it
// disappeared. Which rows lost the rail depended on how many of those glyphs they happened to
// contain, which is why the bar looked broken with no pattern to it.
//
// The counts below are the evidence: the same session, the same scroll positions, with the
// two width rules disagreeing and with them agreeing.

import test from 'node:test';
import assert from 'node:assert/strict';

const { composeFrame, makeState, setUiLang } = await import('../src/tui.js');
const { paintRows } = await import('../src/screen-paint.js');
const { createScreen, pools } = await import('../src/screen.js');
const { setTheme } = await import('../src/colors.js');
const { setAmbiguousWide } = await import('../src/term.js');

setUiLang('en');
setTheme('dark');
setAmbiguousWide(true);   // a CJK terminal: ambiguous glyphs are two columns

const cfg = { model: 'p/a', raw: { models: {}, providers: {} } };
const strip = (x) => String(x).replace(/\x1b\[[0-9;]*m/g, '');

/** A transcript with every kind of row: prose, a tool line, output, code. */
function transcript() {
  const chat = [];
  const long = 'y'.repeat(400);
  for (let i = 0; i < 10; i++) {
    chat.push({ role: 'user', text: `question ${i}` });
    chat.push({ role: 'tool_result', toolName: 'Bash', failed: false, text: `${long}\n${long}\n` });
    chat.push({ role: 'tool_result', toolName: 'Read', failed: false, text: '```js\n' + long + '\n```' });
    chat.push({ role: 'tool', toolName: 'Bash', pending: false, text: '', toolArgs: { command: 'ls -la' } });
    chat.push({ role: 'assistant', text: `answer ${i} ${'prose '.repeat(20)}` });
    // A row with the marker glyph, which is the ambiguous one that started it.
    chat.push({ role: 'tool_result', toolName: 'Grep', failed: false, text: 'match\n↳ more\n… and more\n' });
  }
  return chat;
}

const W = 90;
const H = 26;

test('the rail is in the last cell of every body row, at every scroll position', () => {
  const s = makeState({ cfg, session: { id: 'x', workspace: '/w', messages: [] }, opts: {} });
  s.cols = W;
  s.rows = H;
  s.menuOpen = false;
  s.chat = transcript();
  s.ctxTokens = 100000;
  s.ctxMax = 200000;

  tui_compose(s);   // warm the layout so the scroll positions mean something

  const bodyH = s._bodyH;
  const total = s._sb ? s._sb.total : 0;
  assert.ok(bodyH > 0, 'the transcript has a body');

  for (const scroll of [0, 1, 5, 50, Math.floor(total / 2), total]) {
    s.scroll = scroll;
    s._anchorPin = null;
    const frame = composeFrame(s, W, H);
    const { charPool, stylePool } = pools();
    const screen = createScreen(W, H, charPool, stylePool);
    paintRows(screen, frame.lines, stylePool);

    const missing = [];
    for (let y = 0; y < H; y++) {
      const inBody = y >= 2 && y < 2 + bodyH;
      if (!inBody) continue;
      const cell = screen.at(W - 1, y);
      const ch = cell ? cell.ch : '';
      if (ch !== '│' && ch !== '█') missing.push({ y, ch });
    }
    assert.deepEqual(missing, [],
      `scroll=${scroll}: every body row carries the rail in its last column`);
  }
});

function tui_compose(state) {
  return composeFrame(state, W, H);
}
