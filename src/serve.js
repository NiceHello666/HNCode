// A resident hncode session server.
//
// WHY THIS EXISTS
// ---------------
// The desktop used to start `hncode -p "<text>" --output-format stream-json` for every message.
// That is a fresh process per turn: it re-reads the config, re-loads every plugin, re-parses the
// session file, and then exits — so nothing survives between turns, and a front end can only
// watch a stream that it cannot talk back to. Interrupting means killing the process, which loses
// whatever had not been written yet, and a turn that is stopped after the naming request has
// started can lose the whole conversation.
//
// This process stays. A session is opened once, runs in place, and answers requests over a
// long connection. The turn loop, the tool approvals, the interruption and the save are the same
// code the terminal runs; what changes is only where the events go.
//
// THE PROTOCOL
// ------------
// One JSON object per line, both directions. `src/protocol.js` is the authority: it names every
// event and every request, and both ends read it. See that file for the envelope.
//
// WHY A NEW SOCKET AND NOT THE EXISTING PIPES
// -------------------------------------------
// The control socket (`hncode control`) is one-shot: connect, send one op, read one answer,
// close. A front end needs to be told about every token as it arrives, which needs a connection
// that stays open and pushes.

import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { resolveConfig } from './config.js';
import * as sess from './session.js';
// THE TURN IS THE TERMINAL'S. See the note on `LiveSession`: a second implementation drifted, and
// the thing it lost first was the system prompt.
import { runTurn, makeState } from './tui.js';
import { SessionHost } from './session-host.js';
import { HEADLESS_VIEW } from './session-view.js';
import { eventMessage, validateRequest } from './protocol.js';
import { decideApproval } from './permission-gate.js';
// THE TERMINAL'S FAILURE PREDICATE, imported rather than re-guessed. `tool_result` needs a verdict on this
// path too, and a second regex would be a second opinion about what "failed" means.
import { isFailureResult } from './tool-status.js';

/** Where the socket lives. An env override is what lets a test use its own. */
export function serveSocketPath() {
  if (process.env.HNCODE_SERVE_SOCKET) return process.env.HNCODE_SERVE_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\hncode-serve';
  return path.join(os.homedir(), '.hncode', 'serve.sock');
}

// A connection is a client that stays. It is dropped when it stops responding to pings, so a
// window that was closed without saying goodbye does not hold a session open forever.
const IDLE_DROP_MS = 120_000;

/**
 * One running conversation.
 *
 * It owns the message array, the Agent that appends to it, and the socket subscribers that watch
 * it. A turn runs one at a time; a request that arrives mid-turn is queued, which is what the
 * terminal does with a typed line.
 */
class LiveSession {
  constructor({ cfg, record, onSaved }) {
    this.cfg = cfg;
    this.record = record;
    this.messages = Array.isArray(record.messages) ? record.messages : [];
    // THE RECORD SAVES THE ARRAY THE TURN APPENDS TO. Pointing it anywhere else is the bug that
    // once wrote the old transcript back over the file at the end of every turn.
    record.messages = this.messages;
    this.onSaved = onSaved;
    this.clients = new Set();
    this.running = false;
    this.queue = [];
    this.agent = null;
    this.pendingApprovals = new Map();
    // Questions wait in their own map: an approval resolves to true/false, a question to answers.
    this.pendingQuestions = new Map();
    this.stopped = false;

    // THE SAME STATE AND HOST THE TERMINAL BUILD. `runTurn` reads the session through them —
    // the todos, the counters, the transcript recorder — so a turn driven from here behaves like
    // one typed at the keyboard rather than like a second, simpler agent.
    this.state = makeState({ cfg, session: record, opts: {} });
    this.state.agent = null;
    this.host = new SessionHost({
      state: this.state,
      cfg,
      session: record,
      view: HEADLESS_VIEW,
      onEvent: (e) => this._onAgentEvent(e),
    });
    // TEXT THAT MUST NOT BE READ AS A COMMAND, for the same reason the terminal needs one: an unknown slash
    // command is sent to the model as a message, and routing it back through the command path recursed until
    // the stack ran out. `runTurn` is what a normal message ends up calling anyway.
    this.host.sendAsMessage = (text) => this.runTurn(String(text || ''));
  }

  /** Send one protocol event to every subscriber. */
  publish(name, payload) {
    let msg;
    try { msg = eventMessage(name, payload); } catch { return; }
    // ON THE EVENT, not the envelope: `eventMessage` wraps the payload in `{ type, event }`.
    msg.event.sessionId = this.record.id;
    const line = JSON.stringify(msg) + '\n';
    for (const c of this.clients) {
      try { c.socket.write(line); } catch { /* the client is gone; its close handler removes it */ }
    }
  }

  /**
   * Subscribe a socket, once.
   *
   * A set of records keyed by the socket object would be the type-safe way to say this, but the
   * check costs one scan of a list that holds one or two entries — and re-adding a socket that is
   * already here is what doubled every event.
   */
  attach(socket) {
    for (const c of this.clients) if (c.socket === socket) return;
    this.clients.add({ socket, at: Date.now() });
  }

  detach(socket) {
    for (const c of this.clients) if (c.socket === socket) this.clients.delete(c);
  }

  get attached() {
    return this.clients.size > 0;
  }

  /**
   * Run one turn with `text`, through the terminal's own turn loop.
   *
   * Everything the window sees comes from `_onAgentEvent`, which is the `onEvent` the host was
   * given: the same events, in the same order, as a terminal turn. The transcript this session
   * keeps is `runTurn`'s, not a second copy.
   */
  async runTurn(text) {
    if (this.running) {
      this.queue.push(String(text));
      this.publish('status', { status: `queued (${this.queue.length})` });
      return;
    }
    this.running = true;
    this.stopped = false;
    // NAMED FROM THE FIRST LINE, not from the saved record. Until the turn ends nothing has
    // written a title, and the rail — the thing the reader is looking at while they wait — drew
    // the row they had just started as "untitled".
    if (!this.record.title) {
      const named = sess.titleFromPrompt(String(text || ''));
      if (named) {
        this.record.title = named;
        try { sess.saveSessionNow(this.record); } catch { /* the turn still runs */ }
      }
    }
    try {
      process.stderr.write('[turn] start ' + this.record.id + ' model=' + this.cfg.model + '\n');
      // ONE LINE PER PHASE. A turn that never finishes otherwise looks identical to one that is
      // thinking: both are silent. These say which step was reached.
      const beat = setInterval(() => {
        process.stderr.write('[turn] waiting ' + Math.round(process.uptime()) + 's steps=' + (this.state.steps || 0) + '\n');
      }, 8000);
      beat.unref();
      try {
      await runTurn(
        {
          state: this.state,
          cfg: this.cfg,
          session: this.record,
          host: this.host,
          cmdHost: this.host,
          view: HEADLESS_VIEW,
          // THE WINDOW ANSWERS PERMISSION, not the keyboard. `runTurn` otherwise waits on a
          // keypress that a headless caller can never produce, and the turn stops before the
          // model is ever reached.
          onApproval: async (toolName, args) => {
            // THE LIVE MODE. `record.mode` is what was on disk; `state.mode` is what the window
            // is showing after a change, and the two disagree until the record is saved.
            const mode = (this.state && this.state.mode) || this.record.mode || 'ask';
            const verdict = decideApproval({ mode, toolName, args, rules: this.cfg.permissions });
            if (verdict === 'allow') return true;
            if (verdict === 'deny') return false;
            const id = 'ap-' + Date.now().toString(36);
            this.publish('approval-request', { id, name: toolName, args });
            return await new Promise((resolve) => {
              const timer = setTimeout(() => { this.pendingApprovals.delete(id); resolve(false); }, 5 * 60_000);
              this.pendingApprovals.set(id, (ok) => { clearTimeout(timer); resolve(!!ok); });
            });
          },
          // A QUESTION, put to the window the same way. Left to `runTurn`, it waits on a keypress
          // a headless caller can never send and the turn sits until its timeout.
          askQuestion: async (questions) => {
            const id = 'q-' + Date.now().toString(36);
            this.publish('question-request', { id, questions });
            return await new Promise((resolve) => {
              const timer = setTimeout(() => { this.pendingQuestions.delete(id); resolve({}); }, 30 * 60_000);
              this.pendingQuestions.set(id, (answers) => { clearTimeout(timer); resolve(answers || {}); });
            });
          },
        },
        String(text || ''),
        {},
        HEADLESS_VIEW,
      );
      this.save();
      if (this.stopped) this.publish('stopped', {});
      else this.publish('done', {});
      } finally { clearInterval(beat); }
    } catch (e) {
      process.stderr.write('[turn] FAILED ' + this.record.id + ': ' + ((e && e.stack) || e) + '\n');
      this.publish('error', { error: String((e && e.message) || e) });
      this.save();
    } finally {
      this.agent = null;
      this.state.agent = null;
      this.running = false;
      this.publish('status', { status: '' });
      const next = this.queue.shift();
      if (next) void this.runTurn(next);
    }
  }

  /** One line per agent event: the window's protocol, translated at the only boundary there is. */
  _onAgentEvent(e) {
    if (!e || typeof e !== 'object') return;
    const FIELDS = ['text', 'id', 'name', 'args', 'chunk', 'tokens', 'max', 'breakdown', 'usage',
      'total', 'todos', 'error', 'reason', 'before', 'keep', 'dropped', 'elided', 'elidedBytes',
      'attempt', 'goal', 'owner', 'round', 'waiting', 'editDiff'];
    const payload = {};
    for (const f of FIELDS) if (e[f] !== undefined) payload[f] = e[f];
    // `tool_result` carries its verdict, decided once by the same predicate the terminal uses.
    if (e.type === 'tool_result') {
      // THE WIRE NAME IS `diff`; the agent's field is `editDiff`. Renamed here so neither side has to
      // know the other's spelling, and so the diff is not silently dropped by the field whitelist.
      if (e.editDiff && payload.editDiff) { payload.diff = payload.editDiff; delete payload.editDiff; }
      const text = e.content != null ? e.content : e.text;
      payload.content = text;
      // THE FAILURE VERDICT, COMPUTED HERE BECAUSE THIS IS WHERE THE TURN LIVES.
      //
      // `index.js` marks failures on the pipe a `hncode -p` child writes to; a resident session runs
      // through this class instead and never touched that code, so nothing set `failed` and the window drew
      // a green dot over an `ENOENT`, a refused edit, and every other failure alike. The predicate is the
      // terminal's own, so the two front ends cannot disagree about what counts.
      payload.failed = isFailureResult(text, e.name);
    }
    // THE AGENT'S `done` IS NOT THE TURN'S END. It reports one round's stream finishing and is
    // re-armed for the next step, so a multi-step turn emits it after its first step — forwarding
    // it ended the turn in the window a second after it started. `runTurn()` returning publishes
    // the ending this protocol means.
    if (e.type === 'done') return;
    try {
      this.publish(e.type, payload);
    } catch (err) {
      // AN EVENT THE CATALOGUE DOES NOT KNOW IS A BUG, and silence made it invisible: the turn
      // ran, the model answered, and the window saw nothing.
      process.stderr.write('[event] dropped ' + e.type + ': ' + ((err && err.message) || err) + '\n');
    }
  }

  /**
   * Write the session down.
   *
   * Synchronously, and before anything else: a conversation someone watched happen must survive a
   * process that exits a moment later.
   */
  save() {
    try {
      const st = this.state;
      if (st && st.usage) this.record.usage = st.usage;
      if (st && Number.isFinite(st.ctxTokens) && st.ctxTokens > 0) {
        this.record.ctxTokens = st.ctxTokens;
        this.record.ctxReportedOnce = !!st.ctxReportedOnce;
      }
      if (st && st.ctxBreakdown && typeof st.ctxBreakdown === 'object') this.record.ctxBreakdown = st.ctxBreakdown;
      if (st && Array.isArray(st.todos)) this.record.todos = st.todos.slice();
      const max = Number(this.cfg.maxContextTokens) || 0;
      if (max > 0) this.record.ctxMax = max;
      if (st) this.record.rounds = Number(st.rounds) || this.record.rounds;
      // THE TRANSCRIPT IS THE TURN'S, NOT OURS. `runTurn` writes the settled history onto the
      // record when a turn ends; assigning an array captured at construction time here wrote an
      // empty one over it, so every session file came out with no messages.
      const history = Array.isArray(this.record.messages) ? this.record.messages : [];
      if (!this.record.title) {
        const first = history.find((m) => m.role === 'user' && !m._harness && !m._timestamp);
        if (first) this.record.title = sess.titleFromPrompt(String(first.content || ''));
      }
      sess.saveSessionNow(this.record);
      if (this.onSaved) { try { this.onSaved(this.record); } catch { /* a caller's bookkeeping */ } }
    } catch { /* a save failure must not kill the session */ }
  }

  /** Stop the running turn. */
  interrupt() {
    const agent = this.state && this.state.agent;
    if (!agent || typeof agent.interrupt !== 'function') return false;
    try { agent.interrupt(); } catch { return false; }
    this.stopped = true;
    this.queue.length = 0;
    return true;
  }

  /**
   * Settle a waiting approval or question.
   *
   * ONE METHOD FOR BOTH because the wire protocol has one `answer` request: an approval resolves to
   * a boolean and a question to a map of answers, and the caller already knows which it sent.
   */
  answer(id, value) {
    const key = String(id);
    const approval = this.pendingApprovals.get(key);
    if (approval) {
      this.pendingApprovals.delete(key);
      approval(value);
      return true;
    }
    const question = this.pendingQuestions.get(key);
    if (question) {
      this.pendingQuestions.delete(key);
      question(value);
      return true;
    }
    return false;
  }
}
/** The server: one process, many sessions, many connections. */
export class SessionServer {
  constructor(opts = {}) {
    this.opts = opts;
    this.sessions = new Map();
    this.server = null;
    this.cfg = null;
    // Every open connection. A resident server with none is an orphan; see `idleCheck`.
    this.conns = new Set();
    this._idleTimer = null;
  }

  /** Start listening. Returns the address it bound. */
  listen() {
    const sockPath = this.opts.socketPath || serveSocketPath();
    // A STALE SOCKET FILE IS NOT A LISTENER. On POSIX the path survives a crash and bind fails
    // with EADDRINUSE forever; removing it first is what makes a restart work. On Windows the
    // path is a named pipe, which has no file to remove.
    if (process.platform !== 'win32') {
      try { fs.unlinkSync(sockPath); } catch { /* nothing there, which is the good case */ }
    }
    this.server = net.createServer((socket) => this._onConnection(socket));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(sockPath, () => resolve(sockPath));
    });
  }

  close() {
    for (const s of this.sessions.values()) s.interrupt();
    this.sessions.clear();
    if (this.server) { try { this.server.close(); } catch { /* gone */ } }
  }

  /** The session with this id, opened from the record if it is not in memory yet. */
  /**
   * Open a conversation, creating it when the id is a placeholder or unknown.
   *
   * `workspace` is the folder the caller wants this conversation to work in. It is used when the
   * record is NEW and ignored for an existing one — reopening a conversation is not a request to
   * move it; that is `set_workspace`.
   */
  open(id, workspace) {
    const key = String(id || '');
    if (this.sessions.has(key)) return this.sessions.get(key);

    this.cfg = this.cfg || resolveConfig();
    // A PLACEHOLDER IS NOT A NAME. `new-…` is the window saying "I have not got one yet"; storing
    // it as the id gives the conversation a file named after a placeholder and leaves the real id
    // unused, so the next turn cannot find it.
    const placeholder = !key || key.startsWith('new-');
    let record = null;
    if (!placeholder) {
      try { record = sess.loadSession(key); } catch { record = null; }
    }
    if (!record) {
      record = {
        id: sess.newId(),
        title: '',
        // THE WINDOW'S FOLDER, SENT WITH `open`. Falling back to the server's own cwd meant
        // every tool ran against the app's directory — the reader picked a project and the
        // model kept reading the folder the desktop binary happened to start in.
        // THE CALLER'S FOLDER. Falling back to `process.cwd()` meant the desktop app's own
        // directory, because that is where the server was started.
        workspace: String(workspace || '') || process.cwd(),
        model: this.cfg.model,
        createdAt: Date.now(),
        messages: [],
      };
    }
    // THE MODE THE WINDOW IS IN. Without it `makeState` falls back to `ask`, and a window set
    // to Auto still opened sessions that asked for every tool.
    if (this.opts.mode && !record.mode) record.mode = this.opts.mode;
    // A COPY PER SESSION: `runTurn` sets `cfg.workspace` from the session, and a shared object
    // meant two conversations on this server overwrote each other's working directory.
    const own = { ...this.cfg, workspace: record.workspace || this.cfg.workspace };
    const live = new LiveSession({ cfg: own, record });
    this.sessions.set(record.id, live);
    if (key && key !== record.id) this.sessions.set(key, live);
    return live;
  }

  _onConnection(socket) {
    socket.setNoDelay(true);
    let buf = '';
    let bound = null;   // the session this connection is watching

    const send = (obj) => {
      try { socket.write(JSON.stringify(obj) + '\n'); } catch { /* the socket is gone */ }
    };

    const reply = (id, ok, result, error) => {
      send(ok ? { type: 'reply', id, ok: true, result } : { type: 'reply', id, ok: false, error });
    };

    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      // A LINE IS A MESSAGE. Anything that is not one is dropped with a reason rather than
      // silently ignored: a front end waiting for an answer it will never get is worse than an
      // error it can show.
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { send({ type: 'error', error: 'not JSON' }); continue; }
        const bad = validateRequest(msg);
        if (bad) { reply(msg && msg.id, false, null, bad); continue; }
        this._handle(socket, msg, {
          // BOTH ARGUMENTS. Taking only the id dropped the folder the window chose, one level
          // below every caller that passed it correctly.
          open: (id2, workspace2) => {
            bound = this.open(id2, workspace2);
            bound.attach(socket);
            return bound;
          },
          reply,
          send,
          get bound() { return bound; },
        });
      }
    });

    const drop = () => {
      if (bound) bound.detach(socket);
      this.conns.delete(socket);
      this.idleCheck();
    };
    this.conns.add(socket);
    socket.on('close', drop);
    socket.on('error', drop);
  }

  /**
   * Save when the last client leaves; do NOT exit.
   *
   * An idle exit looked tidy and caused the worst bug in this file: the window reconnects after any
   * socket hiccup, and between the disconnect and the reconnect the server had already gone — so
   * the next message went to a pipe with nothing behind it and the window waited for an answer
   * from a process that had exited. A desktop application owns its server: it starts it and stops
   * it, and a gap in the connection is not a reason to shut down. The pid file is what keeps one
   * server per machine.
   *
   * The sessions are still written, so nothing is lost if the process is killed later.
   */
  idleCheck() {
    if (this.conns.size > 0) return;
    for (const s of this.sessions.values()) { try { s.save(); } catch { /* best effort */ } }
  }

  /** One validated request. */
  _handle(socket, msg, ctx) {
    const session = () => ctx.bound || ctx.open(msg.sessionId || '');
    switch (msg.op) {
      case 'ping':
        ctx.reply(msg.id, true, 'pong');
        return;
      case 'open': {
        const live = ctx.open(msg.sessionId || '', msg.workspace);
        // THE FIRST LINE IS THE STATE. A front end that just connected has no idea what has
        // already been said, and waiting for the next event to tell it means an empty window
        // until the model speaks.
        ctx.reply(msg.id, true, {
          id: live.record.id,
          title: live.record.title || '',
          workspace: live.record.workspace || '',
          model: live.record.model || '',
          mode: live.record.mode || 'ask',
          running: live.running,
          rounds: live.rounds,
          messages: live.messages,
        });
        return;
      }
      case 'submit': {
        const live = session();
        // ANSWERED IMMEDIATELY, NOT WHEN THE TURN ENDS. The reply acknowledges that the turn
        // started; its progress arrives as events. Waiting for the turn would hold the
        // connection's answer for minutes and tell the front end nothing until the end.
        ctx.reply(msg.id, true, null);
        void live.runTurn(msg.text);
        return;
      }
      case 'dispatch': {
        const live = session();
        ctx.reply(msg.id, true, null);
        void (async () => {
          try {
            const { SessionCore } = await import('./session-core.js');
            void SessionCore;
          } catch { /* the core is only needed by the TUI */ }
          live.publish('error', { error: `commands are not available from this server yet: ${msg.cmd}` });
        })();
        return;
      }
      case 'interrupt': {
        const live = session();
        ctx.reply(msg.id, true, live.interrupt());
        return;
      }
      case 'enqueue': {
        const live = session();
        live.queue.push(String(msg.text));
        ctx.reply(msg.id, true, true);
        return;
      }
      case 'reload_config': {
        // RE-READ config.toml. The window owns the model picker, and every choice it makes is a
        // write to that file; without this the server kept the model it resolved at startup and
        // sent every turn to the provider the reader had just switched away from.
        try {
          this.cfg = resolveConfig();
          // A COPY PER SESSION, keeping the folder each one is working in. Assigning the shared
          // object back would undo the per-session workspace the turn relies on.
          for (const live of new Set(this.sessions.values())) {
            const own = { ...this.cfg, workspace: live.record.workspace || this.cfg.workspace };
            live.cfg = own;
            live.state.cfg = own;
            live.host.cfg = own;
            live.record.model = this.cfg.model;
          }
          // AND EVERY OPEN SESSION PICKED IT UP, so a conversation in flight follows the change.
          ctx.reply(msg.id, true, { model: this.cfg.model });
        } catch (e) {
          ctx.reply(msg.id, false, null, String((e && e.message) || e));
        }
        return;
      }
      case 'set_workspace': {
        // THE CHIP CAN CHANGE THE FOLDER for a conversation that already exists. It has to reach
        // the session the turn runs in, or the tools keep resolving against the old one.
        const live = session();
        const dir = String(msg.workspace || '');
        if (dir) {
          live.record.workspace = dir;
          live.cfg = { ...live.cfg, workspace: dir };
          if (live.state) live.state.workspace = dir;
          live.save();
        }
        ctx.reply(msg.id, true, !!dir);
        return;
      }
      case 'set_mode': {
        const live = session();
        live.record.mode = msg.mode;
        // THE LIVE STATE TOO. `runTurn` reads `state.mode`, which `makeState` filled from the
        // record when the session opened — so writing only the record left a session that had
        // been switched to Auto still asking permission for every tool.
        live.state.mode = msg.mode;
        live.save();
        ctx.reply(msg.id, true, msg.mode);
        return;
      }
      case 'approve': {
        const live = session();
        // `target` IS THE APPROVAL'S ID, not the request's. The envelope already uses `id` for
        // the request, so answering by `id` would resolve the wrong thing — or nothing.
        ctx.reply(msg.id, true, live.answer(msg.target, msg.approved));
        return;
      }
      case 'answer': {
        const live = session();
        const ok = live.answer(msg.target, msg.answers);
        ctx.reply(msg.id, true, ok);
        return;
      }
      default:
        ctx.reply(msg.id, false, null, `unhandled: ${msg.op}`);
    }
  }
}

/** Where the server records its own pid, so a second one does not start. */
export function servePidPath() {
  return path.join(os.homedir(), '.hncode', 'serve.pid');
}

/** Open the server and keep it up until the process is asked to stop. */
export async function serve(opts = {}) {
  const server = new SessionServer(opts);
  const at = await server.listen();
  // THE PID FILE IS THE SINGLETON. A named pipe accepts several instances, so a connection does not
  // prove a server is already there — but a live pid in this file does. Written after `listen` so it
  // never names a process that is not serving, and removed on the way out.
  try {
    const pidFile = servePidPath();
    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, String(process.pid), 'utf8');
  } catch { /* a machine without a writable home still runs a server, just not a single one */ }
  process.stderr.write(`hncode serve: listening on ${at}\n`);
  const stop = () => {
    try { fs.unlinkSync(servePidPath()); } catch { /* already gone */ }
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // The idle exit removes it too, or the next start sees a pid nobody owns.
  process.on('exit', () => { try { fs.unlinkSync(servePidPath()); } catch { /* gone */ } });
  return server;
}
