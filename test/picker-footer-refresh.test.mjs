// Typing in a picker's search box must refresh its footer row.
//
// WHAT BROKE
// ----------
// A picker's footer describes the SELECTED ROW — `/model` uses it for the thinking level of the model under the
// cursor. Moving the cursor recomputed it; typing in the search box did not. Typing resets `sel` to 0 and filters
// the list, so the footer kept describing the model a keystroke ago: search for a model with no thinking control,
// and the row still offered `high` from the one you filtered away from. Choosing it then sent a level the model
// cannot take.
//
// The other half was on the commit path: picking a model read the footer BEFORE recomputing it, so the previous
// model's level was carried onto the new one. And `dropUnsupportedEffort` returned early when a model declared no
// levels at all, so the stale level survived a switch.
//
// These assertions are read from the source, because the picker lives inside `startTUI` and cannot be driven from
// a test without a terminal.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const TUI = path.join(import.meta.dirname, '..', 'src', 'tui.js');
const src = fs.readFileSync(TUI, 'utf8');

/** The body of one `if (...) { ... }` block starting at `at`, matched by brace depth. */
function blockAfter(at) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  return null;
}

test('every path that changes the picker query refreshes the footer', () => {
  // Each of these rewrites `pickerQuery` while a picker is open. All three must recompute the footer, or the row
  // on screen belongs to the item that is no longer selected.
  const paths = [
    ['backspace', 'state.pickerQuery = (state.pickerQuery || \'\').slice(0, -1);'],
    ['typing', 'state.pickerQuery = (state.pickerQuery || \'\') + t.ch;'],
    ['paste', 'state.pickerQuery = next;'],
  ];
  for (const [name, probe] of paths) {
    const at = src.indexOf(probe);
    assert.ok(at > 0, `${name}: the query is written somewhere`);
    // Two statements follow the assignment in each case; 400 characters covers them without reaching the next
    // unrelated branch.
    const near = src.slice(at, at + 400);
    assert.match(near, /refreshPickerFooter\(\)/, `${name} must refresh the footer after filtering the list`);
  }
});

test('refreshPickerFooter exists once and recomputes from the filtered list', () => {
  const defs = src.match(/function refreshPickerFooter\(/g) || [];
  assert.equal(defs.length, 1, 'one definition, so the three callers cannot drift apart');
  const at = src.indexOf('function refreshPickerFooter(');
  const body = blockAfter(at);
  assert.ok(body, 'the function has a body');
  assert.match(body, /pickerFiltered\(state\)/, 'it reads the row that is actually selected after filtering');
  assert.match(body, /footerFor\(/, 'it recomputes rather than leaving the old row in place');
});

test('picking a model recomputes the footer before reading its level', () => {
  const at = src.indexOf('applyModel(state, cfg, resolveModelArg(cfg, it.label));');
  assert.ok(at > 0, 'the model pick exists');
  // CRLF doubles every newline, so a fixed window cannot be trusted; cut at the NEXT
  // applyModel instead, which bounds the branch without guessing a byte count.
  const nextApply = src.indexOf('applyModel(', at + 10);
  const after = src.slice(at, nextApply > 0 ? nextApply : at + 3000);
  const refreshAt = after.indexOf('h.refreshPickerFooter()');
  const readAt = after.indexOf('const fo = state.picker && state.picker.footer;');
  assert.ok(refreshAt > 0, 'the footer is recomputed after the model changes');
  assert.ok(readAt > 0, 'the level is read from the footer');
  assert.ok(refreshAt < readAt, 'recomputed BEFORE it is read, or the previous model\'s level is carried over');
  // This branch lives in `dispatch`, which is MODULE level — a bare `refreshPickerFooter()` here is a
  // ReferenceError that kills the process mid-turn. It goes through the host, like every other name
  // `dispatch` reaches from inside `startTUI`; `sessHost` is exactly the binding it must NOT name.
  assert.ok(!/sessHost\.refreshPickerFooter\(\)/.test(after.slice(0, readAt)), 'reached through the host h, not sessHost');
  assert.ok(!/^\s*refreshPickerFooter\(\);$/m.test(after.slice(0, readAt)), 'and not by bare name');
});

test('a model that declares no thinking levels ends up with no level', () => {
  const at = src.indexOf('function dropUnsupportedEffort(');
  assert.ok(at > 0, 'the guard exists');
  const body = blockAfter(at);
  assert.ok(body, 'it has a body');
  // An empty list means the model has no grade to choose. Leaving the old one in place sent it anyway.
  assert.match(body, /if \(!Array\.isArray\(levels\) \|\| !levels\.length\) \{/, 'the empty case is handled');
  const emptyAt = body.indexOf('if (!Array.isArray(levels) || !levels.length) {');
  assert.ok(emptyAt > 0, 'the empty case exists');
  const emptyCase = body.slice(emptyAt, emptyAt + 200);
  assert.match(emptyCase, /state\.effort = 'off'/, 'the level is cleared, not kept');
  assert.match(emptyCase, /cfg\.effort = ''/, 'and the config no longer carries it');
});
