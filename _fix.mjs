import fs from 'node:fs';
const f = 'hncode-gui/src/app.js';
const L = fs.readFileSync(f, 'utf8').split('\n');

const at = L.findIndex((l, i) => i > 700 && l.includes('state.permission = opt.id;'));
if (at < 0) throw new Error('permission assignment not found');
// Replace from the assignment through the `if (... new-)` closing brace.
let end = at;
while (end < L.length && !L[end].includes('sessions.setMode(state.currentId, opt.id);')) end++;
if (end >= L.length) throw new Error('setMode call not found');
// The next line is the `}` of the if block.
L.splice(at, end - at + 2,
  '        state.permission = opt.id;',
  "        localStorage.setItem('hncode.permission', opt.id);",
  '        // The TUI writes the mode into the session; do the same so a resumed session starts',
  '        // in the same mode. Fire-and-forget: no need to block the dialog on a disk write.',
  "        if (state.currentId && !String(state.currentId).startsWith('new-')) {",
  '          window.hncode.sessions.setMode(state.currentId, opt.id);',
  '        }',
);
fs.writeFileSync(f, L.join('\n'), 'utf8');
console.log('permission handler rewritten');
