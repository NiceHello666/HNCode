// The failure predicate is shared by the terminal and the event stream the desktop reads. Its
// list is the whole point: a prefix missing from it makes a refused call look like a success.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFailureResult, failureReason } from '../src/tool-status.js';

test('a refused Edit is a failure', () => {
  // The exact shape Edit returns when its staleness guard fires — this is the one the desktop's
  // own regex used to miss, so the card showed a green dot over text saying it refused.
  assert.equal(isFailureResult('Edit rejected: read the file first', 'Edit'), true);
});

test('the other tool prefixes count too', () => {
  for (const text of [
    'Error: old_string not found in a.js',
    'Error reading a.txt: ENOENT',
    'Cannot read: a.txt appears to be binary',
    'Path outside workspace: /etc/passwd',
    '[error: something went wrong]',
  ]) {
    assert.equal(isFailureResult(text, 'Read'), true, text);
  }
});

test('a non-zero exit code marks a Bash call failed', () => {
  assert.equal(isFailureResult('ok\n[exit code: 1]', 'Bash'), true);
  assert.equal(isFailureResult('ok\n[exit code: 0]', 'Bash'), false);
});

test('ordinary output is not a failure', () => {
  assert.equal(isFailureResult('Edited a.js: replaced 1 occurrence(s).', 'Edit'), false);
  assert.equal(isFailureResult('1\tconst a = 1;', 'Read'), false);
});

test('the reason names the tool only when there is one', () => {
  assert.match(failureReason('Edit rejected: read the file first', 'Edit'), /Edit rejected/);
  assert.equal(failureReason('Edit rejected: whatever', 'Bash'), '');
});
