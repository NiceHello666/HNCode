import fs from 'node:fs';
const f = 'hncode-gui/test/features.test.mjs';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  "  ['rail paging', app, 'SESSIONS_PER_PAGE'],",
  [
    "  ['rail paging', app, 'SESSIONS_PER_PAGE'],",
    "  ['transcript paging', app, 'loadEarlierMessages'],",
    "  ['scroll loads older rows', app, \"$('#chatBody').addEventListener('scroll'\"],",
  ].join('\n'),
);
fs.writeFileSync(f, s, 'utf8');
console.log('history paging covered');
