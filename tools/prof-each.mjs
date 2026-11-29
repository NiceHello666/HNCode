import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const src = fs.readFileSync('src/tui.js', 'utf8');
const imports = [...src.matchAll(/^import .* from '\.\/([^']+)'/gm)].map((m) => m[1]);
const uniq = [...new Set(imports)];

const rows = [];
for (const rel of uniq) {
  // Each module times in a FRESH process, so the cache from a previous one cannot flatter it.
  const code = `const t=process.hrtime.bigint();await import('./src/${rel}');console.log(Number(process.hrtime.bigint()-t)/1e6)`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60000 });
  const ms = parseFloat(String(r.stdout || '').trim());
  if (Number.isFinite(ms)) rows.push([rel, ms]);
}
rows.sort((a, b) => b[1] - a[1]);
console.log('heaviest single-module imports (ms, fresh process each):');
for (const [rel, ms] of rows.slice(0, 18)) console.log(`  ${ms.toFixed(0).padStart(5)}  ${rel}`);
console.log('sum', rows.reduce((n, r) => n + r[1], 0).toFixed(0), 'ms over', rows.length, 'modules');
