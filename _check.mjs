import fs from 'node:fs';
const s = fs.readFileSync('hncode-gui/src/app.js', 'utf8');
const i = s.indexOf("turn.start(state.currentId");
console.log(s.slice(i - 180, i + 180));
