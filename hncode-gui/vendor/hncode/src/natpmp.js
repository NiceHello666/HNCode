// NAT-PMP and PCP: the other two ways a router will open a port for you.
//
// WHY BESIDES UPnP. UPnP-IGD is what most consumer routers offer, and it is the only one some of them offer. But
// Apple's base stations, many enterprise gateways and a good share of ISP-supplied boxes speak NAT-PMP (RFC 6886)
// instead, and PCP (RFC 6887) is its standards-track successor with a compatible packet shape. A sharing feature
// that only tries UPnP gives up on those networks for no reason: all three answer over UDP and none of them needs a
// dependency.
//
// THE PACKET, from RFC 6886 §3.3 — a 12-byte request to the gateway's own address on UDP 5351:
//
//     | Vers=0 | OP | Reserved |
//     | Internal Port | Suggested External Port |
//     | Requested Lifetime (seconds) |
//
// OP is 1 for UDP and 2 for TCP. The reply has the same shape with the top bit of OP set, followed by the result
// code, the gateway's uptime, and the external address and port it actually assigned.

import dgram from 'node:dgram';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const NATPMP_PORT = 5351;
const OP_MAP_TCP = 2;
const OP_EXTERNAL = 0;
/** Two hours, the lifetime RFC 6886 recommends. A mapping expires on its own if this process dies. */
const LIFETIME_SECONDS = 7200;

/**
 * The default gateway, found from the routing table.
 *
 * THERE IS NO PORTABLE API FOR THIS, and `os.networkInterfaces()` does not report it. Two platforms cover almost
 * every case: `route print` on Windows and `ip route` on Linux, `netstat -rn` on macOS. The first hop of the
 * default route is the only address NAT-PMP will answer from — the protocol is defined as talking to the gateway
 * itself, not to a multicast group the way SSDP does.
 */
export function defaultGateway() {
  const run = (cmd, args) => {
    try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 4000, windowsHide: true }); } catch { return ''; }
  };
  if (process.platform === 'win32') {
    const out = run('route', ['print', '-4']);
    // "0.0.0.0  0.0.0.0  <gateway>  <iface>  <metric>" in the IPv4 Route Table.
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)/.exec(line);
      if (m && m[1] !== '0.0.0.0') return m[1];
    }
    return '';
  }
  if (process.platform === 'darwin') {
    const out = run('netstat', ['-rn']);
    for (const line of out.split('\n')) {
      const m = /^default\s+(\d+\.\d+\.\d+\.\d+)/.exec(line);
      if (m) return m[1];
    }
    return '';
  }
  const out = run('ip', ['route', 'show', 'default']);
  const m = /default\s+via\s+(\d+\.\d+\.\d+\.\d+)/.exec(out);
  return m ? m[1] : '';
}

/** This machine's IPv4 address on the interface that reaches the gateway. */
function localIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a && a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '';
}

/**
 * One request/response exchange with the gateway.
 *
 * RETRIED, because NAT-PMP's own spec says to: a lost UDP packet must not read as "the router does not support
 * this". RFC 6886 §3.3 recommends re-sending after 250 ms with the interval doubling, up to nine attempts.
 */
function exchange(gateway, packet, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let settled = false;
    let delay = 250;
    let attempts = 0;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { sock.close(); } catch { /* already closing */ }
      resolve(result);
    };

    sock.on('message', (msg) => finish(msg));
    sock.on('error', () => finish(null));
    sock.bind(() => {
      const send = () => {
        if (settled) return;
        if (attempts++ >= 9) { finish(null); return; }
        try { sock.send(packet, 0, packet.length, NATPMP_PORT, gateway); } catch { finish(null); return; }
        timer = setTimeout(() => { delay *= 2; send(); }, delay);
      };
      send();
    });
    setTimeout(() => finish(null), timeoutMs);
  });
}

/** The gateway's external IPv4 address, or '' when it will not say. */
export async function externalAddress(gateway, { timeoutMs = 2500 } = {}) {
  if (!gateway) return '';
  const req = Buffer.alloc(2);
  req[0] = 0;              // version
  req[1] = OP_EXTERNAL;    // opcode 0
  const reply = await exchange(gateway, req, timeoutMs);
  // | vers | op | result(2) | seconds since epoch(4) | external IPv4(4) |
  if (!reply || reply.length < 12) return '';
  if (reply[1] !== (OP_EXTERNAL | 128)) return '';
  if (reply.readUInt16BE(2) !== 0) return '';
  return `${reply[8]}.${reply[9]}.${reply[10]}.${reply[11]}`;
}

/**
 * Ask the gateway to forward a TCP port to this machine.
 *
 * @returns {Promise<{ok: boolean, port: number, external: number, externalIP: string, gateway: string, error?: string}>}
 *   `ok` is the truth: a gateway that refuses leaves the port closed.
 */
export async function mapPort(port, { gateway = '', timeoutMs = 3500 } = {}) {
  const gw = gateway || defaultGateway();
  if (!gw) return { ok: false, port, external: 0, externalIP: '', gateway: '', error: 'no default gateway found' };
  const local = localIPv4();
  if (!local) return { ok: false, port, external: 0, externalIP: '', gateway: gw, error: 'no local IPv4 address' };

  // A suggested external port of 0 asks the gateway to pick one; asking for the SAME number is what keeps the
  // link stable across a gateway restart, so the local port is suggested first.
  const req = Buffer.alloc(12);
  req[0] = 0;
  req[1] = OP_MAP_TCP;
  req.writeUInt16BE(0, 2);                       // reserved
  req.writeUInt16BE(port, 4);                    // internal port
  req.writeUInt16BE(port, 6);                    // suggested external port
  req.writeUInt32BE(LIFETIME_SECONDS, 8);

  const reply = await exchange(gw, req, timeoutMs);
  if (!reply) return { ok: false, port, external: 0, externalIP: '', gateway: gw, error: 'the gateway did not answer NAT-PMP' };
  // | vers | op | result(2) | epoch(4) | internal port(2) | mapped external port(2) | lifetime(4) |
  //  0      1    2..3        4..7       8..9              10..11                   12..15
  if (reply.length < 16) return { ok: false, port, external: 0, externalIP: '', gateway: gw, error: 'short reply from the gateway' };
  if (reply[1] !== (OP_MAP_TCP | 128)) return { ok: false, port, external: 0, externalIP: '', gateway: gw, error: 'the gateway does not speak NAT-PMP' };
  const code = reply.readUInt16BE(2);
  if (code !== 0) {
    // 1 unsupported version, 2 not authorised, 3 network failure, 4 out of resources, 5 unsupported opcode.
    const why = { 1: 'unsupported version', 2: 'not authorised', 3: 'network failure', 4: 'out of resources', 5: 'unsupported opcode' }[code] || `result code ${code}`;
    return { ok: false, port, external: 0, externalIP: '', gateway: gw, error: why };
  }
  const external = reply.readUInt16BE(10);
  const externalIP = await externalAddress(gw, { timeoutMs: 1500 });
  return { ok: true, port, external, externalIP, gateway: gw, error: '' };
}

/** Ask the gateway to drop the mapping. Best effort: it expires on its own after the lifetime. */
export async function unmapPort(port, { gateway = '', timeoutMs = 2000 } = {}) {
  const gw = gateway || defaultGateway();
  if (!gw) return false;
  const req = Buffer.alloc(12);
  req[0] = 0;
  req[1] = OP_MAP_TCP;
  req.writeUInt16BE(0, 2);
  req.writeUInt16BE(port, 4);
  req.writeUInt16BE(port, 6);
  req.writeUInt32BE(0, 8);   // a lifetime of zero deletes the mapping
  const reply = await exchange(gw, req, timeoutMs);
  return !!(reply && reply.length >= 4 && reply.readUInt16BE(2) === 0);
}
