// A mermaid block must become a diagram, not a wall of source.
//
// WHAT BROKE
// ----------
// The mermaid renderer is loaded on first use, so the first frame of a diagram draws its
// SOURCE and the module arrives a moment later. The design was "the next frame draws the
// diagram" — but nothing asked for that frame. The renderer is a pure function and cannot
// repaint itself, and no repaint was requested, so the source stayed on screen for the
// rest of the session: the diagram never appeared at all.
//
// The fix is a repaint hook: the renderer announces that it is ready and the TUI asks for
// a frame.

import test from 'node:test';
import assert from 'node:assert/strict';

const md = await import('../src/markdown.js');

test('the renderer announces that mermaid is ready', async () => {
  let called = 0;
  md.onMermaidReady(() => { called++; });
  // The module is loaded on the first mermaid block, so drawing one is what triggers it.
  const src = 'graph TD\n  A[Start] --> B[End]';
  const first = md.renderMdText('```mermaid\n' + src + '\n```', 80, '\x1b[37m', '\x1b[36m');
  // Wait for the load to finish.
  for (let i = 0; i < 100 && !called; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(called > 0, 'the renderer asked for a repaint when the module arrived');
  // The first frame is the source; that is the documented fallback, and it is what makes
  // the repaint necessary.
  const plain = first.join('\n');
  assert.ok(plain.includes('graph TD'), `the first frame shows the source: ${plain.slice(0, 80)}`);
});

test('a second render draws the diagram, once the module is loaded', async () => {
  const src = 'graph TD\n  A[Start] --> B[End]';
  // Let the module load.
  await new Promise((r) => setTimeout(r, 300));
  const rows = md.renderMdText('```mermaid\n' + src + '\n```', 80, '\x1b[37m', '\x1b[36m');
  const plain = rows.join('\n');
  assert.ok(!plain.includes('graph TD'),
    `the diagram replaced the source: ${plain.slice(0, 200)}`);
  assert.ok(rows.length > 1, 'the diagram is drawn on more than one line');
});
