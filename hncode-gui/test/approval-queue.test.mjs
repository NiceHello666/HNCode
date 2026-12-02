// The approval queue is a shape, not a behaviour the suite can drive without a model: a second
// request must not overwrite the first dialog. This asserts the shape so a later edit that assigns
// `state.approval` directly fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const app = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');

test('approval requests queue when a dialog is already up', () => {
  assert.match(app, /const pendingApprovals = \[\];/);
  assert.match(app, /function showApproval\(sessionId, event\) \{[\s\S]{0,400}pendingApprovals\.push\(req\)/);
  assert.match(app, /function paintApproval\(req\)/);
});

test('answering one request surfaces the next', () => {
  assert.match(app, /function showNextApproval\(\)/);
  const answer = app.slice(app.indexOf('function answerApproval('));
  assert.match(answer.slice(0, 900), /showNextApproval\(\)/);
});

test('a timeout also advances the queue rather than dropping it', () => {
  const timer = app.slice(app.indexOf('state.approvalTimer = setTimeout('));
  assert.match(timer.slice(0, 500), /showNextApproval\(\)/);
});

test('switching sessions drops the queue with the visible request', () => {
  const open = app.slice(app.indexOf('async function openSession('));
  assert.match(open.slice(0, 3000), /pendingApprovals\.length = 0;/);
});
test('a second question queues instead of replacing the first', () => {
  const q = fs.readFileSync(path.join(root, 'hncode-gui/src/questions.js'), 'utf8');
  assert.match(q, /const queuedQuestions = \[\];/);
  assert.match(q, /if \(session\) \{ queuedQuestions\.push/);
  assert.match(q, /function showNextQuestion\(\)/);
});

test('finishing a question advances the queue, and so does an empty one', () => {
  const q = fs.readFileSync(path.join(root, 'hncode-gui/src/questions.js'), 'utf8');
  const finish = q.slice(q.indexOf('function finish('));
  assert.match(finish.slice(0, 500), /showNextQuestion\(\)/);
  const empty = q.slice(q.indexOf('if (!Array.isArray(questions)'));
  assert.match(empty.slice(0, 300), /showNextQuestion\(\)/);
});
test('the question dialog keeps its delivery across questions', () => {
  const q = fs.readFileSync(path.join(root, 'hncode-gui/src/questions.js'), 'utf8');
  const finish = q.slice(q.indexOf('function finish('));
  assert.doesNotMatch(finish.slice(0, 400), /onDone = null/);
  const cancel = q.slice(q.indexOf('function cancel('));
  assert.doesNotMatch(cancel.slice(0, 400), /onDone = null/);
});
test('deleting the open session drops every pending decision', () => {
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const del = app2.slice(app2.indexOf("t('confirm.delete')"));
  const branch = del.slice(del.indexOf('state.currentId = null;'), del.indexOf('state.currentId = null;') + 700);
  assert.match(branch, /state\.approval = null;/);
  assert.match(branch, /pendingApprovals\.length = 0;/);
  assert.match(branch, /questionDialog\.cancel\(\)/);
});
test('a turn that ends clears the decision it was waiting on', () => {
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  for (const name of ['async function onTurnDone(', 'function onTurnError(']) {
    const body = app2.slice(app2.indexOf(name));
    const head = body.slice(0, 1200);
    assert.match(head, /state\.approval = null;/, name + ' clears the visible request');
    assert.match(head, /pendingApprovals\.length = 0;/, name + ' clears the queue');
  }
});
