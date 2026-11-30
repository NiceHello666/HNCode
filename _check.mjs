import fs from 'node:fs';
const s = fs.readFileSync('src/index.js', 'utf8');
const i = s.indexOf('async function runPrompt(');
const j = s.indexOf('async function startTui', i);
const seg = s.slice(i, j);
for (const k of ['yolo', 'auto', 'permission']) console.log(k + ':', seg.includes(k));
