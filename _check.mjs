import fs from 'node:fs';
const i18n = fs.readFileSync('hncode-gui/src/i18n.js', 'utf8');
const html = fs.readFileSync('hncode-gui/src/index.html', 'utf8');
const js = ['app.js', 'providers.js', 'questions.js', 'mention.js', 'session-actions.js', 'command-runner.js']
  .map((f) => fs.readFileSync('hncode-gui/src/' + f, 'utf8')).join('\n');
const defined = new Set([...i18n.matchAll(/'([a-zA-Z][\w.]*)'\s*:/g)].map((m) => m[1]));
const used = new Set();
for (const m of html.matchAll(/data-i18n(?:-ph|-title)?\s*=\s*"([^"]+)"/g)) used.add(m[1]);
for (const m of js.matchAll(/\bt\(\s*'([^']+)'/g)) used.add(m[1]);
let bad = 0;
for (const k of [...used].sort()) if (!defined.has(k)) { console.log('UNDEFINED:', k); bad++; }
console.log('used:', used.size, 'undefined:', bad);
