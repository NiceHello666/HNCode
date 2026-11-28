// Two rules that are easy to break by accident.
//
// 1. A BACKGROUND TASK HAS NO DEFAULT LIMIT. It was started because it takes a while; a
//    ten-minute clock nobody asked for killed builds and test suites that were still
//    doing their work. A limit applies only when the caller passes one.
//
// 2. THE STRUCTURAL MARKER IS VISIBLE ON A DARK PAGE. The `↳` that says "this belongs to
//    the line above" inherited the result's grey, which on a dark background made it a
//    smudge in the margin rather than a marker.

import test from 'node:test';
import assert from 'node:assert/strict';

const { spec: bashSpec } = await import('../src/tools/bash.js');
const { setTheme, C } = await import('../src/colors.js');

test('a background task with no timeout is not killed on a clock', async () => {
  const ctx = { tasks: {} };
  // A command that would outlive any default limit we might still be carrying.
  const out = await bashSpec.execute(
    { command: 'sleep 2', description: 'probe', run_in_background: true },
    { ...ctx, workspace: process.cwd() },
  );
  assert.match(String(out), /Background task/, 'the task started');
  const id = String(out).match(/Background task (\S+)/)[1];
  const task = ctx.tasks[id];
  assert.ok(task, 'the task is in the registry');
  // Wait for it to finish on its own: a limit would have killed it and marked it timed
  // out instead.
  await new Promise((r) => setTimeout(r, 3500));
  assert.notEqual(task.status, 'timed_out', `the task was not killed (status ${task.status})`);
  assert.equal(task.status, 'completed', 'the task finished by itself');
});

test('the marker colour is brighter than the body grey on a dark theme', () => {
  setTheme('dark');
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const rgbOf = (code) => (String(code).match(/38;2;(\d+);(\d+);(\d+)/) || []).slice(1).map(Number);
  assert.ok(C.marker, 'the marker colour is set');
  const markerRgb = rgbOf(C.marker);
  const grayRgb = rgbOf(C.gray);
  const fgRgb = rgbOf(C.fg);
  assert.equal(markerRgb.length, 3, `the marker is a truecolour: ${C.marker}`);
  assert.ok(lum(markerRgb) > lum(grayRgb),
    `the marker is brighter than the grey (${lum(markerRgb)} vs ${lum(grayRgb)})`);
  assert.ok(lum(markerRgb) < lum(fgRgb),
    `the marker stays quieter than the text (${lum(markerRgb)} vs ${lum(fgRgb)})`);
});

test('the marker colour is derived for a light theme too', () => {
  setTheme('light');
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const rgbOf = (code) => (String(code).match(/38;2;(\d+);(\d+);(\d+)/) || []).slice(1).map(Number);
  const markerRgb = rgbOf(C.marker);
  const grayRgb = rgbOf(C.gray);
  assert.equal(markerRgb.length, 3, `the marker is a truecolour: ${C.marker}`);
  assert.ok(lum(markerRgb) > lum(grayRgb),
    `on a light page the marker is still visible (${lum(markerRgb)} vs ${lum(grayRgb)})`);
  setTheme('dark');
});
