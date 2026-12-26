// The input line: its prompt, its collapsed pastes, and its selection.

import { C } from './colors.js';
import { mixEsc } from './animate.js';

/** What the composer shows for this state: the buffer, the caret, and the prompt prefix. */
export function composerInput(state) {
  const shell = state.inputMode === 'bash';
  const prefix = state.stdinMode ? '▸ ' : (shell ? '! ' : '> ');
  return { text: state.input || '', caret: state.caret || 0, prefix };
}

/** Marker text for a collapsed paste. `chars` shows on single-line pastes, where
 *  "1 lines" reads as noise and the SIZE is the only useful fact. */
export function pasteMarker(id, lineCount, kind = 'paste', chars = 0) {
  if (kind === 'image') return `[paste #${id} image]`;
  if (lineCount > 1) return `[paste #${id} +${lineCount} lines]`;
  return chars ? `[paste #${id} ${chars} chars]` : `[paste #${id} 1 line]`;
}

/** The tail of any collapsed-paste marker: `+L lines`, `L lines`, `N chars`, `1 line`, or `image`. */
export const PASTE_MARKER_RE = /\[paste #(\d+) (?:\+\d+ lines|\d+ lines|\d+ chars|1 line|image)\]/g;

const MARKER_LEFT_RE = /\[paste #(\d+) (?:\+\d+ lines|\d+ lines|\d+ chars|1 line|image)\]$|\[paste #\d+ [^\]]*$/;
const MARKER_RIGHT_RE = /^\[paste #(\d+) (?:\+\d+ lines|\d+ lines|\d+ chars|1 line|image)\]|^\[paste #\d+ [^\]]*/;
/** tail, a missing `]`. Deleting through the middle of a chip leaves one behind, and */
const DAMAGED_MARKER_RE = /\[paste #[^\]]*\]?|\[paste #$/g;

/** Expand every `[paste #N …]` marker in `text` back to its real content. */
export function expandPastes(text, pastes) {
  if (!pastes || !text || !text.includes('[paste #')) return text;
  return text.replace(PASTE_MARKER_RE, (whole, id) => {
    const entry = pastes.get(Number(id));
    if (!entry) return '';
    // A PASTED FILE IS A QUOTED PATH. The window put it there; the user did not type it. Unquoted, a
    // path with a space splits into two words and a Windows path with a parenthesis breaks a command.
    if (entry.kind === 'image' || looksLikePath(entry.text)) return quotePath(entry.text);
    return entry.text;
  });
}

/** Strip DAMAGED markers — `[paste #N …` fragments a mid-chip edit left behind — and any */
export function stripDamagedMarkers(text) {
  const s = String(text == null ? '' : text);
  if (!s.includes('[paste #')) return s;
  return s.replace(DAMAGED_MARKER_RE, '').replace(/ {2,}/g, ' ').trim();
}

/** Is this payload a single path, rather than prose somebody typed? */
function looksLikePath(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s || s.includes('\n')) return false;
  // A sentence: several words with spaces between them. A path may have spaces, but never three words,
  // so a payload that is only a path is short and has an extension or a separator.
  if (/\.[A-Za-z0-9]{1,5}$/.test(s)) return true;
  // No extension: a directory pasted from Explorer, which still arrives as one line with separators.
  return !/\s/.test(s) && /[\\/]/.test(s);
}

/** Wrap a path in double quotes, unless it is already quoted. */
function quotePath(p) {
  const s = String(p == null ? '' : p).trim();
  if (!s) return s;
  // ALREADY QUOTED IS NOT QUOTED AGAIN: a path the user pasted with quotes would come out as ""…""
  if (/^"[\s\S]*"$/.test(s) || /^'[\s\S]*'$/.test(s)) return s;
  return `"${s}"`;
}

/** Chip each collapsed-paste marker with a selection background, leaving non-marker text untouched. */
export function highlightPasteMarkers(row, hoverId = null, surface = C.bg, hoverAmt = 1) {
  const s = String(row);
  if (!s.includes('[paste #')) return s;
  // The hovered chip fades its foreground from the chip colour toward the hover accent
  // (a number 0..1 from the frame composer; a plain hoverId still means fully lit).
  const amt = typeof hoverAmt === 'number' ? Math.max(0, Math.min(1, hoverAmt)) : 1;
  const lit = amt <= 0 ? C.white : amt >= 1 ? C.hover : mixEsc(C.white, C.hover, amt);
  return s.replace(PASTE_MARKER_RE, (m, id) => {
    const after = C.bgReset + surface;
    if (Number(id) === hoverId && amt > 0) return lit + C.selBg + m + after;
    return C.selBg + m + after;
  });
}

/** Which paste number, if any, occupies this input index. Returns null when none does. */
export function pasteMarkerIdAt(input, idx) {
  const cur = String(input == null ? '' : input);
  if (!cur.includes('[paste #')) return null;
  for (const m of cur.matchAll(PASTE_MARKER_RE)) {
    const at = m.index;
    if (idx >= at && idx <= at + m[0].length) return Number(m[1]);
  }
  return null;
}

/** Expand the collapsed paste the caret index lands on, in place. Returns true when one was expanded. */
export function expandPasteMarkerAt(state, idx, onChanged) {
  const cur = state.input || '';
  if (!cur.includes('[paste #')) return false;

  for (const m of cur.matchAll(PASTE_MARKER_RE)) {
    const at = m.index;
    const end = at + m[0].length;
    // Clicking any character of the chip targets it: including the character after the last one, which is where a
    // click on the closing bracket rounds to.
    if (idx < at || idx > end) continue;
    const entry = state.pastes && state.pastes.get(Number(m[1]));
    if (!entry) return false;
    state.input = cur.slice(0, at) + entry.text + cur.slice(end);
    // The caret goes AFTER the expanded text, so the next keystroke continues where it ends rather than landing in the
    // middle of the paste the user just revealed.
    state.caret = at + entry.text.length;
    state.composerSel = null;
    if (typeof onChanged === 'function') onChanged();
    return true;
  }
  return false;
}

/** Apply a selection background to the text portion of a composer row. */
export function highlightSelection(text, textStart, selAnchor, selHead) {
  if (!text) return text;
  const a = Math.min(selAnchor, selHead);
  const h = Math.max(selAnchor, selHead);
  let out = '';
  let inSel = false;
  for (let i = 0; i < text.length; i++) {
    const globalIdx = textStart + i;
    const want = globalIdx >= a && globalIdx < h;
    if (want && !inSel) { out += C.selBg; inSel = true; }
    else if (!want && inSel) { out += C.bg; inSel = false; }
    out += text[i];
  }
  if (inSel) out += C.reset;
  return out;
}

/** The collapsed-paste marker adjacent to the caret, in the given direction. */
export function adjacentPasteMarker(text, caret, dir) {
  const s = String(text || '');
  const c = Math.max(0, Math.min(s.length, caret));
  if (dir < 0) {
    const m = MARKER_LEFT_RE.exec(s.slice(0, c));
    if (m) return { start: c - m[0].length, end: c, id: m[1] ? Number(m[1]) : null };
  } else {
    const m = MARKER_RIGHT_RE.exec(s.slice(c));
    if (m) return { start: c, end: c + m[0].length, id: m[1] ? Number(m[1]) : null };
  }
  return null;
}
