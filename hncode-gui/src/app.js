// HNCode GUI renderer.
//
// The message list is built from two sources and they are kept strictly apart:
//   1. history — read from the session JSON when a session is opened
//   2. live — events from a running `hncode --output-format stream-json` child
// A turn appends to the LIVE list; when it ends, the history is re-read so the two never
// disagree about what was saved.

import { t, setLang, getLang } from './i18n.js';
// NUMBER AND TIME FORMATTING COMES FROM THE CLI's own module, so a token count cannot read
// two ways in the terminal and the window. The local copies this replaces disagreed with it:
// 999999 printed as "1000.0k", which is a unit that does not exist.
import { fmtTokens } from '../../src/format.js';
// THE FINISHED-LIST RULE COMES FROM THE TERMINAL: a saved session whose todos are all done
// shows no panel, there or here — the same predicate, not two opinions about what "over" means.
import { todosAllComplete } from '../../src/panels.js';
import { createCommandRunner, NATIVE_COMMANDS } from './command-runner.js';
import { createSessionActions } from './session-actions.js';
import { createCapture } from './capture.js';
import { createMention } from './mention.js';
import { createQuestionDialog } from './questions.js';
import { renderMarkdown } from './markdown.js';
import { createProviderPane } from './providers.js';

const $ = (sel) => document.querySelector(sel);
// UNHANDLED REJECTION GUARD.
//
// Two dozen click handlers await an IPC call, and `invoke` rejects when the handler throws —
// a settings write that cannot reach the disk, a dialog the main process could not open. Without
// a sink those became unhandled rejections: the click did nothing and the console kept a stack
// nobody reads. The specific handlers that can act on the failure catch it themselves; this is
// the net under the rest, and it says so on screen instead of staying silent.
window.addEventListener('unhandledrejection', (e) => {
  const msg = (e.reason && e.reason.message) || String(e.reason || '');
  e.preventDefault();
  try { showContextNotice(t('error.unexpected', { msg })); } catch { /* before the DOM exists */ }
});

// THE SYNCHRONOUS HALF OF THE SAME GUARD.
//
// A throw inside a click handler reaches the console and nowhere else. The specific handlers
// that can do something about a failure catch it; this says so on screen for the rest, and
// leaves the page running — the terminal keeps going through the same class of fault.
window.addEventListener('error', (e) => {
  if (!e || !e.message) return;   // a resource that failed to load, not a fault
  const msg = (e && e.message) || String((e && e.error) || '');
  try { showContextNotice(t('error.unexpected', { msg })); } catch { /* before the DOM exists */ }
});

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const state = {
  sessions: [],
  // THE OBJECTIVE, as the agent or the user set it. Empty until a goal event arrives.
  goal: '',
  goalOwner: 'agent',
  // The last context event, for the stats panel while a turn runs.
  ctxTokens: 0,
  ctxMax: 0,
  currentId: null,
  messages: [],        // display rows: { role, text, tools:[], streaming }
  activeTurn: false,
  // WHICH session the running turn belongs to. `activeTurn` alone is global, so switching
  // away from a running session left the composer showing "working" forever: the turn-done
  // handler returns early for a session that is no longer current, and nothing else cleared it.
  turnSessionId: null,
  approval: null,      // { id, name, args }
  theme: 'auto',          // read from hncode's config on boot; there is no local copy
  onboarded: localStorage.getItem('hncode.onboarded') === '1',
  commands: [],
  commandIndex: 0,
  commandMatches: [],
  systemTheme: 'light',
  models: { models: [], current: '', effort: '' },
  selectedModel: '',
  selectedEffort: '',
  // Which setting the model menu writes: 'model' | 'subagent_model' | 'secondary_model'.
  modelSlot: 'model',
  workspace: '',       // the folder a NEW session will run in
  permission: localStorage.getItem('hncode.permission') || 'ask',   // UI state, like the TUI
  sessionShown: 0,     // how many rail rows have been drawn, for paging
  modelSub: null,      // which submenu is open beside the model root: 'Model' | 'Effort' | null
  queued: [],          // lines typed while a turn runs, sent when it ends
  // Queued lines, parked per session: switching away and back must not lose work that was
  // already written. Only an explicit new session discards one.
  queuesBySession: new Map(),
  // THE COMPOSER'S OWN DRAFT, parked the same way. A half-written message is the same kind of
  // work as a queued line and was lost on every switch: the box belonged to the window, not to
  // the conversation it was being written for.
  draftsBySession: new Map(),
  // Extra folders the read tools may reach, the window's form of /add-dir. Session-scoped:
  // the terminal offers to remember one in config.toml, and that is where a permanent list lives.
  addDirs: [],
  // Composer history position: -1 means "not browsing", and the draft is stashed beside it so
  // ArrowDown at the newest entry returns what was being typed.
  historyIdx: -1,
  historyDraft: '',
  // Read before anything writes them; declared so their meaning does not depend on what
  // `undefined` happens to do in each comparison.
  approvalTimer: null,
  pinnedToBottom: true,
  _paintedSession: null,
  cfg: null,
  historyStart: 0,
  historyTotal: 0,
  loadingHistory: false,
  // PUSHED RUNTIME: which sessions are running right now, keyed by id, straight from the
  // process that owns the children. Every panel reads this one object, so none of them can
  // disagree with another about what is in flight.
  runtime: {},
  // Pasted images waiting for the next message. Bytes, not paths: see attachImage.
  attachments: [],
};

/** How each permission level is described. The chip shows the name; the popover shows both. */
const PERMISSIONS = [
  { id: 'ask', labelKey: 'perm.ask', descKey: 'perm.askDesc' },
  { id: 'yolo', labelKey: 'perm.yolo', descKey: 'perm.yoloDesc' },
  { id: 'auto', labelKey: 'perm.auto', descKey: 'perm.autoDesc' },
];

// ---- i18n --------------------------------------------------------------------

function applyLang(lang) {
  setLang(lang);
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach((n) => { n.textContent = t(n.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach((n) => { n.placeholder = t(n.dataset.i18nPh); });
  document.querySelectorAll('[title][data-i18n-title]').forEach((n) => { n.title = t(n.dataset.i18nTitle); });
  $('#langSegment').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === lang));
  // THE PANE NAMES JUST CHANGED, so a filter that was matching the old ones has to run again —
  // otherwise a search typed in English keeps hiding panes after a switch to Chinese.
  const ss = $('#settingsSearch');
  if (ss && ss.value) ss.dispatchEvent(new Event('input', { bubbles: true }));
  if (state.sessions.length) renderSessions();
  // A LANGUAGE SWITCH CHANGES TEXT, NOT ROW COUNT. `renderMessages` takes its incremental path
  // when the message list has the same length, so it repainted nothing: the sheet's own labels
  // switched and the transcript, the tool cards and the session action bar stayed in the old
  // language. Clearing the counters is what forces the rebuild.
  state._paintedCount = 0;
  state._paintedTools = 0;
  renderMessages();
  renderModelChip();
  updateAbout();
}

// ---- theme -------------------------------------------------------------------

// The theme that should actually be painted. 'auto' means the desktop's light/dark mode,
// which main resolved for us from hncode's own config.toml plus nativeTheme.
function resolvedTheme() {
  if (state.theme === 'auto') return state.systemTheme === 'dark' ? 'dark' : 'light';
  return state.theme === 'dark' ? 'dark' : 'light';
}

// THE FULL SET the terminal ships, not just light/dark. `auto` still resolves against the OS,
// and a named theme is applied as-is — the palette blocks in style.css carry the same colours
// the terminal uses for each name.
const THEMES = new Set(['auto', 'light', 'dark', 'nord', 'dracula', 'gruvbox', 'mono',
  'catppuccin', 'tokyo', 'solar', 'rose']);

function applyTheme(theme) {
  state.theme = THEMES.has(theme) ? theme : 'auto';
  // A named theme IS the resolved look, so the segment buttons light up on the name itself; only
  // `auto` has to resolve against the OS to paint.
  document.documentElement.dataset.theme = state.theme === 'auto' ? resolvedTheme() : state.theme;
  // Persisted through main, into the SAME config.toml the CLI reads. A rejected write must not
  // become an unhandled rejection; the theme still paints, it simply will not survive a restart.
  window.hncode.theme.set(state.theme).catch(() => { /* the next save retries */ });
  const seg = $('#themeSegment');
  if (seg) seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === state.theme));
  const onboard = $('#onboardThemes');
  if (onboard) onboard.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === state.theme));
}

// ---- helpers -----------------------------------------------------------------

function relativeTime(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return t('time.justNow');
  if (s < 3600) return t('time.minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('time.hoursAgo', { n: Math.floor(s / 3600) });
  return t('time.daysAgo', { n: Math.floor(s / 86400) });
}

/** A tool name to a short verb and the file/short argument it touched. */
function toolLabel(name, args) {
  const key = {
    Edit: 'tool.edit', Write: 'tool.write', Read: 'tool.read',
    Bash: 'tool.bash', Shell: 'tool.bash', Grep: 'tool.grep', Glob: 'tool.grep',
    Agent: 'tool.agent', AgentSwarm: 'tool.swarm', AgentMessage: 'tool.agent',
    TodoList: 'tool.todo', WebSearch: 'tool.search', FetchURL: 'tool.fetch', Context: 'tool.context',
    stderr: 'tool.stderr',
  }[name] || 'tool.other';
  const verb = t(key);
  let target = '';
  if (args && typeof args === 'object') {
    target = args.path || args.file_path || args.command || args.pattern || args.url || args.query || '';
  }
  return { verb, target: String(target).slice(0, 90) };
}

/** Pull the diff line counts and body out of tool output text. */
function parseDiff(text) {
  const s = String(text || '');
  let add = 0;
  let del = 0;
  for (const line of s.split('\n')) {
    if (/^\+[^+]/.test(line)) add++;
    else if (/^-[^-]/.test(line)) del++;
  }
  return { add, del };
}

// ---- sessions rail -----------------------------------------------------------

/**
 * Draw the rail.
 *
 * A machine with thousands of sessions cannot hand all of them to the DOM at launch: building
 * every row is what made startup stall. Fifty are drawn, and scrolling to the bottom appends
 * the next fifty — the list is sorted newest-first, so the ones anyone wants are already there.
 */
const SESSIONS_PER_PAGE = 50;

function sessionRow(s) {
  // A RUNNING SESSION SAYS SO ON ITS ROW, from the pushed snapshot rather than from anything
  // this row asks for. That is what makes two turns running at once legible: each row reports
  // its own state, and none of them has to be the current session to do it.
  const live = state.runtime[s.id];
  const row = el('div', 'session' + (s.id === state.currentId ? ' active' : '')
    + (live && live.active ? ' running' : ''));
  row.setAttribute('role', 'option');
  // The row carries its id so a later pass — the minute ticker that keeps the age labels true —
  // can find the session it belongs to without a parallel array that can drift out of order.
  row.dataset.sessionId = s.id;
  // THE ROW SAYS ITS FULL TITLE ON HOVER. The rail narrows the text to one line, so a long title is
  // unreadable there — and an active row already owns `title` for the running marker, so the two
  // are combined rather than one silently replacing the other. The model joins them: with dozens
  // of conversations, "which one ran on that model" is a question the row cannot answer in its
  // three lines and the tooltip can.
  const bits = [s.title || '', s.model || ''].filter(Boolean);
  const label = bits.join(' \u00b7 ');
  if (live && live.active) row.title = label ? t('sessions.running') + ' \u2014 ' + label : t('sessions.running');
  else if (label) row.title = label;
  // A SESSION WITH NO TITLE IS A REAL CASE: the CLI names one from its first message, and a
  // record written before that (or one whose title was cleared) has none. An empty title row made
  // the rail show a line with only an age on it, indistinguishable from a row that failed to draw.
  const title = String(s.title || '').trim() || t('sessions.untitled');
  row.appendChild(el('div', 'session-title', title));
  const sub = s.preview && s.preview !== s.title ? s.preview : '';
  if (sub) row.appendChild(el('div', 'session-preview', sub));
  // WHY THIS ROW MATCHED. The rail searches the folder as well as the title, so a search for a
  // project name returns rows whose visible text says nothing about it — the reader sees a list of
  // unrelated titles and cannot tell what the filter did.
  const q = ($('#searchInput') && $('#searchInput').value || '').trim().toLowerCase();
  if (q && s.workspace && !String(s.title || '').toLowerCase().includes(q)
      && String(s.workspace).toLowerCase().includes(q)) {
    const folder = String(s.workspace).split(/[\\/]/).filter(Boolean).slice(-2).join('/');
    row.appendChild(el('div', 'session-why', folder));
  }
  row.appendChild(el('div', 'session-meta', relativeTime(s.updatedAt) + (s.turns ? ' \u00b7 ' + t('sessions.turns', { n: s.turns }) : '')));
  row.addEventListener('click', () => { openSession(s.id).catch((e) => showContextNotice(t('error.openFailed', { msg: (e && e.message) || e }))); });
  // EACH ROW IS A STOP IN THE TAB ORDER, so the rail can be walked from the keyboard. Without it
  // the only way through forty conversations was the pointer, and the rail is the window's one
  // navigational list.
  row.tabIndex = 0;
  row.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      e.preventDefault();
      const rows = [...document.querySelectorAll('#sessionList .session')];
      const at = rows.indexOf(row);
      const next = rows[at + step];
      // FOCUS ALONE DOES NOT BRING THE ROW INTO VIEW when the rail is scrolled: the caret would
      // move to a row nobody can see.
      const moveTo = (n) => { if (n) { n.focus(); n.scrollIntoView({ block: 'nearest' }); } };
      if (next) moveTo(next);
      else if (step > 0) {
        // The last drawn row is not the last session: scrolling in appends the next page, and the
        // focus has to be carried to it rather than stopping at the edge of the DOM.
        const before = rows.length;
        loadMoreSessions();
        const grown = [...document.querySelectorAll('#sessionList .session')];
        if (grown.length > before) moveTo(grown[before]);
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      row.click();
    }
  });
  // RIGHT-CLICK OPENS A MENU, it does not delete. A context menu whose only action was an
  // immediate confirm dialog made deletion the cheapest thing to trigger, and gave fork the
  // action a long conversation actually needs no home at all.
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openSessionMenu(e, s);
  });
  return row;
}

/**
 * The rail's context menu: fork, rename, delete.
 *
 * One transient popover, positioned at the pointer, closed by any click elsewhere or by Escape.
 * `fork` copies through the CLI's own forkOf and opens the copy; `rename` reuses the header
 * control; `delete` asks first, because the file goes with it.
 */
function openSessionMenu(e, s) {
  document.querySelectorAll('.ctx-menu').forEach((n) => n.remove());
  const menu = el('div', 'ctx-menu');
  const items = [
    [t('sessions.fork'), async () => {
      // A RUNNING TURN IS NOT ON DISK YET. The fork copies the FILE, so the turn in flight would
      // be missing from the copy — a fork that looks like the conversation but silently lacks
      // its newest exchange. Say so instead of producing the wrong copy.
      if (state.activeTurn && state.turnSessionId === s.id) {
        showContextNotice(t('sessions.stopBeforeFork'));
        return;
      }
      const newId = await window.hncode.sessions.fork(s.id);
      if (newId) { await refreshSessions(); openSession(newId); }
    }],
    // THE HEADER RENAMES THE SESSION YOU ARE LOOKING AT, so look at this one first.
    // Clicking the header control directly renamed whatever was already open: right-clicking a
    // different row and choosing Rename edited the wrong title, and the row that was clicked
    // kept its name.
    [t('sessions.rename'), async () => {
      if (s.id !== state.currentId) await openSession(s.id);
      renameCurrentSession();
    }],
    [t('sessions.addDir'), async () => {
      // An extra folder the read tools may reach, the window's /add-dir. Session-scoped: the
      // terminal asks whether to remember one in config.toml, and that question belongs in a
      // place a window cannot lose — the file itself.
      const dir = await window.hncode.ws.pickExtra();
      if (!dir) return;
      if (!state.addDirs.includes(dir)) state.addDirs.push(dir);
      showContextNotice(t('sessions.addDirDone', { dir, n: state.addDirs.length }));
    }],
    // TWO THINGS A REPORT NEEDS THAT THE WINDOW COULD NOT PRODUCE: the id that names the
    // conversation, and the folder it ran in. Both were readable only by opening the JSON in an
    // editor, or by reading them off a panel that has to be opened first.
    [t('sessions.copyId'), async () => {
      try {
        await navigator.clipboard.writeText(String(s.id));
        showContextNotice(t('sessions.copied', { what: s.id }));
      } catch { showContextNotice(t('sessions.copyFailed')); }
    }],
    [t('sessions.copyPath'), async () => {
      if (!s.workspace) return;
      try {
        await navigator.clipboard.writeText(String(s.workspace));
        showContextNotice(t('sessions.copied', { what: s.workspace }));
      } catch { showContextNotice(t('sessions.copyFailed')); }
    }],
    [t('confirm.delete'), async () => {
      // A RUNNING SESSION OWNS ITS FILE. Deleting one while its turn runs leaves the child
      // writing to a path that no longer exists, so the session reappears as a fragment —
      // or the write fails and the work is lost with nothing said. Stop it first.
      if (state.activeTurn && state.turnSessionId === s.id) {
        showContextNotice(t('sessions.stopBeforeDelete'));
        return;
      }
      if (!await askConfirm(t('sessions.confirmDelete'), t('confirm.delete'), t('settings.cancel'))) return;
      await window.hncode.sessions.remove(s.id);
      // THE DELETED SESSION TAKES ITS PROMPT HISTORY WITH IT. It lives in localStorage under the
      // session id, and nothing else would ever remove it: the terminal prunes orphan history
      // files at startup, but the window has no such pass.
      forgetPromptHistory(s.id);
      // ...AND ITS PARKED QUEUE. Lines typed against a conversation that no longer exists would
      // sit in the map for the life of the window, and nothing can ever switch back to them.
      state.queuesBySession.delete(s.id);
      // The parked draft goes the same way, and for the same reason.
      state.draftsBySession.delete(s.id);
      // IF IT WAS THE ONE ON SCREEN, the transcript goes with it. Leaving `currentId` pointing at a
      // file that no longer exists made the next message fail against a missing session, and the
      // rail showed a conversation with no row to select.
      if (state.currentId === s.id) {
        state.currentId = null;
        state.messages = [];
        // The deleted session owns its pending decision: answering it would write to a dead id.
        clearTimeout(state.approvalTimer);
        state.approval = null;
        pendingApprovals.length = 0;
        $('#approvalSheet').hidden = true;
        paintWaitingTitle(false);
        questionDialog.cancel();
        // The box held a message for a conversation that no longer exists; leaving it there would
        // send it to whatever is opened next.
        const box = $('#prompt');
        if (box) {
          box.value = '';
          box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        renderMessages();
        $('#convoTitle').textContent = '';
        document.title = 'HNCode';
        // THE NEW-SESSION PANE, not a bare transcript: with the session gone there is nothing to
        // continue, and that pane is the one that carries the folder and the permission a new
        // conversation cannot start without.
        showNewPane(true);
      }
      refreshSessions();
    }],
  ];
  for (const [label, fn] of items) {
    const item = el('button', 'ctx-item', label);
    item.type = 'button';
    item.addEventListener('click', () => { menu.remove(); void fn(); });
    menu.appendChild(item);
  }
  // WHAT THIS CONVERSATION COST, at the top of its own menu. The rail row has one line and cannot
  // hold it, and opening the conversation to find out means losing the one you were reading. Read
  // from the record rather than the list projection: the list is metadata only by design.
  menu.insertBefore(sessionContextBlock(s), menu.firstChild);
  menu.style.left = Math.min(e.clientX, window.innerWidth - 180) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 120) + 'px';
  document.body.appendChild(menu);
  const close = () => { menu.remove(); document.removeEventListener('mousedown', onDoc, true); document.removeEventListener('keydown', onKey); };
  const onDoc = (ev) => { if (!menu.contains(ev.target)) close(); };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey);
  }, 0);
}

/**
 * The context bar for one session, for the rail's menu.
 *
 * A bar plus the figures it is a share of, in the same order `paintContextBreakdown` uses: the
 * total first, then the buckets largest-first. It fills in when the record arrives; a session
 * whose record carries no breakdown says so rather than drawing an empty bar.
 */
function sessionContextBlock(s) {
  const box = el('div', 'ctx-menu-ctx');
  const used = Number(s.ctxTokens) || 0;
  const cap = Number(s.ctxMax) || 0;
  const head = el('div', 'cmc-head');
  head.appendChild(el('span', 'cmc-k', t('ctx.used')));
  head.appendChild(el('span', 'cmc-v', fmtTokens(used) + (cap ? ' / ' + fmtTokens(cap) : '')));
  if (cap > 0) head.appendChild(el('span', 'cmc-p', Math.round(used / cap * 100) + '%'));
  box.appendChild(head);

  const bar = el('div', 'cmc-bar');
  const fill = el('div', 'cmc-fill');
  fill.style.width = cap > 0 ? Math.min(100, Math.max(0, used / cap * 100)) + '%' : '0%';
  bar.appendChild(fill);
  box.appendChild(bar);

  if (cap > 0) {
    bar.classList.toggle('warn', used / cap >= 0.6 && used / cap < 0.85);
    bar.classList.toggle('hot', used / cap >= 0.85);
  }

  // The composition is one read away; the row above is already useful without it.
  window.hncode.sessions.read(s.id).then((full) => {
    if (!full || !full.ctxBreakdown) {
      // SAID, not silently skipped: an empty space under the bar reads as a rendering fault, and
      // the reason is worth knowing — this record predates the breakdown being stored.
      box.appendChild(el('div', 'cmc-empty', t('ctx.unavailable')));
      return;
    }
    const b = full.ctxBreakdown;
    const rows = [
      [t('ctx.system'), b.byRole?.system, b.countByRole?.system],
      [t('ctx.tools'), b.toolDefTokens, b.toolCount],
      [t('ctx.user'), b.byRole?.user, b.countByRole?.user],
      [t('ctx.assistant'), b.byRole?.assistant, b.countByRole?.assistant],
      [t('ctx.toolResults'), b.byRole?.tool, b.countByRole?.tool],
      [t('ctx.other'), b.byRole?.other, b.countByRole?.other],
    ].filter(([, tokens]) => Number(tokens) > 0).sort((a, b2) => b2[1] - a[1]);
    if (!rows.length) return;
    const total = rows.reduce((n, r) => n + Number(r[1] || 0), 0) || 1;
    for (const [label, tokens, count] of rows) {
      const row = el('div', 'cmc-row');
      row.appendChild(el('span', 'cmc-k', label));
      row.appendChild(el('span', 'cmc-v', fmtTokens(tokens)));
      row.appendChild(el('span', 'cmc-p', Math.round(Number(tokens) / total * 100) + '%'));
      if (count) row.appendChild(el('span', 'cmc-n', String(count)));
      box.appendChild(row);
    }
  }).catch(() => { /* the bar above still answers the first question */ });

  return box;
}
function filteredSessions() {
  const q = ($('#searchInput').value || '').trim().toLowerCase();
  if (!q) return state.sessions;
  return state.sessions.filter((s) => String(s.title).toLowerCase().includes(q)
    || String(s.preview).toLowerCase().includes(q)
    || String(s.workspace).toLowerCase().includes(q));
}

function renderSessions(reset = true) {
  const list = $('#sessionList');
  const shown = filteredSessions();
  if (reset) {
    list.textContent = '';
    state.sessionShown = 0;
  }

  if (!shown.length) {
    list.textContent = '';
    const empty = el('div', 'rail-empty');
    const q = ($('#searchInput').value || '').trim();
    empty.appendChild(el('strong', '', q ? t('sessions.noMatch') : t('sessions.empty')));
    if (!q) empty.appendChild(el('span', '', t('sessions.emptyHint')));
    list.appendChild(empty);
    return;
  }

  const from = state.sessionShown || 0;
  const to = Math.min(shown.length, from + SESSIONS_PER_PAGE);
  // A HUNDRED ROWS IN ONE ORDER IS A LIST NOBODY FINDS ANYTHING IN. The rows arrive newest first,
  // and a separator at each boundary is the smallest thing that makes the order readable — it
  // marks the group the reader is in without restructuring what the paging appends to.
  let lastGroup = from > 0 ? dayGroup(shown[from - 1].updatedAt) : null;
  for (let i = from; i < to; i++) {
    const group = dayGroup(shown[i].updatedAt);
    if (group !== lastGroup) {
      list.appendChild(el('div', 'rail-group', group));
      lastGroup = group;
    }
    list.appendChild(sessionRow(shown[i]));
  }
  state.sessionShown = to;
}

/**
 * Which bucket a timestamp belongs to, as the label to print.
 *
 * Compared by calendar day, not by elapsed hours: something from 23:30 last night is "yesterday"
 * at 00:30, even though it is only an hour old.
 */
function dayGroup(ts) {
  const at = Number(ts) || 0;
  if (!at) return t('sessions.groupEarlier');
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86400_000;
  if (at >= midnight) return t('sessions.groupToday');
  if (at >= midnight - day) return t('sessions.groupYesterday');
  if (at >= midnight - 7 * day) return t('sessions.groupWeek');
  return t('sessions.groupEarlier');
}

/** Append the next page when the rail is scrolled near its end. */
function loadMoreSessions() {
  const list = $('#sessionList');
  if (!list || state.sessionShown >= filteredSessions().length) return;
  renderSessions(false);
}

async function refreshSessions() {
  const next = await window.hncode.sessions.list();
  // A turn ends frequently and the rail rarely gains or loses a row. Comparing the ids and
  // titles skips the rebuild that `updatedAt` alone would always trigger — that field changes
  // on every turn, so a full comparison meant a hundred rows were rebuilt every time one
  // finished. The active row's timestamp is repainted below instead.
  const prev = state.sessions || [];
  const sameShape = prev.length === next.length
    && prev.every((s, i) => s.id === next[i].id && s.title === next[i].title);
  state.sessions = next;
  if (sameShape) {
    const row = document.querySelector('.session.active');
    if (row) {
      const s = next.find((x) => x.id === state.currentId);
      const meta = row.querySelector('.session-meta');
      if (s && meta) meta.textContent = `${relativeTime(s.updatedAt)}${s.turns ? ' · ' + t('sessions.turns', { n: s.turns }) : ''}`;
    }
    return;
  }
  renderSessions(true);
}

// ---- conversation ------------------------------------------------------------

/**
 * Replay the events a session gathered while it was in the background.
 *
 * The buffer is drained through the same `onTurnEvent` switch that would have handled them live,
 * so a replayed turn draws exactly what a watched one would have. Clearing first means a re-entrant
 * event during the replay cannot double it.
 */
function replayBacklog(id) {
  const b = backlogs.get(id);
  if (!b || !b.length) return;
  backlogs.delete(id);
  for (const item of b) onTurnEvent(item);
}

/** Stopping a turn must also close the dialogs that only that turn could answer. */
function stopTurnAndCloseDialogs() {
  clearTimeout(state.approvalTimer);
  window.hncode.turn.stop(state.currentId);
  // A STOP IS A THING THE READER DID, and it gets acknowledged: the composer falling silent on
  // its own reads the same as a crash.
  if (state.activeTurn) showContextNotice(t('chat.stopped'));
  for (const id of ['#approvalSheet', '#questionSheet']) {
    const sheet = $(id);
    if (sheet) sheet.hidden = true;
  }
  // Stopping a turn releases everything the turn owned: stdin mode was feeding a process that
  // no longer exists, and the pending decision died with it.
  state.stdinMode = false;
  state.stdinToolId = null;
  state.approval = null;
  pendingApprovals.length = 0;
  questionDialog.cancel();
  paintWaitingTitle(false);
  // THE COMPOSER BELONGED TO THAT TURN. `turn:stop` kills the child, but the flags saying a
  // turn is running were left standing: the composer stayed a stop button and the working
  // marker kept spinning over a session with nothing left to stop.
  state.activeTurn = false;
  state.turnSessionId = null;
  paintWorkingTodos();
  paintGoalLine();
  updateComposer();
}


async function openSession(id, opts = {}) {
  // ONLY THE TURN BELONGING TO THIS CONVERSATION IS STOPPED. This used to stop whatever was
  // running, which killed the work in another session the moment you glanced at a different one —
  // the window is the only surface where two conversations can be in flight, and switching away
  // is the ordinary thing to do.
  if (state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId)) {
    stopTurnAndCloseDialogs();
  }
  // A QUEUE BELONGS TO ITS SESSION, and it is KEPT there. Lines typed against one conversation
  // were being dropped the moment another was opened — the work had been written and the
  // person had moved away for a second. They are parked per session and brought back when that
  // session is opened again; only an explicit "new session" clears one.
  if (!opts.keepQueue && state.currentId && state.currentId !== id) {
    state.queuesBySession.set(state.currentId, state.queued.slice());
    state.queued = (state.queuesBySession.get(id) || []).slice();
    renderQueue();
    // AND THE DRAFT IN THE BOX. It is the same kind of work as a queued line — already written,
    // not yet sent — and switching away threw it out. Parked by session and brought back, so
    // moving between two conversations never costs what was typed.
    const box = $('#prompt');
    if (box) {
      const leaving = String(box.value || '');
      if (leaving.trim()) state.draftsBySession.set(state.currentId, leaving);
      else state.draftsBySession.delete(state.currentId);
      // The `input` handler is what keeps the send button and the queue in step.
      box.value = state.draftsBySession.get(id) || '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  // A PENDING QUESTION BELONGS TO THE SESSION THAT ASKED IT. The dialog module holds its own
  // state, so hiding the sheet left that state armed — the next answer went to the session the
  // user had already left. Closing through the module resets it; a switch while a turn is
  // running has already done this via stopTurnAndCloseDialogs. The approval sheet is the same
  // bargain: an allow/deny is a decision about ONE tool call in ONE session.
  if (!state.activeTurn && !$('#questionSheet').hidden) questionDialog.cancel();
  if (!state.activeTurn && !$('#approvalSheet').hidden) state.approval = null;
  $('#questionSheet').hidden = true;
  $('#approvalSheet').hidden = true;
  paintWaitingTitle(false);
  state.approval = null;
  pendingApprovals.length = 0;
  // THE TODO LIST IS SESSION STATE, and the record has it — the terminal restores its panel the
  // same way. The rail cannot supply it: `listSessions` reads only each file's header, which is
  // exactly what makes the rail instant, so the one session being opened is read in full here.
  // Without this the panel only ever showed the live event, and reopening a conversation showed
  // an empty plan for work the agent had already laid out.
  window.hncode.sessions.read(id).then((full) => {
    if (!full || state.currentId !== id) return;   // switched away while reading
    const list = full.todos;
    // A FINISHED LIST IS NOT RESTORED — the terminal drops it for the same reason, and the
    // predicate is the one function so the two cannot disagree.
    state.liveTodos = Array.isArray(list) && !todosAllComplete(list) ? list.slice() : [];
    paintTodos();
  }).catch(() => { /* an unreadable record leaves the panel empty */ });
  state.liveTodos = [];

  state.liveUsage = null;
  state.liveSteps = 0;
  state.stdinMode = false;
  state.stdinToolId = null;
  state.contextBreakdown = null;
  // THE GAUGE NUMBERS BELONG TO THE SESSION, and the record carries them: the CLI saves
  // ctxTokens/ctxMax when a turn ends. Zeroing them and waiting for the next context event was
  // why the ring stayed hidden on every conversation that was opened rather than run. The live
  // values still win once a turn starts; this only seeds the first paint.
  state.ctxTokens = 0;
  state.ctxMax = 0;
  paintGaugeFromRecord(id);
  paintUsageFromRecord(id);
  // THE OBJECTIVE COMES BACK WITH THE SESSION. The CLI stores it with the conversation, so a
  // resumed session that is mid-goal should say so — otherwise the goal line vanishes until the
  // agent touches the Goal tool again. Clear it here; fill it from the record after the load.
  state.goal = '';
  state.goalOwner = 'agent';
  // Any status popover belongs to the previous session; leave it closed until asked again.
  for (const pid of ['#statsPanel', '#todoPanel']) {
    const p = $(pid);
    if (p) p.hidden = true;
  }
  state.currentId = id;
  // An existing session has a transcript, so the new-session pane steps aside.
  showNewPane(false);

  const s = state.sessions.find((x) => x.id === id) || {};
  // The same placeholder the rail uses: a session without a title is a real case, and an empty
  // header is indistinguishable from one that failed to paint.
  const shownTitle = String(s.title || '').trim() || t('sessions.untitled');
  $('#convoTitle').textContent = shownTitle;
  // The terminal writes the session title into its window title; the window is the surface that
  // did not, so a taskbar or alt-tab list could not say which conversation was open.
  document.title = s.title ? s.title + ' \u2014 HNCode' : shownTitle + ' \u2014 HNCode';
  const badges = [s.plan && 'plan', s.focus && 'focus', s.swarm && 'swarm', s.ptcMode && 'ptc']
    .filter(Boolean).map((k) => t('mode.' + k));
  // ONLY what the composer does not already say. The model, effort, PERMISSION and the folder are
  // all chips directly above the input, one click from changing them. `mode` was the exception
  // that crept back in: the permission chip already reads "Auto", so the header repeated it in
  // the one place with no room to spare. What stays is the one thing with no other home: which
  // non-default modes this session is in.
  //
  // THE READOUT IS ALSO A BUTTON, so it is never empty: a row of non-default modes is blank for
  // most sessions, which left an invisible click target between the title and the right edge.
  // The round count is the smallest thing worth always printing, and it is what the stats panel
  // opens with.
  const rounds = Number(s.rounds) || 0;
  $('#convoMeta').textContent = badges.length
    ? badges.join(' · ')
    : (rounds ? t('sessions.rounds', { n: rounds }) : t('stats.title'));

  // The session persists its mode and effort; a resumed one continues where it was left.
  if (s.mode === 'ask' || s.mode === 'yolo' || s.mode === 'auto') {
    state.permission = s.mode;
    localStorage.setItem('hncode.permission', s.mode);
  }
  // Reset when the session has none: carrying the previous session's level into a new one
  // silently changed how hard it thinks.
  state.selectedEffort = s.effort || '';
  renderModelChip();
  renderPermission();
  // THE MODEL IS A WINDOW-WIDE DEFAULT, and the record still remembers what this conversation ran
  // on. The chip kept showing the default with no hint that it differs from the recorded one, so a
  // resumed conversation looked like it was still using the model it was written with. The note
  // says which, and only when they differ.
  {
    const chip = $('#modelChip');
    const recorded = String(s.model || '');
    const current = String(state.selectedModel || '');
    if (chip && recorded && current && recorded !== current) {
      chip.title = t('model.recordedDiffers', { recorded });
    } else if (chip) {
      chip.title = t('model.pick');
    }
  }

  // THE FOLDER COMES FROM THE SESSION, and it has to be written into state: the strip renders
  // from `state.workspace`, which was only ever set by the new-session picker. Opening a session
  // left the strip reading "choose a folder" on a session that had always had one.
  // Do not carry the previous session's folder into one that has none recorded.
  state.workspace = s.workspace || '';
  // THE OBJECTIVE, read back from the record. A `goal` event only fires when the agent changes
  // it, so a resumed session that is mid-goal has nothing on screen otherwise.
  window.hncode.sessions.read(id).then((full) => {
    if (!full || state.currentId !== id) return;   // switched away while reading
    state.goal = String(full.objective || '');
    state.goalOwner = String(full.goalOwner || 'agent');
    state.goalPaused = !!full.goalPaused;
    paintGoalLine();
  }).catch(() => { /* the goal line simply stays empty */ });
  renderWorkspace();


  const page = (await window.hncode.sessions.messages(id)) || { rows: [], total: 0, start: 0 };
  // A LATER CLICK MAY HAVE WON THE RACE. The read is async and the rail is not; without this an
  // earlier conversation finishing last painted its transcript over the one on screen.
  if (state.currentId !== id) return;
  state.historyStart = page.start;
  state.historyTotal = page.total;
  state.messages = page.rows
    .map((m) => (m.role === 'tool'
      ? { role: 'tool', tool: { name: m.name, args: m.args, output: m.text, status: m.failed ? 'err' : 'ok', open: toolStartsOpen() } }
      : { role: m.role, text: m.text, tools: [], streaming: false }))
    // EMPTY ROWS ARE DROPPED AT THE SOURCE. A session file holds an assistant message for every
    // model call, and the ones that only called tools have no prose; carrying them through the
    // list meant every renderer downstream had to remember to skip them.
    .filter((m) => m.role === 'tool' || m.text);
  // The file exists but could not be parsed. A blank transcript would read as an empty
  // conversation; this says what happened and leaves the file untouched.
  if (page.broken) {
    state.messages.push({ role: 'tool', text: '', streaming: false,
      tool: { name: 'stderr', args: {}, output: t('error.unreadableSession'), status: 'err', open: true, failed: true } });
  }
  // A load replaces the whole list, so the painted offset no longer means anything.
  state._paintedCount = 0;

  renderMessages();
  // Whatever this turn produced while nobody was looking is already part of the transcript.
  replayBacklog(id);
  // Redraw in place: resetting here would throw away how far the rail had been scrolled.
  renderSessions(false);
  // A TURN ENDING ROUTES THROUGH HERE to pick up what the child saved, and this used to jump
  // to the bottom unconditionally: someone reading an earlier reply was yanked away by a turn
  // finishing. Only follow the tail when the reader is already at it.
  if (state.pinnedToBottom !== false) requestAnimationFrame(scrollToBottom);
  else refreshJumpLatest();
}

/**
 * Fetch the next older page of the transcript when the reader reaches the top.
 *
 * The main process already supports `before`, but the renderer never used it: opening a long
 * session showed only the newest 150 rows and scrolling up hit a wall.
 */
async function loadEarlierMessages() {
  if (!state.currentId || state.loadingHistory || state.historyStart <= 0) return;
  state.loadingHistory = true;
  const body = $('#chatBody');
  const previousHeight = body.scrollHeight;
  const previousTop = body.scrollTop;
  try {
    const page = await window.hncode.sessions.messages(state.currentId, 300, state.historyStart);
    if (!page.rows || !page.rows.length) return;
    state.historyStart = page.start;
    const older = page.rows.map((m) => (m.role === 'tool'
      ? { role: 'tool', tool: { name: m.name, args: m.args, output: m.text, status: m.failed ? 'err' : 'ok', open: toolStartsOpen() } }
      : { role: m.role, text: m.text, tools: [], streaming: false }))
      .filter((m) => m.role === 'tool' || m.text);
    state.messages = [...older, ...state.messages];
    // The rows at the FRONT changed, so the painted offset no longer describes this list. Left
    // stale, `renderMessages` saw "more rows than last time" and appended the tail a second time
    // on top of a transcript that had just shifted underneath it.
    state._paintedCount = 0;
    renderMessages();
    // Keep the reader looking at the same row: add the height the new rows introduced.
    body.scrollTop = previousTop + (body.scrollHeight - previousHeight);
  } finally { state.loadingHistory = false; }
}

/**
 * Parsed replies, keyed by their own text.
 *
 * Switching between sessions redraws both transcripts from scratch, and re-parsing 300 Markdown
 * replies to show a conversation the reader was already looking at is pure cost. The stored
 * fragment is cloned, never reused directly: a node can only be in one place at a time.
 * Bounded, because a long session would otherwise keep every version of every reply alive.
 */
const markdownCache = new Map();
const MARKDOWN_CACHE_MAX = 200;

function cachedMarkdown(text) {
  const key = String(text == null ? '' : text);
  if (!key) return document.createDocumentFragment();
  const hit = markdownCache.get(key);
  if (hit) {
    // Refresh its position so the eviction below takes the least recently used entry.
    markdownCache.delete(key);
    markdownCache.set(key, hit);
    return hit.cloneNode(true);
  }
  const built = renderMarkdown(key);
  markdownCache.set(key, built);
  if (markdownCache.size > MARKDOWN_CACHE_MAX) {
    markdownCache.delete(markdownCache.keys().next().value);
  }
  return built.cloneNode(true);
}

/** Build the DOM for one message, appended into `frag`. */
function renderMessageInto(frag, m) {
  // A tool call from a SAVED session is its own row.
  if (m.role === 'tool') {
    if (m.tool) frag.appendChild(renderTool(m.tool));
    return;
  }

  // A tool-only turn owns tool cards but has no prose; no bubble for it.
  if (m.role === 'assistant' && !m.text && !m.streaming) {
    if (m.tools && m.tools.length) for (const tool of m.tools) frag.appendChild(renderTool(tool));
    return;
  }
  const node = el('div', `msg ${m.role === 'user' ? 'user' : 'assistant'}`);
  // Only the user's messages are labelled. An assistant reply is left-aligned with no bubble
  // and the user's is right-aligned with one, so the shape already says who spoke; a repeated
  // "HNCode" above every reply was noise that pushed the text down.
  if (m.role === 'user') node.appendChild(el('div', 'msg-role', t('chat.you')));
  // A reply that thought keeps its reasoning as a CARD, open, for the same reason the live one
  // does: it explains the choices, and folding it by default hides the only part that does.
  if (m.role === 'assistant' && String(m.thinking || '').trim()) {
    const strip = el('div', 'think-strip');
    const head = el('div', 'think-head');
    head.appendChild(el('span', 'think-label', t('chat.thought')));
    const bodyBox = el('div', 'think-body');
    bodyBox.textContent = String(m.thinking);
    bodyBox.hidden = strip.classList.contains('collapsed');
    head.addEventListener('click', () => {
      strip.classList.toggle('collapsed');
      bodyBox.hidden = strip.classList.contains('collapsed');
    });
    strip.appendChild(head);
    strip.appendChild(bodyBox);
    node.appendChild(strip);
  }
  const txt = el('div', 'msg-text');
  if (m.role === 'user') txt.textContent = m.text;
  else txt.appendChild(cachedMarkdown(replyWithoutPlan(m.text)));
  if (m.streaming) txt.appendChild(el('span', 'caret'));
  node.appendChild(txt);
  // THE PLAN CARD. A reply from Plan mode ends with a <|plan|> block, and that block IS the
  // deliverable — a wall of Markdown in the prose is not something a reader can approve. Drawn
  // between the prose and the copy button, because it is what the reader acts on.
  const planText = m.role === 'assistant' ? extractPlanBlock(m.text) : null;
  if (planText) {
    m.planText = planText;
    node.appendChild(renderPlanCard(m, planText));
  }
  // Copy on the bubble itself, so "copy this reply" needs no command or selection.
  if (m.role === 'assistant') {
    const copy = el('button', 'msg-copy', t('chat.copy'));
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(m.text);
        copy.textContent = t('chat.copied');
        setTimeout(() => { copy.textContent = t('chat.copy'); }, 1400);
      } catch { copy.textContent = t('chat.copyFailed'); }
    });
    node.appendChild(copy);
  }
  frag.appendChild(node);

  // A LIVE reply owns the tool calls that arrived under it. They were collected but
  // never drawn — that row type was only rendered when reloading a saved session.
  if (m.tools && m.tools.length) {
    for (const tool of m.tools) frag.appendChild(renderTool(tool));
  }
}

/**
 * Draw the whole transcript.
 *
 * `updateStreamingTail` handles the text of a reply as it arrives; this is for the moments the
 * ROWS change. That made the plan-card and tool-card paths pay a full rebuild of 300 messages
 * every time a step started, which is why a turn with several tools stuttered. It now recognises
 * the common case — the same rows as last time plus some at the end — and appends only those.
 * Any other change (a reload, a deletion, a switched session) still redraws everything.
 */
function renderMessages() {
  const body = $('#chatBody');
  // No empty-state text: the new-session pane already says everything an empty transcript
  // would, and a second contradictory headline behind it was worse than nothing.
  if (!state.messages.length) {
    body.textContent = '';
    state._paintedCount = 0;
    state._paintedTools = 0;
    return;
  }
  const painted = state._paintedCount || 0;
  const tail = state.messages[state.messages.length - 1] || {};
  const toolCount = Array.isArray(tail.tools) ? tail.tools.length : 0;
  const toolSame = toolCount === (state._paintedTools || 0);
  const sameSession = state._paintedSession === state.currentId;

  // Nothing structural changed: the caller re-rendered for text that `updateStreamingTail`
  // already owns, so touching the DOM here would only cost a reflow.
  if (sameSession && painted === state.messages.length && toolSame) return;

  // Pure append: the common case during a turn (a new user message, a new assistant row).
  // Everything before `painted` is untouched, so only the tail needs building.
  //
  // A change in the tool count of the LAST row disqualifies this path: that row is already on
  // screen and a tool cannot be added to it without knowing which nodes belong to it. The old
  // attempt removed `lastElementChild` to make room, which during a turn is the
  // session-actions bar — it deleted the wrong node and left the transcript a row short.
  if (sameSession && painted > 0 && state.messages.length > painted
      && body.childElementCount > 0 && toolSame) {
    const frag = document.createDocumentFragment();
    for (let i = painted; i < state.messages.length; i++) renderMessageInto(frag, state.messages[i]);
    body.appendChild(frag);
    state._paintedCount = state.messages.length;
    state._paintedTools = toolCount;
    sessionActions.paint();
    return;
  }

  body.textContent = '';
  // One reflow for 300 rows instead of 300: build off-DOM, then append once.
  const frag = document.createDocumentFragment();
  for (const m of state.messages) renderMessageInto(frag, m);
  body.appendChild(frag);
  state._paintedCount = state.messages.length;
  state._paintedTools = toolCount;
  state._paintedSession = state.currentId;
  // Session-level actions belong after the last message, where the eye already is.
  sessionActions.paint();
  // A REBUILD DROPS EVERY FIND MARK. `runFind` marks rows by class, and the rows it marked are
  // gone: the counter still said "1/1123" while nothing on screen was highlighted. Whatever
  // caused the repaint — scrolling far enough to page in history, or a streaming reply — the
  // marks are re-applied without scrolling, so the reader's place does not jump.
  if ($('#findInput') && $('#findInput').value.trim() && !$('#findBar').hidden) runFind(false);
}

/**
 * The LAST <|plan|> block in a reply, or null.
 *
 * Same delimiters the terminal uses, and the same rule that a later block wins: a model that
 * revises its plan prints two, and the second is the one it means. The bars matter — `<plan>` is
 * a bare word in angle brackets, so prose or an HTML sample could match it by accident.
 */
function extractPlanBlock(text) {
  const s = String(text || '');
  const open = /<\|plan\|>\s*/gi;
  let last = null, m;
  while ((m = open.exec(s)) !== null) last = m;
  if (!last) return null;
  const start = last.index + last[0].length;
  // The close is matched case-insensitively too: a model that capitalises the opening tag
  // capitalises the closing one, and a case-sensitive search then ran to the end of the reply.
  const close = /<\/\|plan\|>/i.exec(s.slice(start));
  const body = (close ? s.slice(start, start + close.index) : s.slice(start)).trim();
  return body || null;
}

/**
 * What a plan-mode reply says OUTSIDE its plan block.
 *
 * The block is drawn as a card, so leaving it in the prose shows the plan twice. The terminal
 * strips it for the same reason.
 */
function replyWithoutPlan(text) {
  const s = String(text || '');
  const start = s.search(/<\|plan\|>/i);
  if (start < 0) return s;
  const close = /<\/\|plan\|>/i.exec(s.slice(start));
  const end = close ? start + close.index + close[0].length : s.length;
  return (s.slice(0, start) + s.slice(end)).replace(/<\/?\|?plan\|?>/gi, '').trim();
}

/**
 * Approve a plan: turn the mode off, then execute it.
 *
 * This is the terminal's flow, not an invention: `/plan` is committed to the session so the
 * next run gets its write tools back, and the plan text goes back to the model framed as an
 * instruction rather than as another question. Without the framing the model re-plans, which is
 * the one thing an approval is meant to stop.
 */
async function approvePlan(id, planText) {
  if (!id || !planText) return;
  await window.hncode.sessions.setFlag(id, 'plan', false).catch(() => {});
  await refreshSessions();
  const m = state.messages.find((x) => x.planText === planText);
  if (m) m.planApproved = true;
  // A DECISION CHANGED, NOT THE ROW COUNT. The append-only fast path would see the same number
  // of rows and return, leaving the two buttons on a plan that has already been approved.
  state._paintedCount = 0;
  renderMessages();
  showContextNotice(t('plan.approved'));
  // Through the composer, so the whole send path is reused: queueing, the new-session id, the
  // history. A second send implementation is how one of them ends up missing a step.
  const input = $('#prompt');
  input.value = t('plan.executePrompt') + '\n\n' + planText;
  await send();
}


/**
 * Whether a tool card starts expanded.
 *
 * `show_tool_details` is a real setting both front ends read; the window ignored it and always
 * started collapsed, so a person who had turned it on sat there opening every card by hand. The
 * whole config is read once at start and after every save, in `state.cfg`.
 */
function toolStartsOpen() {
  // A STRING "true" is what a hand-edited config holds, and `=== true` read it as off.
  // Defaulted OFF here, unlike the switches `flagOn` reads: an absent key must keep the
  // compact transcript the window has always shown.
  if (!state.cfg || state.cfg.show_tool_details === undefined) return false;
  return flagOn(state.cfg.show_tool_details);
}

/**
 * The plan a Plan-mode reply produced, as a card with a decision on it.
 *
 * Approving is not a display change: it writes the mode off on the session and sends the plan
 * back as an instruction, which is the terminal's flow. Keeping the plan leaves the mode on, so
 * the next message is read-only too.
 */
function renderPlanCard(m, planText) {
  // FOLDED, NOT A WALL. A plan is a document, and rendering it open put five hundred lines of
  // Markdown between the reply above it and the user's next message below. The header is the
  // toggle: one line that says what this is and how big it is, with the body under it.
  const card = el('div', 'plan-card' + (m.planFolded ? '' : ' open'));
  const head = el('div', 'plan-head');
  head.appendChild(el('span', 'plan-label', t('plan.title')));
  head.appendChild(el('span', 'plan-size', planText.split('\n').length + ' ' + t('plan.size')));
  // Both branches are the same glyph: the rotation in CSS is what distinguishes open from closed
  // (`›` turned 90° points down), so a second character here would fight it.
  head.appendChild(el('span', 'plan-chev', '\u203a'));
  head.addEventListener('click', () => {
    m.planFolded = !m.planFolded;
    renderMessages();
  });
  card.appendChild(head);
  if (!m.planFolded) {
    const body = el('div', 'plan-body');
    body.appendChild(cachedMarkdown(planText));
    card.appendChild(body);

    // A PLAN IS ONLY DECIDABLE WHILE THE SESSION IS IN PLAN MODE. A reopened conversation still
    // has its old plan blocks, and offering Approve there would re-send a plan from a week ago —
    // so those render as the record they are: the card, no buttons.
    const actionable = !m.planApproved && sessionPlanMode();
    if (m.planApproved) card.appendChild(el('div', 'plan-done', t('plan.done')));
    if (actionable) {
      const foot = el('div', 'plan-foot');
      const keep = el('button', 'btn secondary', t('plan.keep'));
      keep.type = 'button';
      keep.addEventListener('click', () => showContextNotice(t('plan.kept')));
      const go = el('button', 'btn primary', t('plan.approve'));
      go.type = 'button';
      go.addEventListener('click', () => { approvePlan(state.currentId, planText); });
      foot.appendChild(keep);
      foot.appendChild(go);
      card.appendChild(foot);
    } else card.classList.add('approved');
  }
  return card;
}



function renderTool(tool) {
  // The CLI decides failure with the same predicate the terminal uses and puts the answer on
  // the event as `failed`; a local regex here would be a second, subtly different list. The old
  // one missed "Edit rejected:", so a refused edit wore a green dot over text saying it refused.
  const status = tool.failed ? 'err' : tool.status;
  // A FAILED CALL OPENS ITSELF. The reason is the only thing worth reading on that row, and a
  // folded card means noticing a red dot and clicking to learn what went wrong — which is not
  // what anyone does while a turn is still streaming. An explicit `open: false` still wins, so a
  // reader who collapsed it keeps it collapsed on the next repaint.
  const open = tool.open === false ? false : (tool.open || !!tool.failed);
  const card = el('div', 'tool' + (open ? ' open' : ''));
  if (tool.id) card.dataset.toolId = tool.id;
  const sum = el('div', 'tool-summary');
  const dot = el('span', 'tool-status' + (status ? ' ' + status : ''));
  const label = toolLabel(tool.name, tool.args);

  // ONLY A TOOL THAT EDITS FILES HAS A DIFF.
  //
  // `parseDiff` counted any line starting with "-" as a deletion, so a tool whose output merely
  // contained a markdown bullet — a skill listing "-6 items" — showed a red "-6" in its header.
  // The counts mean something only for the tools that report an edit, and for those the payload
  // says so; a file tool without a structured diff is the only fallback worth parsing.
  const editsFiles = /^(Edit|Write|NotebookEdit)$/.test(tool.name || '');
  const counts = tool.diff ? countsOfDiff(tool.diff) : (editsFiles ? parseDiff(tool.output) : { add: 0, del: 0 });

  sum.appendChild(dot);
  sum.appendChild(el('span', 'tool-kind', label.verb));
  sum.appendChild(el('span', 'tool-name', label.target || tool.name));
  if (counts.add) sum.appendChild(el('span', 'tool-counts tool-add', t('tool.added', { n: counts.add })));
  if (counts.del) sum.appendChild(el('span', 'tool-counts tool-del', t('tool.removed', { n: counts.del })));
  // ONLY A SLOW CALL EARNS A LABEL. Most finish in milliseconds, and a column of "0.01s" on every
  // row is noise that makes the one which took a minute harder to find.
  const ms = Number(tool.elapsedMs) || 0;
  if (ms >= 1000) {
    const took = ms >= 60000
      ? Math.round(ms / 60000) + t('tool.minutesShort')
      : (ms / 1000).toFixed(1) + t('tool.secondsShort');
    sum.appendChild(el('span', 'tool-counts tool-time', took));
  }

  // COPYING A CARD'S OUTPUT IS THE ONE THING A TERMINAL DOES BETTER — select and copy is a drag
  // there, and the card had no way at all. The button sits on the summary row and stops the click
  // from reaching the toggle behind it.
  const copyText = tool.diff ? (tool.diff.raw || tool.output || '') : (tool.output || '');
  if (String(copyText).trim()) {
    const copy = el('button', 'tool-copy', '\u29c9');
    copy.type = 'button';
    copy.title = t('tool.copy');
    copy.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(String(copyText));
        copy.textContent = '\u2713';
      } catch {
        copy.textContent = '!';
      }
      setTimeout(() => { copy.textContent = '\u29c9'; }, 1400);
    });
    sum.appendChild(copy);
  }

  sum.appendChild(el('span', 'tool-chevron', '▶'));
  // The toggle starts from what is ON SCREEN, not from the stored flag: a failed card renders open
  // while `tool.open` is still undefined, so `!tool.open` would keep it open on the first click.
  sum.addEventListener('click', () => {
    tool.open = !card.classList.contains('open');
    card.classList.toggle('open', tool.open);
  });
  card.appendChild(sum);

  const detail = el('div', 'tool-detail');
  // The GUI shows what a tool DID, not the CLI's receipt text. Write carries the content
  // in its args; Read/Bash carry it in output. Edit uses the structured diff above.
  const name = tool.name || '';
  let detailSource = tool.output;
  let detailArgs = tool.args;
  if (!tool.diff && name === 'Write' && tool.args && tool.args.content != null) {
    detailSource = tool.args.content;
    detailArgs = { ...tool.args, path: tool.args.path };
  }
  if (!tool.diff && name === 'Bash') detailSource = String(tool.output || '').replace(/\n?\[exit code: \d+\]\s*$/, '');
  const plain = tool.diff ? renderDiff(tool.diff) : renderPlain(detailSource, detailArgs);
  // ONLY-OFF ON A LONG LOG. A build failure is one line inside two hundred, and the card offers no
  // way to find it beyond scrolling. The marks the render already left are the whole mechanism:
  // a class on the card hides every line without one, and nothing is re-parsed.
  if (!tool.diff && plain.querySelector && plain.querySelector('[data-err]')
      && (detailSource || '').split('\n').length > 12) {
    // THE FILTER IS A VIEW OF THE CARD, and a repaint builds a new card: its state lives on the
    // tool, not on the class, or a streaming chunk would put every hidden line back.
    const only = el('button', 'tool-only-errors', tool.errorsOnly ? t('tool.allLines') : t('tool.onlyErrors'));
    only.type = 'button';
    only.title = t('tool.onlyErrorsHint');
    if (tool.errorsOnly) { detail.classList.add('errors-only'); only.classList.add('on'); }
    only.addEventListener('click', (e) => {
      e.stopPropagation();
      tool.errorsOnly = detail.classList.toggle('errors-only');
      only.classList.toggle('on', tool.errorsOnly);
      only.textContent = tool.errorsOnly ? t('tool.allLines') : t('tool.onlyErrors');
    });
    detail.appendChild(only);
  }
  detail.appendChild(plain);
  card.appendChild(detail);

  // ReadMediaFile attaches a real image; show it in the card.
  if (tool.media && tool.media.length) {
    for (const item of tool.media) {
      const mime = item.mimeType || 'application/octet-stream';
      let media;
      if (item.type === 'image') {
        media = el('img', 'tool-image');
      } else if (item.type === 'audio') {
        media = el('audio', 'tool-audio');
        media.controls = true;
      } else if (item.type === 'video') {
        media = el('video', 'tool-video');
        media.controls = true;
      } else continue;
      if (!item.data) continue;
      media.src = `data:${mime};base64,${item.data}`;
      if (media.tagName === 'IMG') media.alt = tool.name || 'attachment';
      detail.appendChild(media);
    }
  }
  return card;
}

/**
 * Added/removed counts from a structured diff.
 *
 * The counts come from hncode's own differ and travel with the event as `diffCounts`. The local
 * attempt at this listed every old line as removed and every new line as added, so an edit that
 * changed one word reported the whole block as rewritten.
 */
function countsOfDiff(diff) {
  if (!diff) return { add: 0, del: 0 };
  if (diff.counts && Number.isFinite(diff.counts.add)) return diff.counts;
  let add = 0;
  let del = 0;
  for (const row of (Array.isArray(diff.rows) ? diff.rows : [])) {
    if (row.type === 'add') add++;
    else if (row.type === 'del') del++;
  }
  return { add, del };
}

/**
 * The rows of an edit, computed by hncode's own differ.
 *
 * The local version listed every old line as a deletion and every new line as an addition, which
 * is not a diff: an edit that changed one word redrew the whole block. `src/diff.js` runs the LCS
 * and numbers rows from the real file, so the card shows what actually changed. The rows arrive
 * asynchronously (main imports the module), so the card fills when they land.
 */
function renderDiff(diff) {
  const box = el('div', 'diff');
  if (!diff) return box;
  const paint = (rows) => {
    box.textContent = '';
    for (const row of rows || []) {
      const kind = row.type === 'add' ? 'add' : row.type === 'del' ? 'del' : 'ctx';
      const line = el('div', 'diff-row ' + kind);
      line.appendChild(el('span', 'diff-num', row.no == null ? '' : String(row.no)));
      line.appendChild(el('span', 'diff-sign', kind === 'add' ? '+' : kind === 'del' ? '-' : ' '));
      line.appendChild(el('span', 'diff-text', row.text == null ? '' : String(row.text)));
      box.appendChild(line);
    }
  };
  if (Array.isArray(diff.rows)) { paint(diff.rows); return box; }
  if (window.hncode && window.hncode.diff) {
    window.hncode.diff.rows(diff).then((rows) => { paint(rows || []); })
      .catch(() => { /* an empty box is better than a wrong one */ });
  }
  return box;
}

/** Lines that name a failure, in the shapes CLI tools actually print them. */
const ERROR_LINE = /\b(error|failed|failure|fatal|exception|traceback|cannot|refused|denied|panic)\b|\bexit code [1-9]|✗|✖|ERR!/i;

/** The fallback: the raw output, still coloured when it happens to look like a diff. */
function renderPlain(output, args, isDiff = false) {
  const pre = el('pre');
  const text = output || (args ? JSON.stringify(args, null, 2) : '');
  if (!text) return pre;
  // A Read/Write result is source code; it is coloured by the terminal's tokenizer through
  // main, so both front ends agree on what a keyword looks like. Diff text keeps its own
  // +/- colouring instead.
  const path = String((args && (args.path || args.file_path)) || '');
  if (path && !isDiff) {
    annotateWithCliHighlight(pre, String(text), path);
    return pre;
  }
  for (const line of String(text).split('\n')) {
    const span = el('span', isDiff && /^\+[^+]/.test(line) ? 'diff-add' : isDiff && /^-[^-]/.test(line) ? 'diff-del' : '');
    // MARKED SO A LATER FILTER CAN HIDE IT WITHOUT RE-RENDERING. A long build log is mostly noise
    // around the one line that failed, and re-parsing the output to find that line is exactly the
    // work this render already did. The mark costs one attribute and lets the toggle be a class.
    if (ERROR_LINE.test(line)) span.dataset.err = '1';
    span.textContent = line + '\n';
    pre.appendChild(span);
  }
  return pre;
}

/**
 * Fill `pre` with the CLI's colouring for `text`, once it arrives.
 *
 * The call is async (main imports the tokenizer on demand), so the plain text is painted first
 * and replaced when the coloured version lands — a card that paused blank while a highlighter
 * loaded would be worse than one that settles a frame later.
 */
function annotateWithCliHighlight(pre, text, filePath) {
  pre.textContent = '';
  for (const line of text.split('\n')) pre.appendChild(el('span', '', line + '\n'));
  // The PATH goes over the wire, not a resolved language: main owns the name->language table,
  // and a profile object does not survive IPC — passing one made every listing come out grey.
  const lines = text.split('\n');
  // The same ceiling the Markdown blocks use: a long listing is already legible as text, and
  // colouring it costs one IPC round trip plus a span per token run.
  if (lines.length > 400) return;
  window.hncode.highlight.lines(lines, filePath).then((coloured) => {
    if (!coloured || !pre.isConnected) return;
    pre.textContent = '';
    for (const runs of coloured) {
      for (const run of runs) {
        const span = el('span', '', run.text);
        if (run.color) span.style.color = run.color;
        if (run.bold) span.style.fontWeight = '600';
        pre.appendChild(span);
      }
      pre.appendChild(document.createTextNode('\n'));
    }
  }).catch(() => { /* the plain paint stays */ });
}

function scrollToBottom() {
  const body = $('#chatBody');
  body.scrollTop = body.scrollHeight;
}

// ---- turn events -------------------------------------------------------------

function currentAssistant() {
  let m = state.messages[state.messages.length - 1];
  if (!m || m.role !== 'assistant' || !m.streaming) {
    m = { role: 'assistant', text: '', tools: [], streaming: true };
    state.messages.push(m);
  }
  return m;
}

/**
 * Draw the context gauge.
 *
 * `tokens` and `max` come from the CLI's `context` event, which used to be stripped from the
 * stream. The ring's circumference is 2*pi*8 = 50.27, so the dash offset is that number times
 * the unused fraction. The tooltip states the same thing in words, because a ring on its own
 * cannot say how many tokens are left.
 */
/**
 * Seed the gauge from the session record when a conversation is opened.
 *
 * `sessions:read` returns the tokens and cap the CLI saved with the conversation, so the ring
 * has something to draw before the first `context` event of a new turn. Uses the same painter,
 * so the two can never disagree about how a fraction becomes an arc.
 */
/**
 * Seed the stats panel's usage totals from the record when a conversation is opened.
 *
 * The terminal restores `session.usage` so a resumed conversation counts from what was already
 * spent; the window started at zero every time. The same record carries the same field, and
 * `sessions:read` returns it.
 */
function paintUsageFromRecord(id) {
  window.hncode.sessions.read(id).then((full) => {
    if (!full || state.currentId !== id) return;
    if (full.usage && typeof full.usage === 'object') state.liveUsage = full.usage;
  }).catch(() => { /* an unreadable record leaves the panel empty */ });
}

function paintGaugeFromRecord(id) {
  window.hncode.sessions.read(id).then((full) => {
    if (!full || state.currentId !== id) return;
    const tok = Number(full.ctxTokens);
    const max = Number(full.ctxMax);
    if (Number.isFinite(tok) && Number.isFinite(max) && max > 0) {
      state.ctxTokens = tok;
      state.ctxMax = max;
      // THE BREAKDOWN COMES BACK WITH THE RECORD. A `context` event only exists mid-turn, so a
      // conversation reopened from the rail had an empty panel: the ring could say how full it
      // was and nothing about what filled it.
      const bd = full.ctxBreakdown && typeof full.ctxBreakdown === 'object' ? full.ctxBreakdown : null;
      updateContextRing(tok, max, bd);
      // A panel that is already open shows the figures it was opened with; without this it kept
      // an empty breakdown until it was closed and opened again.
      const panel = $('#ctxPanel');
      if (panel && !panel.hidden) paintContextBreakdown();
    }
  }).catch(() => { /* an unreadable record leaves the ring hidden */ });
}

function updateContextRing(tokens, max, breakdown) {
  // The breakdown arrives with every context event; keep it for the ring's panel.
  if (breakdown) state.contextBreakdown = breakdown;
  // KEPT FOR THE STATS PANEL. The ring draws the same numbers, but the panel read the session
  // record — which only gains them when the turn ends, so its context row was blank for the
  // whole turn that produced them.
  if (Number.isFinite(Number(tokens)) && Number(tokens) >= 0) state.ctxTokens = Number(tokens);
  if (Number.isFinite(Number(max)) && Number(max) > 0) state.ctxMax = Number(max);
  const used = Number(tokens) || 0;
  const cap = Number(max) || 0;
  const CIRC = 50.27;

  // BOTH RINGS ARE DRAWN. There is one in the composer and one in the new-session pane, and only
  // the first was ever updated — so a session started from the new-session pane showed no gauge
  // at all until it was reopened from the rail.
  const rings = [
    { ring: $('#ctxRing'), fill: $('#ctxFill') },
    { ring: $('#newCtxRing'), fill: $('#newCtxFill') },
  ];

  for (const { ring, fill } of rings) {
    if (!ring) continue;
    if (!cap) { ring.hidden = true; continue; }

    const frac = Math.max(0, Math.min(1, used / cap));
    ring.hidden = false;
    if (fill) fill.style.strokeDashoffset = String(CIRC * (1 - frac));

    ring.classList.toggle('warn', frac >= 0.6 && frac < 0.85);
    ring.classList.toggle('hot', frac >= 0.85);
    // THE COLOUR NEEDS A SENTENCE. A ring that turns amber and then red says something is wrong
    // without saying what, or what to do about it; the tooltip is where a one-line readout can
    // carry the advice, and it is already the place a reader looks for the numbers.
    const advice = frac >= 0.85 ? t('ctx.adviceFull')
      : frac >= 0.6 ? t('ctx.adviceWarm')
      : '';
    ring.title = t('ctx.tip', {
      used: fmtTokens(used),
      max: fmtTokens(cap),
      pct: Math.round(frac * 100),
    }) + (advice ? ' \u2014 ' + advice : '');
  }
}


/** Replace the text of the last message in place, keeping its node (and its place) stable. */
// STREAMING UPDATES ARE COALESCED TO ONE PAINT PER FRAME. Chunks can arrive faster than the
// display refreshes; a querySelector + full textContent rewrite for each of them was the last
// per-token cost left after the DOM-rebuild fixes, and the reader cannot see more frames than
// the screen shows anyway.
let tailPending = null;
let tailFrameQueued = false;

function updateStreamingTail(m) {
  tailPending = m;
  if (tailFrameQueued) return;
  tailFrameQueued = true;
  requestAnimationFrame(() => {
    tailFrameQueued = false;
    const m2 = tailPending;
    tailPending = null;
    if (m2) paintStreamingTail(m2);
  });
}

function paintStreamingTail(m) {
  const body = $('#chatBody');
  // THE LAST ELEMENT IS NOT ALWAYS THE REPLY: the session-actions bar is appended after the
  // transcript once a reply has any text, so `lastElementChild` was that bar while streaming.
  // The lookup then failed and every token took the full-rebuild path — the exact cost this
  // function exists to avoid.
  let last = body.lastElementChild;
  while (last && !last.classList.contains('msg')) last = last.previousElementSibling;
  if (!last || !last.classList.contains('assistant')) { renderMessages(); return; }
  const txt = last.querySelector('.msg-text');
  if (!txt) { renderMessages(); return; }
  // Plain text WHILE streaming: re-parsing a growing Markdown tree on every token rebuilds
  // the whole subtree and makes long replies stutter. onTurnDone re-renders with Markdown.
  //
  // The caret is MOVED, not appended per chunk. Appending left one dead span behind for every
  // token, so a long reply accumulated thousands of nodes and the card visibly reflowed.
  const caret = txt.querySelector('.caret');
  if (caret) txt.removeChild(caret);
  txt.textContent = m.text;
  txt.appendChild(el('span', 'caret'));

  // THE THINKING CARD. Reasoning is worth reading, so it is a CARD that stays — the reply
  // starting does not remove it and does not collapse it. While the answer has not begun it
  // reads "Thinking…" with a moving indicator; afterwards the label settles to "Thought" and
  // the text stays in view. A click folds it away for a reader who wants the answer only.
  const prior = last.querySelector('.think-strip');
  if (String(m.thinking || '').trim()) {
    const strip = prior || el('div', 'think-strip');
    const live = !!m.streaming && !String(m.text || '').trim();
    strip.classList.toggle('thinking', live);
    const head = el('div', 'think-head');
    head.appendChild(el('span', 'think-label', live ? t('chat.thinkingNow') : t('chat.thought')));
    if (live) head.appendChild(el('span', 'think-dots'));
    const bodyBox = el('div', 'think-body');
    bodyBox.textContent = String(m.thinking);
    // COLLAPSED IS THE ONLY HIDDEN STATE, and the reader chose it. `open` used to mean the
    // opposite, so a card nobody had touched closed itself as soon as prose arrived.
    bodyBox.hidden = strip.classList.contains('collapsed');
    head.addEventListener('click', () => {
      strip.classList.toggle('collapsed');
      bodyBox.hidden = strip.classList.contains('collapsed');
    });
    strip.replaceChildren(head, bodyBox);
    if (!prior) last.insertBefore(strip, txt);
  } else if (prior) prior.remove();

  // Only follow the tail when the reader has not scrolled up to read something earlier.
  if (state.pinnedToBottom !== false) scrollToBottom();
}

/** A context-management event is shown as a quiet tool-style card, not mixed into the reply. */
function showContextNotice(text) {
  state.messages.push({ role: 'tool', text: '', streaming: false,
    tool: { name: 'Context', args: {}, output: text, status: 'ok', open: toolStartsOpen() } });
  renderMessages();
}

/**
 * Append streamed output to an open tool card.
 *
 * Two costs were paid on EVERY chunk: a scan of every `.tool` element in the transcript to find
 * this one, and a full rebuild of the `<pre>` — which also started a fresh highlighting round
 * trip. A command that prints a thousand lines did that a thousand times. The card is now looked
 * up once and cached, the redraw is coalesced to one per frame, and the existing `<pre>` is
 * rewritten in place so the reader's scroll position inside a long output survives.
 */
const toolCardCache = new WeakMap();
const toolPaintQueued = new WeakSet();

function updateToolOutput(tool) {
  // THE SAME OPEN RULE THE RENDER USES. A failed card is painted open while `tool.open` is still
  // undefined, so testing the flag alone skipped every streaming update to exactly the cards
  // whose output matters most.
  if (!(tool.open || (tool.failed && tool.open !== false))) return;
  let card = toolCardCache.get(tool);
  if (!card || !card.isConnected) {
    card = [...document.querySelectorAll('.tool')].find((n) => n.dataset.toolId === tool.id);
    if (!card) return;
    toolCardCache.set(tool, card);
  }
  const detail = card.querySelector('.tool-detail');
  if (!detail) return;
  if (toolPaintQueued.has(detail)) return;
  toolPaintQueued.add(detail);
  requestAnimationFrame(() => {
    toolPaintQueued.delete(detail);
    if (!detail.isConnected) return;
    const pre = detail.querySelector('pre');
    if (pre) {
      pre.replaceWith(renderPlain(tool.output, tool.args));
      return;
    }
    detail.textContent = '';
    detail.appendChild(renderPlain(tool.output, tool.args));
  });
}

// EVENTS FOR A SESSION YOU ARE NOT LOOKING AT ARE KEPT, NOT DROPPED.
//
// A turn running in the background still produces everything the transcript needs, and the old
// guard threw all of it away: switching back meant the transcript was whatever had been saved
// when you left, with the rest of the turn invisible. The events are buffered per session and
// replayed on open — the same reason the runtime snapshot is pushed per session.
//
// The buffer is bounded: a very long turn replays from the FILE when it ends anyway, since
// turn-done re-reads the record. This only covers the turn you switched away from mid-flight.
const backlogs = new Map();   // sessionId -> [{ sessionId, event }]
const BACKLOG_MAX = 400;
function backlogFor(id) {
  let b = backlogs.get(id);
  if (!b) { b = []; backlogs.set(id, b); }
  return b;
}

function onTurnEvent({ sessionId, event }) {
  // NOT THE SESSION ON SCREEN: park it. Dropping the turn you left was why coming back showed
  // only the part that had been saved before you switched away.
  if (sessionId !== state.currentId) {
    const b = backlogFor(sessionId);
    b.push({ sessionId, event });
    if (b.length > BACKLOG_MAX) b.splice(0, b.length - BACKLOG_MAX);
    return;
  }
  // `currentAssistant()` is deliberately NOT called here: gauge and lifecycle events must
  // not create a message row.
  switch (event.type) {
    case 'data': {
      const m = currentAssistant();
      m.text += String(event.text || '');
      // Update only the node for this reply. Rebuilding the whole list on every token made
      // earlier bubbles replay their entrance animation and re-parsed every message, so a
      // fast stream looked like one sudden block at the end.
      updateStreamingTail(m);
      break;
    }
    case 'think': {
      // Reasoning streams separately from the reply. The terminal draws a live "thinking…" block;
      // dropping it here left the window showing nothing at all during a long think, which reads
      // as a hang. The text accumulates on the current assistant message and renders as a
      // collapsed strip above the reply — openable, but out of the way.
      const m = currentAssistant();
      m.thinking = (m.thinking || '') + String(event.text || '');
      updateStreamingTail(m);
      break;
    }
    case 'tool_start': {
      const m = currentAssistant();
      m.tools.push({ id: event.id, name: event.name, args: {}, output: '', status: 'running', open: toolStartsOpen(), startedAt: Date.now() });
      renderMessages();
      break;
    }
    case 'tool_args': {
      const m = currentAssistant();
      const tool = m.tools.find((x) => x.id === event.id);
      if (tool) tool.args = tool.args || {};
      break;
    }
    case 'tool_output': {
      const m = currentAssistant();
      const tool = m.tools.find((x) => x.id === event.id);
      if (tool) {
        tool.output += String(event.chunk || '');
        updateToolOutput(tool);
      }
      break;
    }
    case 'tool_use': {
      const m = currentAssistant();
      let tool = m.tools.find((x) => x.id === event.id);
      if (!tool) { tool = { id: event.id, name: event.name, args: event.args, output: '', status: 'running', open: toolStartsOpen(), startedAt: Date.now() }; m.tools.push(tool); }
      tool.args = event.args || tool.args;
      if (!tool.startedAt) tool.startedAt = Date.now();
      break;
    }
    case 'tool_result': {
      const m = currentAssistant();
      const tool = (event.id && m.tools.find((x) => x.id === event.id)) || m.tools[m.tools.length - 1];
      if (tool) {
        // tool_output streams raw chunks while a command runs; tool_result carries the
        // COMPLETE text. Appending both would show every line twice.
        if (event.content != null) tool.output = String(event.content);
        else if (event.text != null) tool.output = String(event.text);
        if (event.editDiff) tool.diff = event.editDiff;
        if (event.media) { tool.media = event.media; tool.open = true; }
        tool.failed = event.failed === true;
        // HOW LONG IT TOOK, measured here. The stream carries no duration and the window already
        // sees both ends of the call: a slow command is the first thing anyone asks about when a
        // turn drags, and the alternative is a second field on the wire.
        if (tool.startedAt) tool.elapsedMs = Math.max(0, Date.now() - tool.startedAt);
        if (tool.failed) tool.status = 'err';
        else if (!tool.status || tool.status === 'running') tool.status = 'ok';
      }
      break;
    }
    case 'result':
      // A fresh session gets its real id only when the run finishes; the events from this
      // child were keyed on the transient id, so remap the running child before the next turn.
      if (event.sessionId && String(state.currentId).startsWith('new-')) {
        const transient = state.currentId;
        state.currentId = event.sessionId;
        window.hncode.turn.remap(transient, event.sessionId);
        // AND EVERYTHING ELSE KEYED ON THE OLD ID.
        //
        // The turn's owner and the queued lines carry the transient id too. Leaving them behind
        // broke the drain: a line typed during that first turn was tagged `new-…`, the session
        // became `abc`, and the ownership test then skipped it forever — the message sat in the
        // queue and never sent.
        if (state.turnSessionId === transient) state.turnSessionId = event.sessionId;
        for (const item of state.queued) {
          if (item && item.sessionId === transient) item.sessionId = event.sessionId;
        }
        renderQueue();
        // The prompt history is stored under the session id as well, so the lines typed while
        // this session was still `new-…` lived under a key nothing would read again.
        movePromptHistory(transient, event.sessionId);
      }
      // A non-zero exit still emits a result, with the failure in `error`. Without this the
      // transcript showed a clean ending for a run that actually failed.
      if (event.error || event.timedOut) {
        // THE CLI SENDS A STRING HERE, not an object: `"LLM request failed after 3 attempt(s)
        // (503): {...}"`. Reading only `.message` fell through to `String(error)` on an object
        // and printed "[object Object]", which is not a reason anybody can act on.
        const raw = event.error;
        const msg = event.timedOut ? t('error.timeout')
          : (typeof raw === 'string' ? raw
            : (raw && typeof raw.message === 'string' && raw.message) || '');
        // An error row, not an assistant message: a failed run did not say anything.
        state.messages.push({ role: 'tool', text: '', streaming: false,
          tool: { name: 'stderr', args: {}, output: msg ? t('error.send', { msg }) : t('error.failed'), status: 'err', open: true, failed: true } });
        renderMessages();
      }
      return;
    case 'compacting':
      showContextNotice(t('notice.compacting'));
      return;
    case 'tool_stdin_waiting': {
      // A COMMAND IS SITTING AT A PROMPT. `waiting` means the foreground process has gone quiet
      // mid-line, which is what a password or a `y/n` looks like from here. Without this the
      // composer stayed a normal send box: whatever the user typed went to the MODEL instead of
      // the process that was waiting for it, and the command sat there until it timed out.
      state.stdinMode = !!event.waiting;
      state.stdinToolId = event.waiting ? (event.id || null) : null;
      updateComposer();
      if (event.waiting) showContextNotice(t('chat.stdinWaiting'));
      // THE MARK IS A CLASS ON AN EXISTING CARD, so it comes off in place: the row count has not
      // changed, and `renderMessages` would take its incremental path and repaint nothing.
      for (const n of document.querySelectorAll('.tool.waiting-stdin')) n.classList.remove('waiting-stdin');
      if (event.waiting) {
        const card = event.id && document.querySelector('.tool[data-tool-id="' + event.id + '"]');
        if (card) card.classList.add('waiting-stdin');
      }
      return;
    }
    case 'step_start':
      // WHICH ROUND IS RUNNING. The terminal counts steps live in its status line; the window
      // stored the number only in the session record, so during a long turn the stats panel
      // showed zero until the turn finished. One counter, updated per round.
      state.liveSteps = (state.liveSteps || 0) + 1;
      return;
    case 'compacted':
      // THE GAUGE FOLLOWS THE COMPACTION. These events carry the size AFTER the pass, and the
      // history they describe no longer exists in its old form — without this the ring kept the
      // pre-compaction figure until the next provider report, which looked like compaction freed
      // nothing.
      updateContextRing(Number(event.after) || 0, state.ctxMax || 0, null);
      showContextNotice(t('notice.compacted', { before: fmtTokens(event.before), after: fmtTokens(event.after) }));
      return;
    case 'results_trimmed':
      // Same rule, same reason: the trim pass reports what is left.
      if (Number(event.after) > 0) updateContextRing(Number(event.after), state.ctxMax || 0, null);
      showContextNotice(t('notice.trimmed', { n: event.elided || 0 }));
      return;
    case 'incomplete':
      showContextNotice(t('notice.incomplete', { reason: event.reason || '' }));
      return;
    case 'compaction_cancelled':
      showContextNotice(t('notice.compactCancelled', { reason: event.reason || '' }));
      return;
    case 'truncation_recovery':
      showContextNotice(t('notice.recovery', { n: event.attempt || 1 }));
      return;
    case 'steer':
      // A line the CLI injected into the RUNNING turn. It becomes a user row because that is
      // exactly what the model received — the transcript has to match the request, or a later
      // reader cannot tell why the model answered a thing that is not in the history.
      if (String(event.text || '').trim()) {
        state.messages.push({ role: 'user', text: String(event.text), tools: [], streaming: false });
        renderMessages();
        if (state.pinnedToBottom !== false) scrollToBottom();
      }
      return;
    case 'aborted':
    case 'stopped':
      // The turn ended early by request. turn-done finalises the UI; this says WHY, which the
      // bare completion does not.
      showContextNotice(t('notice.turnStopped'));
      return;
    case 'done':
      // The turn finished cleanly. `turn-done` does the finalising (streaming flag, session
      // reload, queue drain); this branch exists so the case is explicit rather than an
      // accidental fall-through, and the coverage test can see it.
      return;
    case 'goal': {
      // WHAT THE AGENT IS WORKING TOWARDS. The objective is state, not chat: shown here, beside
      // the todos it sits next to in the terminal.
      state.goal = String(event.goal || '');
      state.goalOwner = String(event.owner || 'agent');
      paintGoalLine();
      // A PANEL THAT IS OPEN STAYS LIVE: the stats panel shows the goal, so it repaints here too.
      if (!$('#statsPanel').hidden) paintSessionStats();
      // A restart is announced with `round`, so the transcript says why the turn came back.
      if (Number(event.round) > 0) {
        showContextNotice(t('notice.goalRestart', { n: event.round, goal: state.goal }));
      }
      return;
    }
    case 'todos':
      // The agent maintains a todo list through its own tool; keep the latest state so the
      // session-status panel can show it without asking the model again.
      state.liveTodos = Array.isArray(event.todos) ? event.todos : [];
      // A PANEL THAT IS OPEN STAYS LIVE. It only repainted on open, so a task list that changed
      // under a visible panel kept showing the state from when it was opened — stale in exactly
      // the moment the reader is looking at it.
      if (!$('#todoPanel').hidden) paintTodos();
      paintGoalLine();
      paintWorkingTodos();
      return;
    case 'usage':
      // Provider-reported token totals; the status panel shows them when present.
      state.liveUsage = event.total || event.usage || null;
      // The usage panel repaints on open only — same staleness the todo panel had.
      if (!$('#statsPanel').hidden) paintSessionStats();
      return;
    case 'context':
      // The window gauge. It changes no message, so it returns early instead of re-rendering.
      updateContextRing(event.tokens, event.max, event.breakdown);
      return;
    case 'stderr':
      // A background session's stderr, replayed on open. Same renderer as the live path.
      renderStderrRow(String(event.text || ''));
      break;
    case 'approval-request':
      // Reuse a grant already given this session instead of asking again.
      window.hncode.approvals.check(sessionId, event.name, event.args)
        .then((already) => {
          if (already) window.hncode.turn.approve(sessionId, event.id, true);
          else showApproval(sessionId, event);
        })
        // A FAILED LOOKUP MUST NOT SWALLOW THE REQUEST: falling through to the dialog asks the
        // reader, which is the safe direction.
        .catch(() => showApproval(sessionId, event));
      return;
    case 'question-request':
      questionDialog.open({ sessionId, id: event.id, questions: event.questions });
      return;
    case 'error': {
      // AN EMPTY OBJECT IS NOT A MESSAGE. The CLI emits `{"type":"error","error":{}}` for a
      // failure it has already described in the `result` event, and `String({})` printed
      // "[object Object]" into the reply — a transport failure rendered as prose that meant
      // nothing. The real reason arrives with `result`, which handles its own error row.
      const reason = typeof event.error === 'string' ? event.error
        : (event.error && typeof event.error.message === 'string' && event.error.message) || '';
      if (!reason) return;
      const m = currentAssistant();
      m.text += '\n\n' + t('error.send', { msg: reason });
      break;
    }
    default:
      return;
  }
  renderMessages();
  requestAnimationFrame(scrollToBottom);
}

async function onTurnDone({ sessionId, finalId, code }) {
  // An exception in an IPC callback would vanish as an unhandled rejection and leave the
  // turn marked running forever. Show it in the transcript and release the composer.
  try {
    // The renderer switched to the real id on `result`; the child exited under the transient one.
    if (finalId !== state.currentId && sessionId !== state.currentId) return;
    // THE TURN IS OVER WHATEVER IS ON SCREEN. This used to return for a session that was no
    // longer current, leaving activeTurn true — the composer then showed "working" in every
    // other session with nothing running to stop.
    const wasThisTurn = state.turnSessionId === sessionId || state.turnSessionId === finalId;
    state.activeTurn = false;
    state.turnSessionId = null;
    updateComposer();
    // A turn that has ended owns no pending decision, whether it ended cleanly or not.
    clearTimeout(state.approvalTimer);
    state.approval = null;
    pendingApprovals.length = 0;
    $('#approvalSheet').hidden = true;
    paintWaitingTitle(false);
    if (!wasThisTurn) {
      // Not the visible session: refresh the rail and stop here, the transcript is untouched.
      await refreshSessions();
      return;
    }
    const m = state.messages[state.messages.length - 1];
    if (m && m.streaming) {
      m.streaming = false;
      // AN EMPTY BUBBLE IS NOT A REPLY. A turn that produced no prose (only tool calls, or none at
      // all) leaves an assistant bubble with nothing in it — a blank row between the tool cards,
      // with the copy button under it. Only the screen: the CLI is the one that writes the
      // transcript, and it does not save an empty message either.
      if (!String(m.text || '').trim() && !(m.tools || []).length) state.messages.pop();
    }
    // A NON-ZERO EXIT WITHOUT A RESULT MEANS THE PROCESS DIED. `turn-error` covers a failed
    // spawn and `result.error` a failed run; a crash or a kill had neither, so the window
    // showed a clean ending for a turn that produced nothing.
    if (Number(code) > 0) {
      state.messages.push({ role: 'tool', text: '', streaming: false,
        tool: { name: 'stderr', args: {}, output: t('error.cliExited', { code }), status: 'err', open: true, failed: true } });
    }
    state.stdinMode = false;
    state.stdinToolId = null;
    updateComposer();
    renderMessages();
    // Await the refresh: openSession reads state.sessions for the title and mode.
    await refreshSessions();
    await openSession(finalId || sessionId, { keepQueue: true });
    // THE RECORD IS WRITTEN AFTER THE CHILD EXITS, so the read inside `openSession` can land
    // before the file has the turn's context figures. One short re-read after everything has
    // settled is what makes the gauge and its breakdown describe the turn that just finished.
    setTimeout(() => {
      const id = state.currentId;
      if (!id || String(id).startsWith('new-')) return;
      paintGaugeFromRecord(id);
    }, 600);
    setTimeout(drainQueue, 60);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    console.error('turn-done failed:', msg);
    state.messages.push({ role: 'assistant', text: t('error.send', { msg }), tools: [], streaming: false });
    state.activeTurn = false;
  state.turnSessionId = null;
  // Stdin mode belongs to the turn that just ended; its process is gone.
  state.stdinMode = false;
  state.stdinToolId = null;
    updateComposer();
    renderMessages();
    // A failure here must not strand the lines typed during the turn.
    setTimeout(drainQueue, 60);
  }
}

function onTurnError({ sessionId, finalId, error }) {
  if (finalId !== state.currentId && sessionId !== state.currentId) return;
  // The error is the CLI's, not the model's. Appending it to the assistant bubble put a
  // transport failure inside the reply and styled it as prose; when the turn had produced no
  // text yet, that bubble contained nothing but the error, which read as the model saying it.
  const m = currentAssistant();
  m.streaming = false;
  state.messages.push({ role: 'tool', text: '', streaming: false,
    tool: { name: 'stderr', args: {}, output: t('error.send', { msg: error }), status: 'err', open: true, failed: true } });
  state.activeTurn = false;
  state.turnSessionId = null;
  // Stdin mode belongs to the turn that just ended; its process is gone.
  state.stdinMode = false;
  state.stdinToolId = null;
  updateComposer();
  renderMessages();
  refreshSessions();
  setTimeout(drainQueue, 60);
  // The child that would have read the answer is gone; its dialog cannot be answered.
  clearTimeout(state.approvalTimer);
  state.approval = null;
  pendingApprovals.length = 0;
  $('#approvalSheet').hidden = true;
  paintWaitingTitle(false);
}

// ---- approval ----------------------------------------------------------------

// A SECOND REQUEST MUST NOT REPLACE THE FIRST. Two sessions can reach a prompt at the same
// time; the older code assigned `state.approval` outright, so the earlier dialog vanished and
// its turn waited out the five-minute timeout as a denial. Requests wait here instead.
const pendingApprovals = [];

function showApproval(sessionId, event) {
  const req = { sessionId, id: event.id, name: event.name, args: event.args };
  // A DIALOG IS ALREADY UP: queue rather than replace it. The request it would have hidden
  // waits out the CLI timeout as a denial, which reads as the user refusing a call they never saw.
  if (state.approval) { pendingApprovals.push(req); return; }
  paintApproval(req);
}

/**
 * Put the waiting state in the window title.
 *
 * The sheet is the only sign that a turn is blocked on an answer, and a window behind another
 * application shows none of it while the CLI counts down five minutes to a denial.
 *
 * The mark is ADDED AND REMOVED rather than cached against a saved base: the title changes when a
 * session is opened or renamed, and a base captured once would put the old one back afterwards.
 */
function paintWaitingTitle(waiting) {
  const mark = t('approval.waiting') + ' ';
  const was = String(document.title || '');
  const plain = was.startsWith(mark) ? was.slice(mark.length) : was;
  document.title = waiting ? mark + plain : plain;
}

/** Put one request on screen, with its own expiry. */
function paintApproval(req) {
  state.approval = req;
  // The question names the action, not just the tool: "Bash: rm -rf build" is answerable,
  // "Allow Bash?" is not.
  const label = toolLabel(req.name, req.args);
  $('#approvalAsk').textContent = [label.verb, label.target].filter(Boolean).join(': ');
  // The session is named too: with requests queued from more than one conversation, the action
  // alone does not say whose turn is waiting on the answer.
  const s = (state.sessions || []).find((x) => x.id === req.sessionId);
  if (s && s.title) {
    $('#approvalAsk').textContent += ' \u2014 ' + s.title;
  }
  const detail = $('#approvalDetail');
  detail.textContent = JSON.stringify(req.args || {}, null, 2);
  detail.hidden = true;
  $('#approvalSheet').hidden = false;
  // A WINDOW IN THE BACKGROUND CANNOT ASK. The sheet is the only sign that a turn is blocked on an
  // answer, and the CLI gives up after five minutes — so the title says it too, which is the one
  // part of the window a taskbar or an alt-tab list still shows.
  paintWaitingTitle(true);
  // The terminal answers an approval with one key; a window should not require a mouse.
  requestAnimationFrame(() => $('#approvalAllow').focus());
  // The CLI waits five minutes for an answer, then treats it as a denial. Do not leave a
  // dialog on screen that can no longer be answered.
  clearTimeout(state.approvalTimer);
  state.approvalTimer = setTimeout(() => {
    $('#approvalSheet').hidden = true;
    paintWaitingTitle(false);
    // THE DECISION EXPIRES WITH THE DIALOG: the CLI has already treated the silence as a
    // denial, so keeping it here would let a stray click answer a turn that is over.
    state.approval = null;
    showNextApproval();
  }, 5 * 60_000);
}

/** The next queued request, if any. */
function showNextApproval() {
  if (state.approval) return;
  const next = pendingApprovals.shift();
  if (!next) return;
  paintApproval(next);
}

/**
 * Answer the pending prompt.
 *
 * `remember` is the terminal's Ctrl+A: the decision covers every later call of the same SHAPE
 * for the rest of the session. It used to be implied by a plain Allow, so one Yes quietly
 * authorised every future `Bash: npm test` — the reader had answered about one command and the
 * window recorded a policy. Allow is now what it says, and the session grant is its own button.
 */
function answerApproval(approved, remember) {
  clearTimeout(state.approvalTimer);
  const a = state.approval;
  if (!a) return;
  window.hncode.turn.approve(a.sessionId, a.id, approved);
  if (approved && remember && a.name && a.args) {
    window.hncode.approvals.remember(a.sessionId, a.name, a.args);
    showContextNotice(t('approval.remembered', { what: toolLabel(a.name, a.args).target || a.name }));
  }
  state.approval = null;
  $('#approvalSheet').hidden = true;
  paintWaitingTitle(false);
  showNextApproval();
}

// ---- composer ----------------------------------------------------------------

// ---- workspace and permission ------------------------------------------------

/** The state a session is in before its first message: workspace and permission, no history. */
/**
 * Show one of the main region's views: the transcript, the new-session pane, or a whole page.
 *
 * A page REPLACES the conversation area the way the new-session pane does — it is not a dialog
 * on top of it. MCP and schedules are places you work, so they get the space the transcript
 * gets, and Esc or the rail's session list takes you back.
 */
const PAGES = { mcp: '#mcpPage', schedule: '#schedPage' };

function showPage(name) {
  const id = name && PAGES[name];
  if (!id) return hidePages();
  for (const sel of Object.values(PAGES)) {
    const el2 = $(sel);
    if (el2) el2.hidden = !(sel === id);
  }
  // The conversation steps aside while a page is open, exactly as it does for a new session.
  $('.composer-wrap').hidden = true;
  $('#chatBody').hidden = true;
  $('#newPane').hidden = true;
  $('#sessionList').querySelectorAll('.session.active').forEach((n) => n.classList.remove('active'));
  if (name === 'mcp') loadMcpServers();
  if (name === 'schedule') loadSchedules();
}

function hidePages() {
  for (const sel of Object.values(PAGES)) {
    const el2 = $(sel);
    if (el2) el2.hidden = true;
  }
}

function showNewPane(on) {
  // A page is one of the main views; opening a session returns to the transcript.
  hidePages();
  // Only a REAL transition animates: `showNewPane(false)` also runs when a turn finishes and the
  // saved session is reopened, and the composer is already at the bottom then. Flipping from the
  // new-session pane's position in that case would fly it down from a place it never was.
  const fromNewPane = on ? null : flipSource();
  $('#newPane').hidden = !on;
  $('.composer-wrap').hidden = on;
  // The transcript keeps its space even when empty, which pushed the centred group downward by
  // half a screen. Hiding it is what lets the pane centre against the whole card.
  $('#chatBody').hidden = on;
  // Do NOT clear the queue here. showNewPane(false) runs when a turn finishes and the saved
  // session is reopened — clearing here would discard every line the user typed while that
  // turn was running, just before drainQueue could send them. Only the explicit New Session
  // action clears the queue.
  // A NEW SESSION STARTS WITH NO GAUGE. The ring kept the size of the conversation that was
  // just left, so an empty new-session pane showed a partly full context bar.
  if (on) {
    const ring = $('#newCtxRing');
    if (ring) ring.hidden = true;
  }
  renderQueue();
  if (on) {
    requestAnimationFrame(() => {
      typeGreeting();
      $('#newPrompt').focus();
    });
  } else if (fromNewPane) {
    flipComposer(fromNewPane);
  }
}

/**
 * The rect the composer should appear to start from: the new-session card, if it is on screen.
 *
 * Read BEFORE the panes swap, because hiding the pane discards the layout this needs.
 */
function flipSource() {
  if ($('#newPane').hidden) return null;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  if (document.documentElement.classList.contains('reduced-motion')) return null;
  const card = $('#newPane .new-card');
  return card ? card.getBoundingClientRect() : null;
}

/**
 * Slide the composer from the new-session card's place down to its own.
 *
 * A FLIP: measure where it must end, put it back at the origin with a transform, then release the
 * transform so the browser animates the difference. The curve is ease-out with a long tail —
 * fast at the start, settling into place — because a linear slide over this distance reads as a
 * jump cut, and a symmetric ease reads as a wobble.
 */
function flipComposer(from) {
  const card = $('.composer-wrap .new-card');
  if (!card || !from) return;
  const to = card.getBoundingClientRect();
  if (!to.width || !to.height) return;

  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const sx = from.width / to.width;
  const sy = from.height / to.height;

  card.style.transition = 'none';
  card.style.transformOrigin = 'top left';
  card.style.willChange = 'transform';
  card.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  card.style.zIndex = '2';
  // Force the browser to accept that as the starting frame; without this read the transform and
  // the transition are applied in the same style recalculation and nothing animates.
  void card.offsetWidth;

  card.style.transition = 'transform 420ms cubic-bezier(.16, 1, .3, 1)';
  card.style.transform = '';
  const done = () => {
    card.style.transition = '';
    card.style.transform = '';
    card.style.transformOrigin = '';
    card.style.willChange = '';
    card.style.zIndex = '';
    card.removeEventListener('transitionend', done);
  };
  card.addEventListener('transitionend', done);
  // A transition that never fires (a tab in the background, a hidden window) must not leave the
  // inline styles behind, so the same cleanup is on a timer slightly after the curve ends.
  setTimeout(done, 500);
}


/**
 * Type a greeting in, one character at a time.
 *
 * The long form only fits when the pane is wide enough for it AND for the margins beside it; a
 * sentence that wraps to a second line is worse than the short name, so the width decides, not
 * the language. Which sentence is picked at random, so opening a session twice does not feel
 * like the same screen twice. Reduced motion skips straight to the finished text.
 */
let greetingRun = 0;
function typeGreeting() {
  const node = $('#newGreeting');
  if (!node) return;

  const wide = (node.clientWidth || 0) >= 420;
  let text;
  if (wide) {
    const list = t('new.greetings');
    const pool = Array.isArray(list) ? list : [];
    text = pool.length ? pool[Math.floor(Math.random() * pool.length)] : t('new.greetingShort');
  } else {
    text = t('new.greetingShort');
  }

  const run = ++greetingRun;
  node.textContent = '';
  node.classList.remove('done');

  const caret = el('span', 'caret');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    node.textContent = text;
    node.classList.add('done');
    return;
  }

  let i = 0;
  // 70ms a character with a short delay before the first: at 38ms a ten-character line finished
  // before the eye had moved to it, and the typing read as a pop-in.
  const tick = () => {
    if (run !== greetingRun) return;          // a newer run took over
    node.textContent = text.slice(0, i);
    node.appendChild(caret);
    if (i++ < text.length) setTimeout(tick, 70);
    else node.classList.add('done');
  };
  setTimeout(tick, 160);
}

/** Changing the folder chip writes it to the session, not just to local UI state. */
function setWorkspace(dir) {
  state.workspace = dir;
  if (state.currentId && !String(state.currentId).startsWith('new-')) {
    window.hncode.sessions.setWorkspace(state.currentId, dir);
    const s = state.sessions.find((x) => x.id === state.currentId);
    if (s) s.workspace = dir;
  }
  renderWorkspace();
}

function renderWorkspace() {
  // The full path lives in the tooltip; the chip carries only the last two segments so a
  // deep directory does not widen the strip.
  const dir = state.workspace || '';
  const name = dir ? dir.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : t('ws.none');
  // Two places show the folder: the new-session strip and the running session's strip.
  for (const id of ['#wsName', '#wsName2']) {
    const n = $(id);
    if (!n) continue;
    n.textContent = name;
    n.title = dir || t('ws.none');
  }
  updateComposer();
}

function renderPermission() {
  const p = PERMISSIONS.find((x) => x.id === state.permission) || PERMISSIONS[0];
  for (const id of ['#permChip', '#permChip2']) {
    const chip = $(id);
    if (!chip) continue;
    chip.textContent = t(p.labelKey);
    // Only "auto" wears a colour: it is the level that stops asking entirely.
    chip.classList.toggle('auto', p.id === 'auto');
  }
  const list = $('#permList');
  if (list) {
    list.textContent = '';
    for (const opt of PERMISSIONS) {
      const row = el('div', 'perm-item' + (opt.id === state.permission ? ' on' : '') + (opt.id === 'auto' ? ' auto' : ''));
      row.appendChild(el('div', 'pi-name', t(opt.labelKey)));
      row.appendChild(el('div', 'pi-desc', t(opt.descKey)));
      row.addEventListener('click', () => {
        state.permission = opt.id;
        localStorage.setItem('hncode.permission', opt.id);
        // The TUI writes the mode into the session; do the same so a resumed session starts
        // in the same mode. Fire-and-forget: no need to block the dialog on a disk write.
        if (state.currentId && !String(state.currentId).startsWith('new-')) {
          // A rejected write must not become an unhandled rejection; the chip already moved, and
          // the mode is re-sent with the next turn's options anyway.
          window.hncode.sessions.setMode(state.currentId, opt.id).catch(() => {});
        }
        renderPermission();
        hidePopover($('#permPopover'));
      });
      list.appendChild(row);
    }
  }
}

/** Open a popover above the control that asked for it. */
function placePopover(pop, anchor) {
  // Remembered so a resize can put the panel back beside the same control.
  pop.__anchor = anchor;
  pop.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth || 300;
  const h = pop.offsetHeight || 200;
  const above = r.top - 8;
  const below = window.innerHeight - r.bottom - 8;
  const goUp = above >= h || above >= below;
  pop.style.left = Math.min(window.innerWidth - w - 12, Math.max(12, r.left)) + 'px';
  pop.style.bottom = goUp ? (window.innerHeight - r.top + 8) + 'px' : 'auto';
  pop.style.top = goUp ? 'auto' : (r.bottom + 8) + 'px';
  pop.style.maxHeight = Math.max(120, (goUp ? above : below) - 4) + 'px';
  pop.style.overflowY = 'auto';
}

// A RESIZE MOVES THE ANCHOR, NOT THE PANEL. An open menu was left at coordinates its anchor
// had moved away from — often half outside the window — because nothing repositioned it.
window.addEventListener('resize', () => {
  for (const pop of document.querySelectorAll('.popover, .ctx-panel, .stats-panel, .todo-panel, .command-panel, .mention-panel, .perm-popover')) {
    if (pop.hidden || pop.classList.contains('closing')) continue;
    const anchor = pop.__anchor;
    if (!anchor || !anchor.isConnected) continue;
    placePopover(pop, anchor);
  }
});

async function openWorkspacePicker(anchor) {
  const recent = await window.hncode.ws.recent();
  const box = $('#wsRecent');
  box.textContent = '';
  for (const dir of recent) {
    const row = el('div', 'ws-item');
    row.appendChild(el('span', 'ws-path', dir));
    row.addEventListener('click', () => {
      setWorkspace(dir);
      hidePopover($('#wsPopover'));
    });
    box.appendChild(row);
  }
  placePopover($('#wsPopover'), anchor);
}

function updateComposer() {
  syncWorkingTicker();
  // THE BUTTON ANSWERS FOR THIS COMPOSER'S SESSION, not for the process. `activeTurn` is one flag
  // across the window; a turn left running in the conversation being left turned the NEW session's
  // send button into a stop button — one that could neither send nor stop anything, because the
  // child it named belongs to another conversation.
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  for (const id of ['#sendBtn', '#newSendBtn']) {
    const btn = $(id);
    if (!btn) continue;
    const isNew = id === '#newSendBtn';
    const input = isNew ? $('#newPrompt') : $('#prompt');
    const canSend = !!state.workspace && !!(input && input.value.trim());
    // A running turn is the one case where the button is enabled with an empty input:
    // it is a stop button then, not a send button.
    btn.disabled = !mine && !canSend;
    btn.classList.toggle('stop', mine);
    btn.title = mine ? t('chat.stop')
      : (!state.workspace ? t('chat.needWorkspace') : t('chat.send'));
    // The SVG is rebuilt ONLY when the glyph has to change. This runs on every keystroke, and
    // replacing the node each time made the button flicker as the pointer sat on it.
    const wantStop = mine;
    if (btn.dataset.glyph === (wantStop ? 'stop' : 'send')) continue;
    btn.dataset.glyph = wantStop ? 'stop' : 'send';
    btn.textContent = '';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    const shape = document.createElementNS('http://www.w3.org/2000/svg', wantStop ? 'rect' : 'path');
    if (wantStop) {
      shape.setAttribute('x', '5'); shape.setAttribute('y', '5');
      shape.setAttribute('width', '6'); shape.setAttribute('height', '6');
      shape.setAttribute('rx', '1');
    } else {
      shape.setAttribute('d', 'M8 12.5V3.5M4 7.5L8 3.5l4 4');
    }
    svg.appendChild(shape);
    btn.appendChild(svg);
  }

  // Input changes re-evaluate whether send is enabled.
  // The same `mine` the buttons used: only the session that OWNS the running turn shows the marker.
  const bar = $('#workingBar');
  if (bar) bar.hidden = !mine;
  paintWorkingTodos();
  paintGoalLine();
  // STDIN MODE ANNOUNCEMENT. Without it the composer looked normal while every keystroke was
  // being routed into a process — a surprise the first time it happens. The placeholder states
  // it where the typing goes, and the card's outline marks the area the keystrokes land in.
  const box = $('#prompt');
  if (box) box.placeholder = state.stdinMode ? t('chat.stdinPlaceholder') : t('chat.placeholder');
  const card = document.querySelector('.composer-wrap');
  if (card) card.classList.toggle('stdin', !!state.stdinMode);
}

/**
 * Start a turn.
 *
 * From the new-session pane the text comes from a different textarea and the workspace has to
 * be attached: without a folder the CLI would run in the user's home, which is never what they
 * meant. From an existing session the workspace came with the session.
 */
/**
 * Send what is in the composer.
 *
 * THREE PREFIXES, THE SAME ONES THE TERMINAL HAS:
 *   `!cmd`  run a shell command now and show its output; it never enters the conversation.
 *   `/cmd`  a slash command; sent as the prompt, which is how the CLI receives commands in
 *           prompt mode too.
 *   plain   the message itself.
 *
 * AND ONE RULE ABOUT TIMING. While a turn is running, a new message is QUEUED, not dropped and
 * not used to stop the run: typing more while the agent works is how a person corrects course,
 * and the old behaviour — stopping on every Enter — made the second line cancel the first.
 * Steering a running turn is its own gesture, because it changes what the model is doing.
 */
/**
 * Is THIS session in plan mode?
 *
 * The record is the answer: `/plan` and the CLI both write it there, and a turn started from the
 * window has to honour it or the model gets the write tools back on the next message. Read from
 * the session list rather than a copy on `state`, so a toggle is not something that can go stale.
 */
function sessionPlanMode() {
  const s = state.sessions.find((x) => x.id === state.currentId);
  return !!(s && s.plan);
}


async function send() {
  const isNew = !state.currentId;
  const input = isNew ? $('#newPrompt') : $('#prompt');
  const text = input.value.trim();
  if (!text) return;

  // STDIN MODE. A foreground command asked for input; this line goes to THE PROCESS, not to the
  // model, and the transcript records it so what was typed stays part of the conversation.
  if (state.stdinMode && state.currentId) {
    input.value = '';
    input.style.height = '';
    state.messages.push({ role: 'user', text, tools: [], streaming: false, _stdin: true });
    renderMessages();
    if (state.pinnedToBottom !== false) scrollToBottom();
    window.hncode.turn.stdin(state.currentId, text);
    // The line went to a PROCESS, not to the model — it is not a prompt to recall.
    dropLastPrompt();
    return;
  }

  // A shell escape is not a turn: it runs, prints, and leaves the transcript alone.
  if (text.startsWith('!')) {
    input.value = '';
    input.style.height = '';
    await runShellEscape(text.replace(/^!+/, '').trim());
    return;
  }
  // The headless CLI does not dispatch slash commands. A command typed directly into the
  // composer therefore has to be handled here: native controls run locally, everything else
  // becomes an explicit request to the agent instead of a literal "/name" the model ignores.
  if (text.startsWith('/')) {
    // A command typed during a turn waits like any other line; starting a second turn
    // while the first holds THIS SESSION would interleave two runs. A turn in another
    // conversation does not hold this one — the flag is window-wide.
    const busyHere = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
    if (busyHere) {
      // Same shape as the ordinary path below: a queued line carries the session it was typed
      // against, or it would be drained into whichever conversation is opened next.
      state.queued.push({ text, sessionId: state.turnSessionId || state.currentId });
      input.value = '';
      input.style.height = '';
      renderQueue();
      return;
    }
    const [command, ...rest] = text.slice(1).split(/\s+/);
    const arg = rest.join(' ');
    // Try a native control FIRST. A command like /model must not create a session id —
    // that would leave the next ordinary message looking for a saved session that does not
    // exist, and it would lose the workspace.
    if (NATIVE_COMMANDS.has(command) && runCommand(command, arg)) {
      input.value = '';
      input.style.height = '';
      return;
    }
    // Only a command that becomes a turn needs a folder and a session id.
    if (isNew) {
      if (!state.workspace) {
        await openWorkspacePicker($('#wsChip'));
        return;
      }
      state.currentId = 'new-' + Date.now().toString(36);
      showNewPane(false);
    }
    const commandText = t('chat.commandRequest', { command, arg });
    state.messages.push({ role: 'user', text: commandText, tools: [], streaming: false });
    input.value = '';
    input.style.height = '';
    state.activeTurn = true;
    state.turnStartedAt = Date.now();
    state.turnSessionId = state.currentId;
    updateComposer();
    renderMessages();
    // The same promise the plain path makes: the line you sent is on screen.
    state.pinnedToBottom = true;
    scrollToBottom();
    // The chip can change the folder for the current session; prefer that live value
    // over the one cached in the session list.
    const workspace = state.workspace || (state.sessions.find((x) => x.id === state.currentId) || {}).workspace;
    window.hncode.turn.start(state.currentId, commandText,
      { workspace, permission: state.permission, plan: sessionPlanMode(), images: takeAttachments(), addDirs: state.addDirs.slice() });
    return;
  }

  // While a turn is running in THIS conversation, hold the line and send it when that turn ends.
  const busyHere = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (busyHere) {
    // THE LINE IS BOUND TO THE TURN'S SESSION, not to whatever is on screen. A queued line the
    // user typed against session A must not be steered into session B just because they switched
    // away while the turn ran — and `turnSessionId` is the only record of which one owns it.
    state.queued.push({ text, sessionId: state.turnSessionId || state.currentId });
    input.value = '';
    input.style.height = '';
    renderQueue();
    return;
  }

  if (isNew) {
    if (!state.workspace) {
      // Ask for the folder before sending: a turn in the wrong directory writes in the wrong
      // place, and undoing that is worse than one more click.
      await openWorkspacePicker($('#wsChip'));
      return;
    }
    state.currentId = 'new-' + Date.now().toString(36);
    showNewPane(false);
  }

  state.messages.push({ role: 'user', text, tools: [], streaming: false });
  input.value = '';
  input.style.height = '';
  state.activeTurn = true;
  state.turnStartedAt = Date.now();
  state.turnSessionId = state.currentId;
  state.liveSteps = 0;   // a fresh turn counts its own rounds, not the last one's
  updateComposer();
  renderMessages();
  // SENDING ALWAYS BRINGS THE NEW ROW INTO VIEW. The transcript jumping to the bottom is the
  // confirmation that the line went somewhere; without it the message lands below the fold and
  // the window looks like it swallowed it — which is exactly how a failed send also looks.
  state.pinnedToBottom = true;
  scrollToBottom();
  // The chip can change the folder for an existing session; prefer that live value over the
  // one cached in the session list.
  const workspace = state.workspace || (state.sessions.find((x) => x.id === state.currentId) || {}).workspace;
  // Report a failed start IN THE TRANSCRIPT. A button that does nothing when the CLI cannot
  // be launched is indistinguishable from a broken button; the error has to be visible.
  window.hncode.turn.start(state.currentId, text, { workspace, permission: state.permission, plan: sessionPlanMode(), images: takeAttachments(), addDirs: state.addDirs.slice() })
    .then((res) => {
      if (res && res.ok === false) {
        state.messages.push({ role: 'assistant', text: t('error.start', { msg: res.error }), tools: [], streaming: false });
        state.activeTurn = false;
  state.turnSessionId = null;
  // Stdin mode belongs to the turn that just ended; its process is gone.
  state.stdinMode = false;
  state.stdinToolId = null;
        updateComposer();
        renderMessages();
      }
    })
    // A REJECTED START IS A FAILED START, with the same release as the ok:false path — a
    // composer stuck in "working" over a turn that never spawned cannot be stopped.
    .catch((e) => {
      const msg = (e && e.message) || String(e || '');
      state.messages.push({ role: 'assistant', text: t('error.start', { msg }), tools: [], streaming: false });
      state.activeTurn = false;
      state.turnSessionId = null;
      state.stdinMode = false;
      state.stdinToolId = null;
      updateComposer();
      renderMessages();
    });
}

/**
 * Run `cmd` and show what it printed.
 *
 * It goes through the CLI rather than the renderer: the GUI has no shell of its own, and a
 * command typed here should behave exactly like one typed at the prompt. The output lands in a
 * tool card, which is where a command's output already belongs.
 */
async function runShellEscape(cmd) {
  if (!cmd) return;
  const card = { name: 'Bash', args: { command: cmd }, output: '', status: 'running', open: true };
  state.messages.push({ role: 'tool', tool: card, text: '', tools: [], streaming: false });
  renderMessages();
  scrollToBottom();

  try {
    const res = await window.hncode.shell.run(cmd, state.workspace || undefined);
    card.output = res && res.output != null ? res.output : String(res);
    card.status = res && res.code === 0 ? 'ok' : 'err';
  } catch (e) {
    card.output = String(e && e.message ? e.message : e);
    card.status = 'err';
  }
  renderMessages();
  scrollToBottom();
}

/** The queued lines, shown above the composer so nobody wonders where their message went. */
function renderQueue() {
  const box = $('#queueBar');
  if (!box) return;
  box.textContent = '';
  box.hidden = !state.queued.length;

  state.queued.forEach((item, i) => {
    const row = el('div', 'queue-item');
    // The stagger index the stylesheet darkens the background by. Set here because the padding
    // between rows belongs to the layer the rows are built in, not to the sheet.
    row.style.setProperty('--q-i', String(i));
    // A string entry is the shape the queue used before it carried its session; a row that
    // rendered as an empty box is worse than one that shows the text without an owner.
    const line = String(typeof item === 'string' ? item : (item.text || ''));
    const ownsId = typeof item === 'string' ? '' : (item.sessionId || '');
    const belongs = !ownsId || !state.currentId || ownsId === state.currentId;
    row.appendChild(el('span', 'queue-text', line.length > 80 ? line.slice(0, 80) + '…' : line));

    // A LINE QUEUED AGAINST ANOTHER SESSION cannot be steered into this one. Saying which
    // session it belongs to beats offering a button that would send it to the wrong
    // conversation, and beats dropping it silently.
    if (!belongs) {
      row.classList.add('elsewhere');
      row.appendChild(el('span', 'queue-elsewhere', t('queue.otherSession')));
      box.appendChild(row);
      return;
    }

    // The terminal steers with Ctrl-S, which a window has no key for. A small button on the
    // queued line is the same operation made visible: inject THIS line into the turn that is
    // running instead of waiting for it to finish.
    const steer = el('button', 'queue-steer', t('queue.steer'));
    steer.type = 'button';
    steer.title = t('queue.steerHint');
    steer.addEventListener('click', () => {
      state.queued.splice(i, 1);
      renderQueue();
      window.hncode.turn.steer(item.sessionId || state.currentId, line);
    });
    row.appendChild(steer);
    box.appendChild(row);
  });
}

/** Send the next queued line once a turn has finished. */
function drainQueue() {
  // STDIN MODE HOLDS THE QUEUE. A queued line is a message FOR THE MODEL; draining it while a
  // foreground command owns the composer would feed that message into the process instead —
  // e.g. answering a prompt with what was meant as a follow-up question.
  //
  // AND A TURN IN ANOTHER CONVERSATION DOES NOT HOLD THIS ONE. The flag is window-wide, so queued
  // lines in the session on screen waited for a turn they have nothing to do with.
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (!state.queued.length || mine || state.stdinMode) return;
  const isNew = !state.currentId;
  const input = isNew ? $('#newPrompt') : $('#prompt');
  // A draft typed since the line was queued belongs to the person, not to the queue. Sending
  // the queued line by overwriting the box threw that draft away; here the queue waits until
  // the composer is free again, which is the same bargain the terminal's queue keeps.
  if (input && input.value.trim()) return;

  // A LINE QUEUED FOR ANOTHER SESSION IS NOT THIS ONE'S TO SEND. Skipping it rather than
  // sending it keeps a message typed against one conversation out of another, and the row
  // stays visible with its owner named so the user can see where it went.
  const qid = (q) => (typeof q === 'string' ? '' : (q.sessionId || ''));
  const idx = state.queued.findIndex((q) => !qid(q) || !state.currentId || qid(q) === state.currentId);
  if (idx < 0) return;
  const [next] = state.queued.splice(idx, 1);
  renderQueue();
  input.value = String(typeof next === 'string' ? next : (next.text || ''));
  send();
}

// @ file references in the composer, with the same token semantics as the terminal.
/** Insert a pasted/dropped image as its path, the way the TUI stores a paste. */
/** A dropped file is inserted as a path; the model can read it with its own tools. */
async function handleDrop(e) {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  e.preventDefault();                 // otherwise the browser navigates to the file
  if (file.type && file.type.startsWith('image/')) { await attachImage(file, e.currentTarget); return; }
  const p = file.path;                // Electron's File carries the real path
  if (!p) return;
  const input = e.currentTarget;
  const pos = input.selectionStart ?? input.value.length;
  input.value = input.value.slice(0, pos) + p + ' ' + input.value.slice(pos);
  input.setSelectionRange(pos + p.length + 1, pos + p.length + 1);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Attach a pasted image to the next message.
 *
 * It used to be SAVED into the workspace and its PATH typed into the composer, which made the
 * model open a file with a tool before it could see the picture — and left a PNG in the user's
 * project. The bytes go to the CLI as an image part instead, which is what the provider expects
 * and what pasting a screenshot means.
 *
 * `state.attachments` holds them until `send()` takes them, so the transcript can show what is
 * about to be sent.
 */
async function attachImage(file, input) {
  if (!file || !file.type || !file.type.startsWith('image/')) return false;
  const dataUrl = await new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.readAsDataURL(file);
  });
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(dataUrl || ''));
  if (!m) return false;
  state.attachments.push({ mimeType: m[1], data: m[2], name: file.name || '' });
  paintAttachments();
  return true;
}

/** The pending images, as chips above whichever composer is on screen. */
function paintAttachments() {
  // BOTH COMPOSERS. The new-session pane has its own card, and a paste made there has to be
  // visible in it — one of the two would otherwise show no sign that anything was attached.
  for (const id of ['#attachStrip', '#attachStrip2']) {
    const box = $(id);
    if (!box) continue;
    box.textContent = '';
    box.hidden = !state.attachments.length;
    state.attachments.forEach((a, i) => {
      const chip = el('span', 'attach-chip');
      chip.appendChild(el('span', 'attach-name', a.name || t('chat.imageN', { n: i + 1 })));
      const x = el('button', 'attach-x', '\u00d7');
      x.type = 'button';
      x.addEventListener('click', () => { state.attachments.splice(i, 1); paintAttachments(); });
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }
}

/** Take the pending images, leaving nothing behind for the next message. */
function takeAttachments() {
  const taken = state.attachments.slice();
  state.attachments = [];
  paintAttachments();
  return taken;
}

/**
 * A paste into the composer.
 *
 * An image is written into the workspace and its PATH is inserted, because that is the only form
 * ReadMediaFile will accept. Anything else becomes its own path, which the model can open with
 * its tools — the same thing the terminal inserts.
 *
 * Only images were handled before, so copying a PDF in Explorer and pasting it here did nothing
 * at all: no path, no message, nothing to tell "clipboard was empty" from "the window ignored
 * it". A paste that lands nowhere is worse than one that lands wrong, because the second can be
 * seen.
 */
async function onComposerPaste(e) {
  const dt = e.clipboardData;
  if (!dt) return;
  // TEXT WINS. Copying a line of code carries no files; copying a filename in Explorer carries
  // both a string and a file, and the string is what the person meant.
  const pasted = String(dt.getData('text/plain') || '');
  const hasText = (dt.types || []).includes('text/plain') && pasted.trim();
  if (hasText) {
    // A PASTE THAT IS BIGGER THAN THE WINDOW SHOULD SAY SO. Dropping a whole log into the composer
    // is the usual way to fill a context by accident, and the number is the only thing that makes
    // the size visible before the send.
    if (pasted.length > 8000) {
      showContextNotice(t('chat.pastedLarge', { n: Math.round(pasted.length / 1000) }));
    }
    return;
  }
  const files = [...(dt.files || [])];
  if (!files.length) {
    for (const item of dt.items || []) if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (!files.length) return;
  e.preventDefault();
  const input = e.currentTarget;
  const inserted = [];
  for (const file of files) {
    if (file.type && file.type.startsWith('image/')) {
      // The bytes are held for the next message; the composer text is untouched.
      const ok = await attachImage(file, input).catch(() => false);
      if (!ok) showContextNotice(t('chat.imageFailed', { name: file.name || 'image' }));
      continue;
    }
    // Electron puts the real path on the File; nothing else has one, and a bare name would be a
    // path that does not resolve.
    if (file.path) inserted.push(file.path);
  }
  if (!inserted.length) return;
  const pos = input.selectionStart ?? input.value.length;
  const text = inserted.join(' ') + ' ';
  input.value = input.value.slice(0, pos) + text + input.value.slice(pos);
  input.setSelectionRange(pos + text.length, pos + text.length);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
const mention = createMention({ t, $, state });
// Session-end actions: copy the last reply, save the conversation as an image, write it as
// Markdown. The two exports both come from this one call.
const exportSessionMd = (rows, title) => window.hncode.session.exportMd(rows, title);
const capture = createCapture({
  t, $, state,
  saveImage: (rows) => window.hncode.session.capture(rows),
  exportMd: exportSessionMd,
});
const sessionActions = createSessionActions({
  t, $, state,
  openCapture: () => capture.open(),
  exportMd: exportSessionMd,
});

// ---- wiring ------------------------------------------------------------------

// AskUserQuestion: the tool blocks until this resolves, so the dialog owns the whole turn.
const questionDialog = createQuestionDialog({ t, $, onWaiting: paintWaitingTitle });
questionDialog.setDelivery(({ sessionId, id, answers }) => {
  window.hncode.turn.answer(sessionId, id, answers);
});

// The main process watches the OS light/dark setting. In auto mode the window has to follow
// it live, not only at launch.
window.hncode.theme.onChange((next) => {
  if (state.theme !== 'auto') return;
  state.systemTheme = next.system || next.resolved || 'light';
  // Only repaint: writing config here would be a disk write on every OS theme flip.
  document.documentElement.dataset.theme = state.theme === 'auto'
    ? state.systemTheme : state.theme;
});

// /reload-config in the CLI is mirrored here: re-read what the CLI owns, in place.
window.hncode.app.onReloaded(async () => {
  try {
    state.commands = await window.hncode.commands.list();
    state.models = await window.hncode.models.read();
    state.selectedModel = state.models.current;
    state.selectedEffort = state.models.effort || '';
    renderModelChip();
    renderPermission();
    applyTheme((await window.hncode.theme.get()).configured);
    applyLang(await window.hncode.lang.get());
  } catch { /* the window keeps what it had */ }
});

function readRules() {
  const lines = (id) => String($(id)?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { allow: lines('#rulesAllow'), ask: lines('#rulesAsk'), deny: lines('#rulesDeny') };
}

$('#captureClose')?.addEventListener('click', () => capture.close());
$('#captureCancel')?.addEventListener('click', () => capture.close());
$('#captureSave')?.addEventListener('click', () => capture.save());
$('#captureAll')?.addEventListener('change', (e) => {
  capture.setAll(e.target.checked);
});

async function saveSettingsFor(selector) {
  let failed = 0;
  for (const box of document.querySelectorAll(selector)) {
    const ok = await window.hncode.settings.save(box.dataset.key, box.value);
    if (ok === false) failed++;
  }
  return t(failed ? 'settings.saveFailed' : 'settings.configSaved');
}

$('#savePrompts')?.addEventListener('click', async () => {
  const b = $('#savePrompts');
  // The key/value rows go through the same saver every other pane uses — the loop was written
  // out here and again inside it, which is two places for one rule.
  const rowsOk = await saveSettingsFor('#pane-prompt .prompt-editor[data-key]');
  let failed = rowsOk === t('settings.saveFailed') ? 1 : 0;
  const ws = state.workspace;
  const okG = await window.hncode.personal.write('global', ws, $('#personalGlobal').value);
  const okP = await window.hncode.personal.write('project', ws, $('#personalProject').value);
  if (!okG || !okP) failed++;
  // Memory is saved from the same button: it is the same kind of file (plain text, injected into
  // the prompt) read by the same module, and a second button would only ask the reader to
  // remember which one covers which.
  const okMG = await window.hncode.memory.write('global', ws, $('#memoryGlobal').value);
  const okMP = await window.hncode.memory.write('project', ws, $('#memoryProject').value);
  if (!okMG || !okMP) failed++;
  b.textContent = t(failed ? 'settings.saveFailed' : 'settings.configSaved');
  setTimeout(() => { b.textContent = t('settings.savePrompts'); }, 1400);
});
$('#modelSaveEdit')?.addEventListener('click', () => saveModelEdit());

$('#saveModelSettings')?.addEventListener('click', async () => {
  const b = $('#saveModelSettings');
  b.textContent = await saveSettingsFor('#pane-model input[data-key]');
  setTimeout(() => { b.textContent = t('settings.saveModelSettings'); }, 1400);
});

// The presets are hncode's two axes: a model FAMILY crossed with a TASK. Two selects mirror
// the TUI's picker (family list + task footer) without flattening 30 combinations into a list
// nobody can scan.
let promptPresets = [];
window.hncode.prompts.list().then((list) => {
  promptPresets = list || [];
  const fam = $('#presetFamily');
  const task = $('#presetTask');
  if (!fam || !task) return;
  const families = new Map();
  for (const p of promptPresets) {
    if (p.family && !families.has(p.family)) families.set(p.family, p.familyLabel || p.family);
    else if (!p.family && !families.has('builtin')) families.set('builtin', p.label);
  }
  for (const [id, label] of families) {
    const option = el('option', '', label);
    option.value = id;
    fam.appendChild(option);
  }
  const fillTasks = () => {
    task.textContent = '';
    const seen = new Set();
    for (const p of promptPresets) {
      if ((p.family || 'builtin') !== fam.value || !p.task || seen.has(p.task)) continue;
      seen.add(p.task);
      const option = el('option', '', p.taskLabel || p.task);
      option.value = p.task;
      task.appendChild(option);
    }
    task.disabled = !seen.size;
  };
  fam.addEventListener('change', fillTasks);
  fillTasks();
}).catch(() => { /* no presets: the fields stay manual */ });
$('#presetLoad')?.addEventListener('click', async () => {
  const fam = $('#presetFamily');
  const task = $('#presetTask');
  if (!fam) return;
  const id = fam.value === 'builtin' ? 'builtin' : fam.value + ':' + (task && task.value);
  const preset = promptPresets.find((p) => p.id === id);
  // THE PANE IS `#pane-prompt`, not `.pane-prompt`: it is a section with id 'pane-prompt' and
  // class 'pane'. The old class selector matched nothing, so the handler returned early and
  // the button did nothing at all — no error, no change, no clue.
  const box = $('#pane-prompt .prompt-editor[data-key="system_prompt"]');
  if (!preset) {
    showContextNotice(t('prompt.presetMissing'));
    return;
  }
  if (!box) {
    showContextNotice(t('prompt.presetNoEditor'));
    return;
  }
  // Loaded into the editor, never written to config: no preset fits every workflow, and the
  // person should be able to adjust it before it takes effect. Save is a separate click.
  box.value = preset.text;
  box.focus();
  // Say what happened: a textarea that fills in without a word is indistinguishable from one
  // that failed, especially when the editor is scrolled out of view.
  box.scrollIntoView({ block: 'center' });
  showContextNotice(t('prompt.presetLoaded', { label: preset.label }));
});

$('#saveBehaviour')?.addEventListener('click', async () => {
  const b = $('#saveBehaviour');
  b.textContent = await saveSettingsFor('#pane-behaviour .settings-text[data-key]');
  setTimeout(() => { b.textContent = t('settings.saveBehaviour'); }, 1400);
});

$('#saveRules')?.addEventListener('click', async () => {
  const ok = await window.hncode.permissions.write(readRules());
  const btn = $('#saveRules');
  btn.textContent = t(ok ? 'settings.configSaved' : 'settings.saveFailed');
  setTimeout(() => { btn.textContent = t('settings.saveRules'); }, 1400);
});

$('#runDoctor')?.addEventListener('click', async () => {
  const out = $('#doctorOutput');
  out.hidden = false;
  out.textContent = t('settings.doctorRunning');
  // A DOCTOR THAT THROWS MUST SAY SO. Without the catch the last thing on screen was "running…",
  // which reads as a check that never finished rather than one that failed.
  const text = await window.hncode.app.doctor().catch((e) => t('settings.doctorFailed') + ' ' + String((e && e.message) || e));
  out.textContent = text || t('settings.doctorFailed');
});

// ONE SOURCE FOR "WHAT IS RUNNING". The rail, the composer and the queue all draw from this;
// asking for it per panel is what let a row say idle while a turn was in flight.
/** Coalesce rail repaints into one per frame. */
let sessionsPaintQueued = false;
function scheduleSessionsPaint() {
  if (sessionsPaintQueued) return;
  sessionsPaintQueued = true;
  requestAnimationFrame(() => {
    sessionsPaintQueued = false;
    renderSessions();
  });
}

window.hncode.turn.onRuntime((snapshot) => {
  state.runtime = snapshot || {};
  const me = state.runtime[state.currentId];
  // The composer follows the CURRENT session only: another session running must not put this
  // one into a working state.
  const active = !!(me && me.active);
  if (active !== state.activeTurn) {
    state.activeTurn = active;
    updateComposer();
  }
  // THE RAIL IS REBUILT AT MOST ONCE PER FRAME. A turn emits a start and an end, but a stop or a
  // remap can land several in one tick, and `renderSessions` touches every visible row.
  scheduleSessionsPaint();
});
window.hncode.turn.onEvent(onTurnEvent);
window.hncode.turn.onDone(onTurnDone);
window.hncode.turn.onError(onTurnError);

// The CLI writes fatal errors (no api_key, bad provider, config failure) to stderr, not to
// the event stream. Ignoring them made a failed start look exactly like a button that did
// nothing. Show them in the transcript, where the user is looking.
/**
 * A stderr line is the CLI's own voice, not the model's reply. Appending it to the assistant
 * bubble made a warning read as something the model said, styled as prose; it becomes a failed
 * tool row instead, which is what it is — the call the CLI could not make. Both the live path
 * and the background replay land here, one rendering for two routes.
 */
function renderStderrRow(text) {
  const m = currentAssistant();
  m.streaming = false;
  state.messages.push({ role: 'tool', text: '', streaming: false,
    tool: { name: 'stderr', args: {}, output: text, status: 'err', open: true, failed: true },
  });
  state.activeTurn = false;
  state.turnSessionId = null;
  state.stdinMode = false;
  state.stdinToolId = null;
  updateComposer();
  renderMessages();
}

window.hncode.turn.onStderr(({ sessionId, text }) => {
  // STDERR FOR A BACKGROUND SESSION IS PARKED TOO. The buffer replays through the same switch,
  // whose shape is { sessionId, event } — so a stderr line becomes the event it would have been,
  // instead of vanishing because the session was not the one on screen.
  if (sessionId !== state.currentId) {
    const b = backlogFor(sessionId);
    b.push({ sessionId, event: { type: 'stderr', text } });
    if (b.length > BACKLOG_MAX) b.splice(0, b.length - BACKLOG_MAX);
    return;
  }
  renderStderrRow(String(text || ''));
});

// HOVER OPENS THE BREAKDOWN, and a click pins it.
//
// The ring is a readout, not a button with a dialogue: the question it invites ("how full is
// this?") is answered by looking, so requiring a click made a glance cost a decision. Hovering
// opens it; leaving closes it; clicking holds it open for as long as you want to read it, which
// is the one thing a pointer-only gesture cannot do.
//
// The numbers are the ones the last `context` event carried — the same set the terminal's
// /context prints, with no prompt sent and nothing computed here.
let ctxHoverTimer = null;
let ctxPinned = false;
function openContextPanel(anchor) {
  const panel = $('#ctxPanel');
  paintContextBreakdown();
  placePopover(panel, anchor);
}
function closeContextPanel() {
  const panel = $('#ctxPanel');
  if (panel && !panel.hidden) hidePopover(panel);
  ctxPinned = false;
  for (const id of ['#ctxRing', '#newCtxRing']) $(id)?.classList.remove('open');
}
for (const id of ['#ctxRing', '#newCtxRing']) {
  const ring = $(id);
  if (!ring) continue;
  ring.addEventListener('mouseenter', () => {
    clearTimeout(ctxHoverTimer);
    // A short delay, so a pointer crossing the composer does not flash the panel.
    ctxHoverTimer = setTimeout(() => {
      if (ctxPinned) return;
      const anchor = ring;
      ring.classList.add('open');
      openContextPanel(anchor);
    }, 120);
  });
  ring.addEventListener('mouseleave', () => {
    clearTimeout(ctxHoverTimer);
    if (ctxPinned) return;
    // The panel itself is part of the control: moving into it must not close it.
    const panel = $('#ctxPanel');
    setTimeout(() => {
      if (ctxPinned || (panel && panel.matches(':hover')) || ring.matches(':hover')) return;
      ring.classList.remove('open');
      if (panel && !panel.hidden) hidePopover(panel);
    }, 140);
  });
  ring.addEventListener('click', (e) => {
    e.stopPropagation();
    const panel = $('#ctxPanel');
    if (ctxPinned) { closeContextPanel(); return; }
    ctxPinned = true;
    ring.classList.add('open');
    if (panel.hidden) openContextPanel(ring);
  });
}
// Clicking anywhere else UNPINS and closes, which is the terminal's Q.
document.addEventListener('pointerdown', (e) => {
  const panel = $('#ctxPanel');
  if (!panel || panel.hidden) { ctxPinned = false; return; }
  if (panel.contains(e.target)) return;
  if ($('#ctxRing')?.contains(e.target) || $('#newCtxRing')?.contains(e.target)) return;
  closeContextPanel();
});

/** Draw the breakdown as labelled proportions, largest first. */
function paintContextBreakdown() {
  const box = $('#ctxBreakdown');
  box.textContent = '';
  const b = state.contextBreakdown;

  // THE TOTALS COME FIRST, the way the terminal's /context opens with them: "how full" and "of
  // what" are two questions, and a set of shares without the figures they are shares OF is
  // unreadable on its own.
  const used = Number(state.ctxTokens) || 0;
  const cap = Number(state.ctxMax) || 0;
  const head = el('div', 'ctx-head');
  head.appendChild(el('span', 'ctx-head-k', t('ctx.used')));
  head.appendChild(el('span', 'ctx-head-v', fmtTokens(used) + (cap ? ' / ' + fmtTokens(cap) : '')));
  if (cap > 0) head.appendChild(el('span', 'ctx-head-p', Math.round(used / cap * 100) + '%'));
  box.appendChild(head);

  if (!b) { box.appendChild(el('div', 'mm-empty', t('ctx.unavailable'))); return; }

  const labels = [
    [t('ctx.system'), b.byRole?.system, b.countByRole?.system],
    [t('ctx.tools'), b.toolDefTokens, b.toolCount],
    [t('ctx.user'), b.byRole?.user, b.countByRole?.user],
    [t('ctx.assistant'), b.byRole?.assistant, b.countByRole?.assistant],
    [t('ctx.toolResults'), b.byRole?.tool, b.countByRole?.tool],
    [t('ctx.other'), b.byRole?.other, b.countByRole?.other],
  ].filter(([, tokens]) => Number(tokens) > 0);

  const total = labels.reduce((n, r) => n + Number(r[1] || 0), 0) || 1;
  for (const [label, tokens, count] of labels.sort((a, b2) => b2[1] - a[1])) {
    const row = el('div', 'ctx-row');
    const top = el('div', 'ctx-row-top');
    top.appendChild(el('span', 'ctx-name', label));
    // Tokens AND the item count: a share tells you its weight, the count tells you whether one
    // huge tool result or forty small ones are behind it.
    const num = fmtTokens(Number(tokens) || 0) + '  ' + Math.round(tokens / total * 100) + '%'
      + (count ? ' · ' + count : '');
    top.appendChild(el('span', 'ctx-num', num));
    row.appendChild(top);
    const bar = el('div', 'ctx-bar');
    const fill = el('div', 'ctx-fill-bar');
    fill.style.width = Math.max(0, Math.min(100, tokens / total * 100)) + '%';
    bar.appendChild(fill);
    row.appendChild(bar);
    box.appendChild(row);
  }

  // ADVICE, in the same three cases the terminal prints it for. Silent otherwise: a tip that
  // always appears is a tip nobody reads.
  const tips = [];
  if (Number(b.byRole?.tool) > total * 0.4) tips.push(t('ctx.tipTools'));
  if (Number(b.byRole?.system) > total * 0.3) tips.push(t('ctx.tipSystem'));
  if (cap > 0 && used / cap > 0.8) tips.push(t('ctx.tipFull'));
  if (tips.length) {
    const tipBox = el('div', 'ctx-tips');
    for (const tip of tips) tipBox.appendChild(el('div', 'ctx-tip', tip));
    box.appendChild(tipBox);
  }
}


// ---- model picker -----------------------------------------------------------

/**
 * The model chip exists three times — the composer, the new-session pane, and the model pane in
 * Settings — and all of them must show the same choice. Only the first was wired originally, so a
 * new session displayed the literal placeholder "model", and the Settings pane had no control at
 * all: it told the reader to go and find the menu above the composer.
 */
function renderModelChip() {
  const m = state.selectedModel || state.models.current || 'model';
  const rawEffort = state.selectedEffort && state.selectedEffort !== 'off' ? state.selectedEffort : '';
  // The TUI prints a readable level, not the config key; the menu uses the same labels.
  const effort = rawEffort && EFFORT_LABEL[rawEffort] ? t(EFFORT_LABEL[rawEffort]) : rawEffort;
  for (const [nameId, effortId] of [
    ['#modelName', '#modelEffort'],
    ['#newModelName', '#newModelEffort'],
    ['#settingsModelName', '#settingsModelEffort'],
  ]) {
    const n = $(nameId);
    const e = $(effortId);
    if (n) n.textContent = m;
    if (e) e.textContent = effort;
  }
}

/** The model menu, three panes, drilled rather than scrolled. */

const EFFORT_LABEL = {
  off: 'model.effortOff',
  on: 'model.effortOn',
  low: 'model.effortLow',
  medium: 'model.effortMedium',
  high: 'model.effortHigh',
  xhigh: 'model.effortXhigh',
  max: 'model.effortMax',
};

function currentModelEntry() {
  return state.models.models.find((x) => x.id === state.selectedModel) || null;
}

/** Which effort is in force for the current model. */
function currentEffort() {
  const m = currentModelEntry();
  const levels = (m && m.effortLevels) || [];
  if (!levels.length) return '';
  if (state.selectedEffort && levels.includes(state.selectedEffort)) return state.selectedEffort;
  if (levels.includes(state.models.effort)) return state.models.effort;
  return levels[0];
}

/** Fill the two summary rows on the root pane. */
function renderModelRoot() {
  const m = currentModelEntry();
  $('#mmModelValue').textContent = state.selectedModel || state.models.current || '';
  const effort = currentEffort();
  $('#mmEffortValue').textContent = effort ? t(EFFORT_LABEL[effort] || effort) : '';
  // A model with no thinking control has nothing to drill into.
  $('#mmEffortRow').hidden = !(m && (m.effortLevels || []).length);
}

/**
 * Open one list beside the root, or none.
 *
 * CASCADING, not drilled: the root does not move — not its anchor, not its height, not its
 * contents — and the list opens to whichever SIDE has room. Drilling replaced the root, which
 * meant hovering a row destroyed the row being hovered.
 *
 * The side is decided from the space actually available: right of the root first, because that
 * is the reading direction, and left when the window edge is closer than the list is wide. The
 * root is never part of that calculation, so opening a list cannot move it.
 */
function openSub(name) {
  state.modelSub = name;
  const root = $('#mmRoot');
  const model = $('#mmModel');
  const effort = $('#mmEffort');
  const menu = $('#modelPopover');
  const sub = name === 'Model' ? model : (name === 'Effort' ? effort : null);
  root.hidden = false;
  model.hidden = name !== 'Model';
  effort.hidden = name !== 'Effort';
  if (!name || !sub) return;

  // WHICH SIDE, from the room that actually exists. The root is at its anchor and stays there;
  // the list goes right when it fits and left otherwise, so it can never run off the edge.
  const SUB_W = 300;
  const style = sub.style;
  // The list is 300px wide and the root never moves, so the room to its right decides the side.
  const r = root.getBoundingClientRect();
  const roomRight = window.innerWidth - r.right;
  const toRight = roomRight >= SUB_W + 8;
  if (toRight) {
    style.setProperty('--sub-left', 'calc(100% + 6px)');
    style.setProperty('--sub-from', '4px');
  } else {
    style.setProperty('--sub-left', `-${SUB_W + 6}px`);
    style.setProperty('--sub-from', '-4px');
  }
  // Re-run the entrance so switching between Model and Thinking animates too: a CSS animation
  // only plays when it is newly applied.
  sub.style.animation = 'none';
  void sub.offsetWidth;
  sub.style.animation = '';
}



// The keyboard cursor in the model list. Declared before the renderer that resets it: a `let`
// read earlier than its declaration is a temporal-dead-zone error, not `undefined`.
let modelCursor = 0;
/**
 * Write a model choice into the slot the menu was opened for.
 *
 * Three settings name a model and they are not interchangeable: `model` is what a turn is sent
 * to, `subagent_model` what delegated work runs on, `secondary_model` what side questions and
 * recaps use. An empty value on the last two means "follow the default" — the terminal treats
 * it that way, and so does the chip.
 */
function chooseModelFor(slot, id) {
  const key = slot === 'subagent_model' ? 'subagent_model'
    : slot === 'secondary_model' ? 'secondary_model' : 'model';
  if (key === 'model') {
    window.hncode.models.save({ model: id });
    paintModelSlots();
    return;
  }
  // THE CHIP READS `state.cfg`, which the save does not touch. Painting straight away showed the
  // OLD value — the setting was written and the card still said "same as default", which reads as
  // a click that did nothing.
  window.hncode.settings.save(key, id)
    .then(() => window.hncode.settings.read())
    .then((cfg) => { if (cfg) state.cfg = cfg; })
    .catch(() => { /* the next open re-reads anyway */ })
    .finally(() => paintModelSlots());
}

/** The two chips below the default model, each reading its own key. */
function paintModelSlots() {
  for (const [sel, key] of [['#subagentModelName', 'subagent_model'], ['#secondaryModelName', 'secondary_model']]) {
    const n = $(sel);
    if (!n) continue;
    const v = String((state.cfg && state.cfg[key]) || '').trim();
    n.textContent = v || t('model.sameAsDefault');
    n.classList.toggle('is-default', !v);
    // The chip is capped in width, so the full id lives in the tooltip — the same bargain the
    // rail's rows make with a long title.
    if (n.parentElement) n.parentElement.title = v || t('model.sameAsDefault');
  }
}

function renderModelList(filter) {
  const list = $('#modelList');
  list.textContent = '';
  // A NEW FILTER MEANS DIFFERENT ROWS, so the cursor starts at the top of them: keeping the index
  // would land on an unrelated model after a keystroke.
  modelCursor = 0;
  const q = String(filter || '').trim().toLowerCase();
  const shown = state.models.models.filter((m) => !q || m.id.toLowerCase().includes(q)).slice(0, 200);

  // Group by provider, in the order they first appear. A flat list of hundreds of model ids
  // with the same suffix is unreadable; the provider prefix is the first thing a person uses
  // to decide.
  const groups = new Map();
  for (const m of shown) {
    const provider = m.provider || (m.id || '').split('/')[0] || '';
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider).push(m);
  }

  for (const [provider, models] of groups) {
    if (groups.size > 1) {
      list.appendChild(el('div', 'model-group', provider));
    }
    for (const m of models) {
      const row = el('div', 'model-item' + (m.id === state.selectedModel ? ' on' : ''));
      row.appendChild(el('span', 'mi-name', m.label));
      if (m.id === state.selectedModel) row.appendChild(el('span', 'mi-check', '✓'));
      row.addEventListener('click', () => {
        // Only the DEFAULT slot is what the composer sends. A subagent or secondary choice is
        // a different setting, and moving the composer's chip for it would misreport the turn.
        if (state.modelSlot === 'model') {
          state.selectedModel = m.id;
          state.selectedEffort = '';
        }
        chooseModelFor(state.modelSlot, m.id);
        // THE CATALOGUE'S "CURRENT" MARK COMES FROM `state.models.current`, which only moves when
        // the pack is re-read. Writing the choice and leaving the catalogue stale made the models
        // page keep marking the OLD one — which reads as "the choice did not save" — and left its
        // "use as default" button offering a model that was already default.
        window.hncode.models.read().then((pack) => {
          if (pack) state.models = pack;
          renderModelList(q);
          renderModelRoot();
          renderModelChip();
        }).catch(() => { /* the chip already shows the choice */ });
        // THE LIST STAYS OPEN: the check mark moving is the receipt, and comparing two models
        // should not cost a reopen each time.
        renderModelList(q);
        renderModelRoot();
        renderModelChip();
      });
      list.appendChild(row);
    }
  }
  // A MODEL ID THAT IS NOT IN THE LIST IS STILL VALID. A gateway can serve models its /v1/models
  // does not advertise, and a config written elsewhere can name one this machine never fetched.
  // The terminal accepts a typed id; without this the window simply had no way to use it.
  if (q && !state.models.models.some((m) => m.id.toLowerCase() === q)) {
    const row = el('div', 'model-item model-manual');
    row.appendChild(el('span', 'mi-name', t('model.useTyped', { id: String(filter).trim() })));
    row.addEventListener('click', () => {
      const id = String(filter).trim();
      if (!id) return;
      state.selectedModel = id;
      state.selectedEffort = '';
      window.hncode.models.save({ model: id });
      // THE MODEL PAGE HAS TO SEE IT. `models.save` only sets the root `model` key; an id that
      // was never written as a `[models."…"]` entry existed nowhere else, so the models page
      // did not list it and there was nowhere to edit its context window. The provider/model
      // split is the same one every writer uses.
      const slash = id.indexOf('/');
      const provider = slash > 0 ? id.slice(0, slash) : id;
      const modelId = slash > 0 ? id.slice(slash + 1) : id;
      window.hncode.models.saveModelEntry(provider, modelId);
      // Same reason as the list rows: the catalogue reads `state.models.current`, which only
      // moves when the pack is re-read.
      window.hncode.models.read().then((pack) => {
        if (pack) state.models = pack;
        renderModelList('');
        renderModelRoot();
        renderModelChip();
      }).catch(() => { /* the chip already shows the choice */ });
      renderModelList('');
      renderModelRoot();
      renderModelChip();
    });
    list.appendChild(row);
  }
  if (!shown.length) list.appendChild(el('div', 'mm-empty', t('model.noMatch')));
  paintModelCursor();
}

/**
 * The keyboard cursor in the model list.
 *
 * Index into the list's own rows rather than into `state.models`, so the cursor follows what is
 * actually drawn after a filter — a match on the filtered list is what the reader is looking at.
 */
function modelListRows() {
  return [...document.querySelectorAll('#modelList .model-item')];
}
function paintModelCursor() {
  const rows = modelListRows();
  if (modelCursor >= rows.length) modelCursor = Math.max(0, rows.length - 1);
  rows.forEach((r, i) => r.classList.toggle('cursor', i === modelCursor));
  const at = rows[modelCursor];
  // Only when the input has focus: a hovered menu with a highlighted row would suggest a
  // selection the keyboard does not own at that moment.
  if (at && document.activeElement === $('#modelSearch')) at.scrollIntoView({ block: 'nearest' });
}
function moveModelCursor(delta) {
  const rows = modelListRows();
  if (!rows.length) return;
  modelCursor = (modelCursor + delta + rows.length) % rows.length;
  paintModelCursor();
}
function takeModelCursor() {
  const row = modelListRows()[modelCursor];
  if (row) row.click();
}

function renderEffortList() {
  const list = $('#effortList');
  list.textContent = '';
  const m = currentModelEntry();
  const levels = (m && m.effortLevels) || [];
  const chosen = currentEffort();
  for (const level of levels) {
    const row = el('div', 'model-item' + (level === chosen ? ' on' : ''));
    row.appendChild(el('span', 'mi-name', t(EFFORT_LABEL[level] || level)));
    if (level === chosen) row.appendChild(el('span', 'mi-check', '✓'));
    row.addEventListener('click', () => {
      state.selectedEffort = level;
      window.hncode.models.save({ model: state.selectedModel, effort: level });
      renderEffortList();
      renderModelRoot();
      renderModelChip();
      openSub(null);
    });
    list.appendChild(row);
  }
  if (!levels.length) list.appendChild(el('div', 'mm-empty', t('model.noEffort')));
}

function placeModelPopover(pop, chip) {
  if (!pop || !chip) return;
  const r = chip.getBoundingClientRect();
  const W = 300;

  pop.style.left = Math.min(window.innerWidth - W - 12, Math.max(12, r.left)) + 'px';

  pop.style.bottom = (window.innerHeight - r.top + 8) + 'px';

  pop.style.top = 'auto';

  // Capped to the room that actually exists above the chip: the CSS ceiling is viewport-relative

  // and cannot know where the anchor sits, so a tall list walked off the top edge. No floor — a

  // minimum would push the panel up through the ceiling it is meant to respect.

  pop.style.maxHeight = Math.max(80, r.top - 12) + 'px';

  // VISIBLE, not hidden: the list opens BESIDE the root, so an overflow clip on the box would

  // cut it to nothing. The panes cap their own heights instead.

  pop.style.overflow = 'visible';

}

function openModelPopover(anchor) {
  const chip = anchor || $('#modelChip');
  const pop = $('#modelPopover');
  // Remembered so the resize handler can put it back beside the same chip: this menu does its
  // own positioning rather than going through `placePopover`.
  pop.__anchor = chip;
  pop.hidden = false;
  pop.classList.remove('closing');
  // ANCHORED ABOVE THE CHIP, LEFT EDGE ALIGNED TO IT and pulled back from the window edge when
  // there is not enough room. The chip sits at the bottom of the window, so the menu has one
  // direction to grow, and its bottom edge stays put while a taller pane grows up.
  // Its geometry lives in its own function so a resize can re-run it without rebuilding the
  // panes: re-opening would reset the drilled view the reader was in the middle of.
  placeModelPopover(pop, chip);
  // Fill the panes before the root is shown, so the drilled ones have a real measure.
  renderModelRoot();
  renderModelList('');
  renderEffortList();
  openSub(null);
}

// THE MODEL MENU HAS ITS OWN GEOMETRY, so it needs its own reposition. Growing upward from a
// chip that moved means the cached left/bottom are both stale after a resize.
window.addEventListener('resize', () => {
  const pop = $('#modelPopover');
  if (!pop || pop.hidden || !pop.__anchor || !pop.__anchor.isConnected) return;
  placeModelPopover(pop, pop.__anchor);
});

/**
 * Close a popover with an exit animation.
 *
 * `hidden` takes effect on the next frame, so setting it directly made every popover disappear
 * instantly — it opened with a scale and fade and closed with a snap, which reads as a glitch.
 * The element gets a `closing` class, and `hidden` follows when the animation ends.
 */
/**
 * Hide a popover.
 *
 * `hidden` is set NOW, not when an animation ends. Waiting on `animationend` made closing depend
 * on an event that might not arrive — a `prefers-reduced-motion` window, a panel whose entrance
 * animation was still holding the property, a class removed mid-flight — and a menu that will
 * not close is the worst thing a menu can do. The exit animation is decoration on top of a
 * state that has already changed.
 */
/**
 * Hide a popover, with its exit animation when there is one.
 *
 * The close is driven by a TIMER, not by `animationend`. An event that may never arrive — no
 * rule for this element, reduced motion, a class removed mid-flight — would leave the panel on
 * screen forever, and a menu that will not close is the worst thing a menu can do. 160ms is
 * longer than every exit in the sheet, so the animation finishes and then the class comes off.
 */
function hidePopover(pop) {
  if (!pop || pop.hidden) return;
  // ALREADY ON ITS WAY OUT. The outside-click handler and the chip both fire on one gesture.
  if (pop.classList.contains('closing')) return;
  if (document.documentElement.classList.contains('reduced-motion')) { pop.hidden = true; return; }
  const done = () => {
    if (pop.hidden) return;
    pop.classList.remove('closing');
    pop.hidden = true;
  };
  pop.classList.add('closing');
  // Shorter than every exit animation in the sheet (90-120ms): if the event has not arrived, the
  // element is not animating and waiting longer only delays the close.
  setTimeout(done, 160);
}

function closeModelPopover() { hidePopover($('#modelPopover')); }


// ---- wiring ------------------------------------------------------------------

for (const id of ['#sendBtn', '#newSendBtn']) {
  $(id)?.addEventListener('click', (e) => {
    // STOP IS THE SESSION'S OWN, matching `updateComposer`: the button only shows a stop glyph
    // when this conversation owns the turn, so it must only stop that one.
    const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
    if (!mine) return;      // idle: let the form submit and send normally
    e.preventDefault();
    e.stopPropagation();
    stopTurnAndCloseDialogs();
  });
}

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  // THE BUTTON IS A STOP BUTTON WHILE A TURN RUNS, in its glyph and in its title, but this
  // handler only ever called `send()` — whose first line returns on an empty field. Clicking
  // stop with nothing typed did nothing at all.
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (mine && !$('#prompt').value.trim()) {
    stopTurnAndCloseDialogs();
    return;
  }
  send();
});
/**
 * Dictation into the composer.
 *
 * Ctrl+M HELD says something and lets go to stop; Ctrl+M PRESSED once keeps it running
 * until the next press. Both gestures are what people already do in push-to-talk, and the
 * button is the same control for anyone who would rather not use the keyboard.
 *
 * Text is APPENDED to the field, never sent: dictation produces something to read before it
 * goes anywhere, which is the whole reason it writes into the composer instead of submitting.
 *
 * Built on the browser's own recogniser — no dependency, and no audio leaves the page through
 * anything this project wrote.
 */
function createDictation({ getInput }) {
  const mic = $('#micBtn');
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  // NO RECOGNISER MEANS NO BUTTON. Showing one that cannot work is worse than not having it.
  if (!Rec || !mic) {
    if (mic) mic.hidden = true;
    return { available: false, toggle() {}, holdStart() {}, holdEnd() {} };
  }
  let rec = null;
  let on = false;
  let held = false;
  let base = '';          // what the field held when this utterance began
  // WHY THE LAST ATTEMPT DID NOT WORK, said next to the button. The failure used to arrive as a
  // transcript row far from the thing that was clicked, so a button that lit up for 300ms and went
  // dark again looked like it had done nothing at all.
  const note = $('#micNote');
  let sayTimer = null;
  const paintNote = (msg, bad) => {
    if (!note) return;
    note.textContent = msg || '';
    note.hidden = !msg;
    note.classList.toggle('failed', !!bad);
  };
  const say = (msg) => {
    mic.title = msg || t('voice.hint');
    if (!msg) return;
    paintNote(msg, true);
    mic.classList.add('failed');
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => {
      mic.classList.remove('failed');
      mic.title = t('voice.hint');
      paintNote('', false);
    }, 8000);
  };
  const setOn = (v) => {
    on = v;
    mic.classList.toggle('on', v);
    mic.setAttribute('aria-pressed', v ? 'true' : 'false');
    mic.title = v ? t('voice.listening') : t('voice.hint');
    if (v) { clearTimeout(sayTimer); paintNote(t('voice.listening'), false); }
    else if (note && !note.classList.contains('failed')) paintNote('', false);
  };
  const stop = () => { try { rec && rec.stop(); } catch { /* already stopped */ } };
  const start = () => {
    if (on) return;
    const input = getInput();
    if (!input) return;
    base = input.value;
    rec = new Rec();
    rec.lang = getLang() === 'zh' ? 'zh-CN' : 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      // INTERIM RESULTS REPLACE THE TAIL, so the field is rebuilt from what it held plus the
      // transcript so far. Appending every result would type the same words several times.
      let tail = '';
      for (let i = e.resultIndex; i < e.results.length; i++) tail += e.results[i][0].transcript;
      const next = base + (base && tail && !/\s$/.test(base) ? ' ' : '') + tail;
      input.value = next;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.selectionStart = input.selectionEnd = next.length;
    };
    rec.onerror = (e) => {
      // A PAUSE IS NOT A FAILURE. `no-speech` and `aborted` are the recogniser's normal silence and
      // stop; reporting them filled the transcript with an error every time the reader thought for
      // a second. Everything else is a real reason and it is NAMED, so the reader can act on it.
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      setOn(false);
      // A NAMED REASON when the interface has one, the generic line when it does not: `t()` falls
      // back to the key itself, so a missing entry would print "voice.error.not-allowed".
      const key = 'voice.error.' + e.error;
      const named = t(key);
      say(named && named !== key ? named : t('voice.failed'));
    };
    rec.onend = () => {
      // A recogniser that ends while the mode is still on (silence, a network hiccup) is
      // restarted: the button still says it is listening, so it must still be listening.
      if (on && !held) { try { rec.start(); return; } catch { /* fall through to off */ } }
      setOn(false);
    };
    try { rec.start(); setOn(true); }
    catch (err) {
      setOn(false);
      say(String((err && err.message) || t('voice.failed')));
    }
  };
  const toggle = () => { if (on) { stop(); } else { start(); } };
  // HELD: start on press, stop on release. A press that never produced a hold is a toggle,
  // which the keyboard handler below decides by timing.
  const holdStart = () => { held = true; if (!on) start(); };
  const holdEnd = () => { held = false; if (on) stop(); };
  mic.addEventListener('click', () => toggle());
  return { available: true, toggle, holdStart, holdEnd, isOn: () => on };
}

const KEY_TABLE = [
  ['Ctrl+N', 'keys.new'],
  ['Ctrl+K', 'keys.search'],
  ['Ctrl+G', 'keys.goal'],
  ['Ctrl+B', 'keys.stdin'],
  ['Ctrl+M', 'keys.voice'],
  ['Ctrl+F', 'keys.find'],
  ['Ctrl+R', 'keys.reload'],
  ['Esc', 'keys.escape'],
  ['\u2191\u2193', 'keys.arrows'],
  ['?', 'keys.help'],
];

function paintKeys() {
  const box = $('#keysList');
  if (!box) return;
  box.textContent = '';
  for (const [keys, key] of KEY_TABLE) {
    const row = el('div', 'keys-row');
    row.appendChild(el('span', 'keys-kbd', keys));
    row.appendChild(el('span', 'keys-desc', t(key)));
    box.appendChild(row);
  }
}

// `?` opens the reference, outside an input: typing a question mark in the composer must stay a
// question mark. Escape closes it like any other sheet.
document.addEventListener('keydown', (e) => {
  if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const tag = (document.activeElement || {}).tagName || '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    e.preventDefault();
    const sheet = $('#keysSheet');
    if (sheet.hidden) {
      paintKeys();
      sheet.hidden = false;
    } else sheet.hidden = true;
  }
  if (e.key === 'Escape' && !$('#keysSheet')?.hidden) $('#keysSheet').hidden = true;
});
$('#keysClose')?.addEventListener('click', () => { $('#keysSheet').hidden = true; });

// SETTINGS SEARCH. It filters the pane LIST, not the panes: hiding a control inside a pane would
// leave the reader unable to tell "moved" from "removed", and the panes are already organised.
$('#settingsSearch')?.addEventListener('input', (e) => {
  const q = String(e.target.value || '').trim().toLowerCase();
  const items = [...document.querySelectorAll('.settings-nav .nav-item')];
  let shown = 0;
  for (const b of items) {
    const hit = !q || (b.textContent || '').toLowerCase().includes(q);
    b.hidden = !hit;
    if (hit) shown++;
  }
  // AN EMPTY LIST IS A DEAD END: say so where the reader is already looking.
  const empty = $('#settingsSearchEmpty');
  if (empty) {
    empty.textContent = shown ? '' : t('settings.searchNone');
    empty.hidden = shown > 0;
  }
});

// FIND IN THE CONVERSATION (Ctrl+F).
//
// The rail search filters CONVERSATIONS; this finds a sentence inside the one on screen. It
// marks rows with a class rather than rewriting their text: a re-render would drop the marks
// the moment a turn streamed in.
let findHits = [];
let findIndex = 0;
function runFind(scroll) {
  const input = $('#findInput');
  const q = String((input && input.value) || '').trim().toLowerCase();
  for (const row of document.querySelectorAll('#chatBody .find-hit, #chatBody .find-on')) {
    row.classList.remove('find-hit');
    row.classList.remove('find-on');
  }
  findHits = [];
  findIndex = 0;
  if (!q) { if (count) count.textContent = ''; return; }
  for (const row of document.querySelectorAll('#chatBody > .msg, #chatBody > .tool')) {
    if (String(row.textContent || '').toLowerCase().includes(q)) {
      row.classList.add('find-hit');
      findHits.push(row);
    }
  }
  paintFindCount();
  if (findHits.length && scroll) {
    findHits[0].classList.add('find-on');
    findHits[0].scrollIntoView({ block: 'center' });
  }
}
/**
 * The counter, in one place: both the first search and every step through the hits write it, and
 * they disagreeing is how one of them ends up dropping the "loaded only" note.
 */
function paintFindCount() {
  const count = $('#findCount');
  if (!count) return;
  const partial = Number(state.historyStart) > 0 ? t('find.loadedOnly') : '';
  count.textContent = (findHits.length ? (findIndex + 1) + '/' + findHits.length : t('find.none')) + partial;
}
function stepFind(delta) {
  if (!findHits.length) return;
  findHits[findIndex].classList.remove('find-on');
  findIndex = (findIndex + delta + findHits.length) % findHits.length;
  findHits[findIndex].classList.add('find-on');
  findHits[findIndex].scrollIntoView({ block: 'center' });
  paintFindCount();
}
function closeFind() {
  const bar = $('#findBar');
  if (bar) bar.hidden = true;
  runFind(false);
}
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    const bar = $('#findBar');
    if (bar) bar.hidden = false;
    const input = $('#findInput');
    if (input) { input.focus(); input.select(); }
  }
}, true);
document.addEventListener('keydown', (e) => {
  if ($('#findBar')?.hidden !== false) return;
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
  else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
$('#findInput')?.addEventListener('input', () => runFind(true));
$('#findClose')?.addEventListener('click', () => closeFind());

// Dictation, wired to whichever composer is on screen.
const dictation = createDictation({
  getInput: () => ($('#newPane').hidden ? $('#prompt') : $('#newPrompt')),
});
// CTRL+M. Held it is push-to-talk; tapped it toggles. The threshold is what tells the two apart
// without a second gesture to learn. It was Ctrl+Space, which is the IME's "switch input method"
// chord on Windows — a reader typing Chinese never reached the window at all.
let voiceHoldTimer = null;
let voiceHeld = false;
const isVoiceKey = (e) => (e.key === 'm' || e.key === 'M' || e.code === 'KeyM') && (e.ctrlKey || e.metaKey);
document.addEventListener('keydown', (e) => {
  if (!isVoiceKey(e) || e.repeat) return;
  e.preventDefault();
  voiceHeld = false;
  clearTimeout(voiceHoldTimer);
  // Only after the key is HELD does it become push-to-talk; a quick tap falls through to the
  // toggle in keyup.
  voiceHoldTimer = setTimeout(() => {
    voiceHeld = true;
    dictation.holdStart();
  }, 220);
}, true);
document.addEventListener('keyup', (e) => {
  if (!isVoiceKey(e)) return;
  if (!voiceHoldTimer && !voiceHeld) return;
  clearTimeout(voiceHoldTimer);
  voiceHoldTimer = null;
  if (voiceHeld) {
    voiceHeld = false;
    dictation.holdEnd();
  } else {
    dictation.toggle();
  }
}, true);

  $('#prompt')?.addEventListener('paste', onComposerPaste);

  $('#prompt')?.addEventListener('drop', (e) => handleDrop(e)
  );
  // A drop zone with no visible target is a drop zone nobody uses: dragging a file over the
  // composer lights the card, so the person knows the drop will land somewhere.
  {
    const card = document.querySelector('.composer-wrap');
    const setOver = (on) => card && card.classList.toggle('drop-over', on);
    for (const box of [$('#prompt'), $('#newPrompt')]) {
      if (!box) continue;
      box.addEventListener('dragover', (e) => { e.preventDefault(); setOver(true); });
      box.addEventListener('dragleave', () => setOver(false));
      box.addEventListener('drop', () => setOver(false));
    }
  }

$('#prompt').addEventListener('keydown', (e) => {
  if (mention.keydown(e, e.target)) return;
  const open = !$('#commandPanel').hidden;
  if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    const n = state.commandMatches.length;
    state.commandIndex = (state.commandIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    updateCommandPanel();
    return;
  }
  if (open && e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const c = state.commandMatches[state.commandIndex];
    if (c) applyCommand(c.name);
    return;
  }
  if (open && e.key === 'Escape') { e.preventDefault(); hidePopover($('#commandPanel')); return; }
  // Prompt history, the terminal's ↑. One implementation for both composers.
  if (walkHistory(e, e.target)) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); rememberPrompt(e.target.value); send(); }
});

/**
 * Move through the composer's prompt history, or leave the field alone.
 *
 * ONE COPY FOR BOTH COMPOSERS. The two textareas had the same forty lines written out
 * separately, and the guard that made the first ArrowUp work was only ever added to one of them —
 * so the new-session composer still did nothing on ↑. Returns true when the key was consumed.
 */
function walkHistory(e, input) {
  const up = e.key === 'ArrowUp';
  const down = e.key === 'ArrowDown';
  if (!up && !down) return false;
  const atFirstLine = input.selectionStart === 0 && !input.value.slice(0, input.selectionStart).includes('\n');
  const atLastLine = input.selectionStart === input.value.length && !input.value.slice(input.selectionStart).includes('\n');
  if (!(up && atFirstLine) && !(down && atLastLine)) return false;
  const hist = promptHistory();
  if (!hist.length) return false;
  e.preventDefault();
  // A field that is somehow not an integer is treated as "not browsing" rather than being
  // incremented into NaN, which took neither branch and did nothing.
  if (!Number.isInteger(state.historyIdx) || (state.historyIdx === -1 && up)) {
    state.historyDraft = input.value;
    state.historyIdx = hist.length;
  }
  state.historyIdx += up ? -1 : 1;
  if (state.historyIdx >= hist.length) {
    state.historyIdx = -1;
    input.value = state.historyDraft || '';
  } else if (state.historyIdx < 0) {
    state.historyIdx = 0;
    input.value = hist[0];
  } else {
    input.value = hist[state.historyIdx];
  }
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

const PROMPT_HISTORY_MAX = 200;
function promptHistory() {
  try { return JSON.parse(localStorage.getItem('hncode.history.' + (state.currentId || 'new')) || '[]'); }
  catch { return []; }
}
function rememberPrompt(text) {
  const t2 = String(text || '').trim();
  if (!t2) return;
  const key = 'hncode.history.' + (state.currentId || 'new');
  let hist = [];
  try { hist = JSON.parse(localStorage.getItem(key) || '[]'); } catch { /* start over */ }
  if (hist[hist.length - 1] === t2) return;
  hist.push(t2);
  while (hist.length > PROMPT_HISTORY_MAX) hist.shift();
  try { localStorage.setItem(key, JSON.stringify(hist)); } catch { /* quota: history is a nicety */ }
  state.historyIdx = -1;
  state.historyDraft = '';
}

/**
 * Re-key the prompt history when a new session gets its real id.
 *
 * A session's first turn runs under a transient `new-…` id, because the CLI only names it when
 * the run finishes. The history was stored under whichever id was current when the line was
 * sent, so everything typed before the first reply lived under a key nothing reads again.
 */
function movePromptHistory(from, to) {
  if (!from || !to || from === to) return;
  const fromKey = 'hncode.history.' + from;
  const toKey = 'hncode.history.' + to;
  try {
    const moved = JSON.parse(localStorage.getItem(fromKey) || '[]');
    if (!Array.isArray(moved) || !moved.length) return;
    let existing = [];
    try { existing = JSON.parse(localStorage.getItem(toKey) || '[]'); } catch { existing = []; }
    // The TRANSIENT key holds the OLDER lines (the first prompt of the session), so it goes first.
    const merged = [...moved, ...(Array.isArray(existing) ? existing : [])];
    while (merged.length > PROMPT_HISTORY_MAX) merged.shift();
    localStorage.setItem(toKey, JSON.stringify(merged));
    localStorage.removeItem(fromKey);
  } catch { /* a quota or a corrupt entry: the history is a nicety */ }
  state.historyIdx = -1;
}

/**
 * Drop a deleted session's prompt history.
 *
 * Stored in localStorage under the session id, so nothing else would ever remove it. The
 * terminal prunes orphan history files at startup; the window has no such pass.
 */
function forgetPromptHistory(id) {
  if (!id) return;
  try { localStorage.removeItem('hncode.history.' + id); } catch { /* nothing to remove */ }
}

$('#prompt').addEventListener('input', (e) => {
  const n = e.target;
  n.style.height = 'auto';
  n.style.height = Math.min(160, n.scrollHeight) + 'px';
  state.commandIndex = 0;
  updateCommandPanel();
  updateComposer();
  mention.changed(e.target);
  // The queue held back while this box had a draft. Clearing it is the signal that the draft is
  // gone, so this is the moment to try again — once, and only if a turn is not running.
  if (!n.value.trim() && state.queued.length && !state.activeTurn) setTimeout(drainQueue, 0);
});

$('#newSession').addEventListener('click', () => {
  // A NEW SESSION STARTS EMPTY, and the parked queue for the one being left goes with it: those
  // lines were written against a conversation that is now closed on purpose.
  if (state.currentId) state.queuesBySession.delete(state.currentId);
  state.queued = [];
  // Live status from the previous session must not follow into a new one.
  state.liveTodos = [];
  state.contextBreakdown = null;
  state.liveUsage = null;
  state.attachments = [];
  paintAttachments();
  // AND THE GAUGE: a new session has no context history yet.
  state.ctxTokens = 0;
  state.ctxMax = 0;
  // AND THE GOAL: a new session has no objective. Keeping the old one meant the composer showed
  // a goal the agent had finished (or the user cleared) in the previous conversation.
  state.goal = '';
  state.goalOwner = 'agent';
  paintGoalLine();
  renderQueue();
  state.currentId = null;
  state.messages = [];
  state.approval = null;
  pendingApprovals.length = 0;
  $('#convoTitle').textContent = '';
  document.title = 'HNCode';
  $('#convoMeta').textContent = '';
  renderMessages();
  renderSessions();
  // A DRAFT TYPED IN THE CONVERSATION BEING LEFT IS PARKED, not discarded: opening a new one
  // is not a decision to throw away what was already written. It comes back when that
  // conversation is opened again.
  {
    const box = $('#prompt');
    if (box) {
      const leaving = String(box.value || '');
      if (leaving.trim()) state.draftsBySession.set(state.currentId, leaving);
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  // The new-session pane, not the empty transcript: it carries the folder and the permission,
  // which a session cannot start without.
  showNewPane(true);
  renderWorkspace();
  renderPermission();
});

// ---- workspace and permission wiring -----------------------------------------

// The folder control exists in both strips and opens the same picker.
for (const id of ['#wsChip', '#wsChip2']) {
  $(id)?.addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('#wsPopover').hidden) openWorkspacePicker(e.currentTarget);
    else hidePopover($('#wsPopover'));
  });
}

$('#wsBrowse').addEventListener('click', async () => {
  // THE PICKER CLOSES WHETHER OR NOT THE CHOICE STICKS. An awaited call that rejects used to
  // leave the popover open with nothing said, which reads as a click that did nothing.
  const dir = await window.hncode.ws.pick().catch(() => null);
  if (dir) setWorkspace(dir);
  hidePopover($('#wsPopover'));
});

// Drag a folder onto the drop target. Electron reports the REAL path in `file.path`, which is
// the only way a drop can name a workspace; a browser would hand over an opaque handle.
const dropZone = $('#wsDrop');
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('over'));
dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('over');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  const dir = f && f.path;
  if (!dir) return;
  const ok = await window.hncode.ws.use(dir).catch(() => false);
  if (ok) { setWorkspace(ok); hidePopover($('#wsPopover')); }
});

for (const id of ['#permChip', '#permChip2']) {
  $(id)?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!$('#permPopover').hidden) { hidePopover($('#permPopover')); return; }
    renderPermission();
    placePopover($('#permPopover'), e.currentTarget);
  });
}

// One handler closes every transient popover, so clicking anywhere else dismisses them.
document.addEventListener('click', (e) => {
  for (const id of ['#wsPopover', '#permPopover']) {
    const pop = $(id);
    if (!pop.hidden && !pop.contains(e.target)) pop.hidden = true;
  }
});

// The rail pages as it is scrolled, rather than drawing thousands of rows at launch.
$('#chatBody').addEventListener('scroll', (e) => {
  const n = e.currentTarget;
  // Streaming follows the tail only while the reader is AT the tail. Without this, scrolling up
  // to read an earlier reply was undone by the next token.
  state.pinnedToBottom = n.scrollHeight - n.scrollTop - n.clientHeight < 48;
  refreshJumpLatest();
  if (n.scrollTop < 80) loadEarlierMessages();
});

/**
 * The "back to the latest" pill.
 *
 * Visible only when the reader is not at the bottom — that is the one case where the transcript
 * keeps growing somewhere they cannot see. Nothing else about it is conditional: it is a fact
 * about where they are, not a notification to be dismissed.
 */
function refreshJumpLatest() {
  const pill = $('#jumpLatest');
  if (!pill) return;
  pill.hidden = state.pinnedToBottom !== false;
}
$('#jumpLatest')?.addEventListener('click', () => {
  state.pinnedToBottom = true;
  scrollToBottom();
  refreshJumpLatest();
});
$('#sessionList').addEventListener('scroll', (e) => {
  const n = e.currentTarget;
  if (n.scrollTop + n.clientHeight >= n.scrollHeight - 120) loadMoreSessions();
});

// The new-session composer behaves like the main one.
$('#newComposer').addEventListener('submit', (e) => {
  e.preventDefault();
  // `updateComposer` treats this button the same way as the main one, so it gets the same stop
  // branch — even though the pane that holds it is hidden while a turn runs. Scoped to this
  // session: a turn left running in the conversation being left is not this button's to stop.
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (mine && !$('#newPrompt').value.trim()) {
    stopTurnAndCloseDialogs();
    return;
  }
  send();
});
$('#newPrompt')?.addEventListener('paste', onComposerPaste);

$('#newPrompt')?.addEventListener('drop', (e) => handleDrop(e));

$('#newPrompt').addEventListener('keydown', (e) => {
  if (mention.keydown(e, e.target)) return;
  // Prompt history, the terminal's ↑. One implementation for both composers.
  if (walkHistory(e, e.target)) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); rememberPrompt(e.target.value); send(); }
});
$('#newPrompt').addEventListener('input', (e) => {
  const n = e.target;
  n.style.height = 'auto';
  n.style.height = Math.min(160, n.scrollHeight) + 'px';
  updateComposer();
  mention.changed(e.target);
});

// Explicit call: as a bare handler the event object would arrive as `reset`.
$('#searchInput').addEventListener('input', () => renderSessions(true));
$('#searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('#searchInput').value = ''; renderSessions(true); $('#searchInput').blur(); }
});

// All three chips open the SAME picker, anchored to whichever one the pointer is on. The third is
// the one in Settings, which used to have no control at all.
//
// A CLICK OPENS IT. Hovering used to open the menu as well, on the theory that the pointer
// arriving is already the question — in practice it opened on its way past, and a menu that
// arrives without being asked is a menu that has to be dismissed without being read.
//
// Dismissal is a click outside (see CLOSING THE PICKER below), NOT the pointer leaving. A menu
// that vanishes when the pointer strays needs a closing rule as subtle as its opening one, and
// "it will not go away" and "it closed while I was reading" are both versions of that problem.
// A click is unambiguous in both directions.
// WHICH SETTING A CHIP EDITS. The same menu serves all three: the default model, the subagent
// model and the secondary model. Without this the menu always wrote the default, so a chip for
// either of the others could only set the one it was not showing.
const MODEL_CHIPS = [
  ['#modelChip', 'model'],
  ['#newModelChip', 'model'],
  ['#settingsModelChip', 'model'],
  ['#subagentModelChip', 'subagent_model'],
  ['#secondaryModelChip', 'secondary_model'],
];
for (const [id, slot] of MODEL_CHIPS) {
  const chip = $(id);
  if (!chip) continue;
  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('#modelPopover').hidden) {
      state.modelSlot = slot;
      openModelPopover(chip);
    } else closeModelPopover();
  });
}

// CLOSING THE PICKER: A CLICK OUTSIDE, OR ESCAPE.
//
// BOTH `pointerdown` AND `mousedown`, which is what dsh does and for a reason: a tap on a
// non-clickable area of a WebKit window dispatches pointerdown with no mousedown behind it, so
// one of the two alone leaves a hole where the menu does not close.
//
// NOT a capture listener: `contains(e.target)` is the whole test, and capture would run our
// handler before the click had a chance to reach a control that legitimately lives outside —
// the rail, the composer — which then still has to receive its own click.
//
// The chips are excluded by the same `contains` check they need: clicking the chip toggles the
// menu, and closing it here first made that click a no-op.
const mmRootNode = () => $('#mmRoot');
const mmMenuNode = () => $('#modelPopover');
const mmInside = (target) => {
  if (!target) return true;
  const root = mmRootNode(); const menu = mmMenuNode();
  // The root holds the three summary rows; the menu is the fixed box that also holds the lists.
  if (root?.contains(target) || menu?.contains(target)) return true;
  if ($('#modelChip')?.contains(target) || $('#newModelChip')?.contains(target)) return true;
  // The settings pane opens the SAME menu, so its chip is part of it too.
  if ($('#settingsModelChip')?.contains(target)) return true;
  return false;
};
const closeOutsideModelMenu = (e) => {
  const menu = mmMenuNode();
  if (!menu || menu.hidden) return;
  if (mmInside(e.target)) return;
  closeModelPopover();
};
document.addEventListener('pointerdown', closeOutsideModelMenu);
document.addEventListener('mousedown', closeOutsideModelMenu);
// Escape is the way out for a keyboard.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modelPopover').hidden) {
    e.preventDefault();
    closeModelPopover();
  }
}, true);
// RESTING ON A ROW OPENS ITS LIST, AND SO DOES CLICKING IT.
//
// The menu is a cascading one: the root stays put and the list opens beside it, so hovering a
// row never destroys the row being hovered. A pointer that arrives on "Model" expects the list;
// making that a click asked for a decision before the menu would show its contents.
//
// The delay is what keeps a pointer merely crossing the rows on its way to the composer from
// opening both in turn.
let mmDrillTimer = null;
function drillOnHover(row, open) {
  if (!row) return;
  row.addEventListener('mouseenter', () => {
    clearTimeout(mmDrillTimer);
    mmDrillTimer = setTimeout(open, 140);
  });
  row.addEventListener('mouseleave', () => clearTimeout(mmDrillTimer));
}
drillOnHover($('#mmModelRow'), () => { renderModelList($('#modelSearch').value); openSub('Model'); });
drillOnHover($('#mmEffortRow'), () => { renderEffortList(); openSub('Effort'); });

$('#mmEffortRow').addEventListener('click', () => {
  renderEffortList();
  openSub('Effort');
});
$('#modelSearch').addEventListener('input', (e) => renderModelList(e.target.value));
$('#modelSearch').addEventListener('keydown', (e) => {
  // Escape in the search box goes BACK to the root, not out of the menu: one step at a time.
  if (e.key === 'Escape') { e.stopPropagation(); openSub(null); renderModelRoot(); return; }
  // THE LIST HAS HUNDREDS OF ROWS. Typing narrows it and the arrows pick from what is left;
  // without them the only way to choose one was to find it with the pointer in a scrolled box.
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    moveModelCursor(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (e.key === 'Enter') { e.preventDefault(); takeModelCursor(); }
});

// Configure providers is reachable from Settings by its own name. It used to be the third row
// of the model menu, where it read as a third model choice and sat one click away from a page
// that has nothing to do with the turn being written.

// The provider pane owns its own editing state; see providers.js for why.
const providerPane = createProviderPane({ bridge: window.hncode, t, state, $, askConfirm });

// ---- settings: categories, switches, providers -------------------------------

async function openSettings(pane = 'appearance') {
  $('#settingsSheet').hidden = false;
  // A FILTER LEFT OVER FROM LAST TIME HIDES PANES FOR NO VISIBLE REASON. Clearing it here means
  // the sheet always opens showing the whole list.
  const search = $('#settingsSearch');
  if (search && search.value) {
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // Re-read before showing: the sheet displays the file, and the copy from boot may be stale.
  try {
    state.cfg = await window.hncode.settings.read();
    applyDisplaySettings();
  } catch { /* the sheet still opens with what it has */ }
  await showPane(pane);
  // FOCUS MOVES INTO THE SHEET. It used to stay on the body, so Tab walked the controls BEHIND
  // the dialog — the sheet looked open and the keyboard was somewhere else entirely.
  if (search) requestAnimationFrame(() => search.focus());
}

async function showPane(name) {
  // A PANE THAT DOES NOT EXIST FALLS BACK to the first one, rather than hiding every pane
  // and leaving an empty sheet — reachable from /settings <anything>.
  if (!$('#pane-' + name)) name = 'appearance';
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('on', b.dataset.pane === name));
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.id !== 'pane-' + name; });
  $('#settingsTitle').textContent = t('settings.' + name);
  // The model pane's chip shows the same choice as the composer's, so it is repainted from the
  // same state whenever the pane is opened rather than only when the choice changes.
  if (name === 'model') renderModelChip();
  paintModelSlots();
  // THE CONTEXT PANE STATES THE FIGURE ITS THRESHOLDS ACT ON. A threshold is a number about
  // another number, and the one it is about was only visible in the composer's ring.
  if (name === 'context') {
    const now = $('#ctxPaneNow');
    if (now) {
      const used = Number(state.ctxTokens) || 0;
      const cap = Number(state.ctxMax) || 0;
      now.textContent = cap > 0
        ? t('ctx.paneNow', { used: fmtTokens(used), max: fmtTokens(cap), pct: Math.round(used / cap * 100) })
        : t('ctx.unavailable');
    }
  }
  if (name === 'providers') await renderProviders();
  if (name === 'permissions' && $('#rulesAllow')) {
    const rules = (await window.hncode.permissions.read().catch(() => ({}))) || {};
    $('#rulesAllow').value = (rules.allow || []).join('\n');
    $('#rulesAsk').value = (rules.ask || []).join('\n');
    $('#rulesDeny').value = (rules.deny || []).join('\n');
  }
  if (name === 'prompt') {
    const ws = state.workspace;
    // A stale preload without this bridge must degrade to empty editors, not throw: an
    // exception here aborts showPane before `loadSwitches`, so the whole pane stays blank.
    try {
      if (window.hncode.personal) {
        $('#personalGlobal').value = await window.hncode.personal.read('global', ws);
        $('#personalProject').value = await window.hncode.personal.read('project', ws);
      }
      if (window.hncode.memory) {
        $('#memoryGlobal').value = await window.hncode.memory.read('global', ws);
        $('#memoryProject').value = await window.hncode.memory.read('project', ws);
      }
    } catch { /* the editors stay empty; the rest of the pane still works */ }
  }
  if (name === 'models') await loadModels();
  if (name === 'about') await updateAbout();
  if (name !== 'providers') await loadSwitches();
}

/** Fill every switch from the real config the CLI reads. */
/**
 * Read a config switch the way the CLI does.
 *
 * Settings arrive as whatever the TOML writer produced: a real boolean from the settings sheet,
 * or the STRING "false" from a value typed by hand or written by an older build. `=== false`
 * missed the string, so `title_display = "false"` was read as ON and the title was hidden —
 * the exact opposite of what the file asked for.
 *
 * Absent means the key's own default, which for every switch this window reads is on.
 */
function flagOn(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return !/^(false|0|off|no)$/i.test(value.trim());
  return !!value;
}

/**
 * Settings that change what is DRAWN, applied outside the settings sheet.
 *
 * `title_display` is the TUI's "print the name above the conversation": it takes no rows
 * there, and here it hides the header's title. Reading it only when the sheet opens left a
 * person who had turned it off still looking at the title until they visited Settings.
 */
function applyDisplaySettings() {
  const title = $('#convoTitle');
  if (title) title.hidden = !flagOn(state.cfg && state.cfg.title_display);
  // REDUCED MOTION FROM THE CONFIG, not only from the OS. The terminal reads the same key; a
  // person who turned it on there expects the window to stop animating too, and the media query
  // alone only covers the system preference.
  document.documentElement.classList.toggle('reduced-motion', flagOn(state.cfg && state.cfg.reduced_motion));
}

async function loadSwitches() {
  await loadNumbers();
  const settings = await window.hncode.settings.read().catch(() => ({}));
  // Kept, not just poured into the form: a few behaviours (whether a tool card starts open)
  // read the config outside the settings sheet, and a second IPC call to answer that would be
  // a round trip per tool.
  state.cfg = settings || {};
  applyDisplaySettings();
  paintModelSlots();
  document.querySelectorAll('.prompt-editor[data-key]').forEach((box) => { box.value = String(settings[box.dataset.key] ?? ''); });
  document.querySelectorAll('#pane-model input[data-key]').forEach((box) => { box.value = String(settings[box.dataset.key] ?? ''); });
  document.querySelectorAll('.settings-text[data-key]').forEach((box) => { box.value = String(settings[box.dataset.key] ?? ''); });
  document.querySelectorAll('.switch').forEach((el2) => {
    const key = el2.dataset.key;
    const v = settings[key];
    el2.checked = v === true || v === 'true';
  });
}

async function loadNumbers() {
  const settings = await window.hncode.settings.read().catch(() => ({}));
  document.querySelectorAll('.range').forEach((r) => {
    const v = settings[r.dataset.key];
    if (v != null && v !== '') r.value = String(v);
    const out = document.querySelector('[data-out="' + r.dataset.key + '"]');
    if (out) out.textContent = r.value;
    r.dataset.saved = r.value;
  });
  document.querySelectorAll('[data-enum]').forEach((seg) => {
    const key = seg.dataset.enum;
    const v = String(settings[key] ?? '');
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === v));
  });
}


document.querySelectorAll('.range').forEach((r) => {
  r.addEventListener('input', () => {
    const out = document.querySelector('[data-out="' + r.dataset.key + '"]');
    if (out) out.textContent = r.value;
  });
  // Written on release, not on every pixel of drag: each write rewrites config.toml.
  r.addEventListener('change', () => {
    window.hncode.settings.save(r.dataset.key, Number(r.value)).then((ok) => {
      if (ok === false && r.dataset.saved) {
        r.value = r.dataset.saved;
        const out = document.querySelector('[data-out="' + r.dataset.key + '"]');
        if (out) out.textContent = r.value;
        r.title = t('settings.saveFailed');
      }
    }).catch(() => { if (r.dataset.saved) r.value = r.dataset.saved; r.title = t('settings.saveFailed'); });
  });
});

document.querySelectorAll('[data-enum]').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    const previous = seg.querySelector('button.on');
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    window.hncode.settings.save(seg.dataset.enum, b.dataset.value).then((ok) => {
      if (ok === false && previous) {
        seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === previous));
        b.title = t('settings.saveFailed');
      }
    }).catch(() => {
      // A THROW IS ALSO A FAILURE, and the button had already moved: without the rollback the
      // screen claimed a setting that was never written.
      if (previous) seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === previous));
      b.title = t('settings.saveFailed');
    });
  });
});



// The provider toolbar lives above the list so it never scrolls away.
$('#providerAdd')?.addEventListener('click', () => providerPane.add());
$('#providerSave')?.addEventListener('click', () => providerPane.save());
$('#providerCancel')?.addEventListener('click', () => providerPane.closeAdd());
$('#providerCancel2')?.addEventListener('click', () => providerPane.closeAdd());
$('#providerCreate')?.addEventListener('click', () => providerPane.create());
// Protocol is a two-way choice: painting the chosen one is the whole interaction.
$('#npProtocol')?.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-value]');
  if (!b) return;
  $('#npProtocol').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
});
// Escape closes the dialog, which is what a small form should do.
$('#providerSheet')?.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') providerPane.closeAdd();
});

/** The provider pane owns its own editing state; see providers.js for why. */
async function renderProviders() { await providerPane.load(); }

// Rename the session from its header, through the same IPC the rail uses.
/**
 * Rename the session: the title BECOMES the input while the pointer is on it.
 *
 * There used to be a pencil button next to the name. It was a second thing to find for an action
 * the name already invites, and the button only appeared on hover anyway — so the person had to
 * pass over the title, notice a glyph had appeared, and then hit it. The field is the same place,
 * and leaving it commits, which is what "edit the name" means.
 *
 * Escape restores the old name and leaves; a rename that fails reverts rather than showing a
 * title the file does not have.
 */
function beginTitleEdit() {
  if (!state.currentId) return;
  const label = $('#convoTitle');
  const input = $('#convoTitleInput');
  if (!label || !input || !input.hidden) return;
  label.hidden = true;
  input.hidden = false;
  input.value = label.textContent || '';
  input.focus();
  input.select();
  let finished = false;
  const commit = async () => {
    if (finished) return;
    finished = true;
    const before = label.textContent;
    const next = input.value.trim();
    input.hidden = true;
    label.hidden = false;
    if (!next || next === before) return;
    label.textContent = next;
    // The window title names the session too, so a rename that the file refused must not
    // leave the old name in the taskbar — it is set again in both outcomes below.
    try {
      document.title = next + ' \u2014 HNCode';
      await window.hncode.sessions.rename(state.currentId, next);
      refreshSessions();
    } catch {
      // THE FILE IS THE TRUTH. Showing a name it refused keeps the header and the rail
      // disagreeing, which is worse than the rename simply not happening.
      label.textContent = before;
      document.title = before ? before + ' \u2014 HNCode' : 'HNCode';
      showContextNotice(t('sessions.renameFailed'));
    }
  };
  input.onblur = commit;
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); input.value = label.textContent; input.blur(); }
  };
}

// THE NAME ITSELF IS THE CONTROL. Entering the field is the edit, so the pointer arriving starts
// it and the pointer leaving commits — no pencil, no click to enter, no click to leave.
$('#convoTitle')?.addEventListener('mouseenter', () => beginTitleEdit());
// The keyboard needs a route in that is not a pointer.
$('#convoTitle')?.addEventListener('focus', () => beginTitleEdit());
$('#convoTitle')?.setAttribute('tabindex', '0');
// The rename command and the rail menu still call this, so they share one implementation.
function renameCurrentSession() { beginTitleEdit(); }

document.addEventListener('keydown', async (e) => {
  // Ctrl+K focuses the composer from anywhere. Reaching for the mouse to click into a text box
  // is the slowest part of typing a follow-up, and every editor this borrows the convention from
  // does the same.
  // Ctrl+R reloads: the window re-reads config and sessions from disk. The chord is the one
  // a reader reaches for, and the command (/reload) is otherwise undiscoverable here.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
    e.preventDefault();
    // A RELOAD THROWS AWAY A DRAFT. The chord is easy to hit by reflex, so a composer with text
    // in it asks first rather than losing what was written.
    const draft = ['#prompt', '#newPrompt'].some((id) => ($(id) && $(id).value.trim()));
    if (draft) {
      if (!(await askConfirm(t('chat.reloadDiscardsDraft'), t('chat.reload'), t('settings.cancel')))) return;
    }
    window.hncode.app.reload();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    // The visible composer, not "which one exists": a new session keeps a placeholder id, so
    // testing `currentId` sent the caret to the transcript's box instead.
    const box = $('#newPane').hidden ? $('#prompt') : $('#newPrompt');
    if (box) { box.focus(); box.select(); }
    return;
  }
  // Ctrl+N starts a new session, matching /new.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    $('#newSession').click();
    return;
  }
  // Ctrl+G points the composer at a RUNNING command, the terminal's own binding. It is a
  // toggle because the composer has to go back to the model when the answer is done.
  //
  // THE CLI SAYS WHICH CALL IS WAITING; this used to guess by scanning the transcript for a Bash
  // tool still marked running, which is a second opinion about a fact the CLI already publishes.
  // A command waiting on stdin and a command merely still running are different states, and only
  // the first can be typed into.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
    if (!state.stdinToolId) {
      showContextNotice(t('chat.nothingWaiting'));
      return;
    }
    e.preventDefault();
    state.stdinMode = !state.stdinMode;
    updateComposer();
    showContextNotice(state.stdinMode ? t('chat.stdinOn') : t('chat.stdinOff'));
    return;
  }

  // Ctrl+B moves a running foreground command to the background, the terminal's own detach.
  // Only meaningful while a turn runs AND a command is in the foreground; at any other moment
  // the browser's bold shortcut belongs to nothing here, so it is left alone.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b' && state.activeTurn && state.stdinMode) {
    e.preventDefault();
    window.hncode.turn.background(state.currentId);
    state.stdinMode = false;
    state.stdinToolId = null;
    updateComposer();
    return;
  }
  // ESC LEAVES A PAGE, always — before the turn-stopping rule, which only applies mid-turn.
  if (e.key === 'Escape' && Object.values(PAGES).some((sel) => $(sel) && !$(sel).hidden)) {
    e.preventDefault();
    hidePages();
    showNewPane(true);
    return;
  }
  // Escape stops THIS conversation's turn and no other: the same scoping the button uses.
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (e.key !== 'Escape' || !mine) return;
  const dialogs = ['#approvalSheet', '#questionSheet', '#providerSheet', '#modelPopover', '#commandPanel'];
  if (dialogs.some((id) => $(id) && !$(id).hidden)) return;
  // In a text field Escape still stops only when the field is empty; a half-typed line
  // is the user's, not the turn's.
  if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName) && e.target.value.trim()) return;
  e.preventDefault();
  stopTurnAndCloseDialogs();
});

$('#openSettings').addEventListener('click', () => openSettings('appearance'));
// The rail's own entries. Each opens the one page it names, so the composer's neighbour is
// never a two-step trip through a menu.
$('#openMcp')?.addEventListener('click', () => showPage('mcp'));
$('#openSchedule')?.addEventListener('click', () => showPage('schedule'));

// /hooks, through the CLI's own describer. READ-ONLY: a hook list is an array in config.toml
// and the CLI has no array writer, so the button shows what is configured and points the edit
// at the file rather than pretending a textarea could safely rewrite it.
$('#hooksLoad')?.addEventListener('click', async () => {
  const view = $('#hooksView');
  if (!view) return;
  view.hidden = false;
  view.textContent = t('settings.hooksLoading');
  try {
    const text = await window.hncode.hooks.read();
    view.textContent = text || t('settings.hooksNone');
  } catch { view.textContent = t('settings.hooksNone'); }
});
// /schedule, read-only, for the same reason /hooks is: firing one is the agent's job, and
// the config file is where an entry changes.
// /mcp, read-only, for the same reason /hooks and /schedule are.
//
// The MCP server list, read from the same `~/.hncode/mcp.json` the terminal edits. Adding a
// server writes that file atomically; only a command or a URL is required, because that is
// what decides the transport.
//
let mcpDoc = null;
// The STATUS half: one record per configured server plus the loader's complaints. Read with the
// definitions so a row and its problem cannot disagree about the same server.
let mcpState = { servers: [], problems: [] };

//
// Scheduled prompts, edited as entries rather than as TOML text. The write replaces the whole
// `[schedule.*]` region of config.toml (see the main process): removing an entry means
// removing its section, and a per-key editor cannot do that.
//
let schedules = [];
async function loadSchedules() {
  schedules = await window.hncode.schedule.entries().catch(() => []);
  paintSchedules();
}
function paintSchedules() {
  const list = $('#schedList');
  if (!list) return;
  list.textContent = '';
  if (!schedules.length) {
    list.appendChild(el('div', 'catalog-empty', t('settings.schedNone')));
    return;
  }
  for (const entry of schedules) {
    const row = el('div', 'sched-row' + (entry.enabled === false ? ' off' : ''));
    row.appendChild(el('span', 'sched-id', entry.id));
    row.appendChild(el('span', 'sched-when', entry.when || entry.cron));
    row.appendChild(el('span', 'sched-prompt', entry.prompt));
    const off = el('button', 'link-btn', entry.enabled === false ? t('settings.schedEnable') : t('settings.schedDisable'));
    off.type = 'button';
    off.addEventListener('click', async () => {
      entry.enabled = entry.enabled === false;
      await saveSchedules();
    });
    row.appendChild(off);
    const del = el('button', 'link-btn danger', t('settings.remove'));
    del.type = 'button';
    del.addEventListener('click', async () => {
      const ok = await askConfirm(t('settings.schedConfirmRemove', { id: entry.id }), t('settings.remove'), t('settings.cancel'));
      if (!ok) return;
      schedules = schedules.filter((x) => x !== entry);
      await saveSchedules();
    });
    row.appendChild(del);
    list.appendChild(row);
  }
}
/** Write the list back; on refusal the CLI's own reason is shown, not a generic failure. */
async function saveSchedules() {
  const r = await window.hncode.schedule.save(schedules).catch((e) => ({ ok: false, error: String(e) }));
  if (r && r.ok) {
    await loadSchedules();
    showContextNotice(t('settings.schedSaved'));
    return true;
  }
  showContextNotice(t('settings.schedInvalid', { error: (r && r.error) || '' }));
  return false;
}

async function loadMcpServers() {
  // BOTH HALVES IN ONE PASS: what is configured, and what the loader could not make sense of.
  // The state used to be a separate button that printed a text block; the two reads are now
  // one call, so a row and its problem cannot disagree about the same server.
  const [doc, status] = await Promise.all([
    window.hncode.mcp.servers(state.workspace).catch(() => null),
    window.hncode.mcp.read(state.workspace || undefined).catch(() => ({ servers: [], problems: [] })),
  ]);
  mcpDoc = doc;
  mcpState = status || { servers: [], problems: [] };
  paintMcpServers();
}

/**
 * The server list, with each server's state on its own row.
 *
 * The row says what the terminal's `/mcp` says — name, transport, what it runs, and whether it
 * can start at all — because those are four facts about one thing, and reading them from a
 * separate text dump meant matching rows to lines by eye.
 */
function paintMcpServers() {
  const list = $('#mcpList');
  if (!list) return;
  list.textContent = '';
  const problems = (mcpState && mcpState.problems) || [];
  const problemsField = $('#mcpProblemsField');
  if (problemsField) {
    const box = $('#mcpProblems');
    box.textContent = '';
    for (const p of problems) box.appendChild(el('div', 'mcp-problem', String(p)));
    problemsField.hidden = !problems.length;
  }
  if (!mcpDoc || (!mcpDoc.global && !mcpDoc.project)) {
    list.appendChild(el('div', 'catalog-empty', t('settings.hooksNone')));
    return;
  }
  // Row order is the loader's, so a server listed here is a server the CLI was told about.
  const byName = new Map(((mcpState && mcpState.servers) || []).map((s) => [s.name, s]));
  for (const scope of ["project", "global"]) {
    const box = mcpDoc[scope];
    if (!box) continue;
    for (const [name, def] of Object.entries(box.servers || {})) {
      const row = el('div', 'mcp-row');
      const info = byName.get(name) || {};
      // A BROKEN DEFINITION IS THE ONE STATE WORTH COLOUR. Everything else is normal, and a row
      // that shouts about being normal is a row nobody reads.
      if (info.broken) row.classList.add('broken');
      row.appendChild(el('span', 'mcp-name', name));
      row.appendChild(el('span', 'mcp-scope', scope === 'project' ? t('settings.mcpProject') : t('settings.mcpGlobal')));
      row.appendChild(el('span', 'mcp-transport', info.transport === 'http' ? 'HTTP' : 'stdio'));
      const where = def.url ? def.url : [def.command, ...((def.args) || [])].filter(Boolean).join(' ');
      const target = el('span', 'mcp-where', where || t('settings.mcpNoTarget'));
      target.title = where;
      row.appendChild(target);
      const del = el('button', 'link-btn danger', t('settings.remove'));
      del.type = 'button';
      del.addEventListener('click', async () => {
        const ok = await askConfirm(t('settings.mcpConfirmRemove', { name }), t('settings.remove'), t('settings.cancel'));
        if (!ok) return;
        await window.hncode.mcp.saveServer(scope, state.workspace, name, null);
        await loadMcpServers();
      });
      // Editing loads the row back into the form: the save is keyed by name, so pressing Add
      // again replaces the definition rather than adding a second one.
      const edit = el('button', 'link-btn', t('settings.mcpEdit'));
      edit.type = 'button';
      edit.addEventListener('click', () => {
        $('#mcpName').value = name;
        $('#mcpCommand').value = where;
        $('#mcpAdd').textContent = t('settings.mcpSave');
        $('#mcpName').focus();
      });
      row.appendChild(edit);
      row.appendChild(del);
      list.appendChild(row);
    }
  }
}

/**
 * Build a cron expression from the form.
 *
 * The form asks for the four things a schedule has — how often, which days, what time, what to
 * ask — because writing `0 9 * * 1-5` is a job for someone who already knows the syntax. The
 * expression is still what gets stored: it is what the CLI parses, and the advanced field beside
 * it takes anything the presets cannot say.
 *
 * A weekly rule with no day ticked means every day, not an expression that never fires.
 */
/** A field from the form as an integer inside its cron range, or the fallback. */
function clampInt(value, min, max, fallback) {
  const n = parseInt(String(value), 10);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function composeCron() {
  const freq = $('#schedFreq').value;
  const parts = String($('#schedTime').value || '09:00').split(':');
  const hour = clampInt(parts[0], 0, 23, 9);
  const minute = clampInt(parts[1], 0, 59, 0);
  if (freq === 'hourly') return `${minute} * * * *`;
  if (freq === 'minutes') {
    const every = Math.min(59, Math.max(1, Number($('#schedEvery').value) || 30));
    return `*/${every} * * * *`;
  }
  if (freq === 'monthly') {
    const dom = Math.min(28, Math.max(1, Number($('#schedDom').value) || 1));
    return `${minute} ${hour} ${dom} * *`;
  }
  if (freq === 'weekdays') return `${minute} ${hour} * * 1-5`;
  if (freq === 'weekly') {
    const days = [...document.querySelectorAll('#schedDays .day.on')].map((b) => b.dataset.day);
    if (!days.length) return `${minute} ${hour} * * *`;
    return `${minute} ${hour} * * ${days.join(',')}`;
  }
  return `${minute} ${hour} * * *`;
}

/** Show only the controls the chosen frequency uses, echo the expression, say what it does. */
function paintScheduleForm() {
  const freq = $('#schedFreq').value;
  $('#schedDays').hidden = freq !== 'weekly';
  // `hourly` and `minutes` have no time of day, and `weekly` needs its day pills. Hiding the
  // input is not enough — the label beside it stays, so each pair is hidden together.
  const noTime = freq === 'hourly' || freq === 'minutes';
  $('#schedTimeWrap').hidden = noTime;
  $('#schedTime').hidden = noTime;
  $('#schedEveryWrap').hidden = freq !== 'minutes';
  $('#schedEvery').hidden = freq !== 'minutes';
  $('#schedDomWrap').hidden = freq !== 'monthly';
  $('#schedDom').hidden = freq !== 'monthly';
  // THE EXPRESSION FIELD IS THE OVERRIDE, not a second copy: while it is hidden the echo shows
  // what the form composed, and showing both was two expressions for one rule.
  const override = $('#schedCron');
  if (override.hidden) {
    override.value = composeCron();
    $('#schedCronEcho').textContent = override.value;
  }
  $('#schedCronEcho').hidden = !override.hidden;
  // THROUGH THE CLI, so the sentence beside the form and what `/schedule` prints cannot differ.
  window.hncode.schedule.describe(override.value).then((text) => {
    const when = $('#schedWhen');
    if (when && text) when.textContent = text;
  }).catch(() => { /* the preview is decoration */ });
}

// THE FORM WIRES ITSELF UP once, at startup.
//
// Weekday pills: Monday first, because a working week is what people schedule around. The value
// is the cron day number, so the pill and the expression cannot disagree about which day it is.
{
  const days = $('#schedDays');
  if (days) {
    const names = t('sched.dayNames').split(',');
    names.forEach((label, i) => {
      const b = el('button', 'day', label.trim());
      b.type = 'button';
      // Monday is cron 1; Sunday is 0.
      b.dataset.day = String((i + 1) % 7);
      b.addEventListener('click', () => { b.classList.toggle('on'); paintScheduleForm(); });
      days.appendChild(b);
    });
  }
  $('#schedFreq')?.addEventListener('change', paintScheduleForm);
  $('#schedTime')?.addEventListener('input', paintScheduleForm);
  $('#schedEvery')?.addEventListener('input', paintScheduleForm);
  $('#schedDom')?.addEventListener('input', paintScheduleForm);
  // THE EXPRESSION IS BOTH OUTPUT AND INPUT: the echo shows what the form composed, and
  // "Edit expression" swaps in the text field for a rule the presets cannot describe.
  $('#schedCronEdit')?.addEventListener('click', () => {
    const field = $('#schedCron');
    field.hidden = !field.hidden;
    if (!field.hidden) field.focus();
    paintScheduleForm();
  });
  $('#schedCron')?.addEventListener('input', () => {
    const field = $('#schedCron');
    $('#schedCronEcho').textContent = field.value;
    window.hncode.schedule.describe(field.value).then((text) => {
      const when = $('#schedWhen');
      if (when && text) when.textContent = text;
    }).catch(() => { /* decoration */ });
  });
  paintScheduleForm();
}

$('#schedAdd')?.addEventListener('click', async () => {
  const id = ($('#schedId').value || '').trim();
  const cron = ($('#schedCron').value || '').trim();
  const prompt = ($('#schedPrompt').value || '').trim();
  if (!id || !cron || !prompt) return;
  // A duplicate id would silently replace the existing entry; say so instead.
  if (schedules.some((x) => x.id === id)) {
    showContextNotice(t('settings.schedDuplicate', { id }));
    return;
  }
  schedules = [...schedules, { id, cron, prompt, enabled: true }];
  if (await saveSchedules()) {
    $('#schedId').value = '';
    $('#schedCron').value = '';
    $('#schedPrompt').value = '';
  } else {
    // The write was refused: drop the entry so the page matches the file again.
    schedules = schedules.filter((x) => x.id !== id);
  }
});
$('#mcpAdd')?.addEventListener('click', async () => {
  const name = ($('#mcpName').value || '').trim();
  const target = ($('#mcpCommand').value || '').trim();
  if (!name || !target) return;
  // A URL is http, anything else is a command. The same rule the file already implies.
  const def = /^https?:\/\//i.test(target)
    ? { url: target }
    : { command: target.split(/\s+/)[0], args: target.split(/\s+/).slice(1) };
  await window.hncode.mcp.saveServer('global', state.workspace, name, def);
  $('#mcpName').value = '';
  $('#mcpCommand').value = '';
  // The button said Save while editing; back to Add once the form is empty again.
  $('#mcpAdd').textContent = t('settings.mcpAdd');
  // Restart the session for the connection to be opened: the child process reads mcp.json at
  // start, and a running turn cannot gain a tool it never advertised.
  showContextNotice(t('settings.mcpRestart'));
  await loadMcpServers();
});
// ONE CLOSE PATH FOR ALL THREE ROUTES — the × button, Escape, and a click on the backdrop. Each
// hid the sheet and left the focus where it had been, which after focus moves into the search
// field means the caret sits inside a hidden element.
function closeSettings() {
  const sheet = $('#settingsSheet');
  if (!sheet || sheet.hidden) return;
  const wasIn = sheet.contains(document.activeElement);
  sheet.hidden = true;
  // Back to the control that opened it: Escape out of Settings should not also lose the keyboard.
  if (wasIn) {
    const back = $('#openSettings');
    if (back) back.focus();
  }
}
$('#closeSettings').addEventListener('click', closeSettings);
// THE SETTINGS SHEET IS AN ESCAPE TARGET TOO. Every other overlay in this window answers Escape
// — approval, question, model menu, keys — and this one silently kept the keyboard out, leaving
// it covering whatever was underneath until someone found the small ×.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#settingsSheet').hidden && !e.defaultPrevented) {
    e.preventDefault();
    closeSettings();
  }
});
$('#settingsSheet').addEventListener('click', (e) => { if (e.target.id === 'settingsSheet') closeSettings(); });

$('.settings-nav')?.addEventListener('click', (e) => {
  const b = e.target.closest('.nav-item');
  if (b) showPane(b.dataset.pane);
});

document.querySelectorAll('.switch').forEach((el2) => {
  el2.addEventListener('change', () => {
    const was = !el2.checked;
    window.hncode.settings.save(el2.dataset.key, el2.checked)
      .then((ok) => {
        if (ok === false) {
          el2.checked = was;
          el2.title = t('settings.saveFailed');
          return;
        }
        // The cached config drives behaviour outside this sheet (a tool card's initial state), so
        // it has to follow the write rather than wait for the next start.
        if (state.cfg) state.cfg[el2.dataset.key] = el2.checked;
        // A SETTING THAT CHANGES THE DRAWING TAKES EFFECT NOW. The cache was updated and
        // nothing read it again, so reduced motion and the title switch looked inert until
        // the window was reopened.
        applyDisplaySettings();
      })
      // A REJECTED WRITE IS A FAILED WRITE. Reverting only inside `then` left a switch that had
      // already moved, and nothing said the file was never touched.
      .catch(() => {
        el2.checked = was;
        el2.title = t('settings.saveFailed');
      });
  });
});
$('#themeSegment').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-value]');
  if (b) applyTheme(b.dataset.value);
});
$('#langSegment').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-value]');
  if (!b) return;
  // THE PAINT FOLLOWS THE WRITE. Applying the language before knowing it was stored left the
  // window in one language and config.toml in the other, so the next start switched back.
  const stored = await window.hncode.lang.set(b.dataset.value).catch(() => false);
  if (stored === false) { b.title = t('settings.saveFailed'); return; }
  applyLang(b.dataset.value);
  // A language change rewrites every placeholder from its data-i18n-ph attribute, which would
  // drop the stdin-mode wording until the next keystroke. Re-apply what the state says.
  updateComposer();
});

$('#approvalAllow').addEventListener('click', () => answerApproval(true, false));
$('#approvalAlways').addEventListener('click', () => answerApproval(true, true));
$('#approvalSheet').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); answerApproval(false, false); }
});
$('#approvalDeny').addEventListener('click', () => answerApproval(false, false));
$('#approvalDetailToggle').addEventListener('click', () => {
  const d = $('#approvalDetail');
  d.hidden = !d.hidden;
});

async function updateAbout() {
  const info = await window.hncode.info();
  $('#aboutText').textContent = '';

  const row = (label, value) => {
    const d = el('div', 'about-row');
    d.appendChild(el('span', 'k', label));
    const v = el('span', 'v', value);
    d.appendChild(v);
    $('#aboutText').appendChild(d);
  };

  row(t('settings.versionLabel'), info.version || '—');
  row(t('settings.hncode'), info.bin || t('settings.notFound'));
  if (info.cli) row(t('settings.cliVersion'), info.cli);
  row(t('settings.platform'), info.platform || '—');
}

// ---- slash-command palette ---------------------------------------------------

/**
 * Show the commands that match what has been typed after "/".
 *
 * The list comes from hncode itself, already filtered to what a window can run: a GUI has no
 * terminal editor and no keybinding file, so offering those would be twelve dead ends.
 */
function updateCommandPanel() {
  const value = $('#prompt').value;
  const panel = $('#commandPanel');
  if (!value.startsWith('/') || value.includes(' ')) { panel.hidden = true; return; }
  const q = value.slice(1).toLowerCase();
  // Only offer commands with a real control here; the rest would be sent as a prompt the
  // headless CLI does not dispatch, which looks like a click that does nothing.
  state.commandMatches = state.commands.filter((c) => NATIVE_COMMANDS.has(c.name)
    && (c.name.toLowerCase().includes(q)
      || (c.aliases || []).some((al) => al.toLowerCase().includes(q))));
  if (!state.commandMatches.length) { panel.hidden = true; return; }

  state.commandIndex = Math.min(state.commandIndex, state.commandMatches.length - 1);
  const list = $('#commandList');
  list.textContent = '';
  state.commandMatches.slice(0, 40).forEach((c, i) => {
    const row = el('div', 'command-item' + (i === state.commandIndex ? ' on' : ''));
    row.appendChild(el('span', 'ci-name', '/' + c.name));
    if (c.hint) row.appendChild(el('span', 'ci-hint', c.hint));
    row.appendChild(el('span', 'ci-desc', c.desc || ''));
    row.addEventListener('mousedown', (e) => { e.preventDefault(); applyCommand(c.name); });
    list.appendChild(row);
  });

  panel.hidden = false;
  const box = $('#composer').getBoundingClientRect();
  panel.style.left = Math.round(box.left) + 'px';
  panel.style.bottom = (window.innerHeight - box.top + 8) + 'px';
}

/**
 * Ask a yes/no question in the window's own language.
 *
 * `window.confirm` draws the OS dialog: untameable, blocking, and with a button order that
 * differs per platform. This resolves the same way a promise does, so a caller reads the same.
 */
function askConfirm(text, yes, no) {
  return new Promise((resolve) => {
    const sheet = $('#confirmSheet');
    $('#confirmText').textContent = text;
    $('#confirmYes').textContent = yes || t('confirm.yes');
    $('#confirmNo').textContent = no || t('confirm.no');
    sheet.hidden = false;
    const done = (answer) => {
      sheet.hidden = true;
      $('#confirmYes').removeEventListener('click', onYes);
      $('#confirmNo').removeEventListener('click', onNo);
      sheet.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      resolve(answer);
    };
    const onYes = () => done(true);
    const onNo = () => done(false);
    const onBackdrop = (e) => { if (e.target === sheet) done(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); done(true); }
    };
    $('#confirmYes').addEventListener('click', onYes);
    $('#confirmNo').addEventListener('click', onNo);
    sheet.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => $('#confirmYes').focus());
  });
}

/** Put "/name " into the composer and close the palette. */
// Slash commands with a native control run that control instead of being sent as a prompt
// the headless CLI does not dispatch.
/** The header's metadata opens the numbers the TUI prints with /status and friends. */
/** Draw the agent todo list from the latest event. */
function paintTodos() {
  const box = $('#todoBody');
  box.textContent = '';
  const todos = state.liveTodos || [];
  if (!todos.length) { box.appendChild(el('div', 'mm-empty', t('todo.empty'))); return; }
  for (const item of todos) {
    const row = el('div', 'todo-item');
    const mark = el('span', 'todo-mark ' + (item.status || 'pending'),
      item.status === 'done' ? '✓' : item.status === 'in_progress' ? '◐' : '○');
    row.appendChild(mark);
    const title = el('span', 'todo-title', item.title || '');
    if (item.status === 'done') title.classList.add('done');
    row.appendChild(title);
    box.appendChild(row);
  }
}

/**
 * The models page: every entry, and the editor for one of them.
 *
 * The terminal edits three fields with Ctrl+E — display name, context window, output limit —
 * because those are what an endpoint does not report and what a person has to correct. The
 * rest of the entry is the model's own nature: provider, id, whether it reasons, which
 * thinking levels it offers, its price. Those are shown READ-ONLY above the fields, so this
 * page doubles as the preview.
 */
let modelRows = [];
let modelChosen = null;
async function loadModels() {
  const pack = await window.hncode.models.read().catch(() => ({ models: [] }));
  modelRows = (pack && pack.models) || [];
  paintModelList();
}
function paintModelList() {
  const box = $('#modelListView');
  if (!box) return;
  box.textContent = '';
  if (!modelRows.length) {
    box.appendChild(el('div', 'catalog-empty', t('settings.modelNone')));
    return;
  }
  for (const m of modelRows) {
    const row = el('button', 'model-list-row' + (m.id === modelChosen ? ' on' : ''));
    row.type = 'button';
    row.appendChild(el('span', 'mlr-id', m.id));
    if (m.id === (state.models && state.models.current)) row.appendChild(el('span', 'mlr-current', t('settings.modelCurrent')));
    row.addEventListener('click', () => openModelEditor(m.id));
    box.appendChild(row);
  }
}
async function openModelEditor(id) {
  const box = $('#modelEditBox');
  if (!box) return;
  const d = await window.hncode.models.detail(id).catch(() => null);
  if (!d) return;
  modelChosen = id;
  paintModelList();
  box.hidden = false;
  $('#modelEditTitle').textContent = t('settings.modelEdit') + ' · ' + id;
  // The preview: what is in force, before any editing.
  const facts = $('#modelFacts');
  facts.textContent = '';
  const money = (v) => (v == null || v === '' ? '—' : String(v));
  const rows = [
    [t('settings.modelProvider'), d.provider || '—'],
    [t('settings.modelId'), d.model || '—'],
    [t('settings.modelReasoning'), d.reasoning ? t('settings.modelYes') : t('settings.modelNo')],
    [t('settings.modelLevels'), d.efforts && d.efforts.length ? d.efforts.join(' · ') : (d.reasoning ? 'off · on' : '—')],
    [t('settings.modelPrice'), `${money(d.cost.input)} / ${money(d.cost.output)} · ${t('settings.modelPerMillion')}`],
  ];
  for (const [k, v] of rows) {
    const r = el('div', 'model-fact');
    r.appendChild(el('span', 'mf-k', k));
    r.appendChild(el('span', 'mf-v', v));
    facts.appendChild(r);
  }
  $('#modelDisplayName').value = d.displayName || '';
  $('#modelContext').value = d.contextLength ? String(d.contextLength) : '';
  $('#modelOutput').value = d.maxOutputTokens ? String(d.maxOutputTokens) : '';

  // SETTING IT AS THE DEFAULT IS WHAT A READER COMES HERE FOR, and the editor only offered the
  // three storage fields — choosing it meant leaving for the composer's menu and finding the same
  // id in a longer list. The button is absent on the model that is already current.
  const isCurrent = !!(state.models && state.models.current === id);
  if (!isCurrent) {
    const use = el('button', 'btn secondary', t('settings.modelUse'));
    use.type = 'button';
    use.addEventListener('click', async () => {
      await window.hncode.models.save({ model: id }).catch(() => {});
      state.selectedModel = id;
      state.selectedEffort = '';
      state.models = (await window.hncode.models.read().catch(() => null)) || state.models;
      renderModelChip();
      paintModelList();
      showContextNotice(t('settings.modelNow', { id }));
    });
    facts.appendChild(use);
  }
}
/**
 * Write the three editable fields back.
 *
 * `upsertModel` replaces the whole section, so a field the user cleared is CLEARED rather than
 * left stale — the terminal's form says the same ("blank clears the value").
 */
async function saveModelEdit() {
  if (!modelChosen) return;
  const r = await window.hncode.models.edit(modelChosen, {
    displayName: $('#modelDisplayName').value,
    contextLength: $('#modelContext').value,
    maxOutputTokens: $('#modelOutput').value,
  }).catch((e) => ({ ok: false, error: String(e) }));
  if (r && r.ok) {
    // The model list and the chip both read the stored entry, so both are refreshed.
    state.models = (await window.hncode.models.read().catch(() => null)) || state.models;
    renderModelChip();
    await loadModels();
    showContextNotice(t('settings.modelSaved', { id: modelChosen }));
    return;
  }
  showContextNotice(t('settings.modelSaveFailed', { error: (r && r.error) || '' }));
}



function paintSessionStats() {
  const box = $('#statsBody');
  box.textContent = '';
  const s = state.sessions.find((x) => x.id === state.currentId) || {};
  // A session that has not started yet has no id and no record: saying so beats a panel of
  // blank rows that looks like a session with no activity.
  if (!state.currentId) {
    box.appendChild(el('div', 'mm-empty', t('stats.noSession')));
    return;
  }
  const rows = [
    [t('stats.title'), s.title || ''],
    [t('stats.id'), s.id || ''],
    [t('stats.workspace'), s.workspace || ''],
    [t('stats.model'), s.model || ''],
    [t('stats.mode'), s.mode || state.permission],
    [t('stats.effort'), s.effort || ''],
    [t('stats.rounds'), String(s.rounds || 0)],
    // The live counter wins while a turn runs: the session record only gains the number when the
    // turn is over, and a panel that said 0 mid-turn was a panel that was not looked at.
    [t('stats.steps'), String(state.liveSteps || s.steps || 0)],
    [t('stats.context'), (state.ctxTokens || s.ctxTokens) ? `${state.ctxTokens || s.ctxTokens} / ${state.ctxMax || s.ctxMax || '?'}` : ''],
    [t('stats.todos'), String((state.liveTodos || s.todos || []).length)],
    [t('stats.tokens'), state.liveUsage
    ? fmtTokens((state.liveUsage.input || 0) + (state.liveUsage.output || 0))
    : ''],
  ];
  for (const [entryIndex, [k, v]] of rows.entries()) {
    if (!v) continue;
    const row = el('div', 'stats-row');
    row.appendChild(el('span', 'stats-k', k));
    const isId = entryIndex === 1;
    const val = el('span', 'stats-v', v);
    row.appendChild(val);
    // THE ID IS WHAT A BUG REPORT ASKS FOR FIRST, and a value in a popover is awkward to select
    // with the pointer. Clicking it copies — only that row, because every value copying on click
    // would make the panel a minefield for anyone who wanted to select part of it.
    if (isId) {
      row.classList.add('stats-copy');
      row.title = t('stats.copyHint');
      row.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(v);
          val.textContent = t('stats.copied');
          setTimeout(() => { val.textContent = v; }, 1200);
        } catch { /* a locked-down clipboard is not worth a second message */ }
      });
    }
    box.appendChild(row);
  }

  // /memory-profile: where the bytes actually went, through the CLI's own bucketing. A row
  // that shows the breakdown on click — filled async like the cost row.
  if (state.currentId) {
    const prow = el('div', 'stats-row stats-link');
    prow.appendChild(el('span', 'stats-k', t('stats.profile')));
    // NOT AN ELLIPSIS. `…` reads as "loading", and nothing is loading until the row is clicked —
    // it sits there for as long as the panel is open. The label says what pressing it does.
    const pval = el('span', 'stats-v', t('stats.profileHint'));
    prow.appendChild(pval);
    prow.addEventListener('click', async () => {
      pval.textContent = '…';
      const text = await window.hncode.sessions.memoryProfile(state.currentId).catch(() => null);
      if (!text) { pval.textContent = t('settings.doctorFailed'); return; }
      pval.textContent = t('stats.profileDone');
      showContextNotice(text);
    });
    box.appendChild(prow);
  }

  // THE BREAKDOWN, not just the total. `/usage` in the terminal separates input from output,
  // cached from cache-write and reasoning, because "12k tokens" cannot tell you whether the
  // session is re-reading its whole history every call or actually generating. Same numbers, so
  // no new source — the same liveUsage the total already reads.
  const u = state.liveUsage || {};
  const parts = [
    ['stats.in', u.input], ['stats.out', u.output], ['stats.cached', u.cached],
    ['stats.cacheWrite', u.cacheWrite], ['stats.reasoning', u.reasoning],
  ];
  for (const [key, n] of parts) {
    if (!Number.isFinite(Number(n)) || !n) continue;
    const row = el('div', 'stats-row stats-sub');
    row.appendChild(el('span', 'stats-k', t(key)));
    row.appendChild(el('span', 'stats-v', fmtTokens(n)));
    box.appendChild(row);
  }
  // How many requests produced the totals. One enormous call and twenty small ones sum the same
  // tokens; the request count is what tells them apart, and it is counted per completion in the
  // CLI, not derived here.
  if (Number(u.calls) > 0) {
    const row = el('div', 'stats-row stats-sub');
    row.appendChild(el('span', 'stats-k', t('stats.calls')));
    row.appendChild(el('span', 'stats-v', String(u.calls)));
    box.appendChild(row);
  }
  // COST, priced by the CLI. `/cost` in the terminal prints this from the same session usage and
  // the same catalog prices; a window that showed tokens and stopped left the number people ask
  // for out. It arrives asynchronously, so the row is added empty and filled when it lands.
  if (state.liveUsage && (s.model || state.selectedModel)) {
    const row = el('div', 'stats-row');
    row.appendChild(el('span', 'stats-k', t('stats.cost')));
    const val = el('span', 'stats-v', '…');
    row.appendChild(val);
    box.appendChild(row);
    window.hncode.models.cost(s.model || state.selectedModel, state.liveUsage)
      .then((r) => {
        if (!r || r.usd == null) { row.remove(); return; }
        // THE ENDPOINT FORMATS IT. It has the currency, the rate and the precision rules from
        // the same helpers `/cost` prints with, so the two numbers are the same number.
        val.textContent = r.text || '';
        if (r.rateUnavailable) {
          // Said out loud rather than converted at a guessed rate: a wrong ￥ figure the reader
          // cannot check is worse than a $ one they can.
          val.title = t('stats.noRate', { cur: r.rateUnavailable });
          val.classList.add('stats-warn');
        }
      })
      .catch(() => row.remove());
  }

  // The session id is the one field a person actually copies, to report a problem.
  const idRow = [...box.children].find((n) => n.textContent.includes(t('stats.id')));
  if (idRow && s.id) {
    idRow.classList.add('stats-link');
    idRow.title = t('chat.copy');
    idRow.addEventListener('click', () => navigator.clipboard.writeText(s.id));
  }

  if ((state.liveTodos || []).length) {
    const last = box.lastElementChild;
    if (last) {
      last.classList.add('stats-link');
      last.addEventListener('click', () => {
        paintTodos();
        placePopover($('#todoPanel'), $('#convoMeta'));
      });
    }
  }
}

$('#convoMeta')?.addEventListener('click', () => openStatsPanel());

/** The numbers the TUI prints with /status, /usage and /cost, in one place. */
function openStatsPanel() {
  const panel = $('#statsPanel');
  if (!panel) return;
  if (!panel.hidden) { hidePopover(panel); return; }
  paintSessionStats();
  placePopover(panel, $('#convoMeta'));
}

const runCommand = createCommandRunner({
  $, el, t, state, notice: showContextNotice, paintGoalLine, openSettings, renderPermission, closeModelPopover, openSub, openModelPopover,
  openStatsPanel,
  refreshSessions,
  applyTheme,
  applyLang,
});

function applyCommand(name) {
  const [command, ...rest] = String(name || '').split(/\s+/);
  const arg = rest.join(' ');
  // A command with a real control here runs it; the rest goes to the model as a request.
  if (runCommand(command, arg)) {
    hidePopover($('#commandPanel'));
    return;
  }
  const input = $('#prompt');
  input.value = '/' + name + ' ';
  input.focus();
  hidePopover($('#commandPanel'));
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

// ---- update notice ---------------------------------------------------------

// A downloaded update waits for the user: restarting under a running turn is worse than a
// banner that sits there until they are ready.
window.hncode.update.onReady((v) => {
  $('#updateText').textContent = t('update.ready', { v: (v && v.version) || '' });
  $('#updateBar').hidden = false;
});
$('#updateInstall').addEventListener('click', () => window.hncode.update.install());

// ---- window controls ---------------------------------------------------------

$('#winMin').addEventListener('click', () => window.hncode.win.minimize());
// The glyph follows the window, not the click: double-clicking the title bar maximises too, and a
// button that still shows "maximise" on a maximised window is a button that lies.
async function syncMaxIcon() {
  const btn = $('#winMax');
  if (!btn) return;
  const on = await window.hncode.win.isMaximized();
  btn.classList.toggle('maximized', !!on);
  btn.title = on ? t('win.restore') : t('win.maximize');
}
$('#winMax').addEventListener('click', async () => {
  await window.hncode.win.maximize();
  syncMaxIcon();
});
$('#winClose').addEventListener('click', () => window.hncode.win.close());
syncMaxIcon();

// A toggle, and the state comes back from the window rather than being assumed here: showing
// the button as "pinned" on a window that refused the flag would be a lie the user cannot see
// through until they switch away and find the window gone.
$('#winPin').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const want = btn.getAttribute('aria-pressed') !== 'true';
  const on = await window.hncode.win.pin(want);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.classList.toggle('on', on);
  btn.title = on ? t('win.unpin') : t('win.pin');
});

// ---- first run ---------------------------------------------------------------

let onboardLang = 'zh';
let onboardTheme = 'system';

function showOnboard() {
  $('#onboard').hidden = false;
  $('#stepLang').hidden = false;
  $('#stepTheme').hidden = true;
  $('#onboardLangs').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.dataset.value === onboardLang);
  });
  $('#onboardThemes').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.dataset.value === onboardTheme);
  });
}

$('#onboardLangs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-value]');
  if (!b) return;
  onboardLang = b.dataset.value;
  $('#onboardLangs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
});

$('#langNext').addEventListener('click', async () => {
  await window.hncode.lang.set(onboardLang);
  applyLang(onboardLang);
  $('#stepLang').hidden = true;
  $('#stepTheme').hidden = false;
});

$('#onboardThemes').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-value]');
  if (!b) return;
  onboardTheme = b.dataset.value;
  applyTheme(onboardTheme);
  $('#onboardThemes').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
});

$('#themeNext').addEventListener('click', async () => {
  applyTheme(onboardTheme);
  localStorage.setItem('hncode.onboarded', '1');
  state.onboarded = true;
  $('#onboard').hidden = true;
  await startApp();
});

// ---- boot --------------------------------------------------------------------

// THE FILES CAN CHANGE WHILE THE WINDOW IS IN THE BACKGROUND — a rename or a delete in the
// terminal. Refreshing when the window comes forward is the one moment it matters and the one
// moment a read is free.
window.addEventListener('focus', () => {
  refreshSessions().catch(() => { /* the rail keeps what it has */ });
});

async function startApp() {
  // The config decides what is drawn before the first frame, not when Settings is opened.
  try { state.cfg = await window.hncode.settings.read(); applyDisplaySettings(); } catch { /* defaults */ }
  // The newest session's folder is the default for a new session. Without this the composer
  // has no workspace until a manual pick, and the send button cannot become enabled.
  if (!state.workspace) {
    try { state.workspace = await window.hncode.ws.default(); } catch { /* picker stays available */ }
  }
  try {
    state.commands = await window.hncode.commands.list();
    state.models = await window.hncode.models.read();
  } catch { /* the palette and the chip show what they can */ }
  state.selectedModel = state.models.current;
  state.selectedEffort = state.models.effort;
  renderModelChip();
  renderWorkspace();
  renderPermission();
  await refreshSessions();
  // LAUNCH LANDS ON THE NEW-SESSION PANE, always.
  //
  // Opening the most recent session meant starting work by reading someone else's transcript;
  // the screen a person wants on launch is the one where they say what they are about to do.
  // An existing session is one click away in the rail.
  renderMessages();
  // A launch is a new session, so nothing is open yet: send() must take the new-session
  // branch rather than appending to whichever session happened to be selected last.
  state.currentId = null;
  showNewPane(true);
}

// ---- long-capture mode -------------------------------------------------------
//
// The hidden window the main process opens for "save as image" loads this same page, so it
// runs this same script. When that happens the page has no session to start: it is handed the
// chosen rows and asked to draw them. Doing it here, with the real `renderTool` and
// `renderMarkdown`, is what makes the picture the transcript rather than a redrawing of it.
window.__captureInto = async (rows) => {
  try {
    document.body.classList.add('capture-mode');
    const list = $('#chatBody');
    if (!list) return 0;
    state.messages = (rows || []).map((r) => ({
      role: r.role,
      text: r.text || '',
      tools: r.tools || [],
      streaming: false,
    }));
    renderMessages();
    // Let layout settle so scrollHeight is the real content height.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.max(document.body.scrollHeight, list.scrollHeight);
  } catch { return 0; }
};

(async () => {
  // The capture window draws only what it is given; starting a session there would open the
  // onboarding screen or a transcript of its own on top of the rows.
  if (new URLSearchParams(location.search).get('capture') === '1') return;
  // THE SYSTEM THEME FIRST, before anything is drawn. The window is created with the right
  // background already, so the resolved value matches what the user's desktop looks like.
  const th = await window.hncode.theme.get();
  state.theme = th.configured;
  state.systemTheme = th.system;
  applyTheme(state.theme);

  const lang = await window.hncode.lang.get();
  onboardLang = lang;
  applyLang(lang);

  // The theme the user last chose, or 'system' on a fresh install.
  onboardTheme = state.theme;
  const anyOnboard = localStorage.getItem('hncode.onboarded') === '1';
  if (!anyOnboard) { showOnboard(); return; }

  await startApp();
})();


/**
 * Take the just-typed line back out of the history.
 *
 * A line that went to a foreground PROCESS was never a prompt: keeping it meant ↑ offered
 * "y" or "n" as something to send to the model later.
 */
function dropLastPrompt() {
  const key = 'hncode.history.' + (state.currentId || 'new');
  let hist = [];
  try { hist = JSON.parse(localStorage.getItem(key) || '[]'); } catch { return; }
  hist.pop();
  try { localStorage.setItem(key, JSON.stringify(hist)); } catch { /* quota: a nicety */ }
  state.historyIdx = -1;
  state.historyDraft = '';
}

/**
 * The running turn's task list, on ONE line beside the working marker.
 *
 * The panel stays for reading the whole list; this is the same data at the size of a status
 * line, because that is where the terminal puts it — you should not have to open anything to
 * know what the agent is working on.
 */
/**
 * The working row's numbers: how long, and at what cost so far.
 *
 * The terminal's row carries both. A spinner alone says something is happening but not whether
 * it has been going for two seconds or two minutes — which is the question a reader actually has.
 */
let workingTicker = null;
function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return s + 's';
  return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
}
function paintWorkingStat() {
  const el2 = $('#workingStat');
  if (!el2) return;
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (!mine || !state.turnStartedAt) { el2.textContent = ''; return; }
  const parts = [fmtElapsed(Date.now() - state.turnStartedAt)];
  const u = state.liveUsage;
  if (u && (u.input || u.output)) parts.push(fmtTokens((u.input || 0) + (u.output || 0)));
  el2.textContent = parts.join(' \u00b7 ');
}
/** One ticker for the whole window: it only runs while a turn does. */
function syncWorkingTicker() {
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (mine && !workingTicker) {
    workingTicker = setInterval(paintWorkingStat, 1000);
  } else if (!mine && workingTicker) {
    clearInterval(workingTicker);
    workingTicker = null;
  }
  paintWorkingStat();
}

// THE RAIL'S AGE LABELS ARE RELATIVE, so they are only true for the moment they were painted.
// "just now" sat under a two-hour-old row for as long as the window stayed open. A minute is the
// resolution those labels have anyway, and the repaint only touches the rail.
setInterval(() => {
  if (typeof document === 'undefined' || document.hidden) return;
  const list = $('#sessionList');
  if (!list || !list.children.length) return;
  for (const row of list.children) {
    const meta = row.querySelector('.session-meta');
    const id = row.dataset.sessionId;
    const s = id && (state.sessions || []).find((x) => x.id === id);
    if (!meta || !s) continue;
    meta.textContent = relativeTime(s.updatedAt)
      + (s.turns ? ' \u00b7 ' + t('sessions.turns', { n: s.turns }) : '');
  }
}, 60_000);

// THE RAIL ALSO SHOWS WHAT THIS WINDOW DID NOT DO. A session run from the terminal appears in
// the same list, and nothing asked for it: the rail only refreshed after a turn here or a
// switch, so a conversation started elsewhere stayed invisible until the window was reloaded.
// Half a minute is slow enough to cost nothing (refreshSessions compares ids and titles and
// rebuilds only on a real change) and fast enough to notice.
setInterval(() => {
  if (typeof document === 'undefined' || document.hidden || state.activeTurn) return;
  refreshSessions().catch(() => { /* the rail keeps what it has */ });
}, 30_000);

function paintWorkingTodos() {
  const box = $('#workingTodos');
  if (!box) return;
  const todos = state.liveTodos || [];
  // Only while a turn is running: a finished list stays in the panel, not in the composer.
  const mine = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (!todos.length || !mine) { box.hidden = true; box.textContent = ''; return; }
  const done = todos.filter((x) => x.status === 'done').length;
  const current = todos.find((x) => x.status === 'in_progress')
    || todos.find((x) => x.status !== 'done');
  box.hidden = false;
  box.textContent = '';
  box.appendChild(el('span', 'wt-count', `${done}/${todos.length}`));
  if (current) box.appendChild(el('span', 'wt-title', current.title || ''));
}

/**
 * The objective, one line above the working marker.
 *
 * Visible whenever one is set: the agent restarting against a goal looks like a turn that
 * never ends, and without this the reader has no idea why.
 */
function paintGoalLine() {
  const box = $('#goalBar');
  if (!box) return;
  const goal = String(state.goal || '').trim();
  if (!goal) {
    box.hidden = true;
    // Wiping textContent removed the spans every line below writes into, so the next paint
    // found no .goal-k and fell back to a bare text node permanently. Clear their text instead.
    for (const n of box.querySelectorAll('.goal-k, .goal-v')) n.textContent = '';
    box.querySelector('.goal-toggle')?.remove();
    return;
  }
  const k = box.querySelector('.goal-k');
  const v = box.querySelector('.goal-v');
  if (!k || !v) { box.hidden = false; box.textContent = goal; return; }
  // WHOSE GOAL THIS IS. The Goal tool will not replace or clear one the user wrote, so the
  // label says so — otherwise "the agent ignored my request to change it" has no explanation.
  k.textContent = state.goalOwner === 'user' ? t('goal.labelMine') : t('goal.label');
  v.textContent = goal;
  v.title = goal;
  box.hidden = false;
  // PAUSE AND RESUME ARE ACTIONS, not decorations: the CLI supports both and the terminal runs
  // them from /goal, but a goal that keeps re-opening the turn loop with no way to hold it from
  // the window is a state the reader cannot control. One button, named by the state it will
  // produce.
  let btn = box.querySelector('.goal-toggle');
  if (!btn) {
    btn = el('button', 'goal-toggle');
    btn.type = 'button';
    box.appendChild(btn);
  }
  btn.textContent = t(state.goalPaused ? 'goal.resume' : 'goal.pause');
  btn.onclick = async () => {
    const id = state.currentId;
    if (!id || String(id).startsWith('new-')) return;
    const paused = !state.goalPaused;
    await window.hncode.sessions.setGoal(id, { paused });
    // A RUNNING TURN HOLDS ITS OWN COPY of the objective, so the record alone would leave it
    // working towards a goal the reader just paused. The live child takes the same patch.
    if (state.activeTurn && state.turnSessionId === id) {
      window.hncode.turn.goal(id, { paused }).catch(() => { /* child gone */ });
    }
    state.goalPaused = paused;
    paintGoalLine();
    // RESUMING ASKS IT TO CONTINUE, the way /goal resume does in the terminal. Flipping the
    // flag alone only stops the pausing; nothing moves until the reader types.
    if (!paused) {
      const input = $('#prompt');
      if (input && !input.value.trim()) {
        input.value = t('goal.resumePrompt');
        await send();
      }
    }
  };
}
