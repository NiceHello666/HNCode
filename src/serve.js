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
// A peer connection is TLS, so the listener is not `net` for that side. See `listenNetwork`.
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { resolveConfig, pickApiKey } from './config.js';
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
// The handshake and the frame cipher every peer connection uses. See the module: the shared token is a secret
// both sides derive from, never a value that travels.
import { makeNonce, deriveFromToken, proofMatches, seal, open, makeShareToken } from './collab-crypto.js';
// THE TERMINAL'S OWN PREDICATE AND REWIND. A "real prompt" is whatever the terminal says it is, and the file
// history is the module that recorded it — both re-implemented here would disagree with /undo in the terminal.
import { isRealUserPrompt } from './tui.js';
import { rewind as rewindFiles, describeRewind } from './file-history.js';
// The Goal tool's store is a module-level singleton that `startTUI` fills in for the terminal. A server never
// starts a terminal, so it has to install its own or the tool is inert — see `installGoalBinding`.
import { installGoalStore } from './tools/goal.js';
// MCP ELICITATION. A server may ask the reader a question mid-session; the hook routes the form to
// whichever conversation is live, so the window can draw it and answer through the `_ask` channel.
import { setElicitationHook } from './mcp.js';
import { transcriptRows } from './transcript-rows.js';
// THE TERMINAL'S OWN TASK ORDERING AND KEYBINDING LOADER. `/tasks` and `/keybindings` run here now, and a second
// sort or a second parser would be a second opinion about what is running and what a key does.
import { sortedTasks } from './agent-task.js';
import { loadKeybindings } from './keybindings.js';

/**
 * Whether a transcript event survives an undo that cuts the messages at `cutAt`.
 *
 * AN EVENT WITH NO ANCHOR IS KEPT. The filter used to be `Number(ev.anchor) < cutAt`, and `Number(undefined)` is
 * NaN — every comparison against NaN is false, so an event carrying no anchor at all was dropped. A rewind then
 * erased parts of the transcript that had nothing to do with the turns being removed. An event with no position
 * cannot be shown to belong to them, so it stays.
 *
 * `null` IS ALSO NO ANCHOR, even though `Number(null)` is 0: a null field means "not recorded", not "position
 * zero", and treating it as zero would drop it whenever the cut lands at the start.
 */
export function eventBeforeCut(ev, cutAt) {
  const raw = ev && ev.anchor;
  if (raw === null || raw === undefined || raw === '') return true;
  const at = Number(raw);
  if (!Number.isFinite(at)) return true;
  return at < cutAt;
}

/**
 * The pre-shared key a token stands for.
 *
 * TLS-PSK takes raw bytes, and the token is a readable string a person sends. SHA-256 of that string is the
 * bridge: the same token gives the same key on both sides, and nothing about the token is weakened by being
 * short, because the key is what the handshake actually uses.
 */
function pskFromToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest();
}

/**
 * How many peers are watching this server's conversation.
 *
 * The client list lives on a LiveSession, not on the server, so the count is read from the live sessions — and a
 * session counts once however many ids point at it.
 */
function peersOf(server) {
  try {
    const seen = new Set();
    let n = 0;
    for (const live of server.sessions.values()) {
      if (seen.has(live)) continue;
      seen.add(live);
      n += live.clients ? live.clients.size : 0;
    }
    return n;
  } catch {
    return 0;
  }
}

/**
 * The names a chat line addresses.
 *
 * `@` followed by a word, at the start of the line or after whitespace, so an email address or a decorator does
 * not become a mention. Names are lowercased for comparison; the text keeps its own spelling.
 */
function mentionsIn(text) {
  const out = [];
  const re = /(?:^|\s)@([\p{L}\p{N}_-]{1,40})/gu;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    out.push(m[1].toLowerCase());
    if (out.length >= 20) break;
  }
  return out;
}

/** Where the socket lives. An env override is what lets a test use its own. */
export function serveSocketPath() {
  if (process.env.HNCODE_SERVE_SOCKET) return process.env.HNCODE_SERVE_SOCKET;
  if (process.platform === 'win32') return '\\\\.\\pipe\\hncode-serve';
  return path.join(os.homedir(), '.hncode', 'serve.sock');
}

// A connection is a client that stays. It is dropped when it stops responding to pings, so a
// window that was closed without saying goodbye does not hold a session open forever.
const IDLE_DROP_MS = 120_000;

// HOW LONG A COMMAND WAITS FOR THE WINDOW TO ANSWER A PICKER. Long enough for a reader to choose from a list,
// short enough that a closed window does not leave a session waiting on a dialog nobody can see.
const ASK_TIMEOUT_MS = 300_000;

// HOW LONG A FORM STAYS OPEN. The same bargain mcp.js strikes for its own elicitation hook: the
// reader answers at their own pace, so the wait is long by design and a timeout answers `cancel`.
const ELICITATION_ASK_TIMEOUT_MS = 15 * 60_000;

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
    // A PICKER OR AN EDITOR THE WINDOW IS SHOWING. Keyed by the id the request went out with, because the answer
    // names it — the envelope's own id belongs to the answer message, not to the dialog.
    this.pendingAsks = new Map();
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

    // ---- what `dispatch` needs from a host ----
    //
    // A SLASH COMMAND RUNS AGAINST THIS HOST, the same one a turn does, so `/init` and `/version` behave the way
    // they do in the terminal instead of having a second implementation here. `dispatch` reads these by name
    // from the `h` it is given, so they have to exist on the object it is handed.
    //
    // THE OUTPUT GOES OUT AS EVENTS. `addChat` is how a command says something, and a window that is watching
    // this conversation needs to see it in the transcript — a command that reported only in the reply would have
    // left the reader looking at a window that appeared to do nothing.
    this.host.addChat = (m) => {
      const msg = m && typeof m === 'object' ? m : { role: 'system', text: String(m || '') };
      // A COMPACTION ROW CARRIES MORE THAN TEXT. `/compact` adds one with a phase and the token counts either
      // side of the shrink; flattening it to a sentence lost the numbers and left the window with a line that
      // could not say what had happened. The whole row travels, so the window draws the same record the terminal
      // does.
      if (msg.role === 'compaction') {
        this.publish('notice', {
          text: String(msg.text || (msg.phase === 'done' ? 'context compacted' : msg.phase) || ''),
          role: 'compaction',
          phase: String(msg.phase || ''),
          before: Number(msg.tokensBefore) || 0,
          after: Number(msg.tokensAfter) || 0,
          summary: String(msg.text || ''),
        });
        return;
      }
      this.publish('notice', { text: String(msg.text || ''), role: String(msg.role || 'system') });
    };
    // A BACKGROUND TASK'S LIFECYCLE CARD. It has no text — a headline and a detail line, and the output stays in
    // the task for TaskOutput. Flattening it the ordinary way produced an empty notice, so a task that finished
    // after its turn was over left the window with nothing to show.
    this.host.addBackgroundCard = (card) => {
      if (!card) return;
      this.publish('notice', {
        text: [card.headline, card.detail].filter(Boolean).join(' · '),
        role: 'bg_task',
        phase: String(card.phase || ''),
      });
    };
    this.host.notice = (text, level) => {
      this.publish('notice', { text: String(text || ''), role: level === 'error' ? 'error' : 'system' });
    };
    // A COMMAND THAT SENDS A PROMPT STARTS A TURN, the same way typing one does.
    this.host.sendPrompt = (text, opts) => this.runTurn(String(text || ''), opts);
    this.host.saveSession = () => { try { this.save(); } catch { /* best effort */ } };
    this.host.renderFrame = () => { /* nothing is painted here; the window repaints from the events */ };
    this.host.noteCtxAfterShrink = (tokens) => {
      this.state.ctxReportedOnce = false;
      this.state.ctxSource = 'estimate';
      this.state.ctxTokens = Number(tokens) || 0;
      this.state.ctxPercent = this.state.ctxMax > 0 ? this.state.ctxTokens / this.state.ctxMax * 100 : 0;
      this.publish('context', { tokens: this.state.ctxTokens, max: this.state.ctxMax || this.cfg.maxContextTokens });
    };
    // THE INTERACTIVE HALF OF A COMMAND. A picker, an editor and a form all need a reader to answer them, and this
    // process has none — so the request travels to the window, which draws it, and the answer comes back as the
    // `pick` / `editor_save` requests. `openPanel` needs no answer: the lines go out and the command is done.
    //
    // WHAT THIS REPLACED. Each of these used to be a refusal saying "use the desktop app" — which was true and
    // useless: the desktop app was what sent the command. So every `/git`, `/log`, `/diff`, `/keybindings`,
    // `/experiments` and `/output-style` answered with a line telling the reader to go where they already were.
    this.host.openPanel = (title, lines) => {
      this.publish('panel', {
        title: String(title || ''),
        lines: (Array.isArray(lines) ? lines : []).map((l) => String(l == null ? '' : l)),
      });
    };
    this.host.openPicker = (spec) => this._ask({ ...(spec || {}), kind: 'picker' });
    this.host.openEditor = (spec) => this._ask({ ...(spec || {}), kind: 'editor' });
    // A FORM needs more than two answers — fields, a chooser, a submit — and the window has no sheet for one. Say
    // so plainly rather than pretending; every command that reaches for one has a typed path that does the same.
    this.host.openForm = () => {
      this.publish('notice', { text: 'that form needs a terminal; the typed command does the same thing', role: 'error' });
    };
    this.host.quit = () => { /* there is no terminal to quit */ };
    // THE TASK BROWSER, AS A PANEL. The terminal's version is a full-screen takeover with a stop key and live
    // refresh; here the same rows arrive as a block of text, which is what the window can draw and what a reader
    // needs to answer "what is still running". `sortedTasks` is the terminal's own ordering.
    this.host.openTasksPanel = () => {
      try {
        const ctx = this.state.agent && this.state.agent.ctx;
        const rows = ctx ? sortedTasks(ctx) : [];
        if (!rows.length) {
          this.publish('panel', { title: 'Background tasks', lines: ['No background tasks.'] });
          return;
        }
        this.publish('panel', {
          title: `Background tasks (${rows.length})`,
          lines: rows.map((t) => {
            const when = t.startedAt ? new Date(t.startedAt).toLocaleTimeString().slice(0, 8) : '';
            const what = String(t.summary || t.description || t.command || t.prompt || '').slice(0, 120);
            return `  ${String(t.status || 'running').padEnd(10)} ${String(t.id || '').padEnd(12)} ${when}  ${what}`;
          }),
        });
      } catch (e) {
        this.publish('notice', { text: `could not list tasks: ${(e && e.message) || e}`, role: 'error' });
      }
    };
    // THE PLUGIN AND SKILL BROWSERS ARE THE WINDOW'S OWN PAGES. A command that opens one from the server would open
    // a second copy of a page the rail already has, so the answer names where it is.
    this.host.openRegistryBrowser = (kind) => {
      this.publish('notice', {
        text: `the ${kind} list is in the window's rail, under ${kind === 'skills' ? 'Skills' : 'Plugins'}`,
        role: 'system',
      });
    };
    // KEYBINDINGS ARE A TERMINAL SURFACE. The window has its own shortcut sheet and remapping a key the terminal
    // will never see is not an operation this process can perform — so the loader runs, and its verdict is reported.
    this.host.refreshKeybindings = () => {
      try {
        const loaded = loadKeybindings();
        return loaded;
      } catch (e) {
        this.publish('notice', { text: `could not read keybindings: ${(e && e.message) || e}`, role: 'error' });
        return { bindings: new Map(), errors: [] };
      }
    };
    // A TEAMMATE IS AN AGENT IN THIS PROCESS, so this is the terminal's own spawner — imported here rather than
    // copied. A member with no agent is a line in a file nobody reads.
    this.host.spawnTeammates = async (teamName, members) => {
      try {
        const { spawnMany } = await import('./team/spawn.js');
        return spawnMany(teamName, members, {
          cfg: this.cfg,
          cwd: this.state.cwd || this.cfg.workspace,
          onEvent: (ev) => {
            if (ev.type === 'start') this.publish('notice', { text: `Teammate ${ev.name} started (${ev.taskId}).`, role: 'system' });
            if (ev.type === 'error') this.publish('notice', { text: `Teammate ${ev.name} failed: ${ev.error}`, role: 'error' });
          },
        });
      } catch (e) {
        this.publish('notice', { text: `could not start teammates: ${(e && e.message) || e}`, role: 'error' });
        return [];
      }
    };
    // THERE IS NO TTY HERE. `/vim` hands the composer to $EDITOR, which needs a terminal this process does not have;
    // the window's own composer is the editor in that sense, so this reports rather than failing silently.
    this.host.editComposerExternal = () => ({
      ok: false,
      saved: false,
      text: '',
      error: 'the external editor needs a terminal — the composer is already an editor here',
    });
    // `/move` HANDS BACK A NEW SESSION. The record, the state and the folder all have to follow, or every later save
    // writes the directory the session was moved away from.
    this.host.replaceSession = (next) => {
      if (!next) return;
      this.record = next;
      this.messages = Array.isArray(next.messages) ? next.messages : [];
      next.messages = this.messages;
      this.state.session = next;
      this.host.session = next;
      this.cfg.workspace = next.workspace || this.cfg.workspace;
      this.state.workspace = next.workspace || this.state.workspace;
      this.state.cwd = next.workspace || this.state.cwd;
      try { this.save(); } catch { /* the move already happened in memory */ }
    };
    this.host.persistState = () => { try { this.save(); } catch { /* best effort */ } };
    // A FULL RELOAD IS A CONFIG RELOAD. Plugins are loaded when this process starts and the window reloads them
    // through its own registry, so the answer is the fresh config plus an empty notice list.
    this.host.reloadConfig = () => {
      try {
        const fresh = resolveConfig();
        Object.assign(this.cfg, fresh);
        return fresh;
      } catch (e) {
        this.publish('notice', { text: `could not reload config: ${(e && e.message) || e}`, role: 'error' });
        return null;
      }
    };
    this.host.reloadPlugins = async () => [];
    // THE STATUS FIELDS A COMMAND PUBLISHES. The terminal's host has a view that carries them; here they are
    // events like everything else, so a `/compact` that reports its queue does not throw for want of a method.
    this.host.pubStatusField = (field, value) => {
      this.publish('status', { field: String(field || ''), value });
    };
  }

  /**
   * Put a question to the window on a command's behalf and hand the answer back to that command.
   *
   * IT ANSWERS THE CALLBACK, NOT THE CALLER. `openPicker` in the terminal returns nothing: the command hands over
   * `onPick` and expects it to run when the reader chooses. So the request goes out and, when the answer arrives,
   * the same callback the terminal would run is called — with the SAME item object, so a command that reads a
   * field off it (`style`, `hit`, `action`) works on both front ends.
   *
   * A DIALOG NOBODY ANSWERS DOES NOT HOLD THE SESSION. If the window closes with a picker still up, the timer
   * fires, the command is told, and `onCancel` runs — which is what the terminal does when the reader presses Esc.
   */
  _ask(spec) {
    const id = `ask${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const kind = spec.kind === 'editor' ? 'editor' : spec.kind === 'form' ? 'form' : 'picker';
    const items = Array.isArray(spec.items) ? spec.items : [];
    this.pendingAsks.set(id, { kind, spec, items });
    if (kind === 'picker') {
      this.publish('picker-request', {
        id,
        title: String(spec.title || ''),
        // LABELS AND SUBTITLES ONLY. A picker item carries callbacks in the terminal, and a callback cannot travel;
        // what the window shows is what it can name, and what it names is the INDEX it sends back.
        items: items.map((it) => ({ label: String((it && it.label) || ''), sub: String((it && it.sub) || '') })),
        searchable: spec.searchable !== false,
        hint: String(spec.hint || ''),
      });
    } else if (kind === 'form') {
      // AN MCP ELICITATION: the server asked the READER a question with a schema. The window draws
      // text / boolean / enum fields from it and answers with the values; this side hands the values
      // back to whoever asked (see settleAsk). A LONG timeout, because the reader answers at their
      // own pace — the same bargain mcp.js's own elicitation hook strikes.
      this.publish('form-request', {
        id,
        title: String(spec.title || ''),
        message: String(spec.message || ''),
        schema: spec.schema || {},
      });
    } else {
      this.publish('editor-request', {
        id,
        title: String(spec.title || ''),
        text: String(spec.text || ''),
        hint: String(spec.hint || ''),
      });
    }
    // THE FORM STAYS OPEN AS LONG AS THE READER NEEDS. A picker and an editor answer in seconds and
    // keep the short timer; a form is a question the server asked the person, and closing it under
    // them hands the server a cancel that was never theirs to give.
    const timeoutMs = kind === 'form' ? ELICITATION_ASK_TIMEOUT_MS : ASK_TIMEOUT_MS;
    const timer = setTimeout(() => {
      if (!this.pendingAsks.has(id)) return;
      this.pendingAsks.delete(id);
      this.publish('notice', { text: 'no answer came from the window', role: 'error' });
      try { if (kind !== 'form') spec.onCancel && spec.onCancel(); } catch { /* the command is already over */ }
    }, timeoutMs);
    if (timer.unref) timer.unref();
    return { id };
  }

  /**
   * Take an answer to `_ask` and run what the command asked for.
   *
   * `index` is a POSITION, not a label: two rows can read the same and only one of them is the one clicked.
   */
  settleAsk(target, payload) {
    const key = String(target || '');
    const pending = this.pendingAsks.get(key);
    if (!pending) return false;
    this.pendingAsks.delete(key);
    const { kind, spec, items } = pending;
    try {
      if (kind === 'picker') {
        if (payload && payload.cancelled) { spec.onCancel && spec.onCancel(); return true; }
        const at = Number(payload && payload.index);
        if (!Number.isInteger(at) || at < 0 || at >= items.length) return true;
        spec.onPick && spec.onPick(items[at], at);
      } else if (kind === 'form') {
        // THE VALUES GO BACK WHOLE. An MCP form's fields arrive as a plain object keyed by property
        // name; cancelling is the reader's answer and reaches the server as `cancel`, never as a
        // missing value the server might read as an empty string.
        if (payload && payload.cancelled) { spec.onCancel && spec.onCancel(); return true; }
        spec.onValues && spec.onValues((payload && payload.values) || {});
      } else {
        if (payload && payload.cancelled) { spec.onCancel && spec.onCancel(); return true; }
        spec.onSave && spec.onSave(String((payload && payload.text) || ''));
      }
    } catch (e) {
      this.publish('notice', { text: `that choice could not be applied: ${(e && e.message) || e}`, role: 'error' });
    }
    return true;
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
   *
   * THE NAME IS WHAT THE READER IS CALLED, and it is the only thing that makes a roster possible: a connection
   * with no name is still a connection, and it is listed as somebody who has not said what to call them.
   */
  attach(socket, name = '') {
    for (const c of this.clients) {
      if (c.socket === socket) {
        // THE NAME CAN ARRIVE LATER. A window connects first and names itself once the reader has been asked,
        // so the label is set again rather than refused.
        if (name) c.name = String(name).slice(0, 40);
        return;
      }
    }
    this.clients.add({ socket, at: Date.now(), name: String(name || '').slice(0, 40) });
  }

  detach(socket) {
    for (const c of this.clients) if (c.socket === socket) this.clients.delete(c);
  }

  /** Who is watching, as a list of names. The host is one of them. */
  get people() {
    const out = [];
    for (const c of this.clients) {
      out.push({ name: c.name || '', at: c.at || 0 });
    }
    return out;
  }

  get attached() {
    return this.clients.size > 0;
  }

  /**
   * Point the Goal tool at THIS conversation.
   *
   * The tool keeps its state in module-level singletons — the same ones `startTUI` fills in for the terminal — so
   * a process that never starts a terminal has no store at all: `getGoal()` answers '', `set` writes nowhere and
   * `clear` finds nothing. Installing the binding here is what makes a goal exist in a desktop session.
   */
  installGoalBinding() {
    const st = this.state;
    const save = () => { try { this.save(); } catch { /* the flag still holds for this turn */ } };
    installGoalStore({
      get: () => st.objective || '',
      set: (goal, owner) => {
        st.objective = String(goal || '');
        st.goalOwner = owner === 'user' ? 'user' : 'agent';
        st.goalPaused = false;
        save();
      },
      owner: () => st.goalOwner || 'agent',
      // STANDING DOWN IS NOT ERASING: `clear` against a user-set goal pauses the loop and leaves the words.
      pause: () => { st.goalPaused = true; save(); },
    });
  }

  /**
   * Run one turn with `text`, through the terminal's own turn loop.
   *
   * Everything the window sees comes from `_onAgentEvent`, which is the `onEvent` the host was
   * given: the same events, in the same order, as a terminal turn. The transcript this session
   * keeps is `runTurn`'s, not a second copy.
   */
  async runTurn(text, opts = {}) {
    if (this.running) {
      this.queue.push(String(text));
      this.publish('status', { status: `queued (${this.queue.length})` });
      return;
    }
    // THE GOAL TOOL NEEDS A STORE, AND THIS PROCESS NEVER INSTALLED ONE.
    //
    // `installGoalStore` is a module-level singleton that `startTUI` sets up for the terminal. This server does not
    // run a terminal, so the Goal tool was reading an empty objective, writing into a no-op, and clearing nothing —
    // a goal in a desktop session simply did not exist, and the model was told it did.
    //
    // Installed per TURN rather than per session: turns are serialised on `this.running`, so the live binding
    // always names the conversation actually running. A per-session install would need the store keyed by id, which
    // is a larger change for the same effect.
    this.installGoalBinding();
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
    // EVERY TOOL RESULT IS A CHANCE TO PUBLISH THE TASK LIST. Background tasks are created by
    // Bash/Agent calls, so a result that LAUNCHED or SETTLED one changed the set; the terminal
    // reads its own store, but a window has no channel for it. A snapshot with each result keeps
    // the window's `@task:` mention list live, which is what `@task:` needs to offer anything.
    if (e.type === 'tool_result' && this.state.agent && this.state.agent.ctx) {
      try {
        const tasks = sortedTasks(this.state.agent.ctx).slice(0, 20).map((t) => ({
          id: t.taskId, kind: t.kind || '', status: t.status || '',
          summary: String(t.summary || t.description || t.command || t.prompt || '').slice(0, 80),
        }));
        payload.tasks = tasks;
      } catch { /* the mention list simply stays empty */ }
    }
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
      //
      // IT READS THE WHOLE RESULT, not the text on the wire. An Edit that produced a diff sends only its first
      // paragraph to the window (the rest is the quoted file the model needs and the reader does not), and
      // judging the SLICE meant an "Error: old_string not found" whose detail sat in the second paragraph came
      // back green. The verdict is about what the tool said, so it is asked of what the tool said.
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
      // THE OBJECTIVE, WHEN ONE IS SET. `/goal` and the Goal tool both change it on the live state, and the record
      // is what a RESUME reads — without these three lines a goal set in the window lived only until the process
      // exited, and a conversation reopened a day later had forgotten what it was working towards.
      if (st) {
        if (typeof st.objective === 'string') this.record.objective = st.objective;
        if (typeof st.goalPaused === 'boolean') this.record.goalPaused = st.goalPaused;
        if (typeof st.goalOwner === 'string') this.record.goalOwner = st.goalOwner;
      }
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
    // Collaboration. `peerServer` is the network listener; `shareToken` is what a peer must present, and it is
    // generated by the window that turns sharing on, never by the one joining.
    this.peerServer = null;
    this.peerPort = 0;
    this.shareToken = '';
    // WHICH CONVERSATION IS BEING SHARED. The window that starts sharing says which one; a peer that connects
    // without naming a conversation gets this one. Empty means nothing is shared yet.
    this.sharedSessionId = '';
    // WHETHER THE ROUTER OPENED A PORT, and by which protocol. Filled in by `listenNetwork`; null until a
    // share is started. See src/forward.js for the three that are tried.
    this.forward = null;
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

  /**
   * Also accept connections on the network, so another window can join this one.
   *
   * THE LOCAL PIPE STAYS A PIPE. This listener authenticates both ends from the shared token alone — a
   * pre-shared key, not a certificate.
   *
   * WHY NOT A CERTIFICATE. A self-signed one only says "this is the machine that made this key", which is worth
   * nothing until the peer compares a fingerprint out of band — and that fingerprint has to reach them somehow,
   * so it travelled inside the link anyway. A shared secret needs no such step: the token is the authority, both
   * sides prove they hold it during the handshake, and a peer without it cannot complete one.
   */
  listenNetwork(port, opts = {}) {
    if (this.peerServer) return Promise.resolve(this.peerPort);
    this.shareToken = String(opts.token || this.shareToken || makeShareToken());
    const psk = pskFromToken(this.shareToken);
    this.peerServer = tls.createServer(
      {
        minVersion: 'TLSv1.2',
        // TLS 1.2 IS THE CEILING, not the floor.
        //
        // `ciphers` only applies to TLS 1.2 and below — TLS 1.3 has its own suites, and PSK there is not one any
        // old Schannel has. A Windows 7 machine negotiated 1.3, failed on a suite it did not have, and the
        // connection died as "Client network socket disconnected before secure TLS connection was established",
        // which reads as a network problem and is not one. Capping the version keeps the handshake on the
        // PSK suites every platform since 2011 understands.
        maxVersion: 'TLSv1.2',
        ciphers: 'PSK',
        pskCallback: () => ({ psk, identity: 'hncode' }),
      },
      (socket) => this._onConnection(socket, { network: true }),
    );
    return new Promise((resolve, reject) => {
      this.peerServer.once('error', reject);
      // ONE FAILED HANDSHAKE IS NOT A DEAD SERVER. A scanner probing the port must not take it down for the peer
      // that is about to connect properly.
      this.peerServer.on('tlsClientError', (err, socket) => {
        try { socket.destroy(); } catch { /* already gone */ }
      });
      this.peerServer.listen(port, '0.0.0.0', async () => {
        this.peerPort = this.peerServer.address().port;
        resolve(this.peerPort);
        // AND ASK THE ROUTER FOR A WAY IN. A listener bound to 0.0.0.0 is reachable from this LAN and from
        // nowhere else until something forwards to it. Three protocols can do that and each router family offers a
        // different one, so all three are tried — see src/forward.js. The result is kept whether it succeeded or
        // not: a share that nobody outside can reach has to say so rather than advertise an address that goes
        // nowhere.
        this.forward = { state: 'asking', port: this.peerPort, via: '', external: '', error: '' };
        try {
          const { openForward } = await import('./forward.js');
          const r = await openForward(this.peerPort);
          this.forward = {
            state: r.ok ? 'open' : 'closed',
            port: this.peerPort,
            via: r.via,
            external: r.external,
            handle: r.handle,
            error: r.error || '',
          };
          process.stderr.write('hncode serve: forward ' + (r.ok
            ? r.via + ' mapped ' + this.peerPort + ' -> ' + (r.external || '?')
            : 'none available: ' + r.error) + '\n');
        } catch (e) {
          this.forward = { state: 'closed', port: this.peerPort, via: '', external: '', error: (e && e.message) || String(e) };
        }
      });
    });
  }

  /**
   * What a peer needs in order to join: where, and the secret it authenticates with.
   *
   * THE ADDRESS HAS TO BE ONE A PEER CAN REACH. `os.hostname()` resolves on the LAN through whatever name
   * service is running and resolves to nothing from outside it, so a reader who wanted to open a port forward had
   * no address to forward. Every interface address is listed, loopback excluded.
   */
  shareInfo() {
    if (!this.peerPort) return null;
    const addresses = [];
    try {
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) {
          if (a && a.family === 'IPv4' && !a.internal) addresses.push(a.address);
        }
      }
    } catch { /* no interfaces: the hostname is all there is */ }
    // NO CERTIFICATE TRAVELS. The token is the whole of what a peer needs beyond the address: the TLS handshake
    // proves both sides hold it, and the frame cipher is keyed from it. There is nothing to pin because there is
    // no identity document — only a secret to hold.
    return {
      port: this.peerPort,
      token: this.shareToken,
      host: os.hostname(),
      addresses,
      // HOW MANY ARE IN. A shared conversation with nobody joined looks exactly like one in use, and that is
      // the one thing a sharer wants to know.
      peers: peersOf(this),
      // WHICH CONVERSATION IS SHARED, so the window can say what it is offering before anybody connects.
      sessionId: this.sharedSessionId,
      // WHETHER THE ROUTER OPENED A DOOR. `state` is 'asking' while the call is in flight, 'open' once a
      // mapping exists — with `via` naming the protocol that answered — and 'closed' when none did, in which
      // case `error` says what each of them replied and the address to send is the LAN one rather than a public
      // one that goes nowhere.
      forward: this.forward || { state: 'off', via: '', error: '', external: '' },
    };
  }

  /** Stop accepting peers, leaving the local pipe alone. */
  closeNetwork() {
    // TAKE THE MAPPING BACK DOWN. A rule left behind is a port on the router pointing at a listener that no
    // longer exists — small, but it is not ours to leave, and a reader who stops sharing expects the door shut.
    if (this.forward && this.forward.state === 'open' && this.forward.handle) {
      const { port, via, handle } = this.forward;
      import('./forward.js').then(({ closeForward }) => closeForward(port, via, handle)).catch(() => { /* expires on its own */ });
    }
    this.forward = null;
    if (this.peerServer) { try { this.peerServer.close(); } catch { /* gone */ } }
    this.peerServer = null;
    this.peerPort = 0;
    this.shareToken = '';
    // AND THE CONVERSATION IT WAS SHARING. A share that has stopped is not offering a conversation, and leaving
    // the id behind would have the next peer walk into the one that was shared before.
    this.sharedSessionId = '';
    // EVERY PEER IS DROPPED, not only the listener. Closing the server stops NEW connections; the ones already
    // open kept their key and could go on reading and writing the conversation after the reader had pressed
    // "stop sharing" — the one thing that action is supposed to mean. The key is cleared above, so a dropped
    // peer cannot reconnect either.
    for (const socket of [...this.conns]) {
      if (!socket._hncodePeer) continue;
      try { socket.destroy(); } catch { /* already gone */ }
      this.conns.delete(socket);
    }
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

    // A PEER THAT DOES NOT NAME A CONVERSATION JOINS THE ONE THAT IS ALREADY HERE. The peer connects to the
    // window that is sharing, and that window is in the middle of a conversation — a new empty one would have
    // been a second conversation that looked like the first, and the peer would have watched nothing.
    if (!key) {
      for (const live of this.sessions.values()) {
        if (live.attached || live.running || live.messages.length) return live;
      }
    }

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
    // AND ITS OWN KEY, when the provider declared a pool. Two conversations on the same provider then
    // split the quota instead of racing for it; the draw is by id, so the session keeps its key across
    // restarts and its cache prefix stays warm.
    own.apiKey = pickApiKey(own, record.id);
    const live = new LiveSession({ cfg: own, record });
    this.sessions.set(record.id, live);
    if (key && key !== record.id) this.sessions.set(key, live);
    return live;
  }

  _onConnection(socket, connOpts = {}) {
    socket.setNoDelay(true);
    // MARKED SO `closeNetwork` CAN FIND IT. Stopping the share has to drop the peers that are already connected,
    // and the local pipe must survive it — so the two kinds of connection are told apart here, once.
    socket._hncodePeer = connOpts.network === true;
    let buf = '';
    let bound = null;   // the session this connection is watching

    // A NETWORK CONNECTION IS ENCRYPTED, AND THE TOKEN IS NEVER SENT.
    //
    // The local pipe belongs to the window that owns this server and needs no credential. The network listener
    // is reachable by anybody on the LAN, and what it serves is a live conversation — prompts, tool output, file
    // paths. So this side offers a nonce first; the client answers with an HMAC over it, both derive the same
    // key, and from then on every message in either direction is a sealed frame.
    const needsAuth = connOpts.network === true;
    let sessionKey = null;
    let seqIn = 0;
    let seqOut = 0;
    const nonce = needsAuth ? makeNonce() : null;

    const writeLine = (obj) => {
      try { socket.write(JSON.stringify(obj) + '\n'); } catch { /* the socket is gone */ }
    };

    // EVERY OUTGOING MESSAGE GOES THROUGH HERE, replies and events alike, so this is the one place a frame is
    // sealed. Before the handshake completes there is nothing to seal with, and only the handshake is written.
    const send = (obj) => {
      if (!sessionKey) { writeLine(obj); return; }
      seqOut += 1;
      writeLine({ type: 'enc', seq: seqOut, data: seal(sessionKey, seqOut, JSON.stringify(obj)) });
    };

    const reply = (id, ok, result, error) => {
      send(ok ? { type: 'reply', id, ok: true, result } : { type: 'reply', id, ok: false, error });
    };

    if (needsAuth) {
      writeLine({ type: 'hello', nonce: nonce.toString('base64'), v: 1 });
      // A CONNECTION THAT NEVER GETS PAST THE HANDSHAKE does not hold a slot forever.
      const giveUp = setTimeout(() => {
        if (!sessionKey) { try { socket.destroy(); } catch { /* gone */ } }
      }, 15_000);
      if (giveUp.unref) giveUp.unref();
      socket.on('close', () => clearTimeout(giveUp));
    }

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

        // THE HANDSHAKE COMES FIRST AND IS NOT ENCRYPTED — there is no key yet.
        if (msg.type === 'auth') {
          if (!needsAuth) { writeLine({ type: 'authed', ok: true }); continue; }
          if (sessionKey) { writeLine({ type: 'authed', ok: true }); continue; }
          const expect = deriveFromToken(this.shareToken, nonce);
          if (!proofMatches(expect.proof, msg.proof)) {
            // No detail: a wrong token and a malformed proof are the same answer to a guesser.
            writeLine({ type: 'authed', ok: false });
            try { socket.destroy(); } catch { /* gone */ }
            return;
          }
          sessionKey = expect.key;
          writeLine({ type: 'authed', ok: true });
          continue;
        }

        // EVERYTHING ELSE REQUIRES A KEY. A peer that skips the handshake learns only that it is not allowed in.
        if (needsAuth && !sessionKey) { writeLine({ type: 'error', error: 'not authenticated' }); continue; }

        if (msg.type === 'enc') {
          // SEQUENCE NUMBERS ARE CHECKED, NOT ASSUMED. A replayed or reordered frame fails to open, and so does
          // one carrying a number this side has already seen.
          const seq = Number(msg.seq);
          if (!Number.isInteger(seq) || seq <= seqIn) { writeLine({ type: 'error', error: 'bad sequence' }); continue; }
          const plain = open(sessionKey, seq, msg.data);
          if (plain === null) { writeLine({ type: 'error', error: 'bad frame' }); continue; }
          seqIn = seq;
          try { msg = JSON.parse(plain); } catch { send({ type: 'error', error: 'not JSON' }); continue; }
        }

        const bad = validateRequest(msg);
        if (bad) { reply(msg && msg.id, false, null, bad); continue; }
        this._handle(socket, msg, {
          // BOTH ARGUMENTS. Taking only the id dropped the folder the window chose, one level
          // below every caller that passed it correctly.
          //
          // AND THE SHARED SESSION, when the caller names none. A peer connects to the host without saying
          // which conversation it wants — it wants the one being shared — so the server answers with the id the
          // window named when it started sharing.
          open: (id2, workspace2, name2) => {
            const want = id2 || this.sharedSessionId;
            bound = this.open(want, workspace2);
            bound.attach(socket, name2);
            return bound;
          },
          reply,
          send,
          get bound() { return bound; },
        });
      }
    });

    const drop = () => {
      if (bound) {
        bound.detach(socket);
        // THE ROSTER CHANGES WHEN SOMEBODY LEAVES, and every other window has to hear it. Without this a name
        // stayed on the list of whoever was left until they happened to reopen the sheet, and a reader who saw
        // two people in the room and sent something to one of them was talking to nobody.
        try { bound.publish('people', { people: bound.people }); } catch { /* the socket is already gone */ }
      }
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
        const live = ctx.open(msg.sessionId || '', msg.workspace, msg.name);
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
          // WHAT WAS SAID IN THE ROOM before this peer arrived, so a late joiner follows the conversation
          // instead of walking into the middle of it.
          chat: Array.isArray(live.chatLog) ? live.chatLog : [],
          // WHO IS HERE. The names are what the reader typed, so a roster is only as good as what people call
          // themselves.
          people: live.people,
        });
        return;
      }
      case 'set_name': {
        // THE READER SAID WHAT TO CALL THEM. A window connects before the reader has been asked, so the name
        // usually arrives after the connection — and a roster that cannot be renamed is a roster of blanks.
        const live = session();
        live.attach(socket, msg.name);
        ctx.reply(msg.id, true, true);
        // EVERYONE ELSE SEES THE NEW NAME. A roster that only the person who typed it can see is not a roster.
        live.publish('people', { people: live.people });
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
      case 'chat': {
        // A LINE FOR THE OTHER PEOPLE, NOT FOR THE MODEL. Published as an event and kept in a short ring so a peer
        // who joins knows what was just said — but it never enters the transcript the model reads.
        const live = session();
        const text = String(msg.text || '').slice(0, 2000);
        if (!text.trim()) { ctx.reply(msg.id, false, null, 'chat needs a text'); return; }
        const line = {
          id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          from: String(msg.from || '').slice(0, 40) || 'someone',
          text,
          at: Date.now(),
          mentions: mentionsIn(text),
        };
        live.chatLog = Array.isArray(live.chatLog) ? live.chatLog : [];
        live.chatLog.push(line);
        // A ROOM KEEPS RECENT HISTORY, NOT AN ARCHIVE. Fifty lines is what a late joiner needs to follow what they
        // walked into; past that nobody scrolls.
        if (live.chatLog.length > 50) live.chatLog.splice(0, live.chatLog.length - 50);
        live.publish('chat', line);
        ctx.reply(msg.id, true, line);
        return;
      }
      case 'undo': {
        // THE CONVERSATION GOES BACK, AND THE FILES WITH IT.
        //
        // A RUNNING TURN MUST NOT BE CUT UNDER ITSELF. The truncation races the turn's own writes, so a rewind
        // that lands mid-turn corrupts both; the request is refused with a reason instead of half-succeeding.
        const live = session();
        if (live.running) { ctx.reply(msg.id, false, null, 'a turn is running — stop it first'); return; }
        const count = Math.max(1, Number(msg.count) || 1);
        const msgs = Array.isArray(live.messages) ? live.messages : [];
        // REAL PROMPTS ONLY. Harness-generated user rows (compaction handoffs, truncation nudges) must not count,
        // or the rewind lands between them and cuts away work the reader did not choose. `isRealUserPrompt` is the
        // terminal's predicate, imported rather than re-guessed.
        const promptIdx = [];
        for (let i = 0; i < msgs.length; i++) if (isRealUserPrompt(msgs[i])) promptIdx.push(i);
        if (!promptIdx.length) { ctx.reply(msg.id, false, null, 'nothing to undo'); return; }
        const safeCount = Math.min(count, promptIdx.length);
        // THE INDEX OF THE PROMPT TO CUT BACK TO: the one `safeCount` prompts from the end.
        const cutAt = promptIdx[promptIdx.length - safeCount];
        // Rewind the files FIRST, while the message list still describes what happened: `rewind` reads its own
        // per-turn record and does not care about the transcript, so the order only matters for the notice.
        const rewound = rewindFiles(live.record.id, safeCount);
        live.messages = msgs.slice(0, cutAt);
        live.record.messages = live.messages;
        if (Array.isArray(live.record.transcript)) {
          live.record.transcript = live.record.transcript.filter((ev) => eventBeforeCut(ev, cutAt));
        }
        if (Array.isArray(live.record.shellHistory)) {
          live.record.shellHistory = live.record.shellHistory.filter((ev) => eventBeforeCut(ev, cutAt));
        }
        try { live.save(); } catch { /* the truncation still happened in memory */ }
        ctx.reply(msg.id, true, {
          count: safeCount,
          messages: live.messages,
          restored: rewound.restored.length,
          deleted: rewound.deleted.length,
          failed: rewound.failed,
          note: describeRewind(rewound),
        });
        return;
      }
      case 'dispatch': {
        // A SLASH COMMAND, RUN THE WAY THE TERMINAL RUNS IT. `dispatch` is the terminal's own function and this
        // host answers the calls it makes, so `/init` writes an AGENTS.md through the same prompt the terminal
        // would send and `/version` prints the same string — instead of a second implementation here that drifts.
        //
        // ANSWERED IMMEDIATELY, like `submit`: a command can start a turn, and a reply that waited for it would
        // hold the connection for minutes. The command's output arrives as `notice` events.
        const live = session();
        // ONE COMMAND AT A TIME. Two overlapping commands would both rewrite the same history — `/compact` twice
        // in a row, or `/compact` while `/init` is still running — and the second would work on a transcript the
        // first had already replaced. Refused with a reason rather than queued: a command is a decision the reader
        // made now, and running it against a transcript that no longer exists is worse than asking them to wait.
        if (live.running) {
          ctx.reply(msg.id, false, null, 'a turn or command is already running — stop it first');
          return;
        }
        ctx.reply(msg.id, true, null);
        void (async () => {
          // A COMMAND OWNS THE SESSION WHILE IT RUNS. `/compact` sets `state.running` inside the terminal's own
          // dispatch, but `LiveSession.running` is the field THIS side reads — the one the window turns into
          // "busy", the one `undo` refuses under, and the one that makes a message typed meanwhile queue instead
          // of starting a turn on top of the history being rewritten. Without this the window showed an idle
          // session during a compaction and the next message landed in the middle of it.
          const wasRunning = live.running;
          live.running = true;
          live.publish('status', { status: 'running' });
          try {
            const { dispatch } = await import('./tui.js');
            await dispatch(`/${String(msg.cmd || '').replace(/^\/+/, '')}`, String(msg.arg || ''),
              live.state, live.cfg, live.record, live.host, (text) => live.runTurn(String(text || '')), null);
          } catch (e) {
            live.publish('notice', {
              text: `/${msg.cmd} could not run here: ${(e && e.message) || e}`,
              role: 'error',
            });
          } finally {
            live.running = wasRunning;
            live.publish('status', { status: live.running ? 'running' : 'idle' });
            // AND RELEASE ANYTHING TYPED WHILE THE COMMAND RAN. `runTurn` drains this queue in its own finally, but
            // a command does not go through `runTurn` — so a message queued behind `/compact` (which queues because
            // the session looked busy) would have waited for the reader to press Enter again. The command is over;
            // the queue is what runs next.
            if (!live.running) {
              const next = live.queue.shift();
              if (next) void live.runTurn(next);
            }
          }
        })();
        return;
      }
      case 'interrupt': {
        const live = session();
        ctx.reply(msg.id, true, live.interrupt());
        return;
      }
      case 'pick':
      case 'editor_save':
      case 'form_save': {
        // THE WINDOW ANSWERED THE DIALOG A COMMAND PUT UP. `target` names which request it answers; an answer to a
        // dialog that has already timed out is refused rather than applied to whatever took its place.
        const live = session();
        const took = live.settleAsk(msg.target, msg);
        ctx.reply(msg.id, true, took);
        return;
      }
      case 'background': {
        // THE TERMINAL'S Ctrl+B, reachable from the window.
        //
        // A foreground command that has been running a while is holding the turn, and the only way out used to be
        // in the terminal: `ctx._foreground.detach()` is the hook the Bash tool installs, and nothing on this path
        // called it. The command keeps running and becomes a task; the turn continues.
        // THE HOOK IS ON THE AGENT'S CONTEXT, not the session state: the Bash tool installs it on the object
        // it is handed, and `state.agent.ctx` is that object. Reading `live.state._foreground` found nothing.
        const live = session();
        const fg = live.state.agent && live.state.agent.ctx && live.state.agent.ctx._foreground;
        const okB = !!(fg && typeof fg.detach === 'function');
        if (okB) { try { fg.detach(); } catch { /* the command finished on its own */ } }
        ctx.reply(msg.id, true, okB);
        return;
      }
      case 'share_start': {
        // OPEN THIS CONVERSATION TO A PEER. The listener lives here because the turn does: a peer that joined
        // this window must reach the same conversation, not start a second one.
        //
        // WHICH CONVERSATION IS SHARED. The window says so, and the server remembers: it holds several
        // conversations at once, and a peer that bound to the wrong one would be reading something nobody meant
        // to share. Without this the server guessed — it took whichever session looked busiest, which is how a
        // peer ended up in an empty conversation while the shared one sat beside it.
        // THE CONVERSATION THE CALLER IS BOUND TO, unless it named another. `session()` is the session this
        // connection has open — which is the one the window is showing, because opening a conversation is what
        // binds it. Taking only `msg.sessionId` meant a share started before any session was named pointed at
        // nothing, and the peer that joined it had no conversation at all.
        this.sharedSessionId = String(msg.sessionId || '') || (ctx.bound ? ctx.bound.record.id : '');
        //
        // NO CERTIFICATE. Both ends authenticate each other from the token the link carries, during the TLS
        // handshake, so there is nothing for the window to hand over beyond the port it wants.
        this.listenNetwork(msg.port || 0, { token: msg.token || '' })
          .then((boundPort) => {
            ctx.reply(msg.id, true, this.shareInfo());
            process.stderr.write('hncode serve: sharing on port ' + boundPort
              + (this.sharedSessionId ? ' session ' + this.sharedSessionId : '') + '\n');
          })
          .catch((e) => ctx.reply(msg.id, false, null, (e && e.message) || String(e)));
        return;
      }
      case 'share_stop': {
        this.closeNetwork();
        ctx.reply(msg.id, true, true);
        return;
      }
      case 'share_info': {
        // WHAT A PEER SHOWS ABOUT THIS SERVER: the current session, its model, and whether a turn is running.
        // The window that joined draws the same rows it draws locally, so this is the one shape it needs.
        const live = session();
        ctx.reply(msg.id, true, {
          sessionId: live.record.id,
          title: live.record.title || '',
          workspace: live.record.workspace || '',
          model: live.cfg && live.cfg.model ? live.cfg.model : '',
          // THE MODEL IS THE SERVER'S TO DECIDE. A peer follows it rather than choosing: one conversation has one
          // model, and two windows disagreeing about it would send the next turn somewhere neither expected.
          effort: (live.state && live.state.effort) || '',
          mode: (live.state && live.state.mode) || 'ask',
          running: !!live.state.running,
          // THE MODEL LIST, so a peer's picker shows what THIS server can actually run. The peer's own
          // config describes ITS machine, which is a different set of providers — a menu drawn from it
          // offered models the shared turn would never use. Same shape the desktop's `models:read`
          // answers: id, label, effortLevels, provider.
          models: (() => {
            const cfgModels = (live.cfg && live.cfg.raw && live.cfg.raw.models) || {};
            const out = [];
            const seenIds = new Set();
            for (const [key, entry] of Object.entries(cfgModels)) {
              const e = entry && typeof entry === 'object' ? entry : {};
              const efforts = Array.isArray(e.efforts) ? e.efforts.filter(Boolean).slice() : [];
              const alwaysOn = e.always_thinking === true || e.alwaysThinking === true;
              let levels = [];
              if (efforts.length) {
                levels = alwaysOn || efforts[0] === 'off' ? efforts : ['off', ...efforts];
              } else if (e.reasoning !== false && e.thinking !== false) {
                levels = alwaysOn ? ['on'] : ['off', 'on'];
              }
              seenIds.add(key);
              out.push({ id: key, label: e.display_name || key, effortLevels: levels, provider: e.provider || key.split('/')[0] });
            }
            const cur = live.cfg && live.cfg.model;
            if (cur && !seenIds.has(cur)) {
              out.unshift({ id: cur, label: cur, effortLevels: ['off', 'on'], provider: cur.split('/')[0] });
            }
            return out;
          })(),
          // THE TRANSCRIPT AS ROWS, not the stored records. A joining window draws what this returns, and the
          // raw records are the wrong shape for that: a tool result has to be resolved against the call that
          // produced it, and the system messages are not part of the conversation. One function builds this, the
          // same one the desktop's own session page uses, so the two cannot disagree about a message.
          ...(() => {
            const page = transcriptRows(live.messages, { limit: 400 });
            return { messages: page.rows, totalMessages: page.total };
          })(),
          // WHAT WAS SAID IN THE ROOM before this peer arrived, so a late joiner follows the conversation instead
          // of walking into the middle of it.
          chat: Array.isArray(live.chatLog) ? live.chatLog : [],
          // WHO IS HERE, so the joined window opens a roster that is already filled in.
          people: live.people,
          // WHAT THE ROUTER DID. The HOST polls this after `share_start` to learn whether the port-forward call
          // opened a port — that call takes seconds, and the dialog was answered before it finished.
          forward: this.forward || { state: 'off', via: '', error: '', external: '' },
          port: this.peerPort || 0,
          addresses: this.shareInfo().addresses,
        });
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
      case 'set_flag': {
        // THE FOUR MODE FLAGS, ON THE LIVE SESSION. `set_mode` covers the permission mode; these change which
        // tools the model is offered and live on the record. The window writes the file too, but the server's own
        // `record` is what a turn actually reads — so the flag has to arrive here or the next turn overwrites the
        // file with the value it remembers, and the toggle in the window undoes itself a second later.
        const live = session();
        const flag = String(msg.flag || '');
        if (!['plan', 'focus', 'swarm', 'ptcMode'].includes(flag)) {
          ctx.reply(msg.id, false, null, 'unknown flag: ' + flag);
          return;
        }
        const on = !!msg.value;
        live.record[flag] = on;
        live.state[flag] = on;
        // THE THREE MODES ARE MUTUALLY EXCLUSIVE, exactly as in the terminal: turning one on turns the other two
        // off, because they change which tools the model is offered and two at once is a set neither describes.
        if (on && flag !== 'ptcMode') {
          for (const other of ['plan', 'focus', 'swarm']) {
            if (other === flag) continue;
            live.record[other] = false;
            live.state[other] = false;
          }
        }
        live.save();
        ctx.reply(msg.id, true, {
          plan: !!live.state.plan, focus: !!live.state.focus,
          swarm: !!live.state.swarm, ptcMode: !!live.state.ptcMode,
        });
        return;
      }
      case 'set_goal': {
        // THE OBJECTIVE, on the live session. `/goal` writes the file too, but the server's copy of the record is
        // what a turn reads — so a goal set while the session is open has to arrive here or the next save puts the
        // remembered value back and the reader's /goal appears to have been ignored.
        const live = session();
        if (typeof msg.goal === 'string') {
          live.record.objective = msg.goal;
          live.state.objective = msg.goal;
          // AN OBJECTIVE THE READER WROTE BELONGS TO THEM: the Goal tool refuses to replace or clear one, so this
          // is what marks it as not the agent's to change. An empty goal leaves no owner behind.
          const owner = String(msg.owner || (msg.goal.trim() ? 'user' : 'agent'));
          live.record.goalOwner = owner;
          live.state.goalOwner = owner;
          // A DIFFERENT OBJECTIVE STARTS THE ROUND COUNT OVER, so the transcript's "continuing (n)" is about the
          // goal that is set now and not the one before it.
          if (live.state._goalSeen !== msg.goal) {
            live.state._goalRounds = 0;
            live.state._goalSeen = msg.goal;
          }
        }
        if (typeof msg.paused === 'boolean') {
          live.record.goalPaused = msg.paused;
          live.state.goalPaused = msg.paused;
        }
        live.save();
        ctx.reply(msg.id, true, {
          goal: String(live.state.objective || ''),
          owner: String(live.state.goalOwner || 'agent'),
          paused: !!live.state.goalPaused,
        });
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
  // THE ELICITATION ROUTE. A server's question goes to the conversation the reader is LOOKING AT —
  // the live session that is attached, or the only one running when none is attached, which is the
  // same rule the window uses to decide who a notice belongs to. No live session answers `cancel`.
  setElicitationHook(async (req) => {
    const live = [...server.sessions.values()].find((s) => s.attached) || null;
    if (!live) return { action: 'cancel' };
    return new Promise((resolve) => {
      live._ask({
        kind: 'form',
        title: req.server ? `${req.server} is asking` : 'A question',
        message: req.message,
        schema: req.requestedSchema,
        onValues: (values) => resolve({ action: 'accept', content: values }),
        onCancel: () => resolve({ action: 'cancel' }),
      }).id;
    });
  });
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
