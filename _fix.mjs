import fs from 'node:fs';
const f = 'hncode-gui/src/app.js';
let s = fs.readFileSync(f, 'utf8');
s = s.replace('function onTurnDone({ sessionId, finalId }) {', 'async function onTurnDone({ sessionId, finalId }) {');
fs.writeFileSync(f, s, 'utf8');
console.log('onTurnDone made async');
