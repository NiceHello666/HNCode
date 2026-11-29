// The context readout must fit the row it is drawn on, in EVERY language.
//
// WHAT BROKE
// ----------
// The bar chose which readout form to use by comparing `.length` against the width. On a
// Chinese UI `上下文 55% (240k/512k)` is 20 characters and 24 display columns, so the row
// decided the long form fitted and the terminal then cut its right half off — `(240k/51`.
// The English form happened to fit, which is why it only showed up in Chinese.

import test from 'node:test';
import assert from 'node:assert/strict';

const { renderContextBar } = await import('../src/context-bar.js');
const { visualWidth, setAmbiguousWide } = await import('../src/term.js');
const { setUiLang, uiText } = await import('../src/i18n.js');

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const segments = { system: 4000, prompt: 20000, assistant: 90000, thinking: 0, tools: 60000 };

setAmbiguousWide(true);   // a CJK terminal: ambiguous glyphs are two columns

for (const lang of ['zh', 'en']) {
  setUiLang(lang);
  const readout = `${uiText('context')} 47% (240k/512k)`;

  test(`the readout is never wider than the row (${lang})`, () => {
    for (const width of [40, 60, 80, 100, 120]) {
      const bar = renderContextBar(segments, 240000, 512000, width, readout);
      const plain = strip(bar.text);
      assert.equal(visualWidth(plain), width,
        `w=${width}: the row fills its width exactly, got ${visualWidth(plain)}`);
    }
  });

  test(`the readout is whole, never cut mid-number (${lang})`, () => {
    for (const width of [40, 60, 80, 100, 120]) {
      const bar = renderContextBar(segments, 240000, 512000, width, readout);
      const plain = strip(bar.text);
      // Whatever form was chosen must be one the row can hold COMPLETELY.
      const shown = plain.trimEnd();
      if (shown.includes('(')) {
        assert.match(shown, /\)\s*$|\)$/, `w=${width}: a bracketed figure is closed, got ${JSON.stringify(shown.slice(-24))}`);
        assert.ok(!/\d+$/.test(shown.replace(/.*\)/, '')), 'nothing is appended after the closing paren');
      }
    }
  });
}

test('a readout too wide for the row falls back to a shorter form', () => {
  setUiLang('zh');
  const long = `${uiText('context')} 47% (240k/512k)`;
  // At 20 columns only the percentage can fit; the long form must not be chosen.
  const bar = renderContextBar(segments, 240000, 512000, 20, long);
  const plain = strip(bar.text);
  assert.ok(visualWidth(plain) <= 20, `never overflows: ${visualWidth(plain)}`);
  assert.ok(!plain.includes('上下文'), 'the wide form was not used');
});
