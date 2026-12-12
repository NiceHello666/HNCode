// Paste-burst detection for terminals without bracketed paste.
//
// WHY THIS EXISTS. On Windows especially, a paste often arrives as a rapid stream of ordinary key
// events — characters, Enter, Tab — rather than one paste event. Without detection, that stream
// submits on every newline in the pasted text (Enter means "send" in the composer), and a shortcut
// bound to a character (a `?` draft, a `!` shell toggle) fires mid-paste on text the user never
// typed. Both read as the editor being broken.
//
// THE SHAPE. A pure state machine, in the same sense the terminal's own paste handling is: no DOM,
// no timer of its own — the caller feeds it character events and a periodic tick, and applies what
// comes back. Decisions it can return:
//
//   hold     — the first character of a possible burst: keep it back for a moment, because a burst
//              that gets classified as typing after being shown is worse than a one-frame delay.
//   buffer   — a burst is in progress: accumulate instead of inserting.
//   typed    — an ordinary keystroke: insert it as normal typing.
//   paste    — the burst is over and it WAS a paste: the accumulated string is one paste.
//
// WHAT COUNTS AS A BURST. Speed, not content: more characters than typing reaches inside the window,
// or a control character arriving mid-stream. The thresholds are generous on purpose — a fast typist
// must never see their words held back, so the bar is above what ten fingers can do.

/**
 * The tunables, exported because a test drives the clock and wants to be exact.
 *
 * WINDOW_MS is how long a possible burst stays open after its last character. 350ms is above the
 * fastest sustained typing (about 15 chars/s between identical keys) and far below a human pause.
 * BURST_CHARS is the count that switches from "hold one char" to "this is a paste": thirty
 * characters in the window is beyond every typing speed measured.
 */
export const WINDOW_MS = 350;
export const BURST_CHARS = 30;

const Decision = {
  Typed: 'typed',
  Hold: 'hold',
  Buffer: 'buffer',
  Paste: 'paste',
};

export function createPasteBurst() {
  let buffer = '';          // the burst's characters, in order
  let firstAt = 0;          // when the burst's first character arrived
  let lastAt = 0;           // when its most recent one did
  let held = null;          // the single char being withheld on a possible burst, or null
  let heldAt = 0;
  let active = false;       // a burst was declared: everything until quiet is buffer

  const quiet = (now) => now - lastAt > WINDOW_MS;

  /** The pasted string and the state left behind, when a burst is closed out. */
  const flushPaste = () => {
    const out = buffer + (held || '');
    buffer = '';
    held = null;
    active = false;
    return out;
  };

  /**
   * One printable character, as typing.
   *
   * NON-ASCII PASSES THROUGH. An IME commit or a CJK character arrives as one event that carries a
   * whole word; holding it would visibly lag every Chinese sentence, and an IME burst is not a paste.
   * Only ASCII is burst-shaped.
   */
  function onPlainChar(ch, now = Date.now()) {
    if (!ch || ch.length !== 1 || ch.codePointAt(0) > 0x7f) {
      // A non-ASCII character ends any held first char as ordinary typing: the reader moved on.
      if (held !== null) { const c = held; held = null; active = false; return { decision: Decision.Typed, char: c + ch }; }
      return { decision: Decision.Typed, char: ch };
    }
    if (active) {
      buffer += ch;
      lastAt = now;
      return { decision: Decision.Buffer };
    }
    if (held !== null) {
      // A SECOND character inside the window. Two fast characters are still ordinary typing — the
      // bar for calling it a paste is the COUNT, not the pair — so both are released as typing.
      const c = held;
      held = null;
      if (now - heldAt > WINDOW_MS) return { decision: Decision.Typed, char: c + ch };
      // The count is what decides. Held char + this one + the window still open means the burst
      // counter starts here.
      burstStart(now, c + ch);
      return { decision: Decision.Buffer };
    }
    // A FIRST character: held briefly, so a burst never shows its head as typing and then
    // reclassifies. Released as typing on the next tick if nothing follows.
    held = ch;
    heldAt = now;
    return { decision: Decision.Hold };
  }

  /** Enter or Tab arriving mid-burst: a newline INSIDE the paste, not a submit. */
  function appendControl(ch, now = Date.now()) {
    if (active) {
      buffer += ch;
      lastAt = now;
      return { decision: Decision.Buffer };
    }
    if (held !== null) {
      // A control character right after one held char: promote the held char into a burst. A newline
      // typed by hand never follows the first character within the window at typing speed.
      const c = held;
      held = null;
      burstStart(now, c + ch);
      return { decision: Decision.Buffer };
    }
    return { decision: Decision.Typed, char: ch };
  }

  /** A burst is declared: everything from here until the window goes quiet is one paste. */
  function burstStart(now, seed) {
    active = true;
    buffer = seed;
    firstAt = now;
    lastAt = now;
  }

  /**
   * The periodic tick: close a burst whose window has gone quiet.
   *
   * Returns the pasted string when a burst was flushed, `null` when nothing was pending. A held first
   * character whose window closed WITHOUT a second character was ordinary typing after all.
   */
  function flushIfDue(now = Date.now()) {
    if (active && quiet(now)) {
      return { decision: Decision.Paste, text: flushPaste() };
    }
    if (!active && held !== null && now - heldAt > WINDOW_MS) {
      const c = held;
      held = null;
      return { decision: Decision.Typed, char: c };
    }
    return null;
  }

  /**
   * Non-text input (arrow keys, chords) must not land inside a pending burst.
   *
   * A HELD CHARACTER IS RELEASED AS TYPING — the reader moved to edit, so the withheld char belongs in
   * the buffer before the arrow acts. AN ACTIVE BURST IS KEPT: arrows inside a pasted block are part of
   * the paste's newline navigation being emulated, and flushing it early would split one paste in two.
   * Only a call to `flushIfDue` closes an active burst.
   */
  function beforeModifiedInput(now = Date.now()) {
    if (!active && held !== null) {
      const c = held;
      held = null;
      return c;
    }
    return '';
  }

  /** A burst abandoned mid-flight (submit, modal open): what was buffered, and the state cleared. */
  function take() {
    if (!active && held === null) return '';
    return flushPaste();
  }

  return { onPlainChar, appendControl, flushIfDue, beforeModifiedInput, take };
}
