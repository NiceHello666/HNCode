import fs from 'node:fs';
const f = 'hncode-gui/test/features.test.mjs';
let s = fs.readFileSync(f, 'utf8');
const pre = fs.readFileSync('hncode-gui/src/preload.cjs', 'utf8');
const extra = "  ['paging args reach the main process', pre, \"messages: (id, limit, before)\"],\n";
const i = s.lastIndexOf('];');
s = s.slice(0, i) + extra + s.slice(i);
fs.writeFileSync(f, s, 'utf8');
console.log('paging bridge covered');
