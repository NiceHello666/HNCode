// The pieces a running session needs that are not the display.
import { usagePercent } from './format.js';
import {
  StreamBuffer, StreamOp,
} from './stream-buffer.js';

/** The parts of a session that outlive any one turn. */
export class SessionHost {
  constructor({ state, cfg, session, view, onEvent } = {}) {
    this.state = state;
    this.cfg = cfg;
    this.session = session;
    this.view = view;
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};

// One buffer for the whole session rather than one per turn: the pacing it does is about the
    this.streamBuf = new StreamBuffer();
    this._recorder = null;

// Where revealed text goes. Three callbacks rather than an event, because this is not a
    this.appenders = {
      assistant: () => {},
      reasoning: () => {},
      settleReasoning: () => {},
    };
  }

/** Where `recordTranscriptRow` writes. */
  setRecorder(fn) {
    this._recorder = typeof fn === 'function' ? fn : null;
    return this;
  }

  /** Drain whatever the stream buffer is holding. Idempotent. */
  flushStream() {
    const ops = this.streamBuf.flush();
    const applied = this.applyStreamOps(ops);
    this.releaseHeldTables();
    return applied;
  }

/** Put back every table tail a streaming bubble is holding. */
  releaseHeldTables() {
    const chat = this.state && this.state.chat;
    if (!Array.isArray(chat)) return;
// ONLY THE TAIL IS LIVE. The holdback is applied to the streaming bubble, which is always at
    for (let i = chat.length - 1; i >= 0; i--) {
      const row = chat[i];
      if (!row || row.role !== 'assistant') continue;
      if (row._heldFrom > 0) {
        row._heldFrom = 0;
        row._cache = null;   // the visible text grew: the row cache must re-render
      }
      // Only the newest assistant bubble can carry a hold.
      break;
    }
  }

/** Apply the ops the buffer hands back. */
  applyStreamOps(ops) {
    if (!ops || !ops.length) return false;
    const a = this.appenders;
    for (const o of ops) {
// Text and reasoning go to DIFFERENT appenders
      if (o.op === StreamOp.Text) a.assistant(o.text);
      else if (o.op === StreamOp.Reasoning) a.reasoning(o.text);
      else if (o.op === StreamOp.CloseReasoning) a.settleReasoning();
    }
    return true;
  }

/** Append a row to the persisted DISPLAY history. */
  recordTranscriptRow(msg) {
    if (!this.session) return;
    if (this.state.saveHistory === false) return;
    if (!this._recorder) return;
    try { this._recorder(this.session, msg, this.state); } catch { /* history is not worth a turn */ }
  }

/** The canonical shape of a message. */
  normalizeMsg(m) {
    const msg = { ...(m || {}) };
    if (msg.text == null && msg.content != null) msg.text = String(msg.content);
    if (msg.content == null && msg.text != null) msg.content = msg.text;
    if (msg.role === 'tool' && msg.failed === undefined && typeof msg.text === 'string') {
      msg.failed = /^Error\b|^Cannot read\b|^Edit rejected/.test(msg.text);
    }
    return msg;
  }

/** Close the pending reasoning row. */
  settleThinking() {
    const t = [...(this.state.chat || [])].reverse().find((m) => m.role === 'thinking' && m.pending);
    if (t) t.pending = false;
  }

/** Add `n` to the turn's output-token estimate. */
  countOutputTokens(n) {
    const add = Number(n) || 0;
    if (add <= 0) return;
    const st = this.state;
    st.turnOutputEstimate = (st.turnOutputEstimate || 0) + add;
// SETTLED + ESTIMATE, not the estimate alone: a turn makes one request per step, and
    st.turnOutputTokens = Math.round((st.turnOutputSettled || 0) + st.turnOutputEstimate);
  }

  /** Whether tools may touch paths outside the workspace. Read live off config. */
  externalAllowed() {
    return !!(this.cfg && this.cfg.allowExternal);
  }

/** Write the session's live switches back to the record. */
  persistState() {
    const s = this.session;
    if (!s) return;
    const st = this.state;
    s.mode = st.mode;
    s.plan = !!st.plan;
    s.planPath = st.planPath || null;
    s.focus = !!st.focus;
    s.swarm = !!st.swarm;
    s.todos = st.todos || [];
    // THE QUEUE TRAVELS WITH THE SESSION. A line typed while a turn ran was held in memory only, so a restart lost
    // it — the reader had already decided what to say next and had nothing to show for it.
    s.queued = Array.isArray(st.queued) ? st.queued.slice() : [];
    // PREWALK is session state like focus/swarm: a resumed session keeps the arm and the handoff.
    s.prewalk = !!st.prewalk;
    s.prewalkUsed = !!st.prewalkUsed;
    s.prewalkFrom = st.prewalkFrom || '';
    s.prewalkInto = st.prewalkInto || '';
    // AUTORESEARCH travels with the session so a resumed loop continues where it stopped.
    s.autoresearch = st.autoresearch || null;
    // VIBE MODE is per-SESSION like swarm: a resumed session comes back as the director.
    s.vibe = !!st.vibe;
    return s;
  }

/** The one place the context gauge is set. */
  setCtxTokens(tokens, max, opts = {}) {
    const st = this.state;
    if (!st) return;
    if (opts.fromEstimate && st.ctxReportedOnce) return;   // a report outranks every estimate
    const n = Math.max(0, Number(tokens) || 0);
    st.ctxTokens = n;
    if (opts.reported) {
      st.ctxReportedOnce = true;
      st.ctxSource = 'provider';
      if (this.session) { this.session.ctxTokens = n; this.session.ctxReportedOnce = true; }
    } else if (opts.fromEstimate) {
      st.ctxSource = 'estimate';
    }
    if (Number.isFinite(max) && max > 0) st.ctxMax = max;
    // THE SHARED FUNCTION, not a second formula: `usagePercent` rounds up, and two spellings of
    // the same ratio disagree by a percent on identical numbers.
    st.ctxPercent = usagePercent(n, st.ctxMax || 1);
    if (!Array.isArray(st.tokenHistory)) st.tokenHistory = [];
    const h = st.tokenHistory;
    if (h[h.length - 1] !== n) {
      h.push(n);
      if (h.length > 240) h.splice(0, h.length - 240);
    }
  }

/** The history just got SHORTER, so a provider report describes a request that no longer exists. */
  noteCtxAfterShrink(tokens) {
    const st = this.state;
    if (st) {
      st.ctxReportedOnce = false;
      st.ctxSource = 'estimate';
    }
    if (this.session) this.session.ctxReportedOnce = false;
    this.setCtxTokens(Number(tokens) || 0, null, { fromEstimate: true });
  }
/** Name the session from its first exchange. */
  async generateTitle(userText, { makeTitle } = {}) {
    if (!this.session) return '';
    if (this.session.title) return this.session.title;
    if (typeof makeTitle !== 'function') return '';
    const asked = String(userText || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!asked) return '';
    try {
      const title = await makeTitle(asked, this.cfg);
      if (title && !this.session.title) {
        this.session.title = String(title).slice(0, 80);
        this.view.syncChat && this.view.syncChat(this.state.chat || []);
      }
      return this.session.title || '';
    } catch {
      // The caller counts attempts; a throw here would end a turn over a label.
      return '';
    }
  }
}

/** The op kinds the buffer emits, re-exported so a consumer does not import two modules. */
export const HOST_STREAM_OPS = StreamOp;
