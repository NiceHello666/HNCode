// Paste-burst state machine (ported from codex-rust paste_burst.rs).
// Windows terminals without bracketed paste deliver a paste as a rapid stream of
// Char/Enter/Tab key events; this buffers the burst and flushes it as one paste
// so Enter inside it becomes a newline instead of a submit.

export const PASTE_BURST_MIN_CHARS = 3;
// Enter pressed within this window after burst activity is a paste newline.
export const PASTE_ENTER_SUPPRESS_WINDOW_MS = 120;
// Two plain chars faster than this begin a burst.
export const PASTE_BURST_CHAR_INTERVAL_MS = 8;
// Idle time that ends an active burst (longer than the interval: terminal pacing jitters).
export const PASTE_BURST_ACTIVE_IDLE_TIMEOUT_MS = 60;

const DECISION = {
  BEGIN: 'begin',           // start buffering; caller must retro-grab recent chars
  APPEND: 'append',         // burst active; char goes into the buffer
  HOLD: 'hold',             // first fast char saved; caller must not commit it yet
  COMMIT: null,             // not a paste; caller inserts normally
};

export class PasteBurst {
  constructor() {
    this.lastCharAt = 0;
    this.burstCount = 0;
    this.suppressUntil = 0;
    this.buffer = '';
    this.active = false;
    this.pendingFirst = null; // { ch, at }
  }

  _note(now) {
    this.burstCount = now - this.lastCharAt <= PASTE_BURST_CHAR_INTERVAL_MS ? this.burstCount + 1 : 1;
    this.lastCharAt = now;
  }

  /** A printable char. Returns DECISION.* for the caller to act on. */
  onChar(now) {
    this._note(now);
    if (this.active) {
      this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
      return DECISION.APPEND;
    }
    if (this.pendingFirst && now - this.pendingFirst.at <= PASTE_BURST_CHAR_INTERVAL_MS) {
      // Second fast char: begin without retro-grab (the first was never committed).
      this.active = true;
      this.buffer = this.pendingFirst.ch;
      this.pendingFirst = null;
      this.suppressUntil = now + PASTE_ENTER_SUPPRESS_WINDOW_MS;
      return DECISION.APPEND;
    }
    if (this.burstCount >= PASTE_BURST_MIN_CHARS) return DECISION.BEGIN;
    this.pendingFirst = { ch: '', at: now }; // ch filled by caller retroactively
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

  /** Retro-grab: caller rewinds `n` chars it already committed into the composer. */
  beginWithRetro(grabbed, now) {
    this.active = true;
    // Keep whatever the burst already buffered (the pending-first path commits
    // chars into the buffer before a later char promotes to BEGIN): prepend.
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

  flush() {
    if (this.active) {
      // The held first char was never committed by the caller — fold it in now.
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
