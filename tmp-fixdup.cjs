const fs = require('fs');
const file = 'D:/hncode/hncode-gui/src/app.js';
const src = fs.readFileSync(file, 'utf8');
const eol = src.includes('\r\n') ? '\r\n' : '\n';
const lines = src.split(/\r?\n/);

// 找重复的 `if (collab) {` 块（7474 与 7480 附近的两组），删第二组
let dupStart = -1;
let seen = 0;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].trim() === 'if (collab) {') {
    seen++;
    if (seen === 2) { dupStart = i; break; }
  }
}
if (dupStart >= 0) {
  // 第二组后面紧跟的 renderEffortList(); openSub(null); } 是第一组的结尾，删掉重复段直到 renderEffortList 之前
  let end = dupStart;
  while (end < lines.length && lines[end].trim() !== 'renderEffortList();') end++;
  lines.splice(dupStart, end - dupStart);
}

fs.writeFileSync(file, lines.join(eol));
console.log('dedup done, removed', dupStart >= 0 ? 'yes' : 'no');
