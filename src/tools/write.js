// Write tool — mirrors the hncode Write tool schema & behavior.

import fs from 'node:fs';
import { resolvePath, ensureDir, truncateBuf, checkpointBeforeWrite } from './utils.js';
// THE SAME DIGEST THE READ TOOL USES. The read pool is compared by Edit for staleness, and a second hashing
// scheme — however strong — would make every snapshot written here incomparable with the ones Read records.
import { hashStr, hashRegion } from './read.js';
import { uiText } from '../i18n.js';

export const spec = {
  name: 'Write',
  // THE DESCRIPTION IS WHERE THIS TOOL STATES ITS OWN DANGER: it is the text the model reads
  // when deciding whether to call it. A warning kept only in the system prompt is read once at
  // the start of a long turn and is easy to drift from by the end of it.
  //
  // Written through `uiText` so a reader whose interface is Chinese gets the same rules in
  // Chinese: the tool's own contract is not a place to leave someone guessing.
  description: uiText([
    'Create a file, or REPLACE a whole one.',
    '',
    'OVERWRITE IS DESTRUCTIVE: every byte in the target is replaced by `content`. Before calling',
    'this with the default mode on a file that already exists:',
    '  1. Read it first. Never write over a file you have not read this turn.',
    '  2. Prefer Edit for changing part of a file. Edit leaves the rest alone and its diff is',
    '     reviewable; Write replaces the whole thing, which is how a file loses the parts nobody',
    '     asked about.',
    '  3. Stay inside the workspace. Do not write to config, credential, lock or history files',
    '     unless the user asked for exactly that file.',
    '',
    'Writing over an existing file from memory is the usual way this tool destroys work: the',
    'model is sure of the contents from earlier in the turn, the file has moved on, and the',
    'write says nothing about it.',
    '',
    'mode: overwrite (default) | append.',
  ].join('\n')),
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path to the file.' },
      content: { type: 'string', description: 'Content to write.' },
      mode: { type: 'string', enum: ['overwrite', 'append'], default: 'overwrite', description: 'Overwrite or append.' },
    },
    required: ['path', 'content'],
  },
  async execute(args, ctx) {
    // Validate BEFORE touching the filesystem. A truncated or malformed tool call
    // arrives as `{ raw, _rawLen }` (agent.js falls back to that shape when the
    // streamed JSON will not parse) or with `content` simply missing — and
    // `fs.writeFileSync(p, undefined)` then threw Node's own
    // `The "data" argument must be of type string…`, which told the model nothing
    // about what to do or why. An unvalidated path is worse: `resolvePath(undefined)`
    // resolves to the workspace root, so a truncated call could target the wrong
    // file while the model believed it was writing a new one.
    const truncated = args && args.raw
      ? ` The arguments did not parse as JSON${args._rawLen ? ` (${args._rawLen} characters received)` : ''} — the call was most likely truncated. Retry, and split a large file across several Write calls (first part with mode "overwrite", the rest appended with mode "append").`
      : '';
    const path_ = args && args.path;
    if (typeof path_ !== 'string' || !path_.trim()) {
      return `Error: \`path\` is required and must be a non-empty string.${truncated}`;
    }
    if (typeof args.content !== 'string') {
      const got = args.content === null ? 'null' : typeof args.content;
      return `Error: \`content\` is required and must be a string (got ${got}).${truncated}`;
    }
    let p;
    try { p = resolvePath(path_, ctx); } catch (e) { return e.message; }
    // `mode` is an enum in the schema, but the schema is not enforced locally: an
    // unexpected value silently meant "overwrite" before. Say so instead.
    const mode = args.mode == null ? 'overwrite' : args.mode;
    if (mode !== 'overwrite' && mode !== 'append') {
      return `Error: invalid mode ${JSON.stringify(mode)}; use "overwrite" or "append".`;
    }
    // Checkpoint the pre-write content so /undo can put it back (file-history.js).
    // Taken BEFORE the write, once per turn, so the recorded version is the state
    // before any of this turn's changes.
    checkpointBeforeWrite(p, ctx);
    try {
      ensureDir(p);
      const flag = mode === 'append' ? 'a' : 'w';
      fs.writeFileSync(p, args.content, { flag });
    } catch (e) { return `Error writing ${path_}: ${e.message}`; }
    // THE FILE AS IT NOW STANDS, so the next edit needs no Read.
    //
    // The result used to be one sentence — "Wrote a.txt." — which told the model what it asked for and nothing
    // about what the file says. Every follow-up edit therefore began with a Read of the same file: a whole round
    // trip whose only purpose was to learn something the write already knew. Edit has returned its region this way
    // for a while; Write now does the same, and registers the snapshot so a follow-up Edit inside these lines is
    // accepted without one.
    //
    // NOT EMPTY, for the reason this used to be a sentence: some providers reject a tool message with no content,
    // and a model that reads nothing back cannot tell a successful write from a call that was dropped.
    return writtenExcerpt(p, ctx);
  },
};

/** How much of a freshly written file the model is shown. */
const WRITE_PREVIEW_LINES = 60;

/**
 * The file a Write just produced, in the same `N<TAB>text` form the Read tool uses.
 *
 * A WHOLE-FILE PREVIEW IS CAPPED. A write can be a thousand lines, and pasting all of them back into the
 * conversation spends the budget on text the model itself just supplied. The first sixty lines plus a line count
 * say what the file is; the snapshot is registered for the WHOLE file, so an edit anywhere inside it is still
 * accepted without a Read.
 *
 * Returns '' when the read-back fails, which leaves the snapshot untouched and the write itself already done.
 */
function writtenExcerpt(filePath, ctx) {
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
  const lines = String(text).split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const total = lines.length;
  const shown = Math.min(total, WRITE_PREVIEW_LINES);
  if (ctx) {
    const pool = (ctx.readPool = ctx.readPool || new Map());
    // THE SAME DIGEST THE READ TOOL RECORDS, because Edit compares against it. Anything else — a stronger hash
    // included — makes every snapshot written here look like a different file, and the follow-up edit is refused
    // as stale against content it just wrote.
    pool.set(filePath, {
      fileHash: hashStr(text),
      lines: total,
      regions: [{ start: 1, end: shown, hash: hashRegion(lines, 1, shown) }],
    });
  }
  const out = [];
  for (let i = 1; i <= shown; i++) out.push(`${i}\t${lines[i - 1]}`);
  if (total > shown) out.push(`… ${total - shown} more line(s); the whole file is registered for editing.`);
  return out.join('\n');
}
