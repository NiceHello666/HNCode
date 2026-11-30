import fs from 'node:fs';
const p = fs.readFileSync('hncode-gui/src/preload.cjs', 'utf8');
const m = fs.readFileSync('hncode-gui/src/main.cjs', 'utf8');
console.log('preload remove:', p.includes('sessions:remove'));
console.log('main remove:', m.includes("'sessions:remove'"));
const L = m.split('\n');
L.forEach((l, i) => { if (/sessions:/.test(l)) console.log(i + 1, l.trim().slice(0, 100)); });
