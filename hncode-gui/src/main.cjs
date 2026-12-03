// hncode-gui — Electron main process.
//
// WHAT THIS PROCESS DOES, AND DOES NOT DO
// ---------------------------------------
// It owns three things: the window, the list of sessions on disk, and a set of hncode child
// processes (one per active conversation). Everything else lives in the renderer.
//
// It does NOT reimplement hncode. Every turn is a `hncode -p ... --output-format stream-json`
// child; its stdout lines are the event stream the UI renders. That is the same contract the
// CLI already exposes, so the GUI cannot drift from what hncode actually does.
//
// WHY ELECTRON 22
// ---------------
// 22 is the last Electron major that runs on Windows 7 (Chromium 108). Newer majors would
// leave Win7 users with no GUI at all. The trade-off is a frozen renderer, so the frontend
// avoids modern-only CSS deliberately.

const { app, BrowserWindow, ipcMain, dialog, nativeTheme } = require('electron');
// EVERY TURN IS A CHILD PROCESS. This line was replaced by a comment in an earlier edit, and the
// absence is silent until the first send: `spawn is not defined`, reported as "could not start
// hncode" — which reads like a missing install rather than a missing import.
const { spawn } = require('node:child_process');
// THE STATS PANEL READS THIS so a resumed conversation counts from what was already spent.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { readModels, saveModelChoice, listProviders, readTheme, saveTheme, readProviders, saveProvider, readSettings, saveSetting } = require('./config-read.cjs');
const configRead = require('./config-read.cjs');
const { pathToFileURL } = require('node:url');

const isDev = !app.isPackaged;

// ---- session store -----------------------------------------------------------

function sessionsDir() {
  if (process.env.HNCODE_HOME) return path.join(process.env.HNCODE_HOME, 'sessions');
  return path.join(os.homedir(), '.hncode', 'sessions');
}

/**
 * The lightweight meta of the newest sessions.
 *
 * THIS PARSES AS FEW FILES AS IT CAN. Reading every session and then sorting was the wrong
 * order: one machine here has 1566 session files, some of them megabytes of transcript, and
 * parsing all of them to fill a list of fifty stalled the window at launch. `stat` is cheap, so
 * every file is stat'ed, the newest `limit` are sorted by mtime, and only those are parsed.
 *
 * The order is by mtime rather than by a field inside the JSON, which is why the parse cannot
 * change the ranking — a file's own `updatedAt` is written by the same process that touched it.
 */
function listSessions(limit = 60) {
  const dir = sessionsDir();
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }

  const stamped = [];
  for (const f of files) {
    if (!f.endsWith('.json') || f === 'caps.json' || f.startsWith('tr-')) continue;
    const full = path.join(dir, f);
    try { stamped.push({ f, full, mtime: fs.statSync(full).mtimeMs }); } catch { /* skip */ }
  }
  stamped.sort((a, b) => b.mtime - a.mtime);

  const out = [];
  for (const { f, full, mtime } of stamped.slice(0, limit)) {
    try {
      const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
      const messages = Array.isArray(doc.messages) ? doc.messages : [];
      // The last user message is a better label than the filename.
      let preview = '';
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.role === 'user') { preview = String(m.content || '').slice(0, 120); break; }
      }
      out.push({
        id: doc.id || f.replace(/\.json$/, ''),
        title: String(doc.title || preview || 'Untitled').slice(0, 120),
        preview,
        workspace: doc.workspace || '',
        model: doc.model || '',
        updatedAt: doc.updatedAt || mtime,
        createdAt: doc.createdAt || 0,
        messageCount: messages.length,
        // Persisted UI state, not preferences: a resumed session continues in the mode
        // it was left in, exactly as it does in the TUI.
        mode: doc.mode || '',
        effort: doc.effort || '',
        focus: !!doc.focus,
        swarm: !!doc.swarm,
    // THE TODO PANEL READS THIS. `sessions:list` takes only the header of each file, which is
    // what keeps the rail instant, so the list cannot carry it.
    todos: Array.isArray(doc.todos) ? doc.todos : [],
        ptcMode: !!doc.ptcMode,
        plan: !!doc.plan,
      });
    } catch { /* a damaged session is skipped, not shown as blank */ }
  }
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return out;
}

// A session file grows to megabytes. Paging the transcript re-read it on every scroll, so
// cache the parsed document keyed by path + mtime; a save changes the mtime and invalidates it.
const sessionCache = new Map();
function readSession(id) {
  const full = path.join(sessionsDir(), `${id}.json`);
  try {
    const mtime = fs.statSync(full).mtimeMs;
    const hit = sessionCache.get(full);
    if (hit && hit.mtime === mtime) return hit.doc;
    const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
    sessionCache.set(full, { mtime, doc });
    // A long GUI session can open dozens of conversations; keep only a few parsed bodies.
    if (sessionCache.size > 8) sessionCache.delete(sessionCache.keys().next().value);
    return doc;
  } catch { return null; }
}

/**
 * The messages, flattened to the rows the renderer draws.
 *
 * A LONG SESSION HAS THOUSANDS OF THEM — one real transcript measured 4299, of which 1915
 * were tool calls — and putting all of that in the DOM stalls the window. Only the newest
 * `limit` are sent; the renderer asks for more when the user scrolls up.
 *
 * A tool call carries its name and arguments so the renderer can draw a one-line card
 * ("Edited a.js +12 −3") instead of dumping its output into the transcript.
 */
function sessionMessages(id, limit = 300, before = null) {
  const doc = readSession(id);
  // AN UNREADABLE SESSION SAYS SO. The terminal marks the session and starts a fresh one
  // rather than showing a blank conversation; a window that returned zero rows left the reader
  // looking at nothing with no hint that the file was damaged.
  if (!doc) {
    let exists = false;
    try { exists = fs.existsSync(path.join(sessionsDir(), id + '.json')); } catch { /* gone */ }
    return { rows: [], total: 0, broken: exists };
  }
  const all = (doc.messages || []).filter((x) => x && x.role && x.role !== 'system');
  const end = before == null ? all.length : Math.max(0, Math.min(all.length, before));
  const start = Math.max(0, end - Math.max(1, limit));
  // toolCallId -> { name, args }, from every assistant message in the session.
  const calls = new Map();
  for (const x of all) {
    if (x.role !== 'assistant' || !Array.isArray(x.toolCalls)) continue;
    for (const c of x.toolCalls) {
      if (c && c.id) calls.set(c.id, { name: c.name || c.function?.name || '', args: c.args || c.arguments || {} });
    }
  }

  const rows = all.slice(start, end).map((x) => {
    if (x.role === 'tool' || x.role === 'tool_result') {
      const meta = calls.get(x.toolCallId) || {};
      return {
        role: 'tool',
        name: meta.name || x.toolName || x.name || '',
        args: meta.args || {},
        text: typeof x.content === 'string' ? x.content : (typeof x.text === 'string' ? x.text : ''),
        failed: x.failed === true,
        at: x.at || 0,
      };
    }
    // A message whose content is only tool calls has no prose. Sending "[]" put a literal
    // "..." in the transcript for every assistant turn that called something.
    let text = '';
    if (typeof x.content === 'string') text = x.content;
    else if (Array.isArray(x.content)) {
      text = x.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('');
    }
    return { role: x.role, text, at: x.at || 0 };
  });
  return { rows, total: all.length, start, end };
}

function deleteSession(id) {
  try { fs.unlinkSync(path.join(sessionsDir(), `${id}.json`)); return true; } catch { return false; }
}

/**
 * Rename a session by editing ONLY its title line.
 *
 * This used to parse the whole file and write it back with `JSON.stringify(doc)`. Two things
 * were wrong with that. It reformatted every message in the file — the CLI writes pretty JSON,
 * and a compact rewrite is a large diff on every save — and, worse, it wrote a snapshot taken
 * from disk while the child process may be appending to the same session: the rename won and
 * the turn's newest messages were lost. Replacing the one `"title"` value in the raw text
 * touches nothing else.
 */
async function renameSession(id, title) {
  await loadHncodeSession();
  // THROUGH THE SAME WRITER AS EVERY OTHER FIELD. Reading the document and writing it back is a
  // lost-update race — the child appends messages between the two, and the write put the older
  // transcript back. `patchSessionFields` touches only the named key in the raw text.
  const clean = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return patchSessionFields(id, { title: clean });
}

// ---- locating the hncode executable -----------------------------------------

/** The hncode package root, so its modules can be imported by path. */
function hncodeRoot() {
  const bin = hncodePath();
  if (!bin) return '';
  return path.dirname(path.dirname(bin));   // <root>/bin/hncode -> <root>
}

let rendererLog = (s) => { try { process.stderr.write('[hncode-gui] ' + s + '\n'); } catch { /* nowhere */ } };
/**
 * Where the CLI lives, in priority order.
 *
 * The BUNDLED copy comes first, and that is the whole point of shipping it as a dependency: a
 * user who double-clicks the installer gets a working app without ever installing hncode, and
 * the version they get is the one this GUI was built against rather than whatever happens to be
 * global on their machine. A developer running from source falls through to the checkout, and
 * HNCODE_BIN still overrides both.
 */
function hncodePath() {
  if (process.env.HNCODE_BIN && fs.existsSync(process.env.HNCODE_BIN)) return process.env.HNCODE_BIN;

  // On Windows the bare `bin/hncode` is an EXTENSIONLESS ESM script. The Node inside Electron
  // 22 cannot load that (`ERR_UNKNOWN_FILE_EXTENSION`), while the system Node that ships next
  // to it can. The package also ships `hncode.cmd`, which is just `node "%~dp0\hncode" %*` —
  // launching that runs the CLI under the system Node, which is the same interpreter a person
  // gets when they type `hncode` in a terminal.
  const ext = process.platform === 'win32' ? '.cmd' : '';

  const candidates = [];

  // 1. Inside this package. Unpacked from the asar, because it is executed as a file.
  candidates.push(path.join(
    process.resourcesPath || '',
    'app.asar.unpacked', 'node_modules', '@hncode', 'hncode', 'bin', 'hncode' + ext,
  ));

  // 2. The same place when running unpackaged (npm start), which is how a dev run finds it.
  candidates.push(path.join(__dirname, '..', 'node_modules', '@hncode', 'hncode', 'bin', 'hncode' + ext));

  // 3. The checkout this GUI was built from, for working on both at once.
  candidates.push(path.join(__dirname, '..', '..', 'bin', 'hncode' + ext));

  // 4. A global install, for a user who already had hncode.
  candidates.push(path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'hncode', 'bin', 'hncode' + ext));
  candidates.push(path.join('/usr', 'local', 'lib', 'node_modules', 'hncode', 'bin', 'hncode' + ext));
  candidates.push(path.join('/usr', 'lib', 'node_modules', 'hncode', 'bin', 'hncode' + ext));

  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return null;
}

// ---- one running turn --------------------------------------------------------


// ---- runtime state, pushed ---------------------------------------------------
//
// The window used to learn what was running by ASKING, one `invoke` per panel, and every ask
// landed at a different moment — a rail row could say "idle" while the composer showed a turn in
// flight, because the two had read the state seconds apart. There is one authority here: the
// `running` map. Whenever it changes, everything that depends on it is recomputed and pushed as a
// single snapshot, so every panel draws from the same instant.
//
// PER SESSION, because more than one turn can run at once and a row for session B must not be
// painted with session A's state. The payload is keyed by id; the renderer decides what to show.
const runtime = new Map();   // sessionId -> { active, startedAt, text, pid }

/**
 * The state of every session this process knows anything about.
 *
 * Only what the PROCESS owns: which turns are running and since when. Everything else — todos,
 * the todo plan, the context numbers — belongs to the session FILE and is read from the record,
 * because the CLI is the one that writes it and a copy here would be a second truth.
 */
function runtimeSnapshot() {
  const out = {};
  for (const [id, rec] of running) {
    const st = runtime.get(id) || {};
    out[id] = {
      active: true,
      startedAt: st.startedAt || 0,
      text: st.text || "",
      pid: (rec.child && rec.child.pid) || null,
    };
  }
  // A session that just stopped is still worth one push with active:false, so a panel showing
  // "working" hears that it is over even if the turn produced no other event.
  for (const [id, st] of runtime) {
    if (!out[id]) out[id] = { active: false, startedAt: st.startedAt || 0, text: st.text || "", pid: null };
  }
  return out;
}

/** Push the snapshot to the window. Safe to call often: it is one small object per session. */
function broadcastRuntime() {
  try { mainWindow?.webContents.send("runtime:changed", runtimeSnapshot()); } catch { /* window gone */ }
}

/** Mark a session as running (or not) and tell the window. */
function setRuntime(id, patch) {
  const prev = runtime.get(id) || {};
  runtime.set(id, { ...prev, ...patch });
  broadcastRuntime();
  // A FINISHED SESSION IS DROPPED, after the push that says it finished. Without the sweep the
  // map kept one entry per conversation this process ever ran — the window is left open for days
  // and nothing else ever removed them. The delay is what lets the active:false frame land
  // before the id disappears from the snapshot entirely.
  if (patch && patch.active === false) {
    const timer = setTimeout(() => {
      const st = runtime.get(id);
      if (st && st.active === false) runtime.delete(id);
    }, 5000);
    if (timer.unref) timer.unref();
  }
}

const running = new Map();   // sessionId -> { child, rl }
// Coalesced logging for the token stream; see the data branch in startTurn.
let dataLogCount = 0;
let dataLogStarted = false;

/**
 * Start one turn as a child process.
 *
 * `--output-format stream-json` puts one event per line on stdout, which is the whole UI
 * contract. `--approval` makes tool use emit an `approval-request` event that the renderer
 * answers through `answerApproval` below.
 */
/**
 * Remove prompt files a previous window left behind.
 *
 * One is written per turn and deleted when its child exits. A window that was killed, or a
 * machine that lost power, never reached that handler, so a few can accumulate in the temp
 * directory. Only this process naming scheme is swept, and only files old enough that no
 * live turn can still own one.
 */
/**
 * Give this process a `fetch`, because Electron 22 ships Node 16 and Node 16 has none.
 *
 * The CLI modules the window reuses were written for a runtime with `fetch` — `fx.js` calls the
 * reference-rate APIs with it. Without this the window reports "no rate available" on a machine
 * that has one, while the terminal shows the converted figure: the same readout disagreeing
 * with itself, which is the drift this file has been removing.
 *
 * Only what those callers use: `ok`, `json()` and a signal to abort on. `https` is part of Node,
 * so this is not a dependency — it is the platform primitive the newer runtime wraps.
 */
function installFetchShim() {
  if (typeof globalThis.fetch === 'function') return;
  const https = require('node:https');
  const http = require('node:http');
  globalThis.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
    let u;
    try { u = new URL(String(url)); } catch (e) { reject(e); return; }
    // REDIRECTS ARE PART OF THE CONTRACT. `fetch` follows them; the first rate API answers 301,
    // so a shim that stops there reports 'no rate' on a machine that has one.
    const get = (target, hops) => {
      const u2 = new URL(String(target));
      const lib2 = u2.protocol === 'http:' ? http : https;
      const req = lib2.get(u2, { headers: opts.headers || {} }, (res) => {
        const loc = res.headers && res.headers.location;
        if (loc && hops < 5) { res.resume(); get(new URL(loc, u2).href, hops + 1); return; }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            text: async () => body,
            json: async () => JSON.parse(body),
          });
        });
      });
      req.on('error', reject);
      if (opts.signal) opts.signal.addEventListener('abort', () => req.destroy(new Error('aborted')));
    };
    get(u, 0);
  });
}

function sweepPromptFiles() {
  try {
    const dir = os.tmpdir();
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith('hncode-prompt-')) continue;
      const full = path.join(dir, name);
      try { if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full); } catch { /* gone */ }
    }
  } catch { /* the temp directory is not ours to tidy */ }
}

function startTurn(sessionId, text, opts = {}) {
  stopTurn(sessionId, false);
  const bin = hncodePath();
  rendererLog('[turn] start sid=' + sessionId + ' bin=' + bin + ' ws=' + opts.workspace + ' text=' + JSON.stringify(String(text).slice(0, 40)));
  if (!bin) {
    mainWindow?.webContents.send('turn-error', { sessionId, error: i18nValue('error.noHncode') || 'hncode is not installed' });
    return { ok: false, error: 'no hncode' };
  }
  const args = [bin];
  // A session that does not exist yet must NOT be passed to `-S`: the CLI would look for that
  // file, fail to find it and start a different session, and the id the GUI keyed its events on
  // would never match again. `new-…` is the renderer's placeholder for exactly that case.
  const isNew = !sessionId || String(sessionId).startsWith('new-');
  if (!isNew) args.push('-S', sessionId);
  // THE MESSAGE GOES IN A FILE, NOT ON THE COMMAND LINE.
  //
  // Windows caps a command line at about 32k characters, and a message carrying a pasted file
  // reaches that: the spawn was refused, or the text arrived truncated with no error anybody
  // could see. A temp file has no limit and no quoting rules; the CLI deletes nothing, so this
  // removes it once the child has been spawned.
  const promptFile = path.join(os.tmpdir(), `hncode-prompt-${process.pid}-${Date.now().toString(36)}.txt`);
  try { fs.writeFileSync(promptFile, String(text), "utf8"); } catch { /* fall back to argv */ }
  const havePromptFile = fs.existsSync(promptFile);
  if (havePromptFile) args.push('--prompt-file', promptFile, '--output-format', 'stream-json', '--approval');
  else args.push('-p', String(text), '--output-format', 'stream-json', '--approval');
  // The workspace is the child's cwd. --workspace is a restore-only flag in the CLI and
  // would be ignored here, so it is deliberately not passed.
  // How much runs without asking. `ask` is the default the CLI already uses; the other two are
  // the CLI's own flags, so the GUI never invents a policy of its own.
  if (opts.permission === 'yolo') args.push('-y');
  else if (opts.permission === 'auto') args.push('--auto');
  // PLAN MODE IS READ-ONLY: the CLI drops the write tools and asks for a plan block instead of
  // changes. Passed per turn because the flag is what makes THIS run read-only; the session
  // record keeps the setting so the next turn behaves the same without the window re-deciding.
  if (opts.plan === true) args.push('--plan');
  // EXTRA WORKING DIRECTORIES: the window's form of /add-dir. A file outside the folder the
  // session runs in is unreachable to the read tools until it is named here.
  for (const d of (Array.isArray(opts.addDirs) ? opts.addDirs : [])) {
    if (d && typeof d === 'string') args.push('--add-dir', d);
  }

  // PASTED IMAGES GO AS FILES, not as a path typed into the prompt: a screenshot has none, and
  // the CLI turns each one into an image part on the user message. They are removed with the
  // prompt file.
  const imageFiles = [];
  if (Array.isArray(opts.images)) {
    for (const [i, img] of opts.images.entries()) {
      if (!img || !img.data) continue;
      const ext = /jpeg|jpg/.test(img.mimeType || '') ? 'jpg'
        : /gif/.test(img.mimeType || '') ? 'gif'
        : /webp/.test(img.mimeType || '') ? 'webp' : 'png';
      const file = path.join(os.tmpdir(), `hncode-image-${process.pid}-${Date.now().toString(36)}-${i}.${ext}`);
      try { fs.writeFileSync(file, Buffer.from(img.data, 'base64')); args.push('--image', file); imageFiles.push(file); }
      catch { /* a write that failed means no image, not a broken turn */ }
    }
  }

  // Launching the CLI's own shim, not Electron: `process.execPath` is electron.exe, and the
  // Node inside Electron 22 refuses the extensionless ESM bin. `hncode.cmd` is
  // `node "%~dp0\hncode" %*`, so this runs the CLI under the system Node — the same
  // interpreter a person gets by typing `hncode`, which is the point.
  //
  // `cmd.exe /c` rather than `shell: true`: with the shell option Node concatenates the
  // arguments into one command line, so `-p "say hi"` reached the CLI as two words and it
  // answered "unknown command: hi". Passing them as an argv array to cmd.exe keeps each
  // argument quoted as one.
  const isCmd = process.platform === 'win32' && /\.cmd$/i.test(bin);
  const spawnCmd = isCmd ? process.env.ComSpec || 'cmd.exe' : bin;
  const spawnArgs = isCmd ? ['/c', bin, ...args.slice(1)] : args.slice(1);
  // A SESSION'S FOLDER CAN BE GONE — deleted, renamed, on a drive that is not mounted. Spawning
  // with a missing cwd fails with a bare ENOENT that reads as "hncode is broken"; this names the
  // folder instead and leaves the window usable.
  let cwd = opts.workspace || os.homedir();
  try { if (!fs.statSync(cwd).isDirectory()) throw new Error('not a directory'); }
  catch {
    mainWindow?.webContents.send('turn-error', { sessionId, error: i18nValue('error.noWorkspace') || 'The session folder no longer exists' });
    return { ok: false, error: 'workspace missing' };
  }
  const child = spawn(spawnCmd, spawnArgs, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  const err = readline.createInterface({ input: child.stderr, terminal: false });
  const rec = { child, rl, err };
  running.set(sessionId, rec);
  setRuntime(sessionId, { startedAt: Date.now(), text: String(text || "").slice(0, 200) });

  mainWindow?.webContents.send('turn-start', { sessionId, text });

  rl.on('line', (line) => {
    let ev;
    try { ev = JSON.parse(String(line).trim()); } catch {
      rendererLog('[turn] non-json stdout: ' + String(line).slice(0, 160));
      return;
    }
    // TOKEN STREAMS ARE NOT LOGGED PER TOKEN. `data` arrives once per chunk — often hundreds a
    // second — and one line each turned the diagnostics into a wall that hid the events that
    // matter. The first data event of a burst is logged with its length; the rest are counted
    // and flushed on the next non-data event.
    if (ev.type === 'data') {
      dataLogCount += 1;
      if (!dataLogStarted) {
        dataLogStarted = true;
        rendererLog('[turn] event data (streaming…)');
      }
    } else {
      if (dataLogCount > 1) rendererLog('[turn] event data x' + dataLogCount);
      dataLogCount = 0;
      dataLogStarted = false;
      rendererLog('[turn] event ' + ev.type);
    }
    mainWindow?.webContents.send('turn-event', { sessionId, event: ev });
    // A finished event is the child's own terminating record; it still exits shortly.
  });
  err.on('line', (line) => {
    const s = String(line).trim();
    if (s) {
      rendererLog('[turn] stderr: ' + s.slice(0, 200));
      mainWindow?.webContents.send('turn-stderr', { sessionId, text: s });
    }
  });
  child.on('exit', (code) => {
    // THE PROMPT FILE IS SPENT ONCE THE CHILD HAS EXITED. Deleting it right after spawn raced
    // the CLI opening it: reading it is the child's first act, and that is not synchronous with
    // the spawn returning.
    if (havePromptFile) {
      try { fs.unlinkSync(promptFile); } catch { /* the temp dir gets cleaned eventually */ }
    for (const f of imageFiles) { try { fs.unlinkSync(f); } catch { /* gone */ } }
    }
    // The child was remapped to its real session id when the result event arrived. Clean up
    // under that key, and tell the renderer both ids: the child exits under the transient one,
    // while the renderer has already switched to the real one. Losing either half left a dead
    // record in `running` or a turn marked running forever.
    const finalId = rec.finalSessionId || sessionId;
    rendererLog('[turn] exit code=' + code + ' sid=' + sessionId + ' final=' + finalId);
    if (running.get(finalId) === rec) running.delete(finalId);
  setRuntime(finalId, { active: false, pid: null });
    mainWindow?.webContents.send('turn-done', { sessionId, finalId, code });
  });
  child.on('error', (e) => {
    // A SPAWN THAT FAILED NEVER READ THE FILE.
    if (havePromptFile) {
      try { fs.unlinkSync(promptFile); } catch { /* already gone */ }
      // THE IMAGES TOO. A failed spawn leaves the base64 copies in the temp directory, and
      // nothing else would ever name them again.
      for (const img of imageFiles) { try { fs.unlinkSync(img); } catch { /* gone */ } }
    }
    rendererLog('[turn] spawn error: ' + e.message);
    mainWindow?.webContents.send('turn-error', { sessionId, finalId: rec.finalSessionId, error: e.message });
  });
  return { ok: true };
}

function stopTurn(sessionId, graceful = true) {
  const rec = running.get(sessionId);
  if (!rec) return false;
  // Ask the CLI to interrupt its own agent first: that saves a partial session the way the
  // terminal's Esc does. Killing immediately loses the tail of the transcript.
  if (graceful) {
    try { rec.child.stdin.write(JSON.stringify({ type: 'interrupt' }) + '\n'); } catch { /* gone */ }
  }
  const finish = () => {
    // The direct child is `cmd.exe /c hncode.cmd …`, so killing it leaves the real Node process
    // running: it kept streaming into a dead pipe and the turn never appeared to stop. Take the
    // whole tree on Windows, and fall back to the plain kill elsewhere.
    try {
      if (process.platform === 'win32' && rec.child.pid) {
        spawn('taskkill', ['/pid', String(rec.child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        rec.child.kill();
      }
    } catch { /* already gone */ }
    if (running.get(sessionId) === rec) running.delete(sessionId);
  setRuntime(sessionId, { active: false, pid: null });
  };
  if (graceful) {
    // Give the CLI a moment to save its session, but never wait on a wedged child: the
    // terminal's Esc has the same bargain, and a stop that takes seconds reads as broken.
  rec.child.once('exit', () => {
    if (running.get(sessionId) !== rec) return;
    // THE STATE CHANGE LIVES INSIDE THE GUARD: only the turn that is still the current one
    // ends, because a stopped child can exit after its replacement has already started.
    running.delete(sessionId);
    setRuntime(sessionId, { active: false, pid: null });
    setTimeout(finish, 400).unref();
    // SESSION GRANTS DIE WITH THE SESSION. The map holds one entry per conversation ever approved
    // in this process; a window left open for days grew it without bound, and a grant that
    // outlives the turn it was given to is a policy nobody is looking at.
    sessionApprovals.delete(String(sessionId));
    // ...AND UNDER THE ID THE CLI NAMED. Approvals asked for after the turn was remapped are
    // stored against the real id, which this closure does not otherwise mention.
    if (rec.finalSessionId) sessionApprovals.delete(String(rec.finalSessionId));
  });
  } else finish();
  return true;
}

/** Answer an approval-request by writing one JSON line to the child's stdin. */
function answerApproval(sessionId, id, approved) {
  // Go through writeToChild so a reply held under a remapped id still reaches the child.
  return writeToChild(sessionId, { id, approved: !!approved });
}

/**
 * Mid-turn input to a RUNNING child.
 *
 * `steer` injects a line into the turn the model is in the middle of, so a person can correct
 * course without stopping it. `answer` replies to an AskUserQuestion. Both are one JSON line on
 * the child's stdin, which is the protocol the CLI reads — see the front-end note in index.js.
 */
function writeToChild(sessionId, payload) {
  // A dialog may hold the transient id while a remap has already rekeyed the child.
  const rec = running.get(sessionId) || [...running.values()].find((r) => r.finalSessionId === sessionId);
  if (!rec) return false;
  try {
    rec.child.stdin.write(JSON.stringify(payload) + '\n');
    return true;
  } catch { return false; }
}

/**
 * Run a shell command for the composer's `!` escape.
 *
 * It is spawned here rather than in the renderer because the renderer has no shell: a window
 * runs a command the same way the terminal does, through the system shell in the workspace.
 */
function runShell(command, cwd) {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32'
      // cmd.exe writes the console codepage, which on a Chinese Windows is GBK. Switching to
      // UTF-8 first keeps Chinese filenames readable in the transcript.
      ? { bin: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `chcp 65001 >nul && ${command}`] }
      : { bin: process.env.SHELL || '/bin/sh', args: ['-c', command] };

    const child = spawn(shell.bin, shell.args, {
      cwd: cwd || os.homedir(),
      windowsHide: true,
      env: process.env,
    });

    let out = '';
    const cap = (d) => { if (out.length < 200_000) out += d.toString('utf8'); };
    child.stdout.on('data', cap);
    child.stderr.on('data', cap);
    child.on('error', (e) => resolve({ code: -1, output: String(e.message || e) }));
    child.on('close', (code) => resolve({ code, output: sanitize(out) }));
    // A command that hangs must not hold the window. Five minutes matches the CLI's Bash
    // tool, so the same `!cmd` behaves the same in both front ends.
    setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 300_000).unref();
  });
}

/** Strip the control sequences a terminal program emits, so they do not fight the DOM. */
function sanitize(text) {
  return String(text)
    .replace(/\u001B\][\s\S]*?(?:\u0007|\u001B\\)/g, '')
    .replace(/\u001B\[[0-9;:?]*[ -/]*[@-~]/g, '')
    .replace(/\u001B[@-Z\\-_]/g, '');
}

// ---- i18n (system language decides on first launch) -------------------------

let uiLang = 'en';

function systemLanguage() {
  let tag = '';
  try { tag = new Intl.DateTimeFormat().resolvedOptions().locale || ''; } catch { /* no Intl */ }
  const t = String(tag || process.env.LANG || '').toLowerCase().replace('_', '-');
  return (t === 'zh' || t.startsWith('zh-')) ? 'zh' : 'en';
}

function configPath() {
  if (process.env.HNCODE_CONFIG) return process.env.HNCODE_CONFIG;
  const home = process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode');
  return path.join(home, 'config.toml');
}

function loadLang() {
  // The user's explicit `lang` wins; otherwise the system region decides, exactly as in the
  // CLI. Reading the file directly keeps the GUI independent of hncode's module graph.
  try {
    const text = fs.readFileSync(configPath(), 'utf8');
    const m = /(?:^|\n)\s*lang\s*=\s*["']([^"']+)["']/.exec(text);
    if (m) {
      const v = m[1].toLowerCase();
      uiLang = v.startsWith('zh') ? 'zh' : 'en';
      return;
    }
  } catch { /* no config yet */ }
  uiLang = systemLanguage();
}

function setLang(lang) {
  uiLang = lang === 'zh' ? 'zh' : 'en';
  // Persist to the same config.toml the CLI reads, so the choice survives a restart.
  try {
    const { saveSetting } = require('./config-read.cjs');
    saveSetting('lang', uiLang);
  } catch { /* in-memory choice still applies this session */ }
}

// The small set of strings the MAIN process itself needs. Everything else is in the renderer.
const MAIN_TEXT = {
  zh: { 'dialog.workspace': '选择工作区', 'dialog.saveImage': '保存会话为图片', 'error.noHncode': '未找到 hncode，请先安装或设置 HNCODE_BIN' },
  en: { 'dialog.workspace': 'Choose a workspace', 'dialog.saveImage': 'Save conversation as image', 'error.noHncode': 'hncode was not found. Install it or set HNCODE_BIN' },
};
function i18nValue(key) { return (MAIN_TEXT[uiLang] || {})[key] || ''; }

// ---- window ------------------------------------------------------------------

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    // The system decides the first paint. A fixed dark colour is a black flash on a light
    // desktop, and the user's complaint was exactly that.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0F1115' : '#F4F6F9',
    titleBarStyle: 'hidden',
    frame: false,           // the title bar is drawn by the app, so it matches the theme
    show: false,            // shown on ready-to-show, so no white/dark flash

    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  // THE MICROPHONE IS A PERMISSION, and Electron denies every permission by default. Dictation
  // without this asks once, is refused, and looks like a button that does nothing.
  //
  // Only media is granted, and only for our own page: this window has no business answering a
  // camera request or a notification prompt.
  mainWindow.webContents.session.setPermissionRequestHandler((wc, permission, callback) => {
    callback(permission === 'media' && wc.getURL().startsWith('file://'));
  });
  mainWindow.webContents.session.setPermissionCheckHandler((wc, permission) => permission === 'media');

  // THE RENDERER'S VOICE. With no visible screen, a JavaScript error in the page is
  // otherwise invisible, so console output and crashes go to one appendable file.
  const logPath = path.join(os.tmpdir(), 'hncode-gui-renderer.log');
  // ROTATED at 2 MB, keeping the newest half. `[turn] event data` logs one line per token, so
  // a single long session can write megabytes; without a cut this file grew without bound and
  // the diagnostics it exists for became unreadable.
  const LOG_MAX = 2 * 1024 * 1024;
  const logLine = (s) => {
    try {
      try {
        const st = fs.statSync(logPath);
        if (st.size > LOG_MAX) {
          const text = fs.readFileSync(logPath, "utf8");
          fs.writeFileSync(logPath, text.slice(text.length - (LOG_MAX >> 1)));
        }
      } catch { /* no file yet */ }
      fs.appendFileSync(logPath, s + '\n');
    } catch { /* best effort */ }
  };
  rendererLog = logLine;
  mainWindow.webContents.on('console-message', (_e, level, message, line, source) => {
    logLine(`[console:${level}] ${source}:${line} ${message}`);
  });
  mainWindow.webContents.on('preload-error', (_e, preloadPath, error) => {
    logLine(`[preload-error] ${preloadPath} ${error && error.message}`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logLine('[render-gone] ' + JSON.stringify(details));
    // A CRASHED RENDERER IS RELOADED. The children keep running — they belong to this process, not
    // the page — and the window replays its state from the pushed runtime on the way back up.
    if (details && details.reason !== 'clean-exit') {
      setTimeout(() => { try { mainWindow?.webContents.reload(); } catch { /* window gone */ } }, 400);
    }
  });
  mainWindow.webContents.on('did-finish-load', async () => {
    if (!process.env.HNCODE_GUI_SHOT) return;
    // Let the first paint settle before capturing.
    setTimeout(async () => {
      try {
        const img = await mainWindow.webContents.capturePage();
        fs.writeFileSync(process.env.HNCODE_GUI_SHOT, img.toPNG());
        logLine('[shot] ' + process.env.HNCODE_GUI_SHOT);
      } catch (e) { logLine('[shot-error] ' + e.message); }
    }, 1500);
  });
  // LINKS GO TO THE REAL BROWSER. `target=_blank` from a rendered reply otherwise opens a second
  // Electron window, which has no address bar and no session. Only http(s) is allowed through —
  // the same rule the markdown renderer applies — so `file://` and custom schemes stay blocked.
  // The app's own file URLs, compared as a prefix: a link to any other file is a navigation.
  const appRootUrl = require('node:url').pathToFileURL(__dirname + require('node:path').sep).href;
  // The window never navigates away from the app file: a link reached by keyboard, or one that
  // did not go through the renderer's click handler, would replace the interface with a page.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('file://') && url.startsWith(appRootUrl)) return;   // the app's own pages
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) { try { shell.openExternal(url); } catch { /* leave blocked */ } }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) { shell.openExternal(url); }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logLine(`[did-fail-load] ${code} ${desc} ${url}`);
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}


app.whenReady().then(async () => {
  // THE CONFIG PARSER IS AN ES MODULE and this process is CJS on Node 16, where `require()` of
  // one does not exist. It is loaded here, once, before the window can ask for the model list;
  // a copy in this directory is what drifted from the CLI in the first place.
  installFetchShim();
  configRead.setTomlModule(await import(pathToFileURL(path.join(hncodeRoot(), "src", "toml.js")).href));
  sweepPromptFiles();
  loadLang();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  startAutoUpdate();
})
.catch((e) => {
  // LOUD, AND THEN QUIT: a window that opens without its parser shows an empty model list and
  // no way to say why.
  try {
    fs.appendFileSync(path.join(os.tmpdir(), 'hncode-gui-renderer.log'),
      '[startup] ' + ((e && e.stack) || e) + '\n');
  } catch { /* nowhere to write */ }
  dialog.showErrorBox('HNCode', String((e && e.message) || e));
  app.quit();
});

app.on('window-all-closed', () => {
  for (const id of [...running.keys()]) stopTurn(id, false);
  if (process.platform !== 'darwin') app.quit();
});

// A QUIT THAT DOES NOT GO THROUGH window-all-closed — a menu Quit, an OS shutdown, an updater
// restart — left every turn's process tree alive: the child keeps running, holding the session
// file, and the next start finds it locked. `before-quit` fires on all of them.
app.on('before-quit', () => {
  for (const id of [...running.keys()]) stopTurn(id, false);
});
// The last resort: an uncaught throw still has to take its children with it. `spawn` cannot be
// used here — the event loop has stopped — so this is the synchronous form, and it is the plain
// kill rather than taskkill: the tree walk needs a process that is still running.
process.on('exit', () => {
  for (const id of [...running.keys()]) {
    const rec = running.get(id);
    try { if (rec && rec.child) rec.child.kill(); } catch { /* going down anyway */ }
  }
});

// ---- IPC ---------------------------------------------------------------------

ipcMain.handle('sessions:list', async () => {
  try {
    const sess = await loadHncodeSession();
    const items = sess.listSessions();
    // The rail wants a short preview; the CLI metadata has only a title. Keep the shape the
    // renderer already understands.
    // A header with no id is not a session: it cannot be opened, and a row for it does nothing.
    //
    // HAS-MESSAGES IS THE RELIABLE TEST, and it is what `--continue` already uses to skip empty
    // records. `rounds` is missing on 1799 conversations recorded before that field existed, and
    // `createdAt === updatedAt` holds for any record written in one go — this directory has a real
    // four-message transcript with both timestamps equal. A record that never held a message has
    // nothing to open.
    const usable = items.filter((s) => s && s.id && (s.hasMessages !== false));
    return usable.map((s) => ({
      // The CLI metadata has no preview; the title is the closest thing to one.
      preview: s.title || '',
      id: s.id,
      title: s.title || '',
      // The CLI metadata has no preview or message count; the title is the closest thing to
      workspace: s.workspace || '',
      model: s.model || '',
      updatedAt: s.updatedAt || s.createdAt || 0,
      createdAt: s.createdAt || 0,
      turns: s.rounds || 0,
      // Whether the record ever held a message, from the head-read the CLI already did for
      // `--continue`. The renderer needs it to drop rows that open nothing.
      hasMessages: s.hasMessages !== false,
      mode: s.mode || '',
      effort: s.effort || '',
      focus: !!s.focus,
      swarm: !!s.swarm,
      plan: !!s.plan,
      ptcMode: !!s.ptcMode,
      // Session statistics the TUI shows through /status, /usage, /stats and /cost.
      rounds: s.rounds || 0,
      steps: s.steps || 0,
      ctxTokens: s.ctxTokens || 0,
      ctxMax: s.ctxMax || 0,
      usage: s.usage || null,
      todos: Array.isArray(s.todos) ? s.todos : [],
    }));
  } catch { return listSessions(); }
});
ipcMain.handle('sessions:messages', (_e, id, limit, before) => sessionMessages(id, limit, before));
ipcMain.handle('sessions:delete', (_e, id) => deleteSession(id));
ipcMain.handle('sessions:rename', async (_e, id, title) => renameSession(id, title));
/**
 * A session's small metadata, for state the window cannot see any other way.
 *
 * The objective is the one that matters today: the CLI stores it with the session, and the
 * desktop only learns about it from a `goal` EVENT — which arrives when the agent changes it,
 * not on resume. Reading the record back is the only way a resumed session can show the goal
 * it is still working towards.
 */
ipcMain.handle('sessions:read', (_e, id) => {
  if (!id) return null;
  const doc = readSession(id);
  if (!doc) return null;
  return {
    id: doc.id,
    title: doc.title || '',
    objective: doc.objective || '',
    goalOwner: doc.goalOwner || 'agent',
    goalPaused: !!doc.goalPaused,
    // THE SESSION FLAGS /plan, /focus AND /swarm TOGGLE. The renderer decides the next value
    // from the current one, so a field it cannot read is a switch that only ever turns ON.
    plan: !!doc.plan,
    focus: !!doc.focus,
    swarm: !!doc.swarm,
    // THE TODO PANEL READS THIS. `sessions:list` takes only the header of each file — that is
    // what keeps the rail instant — so the rail cannot carry it and the full record must.
    // THE CONTEXT RING DRAWS FROM THESE before a turn produces its first `context` event.
    ctxTokens: Number(doc.ctxTokens) || 0,
    ctxMax: Number(doc.ctxMax) || 0,
    // THIS PROJECTION IS A WHITELIST, so a field it omits never reaches the window at all — the
    // breakdown sat in the file and was dropped here, which is why the panel had nothing to draw
    // for any conversation that was not mid-turn.
    ctxBreakdown: doc.ctxBreakdown && typeof doc.ctxBreakdown === 'object' ? doc.ctxBreakdown : null,
    // THE STATS PANEL READS THIS so a resumed conversation counts from what was already spent.
    usage: doc.usage && typeof doc.usage === "object" ? doc.usage : null,
    todos: Array.isArray(doc.todos) ? doc.todos : [],
  };
});
/**
 * Set, pause, resume or clear the objective — the terminal's /goal, over the window.
 *
 * The goal lives in the session record and the CLI reads it back on resume, so for a session at
 * rest the record is the whole operation.
 *
 * A RUNNING session is different: the child holds its own copy and would overwrite this file at
 * its next save, so the change also goes to the live agent (see turn:goal). The renderer does
 * both through one helper, so it cannot do one and forget the other.
 */
ipcMain.handle('sessions:setGoal', async (_e, id, patch) => {
  if (!id || !patch) return false;
  // Through the same field patch the mode and workspace use: writing the whole document back
  // would race the child appending messages to it.
  const fields = {};
  if (typeof patch.goal === 'string') fields.objective = patch.goal;
  if (typeof patch.paused === 'boolean') fields.goalPaused = patch.paused;
  if (typeof patch.owner === 'string') fields.goalOwner = patch.owner;
  return patchSessionFields(id, fields);
});
/**
 * Pass a goal change to the RUNNING turn.
 *
 * The child holds its own copy of the session and overwrites the file at its next save, so a
 * goal written only to disk would vanish from the run that is using it. When nothing is
 * running this is a no-op: the record is the whole story then.
 */
ipcMain.handle('turn:goal', (_e, sessionId, patch) => {
  if (!sessionId || !patch) return false;
  return writeToChild(sessionId, { type: 'goal', ...patch });
});

/**
 * /memory-profile for ONE session: bytes by what they are.
 *
 * `profileMemory` buckets assistant text, tool results and tool arguments, and
 * `renderMemoryProfile` formats the percentages — the same two functions the terminal uses, so
 * the window cannot disagree with it about where the context went. Read-only: this is a
 * measurement, not a control.
 */
ipcMain.handle('sessions:memoryProfile', async (_e, id) => {
  if (!id) return null;
  try {
    const profUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "memory-profile.js")).href;
    const sessUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "session.js")).href;
    const [prof, sess] = await Promise.all([import(profUrl), import(sessUrl)]);
    const doc = sess.loadSession(id);
    if (!doc) return null;
    const p = prof.profileMemory({ session: doc });
    return prof.renderMemoryProfile(p).join("\n");
  } catch (e) {
    rendererLog("[memory-profile] " + ((e && e.message) || e));
    return null;
  }
});

/**
 * Fork a session: a full copy with its own id, so the two can diverge.
 *
 * `forkOf` is the CLI's own module and owns the guarantees — a copy per message, the lineage
 * recorded, the per-conversation counters reset. Re-implementing it here would fork shallowly
 * and drift from what the terminal produces. The GUI returns the new id so the rail can open it.
 */
ipcMain.handle('sessions:fork', async (_e, id) => {
  if (!id) return null;
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'fork.js')).href;
    const { forkOf } = await import(url);
    const sessUrl = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'session.js')).href;
    const sess = await import(sessUrl);
    const original = sess.loadSession(id);
    if (!original) return null;
    const forked = forkOf(original, sess.newId);
    sess.saveSession(forked);
    return forked.id;
  } catch (e) {
    rendererLog('[fork] ' + ((e && e.message) || e));
    return null;
  }
});

// A permission change belongs in the session, as it does in the TUI — localStorage alone
// would leave the next TUI session in the old mode. The GUI is CommonJS and hncode is ESM,
// so load its session module on demand rather than reimplementing the write path.
let hncodeSessionMod = null;
async function loadHncodeSession() {
  if (hncodeSessionMod) return hncodeSessionMod;
  const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "session.js")).href;
  hncodeSessionMod = await import(url);
  return hncodeSessionMod;
}
/**
 * Change a few top-level fields of a session WITHOUT rewriting the file.
 *
 * Reading the document and writing it back is a lost-update race: the child process appends
 * messages between the read and the write, and the write then puts the older transcript back.
 * Only the named keys are touched, in the raw text, and the result is written through a temp
 * file and a rename so a crash cannot leave half a session behind.
 */
function patchSessionFields(id, patch) {
  const full = path.join(sessionsDir(), `${id}.json`);
  try {
    let text = fs.readFileSync(full, 'utf8');
    // Missing keys are COLLECTED and inserted together: the old loop allowed one insertion
    // per call, so a patch naming three absent fields wrote only the first.
    const missing = [];
    for (const [key, value] of Object.entries(patch || {})) {
      if (value === undefined) continue;
      const json = JSON.stringify(value);
      const re = new RegExp('("' + key + '"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|true|false|null|-?[0-9.]+)');
      if (re.test(text)) text = text.replace(re, (_m, head) => head + json);
      else missing.push(`"${key}": ${json}`);
    }
    if (missing.length) {
      // A TRAILING COMMA IS NOT JSON. An empty document would get `{"k": v,}` and fail to
      // parse on the next read — a session no longer openable, caused by a rename.
      const hasMember = /^\s*\{\s*[^}\s]/.test(text);
      const body = missing.join(',\n  ');
      text = text.replace('{', '{\n  ' + body + (hasMember ? ',' : ''));
    }
    const tmp = full + '.tmp' + process.pid;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, full);
    sessionCache.delete(full);
    // AND THE CLI'S OWN METADATA CACHE. `listSessions` reads each file's head through a cache
    // keyed on the directory, so a rename landed in the file while the rail kept showing the old
    // title until the window restarted. The CLI exports the invalidation for exactly this.
    try {
      const sess = hncodeSessionMod;
      if (sess && typeof sess.invalidateSessionCache === 'function') sess.invalidateSessionCache();
    } catch { /* the next full reload clears it anyway */ }
    return true;
  } catch (e) {
    rendererLog('[patchSession] ' + ((e && e.message) || e));
    return false;
  }
}

ipcMain.handle('sessions:setMode', async (_e, id, mode) => {
  // Loaded before writing, so the patch can invalidate the CLI's metadata cache.
  await loadHncodeSession();
  if (!['ask', 'yolo', 'auto'].includes(mode)) return false;
  return patchSessionFields(id, { mode });
});

ipcMain.handle('sessions:setWorkspace', async (_e, id, dir) => {
  // Loaded before writing, so the patch can invalidate the CLI's metadata cache.
  await loadHncodeSession();
  if (!id || !dir) return false;
  return patchSessionFields(id, { workspace: dir });
});
/**
 * Toggle a per-session flag the terminal owns: plan, focus, swarm.
 *
 * They change which tools the model is offered, so they belong to the session record and
 * travel with a resume. Only these three names are accepted: this is not a general writer.
 */
ipcMain.handle('sessions:setFlag', async (_e, id, flag, value) => {
  await loadHncodeSession();
  if (!id || !['plan', 'focus', 'swarm', 'ptcMode'].includes(flag)) return false;
  const patch = { [flag]: !!value };
  // THE THREE ARE MUTUALLY EXCLUSIVE, exactly as in the terminal: turning one on turns the
  // other two off. They change which tools the model is offered, and two at once is a tool set
  // neither mode describes.
  if (value) for (const other of ['plan', 'focus', 'swarm']) if (other !== flag) patch[other] = false;
  return patchSessionFields(id, patch);
});
ipcMain.handle('turn:start', (_e, sessionId, text, opts) => startTurn(sessionId, text, opts || {}));
ipcMain.handle('turn:stop', (_e, sessionId) => stopTurn(sessionId));
// A first turn was started under a transient `new-…` key, because the CLI only knows its
// real id once it writes the session. Move the running child to that id so the next stop,
// steer or approval still reaches it after the renderer switches to the real session.
ipcMain.handle('turn:remap', (_e, from, to) => {
  const rec = running.get(from);
  if (!rec || !to) return false;
  running.delete(from);
  setRuntime(from, { active: false, pid: null });
  running.set(to, rec); rec.finalSessionId = to;
  // THE ROW MOVES WITH THE ID. The child was started under a transient id; everything the
  // window asks for from here on uses the real one.
  const moved = runtime.get(from) || {};
  runtime.delete(from);
  runtime.set(to, { ...moved, active: true });
  broadcastRuntime();
  return true;
});
ipcMain.handle('turn:approve', (_e, sessionId, id, approved) => answerApproval(sessionId, id, approved));
// A question asks for a map of answers, keyed by question text, exactly as the tool returns it.
ipcMain.handle('turn:answer', (_e, sessionId, id, answers) => writeToChild(sessionId, { id, answers: answers || {} }));
// Steering injects a line into the turn that is already running.
ipcMain.handle('turn:steer', (_e, sessionId, text) => writeToChild(sessionId, { type: 'steer', text: String(text || '') }));
// Stdin to a foreground command. The CLI looks the process up on its agent's ctx and writes it,
// so the window does not need to know which child is running — only that a line was typed.
ipcMain.handle('turn:stdin', (_e, sessionId, text) => writeToChild(sessionId, { type: 'stdin', text: String(text || '') }));
// Move a foreground command to the background — the terminal's Ctrl+B.
ipcMain.handle('turn:background', (_e, sessionId) => writeToChild(sessionId, { type: 'background' }));
// The composer's `!` escape runs through the same shell a terminal would use.
ipcMain.handle('shell:run', (_e, command, cwd) => runShell(command, cwd));

// A terminal cannot do this, which is what makes it a legitimate desktop-only action.

/**
 * Syntax highlighting, computed by the terminal's own tokenizer.
 *
 * `src/highlight.js` returns ANSI-coloured text; the renderer turns the escapes into spans. The
 * desktop used to carry a second, simplified tokenizer, so the same file was coloured differently
 * in the two front ends — and that copy had no idea which languages the CLI knew.
 */
/**
 * Split ANSI-coloured text into `[{ text, color }]`.
 *
 * The tokenizer paints with 24-bit escapes (`\x1b[38;2;r;g;bm`), not the 16-colour set, so the
 * exact theme colours travel to the renderer instead of being re-invented in CSS.
 */
function splitAnsiRuns(text) {
  const runs = [];
  const SGR = /\x1b\[([0-9;]*)m/g;
  let color = '';
  let bold = false;
  let last = 0;
  let m;
  const push = (chunk) => { if (chunk) runs.push({ text: chunk, color, bold }); };
  while ((m = SGR.exec(text))) {
    push(text.slice(last, m.index));
    const codes = m[1].split(';').filter((x) => x !== '').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) { color = ''; bold = false; }
      else if (c === 1) bold = true;
      else if (c === 22) bold = false;
      else if (c === 39) color = '';
      else if (c === 38 && codes[i + 1] === 2) {
        color = 'rgb(' + codes[i + 2] + ',' + codes[i + 3] + ',' + codes[i + 4] + ')';
        i += 4;
      } else if (c === 38 && codes[i + 1] === 5) {
        // 256-colour fallback: leave the theme colour alone rather than approximate it.
        i += 2;
      } else if (c >= 90 && c <= 97) {
        // The bright 8-colour set, which the tokenizer uses for its dim comment grey. Mapped to
        // the window's own dim tone so it stays readable on either theme.
        color = 'var(--fg-dim)';
      }
    }
    last = m.index + m[0].length;
  }
  push(text.slice(last));
  return runs;
}

ipcMain.handle('highlight:lines', async (_e, lines, lang) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'highlight.js')).href;
    const mod = await import(url);
    // `lang` arrives as a fence label ('js', 'rust') or a path; both are resolved through the
    // CLI's own table so the desktop never keeps a second name->language map. An OBJECT is
    // rejected on purpose: a profile cannot survive the IPC hop intact, and the earlier version
    // silently fell back to "no language", which is why every listing came out grey.
    let profile = null;
    if (typeof lang === 'string' && lang.trim()) {
      const label = lang.trim().toLowerCase();
      const byPath = mod.langForPath(label.includes('.') ? label : 'x.' + label) || null;
      profile = byPath === mod.langForPath('x.__none__') ? null : byPath;
    }
    const out = [];
    let inComment = false;
    for (const line of (Array.isArray(lines) ? lines : [])) {
      const r = mod.highlightLine(line, profile, inComment);
      inComment = !!r.inComment;
      // Split the ANSI string into runs of {text, color} HERE, so the renderer never has to
      // know which SGR code means what: the terminal's own palette is the only authority.
      out.push(splitAnsiRuns(r.text));
    }
    return out;
  } catch { return null; }
});

ipcMain.handle('diff:rows', async (_e, diff) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'diff.js')).href;
    const { editDiffRows } = await import(url);
    return editDiffRows(diff);
  } catch { return []; }
});


ipcMain.handle('media:save', async (_e, dataUrl, name, workspace) => {
  try {
    const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(dataUrl || ''));
    if (!m) return null;
    const ext = ({
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/x-icon': 'ico',
    })[m[1]] || 'png';
    // Keep the file INSIDE the workspace: ReadMediaFile refuses outside paths by default.
    const base = workspace && fs.existsSync(workspace) ? workspace : os.homedir();
    const dir = path.join(base, '.hncode-media');
    fs.mkdirSync(dir, { recursive: true });
    // THE FOLDER IGNORES ITSELF. Pasted images land in the user's workspace because that is the
    // only place ReadMediaFile will read; without this their `git status` filled up with them.
    try {
      const ignore = path.join(dir, '.gitignore');
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    } catch { /* a read-only checkout; the image still saves */ }
    const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
    fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
    return file;
  } catch { return null; }
});

/**
 * Long-capture the conversation as an image.
 *
 * The desktop can do something the terminal cannot: screenshot the transcript AS RENDERED —
 * the same bubbles, the same markdown, the same tool cards — rather than redrawing a simplified
 * version, which is what the old canvas path produced. A hidden window loads the real page,
 * receives only the chosen rows, and is sized to its own content before `capturePage`, so the
 * picture is the full scroll height and not just what fits on screen.
 */
/**
 * Export the conversation as Markdown, the terminal's /export-md.
 *
 * The shape matches `buildMarkdown` in the CLI: a title heading, then one block per message with
 * the speaker bolded and the tool calls listed under the reply that made them. A picture is for
 * sharing; a Markdown file is for feeding back into another session or grepping.
 */
ipcMain.handle('session:exportMd', async (_e, payload) => {
  const rows = Array.isArray(payload && payload.rows) ? payload.rows : [];
  const title = String((payload && payload.title) || 'hncode session');
  if (!rows.length || !mainWindow) return false;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: i18nValue('dialog.exportMd'),
    defaultPath: 'hncode-conversation.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (res.canceled || !res.filePath) return false;
  try {
    const parts = [`# ${title}`, ''];
    for (const m of rows) {
      const who = m.role === 'user' ? '**User**' : m.role === 'assistant' ? '**Assistant**' : `**${m.role}**`;
      parts.push(`${who}: ${String(m.text || '')}`);
      for (const tc of (m.tools || [])) {
        parts.push(`- tool: ${tc.name}(${JSON.stringify(tc.args || {})})`);
        if (tc.output) parts.push(`  - result: ${String(tc.output).split('\n')[0].slice(0, 200)}`);
      }
    }
    fs.writeFileSync(res.filePath, parts.join('\n'), 'utf8');
    return true;
  } catch (e) {
    rendererLog('[export-md] ' + ((e && e.message) || e));
    return false;
  }
});

// A thousand rows in one image is unreadable and the hidden window that draws them is sized to
// the content, so an unbounded list is a stall rather than a picture.
const CAPTURE_MAX_ROWS = 400;
ipcMain.handle('session:capture', async (_e, payload) => {
  const all = Array.isArray(payload && payload.rows) ? payload.rows : [];
  const rows = all.slice(-CAPTURE_MAX_ROWS);
  if (!rows.length || !mainWindow) return false;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: i18nValue('dialog.saveImage'),
    defaultPath: 'hncode-conversation.png',
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });
  if (res.canceled || !res.filePath) return false;

  const shot = new BrowserWindow({
    show: false,
    width: 860,
    height: 1200,
    backgroundColor: '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  try {
    await shot.loadFile(path.join(__dirname, 'index.html'), { query: { capture: '1' } });
    // Wait for fonts and the first paint, then hand it the rows and let it size itself.
    await new Promise((r) => setTimeout(r, 400));
    const height = await shot.webContents.executeJavaScript(
      'window.__captureInto(' + JSON.stringify(rows).replace(/</g, '\\u003c') + ')',
      true,
    );
    if (!height) return false;
    shot.setContentSize(860, Math.min(Math.ceil(height), 16000));
    await new Promise((r) => setTimeout(r, 250));
    const img = await shot.webContents.capturePage();
    fs.writeFileSync(res.filePath, img.toPNG());
    return true;
  } catch (e) {
    rendererLog('[capture] ' + ((e && e.message) || e));
    return false;
  } finally {
    try { shot.destroy(); } catch { /* already gone */ }
  }
});


/**
 * Files under `root` for the composer's @ mention.
 *
 * A bounded walk, because a node_modules or build directory inside a workspace has tens of
 * thousands of files and nobody is going to mention them. Hidden directories and the usual
 * generated ones are skipped; the result is relative to the workspace, which is the form the
 * CLI expects in an @ token.
 */
// The @ picker walks the whole workspace on EVERY keystroke (the renderer debounces to 90 ms,
// but a debounce is not a cache). One snapshot per workspace, invalidated by the directory's
// own mtime, covers a typing session; a changed tree is picked up when the mtime moves.
const mentionCache = new Map();   // root -> { mtimeMs, entries }
const MENTION_TTL = 10_000;      // and ten seconds, so an mtime that did not change still refreshes
async function cachedMention(root, query) {
  try {
    const hit = mentionCache.get(root);
    if (hit && Date.now() - hit.at < MENTION_TTL) {
      return filterMention(hit.entries, query);
    }
  } catch { /* fall through to a fresh walk */ }
  const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "files.js")).href;
  const { collectWorkspaceFiles } = await import(url);
  const entries = collectWorkspaceFiles(root);
  mentionCache.set(root, { at: Date.now(), entries });
  return filterMention(entries, query);
}
function filterMention(entries, query) {
  const q = String(query || '').toLowerCase();
  const hits = !q ? entries : entries.filter((f) => f.rel.toLowerCase().includes(q));
  // The shape and the cap are the renderer's contract: 200 rows, rel plus a dir flag.
  return hits.slice(0, 200).map((f) => ({ rel: f.rel, dir: f.isDir }));
}

ipcMain.handle('files:mention', async (_e, root, query) => {
  if (!root) return [];
  return cachedMention(root, query);
});

ipcMain.handle('lang:get', () => uiLang);
ipcMain.handle('lang:set', (_e, lang) => { setLang(lang); return uiLang; });
// THE CLI'S OWN VERSION TOO. The window ships separately from the package it drives, so
// "which hncode is this actually running" is a question the About panel could not answer — the
// two numbers disagree after an upgrade on one side only, and that is the first thing to check.
ipcMain.handle('app:info', async () => {
  const bin = hncodePath();
  let cli = '';
  if (bin) {
    try {
      const pkg = path.join(path.dirname(path.dirname(bin)), 'package.json');
      cli = String(JSON.parse(fs.readFileSync(pkg, 'utf8')).version || '');
    } catch { /* the CLI may be a bare script with no package beside it */ }
  }
  return { version: app.getVersion(), cli, platform: process.platform, bin };
});
// alwaysOnTop is a window property, not a page one, so it has to be toggled here. The renderer
// gets the resulting state back rather than assuming the call worked — Windows occasionally
// refuses the flag for a window that is already full-screen.
ipcMain.handle('win:pin', (_e, on) => {
  if (!mainWindow) return false;
  try {
    // 'floating' keeps it above ordinary windows without fighting the taskbar's own ordering,
    // which is what "stay on top" means for a work window.
    mainWindow.setAlwaysOnTop(!!on, 'floating');
    return mainWindow.isAlwaysOnTop();
  } catch { return false; }
});
// Open a URL in the user's default browser — the shell handles the handler, the window stays.
ipcMain.handle('app:openExternal', (_e, url) => {
  const u = String(url || '');
  // ONLY http(s): a renderer compromise must not be able to open file:// or a custom scheme.
  if (!/^https?:\/\//i.test(u)) return false;
  try { shell.openExternal(u); return true; } catch { return false; }
});
ipcMain.handle('dialog:error', (_e, message) => dialog.showErrorBox('HNCode', String(message || '')));

// Model and provider configuration. The renderer sees only these three calls — it never
// reads config.toml itself.
ipcMain.handle('models:read', () => readModels());
/**
 * One model's stored entry, for the editor.
 *
 * The terminal edits exactly three fields with Ctrl+E — display name, context window and output
 * limit — because those are the ones an endpoint does not always report. Everything else on the
 * entry is a property of the model itself (provider, model id, whether it reasons, which
 * thinking levels, price) and is shown read-only so the preview says what is actually in force.
 */
ipcMain.handle('models:detail', async (_e, id) => {
  if (!id) return null;
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "config.js")).href;
    const cfg = await import(url);
    const raw = (cfg.resolveConfig().raw || {}).models || {};
    const e = raw[id] && typeof raw[id] === "object" ? raw[id] : {};
    return {
      id,
      provider: e.provider || String(id).split("/")[0],
      model: e.model || String(id).split("/").slice(1).join("/"),
      displayName: e.display_name || e.displayName || "",
      contextLength: e.context_length || e.contextLength || 0,
      maxOutputTokens: e.max_output_tokens || e.maxOutputTokens || e.maxTokens || 0,
      reasoning: e.reasoning !== false && e.thinking !== false,
      efforts: Array.isArray(e.efforts) ? e.efforts : [],
      cost: {
        input: e.cost_input, output: e.cost_output,
        cacheRead: e.cost_cache_read, cacheWrite: e.cost_cache_write,
      },
    };
  } catch { return null; }
});
/**
 * Write an edited model back, through the CLI's own writer.
 *
 * `upsertModel` replaces the whole `[models."provider/id"]` section, so a rename or a cleared
 * field cannot leave half of the old entry behind. Only the three editable fields are passed;
 * reasoning and price are the model's, not the user's.
 */
ipcMain.handle('models:edit', async (_e, id, fields) => {
  if (!id || !fields) return { ok: false };
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "config.js")).href;
    const cfg = await import(url);
    const raw = (cfg.resolveConfig().raw || {}).models || {};
    const e = raw[id] && typeof raw[id] === "object" ? raw[id] : {};
    const provider = e.provider || String(id).split("/")[0];
    const modelId = e.model || String(id).split("/").slice(1).join("/");
    const num = (v) => { const n = Number(String(v == null ? "" : v).replace(/[^0-9]/g, "")); return n > 0 ? n : undefined; };
    cfg.upsertModel(provider, modelId, {
      display_name: String(fields.displayName || "").trim() || undefined,
      contextLength: num(fields.contextLength),
      maxOutputTokens: num(fields.maxOutputTokens),
    });
/**
 * Give a hand-typed id its own entry, so the models page can see and edit it.
 *
 * `models:save` sets the root `model` key only. A typed id existed nowhere else, so it never
 * appeared on the models page and had no editable fields. `addModel` creates exactly that
 * entry; an id with no slash is treated as both provider and model, which is how a bare
 * gateway model name reads.
 */
ipcMain.handle('models:saveModelEntry', async (_e, provider, modelId) => {
  if (!provider || !modelId) return false;
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "config.js")).href;
    const cfg = await import(url);
    cfg.addModel(provider, modelId, {});
    return true;
  } catch { return false; }
});
    return { ok: true };
  } catch (err) {
    rendererLog("[models:edit] " + ((err && err.message) || err));
    return { ok: false, error: (err && err.message) || String(err) };
  }
});

ipcMain.handle('models:save', (_e, choice) => saveModelChoice(choice || {}));

// Window controls. The frame is ours, so minimise/maximise/close have to be wired up.
ipcMain.handle('win:minimize', () => { mainWindow && mainWindow.minimize(); });
ipcMain.handle('win:maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
  return mainWindow.isMaximized();
});
// Reading the state is separate from toggling it: the title bar can be double-clicked, which
// maximises without going through this button, so the glyph has to be able to ask.
ipcMain.handle('win:isMaximized', () => (mainWindow ? mainWindow.isMaximized() : false));
ipcMain.handle('win:close', () => { mainWindow && mainWindow.close(); });

// The TUI reloads config in place with /reload-config. A desktop requiring a full
// restart to pick up a language or model change would be worse than the terminal.
ipcMain.handle('app:reload', () => {
  commandCache = null;
  loadLang();
  mainWindow?.webContents.send('app:reloaded');
  return true;
});

// The CLI already has `hncode doctor`. Running it from the desktop is the same capability
// with a native button — no second diagnosis implementation.
ipcMain.handle('app:doctor', () => new Promise((resolve) => {
  const bin = hncodePath();
  if (!bin) return Promise.resolve('no CLI binary: doctor unavailable');
  const child = spawn(process.execPath, [bin, 'doctor'], {
    cwd: process.cwd(), windowsHide: true,
      // process.execPath is electron.exe here; ELECTRON_RUN_AS_NODE makes it a real node so the
      // CLI's ESM bin is parsed as JavaScript instead of as an Electron app entry.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1' },
  });
  let out = '';
  const cap = (d) => { out += d.toString('utf8'); };
  child.stdout.on('data', cap);
  child.stderr.on('data', cap);
  child.on('error', () => resolve('doctor could not start'));
  child.on('close', () => {
    // A desktop has no TTY or mouse protocol; those two CLI warnings are noise here.
    const useful = out.split(/\r?\n/).filter((l) => !/^\s*\[WARN\]\s+(stdout isatty|mouse)\s/.test(l)).join('\n');
    resolve(useful.slice(0, 20000));
  });
  setTimeout(() => { try { child.kill(); } catch {} }, 30_000).unref();
}));

// ---- workspace -----------------------------------------------------------------
//
// A session's workspace is its cwd, so it cannot be invented by the renderer.
//
// THE RECENT LIST IS DERIVED, NOT REMEMBERED. An own list of "folders the GUI has opened" starts
// empty on a machine that has used hncode for months — every existing project was invisible
// until it had been picked once. The authority already exists: every session records its
// `workspace`, so the recent folders are the distinct workspaces of the newest sessions, most
// recent first. The local file stays only for folders picked here that have no session yet.
const RECENT_LIMIT = 8;

function recentPath() {
  return path.join(app.getPath('userData'), 'recent-workspaces.json');
}

function readPicked() {
  try {
    const v = JSON.parse(fs.readFileSync(recentPath(), 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function pushRecent(dir) {
  const list = readPicked().filter((p) => p !== dir);
  list.unshift(dir);
  try { fs.writeFileSync(recentPath(), JSON.stringify(list.slice(0, RECENT_LIMIT))); } catch { /* best effort */ }
  return dir;
}

/** Workspaces of the newest sessions, in the order they were last used. */
async function sessionWorkspaces() {
  const out = [];
  const seen = new Set();
  try {
    const sess = await loadHncodeSession();
    for (const s of sess.listSessions()) {
      const w = s.workspace;
      if (!w || seen.has(w)) continue;
      seen.add(w);
      out.push(w);
      if (out.length >= RECENT_LIMIT) break;
    }
  } catch { /* fall back to the folders the GUI was told about */ }
  return out;
}

/** What to offer in the picker: folders the GUI was told about, then the sessions' own. */
async function readRecent() {
  const merged = [];
  const seen = new Set();
  for (const dir of [...readPicked(), ...(await sessionWorkspaces())]) {
    if (!dir || seen.has(dir)) continue;
    // A folder that has been deleted is not a choice anybody can make.
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
    seen.add(dir);
    merged.push(dir);
    if (merged.length >= RECENT_LIMIT) break;
  }
  return merged;
}

/**
 * The folder a new session should start in without being told.
 *
 * A launch that shows "choose a folder" on a machine where every session has a folder is asking
 * a question it already knows the answer to. The newest session's workspace is the best guess —
 * it is where the person was working — and the process's own cwd is the fallback.
 */
async function defaultWorkspace() {
  const recent = await readRecent();
  if (recent.length) return recent[0];
  try {
    const cwd = process.cwd();
    if (fs.statSync(cwd).isDirectory()) return cwd;
  } catch { /* ignore */ }
  return os.homedir();
}

ipcMain.handle('ws:recent', async () => readRecent());
ipcMain.handle('ws:default', async () => defaultWorkspace());
ipcMain.handle('ws:pick', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: i18nValue('dialog.workspace'),
  });
  if (res.canceled || !res.filePaths.length) return null;
  pushRecent(res.filePaths[0]);
  return res.filePaths[0];
});
/**
 * Pick an EXTRA working directory — the window's /add-dir.
 *
 * Deliberately not `ws:pick`: that one is "which folder does this session run in", and adding a
 * second reachable folder must not repoint the first or reshuffle the recent list.
 */
ipcMain.handle('ws:pickExtra', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: i18nValue('dialog.extraDir') || 'Add a directory',
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});
ipcMain.handle('ws:use', (_e, dir) => {
  // A dropped folder arrives as a path; anything without one is not a workspace.
  if (!dir || typeof dir !== 'string') return null;
  try { if (!fs.statSync(dir).isDirectory()) return null; } catch { return null; }
  pushRecent(dir);
  return dir;
});

// THE THEME COMES FROM HNCODE'S OWN CONFIG, resolved against the OS.
//
// 'auto' means follow the desktop light/dark mode, which is what nativeTheme reports.
// The GUI keeps no preference of its own: a second store would drift from the CLI the
// first time either side changed it.
function resolveTheme() {
  const configured = readTheme();
  const system = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return { configured, system, resolved: configured === 'auto' ? system : configured };
}
ipcMain.handle('theme:get', () => resolveTheme());
ipcMain.handle('theme:set', (_e, theme) => { saveTheme(theme); return resolveTheme(); });
nativeTheme.on('updated', () => {
  if (mainWindow) mainWindow.webContents.send('theme:changed', resolveTheme());
});

// Provider settings are their own screen, reached from the model picker.
ipcMain.handle('providers:read', () => readProviders());
ipcMain.handle('providers:save', (_e, p) => saveProvider(hncodeRoot(), p || {}));

/**
 * What this turn has cost, priced by the CLI's own table.
 *
 * `/cost` in the terminal prints this; the window showed tokens and stopped. The price list lives
 * in the catalog, and the arithmetic (cache reads billed at the plain input rate, cache writes at
 * their own) is `usageCost` — repeating either here would drift.
 */
/**
 * The cost of one session, priced AND formatted the way the terminal does it.
 *
 * This used to return `{ usd }` and let the window convert, with a hardcoded 7.2 rate and four
 * decimals. Three things were wrong with that: the rate ignored `cny_per_usd` and
 * `HNCODE_COST_CURRENCY`, it guessed when it could not know (exactly what the terminal refuses to
 * do), and `$0.00` printed as `$0.0000`. The CLI owns all of it now — `formatCost` for the
 * number, `usdRate` for the rate — so the two readouts cannot disagree.
 */
ipcMain.handle('usage:cost', async (_e, modelId, usage) => {
  if (!modelId || !usage) return null;
  try {
    const cfgMod = await import(require("node:url").pathToFileURL(
      path.join(hncodeRoot(), "src", "config.js")).href);
    const fx = await import(require("node:url").pathToFileURL(
      path.join(hncodeRoot(), "src", "fx.js")).href);
    const fmt = await import(require("node:url").pathToFileURL(
      path.join(hncodeRoot(), "src", "format.js")).href);
    const cfg = cfgMod.resolveConfig();
    const usd = cfgMod.usageCost(usage, cfgMod.modelCost(cfg, modelId));
    if (usd == null) return null;
    const currency = fx.costCurrency(cfg);
    if (currency === "USD") return { usd, text: fmt.formatCost(usd), currency };
    const configured = (cfg.raw && cfg.raw.cny_per_usd) !== undefined ? cfg.raw.cny_per_usd : cfg.cnyPerUsd;
    
    const rate = await fx.usdRate(currency, { override: configured });
    const local = fx.convert(usd, currency, rate && rate.rate);
    // NO GUESSED RATE. When the rate cannot be had, the honest answer is the USD figure and a
    // flag, which is what the terminal shows and explains.
    if (local == null) return { usd, text: fmt.formatCost(usd), currency: "USD", rateUnavailable: currency };
    return { usd, text: fmt.formatCost(local, currency), currency, rate: rate.rate };
  } catch (e) {
    rendererLog("[cost] " + ((e && e.message) || e));
    return null;
  }
});
/**
 * Discover a provider's models from its own `/v1/models`.
 *
 * The terminal does this the moment a provider is added, so the model picker is populated without
 * anyone typing an id. The desktop wrote the provider table and stopped, which left the picker
 * empty until a model name was entered by hand — the provider existed but could not be used.
 *
 *
 * Replaces rather than merges: a model the endpoint no longer reports should disappear, and the
 * merging version kept stale entries forever.
 */
/**
 * Fill a provider's models, through the CLI's own importer.
 *
 * `/v1/models` gives ids; models.dev gives each model's context window, output limit, whether
 * it reasons, which thinking levels it offers and its price. The CLI merges both in
 * `importProviderModels`, so doing anything else here would produce models with a generic
 * context bar, no thinking levels and no cost — the desktop did exactly that until now.
 */
ipcMain.handle('providers:discover', async (_e, name, baseUrl, apiKey, protocol, catalogModels) => {
  if (!name || !baseUrl) return { ok: false, count: 0 };
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "config.js")).href;
    const cfg = await import(url);
    const r = await cfg.importProviderModels(name, { baseUrl, apiKey, protocol, catalogModels });
    return { ok: r.count > 0, count: r.count, source: r.fromCatalog };
  } catch (e) {
    rendererLog("[discover] " + ((e && e.message) || e));
    return { ok: false, count: 0 };
  }
});

/**
 * Remove a provider and the models that belonged to it.
 *
 * The terminal does both: `[providers.x]` alone leaves `[models."x/…"]` blocks behind, and those
 * keep showing up in the model picker as entries whose provider no longer exists.
 */
ipcMain.handle('providers:remove', async (_e, name) => {
  if (!name) return false;
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'config.js')).href;
    const cfg = await import(url);
    cfg.removeProvider(name);
    // `replaceProviderModels(name, [])` deletes every `[models."<name>/…"]` block, which is the
    // same writer used when the list is refreshed — one code path, no second TOML editor.
    try { cfg.replaceProviderModels(name, []); } catch { /* older config module */ }
    return true;
  } catch (e) {
    rendererLog('[remove-provider] ' + ((e && e.message) || e));
    return false;
  }
});


// The settings screen: the same config.toml keys the CLI reads, in groups.
ipcMain.handle('settings:read', () => readSettings());
// Settings must go through hncode's own coercion: an enum arrives as the string "60" from a
// segmented control and would otherwise be written into config.toml as a quoted string where
// the schema expects a number.

/**
 * The models.dev catalog, as the terminal's /provider uses it.
 *
 * `/provider` offers two paths: a KNOWN provider picked from this catalog (URL and wire format
 * supplied by the entry, only the key typed), or a CUSTOM one where all four fields are entered.
 * The desktop only had the custom path, so adding DeepSeek meant knowing its base URL by heart.
 *
 * The protocol is DETECTED, not asked: models.dev records the SDK in `npm`, and anything that is
 * not the Anthropic SDK speaks the OpenAI wire format. That heuristic is the CLI's, kept in one
 * place by passing the entry through rather than re-deriving it.
 */
ipcMain.handle('providers:catalog', async () => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'config.js')).href;
    const { fetchCatalog } = await import(url);
    const catalog = await fetchCatalog();
    if (!catalog) return [];
    return Object.values(catalog)
      .filter((p) => p && p.id)
      .map((p) => ({
        id: p.id,
        name: p.name || p.id,
        baseUrl: p.api || '',
        // Not exposed as a choice: this is the CLI's own detection, so the window cannot disagree
        // with the terminal about what a provider speaks.
        protocol: /anthropic/i.test(p.npm || '') ? 'anthropic' : 'openai',
        // The whole table, not a count: the importer merges each model's limits, thinking
        // levels and price from here, and the editor shows the list.
        models: p.models || {},
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch { return []; }
});
// /permissions edit in the TUI opens config.toml as text; the desktop does the same.

ipcMain.handle('prompts:list', async () => {
  // The presets ARE hncode's own (/set-system-prompt in the TUI): five model families crossed
  // with six tasks, built by the CLI's builder so the desktop cannot invent wording the
  // terminal would never use. The default prompt is listed first.
  const out = [];
  try {
    const base = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'agent.js')).href;
    const { SYSTEM_PROMPT } = await import(base);
    out.push({ id: 'builtin', label: 'hncode default', text: String(SYSTEM_PROMPT || '') });
  } catch { /* CLI unavailable */ }
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'prompt-presets.js')).href;
    const { FAMILIES, TASKS, buildPreset, presetLabel } = await import(url);
    for (const fam of FAMILIES) {
      for (const task of TASKS) {
        out.push({
          id: fam.id + ':' + task.id,
          family: fam.id,
          familyLabel: fam.label,
          task: task.id,
          taskLabel: task.label,
          label: presetLabel(fam.id, task.id),
          text: buildPreset(fam.id, task.id),
        });
      }
    }
  } catch { /* CLI unavailable */ }
  return out;
});


// Session approval memory, using hncode's own predicate so both front ends grant the same calls.
const sessionApprovals = new Map();
ipcMain.handle('approvals:check', async (_e, sessionId, name, args) => {
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "session-approvals.js")).href;
    const { isApprovedForSession } = await import(url);
    const list = sessionApprovals.get(sessionId) || [];
    // Use the CLI's own destructive-command test so the grant never covers a
    // command the terminal would also refuse to reuse.
    const shellUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "shell-safety.js")).href;
    const { isDestructiveCommand } = await import(shellUrl);
    const destructive = name === 'Bash' && isDestructiveCommand(String((args && args.command) || ''));
    return isApprovedForSession(list, name, args, destructive);
  } catch { return false; }
});
ipcMain.handle('approvals:remember', async (_e, sessionId, name, args) => {
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "session-approvals.js")).href;
    const { rememberApproval } = await import(url);
    sessionApprovals.set(sessionId, rememberApproval(sessionApprovals.get(sessionId) || [], name, args));
    return true;
  } catch { return false; }
});

ipcMain.handle('permissions:read', () => {
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "toml.js")).href;
    return import(url).then(({ parse }) => {
      const p = (parse(fs.readFileSync(configPath(), 'utf8')) || {}).permissions || {};
      return {
        allow: Array.isArray(p.allow) ? p.allow : [],
        ask: Array.isArray(p.ask) ? p.ask : [],
        deny: Array.isArray(p.deny) ? p.deny : [],
      };
    }).catch(() => ({ allow: [], ask: [], deny: [] }));
  } catch { return { allow: [], ask: [], deny: [] }; }
});
ipcMain.handle('permissions:write', async (_e, rules) => {
  try {
    const lines = fs.readFileSync(configPath(), 'utf8').split(/\r?\n/);
    const out = [];
    let inTable = false;
    for (const line of lines) {
      if (/^\s*\[permissions\]\s*$/.test(line)) { inTable = true; continue; }
      if (inTable && /^\s*\[/.test(line)) inTable = false;
      if (!inTable) out.push(line);
    }
    const clean = out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
    const block = ['[permissions]',
      'allow = ' + JSON.stringify(rules.allow || []),
      'ask = ' + JSON.stringify(rules.ask || []),
      'deny = ' + JSON.stringify(rules.deny || []),
    ].join('\n');
    // ATOMIC, like every other writer here. This is the file that holds the providers and the
    // models; a crash between open and close leaves a truncated config that the next start reads
    // as "no config at all" — and the permission rules this handler was saving are the least of
    // what goes missing with it.
    const file = configPath();
    const tmp = file + '.tmp' + process.pid;
    const previous = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(tmp, clean + '\n\n' + block + '\n');
    fs.renameSync(tmp, file);
    try {
      const tomlUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "toml.js")).href;
      (await import(tomlUrl)).parse(fs.readFileSync(file, "utf8"));
    } catch (verifyErr) {
      try { fs.writeFileSync(file, previous); } catch { /* nothing more to do */ }
      rendererLog("[permissions:write] rollback: " + ((verifyErr && verifyErr.message) || verifyErr));
      return false;
    }
    return true;
  } catch { return false; }
});

// The TUI's /personal edits these two files (global and per-project). Same writer, so a note
// typed here is exactly the note the terminal injects.
ipcMain.handle('personal:read', async (_e, scope, workspace) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'config.js')).href;
    const { readPersonalPromptRaw } = await import(url);
    return readPersonalPromptRaw(scope, workspace || process.cwd());
  } catch { return ''; }
});
ipcMain.handle('personal:write', async (_e, scope, workspace, text) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'config.js')).href;
    const { writePersonalPrompt } = await import(url);
    writePersonalPrompt(scope, workspace || process.cwd(), text);
    return true;
  } catch { return false; }
});

// /memory in the terminal edits MEMORY.md — the notes that outlive a session. Two scopes, the
// same pair as the personal files, and the same writers, so a note added in the window is the
// note the CLI reads back on the next start.
ipcMain.handle('memory:read', async (_e, scope, workspace) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'config.js')).href;
    const { readMemoryRaw } = await import(url);
    return readMemoryRaw(scope, workspace || process.cwd());
  } catch { return ''; }
});
ipcMain.handle('memory:write', async (_e, scope, workspace, text) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'config.js')).href;
    const { writeMemoryRaw } = await import(url);
    writeMemoryRaw(scope, workspace || process.cwd(), text);
    return true;
  } catch { return false; }
});

/**
 * Hooks, as the terminal's /hooks shows them.
 *
 * A hook is a shell command the CLI runs around an event (before a tool, after a prompt, …),
 * stored in config.toml's `[hooks]` table as one list per event. The editor is one textarea per
 * event, one command per line — the same flat shape the file holds, so nothing is invented.
 */
/**
 * /hooks, as the terminal prints it — via the CLI's own describer.
 *
 * READ-ONLY on purpose. A hook list lives in config.toml as an array per event, and the CLI
 * has no array writer (only string and boolean setters). Emitting that TOML by hand here would
 * produce blocks the terminal misreads, so editing stays where the terminal puts it: the file.
 */
ipcMain.handle('hooks:read', async () => {
  try {
    const hooksUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "hooks.js")).href;
    const cfgUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "config.js")).href;
    const [mod, cfgMod] = await Promise.all([import(hooksUrl), import(cfgUrl)]);
    const cfg = cfgMod.resolveConfig();
    return mod.describeHooks(cfg, cfg.workspace || process.cwd());
  } catch { return ""; }
});

ipcMain.handle('settings:save', async (_e, key, value) => {
  try {
    const root = hncodeRoot();
    const url = require("node:url").pathToFileURL(path.join(root, "src", "settings-schema.js")).href;
    const { coerceSetting } = await import(url);
    const r = coerceSetting(key, value);
    if (!r.ok) return false;
    return saveSetting(key, r.value);
  } catch { return saveSetting(key, value); }
});

// The slash-command list, filtered to what a window can actually run.
let commandCache = null;
ipcMain.handle('commands:list', async () => {
  if (commandCache) return commandCache;
  try {
    const mod = await import(pathToFileURL(path.join(hncodeRoot(), 'src', 'commands.js')).href);
    commandCache = mod.commandsForSurface('gui').map((c) => ({
      name: c.name, desc: c.desc, aliases: c.aliases || [], hint: c.argumentHint || '',
    }));
  } catch (e) {
    commandCache = [];
    rendererLog('[commands] ' + e.message);
  }
  return commandCache;
});
/**
 * /schedule, through the CLI's own describer.
 *
 * READ-ONLY like /hooks: a schedule fires prompts on a cron and running one is the agent's job,
 * not the window's. The describer formats id, cron, prompt, enabled and the last-run history.
 */
/**
 * Scheduled prompts, as STRUCTURED entries the window can edit.
 *
 * A schedule lives in config.toml as `[schedule.<id>]` with `cron`, `prompt` and an optional
 * `enabled`. The terminal lists them with /schedule and adds them by editing the file; this
 * reads the same table and writes it back through ONE function, so the two front ends cannot
 * disagree about the shape.
 */
ipcMain.handle('schedule:entries', async () => {
  try {
    const cfgUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "config.js")).href;
    const schUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "schedule.js")).href;
    const [cfgMod, sch] = await Promise.all([import(cfgUrl), import(schUrl)]);
    const raw = (cfgMod.resolveConfig().raw || {}).schedule || {};
    return sch.listSchedules(raw).map((e) => ({
      id: e.id,
      cron: e.cron,
      prompt: e.prompt,
      enabled: e.enabled,
      // The CLI's own phrasing ("weekdays at 09:00"), so the window does not invent a second
      // way to describe the same cron.
      when: (() => { try { return sch.describeCron(e.cron); } catch { return ""; } })(),
    }));
  } catch { return []; }
});

/**
 * Replace the config.toml schedule table.
 *
 * A WHOLE-REGION REWRITE, not per-key edits: removing a schedule means removing its section,
 * and a per-key editor has nothing to delete a section with. Everything outside `[schedule.*]`
 * is copied byte for byte — this file holds the user's providers, models and permissions.
 */
ipcMain.handle('schedule:save', async (_e, entries) => {
  try {
    const schUrl = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "schedule.js")).href;
    const sch = await import(schUrl);
    const list = Array.isArray(entries) ? entries : [];
    // Validate with the CLI's own rule before anything is written: a cron the scheduler would
    // reject must not reach the file, where it would fail silently on every tick.
    for (const e of list) {
      const check = sch.validateEntry({ cron: e.cron, prompt: e.prompt });
      if (!check.ok) return { ok: false, error: check.error, id: e.id };
    }
    const file = configPath();
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { /* new file */ }
    const lines = text.split(/\r?\n/);
    const kept = [];
    let skipping = false;
    for (const line of lines) {
      const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (header) skipping = /^\s*schedule(\.|$)/.test(header[1]);
      if (!skipping) kept.push(line);
    }
    while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
    const out = [kept.join("\n")];
    for (const e of list) {
      const id = String(e.id || "").trim();
      if (!id) continue;
      // Quoted header: an id with a dot or a space would otherwise open a nested table.
      out.push("");
      out.push(`[schedule.${JSON.stringify(id)}]`);
      out.push(`cron = ${JSON.stringify(String(e.cron || ""))}`);
      out.push(`prompt = ${JSON.stringify(String(e.prompt || ""))}`);
      out.push(`enabled = ${e.enabled === false ? "false" : "true"}`);
    }
    const body = out.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
    const tmp = file + ".tmp" + process.pid;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
    try {
      const tomlUrl2 = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "toml.js")).href;
      (await import(tomlUrl2)).parse(fs.readFileSync(file, "utf8"));
    } catch (verifyErr) {
      try { fs.writeFileSync(file, text); } catch { /* nothing more to do */ }
      rendererLog("[schedule:save] rollback: " + ((verifyErr && verifyErr.message) || verifyErr));
      return { ok: false, error: (verifyErr && verifyErr.message) || String(verifyErr) };
    }
    return { ok: true };
  } catch (e) {
    rendererLog("[schedule:save] " + ((e && e.message) || e));
    return { ok: false, error: (e && e.message) || String(e) };
  }
});
/**
 * What a cron expression means, in words.
 *
 * The form composes an expression from the fields the reader filled in and then has to say what
 * it will do. The CLI already owns that sentence — `describeCron`, which `/schedule` prints —
 * so it is asked rather than reimplemented: two phrasings of one rule is how a preview ends up
 * promising something the scheduler will not do.
 */
ipcMain.handle('schedule:describe', async (_e, expr) => {
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "schedule.js")).href;
    const sch = await import(url);
    const lang = String((readSettings().ui_language) || "en");
    return sch.describeCron(String(expr || ""), lang === "zh" ? "zh" : "en");
  } catch { return String(expr || ""); }
});

/**
 * /mcp, through the CLI's own describer.
 *
 * READ-ONLY like /hooks and /schedule: the connections live inside the CLI process that is
 * running the turn, and the window has no business reaching into them. The describer formats
 * each server's transport, command/URL and connection state.
 */
/**
 * The MCP servers, editable.
 *
 * `/mcp-config` in the terminal reads and writes `~/.hncode/mcp.json`, whose shape is
 * `{ mcpServers: { name: { command, args } | { url, type } } }`. The window reads THAT FILE and
 * writes it back, so the two front ends cannot disagree — and the transport rule (`url` means
 * http, everything else stdio) is not re-derived here, it is whatever the file already says.
 */
ipcMain.handle('mcp:servers', async (_e, workspace) => {
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "mcp.js")).href;
    const mod = await import(url);
    const load = (file) => {
      try { return JSON.parse(fs.readFileSync(file, "utf8")).mcpServers || {}; } catch { return {}; }
    };
    return {
      global: { file: mod.globalMcpFile(), servers: load(mod.globalMcpFile()) },
      project: workspace
        ? { file: mod.projectMcpFile(workspace), servers: load(mod.projectMcpFile(workspace)) }
        : null,
    };
  } catch { return { global: null, project: null }; }
});
/**
 * The state of every configured MCP server, one record each.
 *
 * This used to return the terminal's `/mcp` text block and the window printed it into a <pre>
 * behind a "Show status" button: to learn whether one server was configured, you clicked, got a
 * wall of lines, and read them. The same facts now arrive as data so the list can show them on
 * the row they belong to.
 *
 * `connected` is always false here and says so honestly: a connection belongs to a live CLI
 * process, and a window reading the file between turns has no connection to report. The terminal
 * shows the same before it connects one.
 */
ipcMain.handle('mcp:read', async (_e, workspace) => {
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "mcp.js")).href;
    const mod = await import(url);
    const cfgMcp = mod.loadMcpConfig(workspace || undefined);
    const servers = Object.entries(cfgMcp.servers || {}).map(([name, def]) => ({
      name,
      // A URL server speaks HTTP; a command server runs over stdio. The list says which, because
      // the two need different things from the reader.
      transport: def && def.url ? "http" : "stdio",
      target: def && def.url ? String(def.url) : [def && def.command, ...((def && def.args) || [])].filter(Boolean).join(" "),
      // A definition with no command and no URL can never start. Say so on the row rather than
      // letting the CLI fail to connect it with nothing on screen to explain why.
      broken: !(def && (def.url || def.command)),
    }));
    return { servers, problems: (cfgMcp.errors || []).map(String) };
  } catch (e) {
    rendererLog("[mcp:read] " + ((e && e.message) || e));
    return { servers: [], problems: [String((e && e.message) || e)] };
  }
});
ipcMain.handle('mcp:saveServer', async (_e, scope, workspace, name, def) => {
  if (!name || typeof name !== 'string') return false;
  try {
    const url = require("node:url").pathToFileURL(path.join(hncodeRoot(), "src", "mcp.js")).href;
    const mod = await import(url);
    const file = scope === "project" && workspace ? mod.projectMcpFile(workspace) : mod.globalMcpFile();
    let doc = { mcpServers: {} };
    try { doc = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* new file */ }
    doc.mcpServers = doc.mcpServers || {};
    // An empty definition REMOVES the server, which is how the terminal's `remove` works.
    if (!def || (!def.command && !def.url)) delete doc.mcpServers[name];
    else doc.mcpServers[name] = def;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Atomic: this file is a user's whole MCP setup, and a half-written one loses it.
    const tmp = file + ".tmp" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n");
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    rendererLog("[mcp:save] " + ((e && e.message) || e));
    return false;
  }
});

// The read-only description /mcp prints: transport, command or URL, connection state.

// The CLI updates itself with npm; a packaged GUI has no npm in front of it. The feed is
// the same release the installer came from, and the switch is the SAME `auto_update` key the
// CLI reads — a user who turned updates off there has turned them off here.
function startAutoUpdate() {
  if (!app.isPackaged) return;                 // a dev run has no feed and nothing to replace
  let enabled = true;
  try { enabled = readSettings().auto_update !== false && readSettings().auto_update !== "false"; } catch { /* default on */ }
  if (!enabled) return;

  let autoUpdater;
  try { ({ autoUpdater } = require("electron-updater")); } catch (e) { rendererLog("[update] " + e.message); return; }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", (e) => rendererLog("[update] error " + (e && e.message)));
  autoUpdater.on("update-available", (i) => rendererLog("[update] available " + (i && i.version)));
  autoUpdater.on("update-downloaded", (i) => {
    rendererLog("[update] downloaded " + (i && i.version));
    // Say so rather than restarting under the user: a turn may be mid-flight.
    if (mainWindow) mainWindow.webContents.send("update:ready", { version: i && i.version });
  });

  // Once at launch, then every six hours. A tighter interval buys nothing: the release
  // cadence is days.
  autoUpdater.checkForUpdates().catch(() => {});
  const timer = setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

ipcMain.handle("update:install", () => {
  try {
    const { autoUpdater } = require("electron-updater");
    autoUpdater.quitAndInstall();
    return true;
  } catch { return false; }
});