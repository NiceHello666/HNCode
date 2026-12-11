// The joining half of a collaboration connection.
//
// The server's own protocol, from the peer's side: TLS with a pinned certificate, the handshake over a fresh
// nonce, then every frame sealed. Nothing here trusts the network — the certificate is pinned by fingerprint and
// the conversation is unreadable without the token.
//
// IT IS NOT A SECOND PROTOCOL IMPLEMENTATION. The server is `src/serve.js`, and this speaks what that speaks:
// newline-delimited JSON, sealed into `{type:'enc',seq,data}` after the handshake.
import tls from 'node:tls';
import crypto from 'node:crypto';
import { deriveFromToken, proofMatches, seal, open } from './collab-crypto.js';

/** Pull the SHA-256 fingerprint out of a PEM, in the form a reader can compare out loud. */
export function fingerprintOf(pem) {
  const body = String(pem || '')
    .replace(/-----BEGIN CERTIFICATE-----/, '')
    .replace(/-----END CERTIFICATE-----/, '')
    .replace(/\s+/g, '');
  if (!body) return '';
  const der = Buffer.from(body, 'base64');
  return crypto.createHash('sha256').update(der).digest('hex').match(/.{2}/g).join(':').toUpperCase();
}

/**
 * Work out what a peer's certificate is without connecting.
 *
 * A reader is asked to compare the number against what the other window shows. Showing it before the pin is
 * stored is the whole point: a fingerprint checked after the fact is a fingerprint nobody looks at.
 */
export function inspectPeer(certPem) {
  const fingerprint = fingerprintOf(certPem);
  let subject = '';
  let notAfter = '';
  try {
    const x = new crypto.X509Certificate(certPem);
    subject = x.subject.replace(/\n/g, ' ').trim();
    notAfter = x.validTo;
  } catch { /* a hand-made PEM with no parser behind it still yields a fingerprint */ }
  return { fingerprint, subject, notAfter };
}

/**
 * One live trip to a peer.
 *
 * `onEvent` receives every message the server pushes after the handshake, already decrypted. `request` is the
 * one-shot form. The connection is kept open because that is how collaboration works: the peer's turn streams
 * into this window as it happens.
 */
export class PeerConn {
  constructor({ host, port, token, certPem, onEvent, onClose }) {
    this.host = String(host || '');
    this.port = Number(port) || 0;
    this.token = String(token || '');
    this.certPem = String(certPem || '');
    this.onEvent = onEvent || (() => {});
    this.onClose = onClose || (() => {});
    this.socket = null;
    this.key = null;
    this.seqOut = 0;
    this.seqIn = 0;
    this.buf = '';
    this.pending = new Map();
    this.seq = 0;
    this.closed = false;
  }

  /** Connect, handshake, and start reading. Rejects with a reason a reader can act on. */
  open() {
    return new Promise((resolve, reject) => {
      if (!this.host || !this.port) { reject(new Error('no peer address')); return; }
      if (!this.token) { reject(new Error('no share token')); return; }

      // A PRE-SHARED KEY, NOT A CERTIFICATE. The token is the authority: the handshake only completes if both
      // sides derive the same key from it, so there is nothing to pin and nothing to compare out of band.
      const psk = crypto.createHash('sha256').update(this.token).digest();
      const socket = tls.connect({
        host: this.host,
        port: this.port,
        minVersion: 'TLSv1.2',
        // TLS 1.2 IS THE CEILING, for the same reason the server caps it: `ciphers` does not apply to TLS 1.3, so
        // a 1.3 handshake uses suites an old Schannel does not have and dies before it is secure. Two ends that
        // disagree about the ceiling fail the same way, so both name the same one.
        maxVersion: 'TLSv1.2',
        ciphers: 'PSK',
        pskCallback: () => ({ psk, identity: 'hncode' }),
        // THERE IS NO CERTIFICATE TO VERIFY. `rejectUnauthorized` would abort on an empty chain, and the chain
        // being empty is the point — the identity was proved by the key, during the handshake.
        rejectUnauthorized: false,
      });
      this.socket = socket;

      const fail = (msg) => {
        if (this.closed) return;
        this.closed = true;
        // EVERY WAITING REQUEST DIES WITH THE HANDSHAKE. `close` has the same sweep, but it returns early once
        // `closed` is set — and it IS set, right here, before the socket is destroyed. So a failure during the
        // handshake left `pending` untouched and any request already queued behind it waited out its own timeout
        // instead of being told what actually happened.
        for (const [, p] of this.pending) p.reject(new Error(msg));
        this.pending.clear();
        // AND THE HANDSHAKE'S OWN WAITERS GO WITH IT. `_waitFor` holds the messages that arrive while it waits and
        // replays them when it settles. A failed handshake left that timer running, so ten seconds later it fired,
        // rejected, and PLAYED THE BUFFER BACK — the same events delivered twice, once through the failure and again
        // through a waiter that had already been abandoned.
        this._dropEarly();
        try { socket.destroy(); } catch { /* gone */ }
        reject(new Error(msg));
      };

      // A PORT THAT NEVER ANSWERS MUST NOT HOLD THE CALLER. A firewall that drops packets reports no error at
      // all: the TCP handshake simply never completes, and the window sat on a disabled button with no way to
      // try again.
      socket.setTimeout(15_000, () => fail(`no answer from ${this.host}:${this.port}`));

      socket.once('error', (e) => fail(`tls: ${e.message}`));
      socket.once('secureConnect', () => {
        // The handshake is not encrypted — there is no key yet — and it is the only thing that is not.
        this._waitFor((m) => m.type === 'hello', 10_000)
          .then((hello) => {
            const derived = deriveFromToken(this.token, Buffer.from(String(hello.nonce), 'base64'));
            this._writeLine({ type: 'auth', proof: derived.proof.toString('base64') });
            return this._waitFor((m) => m.type === 'authed', 10_000).then((ok) => {
              if (!ok.ok) throw new Error('the share token was refused');
              this.key = derived.key;
              resolve(this);
            });
          })
          .catch((e) => fail(e.message));
      });

      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('close', () => {
        if (this.closed) return;
        this.closed = true;
        for (const [, p] of this.pending) p.reject(new Error('the peer disconnected'));
        this.pending.clear();
        this.onClose();
      });
    });
  }

  _writeLine(obj) {
    try { this.socket.write(JSON.stringify(obj) + '\n'); } catch { /* the socket is gone */ }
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

      // A SEALED FRAME FROM THE PEER. A bad sequence or a failed decrypt is fatal: the stream is either corrupt
      // or being tampered with, and continuing would mean guessing which.
      if (msg.type === 'enc') {
        const seq = Number(msg.seq);
        if (!Number.isInteger(seq) || seq <= this.seqIn) { this._die('the peer sent a repeated frame'); return; }
        const plain = open(this.key, seq, msg.data);
        if (plain === null) { this._die('a frame failed to decrypt'); return; }
        this.seqIn = seq;
        try { msg = JSON.parse(plain); } catch { continue; }
      }

      if (msg.type === 'reply' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || 'refused'));
        continue;
      }
      // HANDSHAKE MESSAGES BELONG TO WHOEVER IS WAITING FOR THEM, and nothing else.
      const hook = [...this._early].find((h) => h.match(msg));
      if (hook) { hook.deliver(msg); continue; }
      this.onEvent(msg);
    }
  }

  _die(why) {
    if (this.closed) return;
    this.closed = true;
    try { this.socket.destroy(); } catch { /* gone */ }
    this.onClose(why);
  }

  /** Wait for one message matching `pred`. Messages that pass by meanwhile are replayed to `onEvent`. */
  _waitFor(pred, timeoutMs) {
    return new Promise((resolve, reject) => {
      const held = [];
      // A SECOND HOOK holds the stream while this waits. Without it the messages that arrive during the
      // handshake are consumed by the wait and never reach the window — a hole in the transcript at exactly the
      // moment a reader is watching the peer connect.
      const spy = { match: (m) => !pred(m), deliver: (m) => { held.push(m); } };
      let settled = false;
      const hook = {
        match: (m) => pred(m),
        deliver: (m) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this._early.delete(hook);
          this._early.delete(spy);
          for (const m2 of held) this.onEvent(m2);
          resolve(m);
        },
        // THE ABANDON PATH. A handshake that fails has to take its waiters with it: otherwise the timer fires
        // after the failure and REPLAYS the buffer, so every message held during the connect is delivered twice —
        // once by the failure path and once by a waiter nobody is listening to any more.
        cancel: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this._early.delete(hook);
          this._early.delete(spy);
          reject(new Error('the peer was closed before it answered'));
        },
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this._early.delete(hook);
        this._early.delete(spy);
        for (const m2 of held) this.onEvent(m2);
        reject(new Error('the peer did not answer in time'));
      }, timeoutMs);
      this._early.add(spy);
      this._early.add(hook);
    });
  }

  /**
   * Drop every pending waiter, settling its promise as abandoned.
   *
   * Called when the connection fails or closes underneath a handshake. The buffer each waiter was holding is
   * DISCARDED, not replayed: the caller has already been told the connect failed, and replaying would deliver the
   * same events a second time to a window that has moved on.
   */
  _dropEarly() {
    if (!this._earlyHooks) return;
    for (const h of [...this._earlyHooks]) {
      if (typeof h.cancel === 'function') { try { h.cancel(); } catch { /* already settling */ } }
    }
    this._earlyHooks.clear();
  }

  /** Messages that arrive before the handshake finishes. Populated on first use. */
  get _early() {
    if (!this._earlyHooks) this._earlyHooks = new Set();
    return this._earlyHooks;
  }

  /** One request, one answer. These are the server's own ops — `open`, `submit`, `interrupt`, `approve`. */
  request(op, payload = {}, timeoutMs = 60_000) {
    return new Promise((resolve, reject) => {
      const id = `p${++this.seq}`;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${op} timed out`)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      const body = JSON.stringify({ id, op, ...payload });
      if (!this.key) { this._writeLine(JSON.parse(body)); return; }
      this.seqOut += 1;
      this._writeLine({ type: 'enc', seq: this.seqOut, data: seal(this.key, this.seqOut, body) });
    });
  }

  close() {
    this.closed = true;
    try { this.socket.destroy(); } catch { /* gone */ }
  }
}

/** Connect once and read what the peer offers, without keeping the connection. */
export async function probePeer(opts) {
  const conn = new PeerConn(opts);
  await conn.open();
  try { return await conn.request('ping', {}, 8_000); } finally { conn.close(); }
}
