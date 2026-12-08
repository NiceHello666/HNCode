// A function that a renderer calls must exist.
//
// WHAT BROKE
// ----------
// `renderChatLine` calls `chatIsMine`, and an edit that replaced the `paintChat` block removed `chatIsMine` with
// it. Nothing said so until a line was sent: the renderer threw a ReferenceError, `sendChat`'s catch swallowed it
// and showed "the message did not go out", and the line that HAD reached the server appeared nowhere. A function
// the source no longer contains cannot be found by reading it — this scans for the ones that are called.
//
// Only the names this file's own module declares are checked, and only those called from a renderer that builds
// the room. A name the page reaches through `window.hncode` is not declared here and is not a failure.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const APP = path.join(import.meta.dirname, '..', 'src', 'app.js');
const src = fs.readFileSync(APP, 'utf8');

/** Every name declared as a function, a const, a let or a class in this module. */
function declaredNames() {
  const names = new Set();
  const patterns = [
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g,
    /\bclass\s+([A-Za-z_$][\w$]*)/g,
  ];
  for (const re of patterns) {
    for (const m of src.matchAll(re)) names.add(m[1]);
  }
  return names;
}

/** The names called inside one function, by its `name(` occurrences. */
function callsIn(name) {
  const at = src.indexOf(`function ${name}(`);
  if (at < 0) return [];
  // To the matching brace.
  let depth = 0;
  let end = at;
  for (let i = at; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  const body = src.slice(at, end + 1);
  const out = new Set();
  for (const m of body.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) out.add(m[1]);
  return [...out];
}

test('every helper the room calls is declared in this module', () => {
  const declared = declaredNames();
  // What a browser and the language already provide. Anything else called here has to come from this file.
  const builtin = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function', 'await', 'yield', 'new',
    'String', 'Number', 'Boolean', 'Array', 'Object', 'Date', 'Math', 'JSON', 'Promise', 'Set', 'Map',
    'RegExp', 'Error', 'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'parseFloat', 'isNaN',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'atob', 'btoa',
    'console', 'localStorage', 'document', 'window', 'navigator', 'performance', 'crypto',
  ]);

  const helpers = ['renderChatLine', 'paintChatRows', 'paintChatSheet', 'paintChat', 'receiveChat', 'sendChat',
    'chatIsMine', 'chatMentionsMe', 'peerDisplayName', 'setPeerDisplayName'];

  const missing = [];
  for (const fn of helpers) {
    assert.ok(src.includes(`function ${fn}(`), `${fn} is declared`);
    for (const called of callsIn(fn)) {
      if (builtin.has(called) || declared.has(called)) continue;
      // A method call or a global the page provides is not a module-level function.
      if (src.includes(`${called}:`) || src.includes(`${called} =`)) continue;
      missing.push(`${fn}() -> ${called}()`);
    }
  }
  assert.deepEqual(missing, [], 'a helper called from the room is not declared in this module');
});
