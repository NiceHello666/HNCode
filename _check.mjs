import fs from 'node:fs';
const L = fs.readFileSync('hncode-gui/src/main.cjs', 'utf8').split('\n');
const i = L.findIndex((l) => l.includes("ipcMain.handle('sessions:list'"));
for (let k = i; k < i + 25; k++) console.log(k + 1, (L[k] || '').slice(0, 100));
