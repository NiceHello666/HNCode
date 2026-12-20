// FileHistory tool — bring back a file from the checkpoints /undo already keeps.
//
// WHY A TOOL AND NOT A PROMPT LINE
// --------------------------------
// A one-line reminder in the system prompt tells the model that backups exist; it does not
// tell it which ones, for which file, or how to put one back. The index is a JSON file under
// `~/.hncode/file-history/<session-id>/`, one entry per file per turn, with the content as
// the copy was taken — the same data `/checkpoints` shows a person. This exposes it to the
// agent so "I overwrote your file" has an action behind it instead of an apology.
//
// IT ONLY READS AND COPIES BACK. A restore is the one write this tool performs, and it is the
// write a user asked for by losing the file. Every other action is a listing.

import path from 'node:path';
import {
  listCheckpoints, restoreCheckpoint, listSessionStores, checkpointDelta,
} from '../file-history.js';

/** Format an age in ms as something a reader can judge "is that the version I want" by. */
function ageLabel(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function relTo(workspace, p) {
  if (!workspace) return p;
  const rel = path.relative(workspace, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : p;
}

export const spec = {
  name: 'FileHistory',
  description: `Recover a file from the checkpoints this program already keeps. Every file the agent edits or writes is copied first, so the version before a change is still on disk under ~/.hncode/file-history/<session-id>/.

Use it when a file was damaged — overwritten, truncated, emptied, deleted by a bad edit or command — and the user wants the content back. Reach for this BEFORE telling anyone the content is lost.

Actions:
  list     the checkpoints for a file (or for the whole session when no path is given), newest turn first
  sessions every session id that has checkpoints, newest activity first — for a file damaged in an earlier session
  restore  put one checkpoint back on disk, by the \`index\` that \`list\` printed

A checkpoint marked "created here" means the file did not exist at that point, so restoring it DELETES the file. Files over the per-file size limit are listed with no copy and cannot be restored.`,
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['list', 'sessions', 'restore'],
        description: 'list checkpoints, list sessions that have them, or restore one.',
      },
      path: {
        type: 'string',
        description: 'For `list`: only checkpoints of this file. Recommended — the whole session can be hundreds of rows.',
      },
      session: {
        type: 'string',
        description: 'For `list` and `restore`: which session\'s checkpoints. Defaults to the current one.',
      },
      index: {
        type: 'number',
        description: 'For `restore`: the number `list` printed for the row to put back.',
      },
    },
    required: ['action'],
  },
  async execute(args, ctx) {
    const action = String(args.action || 'list').toLowerCase();
    const workspace = (ctx && (ctx.cwd || ctx.workspace)) || process.cwd();
    const sessionId = String(args.session || (ctx && ctx.sessionId) || '') || 'current';

    if (action === 'sessions') {
      const all = listSessionStores();
      if (!all.length) {
        return 'No checkpoints recorded on this machine yet. A copy is taken the first time a turn changes a file.';
      }
      const lines = [`${all.length} session store(s) under ${path.join('~', '.hncode', 'file-history')}:`, ''];
      for (const s of all) {
        const when = s.at ? new Date(s.at).toISOString().slice(0, 16).replace('T', ' ') : '?';
        lines.push(`  ${s.sessionId}  ${String(s.turns).padStart(3)} turn(s)  ${String(s.files).padStart(4)} file(s)  last ${when}`);
      }
      lines.push('', 'Pass one of those ids as `session` to list or restore from it.');
      return lines.join('\n');
    }

    if (action === 'restore') {
      const want = Number(args.index);
      if (!Number.isFinite(want) || want < 1) {
        return 'Error: `index` is required for restore — run the "list" action and pass the number it printed.';
      }
      const all = listCheckpoints(sessionId, { path: args.path });
      const entry = all.find((c) => c.index === want);
      if (!entry) {
        return `Error: no checkpoint ${want} in session ${sessionId}. Run "list" to see the numbers that exist.`;
      }
      const res = restoreCheckpoint(sessionId, entry);
      if (!res.ok) return `Error: could not restore ${entry.path}: ${res.error}`;
      const where = relTo(workspace, entry.path);
      return res.action === 'deleted'
        ? `Removed ${where} — at that checkpoint the file did not exist yet.`
        : `Restored ${where} from turn ${entry.turn} (${ageLabel(entry.ageMs)}).`;
    }

    if (action !== 'list') {
      return `Error: unknown action ${JSON.stringify(action)}; use "list", "sessions" or "restore".`;
    }

    // `list`
    // THE FILTER PATH IS RESOLVED AGAINST THE WORKSPACE, not the process cwd. `listCheckpoints`
    // calls `path.resolve` on what it is given, which would resolve `a.js` against wherever the
    // process happens to be running — the checkpoints are keyed by absolute path, so that
    // looked up the wrong file and reported "no checkpoints".
    const only = typeof args.path === 'string' && args.path.trim()
      ? path.resolve(workspace, args.path)
      : undefined;
    const all = listCheckpoints(sessionId, { path: only });
    if (!all.length) {
      const where = args.path ? ` for ${args.path}` : '';
      return `No checkpoints${where} in session ${sessionId}. Try action "sessions" for other sessions, or check the path is the one the agent edited.`;
    }
    const shown = all.slice(0, 40);
    const lines = [
      `${all.length} checkpoint(s) in session ${sessionId}${shown.length < all.length ? `, newest ${shown.length} shown` : ''}:`,
      '',
    ];
    let lastTurn = null;
    for (const c of shown) {
      if (c.turn !== lastTurn) {
        lastTurn = c.turn;
        lines.push(`turn ${c.turn}  ${ageLabel(c.ageMs)}`);
      }
      const where = relTo(workspace, c.path);
      let what;
      if (!c.existed) what = 'created here (restore deletes it)';
      else if (c.oversized) what = 'too big to copy';
      else {
        const d = checkpointDelta(c);
        what = c.size == null ? 'no copy' : `${c.size} B${d ? `, ${d.lines >= 0 ? '+' : ''}${d.lines} line(s) vs now` : ''}`;
      }
      lines.push(`  ${String(c.index).padStart(3)}  ${what.padEnd(34)} ${where}`);
    }
    lines.push('', 'Restore one with action "restore" and its index.');
    return lines.join('\n');
  },
};
