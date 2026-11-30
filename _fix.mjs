import fs from 'node:fs';
const f = 'hncode-gui/src/command-runner.js';
let s = fs.readFileSync(f, 'utf8');
s = s.replace(
  "export function createCommandRunner({ $, state, openSettings, refreshSessions, renderModelChip,\n  renderPermission, closeModelPopover, openSub, send }) {",
  "export function createCommandRunner({ $, state, openSettings, renderPermission,\n  closeModelPopover, openSub }) {",
);
fs.writeFileSync(f, s, 'utf8');
console.log('factory signature cleaned');
