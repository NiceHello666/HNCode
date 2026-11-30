import fs from 'node:fs';
const f = 'hncode-gui/package-lock.json';
const lock = JSON.parse(fs.readFileSync(f, 'utf8'));
if (lock.name === 'hncode-gui') lock.name = 'hncode-desktop';
if (lock.packages && lock.packages[''] && lock.packages[''].name === 'hncode-gui') {
  lock.packages[''].name = 'hncode-desktop';
}
fs.writeFileSync(f, JSON.stringify(lock, null, 2) + '\n', 'utf8');
console.log('lock root name aligned');
