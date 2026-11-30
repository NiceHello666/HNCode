import fs from 'node:fs';
const f = 'hncode-gui/src/preload.cjs';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  "    messages: (id) => ipcRenderer.invoke('sessions:messages', id),",
  "    messages: (id, limit, before) => ipcRenderer.invoke('sessions:messages', id, limit, before),",
);
fs.writeFileSync(f, s, 'utf8');
console.log('messages bridge forwards paging');
