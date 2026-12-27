import test from 'node:test';
import assert from 'node:assert/strict';
import { spec, render, deriveStatus } from '../src/tools/todo.js';

const ctx = () => ({ todoState: [] });

test('replace assigns ids to every todo, children included', async () => {
  const c = ctx();
  const out = await spec.execute({ todos: [
    { title: 'port', status: 'pending', children: [
      { title: 'codex', status: 'pending' }, { title: 'dsh', status: 'pending' },
    ] },
    { title: 'solo', status: 'pending' },
  ] }, c);
  assert.match(out, /\[pending\] t1 port/);
  assert.match(out, /\[pending\] t2 codex/);
  assert.match(out, /\[pending\] t3 dsh/);
  assert.match(out, /\[pending\] t4 solo/);
});

test('update moves one todo by id without resending the list', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }, { title: 'b', status: 'pending' }] }, c);
  const out = await spec.execute({ action: 'update', in_progress: ['t2'] }, c);
  assert.match(out, /t2 b/);
  assert.equal(c.todoState[1].status, 'in_progress');
  assert.equal(c.todoState[0].status, 'pending');
});

test('a category derives its status from children, and update refuses it', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'grp', status: 'pending', children: [
    { title: 'k1', status: 'pending' }, { title: 'k2', status: 'pending' },
  ] }] }, c);
  assert.equal(c.todoState[0].status, 'pending');
  await spec.execute({ action: 'update', in_progress: ['t2'] }, c);
  assert.equal(c.todoState[0].status, 'in_progress');
  const refused = await spec.execute({ action: 'update', done: ['t1'] }, c);
  assert.match(refused, /category/);
  assert.equal(c.todoState[0].children[0].status, 'in_progress');
  await spec.execute({ action: 'update', done: ['t2', 't3'] }, c);
  assert.equal(c.todoState[0].status, 'done');
});

test('unknown id is a clear error naming the ids in use', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }] }, c);
  assert.match(await spec.execute({ action: 'update', done: ['t9'] }, c), /no todo with id/);
});

test('an update with no ids is refused', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }] }, c);
  assert.match(await spec.execute({ action: 'update' }, c), /at least one id/);
});

test('ids survive a replace that echoes them, new ones never collide', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }] }, c);
  assert.equal(c.todoState[0].id, 't1');
  await spec.execute({ todos: [{ title: 'a', status: 'in_progress', id: 't1' }, { title: 'b', status: 'pending' }] }, c);
  assert.equal(c.todoState[0].id, 't1');
  assert.equal(c.todoState[1].id, 't2');
});

test('a fresh replace restarts numbering at t1 instead of continuing past the old list', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a' }, { title: 'b' }, { title: 'c' }] }, c);
  assert.deepEqual(c.todoState.map((t) => t.id), ['t1', 't2', 't3']);
  await spec.execute({ todos: [{ title: 'x' }, { title: 'y' }] }, c);
  assert.deepEqual(c.todoState.map((t) => t.id), ['t1', 't2']);
});

test('deriveStatus reads a subtree', () => {
  assert.equal(deriveStatus({ title: 'x', status: 'done' }), 'done');
  assert.equal(deriveStatus({ title: 'g', status: 'x', children: [{ status: 'pending' }] }), 'pending');
  assert.equal(deriveStatus({ title: 'g', status: 'x', children: [{ status: 'in_progress' }] }), 'in_progress');
  assert.equal(deriveStatus({ title: 'g', status: 'x', children: [{ status: 'done' }] }), 'done');
});

test('one call moves both halves of a handoff, grouped by status', async () => {
  const c = ctx();
  await spec.execute({ todos: [
    { title: 'a', status: 'in_progress' },
    { title: 'b', status: 'pending' },
  ] }, c);
  const out = await spec.execute({ action: 'update', done: ['t1'], in_progress: ['t2'] }, c);
  assert.equal(c.todoState[0].status, 'done');
  assert.equal(c.todoState[1].status, 'in_progress');
  assert.match(out, /\[in_progress\] t2 b/);
});

test('a call with any unknown id changes nothing', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }, { title: 'b', status: 'pending' }] }, c);
  const out = await spec.execute({ action: 'update', in_progress: ['t1'], done: ['t9'] }, c);
  assert.match(out, /no todo with id "t9"/);
  assert.equal(c.todoState[0].status, 'pending');
});

test('status groups can move children under one category with different statuses', async () => {
  const c = ctx();
  await spec.execute({ todos: [
    { title: 'grp', status: 'pending', children: [
      { title: 'k1', status: 'pending' }, { title: 'k2', status: 'pending' },
    ] },
    { title: 'solo', status: 'pending' },
  ] }, c);
  await spec.execute({ action: 'update', done: ['t2'], in_progress: ['t3'], pending: ['t4'] }, c);
  assert.equal(c.todoState[0].children[0].status, 'done');
  assert.equal(c.todoState[0].children[1].status, 'in_progress');
  assert.equal(c.todoState[0].status, 'in_progress');
});
