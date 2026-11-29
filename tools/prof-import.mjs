// Which modules cost the most to import?
//
// Run with `node --experimental-loader`? No — the point is to measure the real import graph
// of the TUI, so this times each top-level import in turn by importing tui.js and watching
// the module registry grow.
import { performance } from 'node:perf_hooks';

const t0 = performance.now();
await import('../src/tui.js');
const total = performance.now() - t0;

// Every module is now in the cache; ask for the ones with a measurable cost by re-timing
// them one at a time is impossible (they are cached). Instead report the graph size, which
// is what the startup pays for.
const mods = Object.keys(await import('node:module').then((m) => ({ mods: m })));
console.log('tui.js import total:', Math.round(total), 'ms');

// The heavy modules, timed in a FRESH process each, is the honest way; this file prints
// the candidates that tui.js pulls in, so the caller can time them individually.
const src = await import('node:fs').then((fs) => fs.readFileSync('src/tui.js', 'utf8'));
const imports = [...src.matchAll(/^import .* from '\.\/([^']+)'/gm)].map((m) => m[1]);
console.log('direct imports:', imports.length);
console.log(imports.join(' '));
