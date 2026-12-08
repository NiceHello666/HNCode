// A translated element keeps the icon it carries.
//
// WHAT BROKE
// ----------
// `applyLang` wrote the translation with `n.textContent = …`, and `textContent` replaces EVERY child. The rail's
// buttons carry an SVG as well as a word, so the first time a language was applied the icons were gone: seven
// icons in the markup, none on screen, and no error anywhere — the buttons simply had their labels and nothing
// else. A renderer cannot tell the difference between "no icon was written" and "the icon was removed after".

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const APP = path.join(import.meta.dirname, '..', 'src', 'app.js');
const src = fs.readFileSync(APP, 'utf8');

test('applying a language does not discard an element\'s icon', () => {
  const at = src.indexOf("document.querySelectorAll('[data-i18n]').forEach(");
  assert.ok(at > 0, 'the translation pass exists');
  const block = src.slice(at, at + 900);

  assert.match(block, /n\.querySelector\('svg'\)/, 'it checks for an icon before replacing the content');
  assert.match(block, /n\.textContent = t\(/, 'the plain path is still there for elements with no icon');
  assert.match(block, /createTextNode\(t\(/, 'the label is written as a text node so the icon is not removed');
});

test('every element that carries an icon is translated through the icon-aware pass', () => {
  // An element with `data-i18n` AND an svg child is the one at risk. The markup says which those are, so the
  // list comes from index.html rather than from a guess about which ids matter.
  const HTML = path.join(import.meta.dirname, '..', 'src', 'index.html');
  const html = fs.readFileSync(HTML, 'utf8');

  const atRisk = [];
  // A button or label whose opening tag has data-i18n and whose content holds an svg.
  for (const m of html.matchAll(/<(\w+)[^>]*\bdata-i18n="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    if (/<svg/.test(m[3])) atRisk.push(m[2]);
  }
  assert.ok(atRisk.length > 0, 'the markup has at least one translated element with an icon');

  // Each of them must survive: the icon stays, the word is written beside it.
  for (const key of atRisk) {
    assert.ok(!/\bn\.textContent = t\(n\.dataset\.i18n\);\s*\}\);/.test(src),
      `translating ${key} must not replace the element's children wholesale`);
  }
});

test('the nav icons are still in the markup', () => {
  // The pass above only protects icons that exist. If a refactor drops them from index.html, the protection is
  // silently protecting nothing.
  const HTML = path.join(import.meta.dirname, '..', 'src', 'index.html');
  const html = fs.readFileSync(HTML, 'utf8');
  for (const id of ['newSession', 'openMcp', 'openPlugins', 'openSkills', 'openSchedule', 'openCollab', 'openSettings']) {
    const re = new RegExp(`<button[^>]*id="${id}"[^>]*>[\\s\\S]{0,80}?<svg[^>]*class="rail-ico"`);
    assert.match(html, re, `${id} still carries its icon`);
  }
});
