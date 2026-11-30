import fs from 'node:fs';
const L = fs.readFileSync('src/tui.js', 'utf8').split('\n');
const i = L.findIndex((l) => l.includes("case 'copy':"));
for (let k = i; k < i + 16; k++) console.log(k + 1, (L[k] || '').slice(0, 105));
