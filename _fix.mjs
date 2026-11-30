import fs from 'node:fs';
const f = 'hncode-gui/src/app.js';
const L = fs.readFileSync(f, 'utf8').split('\n');
const at = L.findIndex((l) => l.trim() === "if (text.startsWith('/')) {");
if (at < 0) throw new Error('slash branch not found');
L.splice(at + 1, 0,
  '    // A command typed during a turn waits like any other line; starting a second turn',
  '    // while the first holds the session would interleave two runs.',
  '    if (state.activeTurn) {',
  '      state.queued.push(text);',
  "      input.value = '';",
  "      input.style.height = '';",
  '      renderQueue();',
  '      return;',
  '    }',
);
fs.writeFileSync(f, L.join('\n'), 'utf8');
console.log('slash commands now queue');
