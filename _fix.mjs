import fs from 'node:fs';
const f = 'hncode-gui/src/command-runner.js';
let s = fs.readFileSync(f, 'utf8');

s = s.replace(
  '  return async function run(name, arg) {',
  '  // Synchronous on purpose: the caller uses the return value to decide whether the command',
  '  // was consumed here or should be left as a prompt for the model. An async function would',
  '  // always return a truthy Promise and swallow every command.',
  '  return function run(name, arg) {',
);
s = s.replace(
  "        await openSettings('appearance');",
  "        openSettings('appearance');",
);
s = s.replace(
  "        window.hncode.sessions.setMode(state.currentId, mode);",
  "        // Fire-and-forget: the dialog does not wait for a disk write before closing.",
  "        window.hncode.sessions.setMode(state.currentId, mode);",
);
fs.writeFileSync(f, s, 'utf8');
console.log('runner made synchronous');
