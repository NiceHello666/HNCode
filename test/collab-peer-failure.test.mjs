// A peer that cannot complete its handshake must not leave anything running behind it.
//
// WHY THIS FILE EXISTS
// --------------------
// Two failures lived in the same place. `fail()` set `closed = true` and then destroyed the socket, and the
// `close` handler returned early on `closed` — so the sweep of `pending` requests never ran, and anything queued
// behind a failed handshake waited out its own timeout instead of being told what happened. Worse, `_waitFor`
// leaves a timer holding the messages that arrive DURING the connect; a failed handshake left that timer alive, so
// ten seconds later it fired, rejected, and REPLAYED its buffer — the same events delivered twice to a window that
// had already moved on.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { PeerConn } from '../src/collab-peer.js';

/** A TCP port that accepts and then says nothing: the handshake can never finish. */
function silentServer() {
  return new Promise((resolve) => {
    const server = net.createServer((s) => { s.on('error', () => {}); });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('a handshake that never completes rejects with a reason', async () => {
  const { server, port } = await silentServer();
  const events = [];
  const peer = new PeerConn({ host: '127.0.0.1', port, token: 'x', onEvent: (e) => events.push(e) });
  const started = Date.now();
  await assert.rejects(() => peer.open(), /no answer|did not answer|tls/);
  // It must not hang for the caller's own timeout.
  assert.ok(Date.now() - started < 20_000, 'the failure is reported, not waited out');
  peer.close();
  server.close();
});

test('a failed connect leaves no requests pending', async () => {
  const { server, port } = await silentServer();
  const peer = new PeerConn({ host: '127.0.0.1', port, token: 'x' });
  // A request queued BEFORE the handshake finishes: this is the case `fail()` used to leave hanging.
  const pending = peer.request('ping', {}, 30_000).then(
    () => 'resolved',
    (e) => 'rejected: ' + e.message,
  );
  await peer.open().catch(() => { /* expected to fail */ });
  // The pending request must have been settled by the failure, not left to time out.
  const outcome = await Promise.race([
    pending,
    new Promise((r) => setTimeout(() => r('STILL WAITING'), 1500)),
  ]);
  assert.match(String(outcome), /rejected/,
    'a request queued when the handshake failed must be told, not left to time out');
  peer.close();
  server.close();
});

test('a failed handshake does not replay buffered events later', async () => {
  const { server, port } = await silentServer();
  const events = [];
  const peer = new PeerConn({ host: '127.0.0.1', port, token: 'x', onEvent: (e) => events.push(e) });
  await peer.open().catch(() => { /* expected */ });
  const afterFail = events.length;
  // Nothing may arrive afterwards from a waiter that outlived the connection.
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(events.length, afterFail,
    'events were delivered after the handshake had already failed');
  peer.close();
  server.close();
});

test('closing a peer settles what was waiting on it', async () => {
  const { server, port } = await silentServer();
  const peer = new PeerConn({ host: '127.0.0.1', port, token: 'x' });
  const pending = peer.request('ping', {}, 30_000).then(
    () => 'resolved',
    (e) => 'rejected: ' + e.message,
  );
  await peer.open().catch(() => { /* expected */ });
  peer.close();
  const outcome = await Promise.race([
    pending,
    new Promise((r) => setTimeout(() => r('STILL WAITING'), 1500)),
  ]);
  assert.match(String(outcome), /rejected/);
  server.close();
});
