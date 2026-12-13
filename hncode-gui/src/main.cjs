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

const { app, BrowserWindow, ipcMain, dialog, nativeTheme, clipboard, shell } = require('electron');
// EVERY TURN IS A CHILD PROCESS. This line was replaced by a comment in an earlier edit, and the
// absence is silent until the first send: `spawn is not defined`, reported as "could not start
// hncode" — which reads like a missing install rather than a missing import.
const { spawn } = require('node:child_process');
// THE STATS PANEL READS THIS so a resumed conversation counts from what was already spent.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
// The resident server speaks over a socket, not stdout; see the resident block below.
const net = require('node:net');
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
// A HUNDRED BY DEFAULT. A session opened without a limit is the transcript the window draws first,
// and 300 rows of it is ~27,000 DOM nodes to build before anything can be typed into.
async function sessionMessages(id, limit = 100, before = null) {
  const doc = readSession(id);
  // AN UNREADABLE SESSION SAYS SO. The terminal marks the session and starts a fresh one rather than showing a
  // blank conversation; a window that returned zero rows left the reader looking at nothing with no hint that the
  // file was damaged.
  if (!doc) {
    let exists = false;
    try { exists = fs.existsSync(path.join(sessionsDir(), id + '.json')); } catch { /* gone */ }
    return { rows: [], total: 0, broken: exists };
  }
  // THE ROWS ARE BUILT BY THE CLI'S OWN FUNCTION. A joining window receives its transcript from the server, and
  // both have to be the same shape or a shared conversation draws differently from a local one.
  const { transcriptRows } = await loadTranscriptRows();
  const page = transcriptRows(doc.messages, { limit, before });
  return { rows: page.rows, total: page.total, start: page.start };
}

/** The row builder, loaded once from the CLI's source. */
let _transcriptRows = null;
async function loadTranscriptRows() {
  if (_transcriptRows) return _transcriptRows;
  const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'transcript-rows.js')).href;
  _transcriptRows = await import(url);
  return _transcriptRows;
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

/**
 * The hncode package root, so its modules can be imported by path.
 *
 * IN AN INSTALLED APP THIS MUST NOT BE INSIDE THE ASAR. `hncodePath()` finds the CLI's shim, and
 * the shim can live in app.asar — where Electron's `existsSync` says yes and Node's module loader
 * says no, so every `import()` of a CLI module failed with "Cannot find module
 * app.asar/vendor/hncode/src/toml.js". The unpacked copy beside the asar is a real directory, so
 * it is preferred whenever it exists.
 */
function hncodeRoot() {
  const unpacked = path.join(process.resourcesPath || '', 'app.asar.unpacked', 'vendor', 'hncode');
  if (fs.existsSync(path.join(unpacked, 'src'))) return unpacked;
  const bin = hncodePath();
  if (!bin) return '';
  return path.dirname(path.dirname(bin));   // <root>/bin/hncode -> <root>
}

let rendererLog = (s) => { try { process.stderr.write('[hncode-gui] ' + s + '\n'); } catch { /* nowhere */ } };
/**
 * Where the CLI lives, in priority order.
 *
 * SELF-CONTAINED, TWO WAYS. The checkout comes first — `hncode-gui/` sits inside the CLI's own
 * repository, so a developer's change takes effect with no npm publish and no stale node_modules
 * snapshot in between. Then the VENDORED copy: a full CLI shipped inside this package, so an
 * installer carries the exact version the GUI was built against and never resolves one from npm.
 * HNCODE_BIN overrides everything.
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

  // 1. THE CHECKOUT THIS GUI LIVES IN, FIRST. `hncode-gui/` sits inside the CLI's repository, so
  //    `../../bin/hncode` is the SOURCE the developer is editing — and using it means a change to
  //    src/ takes effect on the next launch, with no npm publish and no stale node_modules
  //    snapshot in between. The old order put the installed package first, which is how the
  //    window loaded a WEEK-OLD copy of the CLI while the source had today's fix: the renderer
  //    imported a module the snapshot lacked and the whole app died at load.
  candidates.push(path.join(__dirname, '..', '..', 'bin', 'hncode' + ext));

  // 2. THE VENDORED COPY, the self-contained answer for a machine without the checkout. A full
  //    copy of the CLI ships INSIDE this package (vendor/hncode/), so the installer carries the
  //    exact version the GUI was built against and never resolves one from npm at install time.
  candidates.push(path.join(__dirname, '..', 'vendor', 'hncode', 'bin', 'hncode' + ext));

  // 3. The packaged copy, when running from an installed app.
  //
  //    THE UNPACKED COPY COMES FIRST. `existsSync` can see a path INSIDE app.asar, but Node's module
  //    loader cannot: `import(pathToFileURL('app.asar/vendor/hncode/src/toml.js'))` failed with
  //    ENOENT in the installed app. Everything under vendor/hncode is unpacked by electron-builder
  //    now, so every module this process imports through `srcModule()` has a real path. Keeping the
  //    asar path as a candidate would still return an unimportable root before the real one.
  candidates.push(path.join(
    process.resourcesPath || '',
    'app.asar.unpacked', 'vendor', 'hncode', 'bin', 'hncode' + ext,
  ));
  candidates.push(path.join(
    process.resourcesPath || '',
    'app.asar', 'vendor', 'hncode', 'bin', 'hncode' + ext,
  ));

  // 4. A global install, for a user who already had hncode and wants THIS app to use it.
  candidates.push(path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@hncode', 'hncode', 'bin', 'hncode' + ext));
  candidates.push(path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'hncode', 'bin', 'hncode' + ext));
  candidates.push(path.join('/usr', 'local', 'lib', 'node_modules', '@hncode', 'hncode', 'bin', 'hncode' + ext));
  candidates.push(path.join('/usr', 'local', 'lib', 'node_modules', 'hncode', 'bin', 'hncode' + ext));
  candidates.push(path.join('/usr', 'lib', 'node_modules', '@hncode', 'hncode', 'bin', 'hncode' + ext));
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
  // THE RECORDED STATE, VERBATIM. `runtime` is what `setRuntime` writes and what a turn's
  // lifecycle actually changes; `running` only knows about per-turn child processes, which the
  // resident server does not use. Deriving `active` from it meant every push claimed nothing was
  // running — a marker that lit and went out in the same breath.
  for (const [id, st] of runtime) {
    out[id] = {
      active: !!st.active,
      startedAt: st.startedAt || 0,
      text: st.text || "",
      pid: st.pid || null,
    };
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

// ---- the resident session server --------------------------------------------
//
// THE WINDOW USED TO START A PROCESS PER MESSAGE. Every line typed spawned `hncode -p`, which
// re-read the config, re-loaded every plugin and re-parsed the session file, then exited — so
// nothing survived between turns, a running turn could not be talked to, and stopping meant
// killing a process that might not have finished writing. A stopped turn could lose the whole
// conversation because the save came after a title request that was cut off with it.
//
// Now one server process is started with the window and kept for its lifetime. Turns run in it,
// events arrive over a long connection, and a stop is a request rather than a kill.
// Collaboration state. Declared here because the turn handlers read it, and they are declared above the
// rest of the collaboration code.
/** The peer this window is joined to, if any. One at a time: one window shows one conversation. */
let peerConn = null;
/** What this window is sharing: the port it listens on, and the token a peer needs. */
let shareState = null;
const resident = {
  proc: null,          // the child serving the socket
  socket: null,        // net.Socket to it
  buf: '',
  seq: 0,
  pending: new Map(),  // request id -> { resolve, reject, timer }
  ready: false,
  starting: null,
  // The conversation this connection is watching. One connection watches one session at a time,
  // which is what lets the event stream be per-session without every event carrying an id.
  currentSession: '',
  // The socket whose `data` listener is live. A reconnect replaces it; keeping the old listener
  // attached doubled every event, so a four-character reply arrived twelve times.
  readerSocket: null,
};

/** Where the server socket lives. Mirrors `serveSocketPath()` in the CLI. */
/** Where the server records its own pid. Mirrors `servePidPath()` in the CLI. */
function residentPidPath() {
  if (process.platform === 'win32') return path.join(os.homedir(), '.hncode', 'serve.pid');
  return path.join(os.homedir(), '.hncode', 'serve.pid');
}

/** The pid in the file, or 0 when it is missing or names a process that is gone. */
function residentPid() {
  try {
    const n = Number(fs.readFileSync(residentPidPath(), 'utf8').trim());
    if (!Number.isFinite(n) || n <= 0) return 0;
    // A pid file outlives a crash. `0` throws when the process is not there, which is exactly
    // the test wanted: only a LIVE holder stops a new server from starting.
    process.kill(n, 0);
    return n;
  } catch { return 0; }
}

function residentSocketPath() {
  if (process.env.HNCODE_SERVE_SOCKET) return process.env.HNCODE_SERVE_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\hncode-serve';
  return path.join(os.homedir(), '.hncode', 'serve.sock');
}

/** Start the server child if it is not running, and wait until it accepts a connection. */
// The last reason a connection attempt failed, reported when the child exits.
let lastSocketError = '';
async function ensureResident() {
  if (resident.ready && resident.socket) return resident;
  if (resident.starting) return resident.starting;

  resident.starting = (async () => {
    try {

    const sockPath = residentSocketPath();

    // ALREADY LISTENING? A pipe outlives the window that started it, and a second `serve` on the
    // same path is a second server holding a second copy of the code. Connect to the one that is
    // there instead of adding another.
    try {
      const existing = await connectOnce(sockPath);
      resident.socket = existing;
      resident.ready = true;
      resident.starting = null;
      installReader(existing);
      rendererLog('[serve] attached to a running server');
      return resident;
    } catch { /* nothing there yet: start one */ }

    const bin = hncodePath();
    if (!bin) throw new Error('no hncode binary');
    // A LIVE PID MEANS DO NOT START ANOTHER. The file is written by the server itself, so it
    // says who is holding the pipe rather than guessing from a connection attempt.
    const livePid = residentPid();
    if (resident.proc && !livePid) {
      // Our child is gone and nobody else holds the pipe: let the loop below start one.
      resident.proc = null;
    }
    if (!resident.proc && !livePid) {
      // THE SERVER IS STARTED THROUGH THE SAME SHIM THE TURNS USED. `hncode.cmd` is a batch
      // file, so it needs cmd.exe on Windows — feeding it to a Node interpreter fails with
      // ERR_UNKNOWN_FILE_EXTENSION before the server prints anything.
      const isCmd = process.platform === 'win32' && /\.cmd$/i.test(bin);
      const cmd = isCmd ? (process.env.ComSpec || 'cmd.exe') : process.execPath;
      const args = isCmd ? ['/c', bin, 'serve'] : [bin, 'serve'];
      const env = isCmd
        ? { ...process.env, NODE_NO_WARNINGS: '1' }
        : { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1' };
      rendererLog('[serve] spawn ' + cmd + ' ' + args.slice(0, 2).join(' ') + ' (bin=' + bin + ')');
      resident.proc = spawn(cmd, args, { cwd: process.cwd(), windowsHide: true, env });
      rendererLog('[serve] started pid=' + resident.proc.pid);
      resident.proc.stdout?.on('data', (d) => rendererLog('[serve:out] ' + String(d).trim()));
      resident.proc.stderr?.on('data', (d) => rendererLog('[serve:err] ' + String(d).trim()));
      resident.proc.on('error', (e) => rendererLog('[serve] spawn failed: ' + ((e && e.message) || e)));
      resident.proc.on('exit', (code) => {
        rendererLog('[serve] exited code=' + code + (lastSocketError ? ' (socket: ' + lastSocketError + ')' : ''));
        resident.proc = null;
        resident.ready = false;
        resident.socket = null;
      });
    }

    // WAIT FOR THE SOCKET, NOT FOR THE PROCESS. A named pipe exists only once the server has
    // called listen(), and connecting before that fails with ENOENT — which is not a failure,
    // it is "not yet".
    //
    // THE BUDGET IS 30 SECONDS, NOT 10. Measured on a cold start: the child was spawned at 06.493 and began
    // listening at 17.800 — twelve seconds, most of it Node loading the CLI — and the loop gave up at 17.358,
    // four hundred milliseconds short. The window then reported "connect ENOENT" for a server that was
    // starting correctly, and the retry only worked because a second attempt found the pipe already there.
    let lastErr = null;
    for (let i = 0; i < 300; i++) {
      try {
        const s = await connectOnce(sockPath);
        resident.socket = s;
        resident.ready = true;
        installReader(s);
        return resident;
      } catch (e) {
        lastErr = e;
        lastSocketError = String((e && e.code) || (e && e.message) || e);
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw lastErr || new Error('the server did not accept a connection');
    } finally {
      // WHATEVER HAPPENED. A start that threw used to leave this promise in place, and every
      // later call awaited that same settled promise — one failed start poisoned the connection.
      resident.starting = null;
    }
  })();
  return resident.starting;
}


/** One connection attempt, as a promise. */
function connectOnce(sockPath) {
  return new Promise((resolve, reject) => {
    const s = net.connect(sockPath);
    const fail = (e) => { try { s.destroy(); } catch { /* gone */ } reject(e); };
    s.once('connect', () => { s.removeListener('error', fail); resolve(s); });
    s.once('error', fail);
  });
}

/**
 * Read protocol replies off the resident connection.
 *
 * Events are forwarded to the renderer in the SAME shape the per-turn process produced, so the
 * window's switch does not change: it learned `{ type: 'data', text }` and it still does.
 */
function installReader(s) {
  // ONE DATA HANDLER AT A TIME. A reconnect left the previous handler attached to its own socket
  // and both appended to the same buffer, so every event was delivered once per connection and a
  // four-character reply arrived twelve times.
  //
  // ONLY THE LISTENER IS REMOVED. Destroying the old socket killed the one `resident.socket` still
  // pointed at, and every request after that failed with `connect ENOENT`.
  // THE SAME SOCKET ALREADY HAS A READER. `ensureResident` runs on every request, and each run
  // that reuses the established connection used to attach another `data` listener — so the second
  // turn replied twice, the third three times.
  if (resident.readerSocket === s) return;
  if (resident.readerSocket) {
    try { resident.readerSocket.removeAllListeners('data'); } catch { /* gone */ }
  }
  resident.readerSocket = s;
  const activeSessions = new Set();
  s.on('data', (chunk) => {
    resident.buf += chunk.toString('utf8');
    let nl;
    while ((nl = resident.buf.indexOf('\n')) !== -1) {
      const line = resident.buf.slice(0, nl).trim();
      resident.buf = resident.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.type === 'reply') {
        const p = resident.pending.get(msg.id);
        if (!p) continue;
        resident.pending.delete(msg.id);
        clearTimeout(p.timer);
        rendererLog('[req] answer ' + msg.id + ' ok=' + msg.ok);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || 'request failed'));
        continue;
      }
      if (msg.type === 'event' && msg.event) {
        forwardResidentEvent(msg.event, activeSessions);
      }
    }
  });
  s.on('close', () => {
    resident.ready = false;
    resident.socket = null;
    // THE BUFFER BELONGS TO THE CONNECTION, not to the process. Left over, a half-line from the old
    // socket is prepended to the first line of the new one and both are discarded as bad JSON.
    resident.buf = '';
    rendererLog('[serve] connection closed');
  });
  s.on('error', (e) => rendererLog('[serve] socket error ' + (e && e.message)));
}

/** Send one request to the resident server. */
function residentRequest(op, payload = {}, timeoutMs = 30_000) {
  return ensureResident().then(() => new Promise((resolve, reject) => {
    const id = `q${++resident.seq}`;
    rendererLog('[req] ' + op + ' ' + id + ' ready=' + resident.ready);
    const timer = setTimeout(() => {
      resident.pending.delete(id);
      reject(new Error(`no answer to ${op}`));
    }, timeoutMs);
    resident.pending.set(id, { resolve, reject, timer });
    try {
      resident.socket.write(JSON.stringify({ id, op, ...payload }) + '\n');
    } catch (e) {
      clearTimeout(timer);
      resident.pending.delete(id);
      reject(e);
    }
  }));
}

/**
 * Translate one protocol event into the window's existing event shape.
 *
 * THE WINDOW IS NOT REWRITTEN FOR THIS. Its renderer learned `turn-event` with a `type` and the
 * fields for that type; the resident server sends exactly those fields under the same names, so
 * the switch in app.js is untouched. What changes is only who produced them.
 */
function forwardResidentEvent(ev, activeSessions) {
  // THE EVENT SAYS WHICH CONVERSATION IT IS FROM. It carries `sessionId` (the server sets it on
  // every message); reading it here is what stops an event from being attributed to whichever
  // session this window happened to be looking at when it arrived.
  const sid = String(ev.sessionId || resident.currentSession || '');
  if (sid) activeSessions.add(sid);
  const out = { ...ev };
  delete out.sessionId;
  // LOGGED: THE EVENTS THAT NAME A CALL OR END SOMETHING.
  //
  // `data` and `think` are the token stream — one line per chunk, hundreds per reply, and they say nothing
  // the transcript does not. What a diagnostic needs is which tool started, which came back, and how a turn
  // ended. Logging the token stream cost a synchronous file write per token, which is what made a streamed
  // answer arrive in stalls.
  if (ev.type === 'done' || ev.type === 'error'
    || ev.type === 'tool_start' || ev.type === 'tool_use' || ev.type === 'tool_result'
    || ev.type === 'approval-request') {
    rendererLog('[in] ' + ev.type + ' id=' + JSON.stringify(out.id || '') + ' name=' + JSON.stringify(out.name || '')
      + ' failed=' + (out.failed === true ? 'yes' : '-')
      + ' sid=' + String(sid).slice(-8));
  }
  mainWindow?.webContents.send('turn-event', { sessionId: sid, event: out });
  if (ev.type === 'done' || ev.type === 'stopped' || ev.type === 'error') {
    mainWindow?.webContents.send('turn-done', { sessionId: sid, finalId: sid, code: ev.type === 'error' ? 1 : 0 });
    setRuntime(sid, { active: false, pid: null });
  }
}

/**
 * Watch one conversation on the resident server, and hold what it says about itself.
 *
 * A window that opens an existing conversation calls this: the answer carries the messages so
 * far, the mode, and whether a turn is already running, which is everything the transcript needs
 * to draw itself before anything new arrives.
 */
async function openResident(sessionId, workspace) {
  const want = String(sessionId || '');
  resident.currentSession = want;
  // THE FOLDER THE READER CHOSE. The server has no way to know it otherwise, and it decides where
  // every tool resolves paths.
  const state = await residentRequest('open', { sessionId: want, workspace: String(workspace || '') }, 30_000);
  // THE PERMISSION MODE TRAVELS WITH THE OPEN. It belongs to the conversation, and the server
  // has no other way to know which one the window is in.
  if (state && state.id) {
    // THE SERVER MAY HAVE NAMED THE SESSION. A new conversation has no id yet; the one it created
    // is the id every later request and every saved file uses.
    resident.currentSession = state.id;
  }
  return state;
}

/**
 * Run one turn on the resident server.
 *
 * The events arrive on the long connection and go to the window through `forwardResidentEvent`;
 * this only starts the turn and reports whether it was accepted.
 */
async function residentTurn(sessionId, text, mode, workspace) {
  rendererLog('[resident] turn start sid=' + String(sessionId || '(new)').slice(-12));
  await openResident(sessionId, workspace);
  rendererLog('[resident] opened as ' + String(resident.currentSession).slice(-12));
  const sid = resident.currentSession;
  // UNDER THE ID THE WINDOW SENT TOO. It keys its own lookups on that one, and until
  // `turn:start` answers it is the only id the window has — a snapshot keyed only by the
  // server's name reads as "this conversation is not running" and ends the turn on screen.
  if (sessionId) setRuntime(sessionId, { active: true, pid: resident.proc ? resident.proc.pid : null });
  setRuntime(sid, { active: true, pid: resident.proc ? resident.proc.pid : null });
  // SET BEFORE SUBMITTING: the turn reads the mode when it decides its first tool call.
  if (mode) {
    try { await residentRequest('set_mode', { mode }, 8_000); }
    catch (e) { rendererLog('[resident] set_mode failed: ' + ((e && e.message) || e)); }
  }
  // A CHIP CHANGE ON AN EXISTING CONVERSATION. The server keeps the folder on the session, and
  // a turn that runs after the reader moved it has to resolve against the new one.
  if (workspace) {
    try { await residentRequest('set_workspace', { workspace: String(workspace) }, 8_000); }
    catch (e) { rendererLog('[resident] set_workspace failed: ' + ((e && e.message) || e)); }
  }
  await residentRequest('submit', { text: String(text) }, 20_000);
  rendererLog('[resident] submitted');
  return { ok: true, sessionId: sid };
}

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
    // TOKEN STREAMS ARE NOT LOGGED PER CHUNK. `data` and `think` arrive once per token — often hundreds a
    // second — and one line each turned the diagnostics into a wall that hid the events that matter. The
    // first chunk of a burst is noted; the rest are counted and flushed on the next event that is not one.
    if (ev.type === 'data' || ev.type === 'think') {
      dataLogCount += 1;
      if (!dataLogStarted) {
        dataLogStarted = true;
        rendererLog('[turn] streaming…');
      }
    } else {
      if (dataLogCount > 1) rendererLog('[turn] ' + dataLogCount + ' stream chunks');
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
  zh: { 'dialog.workspace': '选择工作区', 'dialog.saveImage': '保存会话为图片', 'dialog.skill': '选择 SKILL.md', 'error.noHncode': '未找到 hncode，请先安装或设置 HNCODE_BIN' },
  en: { 'dialog.workspace': 'Choose a workspace', 'dialog.saveImage': 'Save conversation as image', 'dialog.skill': 'Choose a SKILL.md', 'error.noHncode': 'hncode was not found. Install it or set HNCODE_BIN' },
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
  // THE TERMINAL WRITES HERE TOO. Watching the store is what makes a conversation started with
  // `hncode` in a terminal appear in this window without it having to do anything first.
  watchSessionStore();
  mainWindow.on('closed', () => {
    try { if (storeWatcher) storeWatcher.close(); } catch { /* gone */ }
    storeWatcher = null;
    if (storeTimer) { clearTimeout(storeTimer); storeTimer = null; }
  });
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
  // WRITTEN IN BATCHES, NOT PER LINE.
  //
  // This used to do three synchronous file operations per log line — `statSync` to check the size,
  // `appendFileSync` to write — and a reply produces one line for every token. The main process sat in the
  // filesystem while events queued up behind it, which is what a streamed answer felt like: the text arrived
  // in stalls. Lines are buffered now and flushed on a timer, and the size is tracked in memory.
  let logBuf = [];
  let logSize = -1;            // unknown until the first append
  let logTimer = null;
  const flushLog = () => {
    logTimer = null;
    if (!logBuf.length) return;
    const chunk = logBuf.join('');
    logBuf = [];
    try {
      if (logSize < 0) { try { logSize = fs.statSync(logPath).size; } catch { logSize = 0; } }
      if (logSize + chunk.length > LOG_MAX) {
        // KEEP THE NEWEST HALF. Read once, at the rotation — not on every line.
        let text = '';
        try { text = fs.readFileSync(logPath, 'utf8'); } catch { /* no file yet */ }
        text += chunk;
        text = text.slice(text.length - (LOG_MAX >> 1));
        fs.writeFileSync(logPath, text, 'utf8');
        logSize = text.length;
        return;
      }
      fs.appendFileSync(logPath, chunk);
      logSize += chunk.length;
    } catch { /* best effort */ }
  };
  const logLine = (s) => {
    // A TIMESTAMP, because the useful question about a log is how long something took.
    logBuf.push(new Date().toISOString().slice(11, 23) + ' ' + s + '\n');
    // A CRASH MUST NOT LOSE ITS OWN LINE, and a burst must not grow without bound: flush immediately past a
    // few kilobytes, otherwise on the next tick.
    if (logBuf.length > 200) { if (logTimer) clearTimeout(logTimer); flushLog(); return; }
    if (!logTimer) { logTimer = setTimeout(flushLog, 500); if (logTimer.unref) logTimer.unref(); }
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

// ---- plugins -----------------------------------------------------------------
//
// THE WINDOW RUNS THE SAME PLUGINS AS THE TERMINAL, with one difference that shapes all of this:
// install() runs HERE, in the main process, while the drawing happens in the renderer. So a
// plugin's GUI registrations are COLLECTED here and the renderer asks for the list once it has a
// DOM. That is why `api.gui.registerRailAction` returns an unregister function instead of
// painting anything: it cannot paint, and pretending otherwise would put a plugin's code in a
// process that has no document.
//
// A rail row's `onClick` cannot cross the process boundary, so it is stored beside the row and
// invoked when the renderer reports the click. That is the same round trip the rest of the
// window's IPC does, and it keeps a plugin's function in the only process that can run it.
const guiRegistry = {
  railActions: new Map(),      // id -> { spec, onClick }
  messageActions: new Map(),   // id -> { spec, onClick }
  paletteCommands: new Map(),  // name -> spec
  settingsPanels: new Map(),   // id -> spec
};

/** Load the plugin directory with the window declared as the surface. Never throws. */
async function loadPluginsForWindow() {
  try {
    const bootUrl = pathToFileURL(path.join(hncodeRoot(), 'src', 'bootstrap.js')).href;
    const boot = await import(bootUrl);
    const result = await boot.bootstrap({ surface: 'gui' });
    rendererLog('[plugins] loaded ' + ((result && result.loaded && result.loaded.length) || 0) + ' from ' + (result && result.pluginDir));
    // THE HOST IS WHAT MAKES api.gui WORK. Set after the load, because plugin.js reads `_host`
    // lazily on each call rather than capturing it, so a plugin that registers during install()
    // still reaches this object.
    const pluginUrl = pathToFileURL(path.join(hncodeRoot(), 'src', 'plugin.js')).href;
    const plugin = await import(pluginUrl);
    plugin.setPluginHost({
      registerRailAction(spec) {
        if (!spec || !spec.id) throw new Error('registerRailAction: spec needs an `id`');
        guiRegistry.railActions.set(spec.id, { spec, onClick: spec.onClick });
        return () => guiRegistry.railActions.delete(spec.id);
      },
      removeRailAction(id) { guiRegistry.railActions.delete(id); },
      registerMessageAction(spec) {
        if (!spec || !spec.id) throw new Error('registerMessageAction: spec needs an `id`');
        guiRegistry.messageActions.set(spec.id, { spec, onClick: spec.onClick });
        return () => guiRegistry.messageActions.delete(spec.id);
      },
      registerPaletteCommand(spec) {
        if (!spec || !spec.name) throw new Error('registerPaletteCommand: spec needs a `name`');
        guiRegistry.paletteCommands.set(spec.name, spec);
        return () => guiRegistry.paletteCommands.delete(spec.name);
      },
      registerSettingsPanel(spec) {
        if (!spec || !spec.id) throw new Error('registerSettingsPanel: spec needs an `id`');
        guiRegistry.settingsPanels.set(spec.id, spec);
        return () => guiRegistry.settingsPanels.delete(spec.id);
      },
      notify(text, level) {
        mainWindow?.webContents.send('plugin-notice', { text: String(text), level: level || 'info' });
      },
      repaint() { mainWindow?.webContents.send('plugin-repaint'); },
    });

    // DRAIN WHAT THE LOADER COLLECTED.
    //
    // `notice()` in plugin.js does not print anything: it queues a line and the front end is expected to take
    // it. The terminal drains the queue after loading; this window never did, so a plugin that failed to load,
    // or a file with no `install`, reported the reason into a queue nobody read — the file was on disk, nothing
    // appeared in the UI, and there was no way to tell a broken plugin from an ignored one.
    const notices = plugin.takePluginNotices && plugin.takePluginNotices();
    for (const n of notices || []) {
      rendererLog('[plugins] ' + n.level + ': ' + n.text);
      mainWindow?.webContents.send('plugin-notice', { text: n.text, level: n.level });
    }
  } catch (e) {
    // A BROKEN PLUGIN MUST NOT STOP THE WINDOW FROM OPENING, exactly as in the terminal.
    rendererLog('[plugins] load failed: ' + ((e && e.message) || e));
  }
}

// What the renderer draws. Functions stay behind: `onClick` is reported back by id, so nothing
// but serialisable data crosses.
ipcMain.handle('plugins:gui', () => ({
  rail: [...guiRegistry.railActions.values()].map(({ spec }) => ({
    id: spec.id, label: spec.label || spec.id, icon: spec.icon || '',
  })),
  message: [...guiRegistry.messageActions.values()].map(({ spec }) => ({
    id: spec.id, label: spec.label || spec.id,
  })),
  palette: [...guiRegistry.paletteCommands.values()].map((spec) => ({
    name: spec.name, description: spec.description || '',
  })),
  settings: [...guiRegistry.settingsPanels.values()].map((spec) => ({
    id: spec.id, title: spec.title || spec.id,
  })),
}));

// A rail row was clicked. The plugin's own function runs HERE, in the process that owns it.
ipcMain.handle('plugins:railClick', async (_e, id) => {
  const hit = guiRegistry.railActions.get(String(id || ''));
  if (!hit || typeof hit.onClick !== 'function') return { ok: false };
  try { await hit.onClick(); return { ok: true }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

ipcMain.handle('plugins:paletteRun', async (_e, name, arg) => {
  const spec = guiRegistry.paletteCommands.get(String(name || ''));
  if (!spec || typeof spec.run !== 'function') return { ok: false };
  try { await spec.run(String(arg || '')); return { ok: true }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// ---- the plugins and skills pages ----------------------------------------------
//
// THE CLI OWNS BOTH LISTS. It already knows which plugins are loaded, which are on disk, and what
// the repository offers — and the terminal's `/plugins` and `/skills` are the browsers built on
// that. Reading them through the same modules is what keeps the window from growing a second
// opinion about what is installed.

/** The module the CLI uses, imported here rather than reimplemented. */
async function srcModule(name) {
  const url = pathToFileURL(path.join(hncodeRoot(), 'src', name)).href;
  return import(url);
}

// THE LOCAL HALF. A directory listing and the running set: no network, so the page is usable
// the moment it opens. It is a separate call from the remote one because the repository is a
// GitHub round trip, and one slow or failed fetch must not hold the list of what is already
// installed hostage — the page used to stay empty until the fetch came back, and stayed empty
// for good when it did not.
ipcMain.handle('registry:local', async (_e, kind) => {
  try {
    const remote = await srcModule('remote.js');
    const out = { local: [], loaded: [] };
    if (kind === 'skills') {
      const skills = await srcModule('skills.js');
      out.local = skills.listSkills().map((s) => ({
        name: s.name, description: s.description || '', path: s.path || '',
      }));
    } else {
      out.local = remote.listLocalPlugins();
      // WHICH ONES ARE ACTUALLY RUNNING. A folder on disk and a loaded plugin are different
      // states: the first needs a reload to take effect, and that is the one thing a list of
      // files cannot tell you.
      try {
        const plugin = await srcModule('plugin.js');
        out.loaded = plugin.loadedPluginList().map((p) => p.name);
      } catch { out.loaded = []; }
    }
    return out;
  } catch (e) { return { local: [], loaded: [], error: String((e && e.message) || e) }; }
});

// THE REMOTE HALF. A GitHub fetch, and the ONLY thing here that can fail slowly.
ipcMain.handle('registry:remote', async (_e, kind) => {
  try {
    const remote = await srcModule('remote.js');
    const out = { remote: [], remoteError: '' };
    // THE REMOTE LIST IS `{ ok, items }`, not an array. Reading it as an array produced an empty
    // tab with no error anywhere, which is why the repository looked like it had nothing in it.
    const listed = kind === 'skills'
      ? await remote.listRemoteSkillsDetailed()
      : await remote.listRemotePlugins();
    if (listed && listed.ok) {
      out.remote = (listed.items || []).map((it) => ({
        name: it.name, description: it.description || '', path: it.path || '',
      }));
    } else {
      out.remote = [];
      out.remoteError = (listed && listed.error) || 'the repository could not be read';
    }
    return out;
  } catch (e) { return { remote: [], remoteError: String((e && e.message) || e) }; }
});

ipcMain.handle('registry:install', async (_e, kind, name) => {
  try {
    const remote = await srcModule('remote.js');
    // OVERWRITE IS THE DEFAULT, and the answer has to say which happened. The installer returns
    // `replaced` for a package that was already there; without it a fresh install and an update
    // look identical, and "Install" on something already installed reads as if nothing changed.
    const res = kind === 'skills'
      ? await remote.installRemoteSkill(String(name))
      : await remote.installRemotePlugin(String(name));
    if (!res || res.ok === false) {
      return { ok: false, error: (res && res.error) || 'install failed' };
    }
    return { ok: true, name: res.name, replaced: !!res.replaced, path: res.path || '' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

ipcMain.handle('registry:remove', async (_e, kind, name) => {
  try {
    const remote = await srcModule('remote.js');
    const ok = kind === 'skills' ? remote.removeLocalSkill(String(name)) : remote.removeLocalPlugin(String(name));
    return { ok: !!ok };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

/**
 * A skill file from this machine: pick one, or take the paths a drop handed over.
 *
 * THE SAME `importSkill` THE TERMINAL'S `/import-skill` USES. It already resolves the name from the
 * front matter, refuses a path-shaped name, and reports whether it replaced something — so a skill
 * installed here and one installed from the TUI land in the same place with the same rules.
 *
 * SEVERAL AT ONCE, because a drop can carry a folder's worth. Each result is reported separately:
 * one unreadable file must not hide the four that worked.
 */
ipcMain.handle('registry:pick-skill', async () => {
  if (!mainWindow) return { ok: false, error: 'no window' };
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    title: i18nValue('dialog.skill') || 'Choose a SKILL.md',
    filters: [{ name: 'Skill', extensions: ['md'] }],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  return installSkillFiles(res.filePaths);
});

ipcMain.handle('registry:import-skill', async (_e, paths) => {
  const list = Array.isArray(paths) ? paths : (paths ? [paths] : []);
  if (!list.length) return { ok: false, error: 'no file' };
  return installSkillFiles(list);
});

function installSkillFiles(paths) {
  return (async () => {
    const skills = await srcModule('skills.js');
    const done = [];
    const failed = [];
    for (const p of paths) {
      const res = skills.importSkill(String(p));
      if (res && res.ok) done.push({ name: res.name, path: res.path, replaced: !!res.replaced });
      else failed.push({ file: String(p), error: (res && res.error) || 'import failed' });
    }
    return { ok: done.length > 0, installed: done, failed };
  })().catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
}

// RELOADING PLUGINS MEANS RELOADING THIS PROCESS'S COPY, so it goes through the same bootstrap
// the window used at startup. A window that only reloads the list would report success over code
// that is still the old version.
ipcMain.handle('registry:reload', async () => {
  try {
    const plugin = await srcModule('plugin.js');
    await plugin.unloadPlugins();
    const boot = await srcModule('bootstrap.js');
    boot.markPluginsLoaded && boot.markPluginsLoaded();
    const res = await boot.bootstrap({ surface: 'gui' });
    return { ok: true, loaded: (res && res.loaded) || [] };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});




// THE TASKBAR GROUPS BY THIS ID, and without it Windows shows the Electron icon.
//
// A shortcut pins an application to the taskbar by AppUserModelID; the window's own icon is used only when
// the process has one that matches the shortcut's. Unset, the id falls back to the executable path, the
// running window does not match the shortcut that launched it, and the button shows Electron's atom instead
// of this app's mark. The value must equal the `appId` in package.json, or the installed shortcut and the
// running process disagree again.
app.setAppUserModelId('com.hncode.gui');

/**
 * Put a `hncode-gui` command on the PATH, on the platforms whose installers cannot do it.
 *
 * WINDOWS IS NOT THIS FUNCTION'S BUSINESS. Its NSIS installer writes the shim and the registry entry at
 * install time (`build/installer.nsh`), which is the one point where a Windows installer can still touch
 * the system.
 *
 * macOS and Linux have no equivalent hook: electron-builder's `afterPack` runs on the BUILD machine, not
 * the user's, and an AppImage has no install step at all. The first launch is the only moment this process
 * runs on the user's own machine, so it is where the command is created — once, and only when running from
 * a package.
 *
 * Nothing here is fatal. A PATH the user cannot write to, a read-only home, a shell that is not there:
 * every failure leaves the window working and only costs the convenience.
 */
function installLaunchCommand() {
  if (!app.isPackaged) return;                 // a dev run has no stable path to point at
  if (process.platform === 'win32') return;    // the installer already did it

  // ON LINUX, ONLY THE AppImage ITSELF CAN BE POINTED AT.
  //
  // The runtime sets `$APPIMAGE` when a user launches the file directly, and that is the one path that
  // outlives the process. Launched any other way — through this very command on a later run, or from a
  // file manager that copies rather than runs — the variable is absent and `process.execPath` names a
  // mount point that is deleted on exit. Writing that would leave a command that works once.
  if (process.platform === 'linux' && !process.env.APPIMAGE) {
    rendererLog('[launch] no $APPIMAGE; the command is written when the AppImage runs directly');
    return;
  }

  try {
    const home = os.homedir();
    const binDir = path.join(home, '.local', 'bin');
    const target = path.join(binDir, 'hncode-gui');

    // WHAT THE COMMAND RUNS.
    //
    // THE MAC PATH IS THE BUNDLE'S PARENT, not a guess from the command's own location: `~/.local/bin` is
    // nowhere near `/Applications`, and deriving it produced a path that never resolved.
    //
    // LINUX RESOLVES AT RUN TIME, not at write time. An AppImage mounts itself at a fresh `/tmp/.mount_…`
    // on every launch and deletes it on exit, so neither `process.execPath` nor a captured `$APPIMAGE`
    // stays true once the user moves the file. The launcher asks `$APPIMAGE` first because that is exact
    // while it is set, and falls back to the one place an AppImage puts itself when asked to install:
    // `~/Applications`.
    const body = process.platform === 'darwin'
      ? [
        '#!/bin/sh',
        '# Starts HNCode. Written on first launch; delete it to remove the command.',
        'exec open -a "/Applications/HNCode.app" --args "$@"',
        '',
      ].join('\n')
      : [
        '#!/bin/sh',
        '# Starts HNCode. Written on first launch; delete it to remove the command.',
        'if [ -n "$APPIMAGE" ] && [ -x "$APPIMAGE" ]; then exec "$APPIMAGE" "$@"; fi',
        'for f in "$HOME/Applications/HNCode.AppImage" /opt/HNCode.AppImage; do',
        '  [ -x "$f" ] && exec "$f" "$@"',
        'done',
        'echo "hncode-gui: cannot find the AppImage. Move it to ~/Applications/HNCode.AppImage." >&2',
        'exit 1',
        '',
      ].join('\n');

    // A LATER LAUNCH MAY POINT AT A NEWER INSTALL, so the file is rewritten rather than kept. Skipping
    // the write is how a command ends up starting a version the user has already replaced.
    fs.mkdirSync(binDir, { recursive: true });
    const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    if (existing !== body) {
      fs.writeFileSync(target, body, { mode: 0o755 });
      rendererLog('[launch] wrote ' + target);
    }

    // AND TELL THE SHELLS. Skipped when the line is already there, so a second launch does not append it
    // again. `.profile` is what a login shell reads on both platforms; the other two cover a terminal
    // started some other way.
    const line = 'export PATH="$HOME/.local/bin:$PATH"';
    for (const name of ['.profile', '.bashrc', '.zshrc']) {
      const file = path.join(home, name);
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { /* not there: do not create it */ }
      if (!text || text.includes(line)) continue;
      fs.appendFileSync(file, `\n# Added by HNCode\n${line}\n`, 'utf8');
      rendererLog('[launch] added ~/.local/bin to ' + name);
    }
  } catch (e) {
    rendererLog('[launch] could not install the command: ' + ((e && e.message) || e));
  }
}

/**
 * The `hncode://` link a peer can send.
 *
 * TWO JOBS, AND BOTH HAVE TO HAPPEN BEFORE THE WINDOW EXISTS. The scheme has to be registered with the OS while
 * this process is not yet running as a server for anything else, and a link that arrives must reach THIS window
 * rather than start a second copy of the app — which is what a scheme handler does by default. The single
 * instance lock is what makes the second half true, and it has to be taken before `requestSingleInstanceLock`
 * can deliver anything.
 */
const PROTOCOL = 'hncode';

/** What a link carries, or null when it carries something else. */
function parseCollabUrl(raw) {
  const text = String(raw || '');
  const at = text.indexOf(`${PROTOCOL}://`);
  if (at < 0) return null;
  try {
    // `new URL` handles the shape a browser produces, including the trailing slash it sometimes adds.
    const u = new URL(text.slice(at));
    // A NON-SPECIAL SCHEME PARSES ITS AUTHORITY AS THE PATH: `hncode://join?x` gives hostname '' and
    // pathname '/join'. Checking only `hostname` rejected every link this application produces.
    const where = (u.hostname || u.pathname.replace(/^\/+/, '').split('?')[0]).toLowerCase();
    if (where !== 'join') return null;
    const get = (k) => u.searchParams.get(k) || '';
    const payload = get('invite') || u.searchParams.get('data') || '';
    if (payload) {
      // THE WHOLE INVITATION, base64url, because it can be long and a link that breaks across lines is one
      // nobody can send.
      const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      return JSON.parse(json);
    }
    // The short form, one field at a time. Enough for a LAN join; a certificate needs the packed form.
    const port = Number(get('port'));
    const token = get('token');
    if (!port || !token) return null;
    return { host: get('host') || '127.0.0.1', port, token, certPem: get('cert') || '' };
  } catch {
    return null;
  }
}

/** Hand a link to the window, or hold it until there is one. */
let pendingLink = null;
function deliverLink(raw) {
  const invite = parseCollabUrl(raw);
  if (!invite) return;
  if (!mainWindow) { pendingLink = invite; return; }
  mainWindow.webContents.send('collab:invite', invite);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

// A SECOND LAUNCH IS A LINK, NOT A WINDOW. Without the lock, clicking `hncode://…` starts another copy that has
// no idea what the running one is doing — and the conversation the link points at is in the first one.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    // The URL arrives as an argument of the second process, on every platform.
    const link = (argv || []).find((a) => String(a).startsWith(`${PROTOCOL}://`));
    if (link) deliverLink(link);
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });
  // macOS delivers it as an event and never as an argument.
  app.on('open-url', (e, url) => { e.preventDefault(); deliverLink(url); });
}

/** The command the OS currently runs for this scheme, or '' when it has none. */
function registeredProtocolCommand() {
  if (process.platform !== 'win32') return '';
  try {
    const { execFileSync } = require('node:child_process');
    // `reg query` writes to stdout in the console code page; the value is an ASCII path, so a latin1 read is
    // enough and a decode failure cannot lose it.
    const out = execFileSync('reg', ['query', `HKCU\\Software\\Classes\\${PROTOCOL}\\shell\\open\\command`, '/ve'], {
      encoding: 'latin1',
      windowsHide: true,
    });
    const m = /REG_SZ\s+(\S[\s\S]*)/.exec(out);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

/**
 * Make sure this machine opens `hncode://` links with this window.
 *
 * ASK THE OPERATING SYSTEM, DO NOT ASSUME. `setAsDefaultProtocolClient` returns whether it wrote the
 * registration, but calling it unconditionally on every launch also re-writes it every launch — and a user who
 * deliberately pointed the scheme at this install's own executable gets it replaced by whatever this build
 * resolves to. The check reads what the system actually has.
 */
function ensureProtocol() {
  // A DEVELOPMENT RUN REGISTERS TOO, at the electron binary. The old guard skipped it so the registry would not
  // hold a path to a program that only exists inside a checkout — but a reader who runs from a checkout cannot
  // open their own links, which is worse than a registry entry that stops working if the checkout moves.
  try {
    const have = registeredProtocolCommand();
    // WHAT THIS INSTALL WOULD REGISTER.
    //
    // A PACKAGED APP is its own executable and `%1` is where the URL lands. A DEVELOPMENT RUN points at the
    // electron binary, which loads an app DIRECTORY before anything else — without naming `.` the whole link
    // became the app path and Electron tried to open `hncode://…?invite=…` as a folder. The registration is
    // spelled the way the registry stores it, because the comparison reads back what is already there.
    const want = app.isPackaged
      ? `"${process.execPath}" "%1"`
      : `"${process.execPath}" . "%1"`;
    // ALREADY CORRECT NEEDS NOTHING, and so does a REGISTRATION THAT STILL WORKS for a DIFFERENT install. The
    // equality check comes first: this build's own spelling changing is exactly what should trigger a rewrite,
    // and an exe-exists check alone would keep a stale command that can no longer open a link.
    if (have === want) return;
    if (have && fs.existsSync(extractExePath(have))) return;
    // `setAsDefaultProtocolClient` writes the executable and any extra arguments. A development run needs `.` so
    // Electron loads THIS directory before it reads the link.
    const ok = app.isPackaged
      ? app.setAsDefaultProtocolClient(PROTOCOL)
      : app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, ['.']);
    rendererLog('[link] registered ' + PROTOCOL + ':// = ' + ok + ' (was ' + (have || 'none') + ')');
  } catch (e) {
    rendererLog('[link] ' + e.message);
  }
}

/** The executable inside a registration's command line, for the existence check. */
function extractExePath(command) {
  const m = /^"([^"]+)"/.exec(String(command || ''));
  if (m) return m[1];
  return String(command || '').split(' ')[0];
}

app.whenReady().then(async () => {
  ensureProtocol();
  // A LINK THAT STARTED THIS PROCESS. It is in argv, and there is no window yet to give it to, so it waits.
  {
    const link = (process.argv || []).find((a) => String(a).startsWith(`${PROTOCOL}://`));
    if (link) deliverLink(link);
  }
  // THE CONFIG PARSER IS AN ES MODULE and this process is CJS on Node 16, where `require()` of
  // one does not exist. It is loaded here, once, before the window can ask for the model list;
  // a copy in this directory is what drifted from the CLI in the first place.
  installFetchShim();
  configRead.setTomlModule(await import(pathToFileURL(path.join(hncodeRoot(), "src", "toml.js")).href));
  sweepPromptFiles();
  loadLang();
  // PLUGINS LOAD IN THIS PROCESS, declared as the window surface. Their install() runs here — the
  // same code the terminal runs — and anything they register for the window is collected by
  // `guiRegistry` below, which the renderer asks for once it is up. A plugin that touches only
  // `api.both` installs identically on both surfaces, which is the point of the split.
  await loadPluginsForWindow();
  createWindow();
  // A LINK THAT ARRIVED WHILE THE WINDOW WAS BEING BUILT.
  if (pendingLink && mainWindow) {
    const held = pendingLink;
    pendingLink = null;
    mainWindow.webContents.once('did-finish-load', () => {
      mainWindow.webContents.send('collab:invite', held);
    });
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  startAutoUpdate();
  installLaunchCommand();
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

/**
 * Stop the resident server, and wait for it to go.
 *
 * A GRACEFUL STOP FIRST, A KILL AS THE FLOOR. The server is running turns; taking it down with
 * a kill mid-turn is exactly the failure the resident process exists to avoid — the turn is lost
 * and the session file may be half written. So it is asked to stop, given a moment, and only
 * then killed if it is still there.
 */
function stopResident() {
  const proc = resident.proc;
  if (!proc) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resident.proc = null;
      resident.ready = false;
      resident.socket = null;
      resolve();
    };
    proc.once('exit', done);
    // Close the connection first: the server's loop ends when its last client goes, which is a
    // cleaner stop than a signal.
    try { if (resident.socket) resident.socket.end(); } catch { /* gone */ }
    try { if (resident.socket) resident.socket.destroy(); } catch { /* gone */ }
    resident.socket = null;
    // A server with no clients exits on its own; this is only for one that does not.
    setTimeout(() => {
      try { proc.kill(); } catch { /* already gone */ }
      setTimeout(done, 600);
    }, 1500);
  });
}

// A QUIT THAT DOES NOT GO THROUGH window-all-closed — a menu Quit, an OS shutdown, an updater
// restart — left every turn's process tree alive: the child keeps running, holding the session
// file, and the next start finds it locked. `before-quit` fires on all of them.
app.on('before-quit', (e) => {
  for (const id of [...running.keys()]) stopTurn(id, false);
  // ANY SERVER ON THIS MACHINE, not just one this process spawned. A window that attaches to an
  // already-listening server has `resident.proc === null`, and testing only that left the old
  // process alive across every restart — running the code it loaded when it started.
  const owned = !!resident.proc;
  const other = owned ? 0 : residentPid();
  if (!owned && !other) return;
  // THE QUIT IS HELD UNTIL THE SERVER IS DOWN. A turn's last write happens as the server stops;
  // quitting underneath it is what loses a conversation someone just watched finish.
  e.preventDefault();
  if (resident.stopping) return;
  resident.stopping = true;
  void stopResident().then(() => {
    // ONE THIS WINDOW DID NOT START IS KILLED BY PID: it has no `exit` event here to wait for.
    if (!owned) { try { process.kill(other); } catch { /* already gone */ } }
    app.exit(0);
  });
});
// The last resort: an uncaught throw still has to take its children with it. `spawn` cannot be
// used here — the event loop has stopped — so this is the synchronous form, and it is the plain
// kill rather than taskkill: the tree walk needs a process that is still running.
process.on('exit', () => {
  for (const id of [...running.keys()]) {
    const rec = running.get(id);
    try { if (rec && rec.child) rec.child.kill(); } catch { /* going down anyway */ }
  }
  try { if (resident.socket) resident.socket.destroy(); } catch { /* gone */ }
  try { if (resident.proc) resident.proc.kill(); } catch { /* gone */ }
});

// ---- IPC ---------------------------------------------------------------------

/**
 * Watch the session store, and tell the window when it changed on disk.
 *
 * THE TERMINAL WRITES THE SAME FILES THIS WINDOW READS. A conversation started with `hncode` in a
 * terminal is a record in this directory, saved every couple of seconds while a turn runs — but
 * nothing looked at the directory, so the rail only refreshed when this window did something of its
 * own. Watching it is the whole mechanism: no child process, no pipe to parse, no second protocol.
 *
 * DEBOUNCED, because one save is several events (write, rename) and a turn saves repeatedly. A
 * repaint per event would rebuild the rail dozens of times for one turn.
 */
let storeWatcher = null;
let storeTimer = null;
function watchSessionStore() {
  if (storeWatcher) return;
  const dir = sessionsDir();
  try {
    storeWatcher = fs.watch(dir, { persistent: false }, (_event, name) => {
      // ONLY SESSION RECORDS. The directory also holds history files and temp files from the
      // atomic write, and a repaint for those is a repaint with nothing new in it.
      if (name && !String(name).endsWith('.json')) return;
      if (storeTimer) clearTimeout(storeTimer);
      storeTimer = setTimeout(() => {
        storeTimer = null;
        try { mainWindow?.webContents.send('sessions:changed'); } catch { /* window gone */ }
      }, 400);
    });
    storeWatcher.on('error', (e) => {
      rendererLog('[watch] ' + ((e && e.message) || e));
      try { storeWatcher.close(); } catch { /* gone */ }
      storeWatcher = null;
    });
  } catch (e) {
    // A MISSING DIRECTORY IS NORMAL ON A FRESH INSTALL, and watching is an optimisation: the
    // window still refreshes on its own actions.
    rendererLog('[watch] could not watch the store: ' + ((e && e.message) || e));
  }
}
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
// NOTHING TO OPEN. The metadata head carries `archivedAt` once a session is archived, and the rail's
    // default view is the UN-archived ones — the same view `listSessions` returns by default. An archived
    // conversation stays openable by id and comes back through its own menu action.
    const usable = items.filter((s) => s && s.id && (s.hasMessages !== false) && !s.archived);
    return usable.map((s) => ({
      // The CLI metadata has no preview; the title is the closest thing to one.
      // `archived` rides so the renderer's context menu can offer the right verb for a row it
      // reaches through the archive view.
      archived: false,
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
/**
 * The ARCHIVED sessions, for the rail's archive view.
 *
 * SAME SHAPE AS `sessions:list`. The renderer's rows and menu are identical in both views — the
 * only difference is which side of the flag the list came from — so this returns the same fields
 * with `archived: true`, and `setArchived(id, false)` is all restore needs.
 */
ipcMain.handle('sessions:listArchived', async () => {
  try {
    const sess = await loadHncodeSession();
    const items = sess.listSessions({ archived: true });
    return (Array.isArray(items) ? items : [])
      .filter((s) => s && s.id && (s.hasMessages !== false))
      .map((s) => ({
        archived: true,
        preview: s.title || '',
        id: s.id,
        title: s.title || '',
        workspace: s.workspace || '',
        model: s.model || '',
        updatedAt: s.updatedAt || s.createdAt || 0,
        createdAt: s.createdAt || 0,
        turns: s.rounds || 0,
        hasMessages: s.hasMessages !== false,
      }));
  } catch { return []; }
});
ipcMain.handle('sessions:messages', (_e, id, limit, before) => sessionMessages(id, limit, before));
ipcMain.handle('sessions:delete', (_e, id) => deleteSession(id));

/**
 * The git branch of ONE folder, for the rail's meta line.
 *
 * THE MAIN PROCESS OWNS THE SPAWN: the renderer has no child_process, and the rail caches per
 * workspace, so this runs at most once a minute per folder. A folder without git, or without a
 * repo, answers '' — which the row simply does not show.
 */
ipcMain.handle('git:branch', (_e, cwd) => {
  const ws = String(cwd || '');
  if (!ws) return '';
  try {
    const r = require('node:child_process').execFileSync(
      'git', ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd: ws, timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return String(r || '').trim();
  } catch { return ''; }
});

/**
 * The +N/-N of the current branch against ITS UPSTREAM — the codex
 * branch_summary.rs GitBranchDiffStats, adapted to sync exec.
 *
 * THE COMPARISON BASE IS THE BRANCH'S OWN UPSTREAM (@{u} → origin/dev), not a "default
 * branch". For a repo checked out on `dev` while origin/HEAD still points at `main`, comparing
 * against main counted the WHOLE dev history — +222k lines where the meaningful answer was
 * "how far ahead of where I push to am I", which is what @{u} is. The remote-tracking defaults
 * stay as the fallback for a branch with no upstream set.
 *
 * THE RANGE IS THE MERGE BASE: `diff --numstat <base>..HEAD` counts what THIS branch changed.
 * Committed changes only — the dirty worktree is being worked on right now, not a fact about
 * the branch. No upstream, no git, no repo → null, and the row simply shows less.
 */
ipcMain.handle('git:branchStats', (_e, cwd) => {
  const ws = String(cwd || '');
  if (!ws) return null;
  const run = (args) => {
    try {
      return String(require('node:child_process').execFileSync(
        'git', args, { cwd: ws, timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] },
      ) || '').trim();
    } catch { return ''; }
  };
  // THE UPSTREAM FIRST. Fallbacks cover a branch with none set.
  const candidates = [
    run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    'origin/main', 'origin/master', 'main', 'master',
  ].filter(Boolean);
  let base = '';
  for (const ref of candidates) {
    if (!ref) continue;
    const mb = run(['merge-base', 'HEAD', ref]);
    if (mb) { base = mb; break; }
  }
  if (!base) return null;
  const numstat = run(['diff', '--numstat', `${base}..HEAD`]);
  if (!numstat) return null;
  let add = 0;
  let del = 0;
  for (const line of numstat.split('\n')) {
    const cols = line.split('\t');
    if (cols.length < 3) continue;
    add += Number(cols[0]) || 0;
    del += Number(cols[1]) || 0;
  }
  if (!add && !del) return null;
  return { add, del };
});
ipcMain.handle('sessions:rename', async (_e, id, title) => renameSession(id, title));
/**
 * Archive or restore a session.
 *
 * THE CLI'S OWN OPERATION, run in this process because the main process is the one that owns the store
 * path: `setArchived` edits the file in place and leaves everything else alone, so a conversation the
 * reader archived is exactly the conversation they get back on restore.
 */
ipcMain.handle('sessions:setArchived', async (_e, id, archived) => {
  if (!id) return false;
  const sess = await loadHncodeSession();
  try { return sess.setArchived(String(id), !!archived); }
  catch { return false; }
});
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
ipcMain.handle('turn:goal', async (_e, sessionId, patch) => {
  if (!sessionId || !patch) return false;
  // A CHILD PROCESS HOLDS ITS OWN COPY during a turn started the old way.
  const sent = writeToChild(sessionId, { type: 'goal', ...patch });
  // AND THE RESIDENT SERVER HOLDS ONE for a session it has open — which is every session the desktop runs now.
  // `writeToChild` was the whole of this handler, so a goal change during a resident turn was written to the FILE
  // only, and the next save from the server put its remembered value back.
  try {
    // And the goal belongs to a conversation too — the same reason the other two name it.
    await openResident(sessionId);
    await residentRequest('set_goal', {
      goal: typeof patch.goal === 'string' ? patch.goal : undefined,
      paused: typeof patch.paused === 'boolean' ? patch.paused : undefined,
      owner: typeof patch.owner === 'string' ? patch.owner : undefined,
    }, 8000);
  } catch { /* no resident session: the child and the file are the whole story */ }
  return sent;
});

/**
 * A slash command, run by the server's own command runner.
 *
 * THE TERMINAL IMPLEMENTS THESE, and the server calls that implementation — so `/init` sends the prompt the
 * terminal would send and `/version` prints the string it prints. Re-implementing them in the window would mean
 * two copies of every command that drift the first time either one changes.
 *
 * A JOINED WINDOW ASKS THE HOST, as it does for a prompt: the command runs where the conversation lives.
 */
ipcMain.handle('turn:dispatch', async (_e, sessionId, cmd, arg) => {
  const name = String(cmd || '').replace(/^\/+/, '').trim();
  if (!name) return false;
  if (peerConn) {
    const r = await collabForward('dispatch', { cmd: name, arg: String(arg || '') }).catch(() => null);
    return !!(r && r.ok);
  }
  try {
    // THE SESSION MUST BE THE ONE THE COMMAND MEANS. `residentRequest` reaches whichever conversation the server
    // has bound, so a command sent without opening first would run against the last one the reader looked at.
    if (sessionId) await openResident(sessionId);
    await residentRequest('dispatch', { cmd: name, arg: String(arg || '') }, 15_000);
    return true;
  } catch (e) {
    rendererLog('[dispatch] ' + ((e && e.message) || e));
    return false;
  }
});

/**
 * `/search` — a project-wide grep whose hits the window lists.
 *
 * THE TERMINAL'S OWN GREP TOOL, imported rather than re-implemented: it already honours the ignore files, the
 * workspace boundary and the output cap, and a second search would answer a different question than the agent's
 * own tool does.
 */
ipcMain.handle('search:grep', async (_e, root, query) => {
  const pattern = String(query || '').trim();
  if (!root || !pattern) return [];
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'tools', 'index.js')).href;
    const { getTool } = await import(url);
    const tool = getTool('Grep');
    if (!tool) return [];
    const out = await tool.execute(
      { pattern, path: '.', output_mode: 'content', '-n': true, head_limit: 200 },
      { cwd: root, workspace: root, allowExternal: false, signal: { aborted: false } },
    );
    const text = typeof out === 'string' ? out : '';
    return text.split('\n')
      .filter((l) => l && !/^\[?error/i.test(l) && !/^\(no matches\)/i.test(l))
      .slice(0, 200)
      .map((line) => {
        // A DRIVE COLON IS PART OF THE PATH on Windows (`D:\a\b.js:12:x`), so the split anchors on `:<digits>:`.
        const m = /^(.*?):(\d+):(.*)$/.exec(line);
        if (!m) return { path: '', line: 0, text: line.slice(0, 200) };
        return { path: m[1], line: Number(m[2]), text: m[3].trim().slice(0, 200) };
      });
  } catch (e) {
    rendererLog('[search] ' + ((e && e.message) || e));
    return [];
  }
});

/**
 * `/files` — the workspace as a flat list of paths, for the window's own tree.
 *
 * The walker is the CLI's: the same one Grep and Glob use, so the browser cannot show a file the tools would refuse
 * to search. How deep a node is open is a view fact, so the tree itself is built in the renderer.
 */
ipcMain.handle('files:tree', async (_e, root, query) => {
  if (!root) return [];
  return cachedMention(root, query);
});

ipcMain.handle('turn:askAnswer', async (_e, sessionId, op, target, payload) => {
  const name = op === 'editor_save' ? 'editor_save' : op === 'form_save' ? 'form_save' : 'pick';
  const body = payload && typeof payload === 'object' ? payload : {};
  if (peerConn) {
    const r = await collabForward(name, { target: String(target || ''), ...body }).catch(() => null);
    return !!(r && r.ok && r.result);
  }
  try {
    if (sessionId) await openResident(sessionId);
    return await residentRequest(name, { target: String(target || ''), ...body }, 10_000);
  } catch (e) {
    rendererLog('[ask] ' + ((e && e.message) || e));
    return false;
  }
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
  const ok = patchSessionFields(id, patch);
  // AND TELL THE SERVER, which keeps its own copy of the record. The file is what a NEW session reads; a running
  // turn reads `live.record`, so writing only the file meant the next turn put its remembered value back and the
  // toggle in the window undid itself a few seconds later.
  //
  // THE REQUEST LANDS ON THE SESSION THE SERVER HAS OPEN, which is the one the window is showing — the same one
  // whose file was just patched. Sending the id would be ignored by the protocol, and opening a different session
  // to set a flag would move the resident conversation as a side effect.
  try { await residentRequest('set_flag', { flag, value: !!value }, 8000); }
  catch { /* no server for this session: the file is the whole story */ }
  return ok;
});
// THE TURN RUNS ON THE RESIDENT SERVER, not in a process of its own.
//
// The old path spawned `hncode -p` per message; see the note above `resident`. The answer says
// which session the turn is running in, because a new conversation has no id until the server
// names it, and the window keys everything on that id.
ipcMain.handle('turn:start', async (_e, sessionId, text, opts) => {
  // A JOINED WINDOW SENDS THE PROMPT TO THE PEER. This is the whole of "take part": the turn runs on the
  // server that owns the conversation, and its events come back through `turn-event` like any other.
  if (peerConn) {
    const r = await collabForward('submit', { text: String(text || '') });
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'the peer refused' };
  }

  try {
    // THE MODE THE READER CHOSE. The server keeps it on the session, so the turn it runs applies
    // the same policy the chip advertises.
    const mode = opts && ['ask', 'yolo', 'auto'].includes(opts.permission) ? opts.permission : '';
    // THE WORKSPACE TOO. See `openResident`: it is what every tool resolves a path against.
    const workspace = opts && typeof opts.workspace === 'string' ? opts.workspace : '';
    return await residentTurn(sessionId, text, mode, workspace);
  } catch (e) {
    const why = String((e && e.message) || e);
    rendererLog('[turn] resident start failed: ' + why);
    mainWindow?.webContents.send('turn-error', { sessionId, error: why });
    return { ok: false, error: why };
  }
});
// A STOP IS A REQUEST, NOT A KILL. The old path took the whole process tree down, which could
// take a turn's save with it; the server interrupts its own agent first, exactly as the
// terminal's Esc does, and writes the session down before it answers.
ipcMain.handle('turn:stop', async (_e, sessionId) => {
  // STOPPING IS THE PEER'S TURN TO STOP. Sending it here would interrupt a session this window is not even
  // watching, while the turn the reader wants stopped kept running on the other machine.
  if (peerConn) {
    const r = await collabForward('interrupt', {});
    return !!(r && r.ok);
  }

  try {
    await openResident(sessionId);
    await residentRequest('interrupt', {}, 10_000);
    return true;
  } catch (e) {
    rendererLog('[turn] resident stop failed: ' + ((e && e.message) || e));
    return false;
  }
});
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
ipcMain.handle('turn:approve', async (_e, sessionId, id, approved) => {
  // AN APPROVAL BELONGS TO THE TURN THAT ASKED, and while joined that turn is the peer's.
  if (peerConn) {
    const r = await collabForward('approve', { target: String(id), approved: !!approved });
    return !!(r && r.ok);
  }
  // THE RESIDENT SERVER OWNS THE TURN IT STARTED, and its approvals are its own map.
  //
  // `answerApproval` writes to a child's stdin, which is the shape a per-turn `hncode` process uses. Under
  // the resident server there is no such child in this process: the turn runs inside the server, and the
  // only way to settle a prompt is the socket. Without this branch a denial went nowhere — the request
  // stayed pending in the server and the turn sat until its five-minute timer expired.
  if (resident.ready) {
    try {
      await residentRequest('approve', { target: String(id), approved: !!approved }, 10_000);
      return true;
    } catch (e) {
      rendererLog('[approve] resident refused: ' + ((e && e.message) || e));
    }
  }
  return answerApproval(sessionId, id, approved);
});
// A question asks for a map of answers, keyed by question text, exactly as the tool returns it.
ipcMain.handle('turn:answer', async (_e, sessionId, id, answers) => {
  // Same split as `turn:approve`, and the same reason: the pending question is in the peer's list of them.
  if (peerConn) {
    const r = await collabForward('answer', { target: String(id), answers: answers || {} });
    return !!(r && r.ok);
  }
  // The resident server keeps its own pending-question map.
  if (resident.ready) {
    try {
      await residentRequest('answer', { target: String(id), answers: answers || {} }, 10_000);
      return true;
    } catch (e) {
      rendererLog('[answer] resident refused: ' + ((e && e.message) || e));
    }
  }
  return writeToChild(sessionId, { id, answers: answers || {} });
});
// Steering injects a line into the turn that is already running.
ipcMain.handle('turn:steer', (_e, sessionId, text) => writeToChild(sessionId, { type: 'steer', text: String(text || '') }));
// Stdin to a foreground command. The CLI looks the process up on its agent's ctx and writes it,
// so the window does not need to know which child is running — only that a line was typed.
ipcMain.handle('turn:stdin', (_e, sessionId, text) => writeToChild(sessionId, { type: 'stdin', text: String(text || '') }));
// Move a foreground command to the background — the terminal's Ctrl+B. Registered further down, where the
// resident-server call it needs is in scope; the per-turn `writeToChild` shape has no child to write to when the
// turn runs inside the resident server, which is every turn this window starts.
// The composer's `!` escape runs through the same shell a terminal would use.
ipcMain.handle('shell:run', (_e, command, cwd) => runShell(command, cwd));

/**
 * Reveal ONE folder in the OS file manager.
 *
 * THE MAIN PROCESS OWNS THE SPAWN: the renderer has no shell, and the command differs per platform
 * (`explorer /select,` on Windows wants BACKSLASHES and no quotes around the argument).
 */
ipcMain.handle('shell:reveal', (_e, dir) => {
  const d = String(dir || '');
  if (!d || !path.isAbsolute(d)) return false;
  try {
    if (process.platform === 'win32') {
      spawn('explorer', [d], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [d], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [d], { detached: true, stdio: 'ignore' }).unref();
    }
    return true;
  } catch { return false; }
});

/**
 * Ctrl+G: hand the composer draft to the system editor, and take back what it saved.
 *
 * THE MAIN PROCESS OWNS THE SPAWN, because only it can run a console program and wait: an editor like
 * vim or notepad needs a real process lifecycle, and the renderer has no terminal to give one. A temp
 * file is the contract — the editor creates or fills it on save, which is the save signal itself.
 *
 * `editor` may be named by HNCODE_EDITOR / VISUAL / EDITOR; without any, a short list of common ones
 * is probed with `where`. A GUI editor (notepad) answers when its window closes, which IS the save;
 * a terminal editor runs to exit the same way.
 */
ipcMain.handle('editor:compose', async (_e, initial) => {
  const cp = require('node:child_process');
  const editor = String(process.env.HNCODE_EDITOR || process.env.VISUAL || process.env.EDITOR || '').trim();
  let chosen = editor;
  if (!chosen) {
    for (const name of ['notepad.exe', 'vim', 'nvim', 'vi']) {
      try {
        cp.execFileSync(process.platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore' });
        chosen = name;
        break;
      } catch { /* not on PATH; try the next */ }
    }
  }
  if (!chosen) return { ok: false, error: 'No editor found. Set HNCODE_EDITOR, VISUAL or EDITOR.' };
  const tmp = path.join(os.tmpdir(), `hncode-compose-${process.pid}-${Date.now().toString(36)}.md`);
  try { if (initial) fs.writeFileSync(tmp, String(initial), 'utf8'); } catch { /* start empty */ }
  try {
    await new Promise((resolve) => {
      const child = cp.spawn(chosen, [tmp], { stdio: 'ignore', shell: /\s/.test(chosen) });
      child.on('exit', resolve);
      child.on('error', () => resolve());
    });
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
  let text = '';
  try { text = fs.readFileSync(tmp, 'utf8'); } catch { /* never saved: the buffer stays as it was */ }
  try { fs.unlinkSync(tmp); } catch { /* best effort */ }
  return { ok: true, text };
});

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

// Which theme's palette the tokenizer is currently using. See `highlight:lines`.
let appliedHighlightTheme = '';

ipcMain.handle('highlight:lines', async (_e, lines, lang, theme) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'highlight.js')).href;
    const mod = await import(url);
    // THE CODE SURFACE IS DARK IN EVERY THEME, so the palette is the terminal's dark one — always.
    //
    // The window's own theme decides what the page looks like; code is a plane of its own, and it does not
    // follow. Applying the light palette put its deep cyan and dark orange on a dark block, which is the
    // same unreadable pairing in the other direction. One palette, one ground, in every theme.
    if (appliedHighlightTheme !== 'dark') {
      try {
        const colorsUrl = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'colors.js')).href;
        const colors = await import(colorsUrl);
        if (colors.setTheme('dark')) appliedHighlightTheme = 'dark';
      } catch { /* the default palette is already the dark one */ }
    }
    void theme;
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
  } catch { return []; }
});

// THE DIAGRAM IS DRAWN BY THE CLI'S OWN RENDERER, not by a second implementation here.
//
// `src/mermaid/` is a complete layout engine that turns a fence into box-drawing art, and the
// terminal has used it since long before this window existed. Adding mermaid.js to the window
// would be a second renderer with a different look for the same source — and the point of the two
// front ends is that they show the same thing.
//
// The renderer answers `{ plain, styled, width }`: `plain` is the art as text (what a copy button
// wants), `styled` is the same rows as runs carrying a ROLE that the renderer maps to theme
// colours. `null` means there is nothing to draw — an unsupported diagram type, or a source where
// no statement parsed — and the caller shows the source instead.
/**
 * A TeX formula, as an SVG document.
 *
 * THE CLI ALREADY TYPESETS TEX, and its SVG exporter draws every glyph as a path from the bundled STIX
 * Two Math outlines — no font references, nothing that depends on what the machine has installed. That is
 * the same output MathJax produces, and it is already in the repository: a second TeX engine in the
 * window would be a second set of rendering bugs for the same source.
 *
 * `null` means the formula is outside the supported subset; the caller shows the TeX instead, which is
 * what a half-drawn formula is not.
 */
ipcMain.handle('tex:render', async (_e, tex, opts) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'tex', 'svg.js')).href;
    const mod = await import(url);
    const px = Number(opts && opts.px) || 16;
    // COLOUR COMES FROM THE THEME. `currentColor` would work in an <svg> but not inside an <img>, and
    // the renderer puts this in the DOM as inline markup, so it is resolved here.
    const colour = String((opts && opts.colour) || 'currentColor');
    return mod.texToSvg(String(tex || ''), { px, colour });
  } catch (e) {
    rendererLog('[tex] ' + ((e && e.message) || e));
    return null;
  }
});

ipcMain.handle('mermaid:render', async (_e, source) => {
  try {
    const url = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'mermaid', 'index.js')).href;
    const mod = await import(url);
    const art = mod.render(String(source || ''));
    if (!art) return null;
    return { width: art.width, plain: art.plain, styled: art.styled, warnings: art.warnings || [] };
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

/**
 * Pick a Markdown file and hand back its text, for `/import-session`.
 *
 * THE CONTENT TRAVELS WITH THE MESSAGE, so the model needs no Read call to see it — which is the whole point of
 * importing rather than naming a path. Markdown only: the text is injected into the prompt, and a binary or
 * arbitrary file would spend the budget or corrupt the request.
 */
ipcMain.handle('session:pickMarkdown', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: i18nValue('dialog.importSession'),
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
  const file = res.filePaths[0];
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return { path: file, text: '', empty: true };
    return { path: file, name: path.basename(file), text };
  } catch (e) {
    rendererLog('[import-session] ' + ((e && e.message) || e));
    return null;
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
// THE USER HOME, for HOME-RELATIVE path display in the renderer (~/code/project). The rail's
// folderOf needs it; the renderer has no Node of its own.
ipcMain.handle('app:home', () => os.homedir());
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

// THE CLIPBOARD, THROUGH THE MAIN PROCESS.
//
// The renderer could have used `navigator.clipboard`, and did. That API is the DOM one, and the DOM
// one refuses to work unless the DOCUMENT has focus — so a copy button in a window that had lost
// focus failed with "Document is not focused", and the failure was swallowed into a quiet
// exclamation mark on the button. It read as a button that did nothing.
//
// Electron's own clipboard module has no such requirement, and it is the same clipboard the
// terminal's copy uses.
ipcMain.handle('clipboard:write', (_e, text) => {
  try {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  } catch { return false; }
});
ipcMain.handle('clipboard:read', () => {
  try { return clipboard.readText(); } catch { return ''; }
});

/**
 * Copy a reply as RICH TEXT: markdown in, HTML on the clipboard beside the plain text.
 *
 * WHY BOTHER. A reply pasted into Word, an email or a chat window reads as a wall of `**` and
 * backticks when it goes as plain text; the same reply pasted as HTML keeps its headings, its
 * bold, its code blocks and its links. Electron's `clipboard.write` takes both flavours at once,
 * and the receiving application picks the one it understands — the plain text stays the fallback.
 *
 * THE CONVERTER IS THE RENDERER'S OWN MARKDOWN PIPE, not a second parser here: the window already
 * renders these replies, so the HTML it shows and the HTML it copies cannot disagree about what a
 * table or a fence means. Images are dropped — a paste that fetches remote pictures is not a gift.
 */
ipcMain.handle('clipboard:writeHtml', (_e, text, html) => {
  try {
    clipboard.write({ text: String(text == null ? '' : text), html: String(html == null ? '' : html) });
    return true;
  } catch { return false; }
});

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

ipcMain.handle('models:save', async (_e, choice) => {
  const ok = saveModelChoice(choice || {});
  // READ IT BACK. `saveModelChoice` reports whether the write went through, not whether the file now says
  // what was asked — and "the choice did not survive a restart" is exactly the failure this has to catch,
  // because the window would otherwise show the new model while config.toml still held the old one.
  let kept = false;
  try {
    const after = readModels();
    kept = !!choice && after.current === choice.model;
  } catch { /* the write is still what it was */ }
  // LOGGED ONLY WHEN IT DID NOT STICK. A save that worked needs no line, and one that did not is the only
  // case anybody reads this file for.
  if (!ok || !kept) rendererLog('[model] save ' + JSON.stringify(choice && choice.model) + ' wrote=' + ok + ' kept=' + kept);
  // THE SERVER RE-READS ITS CONFIG. It holds the one resolved at startup, so a picker that only
  // writes the file changes what the NEXT launch sends to, not the turn the reader asks for now.
  try {
    if (resident.socket || resident.proc) await residentRequest('reload_config', {}, 8_000);
  } catch (e) {
    rendererLog('[models] reload failed: ' + ((e && e.message) || e));
  }
  return ok && kept;
});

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
  // A `.cmd` IS A BATCH FILE, NOT A SCRIPT. Feeding it to a Node interpreter as an argument
  // fails with `ERR_UNKNOWN_FILE_EXTENSION` before any diagnosis runs, which is exactly what the
  // button reported. On Windows the shim is run the way a person runs it — through cmd.exe — and
  // the interpreter is the system `node` the shim itself picks, not electron under
  // ELECTRON_RUN_AS_NODE. Elsewhere the file IS the script and the old path is right.
  const isCmd = process.platform === 'win32' && /\.cmd$/i.test(bin);
  const cmd = isCmd ? (process.env.ComSpec || 'cmd.exe') : process.execPath;
  const args = isCmd ? ['/c', bin, 'doctor'] : [bin, 'doctor'];
  const env = isCmd
    ? { ...process.env, NODE_NO_WARNINGS: '1' }
    // process.execPath is electron.exe here; ELECTRON_RUN_AS_NODE makes it a real node so the
    // CLI's ESM bin is parsed as JavaScript instead of as an Electron app entry.
    : { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_NO_WARNINGS: '1' };
  const child = spawn(cmd, args, { cwd: process.cwd(), windowsHide: true, env });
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
/**
 * Pick a font FILE, and turn it into something the interface can use.
 *
 * A `.ttf` on disk is not a font-family name, so the window cannot put the path in `--font`.
 * What comes back is the PATH plus the family the window should declare it under: the renderer
 * builds the `@font-face` from a `file://` URL, and the config keeps the path — readable, and
 * nothing to keep in sync with a copy of the bytes.
 */
ipcMain.handle('ui:pickFont', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: i18nValue('dialog.font') || 'Choose a font file',
    filters: [{ name: 'Fonts', extensions: ['ttf', 'otf', 'woff', 'woff2'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const file = res.filePaths[0];
  try {
    // THE FILE HAS TO BE THERE. A path is the whole setting now, so a missing file is an
    // interface that falls back to nothing — say so here instead of in the window.
    const size = fs.statSync(file).size;
    if (!size) return { ok: false, error: 'empty' };
    return { ok: true, path: file };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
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
//
// DEFAULTS ARE FILLED IN FROM THE SCHEMA. `readSettings` returns only the keys the file happens to
// contain, so a fresh config left every control blank — the currency segment showed neither USD nor CNY
// selected, and the window displayed nothing where the terminal would have printed the default. The schema
// is the CLI's own, and `effectiveValue` is the function it uses to answer "what is this set to", so the
// two front ends cannot disagree about a default.
ipcMain.handle('settings:read', async () => {
  const raw = readSettings();
  try {
    const schema = await srcModule('settings-schema.js');
    // `effectiveValue` reads `cfg.raw`, the shape the CLI keeps, so the file's values are wrapped under
    // that key before it is asked.
    const asCfg = { raw };
    const out = { ...raw };
    for (const key of (schema.settableKeys() || [])) {
      if (out[key] !== undefined) continue;
      const def = schema.effectiveValue(asCfg, key);
      if (def !== undefined) out[key] = def;
    }
    // WHICH OF THESE THE READER ACTUALLY CHOSE. A filled-in default is the terminal's opinion, and the
    // window does not share all of them — `show_tool_details` is `true` there because its transcript is one
    // line per call, while an expanded card here is a wall of text. Without this the window cannot tell "the
    // file says false" from "nobody said anything".
    return { ...out, __set: Object.keys(raw) };
  } catch {
    // A schema that will not load is not a reason to show no settings: the file's own values still
    // describe the session, and only the untouched keys fall back to blank.
    return raw;
  }
});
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
  let ok = false;
  try {
    const root = hncodeRoot();
    const url = require("node:url").pathToFileURL(path.join(root, "src", "settings-schema.js")).href;
    const { coerceSetting } = await import(url);
    const r = coerceSetting(key, value);
    if (!r.ok) return false;
    ok = saveSetting(key, r.value);
  } catch { ok = saveSetting(key, value); }
  // THE SERVER RE-READS ITS CONFIG. It resolved one at startup and keeps it, so a setting written here changed
  // what the NEXT launch would use and nothing about the turn the reader runs now — `shell` being the clearest
  // case: the picker said cmd while the resident server still ran PowerShell. `models:save` already did this;
  // every setting goes through the same file, so every setting needs it.
  if (ok) {
    try {
      if (resident.socket || resident.proc) await residentRequest('reload_config', {}, 8_000);
    } catch (e) {
      rendererLog('[settings] reload failed: ' + ((e && e.message) || e));
    }
  }
  return ok;
});

// The slash-command list, filtered to what a window can actually run.
let commandCache = null;
ipcMain.handle('commands:list', async () => {
  // THE CACHE IS PER LANGUAGE. It used to be one list for the process, so switching the
  // interface language left every hint in the language it was first built in.
  if (commandCache && commandCache.lang === uiLang) return commandCache.list;
  let list = [];
  try {
    const mod = await import(pathToFileURL(path.join(hncodeRoot(), 'src', 'commands.js')).href);
    // THE SAME LOOKUP THE TERMINAL DOES. `commands.js` carries English; the translations live in
    // `i18n.js` under `cmd.<name>`, and `tOr` falls back to the English when a command has none.
    const i18n = await import(pathToFileURL(path.join(hncodeRoot(), 'src', 'i18n.js')).href);
    const tr = (key) => {
      try {
        const hit = i18n.t(uiLang, key);
        // A missing key comes back as the key itself, which is not text anybody wants to read.
        return hit && hit !== key ? String(hit) : '';
      } catch { return ''; }
    };
    list = mod.commandsForSurface('gui').map((c) => ({
      name: c.name,
      desc: tr(`cmd.${c.name}`) || c.desc,
      aliases: c.aliases || [],
      hint: c.argumentHint || '',
    }));
  } catch (e) {
    list = [];
    rendererLog('[commands] ' + e.message);
  }
  commandCache = { lang: uiLang, list };
  return list;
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

  // Once at launch, then every half hour. A release cadence measured in days does not need a tighter loop, and
  // this one only reads a small manifest.
  autoUpdater.checkForUpdates().catch(() => {});
  const timer = setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 30 * 60 * 1000);
  if (timer.unref) timer.unref();
}

ipcMain.handle("update:install", () => {
  try {
    const { autoUpdater } = require("electron-updater");
    // INSTALL ON THE WAY OUT, NOT UNDER THE READER. `quitAndInstall` closes the window immediately, and it does
    // so whether or not a turn is running: the assembled prompt, the streaming reply and the running command all
    // go with it. The downloaded build is already on disk and installs when the app quits on its own.
    autoUpdater.autoInstallOnAppQuit = true;
    mainWindow?.close();
    return true;
  } catch { return false; }
});

/**
 * Move a running foreground command to the background.
 *
 * THE TERMINAL'S Ctrl+B. There is no child process here to signal — the turn runs inside the resident server —
 * so this has to ask it. The command keeps running and becomes a task whose output TaskList / TaskOutput read.
 */
ipcMain.handle('turn:background', async (_e, sessionId) => {
  try {
    await openResident(sessionId);
    return await residentRequest('background', {}, 10_000);
  } catch (e) {
    rendererLog('[turn] background failed: ' + ((e && e.message) || e));
    return false;
  }
});


/**
 * Check for an update now, and say what happened.
 *
 * THE WINDOW HAS A BUTTON FOR THIS, and the launch-time check runs before anyone is looking: a reader who
 * wants to know whether this build is current had to restart the app to find out. The answer comes back as a
 * value rather than only as an event, because the caller is a click and needs something to show for it.
 *
 * `autoDownload` is on, so an available build starts downloading here and `update:ready` follows when it lands.
 */
ipcMain.handle('update:check', async () => {
  try {
    const { autoUpdater } = require('electron-updater');
    const r = await autoUpdater.checkForUpdates();
    const latest = r && r.updateInfo && r.updateInfo.version;
    const current = app.getVersion();
    return { ok: true, current, latest: latest || current, newer: !!latest && latest !== current };
  } catch (e) {
    // A dev run has no feed at all, which is the ordinary case for this answer rather than a fault.
    return { ok: false, current: app.getVersion(), error: (e && e.message) || String(e) };
  }
});

// ---- collaboration ---------------------------------------------------------------------------
//
// Two windows, one conversation. The server owns the turn; the peer follows it. Everything a peer sees arrives
// through the same `turn-event` channel the local window uses, so the transcript, the tool cards and the model
// chip are the same code — this process is only the transport.
//
// WHAT CROSSES THE NETWORK IS ENCRYPTED AND INVITED. See `src/collab-crypto.js`: the token is never sent, both
// sides derive a key from it over a fresh nonce, and every frame is sealed with the sequence number as AAD.
// TLS wraps the lot with this machine's own certificate, which the peer pins.


/**
 * Forward an op to the joined peer, when there is one.
 *
 * `null` means this window is not collaborating, and the caller should do what it always did. A joined window
 * must NOT touch its own server for a turn op: the conversation is on the peer, and opening it locally would
 * start a second, unrelated session that never answers.
 */
async function collabForward(op, payload) {
  if (!peerConn) return null;
  try {
    return { ok: true, result: await peerConn.request(op, payload || {}, 60_000) };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

/** Load the CLI's collaboration modules once. */
async function collabModules() {
  const cryptoUrl = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'collab-crypto.js')).href;
  const peerUrl = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'collab-peer.js')).href;
  const certUrl = require('node:url').pathToFileURL(path.join(hncodeRoot(), 'src', 'collab-cert.js')).href;
  const [crypto, peer, cert] = await Promise.all([import(cryptoUrl), import(peerUrl), import(certUrl)]);
  return { crypto, peer, cert };
}

/**
 * Start sharing this window's conversation.
 *
 * The port is picked by the OS, so two windows on one machine never fight over one. `listenNetwork` runs inside
 * the resident server, which is where the conversation actually is — this window only asks it to.
 */
ipcMain.handle('collab:share', async (_e, opts = {}) => {
  try {
    // THE PORT IS THE CALLER'S TO CHOOSE. A fixed one is what a router forward points at, so it has to survive
    // the fact that the operating system would rather hand out a random one.
    const wantPort = Number(opts.port) > 0 ? Number(opts.port) : 0;
    // The server owns the turn and therefore the listener. `share_start` returns what a peer needs.
    const info = await residentRequest('share_start', { port: wantPort }, 15_000);
    shareState = info || null;
    // WHAT THE INTERNET SEES, when the reader knows better than the interface list. It changes only what the
    // link advertises; the listener still binds every interface.
    if (shareState && opts.publicHost) shareState.publicHost = String(opts.publicHost).trim();
    if (shareState && opts.name) shareState.name = String(opts.name).trim();
    rendererLog('[collab] sharing on port ' + (info && info.port));
    return shareState;
  } catch (e) {
    rendererLog('[collab] share failed: ' + ((e && e.message) || e));
    return { error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('collab:stopSharing', async () => {
  try {
    await residentRequest('share_stop', {}, 8_000);
  } catch { /* the server is gone, which also ends the share */ }
  shareState = null;
  mainWindow?.webContents.send('collab:sharing', null);
  return true;
});

/**
 * Ask the server what the share looks like NOW.
 *
 * `share_start` answers before the UPnP call finishes — asking a router takes seconds, and a dialog that waited
 * for it would look frozen. The window polls this once to learn whether the router opened a port, so the address
 * it shows is the one that actually works.
 */
ipcMain.handle('collab:shareInfo', async () => {
  try {
    const info = await residentRequest('share_info', {}, 8_000);
    if (info) shareState = { ...(shareState || {}), ...info };
    return shareState;
  } catch {
    return shareState;
  }
});

/**
 * Say something to the room, from the window hosting it.
 *
 * THE HOST ASKS ITS OWN SERVER, which is where the room lives: it broadcasts the line to every attached peer and
 * answers this call with it, so the sender's window sees its own line through the same event path as everyone
 * else's. A joined window does not come here — it asks the host through `collab:request`.
 */
ipcMain.handle('collab:chat', async (_e, { text, from } = {}) => {
  try {
    return await residentRequest('chat', { text: String(text || ''), from: String(from || '') }, 10_000);
  } catch (e) {
    rendererLog('[collab] chat failed: ' + ((e && e.message) || e));
    return { error: (e && e.message) || String(e) };
  }
});

/**
 * Rewind the conversation, and the files with it.
 *
 * THE SERVER DOES THE WORK: it owns the message list and the file history, and its `undo` refuses a rewind that
 * would land under a running turn. The window shows the choice and the confirmation; the server cannot be asked
 * to undo something it is still doing.
 */
ipcMain.handle('turn:undo', async (_e, sessionId, count) => {
  try {
    // Same rule as `dispatch`: the rewind must land on the conversation the reader picked the prompts from.
    if (sessionId) await openResident(sessionId);
    return await residentRequest('undo', { count: Math.max(1, Number(count) || 1) }, 30_000);
  } catch (e) {
    rendererLog('[undo] ' + ((e && e.message) || e));
    return { error: (e && e.message) || String(e) };
  }
});

/**
 * The reader's name, told to whoever is keeping the roster.
 *
 * A HOST HAS A SERVER TO TELL, and a JOINED WINDOW HAS A PEER. Both keep the same list, so the name goes to
 * whichever one this window is attached to — and the peer forwards it to the server on the far side, because the
 * roster belongs to the conversation, not to the connection.
 */
ipcMain.handle('collab:setName', async (_e, name) => {
  const who = String(name || '').trim().slice(0, 40);
  try {
    if (peerConn) {
      await peerConn.request('set_name', { name: who }, 10_000);
      return true;
    }
    await residentRequest('set_name', { name: who }, 10_000);
    return true;
  } catch (e) {
    rendererLog('[collab] setName failed: ' + ((e && e.message) || e));
    return false;
  }
});

/**
 * Join another window's conversation.
 *
 * The token is the whole of the identity: both ends prove they hold it during the TLS handshake, so there is no
 * certificate to pin and no fingerprint to compare.
 */
ipcMain.handle('collab:join', async (_e, { host, port, token } = {}) => {
  if (peerConn) { try { peerConn.close(); } catch { /* gone */ } peerConn = null; }
  // JOINING YOUR OWN ROOM IS NOT A JOIN. The link this window handed out, pasted back into the same window,
  // would connect to its own listener and put a second copy of the conversation beside the first — every line
  // arriving twice, every chat echoing. The token and the port identify this machine's own share; the address is
  // deliberately NOT compared, because a machine reaches itself by several names and only some of them are
  // `127.0.0.1`.
  if (shareState && token && String(token) === String(shareState.token)
      && Number(port) > 0 && Number(port) === Number(shareState.port)) {
    rendererLog('[collab] refused to join own share on port ' + port);
    return { ok: false, self: true, error: 'that is this window\'s own share' };
  }
  try {
    const { peer } = await collabModules();
    const conn = new peer.PeerConn({
      host,
      port,
      token,
      // EVERY EVENT FROM THE PEER ARRIVES HERE and is forwarded as it is. The renderer's turn-event switch has
      // no idea whether a given event came from its own server or another one, which is the point.
      onEvent: (ev) => {
        const sid = String((ev && ev.sessionId) || '');
        mainWindow?.webContents.send('turn-event', { sessionId: sid, event: ev });
      },
      onClose: (why) => {
        peerConn = null;
        mainWindow?.webContents.send('collab:closed', { reason: why || 'the peer disconnected' });
      },
    });
    await conn.open();
    peerConn = conn;
    // WHAT THE PEER IS SHOWING, so the rail can name it without a second round trip.
    const info = await conn.request('share_info', {}, 15_000);
    rendererLog('[collab] joined ' + host + ':' + port);
    mainWindow?.webContents.send('collab:info', { ...info, host, port });
    return { ok: true, info };
  } catch (e) {
    peerConn = null;
    rendererLog('[collab] join failed: ' + ((e && e.message) || e));
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('collab:leave', () => {
  if (peerConn) { try { peerConn.close(); } catch { /* gone */ } }
  peerConn = null;
  return true;
});

/**
 * Ask the peer to do something, the same ops the local window sends to its own server.
 *
 * A PEER IS NOT A VIEWER. `op` is forwarded as it stands, so submit, interrupt, approve and background work the
 * same way they do locally — which is what "everybody can act" means.
 */
ipcMain.handle('collab:request', async (_e, op, payload) => {
  if (!peerConn) return { ok: false, error: 'not joined' };
  try {
    const result = await peerConn.request(String(op), payload || {}, 60_000);
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

/**
 * What the sharing form starts with: the system account name.
 *
 * IT IS A NAME THE READER ALREADY ANSWERS TO, which beats an empty field they have to fill before the button
 * works. The public address is deliberately NOT probed: it is empty by default and filled in only by a reader who
 * knows their network, because a probed one is right only when the router's mapping happens to still be the same.
 */
ipcMain.handle('collab:shareDefaults', async () => {
  let name = '';
  try { name = os.userInfo().username || ''; } catch { /* no passwd entry: the field stays empty */ }
  return { name };
});

/**
 * The link a peer can be sent: the address, the port and the token, packed.
 *
 * NOTHING ELSE. The token authenticates both ends during the TLS handshake, so the link carries no certificate
 * and there is no fingerprint for anyone to compare — it is short enough to read out if it has to be.
 */
ipcMain.handle('collab:link', (_e, invite) => {
  try {
    const json = JSON.stringify(invite || {});
    // base64url, unpadded: a URL-safe alphabet with no `+`, `/` or `=` to be eaten by a chat client.
    const packed = Buffer.from(json, 'utf8').toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `${PROTOCOL}://join?invite=${packed}`;
  } catch { return ''; }
});