import fs from 'node:fs';
const f = 'hncode-gui/src/style.css';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  '.convo-meta { font-size: 12px; color: var(--fg-faint); font-variant-numeric: tabular-nums; }',
  [
    '.convo-meta {',
    '  font-size: 12px; color: var(--fg-faint); font-variant-numeric: tabular-nums;',
    '  /* It is a button so the status panel is reachable, but it must not look like one. */',
    '  border: 0; background: none; padding: 0; cursor: pointer;',
    '}',
  ].join('\n'),
);
fs.writeFileSync(f, s, 'utf8');
console.log('convo-meta button reset');
