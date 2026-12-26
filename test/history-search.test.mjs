import test from 'node:test';
import assert from 'node:assert/strict';
import { openHistorySearch, stepHistorySearch, closeHistorySearch } from '../src/history-search.js';

function state() {
  return {
    input: '', caret: 0,
    history: ['deploy to prod', 'run the full test suite', 'fix init.js error handling', 'deploy to staging'],
    historySearch: null,
  };
}

test('open seeds from composer text and jumps to the newest match', () => {
  const s = state();
  s.input = 'deploy';
  openHistorySearch(s);
  assert.ok(s.historySearch, 'search state open');
  assert.equal(s.input, 'deploy to staging', 'newest matching entry offered first');
});

test('ctrl+r again walks toward older entries', () => {
  const s = state();
  s.input = 'deploy';
  openHistorySearch(s);
  stepHistorySearch(s, 1);
  assert.equal(s.input, 'deploy to prod', 'next-older match');
  stepHistorySearch(s, 1);
  assert.equal(s.input, 'deploy to prod', 'no more matches: stays');
});

test('dedup: an exact text already offered is skipped', () => {
  const s = state();
  s.history = ['run tests', 'run tests', 'deploy'];
  s.input = 'run';
  openHistorySearch(s);
  assert.equal(s.input, 'run tests');
  stepHistorySearch(s, 1);
  assert.equal(s.input, 'run tests', 'duplicate entry skipped, no repeat offer');
});

test('typing refines the query and restarts from newest', () => {
  const s = state();
  s.input = 'deploy';
  openHistorySearch(s);
  s.historySearch.query = 'deploy to prod';
  s.historySearch.cursor = s.history.length;
  s.historySearch.tried.clear();
  stepHistorySearch(s, 0);
  assert.equal(s.input, 'deploy to prod');
});

test('cancel restores the composer draft', () => {
  const s = state();
  s.input = 'partial draft';
  s.caret = 7;
  openHistorySearch(s);
  closeHistorySearch(s, false);
  assert.equal(s.input, 'partial draft');
  assert.equal(s.caret, 7);
  assert.equal(s.historySearch, null);
});

test('commit keeps the found entry', () => {
  const s = state();
  s.input = 'deploy';
  openHistorySearch(s);
  closeHistorySearch(s, true);
  assert.equal(s.input, 'deploy to staging');
  assert.equal(s.historySearch, null);
});
