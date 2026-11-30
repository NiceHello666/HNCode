import fs from 'node:fs';
const f = 'hncode-gui/test/features.test.mjs';
let s = fs.readFileSync(f, 'utf8');
const html = fs.readFileSync('hncode-gui/src/index.html', 'utf8');
const extra = [
  "  ['session stats panel', html, 'id=\"statsPanel\"'],",
  "  ['session stats rendered', app, 'paintSessionStats'],",
].join('\n') + '\n';
const i = s.lastIndexOf('];');
s = s.slice(0, i) + extra + s.slice(i);
fs.writeFileSync(f, s, 'utf8');
console.log('stats covered');
