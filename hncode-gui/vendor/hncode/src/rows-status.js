// Two status rows in the transcript: the compaction card and a reasoning ("thinking") block.
//
// Both return rows that may carry `color` instead of `raw: true` — the caller paints them by wrapping the text in that
// colour, which is what keeps a cached row cheap to re-render.

import { C } from './colors.js';
import { col, visualCol, wrapWords } from './text.js';
import { uiText } from './i18n.js';
import { fmtTokens } from './format.js';
import { SPIN_PLACEHOLDER } from './animate.js';

/**
 * The compaction card:
 *
 *   running   -> blinking bullet + "Compacting context…" (+ optional instruction)
 *   done      -> solid green bullet + "Compaction complete (X → Y tokens)" + a Ctrl-O hint
 *   cancelled -> warning bullet + "Compaction cancelled"
 *
 * Expanded state is the SHARED Ctrl+O one, so one key reveals tool output and compaction summaries alike.
 */
export function compactionRows(msg, width, expanded, spin) {
  const INDENT = '  ';
  const done = msg.phase === 'done';
  const canceled = msg.phase === 'cancelled';
  const bulletColor = done ? C.green : canceled ? C.yellow : C.white;
  // Blink off `spin` — the same monotonic tick the tool-call bullets use. It has to be a STATE-driven phase, NOT
  // `Date.now()`: the render cache is validated against the spin key, so a clock-derived phase changes without
  // invalidating the cache and the bullet renders once and then freezes.
  const on = ((spin || 0) >> 3) % 2 === 0;
  const bullet = (!done && !canceled && !on) ? '  ' : col('● ', bulletColor);
  let head;
  if (done) {
    const detail = (msg.tokensBefore != null && msg.tokensAfter != null)
      ? col(` (${fmtTokens(msg.tokensBefore)} → ${fmtTokens(msg.tokensAfter)} tokens)`, C.gray) : '';
    const hint = (msg.text || '').trim()
      ? col(uiText(` (Ctrl-O to ${expanded ? 'hide' : 'show'} compaction summary)`), C.gray) : '';
    head = bullet + col(uiText('Compaction complete'), C.green + C.bold) + detail + hint;
  } else if (canceled) {
    // TWO paths reach this card: the user interrupted (no reason), and the summariser
    // itself failed (reason carried). A failure must not read as the user's own action.
    const failed = !!msg.reason;
    head = bullet
      + col(uiText(failed ? 'Compaction failed' : 'Compaction cancelled'), (failed ? C.orange : C.yellow) + C.bold)
      + (failed ? col(' (' + msg.reason + ')', C.gray) : '');
  } else {
    head = bullet + col(uiText('Compacting context…'), C.cyan + C.bold);
  }
  const out = [{ text: head, ind: '', raw: true }];
  // WHERE THE EARLIER CONVERSATION WENT.
  //
  // Compaction drops the oldest messages from the model's history AND the oldest rows from the displayed transcript, so
  // a long conversation visibly loses its top. The row above only reported token counts, which reads as "something was
  // deleted". This says what actually happened: the history was summarised, it is still in the session file, and
  // `/recap` reads it back.
  if (done) {
    const trimmed = Number(msg.trimmed) || 0;
    const note = trimmed > 0
      ? uiText(`${trimmed} earlier message${trimmed === 1 ? '' : 's'} left the screen — summarised above, still in the session file (/recap to read it back)`)
      : uiText('the full conversation is still in the session file (/recap to read it back)');
    out.push({ text: INDENT + col(note, C.gray), ind: INDENT, raw: true });
  }
  if (msg.instruction) {
    out.push({ text: INDENT + col(String(msg.instruction), C.gray), ind: INDENT, raw: true });
  }
  if (done && expanded && (msg.text || '').trim()) {
    const bodyW = Math.max(1, width - visualCol(INDENT));
    for (const ln of String(msg.text).replace(/\r\n/g, '\n').split('\n')) {
      if (ln === '') { out.push({ text: '', ind: INDENT, raw: true }); continue; }
      for (const w of wrapWords(ln, bodyW)) {
        out.push({ text: INDENT + col(w, C.gray), ind: INDENT, raw: true });
      }
    }
  }
  return out;
}

/**
 * A reasoning block:
 *
 *   live      -> "<spinner> thinking…" then the LAST 2 content lines, indented
 *   finalized -> "● " marker on the first line, up to 2 preview lines, then a "… (N more lines)" hint
 *
 * All of it is dim text, and the body is italic.
 */
export function thinkingRows(msg, width, expanded) {
  const INDENT = '  ';
  const bodyW = Math.max(1, width - visualCol(INDENT));
  const contentLines = [];
  for (const ln of String(msg.text || '').replace(/\r\n/g, '\n').split('\n')) {
    if (ln === '') { contentLines.push(''); continue; }
    for (const w of wrapWords(ln, bodyW)) contentLines.push(w);
  }
  // AN EMPTY REASONING BLOCK IS A FACT ABOUT THE TURN, so it is still drawn — as one quiet row.
  //
  // A model may emit a `think` event with no text, and the block that spans a tool call can be left
  // with nothing in it. Hiding it made the turn look as if it never reasoned at all; the two states
  // are different and the reader can act on them differently.
  //
  // LIVE IS UNCHANGED: a pending block keeps its spinner, because "thinking, nothing yet" is exactly
  // what is happening. FINISHED AND EMPTY says `(no data)`, which is the honest report.
  const empty = !contentLines.some((l) => l.trim() !== '');
  const PREVIEW = expanded ? Infinity : 2;
  // The reasoning BODY is italic; the "thinking…" label and the "N more lines" hint are NOT. Closed with endItalic
  // rather than a reset, so the row keeps the dim grey it is drawn in.
  const it = (s) => (s === '' ? s : C.italic + s + C.endItalic);
  const out = [];
  if (msg.pending) {
    // The spinner frame is NOT baked in here: a glyph that changes every tick would invalidate this row's cache and
    // re-wrap the whole reasoning block each time, which is what made long thinking look laggy. The caller substitutes
    // the live frame outside the cache instead.
    out.push({ text: SPIN_PLACEHOLDER + uiText(' thinking…'), ind: '', color: C.gray });
    // NOTHING TO PREVIEW YET: `contentLines` holds one empty string for empty text, and drawing
    // it added a blank indented row under the spinner.
    if (empty) return out;
    const vis = contentLines.length > PREVIEW ? contentLines.slice(-PREVIEW) : contentLines;
    for (const l of vis) out.push({ text: it(l), ind: INDENT, color: C.gray });
  } else {
    if (empty) {
      // FINISHED, NOTHING IN IT. One row, no preview and no expand hint: there is nothing to expand.
      out.push({ text: uiText('(no data)'), ind: '● ', color: C.gray });
      return out;
    }
    const shown = contentLines.slice(0, PREVIEW);
    shown.forEach((l, i) => out.push({ text: it(l), ind: i === 0 ? '● ' : INDENT, color: C.gray }));
    if (contentLines.length > PREVIEW) {
      out.push({ text: uiText(`… (${contentLines.length - PREVIEW} more lines, ctrl+o to expand)`), ind: INDENT, color: C.gray });
    }
  }
  return out;
}
