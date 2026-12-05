// `@` in the composer means a FILE, and only a file.
//
// WHY THIS FILE EXISTS
// --------------------
// Submitting a prompt that began with `@` was routed to a teammate instead of the model: the
// composer had a shortcut where `@name message` was written straight into that member's mailbox.
// It refused anything it could not read as a name plus text, so the two uses of `@` collided on
// the one the file list already owned — typing `@src/tui.js` answered "Use `@name message` to
// send straight to a member." and the prompt never reached the model.
//
// The shortcut is gone. Telling a member something is `/team msg <name> <text>`, which is the
// command the roster and the spawn confirmation both point at; the two spellings differed only
// in how likely each was to swallow a path.
//
// WHY THE ASSERTIONS READ THE SOURCE: the shortcut lived inside `submit`, a closure of
// `startTUI`, so nothing can import it. What is checked instead is the property that failed —
// `@` no longer returns early out of `submit` — plus the two routes that must survive it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.resolve('src/tui.js'), 'utf8');

/** The body of `submit`, from `if (!text)` up to the turn's own start. */
function submitHead() {
  const at = src.indexOf('async function submit(forceText) {');
  assert.ok(at > 0, 'submit is present');
  const empty = src.indexOf('if (!text) { renderFrame(); return; }', at);
  assert.ok(empty > at, 'submit bails on an empty prompt before anything else');
  // Measured from AFTER that line: its own `return;` is the one early exit that is meant to be there.
  const from = empty + 'if (!text) { renderFrame(); return; }'.length;
  const to = src.indexOf('if (!state.running) {', from);
  assert.ok(to > from, 'the turn begins after the prompt is accepted');
  return src.slice(from, to);
}

test('`@` no longer sends to a teammate from the composer', () => {
  // The exact shape that swallowed a path: any text starting with `@` was inspected as
  // `@member message`, and a path that is not that shape was REJECTED rather than passed on.
  assert.doesNotMatch(src, /text\.startsWith\('@'\)/,
    'no prompt is claimed by its first character');
  assert.doesNotMatch(src, /send straight to a member/,
    'and the refusal that told the user so is gone with it');
});

test('nothing before the turn refuses a prompt that begins with `@`', () => {
  // A prompt that starts with `@` has to reach the model like any other. An early return in this
  // stretch is the failure: the composer is cleared, nothing is sent, and the user sees a notice.
  const head = submitHead();
  assert.doesNotMatch(head, /\breturn;/, 'the prompt is not dropped between the empty check and the turn');
  assert.doesNotMatch(head, /notice\(/, 'and nothing is answered with a notice instead of a turn');
});

test('the workspace file list still owns `@`', () => {
  // The other half of the collision: the shortcut was fixed by removing it, not by narrowing it,
  // so the candidate list has to be the remaining meaning. `atQueryAt` decides what counts as a
  // mention, and `acceptMention` is what turns a chosen row into an `@path` token.
  assert.match(src, /function atQueryAt\(input\)/, 'the mention parser is present');
  assert.match(src, /function acceptMention\(\)/, 'and the accepter');
  assert.match(src, /slice\(0, hit\.at\) \+ '@' \+ it\.rel/, 'which writes an `@path`');
});

test('a message to a member still has a route', () => {
  // Removing the shortcut would otherwise remove the ability to steer a member mid-turn — the one
  // thing it did that the model cannot. `/team msg` is that route and it must stay.
  assert.match(src, /verb === 'msg' \|\| verb === 'message' \|\| verb === 'tell'/,
    '/team msg remains');
  assert.match(src, /writeToMailbox\(current\(\), t, \{ from: TEAM_LEAD_NAME, text: body \}\)/,
    'and it still writes the mailbox');
});

test('the confirmation after spawning a member points at the command that works', () => {
  // The hint is the advertisement for the feature. Leaving it on the removed spelling would send
  // every new member's first instruction into a prompt that now goes to the model.
  assert.doesNotMatch(src, /Message it: @/, 'the spawn hint does not use the removed shortcut');
  assert.match(src, /Message it: \/team msg /, 'it names the command instead');
});
