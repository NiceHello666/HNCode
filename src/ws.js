// A zero-dependency WebSocket server.
//
// WHY THIS EXISTS
// ---------------
// The project ships with NO runtime dependencies (see package.json), so a WebSocket upgrade
// cannot use the `ws` package. RFC 6455 is implemented here by hand: the SHA-1 handshake uses
// node:crypto, and the data framing (text frames, ~7-byte masks, 16/64-bit lengths) is a small
// loop.
//
// It works on Node 20 and later, which matters: `WebSocket` became a global only in Node 22, so
// the client half cannot be relied on either.
//
// This is deliberately the smallest subset a local front end needs: text messages in, text
// messages out, ping/pong, close. No fragmentation (the peer never fragments), no binary,
// no compression. Compression is NOT negotiated, so the peer sends plain frames.
//
// WHAT IS NOT HERE, AND WHY
// -------------------------
// * No permessage-deflate. It would save bandwidth on a loopback socket that sends a few
//   kilobytes a second, and it would cost a negotiated extension on every connection.
// * No fragmentation support. A frame that arrives split is skipped rather than reassembled,
//   and the peer is told nothing. A local peer does not fragment; a proxy that does is a case
//   worth failing loudly about later, not worth half-supporting now.
//
// THE HANDSHAKE
// -------------
// The client's `Sec-WebSocket-Key` is answered with the GUID from RFC 6455 §4.2.2, hashed with
// SHA-1 and base64. That is the whole of the "verify the peer speaks WebSocket" step; there is
// no token here because the server only listens on the loopback interface.

import http from 'node:http';
import crypto from 'node:crypto';

const KEEPALIVE_MS = 25_000;

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Hard cap on a single frame's payload. A peer can declare a 64-bit length; allocating that
// much would throw RangeError and crash the process, and buffering a slow trickle of an
// oversized frame would exhaust memory.
const MAX_FRAME = 64 * 1024 * 1024;

/** A single accepted, open WebSocket connection. */
export class WsConn {
  constructor(socket, onClose) {
    this.socket = socket;
    this._done = onClose;   // internal close sink, fired once when the socket dies
    this.open = true;
    // The caller registers a message handler.
    this.onMessage = null;
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._close());
    socket.on('error', () => this._close());
    // Server->client keepalive: an idle proxy drops a silent WebSocket, the front end
    // reconnects and re-reads the whole snapshot. A repeated ping keeps the path alive; the
    // timer dies with the socket in _close().
    this._ka = setInterval(() => { try { this.ping(); } catch { /* closing */ } }, KEEPALIVE_MS);
    if (this._ka.unref) this._ka.unref();
  }

  _buffer = Buffer.alloc(0);

  _onData(chunk) {
    this._buffer = Buffer.concat([this._buffer, chunk]);
    // Guard against a peer trickling an oversized frame: the incomplete-frame path would
    // otherwise keep appending to the buffer without bound.
    if (this._buffer.length > MAX_FRAME) { try { this._close(); } catch { /* gone */ } return; }
    // Try to parse as many complete frames as the buffer holds.
    for (;;) {
      const parsed = this._parseFrame(this._buffer);
      if (!parsed) return;
      const { consumed, data } = parsed;
      this._buffer = this._buffer.subarray(consumed);
      if (parsed.fatal) { try { this._close(); } catch { /* gone */ } return; }
      if (this.onMessage) {
        try { this.onMessage(data); } catch { /* a handler must not kill the conn */ }
      }
    }
  }

  /**
   * Parse one WS frame from the front of `buf`.
   *
   * Returns null when the frame is incomplete; otherwise `{ consumed, data }` with `data` the
   * UTF-8 string. `fatal` marks a frame that cannot be parsed at all — the connection is then
   * dropped rather than the parser guessing a length, which could swallow the frames after it.
   */
  _parseFrame(buf) {
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < off + 2) return null;
      len = buf.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      if (buf.length < off + 8) return null;
      const hi = buf.readUInt32BE(off);
      const lo = buf.readUInt32BE(off + 4);
      len = hi * 4294967296 + lo;
      off += 8;
    }
    if (len > MAX_FRAME) return { consumed: 1, data: '', fatal: true };
    // Only masked frames from a client; anything else means the stream is corrupt.
    if (!masked) return { consumed: 1, data: '', fatal: true };
    const maskLen = 4;
    if (buf.length < off + maskLen) return null;
    const mask = buf.subarray(off, off + maskLen);
    off += maskLen;
    if (buf.length < off + len) return null;
    const payload = Buffer.alloc(len);
    for (let i = 0; i < len; i++) payload[i] = buf[off + i] ^ mask[i & 3];
    // opcode 0x9 = ping, 0xA = pong, 0x8 = close. We answer pings; skip the rest.
    if (!fin) return { consumed: off + len, data: '' };   // no fragmentation support
    let text = '';
    if (opcode === 0x1) {           // text frame
      text = payload.toString('utf8');
    } else if (opcode === 0x9) {    // ping -> pong
      this._writeFrame(0xA, payload);
    } else if (opcode === 0x8) {    // close -> close back
      this._writeFrame(0x8, Buffer.alloc(0));
      this._close();
    }
    return { consumed: off + len, data: text };
  }

  /**
   * Send a text message as an unmasked frame, per RFC 6455 (server->client frames are never
   * masked).
   */
  send(text) {
    if (!this.open) return;
    this._writeFrame(0x1, Buffer.from(String(text), 'utf8'));
  }

  /** Send a JSON value as a text message. */
  sendJson(value) {
    try { this.send(JSON.stringify(value)); } catch { /* a value that cannot be serialised */ }
  }

  /**
   * Send a ping control frame (opcode 0x9). The peer answers with a pong, keeping the socket
   * and any proxy between us and it alive.
   */
  ping() {
    if (!this.open) return;
    this._writeFrame(0x9, Buffer.alloc(0));
  }

  _writeFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 127;
      header.writeUInt32BE(Math.floor(len / 4294967296), 2);
      header.writeUInt32BE(len >>> 0, 6);
    }
    header[0] = 0x80 | opcode;   // FIN + opcode
    try { this.socket.write(Buffer.concat([header, payload])); } catch { /* the socket died */ }
  }

  close() {
    if (!this.open) return;
    try { this._writeFrame(0x8, Buffer.alloc(0)); } catch { /* already gone */ }
    this._close();
  }

  _close() {
    if (!this.open) return;
    this.open = false;
    if (this._ka) { clearInterval(this._ka); this._ka = null; }
    try { this.socket.destroy(); } catch { /* already destroyed */ }
    if (this._done) { const fn = this._done; this._done = null; try { fn(); } catch { /* gone */ } }
  }
}

/**
 * Attach a WebSocket upgrade handler to an http.Server.
 *
 *   opts.path        the URL path to accept (default '/api/ws')
 *   opts.onConnection(conn) — called for each accepted connection
 *   opts.onUpgrade(req)     — optional; return a string to reject (sent as the HTTP status
 *                              for the upgrade), or null/undefined to accept.
 */
export function attachWebSocket(server, opts = {}) {
  const { path = '/api/ws', onConnection, onUpgrade } = opts;
  server.on('upgrade', (req, socket, head) => {
    if (!isUpgradeRequest(req) || !pathMatches(req, path)) {
      try { socket.destroy(); } catch { /* already gone */ }
      return;
    }
    if (onUpgrade) {
      const reject = onUpgrade(req);
      if (reject) {
        try {
          socket.write(`HTTP/1.1 ${reject} Forbidden\r\nConnection: close\r\n\r\n`);
          socket.destroy();
        } catch { /* already gone */ }
        return;
      }
    }
    const key = String(req.headers['sec-websocket-key'] || '');
    const accept = crypto.createHash('sha1').update(key + WS_MAGIC).digest('base64');
    try {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n`
        + '\r\n',
      );
    } catch { try { socket.destroy(); } catch { /* gone */ } return; }
    socket.setNoDelay(true);
    const conn = new WsConn(socket, null);
    if (head && head.length) conn._onData(head);
    if (onConnection) {
      try { onConnection(conn); } catch { /* the handler must not kill the server */ }
    }
  });
}

/**
 * Is the incoming request a WebSocket upgrade for our path? Lets an http server's normal request
 * handler skip it (the upgrade event is handled separately).
 */
export function isUpgradeRequest(req) {
  const up = String(req.headers.upgrade || '').toLowerCase();
  return up === 'websocket' && String(req.headers.connection || '').toLowerCase().includes('upgrade');
}

/** Does the request's path match, ignoring the query string? */
function pathMatches(req, want) {
  const raw = String(req.url || '/');
  const at = raw.indexOf('?');
  const p = at === -1 ? raw : raw.slice(0, at);
  return p === want;
}
