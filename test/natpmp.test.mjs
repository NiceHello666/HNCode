// NAT-PMP: the packet shape and the refusals, without a gateway to test against.
//
// WHY THIS FILE EXISTS
// --------------------
// UPnP is what most consumer routers offer and the only thing this project spoke. Apple base stations, many
// ISP-supplied boxes and some enterprise gateways speak NAT-PMP (RFC 6886) instead, so sharing silently did not
// work on those networks. The protocol is one 12-byte UDP packet to the gateway's own address on port 5351, which
// means every field's offset is a thing that can be wrong — and a wrong offset produces a reply the code reads as
// garbage rather than as an error.
//
// What can be pinned without a router: the request bytes, the reply decoding, and the fact that a gateway that
// says no is REPORTED rather than treated as success.

import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { mapPort, unmapPort, externalAddress, defaultGateway } from '../src/natpmp.js';

/**
 * A fake gateway: answers NAT-PMP on the port the module uses.
 *
 * `mapPort` always sends to UDP 5351, so the fake has to bind there — which needs the real port free. When it is
 * not (another client on the machine, or a privileged-port restriction) the test is SKIPPED rather than failed:
 * a test that cannot run is not a test that found a bug.
 */
async function fakeGateway(handler) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const bound = await new Promise((resolve) => {
    sock.once('error', () => resolve(false));
    sock.bind(5351, '127.0.0.1', () => resolve(true));
  });
  if (!bound) { try { sock.close(); } catch { /* not open */ } return null; }
  sock.on('message', (msg, rinfo) => {
    const reply = handler(msg);
    if (reply) { try { sock.send(reply, 0, reply.length, rinfo.port, rinfo.address); } catch { /* gone */ } }
  });
  return { sock, close: () => { try { sock.close(); } catch { /* gone */ } } };
}

/** A NAT-PMP map reply: version, opcode|128, result, epoch, internal port, external port, lifetime. */
function mapReply({ opcode = 2, result = 0, internal = 45999, external = 45999, lifetime = 7200 } = {}) {
  const b = Buffer.alloc(16);
  b[0] = 0;
  b[1] = opcode | 128;
  b.writeUInt16BE(result, 2);
  b.writeUInt32BE(12345, 4);
  b.writeUInt16BE(internal, 8);
  b.writeUInt16BE(external, 10);
  b.writeUInt32BE(lifetime, 12);
  return b;
}

/** A NAT-PMP external-address reply: version, opcode|128, result, epoch, then four address bytes. */
function addrReply(ip = '203.0.113.9') {
  const b = Buffer.alloc(12);
  b[0] = 0;
  b[1] = 0 | 128;
  b.writeUInt16BE(0, 2);
  b.writeUInt32BE(12345, 4);
  const parts = ip.split('.').map(Number);
  b[8] = parts[0]; b[9] = parts[1]; b[10] = parts[2]; b[11] = parts[3];
  return b;
}

test('the default gateway is an address, or empty', () => {
  // Not asserting WHICH address: this runs on a build machine, and a hard-coded one would be a test about the
  // network it happened to run on. What matters is that it answers a well-formed string or an honest ''.
  const gw = defaultGateway();
  assert.equal(typeof gw, 'string');
  if (gw) assert.match(gw, /^\d+\.\d+\.\d+\.\d+$/);
});

test('a gateway that assigns a different external port is reported as it answered', async () => {
  const fake = await fakeGateway((msg) => {
    // The request's opcode tells a map from an address query.
    if (msg[1] === 0) return addrReply('203.0.113.9');
    if (msg[1] === 2) return mapReply({ internal: msg.readUInt16BE(4), external: 51000 });
    return null;
  });
  if (!fake) { test.skip('UDP 5351 is not available on this machine'); return; }
  try {
    const r = await mapPort(45999, { gateway: '127.0.0.1', timeoutMs: 1200 });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.external, 51000, 'the port the GATEWAY chose, not the one asked for');
    assert.equal(r.externalIP, '203.0.113.9');
  } finally { fake.close(); }
});

test('a gateway that refuses is reported as a refusal', async () => {
  const fake = await fakeGateway((msg) => {
    if (msg[1] === 2) return mapReply({ result: 2 });   // 2 = not authorised
    return null;
  });
  if (!fake) { test.skip('UDP 5351 is not available on this machine'); return; }
  try {
    const r = await mapPort(45999, { gateway: '127.0.0.1', timeoutMs: 1200 });
    assert.equal(r.ok, false, 'a refusal must not read as success');
    assert.match(r.error, /not authorised/i);
  } finally { fake.close(); }
});

test('a gateway that never answers is reported, not waited out', async () => {
  const started = Date.now();
  const r = await mapPort(45999, { gateway: '127.0.0.1', timeoutMs: 600 });
  assert.equal(r.ok, false);
  assert.ok(r.error);
  assert.ok(Date.now() - started < 5000, 'the failure is reported rather than hung on');
});

test('no gateway means no attempt', async () => {
  const r = await mapPort(45999, { gateway: '203.0.113.254', timeoutMs: 500 });
  assert.equal(r.ok, false);
  assert.match(r.error, /did not answer/i);
});

test('a short reply is not read past its end', async () => {
  const fake = await fakeGateway((msg) => (msg[1] === 2 ? Buffer.from([0, 130]) : null));
  if (!fake) { test.skip('UDP 5351 is not available on this machine'); return; }
  try {
    const r = await mapPort(45999, { gateway: '127.0.0.1', timeoutMs: 800 });
    assert.equal(r.ok, false, 'a truncated reply must not be parsed as a mapping');
  } finally { fake.close(); }
});

test('unmap sends a zero lifetime and reports what the gateway said', async () => {
  let sawZeroLifetime = false;
  const fake = await fakeGateway((msg) => {
    if (msg[1] === 2) {
      sawZeroLifetime = msg.readUInt32BE(8) === 0;
      return mapReply({ internal: msg.readUInt16BE(4), lifetime: 0 });
    }
    return null;
  });
  if (!fake) { test.skip('UDP 5351 is not available on this machine'); return; }
  try {
    const ok = await unmapPort(45999, { gateway: '127.0.0.1', timeoutMs: 800 });
    assert.equal(ok, true);
    assert.equal(sawZeroLifetime, true, 'a deletion is a lifetime of zero, not a separate opcode');
  } finally { fake.close(); }
});

test('externalAddress reads the four address bytes', async () => {
  const fake = await fakeGateway((msg) => (msg[1] === 0 ? addrReply('198.51.100.7') : null));
  if (!fake) { test.skip('UDP 5351 is not available on this machine'); return; }
  try {
    assert.equal(await externalAddress('127.0.0.1', { timeoutMs: 800 }), '198.51.100.7');
  } finally { fake.close(); }
});
