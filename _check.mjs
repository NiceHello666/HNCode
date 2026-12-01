import fs from 'node:fs';
const s = fs.readFileSync('hncode-gui/src/app.js', 'utf8');
const i = s.indexOf('function relativeTime');
console.log(s.slice(i, i + 400));
