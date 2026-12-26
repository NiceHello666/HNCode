// Paste-burst state machine, ported from codex-rust paste_burst.rs.
// Windows terminals without bracketed paste deliver a paste as a rapid stream of
// Char/Enter/Tab key events; this buffers the burst and flushes it as one paste
// so Enter inside it becomes a newline instead of a submit.

export const PASTE_BURST_MIN_CHARS = 3;
// Enter pressed within this window after burst activity is a paste newline.
export const PASTE_ENTER_SUPPRESS_WINDOW_MS = 120;
// Two plain chars faster than this begin a burst.
export const PASTE_BURST_CHAR_INTERVAL_MS = 8;
// Idle time that ends an active burst, longer than the interval: terminal pacing jitters.
export const PASTE_BURST_ACTIVE_IDLE_TIMEOUT_MS = 60;

/** What the caller does with one key: BEGIN starts buffering and the caller retro-grabs
 *  recent chars, APPEND puts the char in the buffer, HOLD saves a first fast char that
 *  must not be committed yet, COMMIT is an ordinary insert. */
const DECISION = {
  BEGIN: 'begin',
  APPEND: 'append',
  HOLD: 'hold',
  COMMIT: null,
};

export class PasteBurst {
  /** `pendingFirst` is the held first fast char, `{ ch, at }`. */
  constructor() {
    this.lastCharAt = 0;
    this.burstCount = 0;
    this.suppressUntil = 0;
    this.buffer = '';
    this.active = false;
    this.pendingFirst = null;
  }

  _note(now) {
    this.burstCount = now - this.lastCharAt <= PASTE_BURST_CHAR_INTERVAL_MS ? this.burstCount + 1 : 1;
    this.lastCharAt = now;
  }

  /** A printable char. HOLD on the first fast char, APPEND while a burst runs, BEGIN when
   *  the burst count passes the threshold. A second fast char promotes the held one. */
  onChar(now) {
    this._note(now);
    if (this.active) {
      this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
      return DECISION.APPEND;
    }
    if (this.pendingFirst && now - this.pendingFirst.at <= PASTE_BURST_CHAR_INTERVAL_MS) {
      this.active = true;
      this.buffer = this.pendingFirst.ch;
      this.pendingFirst = null;
      this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
      return DECISION.APPEND;
    }
    if (this.burstCount >= PASTE_BURST_MIN_CHARS) return DECISION.BEGIN;
    this.pendingFirst = { ch: '', at: now };
    return DECISION.HOLD;
  }

  /** codex-rust pending_char(): the held char is painted while held, never consumed. */
  heldChar() {
    return this.pendingFirst ? this.pendingFirst.ch : '';
  }

  /** A fast char arrives while HOLDing: caller already knows the char, pass it in. */
  beginFromPending(ch, now) {
    this.active = true;
    this.buffer = ch;
    this.pendingFirst = null;
    this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
  }

  /** Retro-grab: prepend the caller's rewound chars to whatever the burst already holds. */
  beginWithRetro(grabbed, now) {
    this.active = true;
    this.buffer = this.buffer + grabbed;
    this.pendingFirst = null;
    this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
  }

  /** Enter/tab inside an active burst: append instead of invoking the shortcut. */
  appendControl(ch, now) {
    if (!this.active) return false;
    if (this.pendingFirst) { this.buffer += this.pendingFirst.ch; this.pendingFirst = null; }
    this.buffer += ch;
    this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
    return true;
  }

  /** Enter within the suppress window is a paste newline, not a submit. */
  newlineIsPaste(now) {
    return this.active && now <= this.suppressUntil;
  }

  /** Idle past the timeouts: emit the buffer as one paste, or release a held char. */
  flushIfDue(now) {
    const timeout = this.active ? PASTE_BURST_ACTIVE_IDLE_TIMEOUT_MS : PASTE_BURST_CHAR_INTERVAL_MS;
    if (this.lastCharAt && now - this.lastCharAt <= timeout) return null;
    if (!this.active && !this.pendingFirst) return null;
    return this.flush();
  }

  /** Flush the buffer as one paste, or release a held char as typed. */
  flush() {
    if (this.active) {
      if (this.pendingFirst) { this.buffer = this.pendingFirst.ch + this.buffer; this.pendingFirst = null; }
      this.active = false;
      this.lastCharAt = 0;
      this.burstCount = 0;
      const out = this.buffer;
      this.buffer = '';
      return { pasted: out };
    }
    if (this.pendingFirst) {
      const ch = this.pendingFirst.ch;
      this.pendingFirst = null;
      return { typed: ch };
    }
    return null;
  }

  clearWindow() {
    this.pendingFirst = null;
    this.burstCount = 0;
  }
}
