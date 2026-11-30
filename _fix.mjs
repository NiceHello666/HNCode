import fs from 'node:fs';
const f = 'hncode-gui/src/command-runner.js';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  `      case 'context':
      case 'usage':
      case 'stats':
      case 'cost':
        // Their data arrives on the context event and the ring opens the panel. A typed command
        // still goes to the model, which can explain the numbers in prose.
        return false;`,
  [
    "      case 'context':",
    "        // Same panel the ring opens; the data arrived on the context event.",
    "        $('#ctxRing').click();",
    '        return true;',
    "      case 'usage':",
    "      case 'stats':",
    "      case 'cost':",
    '        // No separate panel yet; leave these as prompts where the model can report them.',
    '        return false;',
  ].join('\n'),
);
fs.writeFileSync(f, s, 'utf8');

// Remove the ones the runner does not consume from the palette's native set.
const a = 'hncode-gui/src/command-runner.js';
let t = fs.readFileSync(a, 'utf8');
t = t.replace(
  "  'context', 'usage', 'stats', 'cost',",
  "  'context',",
);
fs.writeFileSync(a, t, 'utf8');
console.log('context command opens the panel');
