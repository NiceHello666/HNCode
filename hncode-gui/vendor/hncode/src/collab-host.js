// A collaboration HOST that runs inside the terminal's own process.
//
// WHY THIS IS NOT serve.js
// ------------------------
// serve.js is a resident server that owns its sessions: LiveSession builds its own state and host and
// runs turns itself. The terminal is the opposite — the turn loop, the state and the host are closures
// inside startTUI, and the person at the keyboard is the one running them. A `/collab` in the terminal
// has to expose THAT session, not a second one that happens to live in the same process.
//
// So this module owns only the wire: the TLS-PSK listener, the nonce handshake, the sealed frames and
// the request validation, all identical to what serve.js speaks (both use collab-crypto and protocol.js).
// What each op DOES is delegated to `onRequest(msg, ctx)` supplied by the TUI, which is the only code
// that knows the live session.
//
// A peer connects with the same `PeerConn` the GUI already uses, so no client changes are needed.

import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';
import { makeNonce, deriveFromToken, proofMatches, seal, open, makeShareToken } from './collab-crypto.js';
import { validateRequest } from './protocol.js';

function pskFromToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest();
}

export class CollabHost {
  /**
   * @param {object} opts
   * @param {function} opts.onRequest  (msg, ctx) => void — dispatch one validated request
   * @param {function} [opts.initialInfo] () => object — what `shareInfo` reports
   */
  constructor({ onRequest, initialInfo } = {}) {
    this.onRequest = typeof onRequest === 'function' ? onRequest : () => {};
    this.initialInfo = typeof initialInfo === 'function' ? initialInfo : () => ({});
    this.server = null;
    this.port = 0;
    this.token = '';
    this.peers = new Set();   // each: { socket, key, seqIn, seqOut, name }
    this.forward = null;
  }

  /**
   * Start accepting peers on every interface.
   *
   * @returns {Promise<{port:number, token:string, host:string, addresses:string[]}>}
   */
  async listen({ port = 0, token = '' } = {}) {
    if (this.server) return this.info();
    this.token = String(token || makeShareToken());
    const psk = pskFromToken(this.token);
    this.server = tls.createServer(
      {
        minVersion: 'TLSv1.2',
        // TLS 1.2 is the ceiling for the same reason serve.js caps it: PSK suites are not in TLS 1.3,
        // and an old Schannel negotiates 1.3 then dies on a suite it does not have.
        maxVersion: 'TLSv1.2',
        ciphers: 'PSK',
        pskCallback: () => ({ psk, identity: 'hncode' }),
      },
      (socket) => this._onConnection(socket),
    );
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.on('tlsClientError', (err, socket) => { try { socket.destroy(); } catch { /* gone */ } });
      this.server.listen(port, '0.0.0.0', () => {
        this.port = this.server.address().port;
        resolve();
      });
    });
    // Ask the router for a door, exactly as serve.js does. Non-blocking: the share works on the LAN
    // whether or not this succeeds, and the caller reads the result from `info().forward`.
    this.forward = { state: 'asking', via: '', external: '', error: '' };
    void (async () => {
      try {
        const { openForward } = await import('./forward.js');
        const r = await openForward(this.port);
        this.forward = {
          state: r.ok ? 'open' : 'closed', via: r.via, external: r.external,
          handle: r.handle, error: r.error || '',
        };
      } catch (e) {
        this.forward = { state: 'closed', via: '', external: '', error: (e && e.message) || String(e) };
      }
    })();
    return this.info();
  }

  /** What a peer needs to join, and what the sharer wants to read out. */
  info() {
    const addresses = [];
    try {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) {
          if (a && a.family === 'IPv4' && !a.internal) addresses.push(a.address);
        }
      }
    } catch { /* no interfaces: the hostname is all there is */ }
    return {
      port: this.port,
      token: this.token,
      host: os.hostname(),
      addresses,
      peers: this.peers.size,
      forward: this.forward || { state: 'off', via: '', external: '', error: '' },
      ...this.initialInfo(),
    };
  }

  /** Send one protocol event to every attached peer. */
  publish(name, payload = {}) {
    const msg = { type: 'event', event: { type: name, ...payload } };
    this._broadcast(msg);
  }

  /** Send one already-shaped message to every peer. */
  _broadcast(obj) {
    for (const p of this.peers) {
      try {
        p.seqOut += 1;
        p.socket.write(JSON.stringify({
          type: 'enc', seq: p.seqOut, data: seal(p.key, p.seqOut, JSON.stringify(obj)),
        }) + '\n');
      } catch { /* the peer is gone; its close handler removes it */ }
    }
  }

  _onConnection(socket) {
    socket.setNoDelay(true);
    const nonce = makeNonce();
    let key = null;
    let seqIn = 0;
    let peer = null;
    let buf = '';

    const writeLine = (obj) => {
      try { socket.write(JSON.stringify(obj) + '\n'); } catch { /* gone */ }
    };
    const send = (obj) => {
      if (!key) { writeLine(obj); return; }
      if (!peer) return;
      peer.seqOut += 1;
      writeLine({ type: 'enc', seq: peer.seqOut, data: seal(key, peer.seqOut, JSON.stringify(obj)) });
    };
    const reply = (id, ok, result, error) => {
      send(ok ? { type: 'reply', id, ok: true, result } : { type: 'reply', id, ok: false, error });
    };

    writeLine({ type: 'hello', nonce: nonce.toString('base64'), v: 1 });
    // A connection that never finishes the handshake does not hold a slot forever.
    const giveUp = setTimeout(() => { if (!key) { try { socket.destroy(); } catch { /* gone */ } } }, 15_000);
    if (giveUp.unref) giveUp.unref();

    const drop = () => {
      clearTimeout(giveUp);
      if (peer) {
        this.peers.delete(peer);
        try { this.onRequest({ op: '_peer_left', name: peer.name || '' }, { reply, send, peer }); } catch { /* gone */ }
        peer = null;
      }
    };
    socket.on('close', drop);
    socket.on('error', drop);

    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { send({ type: 'error', error: 'not JSON' }); continue; }

        if (msg.type === 'auth') {
          if (key) { writeLine({ type: 'authed', ok: true }); continue; }
          const expect = deriveFromToken(this.token, nonce);
          if (!proofMatches(expect.proof, msg.proof)) {
            writeLine({ type: 'authed', ok: false });
            try { socket.destroy(); } catch { /* gone */ }
            return;
          }
          key = expect.key;
          peer = { socket, key, seqIn: 0, seqOut: 0, name: String(msg.name || '').slice(0, 40) };
          this.peers.add(peer);
          writeLine({ type: 'authed', ok: true });
          continue;
        }

        if (!key) { writeLine({ type: 'error', error: 'not authenticated' }); continue; }

        if (msg.type === 'enc') {
          const seq = Number(msg.seq);
          if (!Number.isInteger(seq) || seq <= seqIn) { writeLine({ type: 'error', error: 'bad sequence' }); continue; }
          const plain = open(key, seq, msg.data);
          if (plain === null) { writeLine({ type: 'error', error: 'bad frame' }); continue; }
          seqIn = seq;
          try { msg = JSON.parse(plain); } catch { send({ type: 'error', error: 'not JSON' }); continue; }
        }

        const bad = validateRequest(msg);
        if (bad) { reply(msg && msg.id, false, null, bad); continue; }
        try {
          this.onRequest(msg, {
            reply, send, peer,
            setPeerName: (name) => { if (peer) peer.name = String(name || '').slice(0, 40); },
          });
        } catch (e) {
          reply(msg.id, false, null, (e && e.message) || String(e));
        }
      }
    });
  }

  /** Stop accepting peers and drop the ones already connected. */
  close() {
    if (this.forward && this.forward.state === 'open' && this.forward.handle) {
      const { port, via, handle } = this.forward;
      import('./forward.js').then(({ closeForward }) => closeForward(port, via, handle)).catch(() => { /* expires on its own */ });
    }
    this.forward = null;
    if (this.server) { try { this.server.close(); } catch { /* gone */ } }
    this.server = null;
    for (const p of [...this.peers]) {
      try { p.socket.destroy(); } catch { /* gone */ }
    }
    this.peers.clear();
    this.port = 0;
    this.token = '';
  }
}
