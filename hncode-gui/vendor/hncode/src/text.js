// Text measurement, colouring and wrapping.

import { C } from './colors.js';
import { visualWidth, expandTabs } from './term.js';

// The ESC byte, as its own string. Every escape scan starts by comparing against this rather than writing '\x1b',
// which keeps the regexes and the string walks recognisably the same test.
export const ESC = '\x1b';

export { expandTabs };

/** Remove every escape sequence, leaving what the terminal would actually draw. */
export function stripAnsi(s) {
  const str = String(s);
  // One pass to find the ESC; almost every row has none, and those rows are then copied zero times.
  if (str.indexOf('\x1b') < 0) return str;
  return str
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\x1b\[[0-9;?]* [a-zA-Z]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
}

// Make UNTRUSTED text safe to paint: file contents from Read, command output from Bash, diff bodies, tool arguments.
export function sanitizeText(s) {
  return String(s == null ? '' : s)
    .replace(/\x1b/g, '^[')
    .replace(/\x07/g, '^G')
    .replace(/\x08/g, '^H')
    .replace(/[\x0b\x0c]/g, ' ')
    .replace(/[\x00-\x06\x0e-\x1f\x7f]/g, '');
}

/** How much of a running command's output to KEEP, not just display. */
export const LIVE_OUTPUT_MAX_CHARS = 64 * 1024;

/** The last `max` CHARACTERS of `s`, cut on a line boundary so the tail never starts mid-line. */
export function tailChars(s, max) {
  const str = String(s == null ? '' : s);
  if (str.length <= max) return str;
  const cut = str.slice(str.length - max);
  const nl = cut.indexOf('\n');
  return nl >= 0 ? cut.slice(nl + 1) : cut;
}

/** Visible width of a string that may carry ANSI escapes. visualWidth already strips
 *  escapes and memoises by the original string, so no second strip pass is needed here. */
export function visualCol(s) {
  const str = String(s);
  const len = str.length;
  let i = 0;
  while (i < len) {
    const c = str.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return visualWidth(str);
    i++;
  }
  return len;
}

/** Wrap `text` in colour `c`, closing with a full reset. */
export function col(text, c) { return c + String(text) + C.reset; }

/** Visible width of a styled ASCII string in ONE pass, or -1 when it is not one.
 *  An escape sequence the stripper would recognise is skipped, any other byte above
 *  the printable range or an unparsed escape returns -1 so the caller falls back. */
function asciiWidthSkippingEscapes(str) {
  let w = 0;
  const n = str.length;
  let i = 0;
  while (i < n) {
    const c = str.charCodeAt(i);
    if (c === 0x1b) {
      i++;
      if (i >= n) return -1;
      const kind = str.charCodeAt(i);
      if (kind === 0x5b) {
        i++;
        while (i < n) {
          const d = str.charCodeAt(i);
          if ((d >= 0x30 && d <= 0x3f) || d === 0x20) { i++; continue; }
          break;
        }
        if (i < n && (str.charCodeAt(i) >= 0x41 && str.charCodeAt(i) <= 0x7a)) { i++; continue; }
        return -1;
      }
      if (kind === 0x5d) {
        i++;
        let closed = false;
        while (i < n) {
          const d = str.charCodeAt(i);
          if (d === 0x07) { i++; closed = true; break; }
          if (d === 0x1b && i + 1 < n && str.charCodeAt(i + 1) === 0x5c) { i += 2; closed = true; break; }
          i++;
        }
        if (!closed) return -1;
        continue;
      }
      return -1;
    }
    if (c < 0x20 || c > 0x7e) return -1;
    w++;
    i++;
  }
  return w;
}

/** Pad or truncate to exactly `w` VISIBLE columns, carrying escapes through untouched. */
export function fitAnsi(s, w) {
  const str = String(s);
  const fast = asciiWidthSkippingEscapes(str);
  const v = fast < 0 ? visualCol(str) : fast;
  if (v < w) return str + ' '.repeat(w - v);
  if (v === w) return str;
  let out = '';
  let n = 0;
  let i = 0;
  while (i < str.length) {
    if (str[i] === ESC) {
      const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(str.slice(i))
        || /^\x1b\[[0-9;?]* [a-zA-Z]/.exec(str.slice(i))
        || /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(str.slice(i));
      if (m) { out += m[0]; i += m[0].length; continue; }
    }
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = visualWidth(ch);
    if (n + cw > w) break;
    n += cw;
    out += ch;
    i += cp > 0xffff ? 2 : 1;
  }
  if (n < w) out += ' '.repeat(w - n);
  return out;
}

/** Greedy word wrap to `width` VISIBLE columns. */
/** Wrap a STYLED string to `width` VISIBLE columns. */
export function wrapStyled(str, width) {
  const src = String(str == null ? '' : str);
  const limit = Math.max(1, width | 0);
  const out = [];
  // SPLIT INTO TOKENS: escape sequences, spaces, and everything else.
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] === ESC) {
      const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(src.slice(i))
        || /^\x1b\[[0-9;?]* [a-zA-Z]/.exec(src.slice(i))
        || /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(src.slice(i));
      if (m) { tokens.push({ esc: true, text: m[0], w: 0 }); i += m[0].length; continue; }
    }
    const cp = src.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    if (ch === ' ') { tokens.push({ space: true, text: ' ', w: 1 }); i += ch.length; continue; }
    tokens.push({ text: ch, w: visualWidth(ch) });
    i += ch.length;
  }

  let line = '';
  let lineW = 0;
  const pushLine = () => { if (line) out.push(line); line = ''; lineW = 0; };

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    if (tok.space) {
      // A space at the start of a line is dropped: it is the gap the wrap left behind.
      if (lineW === 0) continue;
      if (lineW + tok.w > limit) { pushLine(); continue; }
      line += tok.text; lineW += tok.w;
      continue;
    }
    if (tok.esc) { line += tok.text; continue; }
    if (lineW + tok.w > limit) {
// The word does not fit: break before it. The escape sequences that opened the
      pushLine();
      line += tok.text; lineW = tok.w;
      continue;
    }
    line += tok.text; lineW += tok.w;
  }
  pushLine();
  if (!out.length) out.push('');
  return out;
}

// THE WORD AND CHARACTER WIDTHS ARE MEASURED INLINE, NOT VIA `visualCol`.
const ASCII_ONLY = /^[\x20-\x7e]*$/;
const widthOf = (s) => {
  // The per-CHARACTER loop below is the hotter of the two, so a single character is
  // checked with a char code rather than the regex engine.
  if (s.length === 1) {
    const c = s.charCodeAt(0);
    return c >= 0x20 && c <= 0x7e ? 1 : visualCol(s);
  }
  return ASCII_ONLY.test(s) ? s.length : visualCol(s);
};

export function wrapWords(str, width) {
  width = Math.max(1, width | 0);
  const out = [];
  let line = '';
  let lineW = 0;
  // Tabs are expanded first: `visualCol` counts '\t' as 0 columns while the terminal advances to the next stop, which
  // made the row wider than computed and wrapped it onto the following line.
  const words = expandTabs(str).split(' ');
  for (const w of words) {
    const wW = widthOf(w);
    if (wW > width) {
      if (line) { out.push(line); line = ''; lineW = 0; }
      let chunk = '';
      let cw = 0;
      for (const ch of w) {
        const chw = widthOf(ch);
        if (cw + chw > width) { out.push(chunk); chunk = ''; cw = 0; }
        chunk += ch; cw += chw;
      }
      if (chunk) { line = chunk; lineW = cw; }
      continue;
    }
    const sep = line ? 1 : 0;
    if (lineW + sep + wW <= width) {
      line = line ? line + ' ' + w : w;
      lineW += sep + wW;
    } else {
      if (line) out.push(line);
      line = w;
      lineW = wW;
    }
  }
  if (line) out.push(line);
  else if (out.length === 0) out.push('');
  return out;
}

