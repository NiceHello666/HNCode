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
  const out = await spec.execute({ action: 'update', id: 't2', status: 'in_progress' }, c);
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
  // active child lifts the category
  await spec.execute({ action: 'update', id: 't2', status: 'in_progress' }, c);
  assert.equal(c.todoState[0].status, 'in_progress');
  // setting the category directly is refused
  const refused = await spec.execute({ action: 'update', id: 't1', status: 'done' }, c);
  assert.match(refused, /category/);
  assert.equal(c.todoState[0].children[0].status, 'in_progress');
  // all children done -> category done
  await spec.execute({ action: 'update', id: 't2', status: 'done' }, c);
  await spec.execute({ action: 'update', id: 't3', status: 'done' }, c);
  assert.equal(c.todoState[0].status, 'done');
});

test('unknown id and bad status are clear errors', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }] }, c);
  assert.match(await spec.execute({ action: 'update', id: 't9', status: 'done' }, c), /no todo with id/);
  assert.match(await spec.execute({ action: 'update', id: 't1', status: 'nope' }, c), /invalid status/);
});

test('ids survive a replace that echoes them, new ones never collide', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }] }, c);
  assert.equal(c.todoState[0].id, 't1');
  await spec.execute({ todos: [{ title: 'a', status: 'in_progress', id: 't1' }, { title: 'b', status: 'pending' }] }, c);
  assert.equal(c.todoState[0].id, 't1', 'echoed id kept');
  assert.equal(c.todoState[1].id, 't2', 'new id continues past the taken one');
});

test('deriveStatus reads a subtree', () => {
  assert.equal(deriveStatus({ title: 'x', status: 'done' }), 'done');
  assert.equal(deriveStatus({ title: 'g', status: 'x', children: [{ status: 'pending' }] }), 'pending');
  assert.equal(deriveStatus({ title: 'g', status: 'x', children: [{ status: 'in_progress' }] }), 'in_progress');
  assert.equal(deriveStatus({ title: 'g', status: 'x', children: [{ status: 'done' }] }), 'done');
});

test('a batch update does the handoff in one call, with mixed statuses', async () => {
  const c = ctx();
  await spec.execute({ todos: [
    { title: 'a', status: 'in_progress' },
    { title: 'b', status: 'pending' },
  ] }, c);
  const out = await spec.execute({ action: 'update', updates: [
    { id: 't1', status: 'done' },
    { id: 't2', status: 'in_progress' },
  ] }, c);
  assert.equal(c.todoState[0].status, 'done');
  assert.equal(c.todoState[1].status, 'in_progress');
  assert.match(out, /\[in_progress\] t2 b/);
});

test('a batch with any invalid entry changes nothing', async () => {
  const c = ctx();
  await spec.execute({ todos: [{ title: 'a', status: 'pending' }, { title: 'b', status: 'pending' }] }, c);
  const out = await spec.execute({ action: 'update', updates: [
    { id: 't1', status: 'in_progress' },
    { id: 't9', status: 'done' },
  ] }, c);
  assert.match(out, /no todo with id "t9"/);
  assert.equal(c.todoState[0].status, 'pending', 'the valid half was not applied');
});

test('a batch can move children under one category with different statuses', async () => {
  const c = ctx();
  await spec.execute({ todos: [
    { title: 'grp', status: 'pending', children: [
      { title: 'k1', status: 'pending' }, { title: 'k2', status: 'pending' },
    ] },
    { title: 'solo', status: 'pending' },
  ] }, c);
  await spec.execute({ action: 'update', updates: [
    { id: 't2', status: 'done' },
    { id: 't3', status: 'in_progress' },
    { id: 't4', status: 'pending' },
  ] }, c);
  assert.equal(c.todoState[0].children[0].status, 'done');
  assert.equal(c.todoState[0].children[1].status, 'in_progress');
  assert.equal(c.todoState[0].status, 'in_progress', 'category derived from the batch');
});
