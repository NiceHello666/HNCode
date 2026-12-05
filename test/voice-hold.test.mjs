// Hold to dictate: the key going down opens the microphone, letting it up inserts the words
// AT THE CARET.
//
// Two things are pinned here, and both are behaviour a user notices immediately:
//
//   * the release of Ctrl+Shift+M has to reach the handler, which every other key's release
//     deliberately does not do — a second event for one press is how a menu opens twice;
//   * the transcript is INSERTED into the draft, never written over it. Dictating a
//     correction into a half-written message is the common case, and replacing what is
//     already there is the one thing a dictation key must never do.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const tuiSrc = fs.readFileSync(new URL('../src/tui.js', import.meta.url), 'utf8');
const { tokenize } = await import('../src/tui.js');

test('the release of c-s-m is reported, and only the release of c-s-m', () => {
  // KitKat/keyboard-protocol form: `CSI code;modifiers:event u`, event 1 press / 3 release.
  // 109 is `m`, modifiers 6 is Ctrl+Shift.
  const down = tokenize('\x1b[109;6u').tokens;
  const up = tokenize('\x1b[109;6:3u').tokens;
  assert.ok(down.some((t) => t.key === 'c-s-m'), `a press produces the key: ${JSON.stringify(down)}`);
  assert.ok(up.some((t) => t.key === 'c-s-m-up'), `a release produces its own token: ${JSON.stringify(up)}`);
});

test('every other key still drops its release', () => {
  // `c-s-v` uses the same modifier, and its release must stay invisible — otherwise one tap
  // pastes twice.
  const up = tokenize('\x1b[118;6:3u').tokens;
  assert.ok(!up.some((t) => t.key === 'c-s-v'), `no token on release: ${JSON.stringify(up)}`);
  assert.ok(!up.some((t) => String(t.key || '').endsWith('-up')), 'no synthetic release token');
});

test('the handler inserts at the caret instead of replacing the draft', () => {
  // The insertion is `slice(0, at) + add + slice(at)` over the EXISTING input, which is the
  // shape that keeps the draft. A handler that assigned `state.input = r.text` would pass a
  // test that only checked the transcript appeared.
  const at = tuiSrc.indexOf("t.key === 'c-s-m-up'");
  assert.ok(at > 0, 'the release handler exists');
  const body = tuiSrc.slice(at, at + 1200);
  assert.match(body, /state\.input\.slice\(0, at\) \+ add \+ state\.input\.slice\(at\)/,
    'the words are spliced into the draft at the remembered caret');
  assert.doesNotMatch(body, /state\.input = r\.text/, 'the draft is never overwritten');
});

test('the caret is remembered when the key goes down, not read when it comes up', () => {
  // The user may move the caret while speaking; the words belong where they started.
  const at = tuiSrc.indexOf("t.key === 'c-s-m'");
  const body = tuiSrc.slice(at, at + 2200);
  assert.match(body, /state\._voiceCaret = /, 'the caret is captured on the press');
  const upAt = tuiSrc.indexOf("t.key === 'c-s-m-up'");
  assert.match(tuiSrc.slice(upAt, upAt + 1400), /state\._voiceCaret \|\| 0/,
    'and used on the release');
});

test('holding the key does not start a second dictation', () => {
  // A held key arrives once as a press and then as the terminal's own auto-repeat. Each
  // repeat used to look like a fresh press, so the handler opened the microphone again on
  // every one — which is the notice that fills the screen while the key is held.
  const press = tokenize('\x1b[109;6u').tokens;
  const repeat = tokenize('\x1b[109;6:2u').tokens;
  const release = tokenize('\x1b[109;6:3u').tokens;

  assert.equal(press.length, 1);
  assert.equal(press[0].held, undefined, 'the first press is not a repeat');
  assert.equal(repeat.length, 1);
  assert.equal(repeat[0].held, true, 'the auto-repeat carries the flag');
  assert.equal(release[0].key, 'c-s-m-up', 'and the release still ends it');

  // The handler has to act on the flag: without this line the token would carry it for
  // nothing.
  assert.match(tuiSrc, /if \(t\.key === 'c-s-m' && t\.held\) return;/,
    'the press handler ignores the auto-repeat');
});
