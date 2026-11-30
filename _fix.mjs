import fs from 'node:fs';
const f = 'hncode-gui/test/features.test.mjs';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  "  ['queue drains after a turn', app, 'setTimeout(drainQueue, 60)'],",
  [
    "  ['queue drains after a turn', app, 'setTimeout(drainQueue, 60)'],",
    "  ['the queue is not cleared when reopening a session', app, 'Do NOT clear the queue here'],",
  ].join('\n'),
);
fs.writeFileSync(f, s, 'utf8');
console.log('queue regression covered');
