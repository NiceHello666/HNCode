// The client half of the session protocol.
//
// It connects to `hncode serve`, keeps the connection, and turns the protocol into the two
// things a front end needs: a request that gets an answer, and a stream of events that arrives
// on its own.
//
// WHY NOT A FRESH PROCESS PER TURN
// --------------------------------
// Starting `hncode -p` per message re-reads the config, re-loads every plugin and re-parses the
// session file for every line typed, and then exits — so nothing survives, a turn cannot be
// talked to while it runs, and stopping means killing a process that may not have finished
// writing. This connects once and stays.

import net from 'node:net';
import { requestMessage } from './protocol.js';

/**
 * A connection to the resident server.
 *
 * `onEvent(name, payload)` is called for every protocol event; `onClose(reason)` when the
 * connection goes away for any reason, so the caller can reconnect rather than sit on a dead
 * socket believing a turn is still running.
 */
export class SessionClient {
  constructor({ socketPath, onEvent, onClose } = {}) {
    this.socketPath = socketPath;
    this.onEvent = onEvent || (() => {});
    this.onClose = onClose || (() => {});
    this.socket = null;
    this.buf = '';
    this.pending = new Map();   // id -> { resolve, reject, timer }
    this.seq = 0;
    this.closed = false;
    this.sessionId = '';
  }

  /** Connect and wait until the socket is up. */
  connect() {
    if (this.socket) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const sock = net.connect(this.socketPath);
      let settled = false;
      sock.once('connect', () => {
        settled = true;
        this.socket = sock;
        this.closed = false;
        resolve();
      });
      sock.once('error', (e) => {
        if (!settled) { settled = true; reject(e); return; }
        this._fail(e && e.message ? e.message : 'socket error');
      });
      sock.on('close', () => this._fail('closed'));
      sock.setNoDelay(true);
      sock.on('data', (chunk) => this._onData(chunk));
    });
  }

  _onData(chunk) {
    this.buf += chunk.toString('utf8');
    let nl;
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'reply') {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || 'request failed'));
      } else if (msg.type === 'event' && msg.event) {
        try { this.onEvent(msg.event.type, msg.event); } catch { /* a listener must not break the stream */ }
      } else if (msg.type === 'error') {
        try { this.onEvent('error', { type: 'error', error: msg.error }); } catch { /* as above */ }
      }
    }
  }

  /** Reject every waiting request: their answers are never coming. */
  _fail(reason) {
    if (this.closed) return;
    this.closed = true;
    this.socket = null;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason || 'disconnected'));
    }
    this.pending.clear();
    try { this.onClose(reason); } catch { /* the caller's own problem */ }
  }

  /** Send one request and wait for its answer. */
  request(op, payload = {}, timeoutMs = 30_000) {
    if (!this.socket) return Promise.reject(new Error('not connected'));
    const id = `r${++this.seq}`;
    const msg = requestMessage(id, op, payload);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`no answer to ${op}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.write(JSON.stringify(msg) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  /**
   * Watch one conversation.
   *
   * The answer is the session's CURRENT state — its messages, its mode, whether a turn is
   * running — so a window that opens an existing conversation draws it instead of waiting for
   * the next event.
   */
  async open(sessionId, workspace) {
    const payload = { sessionId: sessionId || '' };
    // THE FOLDER THE CALLER WANTS THIS CONVERSATION TO WORK IN. Omitted means "whatever the record
    // already says" — a caller reopening a conversation is not asking to move it.
    if (workspace) payload.workspace = String(workspace);
    const state = await this.request('open', payload);
    if (state && state.id) this.sessionId = state.id;
    return state;
  }

  submit(text) { return this.request('submit', { text }, 15_000); }
  dispatch(cmd, arg) { return this.request('dispatch', { cmd, arg }, 60_000); }
  interrupt() { return this.request('interrupt', {}); }
  enqueue(text) { return this.request('enqueue', { text }); }
  setMode(mode) { return this.request('set_mode', { mode }); }
  /** Ask the server to re-read config.toml, after the window changed the model. */
  reloadConfig() { return this.request('reload_config', {}, 10_000); }
  approve(target, approved) { return this.request('approve', { target, approved }); }
  answerTo(target, answers) { return this.request('answer', { target, answers }); }

  close() {
    if (this.socket) { try { this.socket.end(); } catch { /* gone */ } }
    this._fail('closed by caller');
  }
}
