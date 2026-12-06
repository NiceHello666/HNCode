// The handshake that turns a shared token into a session key.
//
// WHY THIS EXISTS AT ALL
// ----------------------
// A collaboration peer sends its own conversation over the network: prompts, tool output, file paths. Over `ws`
// that is plaintext, and a token in each frame protects nothing — anyone who can read the frames has read the
// token too, and with it everything else. So the token is never sent. The server offers a fresh nonce, the
// client proves it knows the token with an HMAC over that nonce, and both sides derive the same AES key from
// it. What crosses the wire is a proof and then ciphertext.
//
// `wss` wraps the same stream in TLS when the server has a certificate, and this still runs inside it: the
// certificate authenticates the HOST, this authenticates the PEER, and neither replaces the other.
//
// WHAT IT DOES NOT DO
// -------------------
// It does not hide how much traffic there is, or who connects. It assumes the token was shared over a channel
// the reader trusts — pasting it into a window is fine, posting it in a group chat is not.
import crypto from 'node:crypto';

const NONCE_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A fresh value for one handshake. 32 bytes: long enough that it is never reused by accident. */
export function makeNonce() {
  return crypto.randomBytes(NONCE_BYTES);
}

/**
 * The proof a client sends, and the key both sides then use.
 *
 * ONE TOKEN, TWO LABELS. Deriving the key from the same HMAC that proves knowledge would hand an eavesdropper
 * the key the moment they saw a proof; the label is what keeps them separate values of the same secret.
 */
export function deriveFromToken(token, nonce) {
  const secret = String(token || '');
  if (!secret) throw new Error('a share token is required');
  const mac = (label) => crypto.createHmac('sha256', secret)
    .update(label)
    .update(nonce)
    .digest();
  return {
    proof: mac('hncode-collab-proof'),
    key: mac('hncode-collab-session'),
  };
}

/** True when the proof matches, in constant time. */
export function proofMatches(expected, received) {
  const a = Buffer.isBuffer(expected) ? expected : Buffer.from(String(expected || ''), 'base64');
  const b = Buffer.isBuffer(received) ? received : Buffer.from(String(received || ''), 'base64');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * One encrypted frame.
 *
 * `seq` travels as additional authenticated data: a frame lifted from the stream and replayed later fails to
 * verify, because the counter it was sealed with no longer matches. The counter is per direction, so the two
 * sides cannot desynchronise each other.
 */
export function seal(key, seq, plaintext) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(seq)));
  const body = cipher.update(plaintext, 'utf8');
  const tag = cipher.final();
  // One base64 blob: iv || tag || ciphertext. A JSON object of three fields per message doubles the bytes.
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** The plaintext, or null when this frame is not what it claims to be. */
export function open(key, seq, blob) {
  try {
    const raw = Buffer.from(String(blob || ''), 'base64');
    if (raw.length < IV_BYTES + TAG_BYTES) return null;
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const body = raw.subarray(IV_BYTES + TAG_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(String(seq)));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    // A wrong key, a tampered frame and a replayed one all land here, and none of them is recoverable.
    return null;
  }
}

/** A token a person can read out and paste: 32 bytes of base32-ish text, no ambiguous characters. */
export function makeShareToken() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(26);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += alphabet[bytes[i] % alphabet.length];
  // Grouped, because this gets typed and read aloud.
  return out.match(/.{1,5}/g).join('-');
}
