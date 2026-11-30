import fs from 'node:fs';
const L = fs.readFileSync('hncode-gui/src/app.js', 'utf8').split('\n');
L.forEach((l, i) => {
  if (l.includes("text.startsWith('/')")) console.log(i + 1, JSON.stringify(l.trim()));
});
