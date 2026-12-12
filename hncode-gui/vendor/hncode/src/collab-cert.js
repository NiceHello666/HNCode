// A self-signed certificate for this machine, made once and kept.
//
// WHY THE NAME IS NOT FIXED
// -------------------------
// Install two of these on one Windows machine and a fixed subject is the same certificate, so the second
// install replaces the first and the older one's pinned trust now points at a key it never saw. The subject
// carries a random suffix generated with the key, so two machines — and two installs on one machine — are
// different certificates with different thumbprints, and pinning one cannot silently authorise another.
//
// No dependency: Node's own crypto can make a key, and `X509Certificate` cannot sign, so the DER is assembled
// here. It is a small, fixed shape — version, name, key, validity — which is all a LAN peer needs to pin.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where this machine keeps its peer certificate. Beside the config, not inside the package. */
export function certDir() {
  // THE SAME HOME THE CONFIG USES. `os.homedir()` ignored `HNCODE_HOME`, so every test and every alternate
  // profile wrote its certificate into the real user's folder — and a test that made one left it there.
  const home = process.env.HNCODE_HOME || os.homedir();
  const dir = path.join(home, '.hncode', 'peer');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** A short random tag, so two certificates never share a name. */
function tag() {
  return crypto.randomBytes(4).toString('hex');
}

// ---- DER helpers ------------------------------------------------------------------------------
//
// Just enough ASN.1 to describe one self-signed certificate. Every function returns a Buffer; none of them
// parses, because nothing here reads a certificate back.

const len = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};

const tlv = (t, body) => Buffer.concat([Buffer.from([t]), len(body.length), body]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const setOf = (...items) => tlv(0x31, Buffer.concat(items));
const oid = (s) => {
  const parts = s.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (const p of parts.slice(2)) {
    if (p < 0x80) { out.push(p); continue; }
    const chunk = [];
    for (let v = p; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    chunk[chunk.length - 1] &= 0x7f;
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const int = (n) => {
  const bytes = [];
  for (let v = BigInt(n); v > 0n; v >>= 8n) bytes.unshift(Number(v & 0xffn));
  if (!bytes.length) bytes.push(0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
};
const bitString = (buf) => tlv(0x03, Buffer.concat([Buffer.from([0]), buf]));
const octet = (buf) => tlv(0x04, buf);
/** UTCTime, the only form a peer is guaranteed to accept. */
const utcTime = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z', 'ascii'));

/**
 * A self-signed certificate and its key.
 *
 * `subject` is never a fixed string: the caller's own label is kept for the reader, and a random suffix makes it
 * unique. The SANs cover this machine's name and both loopback spellings, which is what a browser checks.
 */
export function makeSelfSigned(label = 'hncode-peer') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyDer = publicKey.export({ type: 'spki', format: 'der' });
  const name = `${label}-${tag()}`;
  const now = new Date();
  const later = new Date(now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000);

  const algorithm = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));   // sha256WithRSAEncryption
  const issuer = seq(
    setOf(seq(oid('2.5.4.3'), utf8(name))),                                        // CN only: this is not a CA
  );
  const subject = issuer;
  const validity = seq(utcTime(now), utcTime(later));

  // EVERY ADDRESS THIS MACHINE ANSWERS ON, not just loopback. TLS matches the address the client dialled against
  // these entries, so a peer reaching this machine over the LAN was refused with "IP does not match
  // certificate's altnames" — the certificate named a host it had never heard of.
  //
  // Keyed by the dotted form: the interface list includes loopback, and two byte arrays with the same value are
  // two different keys.
  const ips = new Map([['127.0.0.1', [127, 0, 0, 1]]]);
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (!a || a.family !== 'IPv4') continue;
        const parts = String(a.address).split('.').map(Number);
        if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
          ips.set(String(a.address), parts);
        }
      }
    }
  } catch { /* no interfaces: loopback alone */ }

  const san = seq(
    tlv(0x82, Buffer.from(os.hostname(), 'ascii')),                                 // dNSName
    tlv(0x82, Buffer.from('localhost', 'ascii')),
    ...[...ips.values()].map((octets) => tlv(0x87, Buffer.from(octets))),           // iPAddress, one per entry
  );
  const extensions = seq(
    seq(oid('2.5.29.17'), octet(san)),                                              // subjectAltName
  );

  const tbs = seq(
    tlv(0xa0, int(2)),                                                              // [0] EXPLICIT version v3
    int(1),                                                                         // serialNumber
    algorithm,
    issuer,
    validity,
    subject,
    keyDer,
    tlv(0xa3, extensions),                                                          // [3] EXPLICIT extensions
  );

  // Sign WHAT THE TBS SAYS, not a re-serialisation of it: any parse-and-rebuild would change the bytes and the
  // signature would no longer verify.
  const signature = crypto.sign('sha256', tbs, privateKey);
  const cert = seq(tbs, algorithm, bitString(signature));

  const pem = (der, kind) => `-----BEGIN ${kind}-----\n`
    + der.toString('base64').match(/.{1,64}/g).join('\n')
    + `\n-----END ${kind}-----\n`;

  return {
    name,
    certPem: pem(cert, 'CERTIFICATE'),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    // The fingerprint a reader is shown TO COMPARE OUT OF BAND. It is what makes pinning meaningful.
    fingerprint: crypto.createHash('sha256').update(cert).digest('hex').match(/.{2}/g).join(':').toUpperCase(),
  };
}

/** The pair for this machine, made on first use. Never regenerated: a peer pinned the old one. */
export function ensureCert() {
  const dir = certDir();
  const certPath = path.join(dir, 'cert.pem');
  const keyPath = path.join(dir, 'key.pem');
  const metaPath = path.join(dir, 'cert.json');
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const certPem = fs.readFileSync(certPath, 'utf8');
    const keyPem = fs.readFileSync(keyPath, 'utf8');
    if (meta && meta.name && certPem && keyPem) return { ...meta, certPem, keyPem, reused: true };
  } catch { /* not made yet, or unusable: make a new one */ }

  const made = makeSelfSigned();
  fs.writeFileSync(keyPath, made.keyPem, { mode: 0o600 });
  fs.writeFileSync(certPath, made.certPem);
  fs.writeFileSync(metaPath, JSON.stringify({ name: made.name, fingerprint: made.fingerprint, createdAt: Date.now() }, null, 2));
  return { ...made, reused: false };
}
