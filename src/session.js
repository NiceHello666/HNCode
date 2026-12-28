// Session store. Sessions persist under ~/.hncode/sessions/<id>.json.

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { recoverSessionFile } from './session-recover.js';
import { appendLog } from './log-file.js';

const DEFAULT_DIR = () => path.join(os.homedir(), '.hncode', 'sessions');
function dir(custom) { return custom || process.env.HNCODE_SESSIONS_DIR || DEFAULT_DIR(); }

/** The resolved session store directory. Exported so the web daemon can read it. */
export function sessionsDir(custom) { return dir(custom); }

// ---- metadata cache --------------------------------------------------------
const _metaCache = new Map(); // key: storeDir (string) -> Map<fullPath, {meta, hasMessages}>
function cacheFor(storeDir, create = true) {
  const d = dir(storeDir);
  let c = _metaCache.get(d);
  if (!c && create) { c = new Map(); _metaCache.set(d, c); }
  return c;
}
export function invalidateSessionCache(storeDir) {
  _metaCache.delete(dir(storeDir));
}
// Public types do not change; this is used by the TUI/headless before a re-list
// if external state is suspected. Our own save/delete already invalidate.

// FIX: single place for the error log so save/load failures are never silent.
function errorLogFile() {
  return path.join(os.homedir(), '.hncode', 'session-errors.log');
}
function logSessionError(op, detail) {
  appendLog(errorLogFile(), `[${new Date().toISOString()}] ${op}: ${detail}\n`);
}

export function newId() {
  // compact, mostly-sorted id, like a timestamp+rand ULID-ish
  return Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
}

/** A session name made from the first thing the user typed. */
export function titleFromPrompt(text) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  if (!line) return '';
  // Count by CODE POINTS: slice(0, 20) on a string of emoji splits one in half and leaves a
  // lone surrogate, which renders as a replacement glyph in the title.
  const chars = Array.from(line);
  return chars.length <= 20 ? line : chars.slice(0, 20).join('') + '…';
}
export function sessionFile(id, storeDir) {
  return path.join(dir(storeDir), `${id}.json`);
}

/** One `session.messages` entry -> the transcript ROW(s) that mirror it. */
export function convRowFor(m) {
  if (!m || typeof m !== 'object') return [];
  const text = typeof m.content === 'string' ? m.content : '';
  if (m.role === 'user') return [{ role: 'user', text }];
  if (m.role === 'tool') return [{ role: 'tool_result', text }];
  if (m.role === 'assistant') {
    const rows = [{ role: 'assistant', text }];
    for (const tc of (Array.isArray(m.toolCalls) ? m.toolCalls : [])) {
      if (!tc || typeof tc !== 'object') continue;
      rows.push({ role: 'tool', toolName: tc.name, toolArgs: tc.args || {}, pending: false });
    }
    return rows;
  }
  return [];
}
// FIX: build the serialized object with a FIXED key order so `updatedAt`
function serializableSession(session) {
  const out = {};
  out.id = session.id;
  out.title = session.title || '';
  out.workspace = session.workspace || '';
  out.model = session.model || '';
  out.createdAt = session.createdAt || Date.now();
// THE SAVE TIME IS NOT THE EDIT TIME. A session is written after every turn AND after a
  out.updatedAt = Number(session.updatedAt) || Date.now();
// Everything else (rounds, steps, plan, focus, swarm, effort, …) is copied AFTER
  for (const k of Object.keys(session)) {
    if (k in out) continue;
    if (k === 'messages' || k === 'transcript') continue;
// `_`-prefixed keys are runtime markers, never session data. `_unrecoverable` says the
    if (k.startsWith('_')) continue;
    out[k] = session[k];
  }
  out.messages = Array.isArray(session.messages) ? session.messages : [];
  if (Array.isArray(session.transcript)) out.transcript = session.transcript;
  return out;
}

// ---- saving -----------------------------------------------------------------
let pendingSave = null;      // { session, storeDir }
let pendingScheduled = false;
let saveTimer = null;

/** How long a queued save may wait. */
const SAVE_DELAY_MS = 3000;

// Declared before its first use: `writeSessionSync` records a failure, and a `let` further down the file would
// put it in the temporal dead zone.
let saveFailure = null;

// ---- incremental serialisation ------------------------------------------------
// The per-message JSON cache is budgeted: an unbounded one held every message's JSON a second
// time, about 8MB on a 2900-message session, so it caps the total and skips large messages.
const MESSAGE_JSON_BUDGET = 2 * 1024 * 1024;
const MESSAGE_JSON_MAX = 4096;
let messageJson = new WeakMap();
let messageJsonBytes = 0;

/** JSON for one message, cached on the object while the cache stays under its byte budget. */
function jsonOf(m) {
  let j = messageJson.get(m);
  if (j === undefined) {
    j = JSON.stringify(m);
    if (j.length > MESSAGE_JSON_MAX) return j;
    if (messageJsonBytes + j.length > MESSAGE_JSON_BUDGET) {
      messageJson = new WeakMap();
      messageJsonBytes = 0;
    }
    messageJson.set(m, j);
    messageJsonBytes += j.length;
  }
  return j;
}

/** Forget a message's cached JSON. Call after editing one IN PLACE. */
export function bumpMessage(m) {
  if (m && typeof m === 'object') messageJson.delete(m);
}

/** `JSON.stringify(session)` without re-serialising messages that have not changed. */
function stringifySession(session) {
  const obj = serializableSession(session);
  const messages = obj.messages;
  // The rest of the object is tiny, so it is serialised normally with a placeholder standing in for the arrays.
  const PLACE = '\u0000HNCODE_PLACEHOLDER\u0000';
  const shallow = { ...obj, messages: PLACE };
  if (Array.isArray(obj.transcript)) shallow.transcript = PLACE;
  const text = JSON.stringify(shallow);
// A REPLACEMENT STRING IS NOT LITERAL. `String.replace` expands `$&`, `` $` ``, `$'` and
  const messagesJson = '[' + messages.map((m) => (m && typeof m === 'object' ? jsonOf(m) : JSON.stringify(m))).join(',') + ']';
  let out = text.replace(JSON.stringify(PLACE), () => messagesJson);
  if (Array.isArray(obj.transcript)) {
    const tr = obj.transcript;
    const trJson = '[' + tr.map((m) => (m && typeof m === 'object' ? jsonOf(m) : JSON.stringify(m))).join(',') + ']';
    out = out.replace(JSON.stringify(PLACE), () => trJson);
  }
  return out;
}

function writeSessionSync(session, storeDir) {
  if (!session || !session.id) return session;
  // Keep the live object's updatedAt in sync for callers that read it back.
  session.updatedAt = Date.now();
  try {
    fs.mkdirSync(dir(storeDir), { recursive: true });
    const target = sessionFile(session.id, storeDir);
    // FIX: unique temp name so two concurrent saves of the same session cannot
    // clobber each other's temp file mid-write.
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
// Compact JSON, no indentation. `null, 2` made the file ~30% larger for a
    const json = stringifySession(session);
    fs.writeFileSync(tmp, json, 'utf8');
    // Atomic replace. If this throws (EXDEV etc.) the temp is cleaned up below.
    fs.renameSync(tmp, target);
    cacheFor(storeDir, false)?.delete(sessionFile(session.id, storeDir));
    // A save that worked clears any earlier failure, so /save-report speaks about the
    // CURRENT state rather than a problem the user already resolved by being told.
    saveFailure = null;
  } catch (e) {
// FIX: never fail silently. Previously an empty catch {} in the TUI meant a
    const detail = e && e.message ? e.message : String(e);
    logSessionError('save', `${session.id}: ${detail}`);
// The log alone was not enough. A session whose transcript had grown past the V8
    if (!saveFailure) saveFailure = { at: Date.now(), id: session.id, detail };
    return session;
  }
  return session;
}

/** Queue a save for the next event-loop tick, coalescing with any other call that lands before then. */
export function saveSessionSoon(session, storeDir) {
  if (!session || !session.id) return session;
  // Update the timestamp NOW so the object a caller reads back is already stamped: the same
  // guarantee the synchronous version gave.
  session.updatedAt = Date.now();
  pendingSave = { session, storeDir };
  if (!pendingScheduled) {
    pendingScheduled = true;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      pendingScheduled = false;
      const job = pendingSave;
      pendingSave = null;
      if (job) writeSessionSync(job.session, job.storeDir);
    }, SAVE_DELAY_MS);
    // The timer must not hold the process open by itself.
    if (saveTimer.unref) saveTimer.unref();
  }
  return session;
}

/** Write any queued save NOW and wait for it. For exit paths, where there is no next tick. */
export function flushSaves() {
  const job = pendingSave;
  pendingSave = null;
  pendingScheduled = false;
  // The timer would fire into an empty queue anyway; clearing it keeps the process from lingering for its sake.
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (job) writeSessionSync(job.session, job.storeDir);
}

/** Save the session, synchronously. The file is on disk when this returns. */
export function saveSession(session, storeDir) {
  return writeSessionSync(session, storeDir);
}

/** Save synchronously. Only for callers that cannot wait for the next tick (exit). */
export function saveSessionNow(session, storeDir) {
  return writeSessionSync(session, storeDir);
}

// The most recent save failure, or null. Set once per failure so a caller can report it
// (the TUI shows a warning) without this module reaching into the UI.

/** The last save failure `{ at, id, detail }`, or null when saving has been clean. */
export function lastSaveFailure() { return saveFailure; }
/** Clear the recorded failure, after a save has succeeded. */
export function clearSaveFailure() { saveFailure = null; }

export function loadSession(id, storeDir) {
  const file = sessionFile(id, storeDir);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    // ENOENT is "no such session" (normal). Anything else is a real read error.
    if (e && e.code !== 'ENOENT') logSessionError('load', `${id}: ${e.message}`);
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
// A file that no longer parses is RECOVERED, not written off. An older hncode wrote
    const fixed = recoverSessionFile(file, text);
    if (fixed && fixed.session) {
      logSessionError('recover', `${id}: ${e.message} -> ${fixed.report.route}, `
        + `${fixed.report.kept} kept, ${fixed.report.dropped} dropped`
        + (fixed.wrote ? `, original kept as ${fixed.backup}` : ', file NOT rewritten'));
      cacheFor(storeDir, false)?.delete(file);
      return fixed.session;
    }
    // FIX: a corrupt file is NOT the same as a missing session. Log it so the
    // user can find the damaged file instead of silently "losing" the session.
    logSessionError('parse', `${id}: ${e.message} (file: ${file})`);
    return null;
  }
}

// Most recent session for a workspace, or globally.
let _dirSnap = null;

export function latestSession(cwd, storeDir, opts = {}) {
  const d = dir(storeDir);
  const wantWs = cwd !== undefined ? path.resolve(cwd) : null;
  const stamp = (m) => (m && (m.updatedAt || m.createdAt)) || 0;

// Every candidate with its mtime, newest first. `stat` is the cheap pass; the head read is the
  let candidates;
  try {
    const dirStat = fs.statSync(d);
    const names = fs.readdirSync(d).filter((f) => f.endsWith('.json'));
    const snapKey = names.length + ':' + dirStat.mtimeMs;
    if (_dirSnap && _dirSnap.key === snapKey) {
      candidates = _dirSnap.candidates;
    } else {
      const snapFile = path.join(os.homedir(), '.hncode', 'session-snapshot.json');
      let snap = null;
      try { snap = JSON.parse(fs.readFileSync(snapFile, 'utf8')); } catch { /* first run, or unreadable */ }
      if (snap && snap.key === snapKey && Array.isArray(snap.candidates)) {
        candidates = snap.candidates.map((c) => ({ file: path.join(d, c.name), name: c.name, mtime: c.mtime }));
        _dirSnap = { key: snapKey, candidates };
        return finishLatest(d, wantWs, opts, candidates);
      }
      candidates = names
        .map((f) => {
          const full = path.join(d, f);
          try { return { file: full, name: f, mtime: fs.statSync(full).mtimeMs }; } catch { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime);
      _dirSnap = { key: snapKey, candidates };
// THE SNAPSHOT IS WRITTEN AFTER THE WALK, not before: a crash mid-write must not leave a
      try {
        fs.mkdirSync(path.dirname(snapFile), { recursive: true });
        fs.writeFileSync(snapFile, JSON.stringify({
          key: snapKey,
          candidates: candidates.map((c) => ({ name: c.name, mtime: c.mtime })),
          at: Date.now(),
        }));
      } catch { /* read-only home: the in-memory cache still holds */ }
    }
  } catch { return null; }

  return finishLatest(d, wantWs, opts, candidates);
}

/** The walk and the full load, shared by the snapshot path and the fresh-walk path. */
function finishLatest(d, wantWs, opts, candidates) {
  const storeDir = undefined;
  const stamp = (m) => (m && (m.updatedAt || m.createdAt)) || 0;
  const map = cacheFor(storeDir);
  let best = null;          // { meta, file }
  let bestEmpty = null;
  const consider = (got, file) => {
    const meta = got.meta;
    if (wantWs !== null && meta.workspace !== wantWs) return;
    const up = stamp(meta);
    if (!best || up > stamp(best.meta)) best = { meta, file };
    if (got.hasMessages && (!bestEmpty || up > stamp(bestEmpty.meta))) bestEmpty = { meta, file };
  };

  for (const c of candidates) {
// THE STOPPING RULE. The wanted entry is settled once nothing left on disk can beat it: every
    const settled = opts.skipEmpty ? bestEmpty : best;
    if (settled && c.mtime <= stamp(settled.meta)) break;
    let got = map.get(c.file);
    if (!got) {
      got = _readMetaOnce(c.file);
      if (got) map.set(c.file, got);
    }
    if (got) consider(got, c.file);
  }

  const pick = opts.skipEmpty ? (bestEmpty || best) : best;
  if (!pick) return null;
  // The caller wants a usable session, so load the chosen one in full: one file,
  // not forty.
  const loaded = loadSession(pick.meta.id || path.basename(pick.file, '.json'), storeDir);
  if (loaded) return loaded;
// If the full load failed (corrupt), fall back to the metadata we already have
  return pick.meta && typeof pick.meta === 'object'
    ? { ...pick.meta, messages: [], _unrecoverable: true }
    : pick.meta;
}

// Enumerate the session directory, reading each file's metadata head ONCE per
function scanCached(storeDir) {
  const d = dir(storeDir);
  const map = cacheFor(storeDir);
  let names;
  try { names = fs.readdirSync(d).filter((f) => f.endsWith('.json')); } catch { map.clear(); return []; }
  // Prune cached paths that no longer exist on disk.
  const live = new Set(names);
  for (const p of map.keys()) if (!live.has(path.basename(p))) map.delete(p);
  // Read only the files we have not cached yet.
  const out = [];
  for (const f of names) {
    const full = path.join(d, f);
    let got = map.get(full);
    if (!got) {
      got = _readMetaOnce(full);
      if (got) map.set(full, got);
    }
    if (got) out.push({ file: full, meta: got.meta, hasMessages: got.hasMessages });
  }
  return out;
}

// Read ONLY a session's metadata (id/title/workspace/timestamps), never its
const META_HEAD_BYTES = 64 * 1024;
const META_MAX_BYTES = 4 * 1024 * 1024;   // give up rather than scan a giant file

export function readSessionMeta(file) {
  const res = _readMetaOnce(file);
  return res ? res.meta : null;
}

// Metadata for `file`, plus whether it holds any message. Reads the file head
function _readMetaOnce(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const buf = Buffer.allocUnsafe(META_HEAD_BYTES);
    let text = '';
    let read = 0;
    let cut = -1;
    // Grow in chunks until the `"messages"` VALUE starts, or the cap is hit.
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, read);
      if (n <= 0) break;
      text += buf.toString('utf8', 0, n);
      read += n;
      cut = findMessagesValueStart(text);
      if (cut >= 0 || read >= META_MAX_BYTES) break;
    }
    // Non-empty check from the SAME buffered head: true when a real "role" line
    // follows the messages-array opening. Mirrors hasMessages().
    const nonEmpty = !!(cut >= 0 && /"role"/.test(text.slice(cut)));
    // Take everything BEFORE the messages array, which is the metadata block,
    // then close the truncated JSON object.
    const head = cut > 0 ? text.slice(0, cut) : text;
    try {
// `head` ends right after `"messages":` (no value), so append `[]}` to
      const json = head.replace(/,\s*$/, '').replace(/"messages"\s*:\s*$/, '"messages": []')
        + (head.trimEnd().endsWith('{') || head.trimEnd().endsWith(',') ? '}' : '}');
      const parsed = JSON.parse(json);
      delete parsed.messages;
      return { meta: parsed, hasMessages: nonEmpty };
    } catch {
      // Fallback: parse as much of the file as we have, drop messages.
      try {
        const m = JSON.parse(text.slice(0, text.lastIndexOf('}') + 1));
        delete m.messages;
        return { meta: m, hasMessages: nonEmpty };
      } catch {
// Neither parse can work here, and the reason is structural rather than
        const meta = scanMetaHead(text);
// `hasMessages` is taken as true here on purpose. Reaching the cap without
        if (meta) return { meta, hasMessages: true };
        return null;
      }
    }
  } catch {
    return null;
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

// Locate the index of the character right after `"messages"` (whitespace and
function findMessagesValueStart(text) {
  const key = text.indexOf('"messages"');
  if (key < 0) return -1;
  let i = key + '"messages"'.length;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] === ':') i++;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;   // may point at `[` (or be end-of-text; caller handles both)
}

// The metadata a LISTING needs, read out of a head that stopped mid-value.
const HEAD_SCALAR_KEYS = new Set([
  'id', 'title', 'workspace', 'model', 'createdAt', 'updatedAt',
  'rounds', 'steps', 'lastTurnMs', 'forkedFrom',
]);

function scanMetaHead(text) {
  const out = {};
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '{' || c === '[') { depth++; i++; continue; }
    if (c === '}' || c === ']') { depth--; i++; continue; }
    if (c !== '"') { i++; continue; }
    const key = readJsonString(text, i);
    if (!key) return Object.keys(out).length ? out : null;
    i = key.end;
    // Only a KEY of the root object counts, and only when a colon follows.
    if (depth !== 1) {
      const skip = skipJsonValue(text, i);
      if (skip < 0) return Object.keys(out).length ? out : null;
      i = skip;
      continue;
    }
    let j = i;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text[j] !== ':') {
      const skip = skipJsonValue(text, i);
      if (skip < 0) return Object.keys(out).length ? out : null;
      i = skip;
      continue;
    }
    j++;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (HEAD_SCALAR_KEYS.has(key.value)) {
      if (text[j] === '"') {
        const s = readJsonString(text, j);
        if (!s) return Object.keys(out).length ? out : null;
        out[key.value] = s.value;
        i = s.end;
      } else {
        let k = j;
        while (k < text.length && !',}]\n'.includes(text[k])) k++;
        const n = Number(text.slice(j, k).trim());
        if (Number.isFinite(n)) out[key.value] = n;
        i = k;
      }
      continue;
    }
    const skip = skipJsonValue(text, j);
    if (skip < 0) return Object.keys(out).length ? out : null;
    i = skip;
  }
  return Object.keys(out).length ? out : null;
}

// A JSON string literal starting at `at` (which must be the opening quote), decoded.
function readJsonString(text, at) {
  let i = at + 1;
  let raw = '';
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') {
      const n = text[i + 1];
      if (n === undefined) return null;
      if (n === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) return null;
        raw += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      raw += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
      i += 2;
      continue;
    }
    if (c === '"') return { value: raw, end: i + 1 };
    raw += c;
    i++;
  }
  return null;
}

// Step over one JSON value starting at `at`, returning the index just past it, or -1
function skipJsonValue(text, at) {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (i >= text.length) return -1;
  const c = text[i];
  if (c === '"') {
    const s = readJsonString(text, i);
    return s ? s.end : -1;
  }
  if (c === '{' || c === '[') {
    let depth = 0;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        const s = readJsonString(text, i);
        if (!s) return -1;
        i = s.end - 1;
        continue;
      }
      if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  }
  // A literal (number, true/false/null): up to the next delimiter.
  let k = i;
  while (k < text.length && !',}]'.includes(text[k])) k++;
  return k > i ? k : -1;
}

// Non-empty detection now lives in _readMetaOnce (it reads the file head once

// The session list for the /sessions picker. Metadata only: see readSessionMeta
export function listSessions(storeDir, opts = {}) {
  const out = [];
  const want = opts.archived;
  for (const { meta, hasMessages } of scanCached(storeDir)) {
    // FIX: fall back to createdAt so a legacy session written with a
    // post-messages updatedAt still sorts reasonably instead of as 0.
    if (!meta.updatedAt && meta.createdAt) meta.updatedAt = meta.createdAt;
// Whether the record holds any message. It comes from the same head-read the cache already
    meta.hasMessages = !!hasMessages;
    // THE FLAG IS ON THE METADATA HEAD, so the filter costs nothing extra: an archived session carries
    // `archivedAt` among its scalars, ahead of `messages`.
    const archived = !!meta.archivedAt;
    meta.archived = archived;
    if (want === true && !archived) continue;
    if (want !== true && want !== 'all' && archived) continue;
    out.push(meta);
  }
  out.sort((a, b) => ((b.updatedAt || 0) - (a.updatedAt || 0)) || String(a.id).localeCompare(String(b.id)));
  return out;
}

/** The ids of every session file in the store, from one readdir. */
export function listSessionIds(storeDir) {
  const d = dir(storeDir);
  let names;
  try { names = fs.readdirSync(d); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    if (n === 'caps.json' || n.startsWith('tr-')) continue;
    out.push(n.slice(0, -5));
  }
  return out;
}

export function deleteSession(id, storeDir) {
  // Drop the cached entry if present (before unlink, so the path is known).
  try { cacheFor(storeDir, false)?.delete(sessionFile(id, storeDir)); } catch {}
  try { fs.unlinkSync(sessionFile(id, storeDir)); return true; } catch { return false; }
}

/** Archive a session, or bring one back. */
export function setArchived(id, archived, storeDir) {
  const file = sessionFile(id, storeDir);
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  if (!doc || typeof doc !== 'object') return false;
  if (archived) doc.archivedAt = Date.now();
  else delete doc.archivedAt;
  try {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
    fs.renameSync(tmp, file);
  } catch { return false; }
  cacheFor(storeDir, false)?.delete(file);
  return true;
}

/** Whether a session is archived. A session that cannot be read answers false rather than throwing. */
export function isArchived(id, storeDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(sessionFile(id, storeDir), 'utf8'));
    return !!(doc && doc.archivedAt);
  } catch { return false; }
}