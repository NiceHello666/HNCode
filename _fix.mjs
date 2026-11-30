import fs from 'node:fs';
const f = 'hncode-gui/src/index.html';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  'id="convoMeta" type="button" title="Session details"',
  'id="convoMeta" type="button" title="Session details" data-i18n-title="stats.title"',
);
fs.writeFileSync(f, s, 'utf8');
console.log('stats tooltip translated');
