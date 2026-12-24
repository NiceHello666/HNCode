// OSC 8 terminal hyperlinks.
//
// WHY A SEPARATE MODULE. The wrap functions measure and cut by VISIBLE width; a hyperlink is an
// escape sequence that wraps text without adding width. Mixing the two in `wrapWords` made every
// measurer in the program need an escape-aware case — and the ones that missed it put the URL's
// bytes in the width and broke the frame. Here the annotation is applied LAST, to an already-wrapped
// and already-measured string, so no measurer ever sees it.
//
// THE SHAPE FOLLOWS codex's terminal_hyperlinks: `urlLike()` decides WHAT is a link, `hyperlinkText()`
// decides HOW it is written. Support is probed once per process, because the escape is ignored by a
// terminal that does not know it and must therefore not be sent to one.
import { supportsHyperlinks } from './term-caps.js';

/**
 * Is this token URL-shaped?
 *
 * A SCHEME AND A HOST, not just "contains ://": `git://x` is a link, `C:/repos/x` is a path, and the
 * difference is whether a scheme name appears before the slashes. The host must follow, so a model's
 * `"wait :// hmm"` does not become clickable text.
 */
const URL_RE = /\b[a-zA-Z][a-zA-Z0-9+.-]{1,20}:\/\/[^\s<>"')\]}]+/g;

/** Every URL-shaped token in the text, with its positions. */
export function urlSpans(text) {
  const s = String(text || '');
  const out = [];
  URL_RE.lastIndex = 0;
  let m;
  while ((m = URL_RE.exec(s)) !== null) {
    // A TRAILING PUNCTUATION CLAUSE is prose, not the URL: `see https://x.` links the sentence's
    // full stop to the site. The common set — a sentence's punctuation — is cut off the END.
    let url = m[0].replace(/[.,;:!?]+$/, '');
    // WEB DESTINATIONS ONLY, the codex whitelist. The regex admits any scheme, and a model-crafted
    // `file://` or `javascript:` link written INTO the transcript must not become clickable — a
    // terminal that honours OSC 8 opens it with the OS handler. http/https with a host is the safe set.
    if (!/^https?:\/\//i.test(url) || !/^https?:\/\/[^/\s]+/i.test(url)) {
      if (m[0].length !== url.length) URL_RE.lastIndex = m.index + url.length;
      continue;
    }
    out.push({ start: m.index, end: m.index + url.length, url });
    if (m[0].length !== url.length) URL_RE.lastIndex = m.index + url.length;
  }
  return out;
}

/**
 * Wrap the URL-shaped tokens of `s` in OSC 8.
 *
 * CALLED ON FINISHED LINES. The input is expected to be one visual row whose width is already
 * settled: the escapes add zero visible columns, so the layout cannot move — which is the whole
 * reason this exists as a post-pass rather than part of the wrap.
 *
 * THE ID IS THE URL ITSELF. An id lets the terminal reuse a link it already resolved; the same URL
 * appearing in several rows then costs one annotation.
 */
export function hyperlinkText(s) {
  const str = String(s || '');
  if (!str) return str;
  // A ROW WITH NO `://` CANNOT HOLD A URL-SHAPED TOKEN, so the whole scan is skipped. Most
  // rows are prose, and the regex over every row was measurable in a streaming profile.
  if (str.indexOf('://') < 0) return str;
  if (!supportsHyperlinks()) return str;
  const spans = urlSpans(str);
  if (!spans.length) return str;
  let out = '';
  let at = 0;
  for (const sp of spans) {
    out += str.slice(at, sp.start);
    // The plain text inside the link STAYS as it is (possibly ANSI-coloured); only the OSC 8
    // wrapper is added. `\x1b]8;;URL\x1b\\` opens, `\x1b]8;;\x1b\\` closes — the ST terminator,
    // which every terminal that implements OSC 8 accepts.
    out += `\x1b]8;;${sp.url}\x1b\\` + str.slice(sp.start, sp.end) + `\x1b]8;;\x1b\\`;
    at = sp.end;
  }
  out += str.slice(at);
  return out;
}
