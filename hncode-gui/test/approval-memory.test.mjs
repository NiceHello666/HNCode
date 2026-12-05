// The session approval memory must come from hncode's own helpers so the desktop and the TUI
// grant the same calls. Reusing a grant must still refuse destructive Bash commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const app = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'hncode-gui/src/main.cjs'), 'utf8');
const pre = fs.readFileSync(path.join(root, 'hncode-gui/src/preload.cjs'), 'utf8');

test('approval memory uses the shared helpers', () => {
  assert.ok(main.includes('isApprovedForSession'), 'check uses the shared predicate');
  assert.ok(main.includes('rememberApproval'), 'remember uses the shared helper');
  assert.ok(main.includes('isDestructiveCommand'), 'destructive check uses the shared helper');
  assert.ok(pre.includes('approvals:check'), 'check is bridged');
  assert.ok(app.includes('approvals.check'), 'renderer consults memory');
  assert.ok(app.includes('approvals.remember'), 'renderer records grants');
});
