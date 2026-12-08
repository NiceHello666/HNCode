// What does the shimmer look like frame by frame on a SHORT row?
// The reader says a short tool name lights up one CELL at a time — a crawl of squares, not a sheen.
// This prints the brightness of each character per frame for a 4-char name, so the steps are countable.
import { lightAt } from '../src/animate.js';

const name = 'Read';
const n = name.length;
const STEP_MS = 150;          // TOOL_STEP_MS
const SWEEP_TICKS = 20;

// crossMs replica (module-private there)
const ENTRY_EXIT = 10;
const totalHalf = (n) => {
  const want = Math.max(2, Math.floor(n / 4)) + 2 * Math.max(2, Math.min(8, Math.round(n / 4)));
  return Math.min(want, Math.max(2, n - 1)) / 2;
};
const lightMargin = (n) => Math.max(1, Math.min(ENTRY_EXIT, Math.max(totalHalf(n), Math.ceil(n / 4))));
const cells = n + 2 * lightMargin(n);
const crossMs = cells * STEP_MS * (SWEEP_TICKS / 10);

console.log(`name="${name}" n=${n} margin=${lightMargin(n)} cells=${cells} crossMs=${crossMs}`);
console.log(`frames per crossing at 30fps: ${(crossMs / 33.3).toFixed(1)}`);

// Frame by frame: brightness of each of the 4 characters.
const frameMs = 1000 / 30;
const rows = [];
for (let f = 0; f < Math.round(crossMs / frameMs); f++) {
  const phase = f * frameMs;
  const b = [];
  for (let i = 0; i < n; i++) b.push(lightAt(phase, i, n, 'cosine', STEP_MS).toFixed(2));
  rows.push(b.join(' '));
}
console.log('\nbrightness per char (4 chars) per frame:');
rows.forEach((r, i) => console.log(String(i).padStart(3), r));
