// HNCode GUI renderer.
//
// The message list is built from two sources and they are kept strictly apart:
//   1. history — read from the session JSON when a session is opened
//   2. live — events from a running `hncode --output-format stream-json` child
// A turn appends to the LIVE list; when it ends, the history is re-read so the two never
// disagree about what was saved.

import { t, setLang, getLang } from './i18n.js';
// THE CLI's OWN MODULES, through a RESOLVER, not a hard-coded path.
//
// Two hard-coded paths have both failed in the field: `../../src/…` only resolves in a checkout,
// and `../node_modules/@hncode/hncode/src/…` only resolves when the installed package has the
// module — which is how the window loaded a WEEK-OLD snapshot that lacked a new file and died at
// import, taking every binding with it (the HTML and CSS still drew; nothing worked).
//
// `cli-module.js` answers the same question for all of them: the checkout's `src/` FIRST (what the
// developer is editing), then the VENDORED copy inside this package (what an installer ships).
// NUMBER AND TIME FORMATTING COMES FROM THE CLI's own module, so a token count cannot read
// two ways in the terminal and the window. The local copies this replaces disagreed with it:
// 999999 printed as "1000.0k", which is a unit that does not exist.
import { fmtTokens } from './cli-module.js?format';
// THE FINISHED-LIST RULE COMES FROM THE TERMINAL: a saved session whose todos are all done
// shows no panel, there or here — the same predicate, not two opinions about what "over" means.
import { todosAllComplete } from './cli-module.js?panels';
// THE STATUS SENTENCE IS THE TERMINAL'S, not a second spelling of it: the same function builds
// it for both front ends, so the figures, their order and the words around them cannot drift.
import { statusTallyText, setStatusLang } from './cli-module.js?status-line';
import { createCommandRunner, NATIVE_COMMANDS, KNOWN_COMMANDS } from './command-runner.js';
import { createSessionActions } from './session-actions.js';
import { createCapture } from './capture.js';
import { createMention } from './mention.js';
import { createQuestionDialog } from './questions.js';
import { wakeAsyncBlocks, renderMarkdown, setMarkdownLang } from './markdown.js';
import { findDirectives } from './cli-module.js?assistant-directives';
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

let lastPasteAt = 0;   // Date.now() of the last composer paste (the Enter-suppress window).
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
  modelOpenedFromSettings: false,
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
  // The reason a run gave for failing, kept from its `error` event until the `result` that ends
  // the turn. The two arrive in either order and the reason lives in only one of them.
  pendingError: null,
  // Whether this turn's CLI wrote anything to stderr. The exit handler adds "exited with code N" only when
  // it did not, because a reason already on screen needs no summary line under it.
  sawStderr: false,
  pinnedToBottom: true,
  _paintedSession: null,
  cfg: null,
  historyStart: 0,
  historyTotal: 0,
  loadingHistory: false,
  // Palette entries a plugin registered: name -> { name, description }. Kept so `applyCommand`
  // can dispatch one by name instead of typing it into the composer as a prompt.
  pluginCommands: new Map(),
  // PUSHED RUNTIME: which sessions are running right now, keyed by id, straight from the
  // process that owns the children. Every panel reads this one object, so none of them can
  // disagree with another about what is in flight.
  runtime: {},
  // Pasted images waiting for the next message. Bytes, not paths: see attachImage.
  attachments: [],
  // The background-task snapshot, published with every tool_result. Empty until a turn runs one;
  // the `@task:` mention list reads it.
  liveTasks: [],
  // Whether the rail is showing the ARCHIVED sessions instead of the live ones.
  railArchived: false,
  // WHICH TIME the rail sorts and shows: 'updated' (default) or 'created'. The meta line shows the
  // sort key's own stamp, so the order and the label can never disagree.
  railSortKey: localStorage.getItem('hncode.railSortKey') === 'created' ? 'created' : 'updated',
  // WHICH WORKSPACE GROUPS THE READER OPENED in the rail. The groups are disclosure cards, so the
  // set persists across rebuilds; the active session's group is always open regardless.
  workspaceOpen: new Set(),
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
  // THE SHARED STATUS SENTENCE KEEPS ITS OWN LANGUAGE. It lives in the CLI's module so both
  // front ends print the same words; without this it stayed in whatever language it was last
  // set to, and the row was English under a Chinese window.
  try { setStatusLang(lang); } catch { /* the module is optional to the window */ }
  document.documentElement.lang = lang;
  // A BUTTON'S ICON SURVIVES THE TRANSLATION. `textContent` replaces every child, so a button that carries an
  // SVG as well as a word lost its icon the first time a language was applied — the rail had seven icons in the
  // markup and none on screen. The label goes into the text node that is not the icon.
  document.querySelectorAll('[data-i18n]').forEach((n) => {
    const icon = n.querySelector('svg');
    if (!icon) { n.textContent = t(n.dataset.i18n); return; }
    // Keep the icon, drop every other child, then write the word.
    const keep = [icon];
    for (const c of [...n.childNodes]) if (!keep.includes(c)) c.remove();
    n.appendChild(document.createTextNode(t(n.dataset.i18n)));
  });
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
  // THE MARKDOWN RENDERER SPEAKS THE SAME LANGUAGE. Its code block's copy button is built while
  // the transcript is drawn, so it needs the lookup before that rebuild, not after.
  setMarkdownLang((key, fallback) => t(key) || fallback);
  renderMessages();
  renderModelChip();
  // THE SLASH COMMANDS ARE FETCHED, NOT TRANSLATED HERE. Each description is resolved in the main
  // process from the CLI's own `cmd.*` table, so a switch has to ask for the list again — the copy
  // this window holds was built under the previous language.
  window.hncode.commands.list()
    .then((list) => { state.commands = list; updateCommandPanel(); })
    .catch(() => { /* the next `/` will ask again */ });
  // THE GREETING IS A MESSAGE TOO. It is drawn once when the new-session pane comes up, so a
  // language switch left one line of the interface in the previous language — the most prominent
  // one, in the middle of an otherwise translated window.
  if ($('#newPane') && !$('#newPane').hidden) typeGreeting();
  // THE TOOLBAR TOOLTIPS ARE SENTENCES TOO, and their text depends on which control is on — so they are
  // rewritten here rather than left in whichever language they were first painted in.
  paintSortToggle();
  paintArchiveToggle();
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

/**
 * Point the whole interface at a font family.
 *
 * `--font` is what every rule in style.css already reads, so overwriting it on the root element
 * restyles the window in one assignment — there is no second place to keep in step.
 *
 * The value is a CSS font-family LIST and is used as written, which is what makes "Noto Sans SC,
 * sans-serif" work; it is NOT escaped or quoted here, because an author writing a list expects the
 * fallbacks they typed. An empty value removes the override, so the built-in stack comes back
 * without a restart.
 */
function applyUiFont(family) {
  const value = String(family || '').trim();
  state.uiFont = value;
  const root = document.documentElement;
  if (value) {
    root.style.setProperty('--font', value);
    // AND THE MONOSPACE SLOT. Tool names, command rows, model ids and paths read from `--mono`,
    // so leaving it alone kept half the window in the built-in face.
    root.style.setProperty('--mono', `${value}, 'Cascadia Mono', Consolas, monospace`);
  } else {
    root.style.removeProperty('--font');
    root.style.removeProperty('--mono');
  }
  const input = $('#uiFontInput');
  if (input && input.value !== value) input.value = value;
}

// ---- helpers -----------------------------------------------------------------

function relativeTime(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s === 0) return t('time.now');
  if (s < 60) return t('time.secondsAgo', { n: s });
  if (s < 3600) return t('time.minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('time.hoursAgo', { n: Math.floor(s / 3600) });
  return t('time.daysAgo', { n: Math.floor(s / 86400) });
}

/**
 * The LONG form, for the expanded detail block. The compact form above is built to fit one meta
 * line ("3m"); the codex detail spells it out ("3 minutes ago"), because the block has room and
 * the reader who expanded a row is reading, not scanning.
 */
function relativeTimeLong(ts) {
  if (!ts) return '-';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s === 0) return t('time.now');
  const unit = (n, key) => t(key, { n }).split('{n}').join(n);
  if (s < 60) return unit(s, 'time.second');
  const m = Math.floor(s / 60);
  if (m < 60) return unit(m, 'time.minute');
  const h = Math.floor(m / 60);
  if (h < 24) return unit(h, 'time.hour');
  return unit(Math.floor(h / 24), 'time.day');
}

/** The absolute stamp, for the expanded detail. Local time, full precision. */
function formatTimestamp(ts) {
  const d = new Date(Number(ts) || 0);
  if (!d.getTime()) return '-';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The verb a tool is shown under. A name not in here is displayed as itself. */
/**
 * A shape per tool, so a column of cards can be scanned without reading.
 *
 * ONE SET: every path is drawn on the same 14-unit grid with the same 1.3 stroke and round caps, because a set
 * that mixes weights reads as several sets stacked on a column. The paths are deliberately simple — an icon on a
 * 34px row has about fourteen pixels to say one thing, and a detailed drawing says nothing at that size.
 *
 * A TOOL WITH NO ENTRY GETS THE WRENCH. It is the honest answer: something ran, and the reader is about to read
 * the name beside it anyway.
 */
const TOOL_ICON = {
  // A pen: something is being changed in place.
  Edit: 'M9.2 2.2l2.6 2.6L4.6 12H2v-2.6zM8 3.4l2.6 2.6',
  // A page with a plus: something new is being written.
  Write: 'M3 1.8h5l3 3v7.4H3zM8 1.8v3h3M7 7.4v3M5.5 8.9h3',
  // A page with lines on it: something is being read. (The eye that used to be here read as a face at 14px.)
  Read: 'M3 1.8h6.4l1.6 1.6v8.8H3zM9.4 1.8v1.6H11M4.8 5.6h4.4M4.8 7.6h4.4M4.8 9.6h2.8',
  // A prompt: something is being run.
  Bash: 'M2 2.4h10v9.2H2zM4.2 5.4l1.8 1.6-1.8 1.6M7.4 8.8h2.6',
  Shell: 'M2 2.4h10v9.2H2zM4.2 5.4l1.8 1.6-1.8 1.6M7.4 8.8h2.6',
  // A lens: something is being looked for.
  Grep: 'M6 2.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6zM8.9 8.9l3 3',
  Glob: 'M6 2.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6zM8.9 8.9l3 3',
  // One figure: another agent is doing the work.
  Agent: 'M7 6.8a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM2.6 12c0-2.4 2-4 4.4-4s4.4 1.6 4.4 4',
  // Two figures: several of them are.
  AgentSwarm: 'M5.2 6.6a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8zM1.6 11.6c0-2 1.6-3.4 3.6-3.4s3.6 1.4 3.6 3.4M9.4 6.4a1.7 1.7 0 1 0 0-3.4M10 8.4c1.4.3 2.4 1.5 2.4 3.2',
  AgentMessage: 'M2.2 2.6h9.6v6.4H6.4L3.6 11.4V9H2.2z',
  // A checked list: a plan is being kept.
  TodoList: 'M2.4 3.6l1.2 1.2 2-2.2M2.4 8l1.2 1.2 2-2.2M8 3.6h3.6M8 8.4h3.6M2.4 12h9.2',
  // A globe: the web.
  WebSearch: 'M7 1.8a5.2 5.2 0 1 0 0 10.4A5.2 5.2 0 0 0 7 1.8zM1.8 7h10.4M7 1.8c1.4 1.4 2 3.2 2 5.2s-.6 3.8-2 5.2c-1.4-1.4-2-3.2-2-5.2s.6-3.8 2-5.2z',
  // A link: a page is being fetched.
  FetchURL: 'M5.8 8.2a2.4 2.4 0 0 0 3.4 0l2-2a2.4 2.4 0 0 0-3.4-3.4l-.8.8M8.2 5.8a2.4 2.4 0 0 0-3.4 0l-2 2a2.4 2.4 0 0 0 3.4 3.4l.8-.8',
  // A ring: the window is being measured.
  Context: 'M7 2a5 5 0 1 0 0 10A5 5 0 0 0 7 2zM7 4.6v2.6l1.8 1.2',
  // A picture: a file that is not text.
  ReadMediaFile: 'M1.8 3h10.4v8H1.8zM1.8 9l3-3 2.6 2.6 1.6-1.6 3.2 3.2M9.6 5.6a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8z',
  // A frame with a spark: a picture is being made.
  GenerateImage: 'M1.8 3h10.4v8H1.8zM7 4.6l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  // A triangle: something went wrong.
  stderr: 'M7 2.2l5.4 9.4H1.6zM7 5.6v2.8M7 10v.1',
};
const TOOL_ICON_FALLBACK = 'M9.6 2.4a2.6 2.6 0 0 0-3.2 3.2L2.4 9.6 4.4 11.6l4-4a2.6 2.6 0 0 0 3.2-3.2L9.8 6.2 7.8 4.2z';

/** One tool's icon, as an SVG element. */
function toolIcon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'tool-ico');
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.3');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', TOOL_ICON[name] || TOOL_ICON_FALLBACK);
  svg.appendChild(path);
  return svg;
}

const TOOL_VERB = {
  Edit: 'tool.edit', Write: 'tool.write', Read: 'tool.read',
  Bash: 'tool.bash', Shell: 'tool.bash', Grep: 'tool.grep', Glob: 'tool.grep',
  Agent: 'tool.agent', AgentSwarm: 'tool.swarm', AgentMessage: 'tool.agent',
  TodoList: 'tool.todo', WebSearch: 'tool.search', FetchURL: 'tool.fetch', Context: 'tool.context',
  ReadMediaFile: 'tool.readMedia',
  GenerateImage: 'tool.generateImage',
  stderr: 'tool.stderr',
};

/** A tool name to a short verb and the file/short argument it touched. */
function toolLabel(name, args) {
  // AN UNRECOGNISED TOOL SAYS ITS OWN NAME. The fallback used to be a generic "tool" for everything not in the
  // table, so a plugin's or an MCP server's call read as "tool <argument>" — the reader could not tell which
  // tool ran, and the argument alone names nothing. The name is what identifies the call.
  const known = Object.prototype.hasOwnProperty.call(TOOL_VERB, name);
  const verb = known ? t(TOOL_VERB[name]) : String(name || t('tool.other'));
  let target = '';
  if (args && typeof args === 'object') {
    target = args.path || args.file_path || args.command || args.pattern || args.url || args.query || '';
  }
  return { verb, target: String(target).slice(0, 90) };
}

/**
 * Whatever complete string values a half-written JSON object already holds.
 *
 * Arguments stream in pieces: `{"path":"src/a.js","content":"…` is not parseable, but the path is finished
 * and names the file the model is about to write. A card that waits for the closing brace says nothing for
 * the whole time the content is being written, which is exactly when the reader wants to know what it is.
 *
 * A value is kept only when its closing quote has arrived, so a path is never shown half-typed.
 */
function salvageArgs(json) {
  const out = {};
  const text = String(json || '');
  const re = /"([^"\\]{1,40})"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const key = m[1];
    let value = m[2];
    try { value = JSON.parse(`"${value}"`); } catch { /* keep the raw escape */ }
    // THE LAST ONE MAY BE THE VALUE STILL BEING WRITTEN; a complete one ends before the end of the text.
    out[key] = value;
  }
  return out;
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

/**
 * The git branch a session ran on, as a display label.
 *
 * CACHED PER WORKSPACE with a short TTL: a probe is a subprocess, and forty sessions in one repo
 * must not spawn forty `git rev-parse` runs. The cache lives across rebuilds because the rail
 * rebuilds often and the branch rarely changes mid-window. Empty is cached too — a folder without
 * git must not retry on every rebuild.
 */
const branchCache = new Map();   // workspace -> { branch, stats, at }
const BRANCH_TTL_MS = 60_000;

/**
 * The git summary for one workspace: branch name plus +N/-N against the default branch.
 *
 * THE DIFF STAT IS THE CODEX branch_summary.rs GitBranchDiffStats: merge-base HEAD against a
 * verified default-branch ref, then `diff --numstat` over that range. Committed changes only —
 * the dirty worktree is the thing being worked on right now, not a fact about the branch, and
 * codex ignores it for the same reason. All probes best-effort: no git, no default branch, or
 * a failed command answers an empty summary and the row simply shows less.
 */
const statsCache = new Map();    // workspace -> { add, del } | null (probe failed / not git)
const STATS_TTL_MS = 120_000;    // stats change rarely; double the branch TTL

function gitStats(ws) {
  if (!ws) return;
  const hit = statsCache.get(ws);
  if (hit && Date.now() - hit.at < STATS_TTL_MS) return;
  statsCache.set(ws, { at: Date.now(), value: null });
  window.hncode.git.branchStats(ws).then((s) => {
    const value = (s && Number.isFinite(s.add)) ? { add: s.add, del: s.del } : null;
    statsCache.set(ws, { at: Date.now(), value });
    if (!value) return;
    // REPAINT THE ROWS that carry this workspace, like the branch patch does.
    for (const row of document.querySelectorAll(`.session[data-branch-pending="${CSS.escape(ws)}"], .session[data-stats-pending="${CSS.escape(ws)}"]`)) {
      paintStats(row, value);
      row.removeAttribute('data-stats-pending');
    }
  }).catch(() => { /* best-effort stays absent */ });
}

/** Put (or update) the +N/-N span on one row's meta line. Two coloured children — one per count. */
function paintStats(row, value) {
  const meta = row.querySelector('.session-meta');
  if (!meta) return;
  let span = meta.querySelector('.session-meta-stats');
  if (!span) {
    span = document.createElement('span');
    span.className = 'session-meta-stats';
    // AFTER the branch, the codex footer order: date, folder, branch, changes.
    const branch = meta.querySelector('.session-meta-branch');
    meta.insertBefore(span, branch ? branch.nextSibling : null);
  }
  span.replaceChildren(
    el('span', 'st-add', `+${value.add}`),
    document.createTextNode(' '),
    el('span', 'st-del', `-${value.del}`),
  );
}

function sessionBranch(s) {
  const ws = String((s && s.workspace) || '');
  if (!ws) return '';
  gitStats(ws);
  const hit = branchCache.get(ws);
  if (hit && Date.now() - hit.at < BRANCH_TTL_MS) return hit.branch;
  // ASYNC MARKER: the branch is requested here and painted when it lands. The row carries its
  // workspace so the patch finds the right one after a rebuild.
  branchCache.set(ws, { branch: '', at: Date.now() });
  window.hncode.git.branch(ws).then((b) => {
    const cached = branchCache.get(ws) || {};
    branchCache.set(ws, { branch: String(b || ''), at: Date.now() });
    if (String(b || '') && cached.branch !== b) {
      for (const row of document.querySelectorAll(`.session[data-branch-pending="${CSS.escape(ws)}"]`)) {
        const meta = row.querySelector('.session-meta');
        if (meta && !meta.querySelector('.session-meta-branch')) {
          const elb = document.createElement('span');
          elb.className = 'session-meta-branch';
          elb.textContent = String(b);
          meta.appendChild(elb);
        }
        row.removeAttribute('data-branch-pending');
      }
      // The stats patch only repaints rows marked pending; this branch patch may be the one
      // that first finds rows, so carry the stats in with it if they are already known.
      const st = statsCache.get(ws);
      if (st && st.value) for (const row of document.querySelectorAll(`.session[data-branch-pending="${CSS.escape(ws)}"]`)) paintStats(row, st.value);
    }
  }).catch(() => { /* no git: nothing shown, cached as empty */ });
  return '';
}

/**
 * The recent transcript, drawn inline under an expanded row.
 *
 * LOADED FROM THE SERVER, not from this window's memory: the rail lists sessions that are not
 * open, and their transcript lives on disk. The read is the same one opening a session does, but
 * only the reader's own prompts are kept — a preview of system rows or harness text is noise.
 */
/** The codex expanded_detail_line: a dim "Label:" and the value on one row. */
function detailLine(label, value) {
  const row = el('div', 'session-detail-line');
  row.appendChild(el('span', 'session-detail-label', label));
  row.appendChild(el('span', 'session-detail-value', value));
  return row;
}

async function loadTranscriptPreview(s, box) {
  box.appendChild(el('div', 'session-transcript-loading', t('sessions.previewLoading')));
  try {
    const full = await window.hncode.sessions.read(s.id);
    box.textContent = '';
    // THE EXPANDED DETAIL BLOCK comes first, the codex expanded_session_details: full-precision
    // times, the workspace, the branch. The compact meta row above truncates for one line; the
    // reader who expanded a row wants the real values.
    const detail = el('div', 'session-detail');
    detail.appendChild(detailLine(t('sessions.detailCreated'), formatTimestamp(s.createdAt)));
    detail.appendChild(detailLine(t('sessions.detailUpdated'),
      `${formatTimestamp(s.updatedAt)} · ${relativeTimeLong(s.updatedAt)}`));
    detail.appendChild(detailLine(t('sessions.detailDirectory'), String(s.workspace || '') || '-'));
    detail.appendChild(detailLine(t('sessions.detailBranch'), sessionBranch(s) || '-'));
    box.appendChild(detail);
    // THE CONVERSATION PREVIEW, the codex render_conversation_preview_lines shape: the newest
    // few lines of the DIALOGUE, whoever said them — user and assistant alternate, because the
    // question AND the answer are both what the reader skims to recognise the conversation.
    // The old preview kept only user prompts, which answered "what did I ask" but not "what
    // did it do about it" — two conversations can share the questions.
    const msgs = (full && Array.isArray(full.messages)) ? full.messages : [];
    const lines = [];
    for (let i = msgs.length - 1; i >= 0 && lines.length < 6; i--) {
      const m = msgs[i];
      if (!m) continue;
      const raw = String((m.content ?? m.text) || '').replace(/\s+/g, ' ').trim();
      if (!raw) continue;
      if (m.role === 'user') {
        if (/<system-reminder>/.test(raw.slice(0, 80)) || raw.startsWith('[hncode]')) continue;
        lines.push({ who: 'user', text: raw });
      } else if (m.role === 'assistant' && raw) {
        lines.push({ who: 'assistant', text: raw });
      }
    }
    if (!lines.length) {
      box.appendChild(el('div', 'session-transcript-empty', t('sessions.previewEmpty')));
      return;
    }
    lines.reverse();
    for (const l of lines) {
      const line = el('div', 'session-transcript-line');
      // THE SPEAKER IS A QUIET WORD before the text, the codex conversation_content_line form:
      // the reader separates "me" from "it" by a label, not by guessing the voice.
      line.appendChild(el('span', 'st-' + l.who, l.who === 'user' ? t('chat.you') : t('chat.ai')));
      line.appendChild(document.createTextNode(
        l.text.length > 110 ? l.text.slice(0, 107) + '…' : l.text));
      box.appendChild(line);
    }
  } catch {
    box.textContent = '';
    box.appendChild(el('div', 'session-transcript-empty', t('sessions.previewFailed')));
  }
}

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
  // META, THE CODEX FOOTER SHAPE (render_footer_lines): the sort key's own time, then the branch.
  // The FOLDER IS GONE FROM THE ROW — the group heading above the block already names it, and
  // repeating the path on every row was a column of the same word. Always drawn, even when the
  // branch is absent: a row with no branch says "无分支"/"no branch", because a MISSING line and
  // an EMPTY value look identical after a rebuild. One line, the codex footer always draws one.
  const branch = sessionBranch(s);
  if (!branch && s.workspace) row.dataset.branchPending = s.workspace;
  const knownStats = (() => { const w = String(s.workspace || ''); const h = statsCache.get(w); return (h && h.value) ? h.value : null; })();
  const meta = el('div', 'session-meta');
  meta.appendChild(el('span', 'session-meta-time',
    state.railSortKey === 'created'
      ? relativeTime(s.createdAt)
      : relativeTime(s.updatedAt)));
  meta.appendChild(el('span', 'session-meta-branch', branch || t('sessions.noBranch')));
  if (knownStats) paintStats(row, knownStats);
  else if (s.workspace) row.dataset.statsPending = s.workspace;
  row.appendChild(meta);
  // EXPANDED: the recent transcript inline, where the codex picker puts it. Loaded lazily on the
  // first expansion and cached on the row's data, so re-expanding costs nothing and a collapsed
  // session costs no read at all.
  const preview = el('div', 'session-transcript');
  preview.hidden = true;
  row.appendChild(preview);
  // A CHEVRON TO EXPAND BY, outside the click-to-open. The row body opens the conversation; the
  // chevron is the disclosure, and stopping the click there is what keeps the two apart.
  //
  // ONE ROW AT A TIME, the codex `expanded_thread_id` rule: opening a row closes whatever else
  // was open. The rail is a column — a reader comparing two transcripts wants them adjacent, not
  // forty rows apart with the first one's details scrolled off the top.
  //
  // THE MARK IS ALWAYS ›, rotated by CSS when open. Swapping the character AND rotating was a
  // double transform — the open glyph rotated 90° pointed sideways, which read as a 180° turn.
  const chevron = el('button', 'session-expand', '\u203A');
  chevron.type = 'button';
  chevron.title = t('sessions.expand');
  chevron.setAttribute('aria-expanded', 'false');
  const setOpen = (open) => {
    preview.hidden = !open;
    row.classList.toggle('expanded', open);
    chevron.textContent = '\u203A';
    chevron.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && !preview.dataset.loaded) {
      preview.dataset.loaded = '1';
      loadTranscriptPreview(s, preview);
    }
  };
  chevron.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = preview.hidden;
    if (open) {
      for (const other of document.querySelectorAll('#sessionList .session.expanded')) {
        if (other !== row) other.dispatchEvent(new CustomEvent('session:collapse'));
      }
    }
    setOpen(open);
  });
  row.addEventListener('session:collapse', () => setOpen(false));
  row.appendChild(chevron);
  row.addEventListener('click', () => { openSession(s.id).catch((e) => showContextNotice(t('error.openFailed', { msg: (e && e.message) || e }))); });
  // EACH ROW IS A STOP IN THE TAB ORDER, so the rail can be walked from the keyboard. Without it
  // the only way through forty conversations was the pointer, and the rail is the window's one
  // navigational list.
  row.tabIndex = 0;
  row.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      e.preventDefault();
      rowNavKey(e, row);
      return;
    }
    // CTRL+A ARCHIVES THE FOCUSED ROW, the codex picker's inline archive. In the archived view the
    // same chord RESTORES — one key, whichever half of the store the rail is reading.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopPropagation();
      archiveSessionInline(s, row);
      return;
    }
    // CTRL+T OPENS THE WHOLE TRANSCRIPT in the panel sheet — the codex open_selected_transcript.
    // The inline preview caps at five prompts; this is the reader's "show me everything this
    // conversation said, without opening it as the active session".
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
      e.preventDefault();
      e.stopPropagation();
      openSessionTranscript(s);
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

/** Arrow-key navigation shared by both row shapes (dense and comfortable). */
function rowNavKey(e, row) {
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
  if (!step) return false;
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
  return true;
}

/**
 * Archive (or restore) WITHOUT leaving the rail — the codex picker's inline archive.
 *
 * THE ROW LEAVES IMMEDIATELY, like the codex handle_archive_result: the list shrinks at once and
 * the selection moves to where the row was, instead of waiting for the store read that follows.
 * The refresh that comes after is a CORRECTION, not the feedback — the reader saw the effect in
 * the same frame they pressed the key.
 */
async function archiveSessionInline(s, row) {
  const want = !s.archived;
  const rows = [...document.querySelectorAll('#sessionList .session')];
  const at = rows.indexOf(row);
  try {
    await window.hncode.sessions.setArchived(s.id, want);
  } catch (e) {
    showContextNotice(t('sessions.archiveFailed', { msg: (e && e.message) || e }));
    return;
  }
  showContextNotice(want ? t('sessions.archived') : t('sessions.restored'));
  // TOMBSTONE: block the row from re-appearing until the store settles, the codex seen-key rule.
  archiveTombstones.set(s.id, Date.now());
  row.remove();
  state.sessions = (state.sessions || []).filter((x) => x.id !== s.id);
  renderSessions(true);
  // PUT THE FOCUS BACK where the reader was, so a second Ctrl+A walks down the list the way the
  // terminal's does rather than dropping focus to the body.
  const grown = [...document.querySelectorAll('#sessionList .session')];
  const target = grown[Math.min(at, grown.length - 1)];
  if (target) target.focus();
  refreshSessions();
  // THE TOMBSTONE EXPIRES. Once the refresh above has run, the store is authoritative again.
  setTimeout(() => archiveTombstones.delete(s.id), 3000);
}

// Session ids just archived/restored inline, with the time they were pressed. Blocks an in-flight
// store read from putting the row straight back before the store has caught up.
const archiveTombstones = new Map();

/**
 * The WHOLE transcript in the panel sheet — the codex Ctrl+T open_selected_transcript.
 *
 * NOT the active session. Opening one rewired the window to it; this is a read-only look at a
 * conversation the reader is deciding about. The rows are the same ones openSession builds, drawn
 * as plain lines in the panel, so the panel answers "what is in here" without costing a switch.
 */
async function openSessionTranscript(s) {
  showPanel(s.title || t('sessions.untitled'), [t('sessions.previewLoading')]);
  try {
    const full = await window.hncode.sessions.read(s.id);
    const msgs = (full && Array.isArray(full.messages)) ? full.messages : [];
    const lines = [];
    for (const m of msgs) {
      const text = String((m && (m.content ?? m.text)) || '').trim();
      if (!text) continue;
      // HARNESS ROWS ARE NOISE in a skim: system reminders and hncode's own markers say nothing a
      // reader is choosing between sessions to learn.
      if (/<system-reminder>/.test(text.slice(0, 80)) || text.startsWith('[hncode]')) continue;
      // PLAIN PREFIXES, no decorative glyphs: the speaker is a WORD, not a symbol a reader has to
      // learn. "you:" and "ai:" are self-explaining; a triangle and a bullet are not.
      const who = m.role === 'user' ? 'you:'
        : m.role === 'assistant' ? 'ai: '
        : 'sys: ';
      for (const ln of text.replace(/\r\n/g, '\n').split('\n')) {
        lines.push(who === 'sys: ' ? `   ${who}${ln}` : `${who} ${ln}`);
      }
      lines.push('');
    }
    showPanel(s.title || t('sessions.untitled'),
      lines.length ? lines : [t('sessions.previewEmpty')]);
  } catch (e) {
    showPanel(s.title || t('sessions.untitled'),
      [t('sessions.previewFailed') + ((e && e.message) ? ` — ${e.message}` : '')]);
  }
}

/**
 * Put text on the clipboard.
 *
 * THROUGH THE MAIN PROCESS, NOT `navigator.clipboard`. The DOM clipboard refuses to work unless
 * the document has focus, and it says so by throwing — which the buttons turned into a quiet
 * exclamation mark, so a copy button that had failed looked exactly like one that had not been
 * pressed. Electron's own clipboard has no such requirement, and it is the same clipboard the
 * terminal writes to.
 *
 * Returns whether it worked, so a caller can say so instead of pretending.
 */
async function copyToClipboard(text) {
  const value = String(text == null ? '' : text);
  if (!value) return false;
  try {
    if (window.hncode.clipboard && window.hncode.clipboard.write) {
      return !!(await window.hncode.clipboard.write(value));
    }
  } catch { /* fall through to the DOM API */ }
  try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
}

/**
 * Copy a reply as RICH TEXT: the markdown AND its HTML rendering, together.
 *
 * THE HTML COMES FROM THE RENDERED BUBBLE, not from a second parser. The message's DOM is already
 * the truth about what this reply looks like — tables, code blocks, links — so serialising it is
 * both cheaper and guaranteed to agree with what the reader sees. Images and icons are stripped:
 * a paste that fetches remote pictures is not a gift, and a local diagram belongs to the session
 * it was drawn in.
 */
async function copyReplyRich(text, node) {
  const value = String(text == null ? '' : text);
  if (!value) return false;
  let html = '';
  try {
    if (node) {
      const clone = node.cloneNode(true);
      clone.querySelectorAll('img, svg, .caret').forEach((n) => n.remove());
      html = clone.innerHTML || '';
    }
  } catch { /* a plain-text copy is the fallback below */ }
  try {
    if (html && window.hncode.clipboard && window.hncode.clipboard.writeHtml) {
      return !!(await window.hncode.clipboard.writeHtml(value, html));
    }
  } catch { /* fall through to plain text */ }
  return copyToClipboard(value);
}

/** Read the clipboard, the same way. */
async function readFromClipboard() {
  try {
    if (window.hncode.clipboard && window.hncode.clipboard.read) {
      return String(await window.hncode.clipboard.read() || '');
    }
  } catch { /* fall through to the DOM API */ }
  try { return String(await navigator.clipboard.readText() || ''); } catch { return ''; }
}

/**
 * A text context menu: copy, cut, paste, select all.
 *
 * WHY THIS EXISTS AT ALL. Electron draws no menu of its own unless the application builds one, so
 * right-clicking a reply in this window did nothing — no copy, no select-all. In a terminal that
 * gesture belongs to the emulator; in a window it is the application's job and nobody had done it.
 * The actions go through the DOM so they work on a SELECTION in the transcript and inside a field,
 * which are the two places a person right-clicks.
 */
function openTextMenu(e) {
  document.querySelectorAll('.ctx-menu').forEach((n) => n.remove());
  const target = e.target;
  const field = target && target.closest ? target.closest('input, textarea') : null;
  const selection = String(window.getSelection ? window.getSelection().toString() : '');
  const menu = el('div', 'ctx-menu');

  const item = (label, fn, enabled = true) => {
    const b = el('button', 'ctx-item', label);
    b.type = 'button';
    b.disabled = !enabled;
    if (enabled) b.addEventListener('click', async () => { menu.remove(); await fn(); });
    else b.classList.add('off');
    menu.appendChild(b);
  };

  // A field's own selection is what copy/cut act on there; in the transcript it is the text
  // selection. Reading both means the same menu is right in either place.
  const fieldSel = field && field.selectionStart !== field.selectionEnd
    ? String(field.value || '').slice(field.selectionStart, field.selectionEnd) : '';
  const copyText = fieldSel || selection;

  item(t('ctx.copy'), async () => {
    await copyToClipboard(copyText);
  }, !!copyText);

  if (field) {
    item(t('ctx.cut'), async () => {
      await copyToClipboard(fieldSel);
      // `setRangeText` replaces only the selected range. Assigning `.value` would drop the caret
      // to the end and discard the undo stack, which is not what a cut does.
      if (fieldSel) {
        field.setRangeText('', field.selectionStart, field.selectionEnd, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, !!fieldSel);
    item(t('ctx.paste'), async () => {
      const text = await readFromClipboard();
      if (!text) return;
      field.setRangeText(text, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
    }, true);
  }

  item(t('ctx.selectAll'), async () => {
    if (field) { field.focus(); field.select(); return; }
    const scope = (target && target.closest && target.closest('.msg-text')) || document.body;
    const range = document.createRange();
    range.selectNodeContents(scope);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }, true);

  // POSITION BEFORE INSERTION, so the entrance animation has a settled box to animate in. Measuring
  // after the append meant the first frame was forced at the default 0,0 and then jumped, which is
  // what made the menu appear instead of unfurl. Off-DOM measurement needs the element attached, so
  // it goes on at the pointer and is corrected in the same frame, before paint.
  menu.style.left = e.clientX + 'px';
  menu.style.top = e.clientY + 'px';
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  // KEEP IT ON SCREEN: at the pointer's right edge it would be clipped, and that is the same
  // problem at the bottom.
  menu.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - r.height - 8)) + 'px';

  const close = (ev) => {
    if (ev && ev.type === 'keydown' && ev.key !== 'Escape') return;
    if (ev && ev.type === 'pointerdown' && menu.contains(ev.target)) return;
    menu.remove();
    document.removeEventListener('pointerdown', close, true);
    document.removeEventListener('keydown', close, true);
  };
  // Deferred by a tick: the pointerdown that OPENED this menu would otherwise close it at once.
  setTimeout(() => {
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', close, true);
  }, 0);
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
    // ARCHIVE OR RESTORE, BY CURRENT STATE. The rail shows un-archived sessions by default, so a
    // row in it offers Archive; an archived row (reached by reopening one by id) offers Restore.
    [s.archived ? t('sessions.unarchive') : t('sessions.archive'), async () => {
      // AN ARCHIVED SESSION IS KEPT, not deleted. It stays in the store with a flag and leaves the
      // rail; restoring puts it back. A conversation that has served its purpose is not worth
      // deleting — the cost block above answers "what did I spend on it", and the file is the record.
      const want = !s.archived;
      await window.hncode.sessions.setArchived(s.id, want);
      showContextNotice(want ? t('sessions.archived') : t('sessions.restored'));
      if (want && state.currentId === s.id) showNewPane(true);
      refreshSessions();
    }],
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
      if (await copyToClipboard(String(s.id))) {
        showContextNotice(t('sessions.copied', { what: s.id }));
      } else {
        showContextNotice(t('sessions.copyFailed'));
      }
    }],
    [t('sessions.copyPath'), async () => {
      if (!s.workspace) return;
      if (await copyToClipboard(String(s.workspace))) {
        showContextNotice(t('sessions.copied', { what: s.workspace }));
      } else {
        showContextNotice(t('sessions.copyFailed'));
      }
    }],
    // THE TRANSCRIPT, WITHOUT OPENING. The same read-only look the row's Ctrl+T gives; a menu entry
    // is the discoverable half of that key, which is how a reader learns it exists.
    [t('sessions.viewTranscript'), async () => {
      openSessionTranscript(s);
    }],
    // REVEAL IN FILE EXPLORER, for a reader who wants the workspace's own tools — the terminal's
    // session picker cannot offer it, and an app that knows the folder can.
    ...(s.workspace ? [[t('sessions.reveal'), async () => {
      try { await window.hncode.shell.reveal(String(s.workspace)); }
      catch (e) { showContextNotice(t('sessions.copyFailed')); }
    }]] : []),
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
      // A SHARED CONVERSATION ENDS WHEN ITS SESSION DOES. The peers are still connected to a
      // conversation that no longer exists — reading a transcript that can never grow, sending into
      // a queue nobody will answer. Stopping the share destroys their sockets, and the `collab:closed`
      // event tells each one the room is gone.
      if (shareState && s.id === shareState.sessionId) {
        await window.hncode.collab.stopSharing().catch(() => { /* the server is gone, which also ends it */ });
        shareState = null;
        paintCollabPanel();
      }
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
        $('#approvalDock').hidden = true;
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
    }, 'danger'],
  ];
  for (const [label, fn, flag] of items) {
    const item = el('button', 'ctx-item', label);
    item.type = 'button';
    // DANGER IS DECLARED BY THE ROW, not inferred from its position. `:last-child` was right while
    // this was the only menu; a second menu reused the class and its last row came out in the
    // error colour, which for "Select all" said the wrong thing entirely.
    if (flag === 'danger') item.classList.add('danger');
    item.addEventListener('click', () => { menu.remove(); void fn(); });
    menu.appendChild(item);
  }
  // WHAT THIS CONVERSATION COST, at the top of its own menu. The rail row has one line and cannot
  // hold it, and opening the conversation to find out means losing the one you were reading. Read
  // from the record rather than the list projection: the list is metadata only by design.
  menu.insertBefore(sessionContextBlock(s), menu.firstChild);
  // ON SCREEN, MEASURED RATHER THAN GUESSED. The menu carries a cost block plus six actions, and the
  // fixed insets it used (120px tall, 180px wide) were smaller than the thing being placed — so a menu
  // opened near the bottom or the right edge of the window came out cut off, its last actions outside
  // the viewport. The node is measured AFTER it is in the DOM but before the reader sees a wrong place,
  // and each axis clamps against the real height.
  menu.style.visibility = 'hidden';
  document.body.appendChild(menu);
  const mw = menu.offsetWidth || 180;
  const mh = menu.offsetHeight || 240;
  menu.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - mw - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - mh - 4)) + 'px';
  menu.style.visibility = '';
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
  // THE LIST IS EVERYTHING; the workspace GROUPS are the structure. A search still narrows,
  // but there is no folder filter above it anymore — the group headings are the navigation.
  const base = state.sessions;
  const q = ($('#searchInput').value || '').trim().toLowerCase();
  if (!q) return base;
  // THE CODEX FIELD SET: title, preview, workspace — and the id and git branch, which are what a
  // reader actually has when they have lost a session ("it was on main", or a fragment of the id
  // from a share link). The branch is the CACHED one, never a fresh probe: search must stay free.
  return base.filter((s) => {
    if (String(s.title).toLowerCase().includes(q)) return true;
    if (String(s.preview).toLowerCase().includes(q)) return true;
    if (String(s.workspace).toLowerCase().includes(q)) return true;
    if (String(s.id || '').toLowerCase().includes(q)) return true;
    const hit = branchCache.get(String(s.workspace || ''));
    if (hit && hit.branch && hit.branch.toLowerCase().includes(q)) return true;
    return false;
  });
}

function renderSessions(reset = true) {
  const list = $('#sessionList');
  const shown = filteredSessions();
  if (reset) {
    list.textContent = '';
    state.sessionShown = 0;
  }

  // THE JOINED CONVERSATION SITS ABOVE THIS MACHINE'S OWN. Its record lives on the peer and never appears in
  // `sessions:list`, so nothing else would draw it — and a session the rail does not show is one the reader
  // cannot return to after opening something else.
  //
  // EVERY REBUILD, not only a reset. A reset rebuild clears the list and a non-reset pass appends under
  // whatever is already there, so the row survived both — until a reset was followed by code that
  // REPLACED the list's children (the workspace groups below do exactly that), and the row that was drawn
  // first was thrown away with the rest. Drawing it again here costs one check and keeps the conversation
  // a click away; drawing it twice in one pass does not happen, because both call sites guard on the
  // same `reset` flag this branch runs under once.
  const showJoined = !!collab && !String($('#searchInput')?.value || '').trim();
  if (showJoined && !list.querySelector('.collab-row')) paintJoinedRow(list);

  if (!shown.length) {
    list.textContent = '';
    // The empty state still keeps the joined row: it is not one of this machine's sessions, so "no sessions"
    // is true of the list below it and false of the conversation the reader is in.
    if (showJoined) paintJoinedRow(list);
    const empty = el('div', 'rail-empty');
    const q = ($('#searchInput').value || '').trim();
    empty.appendChild(el('strong', '', q ? t('sessions.noMatch') : t('sessions.empty')));
    if (!q) empty.appendChild(el('span', '', t('sessions.emptyHint')));
    list.appendChild(empty);
    return;
  }

  // WORKSPACE GROUPS, as disclosure CARDS: one card per workspace — path, count, a chevron —
  // DEFAULT COLLAPSED, and clicking it reveals that folder's sessions. The card is a row like a
  // session row: same height, same hover, same click. "Which project" is answered by browsing:
  // you see the folders, you open the one you want.
  //
  // ALWAYS OPEN: the workspace whose session is currently on screen, so the reader never lands
  // in a rail where the conversation they are in is hidden behind a fold. The open set persists
  // across rebuilds, keyed by the workspace path.
  const keyField = state.railSortKey === 'created' ? 'createdAt' : 'updatedAt';
  const arranged = shown.slice().sort((a, b) =>
    (Number(b[keyField]) || 0) - (Number(a[keyField]) || 0));
  const groups = [];
  const byKey = new Map();
  for (const s of arranged) {
    const key = String(s.workspace || '') || '\u0000none';
    let g = byKey.get(key);
    if (!g) { g = { key, sessions: [] }; byKey.set(key, g); groups.push(g); }
    g.sessions.push(s);
  }
  groups.sort((a, b) =>
    (Number(b.sessions[0]?.[keyField]) || 0) - (Number(a.sessions[0]?.[keyField]) || 0));
  // THE HEADING IS THE SHORTEST NAME THAT IS UNAMBIGUOUS. The folder's own name alone is what a
  // reader recognises; the longer form is only needed when two groups would otherwise share it,
  // and then the tail is extended until the colliding names differ. Computed after grouping, when
  // every name in the rail is known at once.
  const nameCount = new Map();
  for (const g of groups) {
    const leaf = (displayPath(g.key) || t('sessions.noFolder')).replace(/\/+$/, '').split('/').pop() || t('sessions.noFolder');
    g.heading = leaf;
    nameCount.set(leaf, (nameCount.get(leaf) || 0) + 1);
  }
  for (const g of groups) {
    const leaf = (displayPath(g.key) || t('sessions.noFolder')).replace(/\/+$/, '').split('/').pop() || t('sessions.noFolder');
    if (nameCount.get(leaf) > 1) g.heading = displayPath(g.key);
  }
  for (const g of groups) {
    // THE OPEN ONE STAYS OPEN without entering the remembered set: it follows the active
    // session, so switching conversations moves the open group with it.
    g.open = state.workspaceOpen.has(g.key) || g.sessions.some((s) => s.id === state.currentId);
  }
  for (const g of groups) {
    list.appendChild(groupHeading(g));
    if (g.open) {
      for (const s of g.sessions) {
        const row = sessionRow(s);
        // THE OPEN GROUP'S BLOCK CARRIES A SURFACE (see .rail-group-group): marking here covers the
        // pre-rendered path; the click path marks inside rowsFor().
        row.classList.add('rail-group-group');
        list.appendChild(row);
      }
    }
  }
}

/**
 * One workspace group card: the path, the count, the chevron. Clicking toggles the block of
 * sessions under it; the open set is remembered so a rebuild does not close what the reader
 * opened.
 */
function groupHeading(g) {
  const open = g.open;
  const head = el('button', 'rail-group' + (open ? ' open' : ''));
  head.type = 'button';
  head.setAttribute('aria-expanded', open ? 'true' : 'false');
  // THE MARK IS ALWAYS ›, rotated by CSS when open. Swapping the character AND rotating was a
  // double transform — ⌄ rotated 90° points left, which read as a 180° turn.
  head.appendChild(el('span', 'rail-group-mark', '\u203A'));
  head.appendChild(el('span', 'rail-group-path', g.heading || t('sessions.noFolder')));
  head.appendChild(el('span', 'rail-group-count', String(g.sessions.length)));
  // THE SESSIONS INSERT IN PLACE, the same frame the reader clicks. A full renderSessions(true)
  // rebuilt the whole rail per click — with hundreds of rows that is one wasted rebuild and a
  // visible lag between the press and the list appearing. The rows are built right here and
  // inserted after the heading; folding removes them again in the same way.
  //
  // PRE-BUILT AND CACHED ON THE GROUP. The rows exist before the first click, so opening is
  // insertion, not construction — and every later click reuses them until a refresh rebuilds
  // the group (the cached node list is then dropped with the rest of the rail).
  const rowsFor = () => {
    if (!g._rows) g._rows = g.sessions.map(sessionRow);
    // THE OPEN GROUP'S BLOCK CARRIES A SURFACE (see .rail-group-group): marking the rows here means
    // both paths — the pre-render below and a click — get it without a second pass.
    for (const row of g._rows) row.classList.add('rail-group-group');
    return g._rows;
  };
  head.addEventListener('click', () => {
    const nowOpen = !state.workspaceOpen.has(g.key);
    if (nowOpen) {
      state.workspaceOpen.add(g.key);
      head.classList.add('open');
      head.setAttribute('aria-expanded', 'true');
      const frag = document.createDocumentFragment();
      for (const row of rowsFor()) frag.appendChild(row);
      head.after(frag);
    } else {
      state.workspaceOpen.delete(g.key);
      head.classList.remove('open');
      head.setAttribute('aria-expanded', 'false');
      for (const row of rowsFor()) row.remove();
    }
  });
  return head;
}

/**
 * THE HOME COMES FROM THE MAIN PROCESS (window.hncode.home(), fetched once at startup) because
 * the renderer has no Node and os does not exist here — an earlier attempt called os.homedir()
 * directly and took the whole rail down with a ReferenceError on the first render.
 */
let _userHome = '';
/** Full workspace path, home-relative when it is inside home. Used by group headings. */
function displayPath(p) {
  const norm = String(p || '').replace(/[\\/]+/g, '/');
  const home = _userHome.replace(/[\\/]+/g, '/');
  if (home && (norm.toLowerCase() === home.toLowerCase()
      || norm.toLowerCase().startsWith(home.toLowerCase() + '/'))) {
    const rel = norm.slice(home.length);
    return rel ? '~' + rel : '~';
  }
  return norm;
}

/** Append the next page when the rail is scrolled near its end. */
function loadMoreSessions() {
  const list = $('#sessionList');
  if (!list || state.sessionShown >= filteredSessions().length) return;
  renderSessions(false);
}

async function refreshSessions() {
  // THE ARCHIVE VIEW READS THE OTHER SIDE OF THE STORE. Everything downstream — merge, render, the
  // context menu — is identical; only the source differs. Pending entries are a live-view idea and
  // are skipped below for the archived side.
  const next = state.railArchived
    ? await window.hncode.sessions.listArchived()
    : await window.hncode.sessions.list();
  // A TURN ENDS FREQUENTLY AND THE RAIL RARELY GAINS OR LOSES A ROW. Comparing the ids and titles skips the
  // rebuild that `updatedAt` alone would always trigger — that field changes on every turn, so a full
  // comparison meant a hundred rows were rebuilt every time one finished.
  //
  // A SESSION THE DISK DOES NOT HAVE YET IS KEPT. The record for a new conversation is written when its
  // turn ends, so a read in between returned a list without it — and assigning that list over the top
  // deleted the row the window had just added. The optimistic entries are the ones with a pending mark.
  const live = Array.isArray(next) ? next : [];
  // TOMBSTONES HOLD. A row just archived/restored inline stays out of the merged list until its
  // tombstone expires — the codex seen-key rule: an older page already in flight cannot put the
  // session back into the picker in between.
  const onDisk = new Set(live.filter((s) => !archiveTombstones.has(s.id)).map((s) => s.id));
  const liveNoTombstone = live.filter((s) => !archiveTombstones.has(s.id));
  // A PENDING ROW SURVIVES ONLY WHILE THE DISK LACKS IT. As soon as the record is written the real entry
  // wins — including its title, which the server derives from the first line. Keeping the optimistic one on
  // top is what left a named conversation showing "untitled". No optimistic row exists on the archived side.
  const pending = state.railArchived ? [] : (state.sessions || []).filter((s) => s._pending && !onDisk.has(s.id));
  const merged = [...pending, ...liveNoTombstone];
  const prev = state.sessions || [];
  const sameShape = prev.length === merged.length
    && prev.every((s, i) => s.id === merged[i].id && s.title === merged[i].title);
  state.sessions = merged;
  if (sameShape) {
    const row = document.querySelector('.session.active');
    if (row) {
      const s = merged.find((x) => x.id === state.currentId);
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

/**
 * The rail rows a plugin registered, drawn above the session list.
 *
 * THE INSTALL RAN IN THE MAIN PROCESS, so there is no function here to call: this asks for the
 * serialisable list and reports a click back by id. That is what keeps a plugin's code in the
 * process that owns it, and it is also why a row's label arrives already written — the plugin's
 * copy went through `api.both.registerMessages`, the same table this window reads.
 */
async function paintPluginRail() {
  const box = $('#pluginRail');
  if (!box || !window.hncode.plugins) return;
  let list = [];
  try { list = (await window.hncode.plugins.gui())?.rail || []; } catch { list = []; }
  box.textContent = '';
  box.hidden = !list.length;
  for (const row of list) {
    const btn = el('button', 'rail-action', row.label || row.id);
    btn.type = 'button';
    btn.dataset.pluginId = row.id;
    btn.addEventListener('click', async () => {
      const res = await window.hncode.plugins.railClick(row.id);
      // A plugin that throws says so where the user is looking, rather than failing into a log.
      if (res && res.ok === false && res.error) showContextNotice(res.error);
    });
    box.appendChild(btn);
  }
}

/** The palette entries a plugin registered, kept by name so `applyCommand` can tell them apart. */
async function loadPluginCommands() {
  if (!window.hncode.plugins) return;
  try {
    const list = (await window.hncode.plugins.gui())?.palette || [];
    state.pluginCommands = new Map(list.map((c) => [c.name, c]));
  } catch { state.pluginCommands = new Map(); }
}


/** Stopping a turn must also close the dialogs that only that turn could answer. */
function stopTurnAndCloseDialogs() {
  clearTimeout(state.approvalTimer);
  window.hncode.turn.stop(state.currentId);
  // A STOP IS A THING THE READER DID, and it gets acknowledged: the composer falling silent on
  // its own reads the same as a crash.
  if (state.activeTurn) showContextNotice(t('chat.stopped'));
  for (const id of ['#approvalDock', '#questionSheet']) {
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
  // AND THE REPLY STOPS STREAMING. The message kept its `streaming` flag, so the reasoning card
  // said "thinking" about a turn the reader had just stopped — the model was not working, and the
  // window said it was. The text is kept: what it had already thought is still what it thought.
  for (const msg of state.messages) {
    if (msg && msg.streaming) {
      msg.streaming = false;
      // A reply that was interrupted before it said anything is not a reply. The empty bubble it
      // left behind was a blank row between the tool cards.
      if (!String(msg.text || '').trim() && !(msg.tools || []).length) {
        msg.text = '';
        msg._dropped = true;
      }
    }
  }
  // The interrupted bubble is dropped by the repaint below, so the transcript shows the cards the
  // turn produced and not an empty line where a reply should have been.
  state.messages = state.messages.filter((msg) => !(msg && msg._dropped && !String(msg.text || '').trim() && !(msg.tools || []).length));
  paintWorkingTodos();
  paintGoalLine();
  updateComposer();
  renderMessages();
}


/**
 * Put a conversation's name in the header and in the window title.
 *
 * THE TITLE ARRIVES LATE. `auto_title` names a conversation from its first exchange, so a session that is
 * open while the turn runs has no name yet. The header was written once, when the session was opened, and
 * never looked again — so the rail showed a name the header above the transcript did not. Every path that
 * can learn a name goes through here: opening a session, and finishing a turn.
 *
 * An empty name shows the same placeholder the rail uses; a blank header reads as one that failed to paint.
 */
function paintConvoTitle(title) {
  const named = String(title || '').trim();
  const line = $('#convoTitle');
  if (line) line.textContent = named || t('sessions.untitled');
  // The terminal puts the session title in ITS window title; this is the surface that did not, so a taskbar
  // or alt-tab list could not say which conversation was open.
  document.title = named ? named + ' \u2014 HNCode' : 'HNCode';
}

/**
 * Build the rows a window draws from the flat transcript rows.
 *
 * ONE FUNCTION FOR BOTH PATHS. A locally opened session and a joined conversation receive the same row shape — a
 * tool row already resolved against its call — and both need the reader's disclosure state carried across a
 * reload. `openByIndex` is POSITIONAL because a saved row carries no identity to key on; a row list is built in
 * write order front to back, so position is the only stable correspondence there is.
 */
function rowsToMessages(rows, openByIndex = []) {
  let seenTools = 0;
  return (Array.isArray(rows) ? rows : [])
    .map((m) => {
      if (m.role !== 'tool') {
        return { role: m.role, text: m.text || '', thinking: m.thinking || '', tools: [], streaming: false };
      }
      const prev = openByIndex[seenTools];
      seenTools += 1;
      const open = prev === undefined ? toolStartsOpen() : prev;
      // THE ID AND THE DIFF TRAVEL WITH THE ROW. A card without an id cannot be found again after a repaint, so
      // clicking it changed a value nothing was looking at.
      return {
        role: 'tool',
        tool: {
          id: m.id || '', name: m.name, args: m.args, output: m.text,
          status: m.failed ? 'err' : 'ok', open,
          ...(m.diff ? { diff: m.diff } : {}),
        },
      };
    })
    // EMPTY ROWS ARE DROPPED AT THE SOURCE. A session holds an assistant message for every model call, and the ones
    // that only called tools have no prose. A row whose only content is its reasoning still counts: that card is
    // the record of the step.
    .filter((m) => m.role === 'tool' || m.text || String(m.thinking || '').trim());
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
    //
    // THE PARK IS ON DISK, not only in memory. A draft that survives a session switch but not a
    // window restart is half a park: the user who quit mid-sentence loses the sentence anyway.
    // localStorage under the session id, the same store the prompt history uses.
    const box = $('#prompt');
    if (box) {
      const leaving = String(box.value || '');
      parkDraft(state.currentId, leaving);
      // The `input` handler is what keeps the send button and the queue in step.
      box.value = loadDraft(id);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  // A PENDING QUESTION BELONGS TO THE SESSION THAT ASKED IT. The dialog module holds its own
  // state, so hiding the sheet left that state armed — the next answer went to the session the
  // user had already left. Closing through the module resets it; a switch while a turn is
  // running has already done this via stopTurnAndCloseDialogs. The approval sheet is the same
  // bargain: an allow/deny is a decision about ONE tool call in ONE session.
  if (!state.activeTurn && !$('#questionSheet').hidden) questionDialog.cancel();
  if (!state.activeTurn && !$('#approvalDock').hidden) state.approval = null;
  $('#questionSheet').hidden = true;
  $('#approvalDock').hidden = true;
  paintWaitingTitle(false);
  state.approval = null;
  pendingApprovals.length = 0;
  // THE TODO LIST IS SESSION STATE, and the record has it — the terminal restores its panel the
  // same way. The rail cannot supply it: `listSessions` reads only each file's header, which is
  // exactly what makes the rail instant, so the one session being opened is read in full here.
  // Without this the panel only ever showed the live event, and reopening a conversation showed
  // an empty plan for work the agent had already laid out.
  // CLEARED FIRST, THEN READ. The clear used to run AFTER the read (it was the next statement,
  // which executes before the promise resolves but the order read as if it followed) and wiped
  // the list the read had just restored — so the panel was empty on every conversation that was
  // opened rather than run, and only a live event ever filled it again.
  state.liveTodos = [];
  paintTodos();
  window.hncode.sessions.read(id).then((full) => {
    if (!full || state.currentId !== id) return;   // switched away while reading
    const list = full.todos;
    // A FINISHED LIST IS NOT RESTORED — the terminal drops it for the same reason, and the
    // predicate is the one function so the two cannot disagree.
    state.liveTodos = Array.isArray(list) && !todosAllComplete(list) ? list.slice() : [];
    paintTodos();
    paintWorkingTodos();
  }).catch(() => { /* an unreadable record leaves the panel empty */ });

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
  paintConvoTitle(s.title);
  const badges = [s.plan && 'plan', s.focus && 'focus', s.swarm && 'swarm', s.ptcMode && 'ptc']
    .filter(Boolean).map((k) => t('mode.' + k));
  // ONLY what the composer does not already say. The model, effort, PERMISSION and the folder are
  // all chips directly above the input, one click from changing them, so repeating one here put
  // the same value in two places — and the permission chip already reads "Auto".
  //
  // THE HEADER CARRIES MODES ONLY. It used to fall back to "27 turns", which printed a second copy
  // of a number the status row below already shows — the same figure twice, in two places that
  // update at different times. The tallies belong on the status row, under the composer.
  // NOTHING WHEN THERE IS NOTHING TO SAY. It used to fall back to a label — first "27 turns",
  // then the word for the stats panel — which put a word next to the title that named a panel
  // rather than anything about the conversation. The row is empty for most sessions, and that is
  // what it should look like.
  $('#convoMeta').textContent = badges.length ? badges.join(' · ') : '';
  // A NEW SESSION HAS NO MEASURED FIGURES YET, so the line starts from the record's own totals
  // rather than from the last conversation's sentence.
  //
  // PAINTED WHEN THE PRICE ARRIVES, not before: the cost is computed from the usage, and a row
  // that appears with the figures and then gains the money reads as a figure that changed.
  statusFromRecord(s).then((line) => {
    if (state.currentId !== s.id) return;   // switched away while the price was worked out
    state.statusLine = line;
    paintStatusLine();
  }).catch(() => { /* a missing price leaves the row as it was */ });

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
  // from `state.workspace`, which was only ever set by the new-session picker.
  //
  // AN EMPTY LIST ENTRY IS NOT AN EMPTY SESSION. A refresh can land while the rail is rebuilding,
  // and `s` is then a blank object — reading its `workspace` cleared the chip on a conversation
  // that had always had a folder. The record is the authority; the list is a cache.
  if (s.workspace) {
    state.workspace = s.workspace;
    renderWorkspace();
  } else {
    window.hncode.sessions.read(id).then((full) => {
      if (!full || state.currentId !== id) return;   // switched away while reading
      state.workspace = String(full.workspace || state.workspace || '');
      renderWorkspace();
      const row = state.sessions.find((x) => x.id === id);
      if (row && !row.workspace) row.workspace = state.workspace;
    }).catch(() => { /* the chip keeps what it had */ });
  }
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


  // ONE PAGE, NOT THE WHOLE SESSION. Each row rebuilds into ~90 DOM nodes, so the transcript is the
  // window's largest structure by an order of magnitude: opening a long conversation with everything it
  // ever held is what makes the whole window slow, including typing a character into the composer.
  // Scrolling up asks for the next page.
  const page = (await window.hncode.sessions.messages(id, 100)) || { rows: [], total: 0, start: 0 };
  // A LATER CLICK MAY HAVE WON THE RACE. The read is async and the rail is not; without this an
  // earlier conversation finishing last painted its transcript over the one on screen.
  if (state.currentId !== id) return;
  state.historyStart = page.start;
  state.historyTotal = page.total;
  // WHAT THE READER OPENED STAYS OPEN. `page.rows` has no idea about disclosure, so the live values are
  // collected first and re-applied by tool id — otherwise every reload folds every card.
  // THE SAVED ROWS HAVE NO ID, so a map keyed by one never matched. The disclosure state is replayed by
  // POSITION instead: the rows come back in the order they were written, and the live list has the
  // same shapes front to back.
  const openByIndex = [];
  for (const old of state.messages) {
    if (old && old.role === 'tool' && old.tool) openByIndex.push(old.tool.open);
  }
  state.messages = rowsToMessages(page.rows, openByIndex);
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
      ? {
        role: 'tool',
        // Same id and diff as the first page: a card from any page has to be openable and drawable.
        tool: {
          id: m.id || '', name: m.name, args: m.args, output: m.text,
          status: m.failed ? 'err' : 'ok', open: toolStartsOpen(),
          ...(m.diff ? { diff: m.diff } : {}),
        },
      }
      : { role: m.role, text: m.text, thinking: m.thinking || '', tools: [], streaming: false }))
      .filter((m) => m.role === 'tool' || m.text || String(m.thinking || '').trim());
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
    const copy = hit.cloneNode(true);
    wakeAsyncBlocks(copy);
    return copy;
  }
  const built = renderMarkdown(key);
  markdownCache.set(key, built);
  if (markdownCache.size > MARKDOWN_CACHE_MAX) {
    markdownCache.delete(markdownCache.keys().next().value);
  }
  // THE CACHED TREE IS A PHOTOGRAPH TAKEN MID-FLIGHT: its diagrams and formulas were still showing
  // their source when it was cached. Every clone has to finish them, or the whole conversation shows
  // nothing but TeX and mermaid source.
  const copy = built.cloneNode(true);
  wakeAsyncBlocks(copy);
  return copy;
}

/**
 * The action buttons an assistant message's directives offer.
 *
 * THE RECOGNISED SET is the git verbs codex's own renderer acts on. Each button runs the command
 * through the same shell escape `!` uses, so the output lands in a tool card like every other
 * command, and the CWD comes from the directive's own attribute — a model that annotated the reply
 * with a cwd means THAT folder, not whatever the window has open.
 *
 * CLICKING IS DELIBERATE. A directive is a suggestion the model made, not a command that ran: the
 * button runs it, and the reader decides.
 */
function directiveActions(text) {
  const out = [];
  const DIRECTIVE_RUNS = {
    'git-commit': (a) => ({ cmd: `git commit -m ${JSON.stringify(a.message || 'commit')}` }),
    'git-push': (a) => ({ cmd: `git push ${a.remote || ''} ${a.branch || ''}`.trim() }),
    'git-stage': (a) => ({ cmd: `git add ${a.path || '.'}`.trim() }),
    'git-create-branch': (a) => ({ cmd: `git switch -c ${JSON.stringify(a.branch || '')}`.trim() }),
    'git-create-pr': (a) => ({
      // GH FIRST, the codex shape: `gh pr create` is the whole job when it is installed. Without
      // it the reader is pointed at the compare URL git gives us, which GitHub turns into the
      // same pull request after two clicks.
      cmd: `gh pr create${a.is_draft ? ' --draft' : ''}${a.title ? ` --title ${JSON.stringify(a.title)}` : ''}`,
      fallback: 'git remote get-url origin',
    }),
  };
  const dirs = findDirectives(String(text || ''));
  for (const d of dirs) {
    const run = DIRECTIVE_RUNS[d.name];
    if (!run) continue;
    const spec = run(d.attributes || {});
    if (!spec.cmd) continue;
    const btn = el('button', 'msg-directive', d.name.replace(/^git-/, 'git ').replace(/-([a-z])/g, (_, c) => ' ' + c.toUpperCase()));
    btn.type = 'button';
    btn.title = spec.cmd;
    btn.addEventListener('click', () => {
      btn.disabled = true;
      const inDir = (d.attributes && d.attributes.cwd) || '';
      void runShellEscape(inDir ? `cd ${JSON.stringify(inDir)}; ${spec.cmd}` : spec.cmd);
    });
    out.push(btn);
  }
  return out;
}

/** Build the DOM for one message, appended into `frag`. `isNew` marks it for the entrance animation. */
/**
 * A message's text, with any environment block removed.
 *
 * The clock is appended to the REQUEST, never to the record — but a message object that has been
 * through the request path can carry it, and a bubble showing a timestamp under somebody's own
 * words is wrong whichever path put it there.
 */
const ENV_BLOCK = /\n*<env>Current time: [\s\S]*?<\/env>\s*$/;
function withoutEnv(text) {
  const s = String(text == null ? '' : text);
  return ENV_BLOCK.test(s) ? s.replace(ENV_BLOCK, '') : s;
}
/**
 * One message, built on its own.
 *
 * A row that was painted before it had prose has to be REPLACED when the prose arrives — the text box is
 * part of the row's structure, not something that can be added to an existing one. This is the same builder
 * the transcript uses, so the replacement cannot look different from the row it stands in for.
 */
function renderMessageNode(m, isNew = false) {
  const frag = document.createDocumentFragment();
  renderMessageInto(frag, m, isNew);
  // THE ROW ITSELF, not the fragment. `replaceWith(fragment)` inserts the fragment's children and REMOVES
  // the target — it does not put one node in another's place, and handing it a wrapper that still holds
  // several children is how a replace turned into "the row appears twice".
  return frag.firstElementChild || null;
}

/**
 * One line of the room, drawn as a bubble in the conversation.
 *
 * THE SAME ROWS A MESSAGE USES — `.msg.user` is a filled bubble on the right, `.msg.assistant` an outlined one on
 * the left — so a line between two people and a reply from the model read as the same kind of thing. What differs
 * is who is speaking: a room line always carries a name, because "the other window" is not a person.
 */
function renderChatLine(m) {
  const mine = chatIsMine(m);
  const row = el('div', `msg collab-msg ${mine ? 'user' : 'assistant'}${chatMentionsMe(m) ? ' mentions-me' : ''}`);
  row.appendChild(el('div', 'msg-role', mine ? t('collab.you') : (m.from || '?')));
  const body = el('div', 'msg-body');
  const inner = el('div', 'msg-row');
  // THE TEXT IS ONE NODE, so a name inside it cannot become markup.
  inner.appendChild(el('div', 'msg-text', m.text || ''));
  body.appendChild(inner);
  row.appendChild(body);
  return row;
}

/**
 * One of the small icons a message row uses.
 *
 * ONE SET, ONE WEIGHT. Every path here is drawn on the same 16-unit grid with the same 1.4 stroke, because an
 * icon set that mixes weights reads as several sets stacked on one row.
 */
function msgIcon(kind) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  // ONE STROKE LANGUAGE: 1.4 stroke, round caps and joins, everything inside the same 16 grid. A
  // path per kind; none of them is a font glyph, so none of them can render as a box.
  const paths = {
    // A tick, the success mark.
    check: 'M3.5 8.5l3 3 6-6.5',
    // Two overlapping pages, copy.
    copy: 'M5.5 5.5h7v8h-7zM3.5 10.5v-8h7',
    // A framed picture with mountains and a sun, save-image.
    image: 'M2.5 3.5h11v9h-11zM2.5 10l3.5-3.5 3 3 2-2 2.5 2.5M10.2 6.2a.7.7 0 1 0 1.4 0 .7.7 0 0 0-1.4 0',
    // A page with folded corner and text lines, export-markdown.
    doc: 'M4 2h5.5L12.5 5v9h-8.5zM9.5 2v3.5H12.5M6 8.5h4M6 11h4',
  };
  const d = paths[kind] || paths.copy;
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

function renderMessageInto(frag, m, isNew = false) {
  // A LINE FROM THE ROOM. It is a bubble in the conversation like any other message, and it is not part of the
  // history the model reads — so it is drawn here and never added to `state.messages`.
  if (m.role === 'chat') {
    frag.appendChild(renderChatLine(m));
    return;
  }
  // A tool call from a SAVED session is its own row.
  if (m.role === 'tool') {
    if (m.tool) frag.appendChild(renderTool(m.tool, isNew));
    return;
  }

  // A ROW THAT CARRIES ONLY A PART (reasoning or a tool card, no prose) is marked so the sheet can
  // tighten it. `:not(:has(.msg-text))` parses but matches nothing here, so the class does the work.
  const partial = m.role === 'assistant' && !String(m.text || '').trim();
  const node = el('div', `msg ${m.role === 'user' ? 'user' : 'assistant'}${partial ? ' partial' : ''}${isNew ? ' is-new' : ''}`);
  // Only the user's messages are labelled. An assistant reply is left-aligned with no bubble
  // and the user's is right-aligned with one, so the shape already says who spoke; a repeated
  // "HNCode" above every reply was noise that pushed the text down.
  if (m.role === 'user') node.appendChild(el('div', 'msg-role', t('chat.you')));
  // A reply that thought keeps its reasoning as a CARD: two lines of it, like the terminal, and a
  // note saying how much is behind them. There is NO FOLDING ARROW. The terminal has none — it
  // draws the first lines and says how many more there are, and a control that only exists in one
  // of the two front ends is a difference nobody asked for. The click opens it here because a
  // window has room for the whole block; the terminal expands it with a key.
  // A REPLY THAT THOUGHT KEEPS ITS REASONING AS ONE DISCLOSURE ROW, not a card.
  //
  // The shape is dsh's: a fixed-height row holding an icon, the label, a separator dot and ONE
  // line of the reasoning, expandable to the whole block. A card that grew with its content made
  // the message beside it jump while the reasoning streamed, and a variable height is not what a
  // row between two fixed-height things should have.
  if (m.role === 'assistant' && String(m.thinking || '').trim()) {
    // LIVE MEANS THE REASONING IS THE LAST THING HAPPENING. A message that already has tool calls or
    // prose has moved past it, however long the turn runs — otherwise every finished step kept the
    // "思考中" label and a turn with three steps showed three live blocks.
    const movedOn = (Array.isArray(m.tools) && m.tools.length > 0) || !!String(m.text || '').trim();
    const live = !!m.streaming && !movedOn;
    const row = thinkRow(m.thinking, live);
    // THE ROW KNOWS ITS MESSAGE, so the toggle can record the click on the data instead of on a node
    // that the next repaint replaces.
    row._message = m;
    // THE TAIL IS A READING POSITION, not a state: a long finished block still wants to show its end.
    if (String(m.thinking).length > 0) row.dataset.tail = '1';
    node.appendChild(row);
  }
  // THE TEXT AND ITS COPY BUTTON SHARE ONE BOX, so the button can sit at the end of the bubble
  // instead of in a row of its own. A row of its own took height on every reply, which put a band
  // of empty space between messages that looked like broken spacing rather than a hover affordance.
  // THE CALLS THIS REPLY MADE, before the prose that accompanies them. A step reads reasoning →
  // tool call → what it said about the result; drawing the cards after the text put the answer
  // above the call that produced it.
  if (m.role === 'assistant' && m.tools && m.tools.length) {
    for (const tool of m.tools) node.appendChild(renderTool(tool));
  }

  // NO PROSE MEANS NO BUBBLE. The reasoning and the tool cards are already on `node` above; what is
  // skipped is the text box, which would be a rounded rectangle with nothing in it.
  const hasProse = m.role === 'user' || !!String(m.text || '').trim();
  if (!hasProse) {
    frag.appendChild(node);
    return;
  }
  // A MESSAGE THAT OWNS TOOL CARDS IS AS WIDE AS THEM. See `.msg-body.has-cards`: the prose cap is for
  // prose, and a card is a listing in a frame.
  const hasCards = m.role === 'assistant' && Array.isArray(m.tools) && m.tools.length > 0;
  const body = el('div', 'msg-body' + (hasCards ? ' has-cards' : ''));
  const txt = el('div', 'msg-text');
  if (m.role === 'user') txt.textContent = withoutEnv(m.text);
  else txt.appendChild(cachedMarkdown(replyWithoutPlan(m.text)));
  // A CARET NEEDS TEXT TO SIT AFTER. While the model is still reasoning the message exists with
  // empty text and `streaming` true, so this drew an empty bubble with a blinking caret under the
  // reasoning row — a reply that read as blank.
  // NO CARET ONCE THE MODEL HAS MOVED TO A TOOL. The paragraph is finished; a caret under it says
  // otherwise for the whole rest of the turn.
  const hasCalls = Array.isArray(m.tools) && m.tools.length > 0;
  if (m.streaming && !hasCalls && String(m.text || '').trim()) txt.appendChild(el('span', 'caret'));
  // THE BUBBLE AND ITS ACTION ARE ONE ROW: the text takes the room, the button sits just right
  // of it. Overlaying the button in the corner covered the last line of the reply, which is
  // exactly where the eye finishes.
  const row = el('div', 'msg-row');
  row.appendChild(txt);
  body.appendChild(row);
  // ASSISTANT DIRECTIVES become action buttons under the reply. `::name{attrs}` in the model's
  // markdown is a claim the harness can act on — ::git-commit, ::git-push — and a button the reader
  // clicks is how the claim becomes a command without retyping it into the composer. Recognised
  // names only: an unknown directive renders as it is, still readable, not a dead button.
  if (m.role === 'assistant' && !m.streaming) {
    const actions = directiveActions(m.text);
    if (actions.length) {
      const bar = el('div', 'msg-directives');
      for (const a of actions) bar.appendChild(a);
      body.appendChild(bar);
    }
  }
  if (m.role === 'assistant') {
    // AN ICON BESIDE THE WORD. The label says what it does and the icon lets it be found without reading, which
    // is what a reader scanning a long reply does. The icon swaps to a tick on success — a word changing to
    // another word is easy to miss, a shape changing is not.
    const copy = el('button', 'msg-copy');
    copy.type = 'button';
    copy.title = t('chat.copy');
    copy.appendChild(msgIcon('copy'));
    copy.appendChild(el('span', 'msg-copy-label', t('chat.copy')));
    copy.addEventListener('click', async () => {
      // THROUGH THE MAIN PROCESS: the DOM clipboard refuses to work unless the document has
      // focus, and it said so by throwing into a catch that showed an exclamation mark.
      // RICH, not plain: the bubble's own DOM is the HTML flavour, so a paste into Word or an
      // email keeps the tables and code blocks this reply drew.
      const label = copy.querySelector('.msg-copy-label');
      const icon = copy.querySelector('svg');
      const bubble = copy.closest('.msg-row')?.querySelector('.msg-text');
      if (await copyReplyRich(m.text, bubble)) {
        if (label) label.textContent = t('chat.copied');
        if (icon) icon.replaceWith(msgIcon('check'));
        copy.classList.add('done');
      } else {
        if (label) label.textContent = t('chat.copyFailed');
      }
      setTimeout(() => {
        if (label) label.textContent = t('chat.copy');
        const now = copy.querySelector('svg');
        if (now) now.replaceWith(msgIcon('copy'));
        copy.classList.remove('done');
      }, 1400);
    });
    // INTO THE ROW, beside the text. Appended to the body it stacked under the bubble, and with
    // the old absolute positioning it drew on top of the last line — both are "in the message"
    // when what was asked for is "next to it".
    row.appendChild(copy);
  }
  node.appendChild(body);
  // THE PLAN CARD. A reply from Plan mode ends with a <|plan|> block, and that block IS the
  // deliverable — a wall of Markdown in the prose is not something a reader can approve. Drawn
  // between the prose and the copy button, because it is what the reader acts on.
  const planText = m.role === 'assistant' ? extractPlanBlock(m.text) : null;
  if (planText) {
    m.planText = planText;
    node.appendChild(renderPlanCard(m, planText));
  }
  frag.appendChild(node);

}

/**
 * The codex turn_details fold: TOOL-ONLY rows that a turn has finished with collapse into ONE
 * summary line — `▸ Ran 3 commands` / `▸ Explored files · ran 2 commands` — and clicking it
 * reveals the cards underneath. A turn that read four files and grepped twice is six cards in a
 * wall the reader scrolls past; codex folds exactly these (TurnRow::Tools, label() in
 * turn_details.rs) and reveals them on demand.
 *
 * THE SHAPE OF THE FOLD. A segment is everything between two prompts. EVERYTHING the model did
 * in it — the reasoning, the tool calls — folds into ONE summary line; only the final prose
 * answer stays visible. The codex fold holds the reasoning rows INSIDE the group
 * (ActivityDetails pushes them between the calls), so opening it shows the whole work trail in
 * order, and the answer never hides behind it. A still-streaming segment renders as an OPEN
 * group: the reader watches the work happen, and it folds the moment the answer arrives.
 */
function toolGroupLabel(tools) {
  // THREE BUCKETS, not two. A call that CHANGED a file (Edit / Write / MultiEdit) is neither
  // "read" nor "ran a command", and folding it into the run count told the reader a group of six
  // edits ran six commands. Each bucket carries its own number, because a bare "explored files"
  // left the reader unable to tell a glance at one file from a sweep through twenty.
  let read = 0;
  let wrote = 0;
  let ran = 0;
  for (const t of tools) {
    // BOTH SHAPES: a live entry is the tool object itself; a saved entry (loaded from disk)
    // wraps it as { saved }. The NAME lives one level down on the saved form.
    const name = (t.saved ? t.saved.name : t.name) || '';
    if (/^(Read|Grep|Glob|FileLines|ReadMediaFile)$/.test(name)) read++;
    else if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) wrote++;
    else ran++;
  }
  const parts = [];
  if (wrote) parts.push(t('sessions.toolGroupWrote', { n: wrote }));
  if (read) parts.push(t('sessions.toolGroupExplored', { n: read }));
  if (ran) parts.push(t('sessions.toolGroupRan', { n: ran }));
  return parts.join(t('sessions.toolGroupSep'));
}

/**
 * A stable id for one message object, in a WeakMap.
 *
 * The fold's open/closed state has to survive a repaint, and the key it survives on must not move.
 * An array index does move: paging older history PREPENDS rows, every index below shifts, and a
 * group the reader opened closes by itself. The object is the only stable identity — a rebuild
 * makes fresh DOM but keeps the same message objects, and paging keeps them too.
 */
const msgIds = new WeakMap();
let msgIdSeq = 0;
function stableMsgId(m) {
  if (!m || typeof m !== 'object') return 'msg-x';
  let id = msgIds.get(m);
  if (!id) { id = 'msg-' + (++msgIdSeq); msgIds.set(m, id); }
  return id;
}

/**
 * The whole segment's contents in one fold. EVERYTHING goes in: the reasoning rows and the tool
 * cards, in the order they happened (the codex ActivityDetails positions details between calls).
 * `live` keeps the group open while the turn is running.
 */
function toolGroupRow(group, foldId) {
  const row = el('div', 'tool-fold');
  row.dataset.foldId = foldId;
  const head = el('button', 'tool-fold-head');
  head.type = 'button';
  head.appendChild(el('span', 'tool-fold-mark', '\u203A'));
  head.appendChild(el('span', 'tool-fold-label', toolGroupLabel(group.tools)));
  if (group.live) head.appendChild(el('span', 'tool-fold-live', t('chat.working')));
  row.appendChild(head);
  // THE BODY ANIMATES, so it is never `hidden`: `display: none` cannot interpolate. The grid row in
  // style.css goes 0fr -> 1fr, and the inner element carries the surface so nothing is drawn while
  // the group is closed. `aria-hidden` still tells a screen reader the content is not shown.
  const body = el('div', 'tool-fold-body');
  const inner = el('div', 'tool-fold-inner');
  // THE CONTENT IN ORDER: each segment message renders whole (reasoning row + its cards) into the
  // body, so opening shows the trail as it happened.
  for (const m of group.raw) {
    inner.appendChild(renderMessageNode(m));
  }
  body.appendChild(inner);
  row.appendChild(body);
  const setOpen = (open) => {
    row.classList.toggle('open', open);
    row.querySelector('.tool-fold-mark').textContent = '\u203A';
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    body.setAttribute('aria-hidden', open ? 'false' : 'true');
    // A CLOSED GROUP IS NOT REACHABLE BY TAB. Without this its buttons stay in the tab order even
    // though the row is zero high, so a keyboard reader lands on something they cannot see.
    if ('inert' in body) body.inert = !open;
    if (open) toolFolds.add(foldId); else toolFolds.delete(foldId);
  };
  head.addEventListener('click', () => setOpen(!row.classList.contains('open')));
  // A LIVE GROUP OPENS WITHOUT ENTERING THE SET. Its open-ness is the turn still running, not a
  // reader's choice — putting the id in toolFolds here pinned every live segment open for good:
  // when the answer landed and the rebuild folded the group, the restore branch found the id the
  // live pass had planted and re-opened it. A finished segment folds unless the reader personally
  // opened it.
  if (group.live) {
    row.classList.add('open');
    head.setAttribute('aria-expanded', 'true');
    body.setAttribute('aria-hidden', 'false');
  } else if (toolFolds.has(foldId)) setOpen(true);
  else setOpen(false);
  return row;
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
  if (!state.messages.length && !chatLines.length) {
    body.textContent = '';
    state._paintedCount = 0;
    state._paintedTools = 0;
    state._paintedChat = 0;
    return;
  }
  const painted = state._paintedCount || 0;
  // THE ROOM'S LINES ARE PART OF THE TRANSCRIPT ON SCREEN. They are drawn in the same column as the model's
  // replies, in the same bubbles, so a line between two people and an answer from the model are read as the same
  // kind of thing. They are NOT in `state.messages` — that array is the history the model reads and the file on
  // disk — so they are counted here and appended after the messages.
  const chatCount = chatLines.length;
  // ACROSS EVERY ROW. A card belongs to the message that made the call, which is not the newest one
  // as soon as the turn opens another — reading only the tail reported zero and hid the card.
  const toolCount = state.messages.reduce((n, m) => n + (Array.isArray(m && m.tools) ? m.tools.length : 0), 0);
  // THE STATES OF THOSE CARDS, not only how many there are.
  //
  // `writing` -> `running` changes no count, so the short circuit answered "nothing changed" and the dot
  // stayed grey for the whole time a tool was running — a ten-second command showed one state from start to
  // finish. The status string is part of what is on screen.
  let toolStates = '';
  for (const m of state.messages) {
    for (const t of (Array.isArray(m && m.tools) ? m.tools : [])) {
      toolStates += (t.status || '') + ',';
    }
  }
  const toolSame = toolCount === (state._paintedTools || 0)
    && toolStates === (state._paintedToolStates || '');
  const sameSession = state._paintedSession === state.currentId;

  // Nothing structural changed: the caller re-rendered for text that `updateStreamingTail`
  // already owns, so touching the DOM here would only cost a reflow.
  //
  // EXCEPT WHEN A STREAM ENDED. `streaming` going false changes no count, and it is what removes
  // the caret — so the short circuit left it blinking under a finished reply.
  const anyStreaming = state.messages.some((m) => m && m.streaming);
  // WHETHER A REASONING ROW EXISTS, not how long it is. The length changes on every chunk, and putting
  // it in this test meant one full rebuild per token — which is also why an opened reasoning block closed
  // again on the next token, since a rebuild makes a fresh row that starts collapsed. A row already on
  // screen is updated in place by `paintThinkRow`; only the first chunk of a message needs a rebuild, to
  // create it.
  const thinkRows = state.messages.reduce(
    (n, m) => n + (String((m && m.thinking) || '').trim() ? 1 : 0), 0,
  );
  // A NEW LINE IN THE ROOM IS A NEW ROW ON SCREEN, so it counts as a change: without this the short circuit
  // answered "nothing changed" and the line never appeared until something else forced a redraw.
  if (state._paintedStreaming === anyStreaming && state._paintedThinkRows === thinkRows
      && sameSession && painted === state.messages.length && toolSame
      && (state._paintedChat || 0) === chatCount) return;
  state._paintedStreaming = anyStreaming;
  state._paintedThinkRows = thinkRows;
  state._paintedToolStates = toolStates;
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
    // ONLY THE ROWS BEING ADDED ANIMATE. Everything before `painted` is already on screen and was
    // already animated when it arrived; marking them again replays every entrance in the window.
    for (let i = painted; i < state.messages.length; i++) renderMessageInto(frag, state.messages[i], true);
    // THE ROOM'S LINES ARE AT THE END, so the new messages go ABOVE them. Appending to the body would put
    // them below the room's lines, and the order on screen would stop being the order things happened in.
    const firstChat = body.querySelector('.collab-msg');
    if (firstChat) body.insertBefore(frag, firstChat);
    else body.appendChild(frag);
    // A LINE ARRIVED ALONG WITH THE MESSAGES: it is drawn into the room's own node, so the transcript above it
    // is untouched.
    paintChatRows();
  // NOW THEY HAVE WIDTHS. A rebuilt reasoning row was appended showing its opening; the offset needs
  // real widths, which only exist once the node is attached.
  for (const row of body.querySelectorAll('.think-row')) {
    if (row.querySelector('.think-summary[data-tail]')) alignThinkTail(row);
  }
    state._paintedCount = state.messages.length;
    state._paintedTools = toolCount;
    state._paintedToolStates = toolStates;
    state._paintedStreaming = state.messages.some((m) => m && m.streaming);
    state._paintedChat = chatCount;
    sessionActions.paint();
    return;
  }

  // A REBUILD MUST NOT MOVE THE READER.
  //
  // Clearing the body resets `scrollTop` to 0, so a reader who had scrolled up was thrown to the top and then
  // dragged to the bottom by the next paint. The tallies decide which path runs, and a tool card changing
  // state is enough to choose this one — so it happened mid-turn, repeatedly, on the rows being read.
  const keepTop = body.scrollTop;
  const keepPinned = state.pinnedToBottom !== false;
  body.textContent = '';
  // One reflow for 300 rows instead of 300: build off-DOM, then append once.
  //
  // NOTHING IS MARKED NEW HERE. A full rebuild happens on a session switch, a reload or a
  // compaction — none of which means "these messages just arrived". Every row would otherwise
  // fade in at once, which reads as the whole conversation being replayed.
  const frag = document.createDocumentFragment();
  // THE FOLD WALK, the codex turn segment: between two prompts, EVERYTHING the model did —
  // reasoning rows, tool calls — goes into ONE group; only the final prose answer stays
  // outside. A group STARTS at the first assistant row after a prompt and ENDS at prose (the
  // answer). A segment whose answer has not arrived yet (still streaming) renders OPEN so the
  // reader watches the work; when the answer lands, the rebuild folds it.
  //
  // BOTH SHAPES OF THE SAME FACT. Live, the tools hang off assistant messages (`m.tools`);
  // loaded from disk, each call is its OWN `role:"tool"` row and the assistant rows that carried
  // them were dropped as prose-free. The walk folds whichever shape it meets, so a reloaded
  // transcript folds exactly the way its live pass did.
  let pending = null;
  const flushTools = () => {
    if (pending && pending.tools.length) {
      frag.appendChild(toolGroupRow(pending, pending.foldId));
    }
    pending = null;
  };
  for (const m of state.messages) {
    const isToolRow = m.role === 'tool' && m.tool;
    const liveTools = m.role === 'assistant' && Array.isArray(m.tools) && m.tools.length > 0;
    const liveThinking = m.role === 'assistant' && !!String(m.thinking || '').trim();
    if (m.role === 'user' || (m.role === 'assistant' && !!String(m.text || '').trim())) {
      // A PROMPT OR THE ANSWER ends the segment; it renders in place.
      flushTools();
      renderMessageInto(frag, m);
      continue;
    }
    if (isToolRow || liveTools || liveThinking) {
      if (!pending) {
        // THE ID IS THE SEGMENT'S FIRST MESSAGE OBJECT, not a counter and not an index. A counter
        // changes on every rebuild, so the reader's choice could never be found again and an opened
        // fold snapped shut at the next repaint; an index moves when paging prepends older rows. The
        // object survives both.
        pending = { tools: [], raw: [], live: !!m.streaming, foldId: 'fold-' + stableMsgId(m) };
      }
      if (m.streaming) pending.live = true;
      pending.raw.push(m);
      if (liveTools) for (const t of m.tools) pending.tools.push(t);
      else if (isToolRow) pending.tools.push({ saved: m.tool });
      continue;
    }
    flushTools();
    renderMessageInto(frag, m);
  }
  flushTools();
  body.appendChild(frag);
  // THE ROOM'S LINES GO BELOW THE MESSAGES, and they are drawn from the same builder the transcript uses, so a
  // line between two people and a reply from the model are the same kind of object on screen.
  paintChatRows();
  // PUT IT BACK BEFORE ANYONE ELSE ADDS TO IT.
  //
  // Every caller that cares about the reader's place measures `scrollHeight` around this call and restores the
  // offset itself — `loadEarlierMessages` prepends rows and then adds the height they introduced. Restoring
  // here only undoes the reset, so those measurements describe the same anchor they would have without a
  // rebuild. Following the tail is the one case where the caller wants the bottom instead, and it says so by
  // leaving `pinnedToBottom` on.
  body.scrollTop = keepPinned ? body.scrollHeight : keepTop;
  // NOW THEY HAVE WIDTHS. A rebuilt reasoning row was appended showing its opening; the offset needs
  // real widths, which only exist once the node is attached.
  for (const row of body.querySelectorAll('.think-row')) {
    if (row.querySelector('.think-summary[data-tail]')) alignThinkTail(row);
  }
  state._paintedCount = state.messages.length;
  state._paintedTools = toolCount;
  state._paintedToolStates = toolStates;
  state._paintedSession = state.currentId;
  state._paintedStreaming = state.messages.some((m) => m && m.streaming);
  state._paintedChat = chatCount;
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
 * `show_tool_details` is a real setting both front ends read, and it defaults to false in the schema — a collapsed
 * row is what a reader wants when every call is followed by its output, and opening one is a click.
 */
function toolStartsOpen() {
  // ABSENT MEANS COLLAPSED. `flagOn(undefined)` answers true, which is right for a switch that is on unless it was
  // turned off — but this one is off unless it was turned on, so the missing case has to be decided here.
  const v = state.cfg && state.cfg.show_tool_details;
  if (v === undefined || v === null) return false;
  return flagOn(v);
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
    // A CLASS TOGGLE, NOT A REBUILD. Re-rendering the transcript to open a card replaced the node mid-click and
    // the reader saw a flash; the body lives in the tree the whole time now, and the grid track animates it.
    card.classList.toggle('open', !m.planFolded);
  });
  card.appendChild(head);
  {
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



/**
 * The one line a folded thinking card shows.
 *
 * dsh's rule: the first line of the LATEST COMPLETED paragraph while streaming, the first line of
 * the whole block once the turn settles. A still-arriving paragraph's opening line is a
 * half-sentence that changes with every chunk, so previewing it flickers instead of reading.
 * `**` is stripped because the row renders as plain text, not Markdown.
 */
function thinkPreview(text, streaming) {
  const body = String(text || '');
  if (!body.trim()) return '';
  const paras = body.split(/\r?\n[ \t]*\r?\n+/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return '';
  const pick = streaming && paras.length > 1 ? paras[paras.length - 1] : paras[0];
  return pick.split('\n')[0].trim().replaceAll('**', '');
}

/**
 * The one line the collapsed row shows, and the whole block once it opens.
 *
 * THE SUMMARY IS DSH'S RULE: while the reasoning streams, the first line of the LATEST COMPLETED
 * paragraph; once it settles, the first line of the whole block. A paragraph still arriving has a
 * half-sentence for a first line, so previewing it flickers instead of reading — and the sentence
 * that says what this step is about is the opening line of the paragraph it just finished.
 *
 * `**` is dropped because the summary renders as plain text, not Markdown.
 */
function thinkSummary(text, running) {
  const body = String(text || '').replace(/\r\n/g, '\n');
  if (!body.trim()) return '';
  let pick = '';
  if (running) {
    // The paragraphs before the last one are finished; the last is still being written. With
    // only one paragraph, nothing is complete yet and its opening is the best available.
    const paras = body.split(/\n[ \t]*\n+/);
    pick = paras.length > 1 ? String(paras[paras.length - 2] || "") : String(paras[0] || "");
  } else {
    pick = body;
  }
  // ONE LINE, WHATEVER THE SOURCE LOOKED LIKE. A reasoning block wraps for its own reasons —
  // lists, indentation, a blank line between steps — and taking the first LINE of it showed a
  // fragment ("Let me") where the sentence continued on the next one.
  //
  // NO LENGTH CAP. The row is a fixed width and the text is clipped by the stylesheet, which knows
  // how much room there actually is; slicing at 40 characters appended "…" to a line that had
  // hundreds of pixels left to fill.
  return pick.replace(/\s+/g, ' ').replaceAll('**', '').trim();
}

/**
 * Rewrite a reasoning row in place: the label and the one-line preview, nothing else.
 *
 * The disclosure state and the element itself survive, which is what keeps the preview's scroll
 * position from restarting on every chunk.
 */
function updateThinkRow(row, text, running) {
  row.classList.toggle('running', !!running);
  const label = row.querySelector('.think-label');
  if (label) label.textContent = running ? t('chat.thinkingNow') : t('chat.thought');

  const summary = thinkSummary(text, running);
  const head = row.querySelector('.think-head');
  const box = row.querySelector('.think-summary');

  if (!summary) {
    if (box) { const dot = row.querySelector('.think-dot'); if (dot) dot.remove(); box.remove(); }
    return;
  }

  if (!box) {
    // The first words arrived: add the separator and the preview where they belong.
    if (head) head.appendChild(el('span', 'think-dot'));
    const made = el('span', 'think-summary');
    made.appendChild(el('span', '', summary));
    if (head) head.appendChild(made);
    if (running) made.dataset.tail = '1';
    return;
  }

  const inner = box.firstElementChild;
  if (inner && inner.textContent !== summary) inner.textContent = summary;
  if (running) box.dataset.tail = '1';
}
/**
 * Push a reasoning preview to its tail, now that it is in the document and has widths.
 */
function alignThinkTail(row) {
  const box = row && row.querySelector('.think-summary[data-tail]');
  const inner = box && box.firstElementChild;
  if (!box || !inner || !box.isConnected) return;
  const over = inner.scrollWidth - box.clientWidth;
  inner.style.transform = over > 0 ? `translateX(-${over}px)` : '';
}
/**
 * One reasoning row: a disclosure that is a single line until it is opened.
 *
 * A ROW, NOT A CARD, and a fixed height while collapsed. That is what makes it sit beside the tool
 * cards instead of pushing them around: a block that grows with its content moves everything below
 * it on every chunk, which is what made a streaming turn look like it was redrawing the page.
 */
function thinkRow(text, running) {
  const row = el('div', 'think-row' + (running ? ' running' : ''));
  const head = el('div', 'think-head');
  head.setAttribute("role", "button");
  head.setAttribute("tabindex", "0");
  head.setAttribute("aria-expanded", "false");
  // The icon, the label, a separator dot, then the summary. The dot separates a label from
  // prose without drawing a border, which is what a two-column row would otherwise need.
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("class", "think-icon");
  icon.setAttribute("aria-hidden", "true");
  const spark = document.createElementNS("http://www.w3.org/2000/svg", "path");
  // A spark: it says "reasoning" without drawing a picture of a brain.
  spark.setAttribute("d", "M8 2.5l1.4 3.6 3.6 1.4-3.6 1.4L8 12.5 6.6 8.9 3 7.5l3.6-1.4z");
  icon.appendChild(spark);
  head.appendChild(icon);
  head.appendChild(el("span", "think-label", running ? t("chat.thinkingNow") : t("chat.thought")));
  const summary = thinkSummary(text, running);
  if (summary) {
    head.appendChild(el("span", "think-dot"));
    const box = el("span", "think-summary");
    const inner = el("span", "", summary);
    box.appendChild(inner);
    head.appendChild(box);
    // THE TAIL IS WHAT IS BEING SAID. The line grows to the right, so the part worth reading is
    // the end. The offset is applied by `alignThinkTail` once the row is in the document: a
    // measurement taken here reads zero, because an element outside the layout has no widths.
    if (running) box.dataset.tail = '1';
  }

  // FOUR LEVELS, EACH WITH ONE JOB: the shell is the track, the inner is what the track clips, the body
  // scrolls, and the pad carries the inset. A padded box cannot reach zero height, which is why a closed
  // row used to show its first line.
  const bodyShell = el("div", "think-body-shell");
  const bodyInner = el("div", "think-body-inner");
  const bodyBox = el("div", "think-body");
  const bodyPad = el("div", "think-pad");
  bodyBox.appendChild(bodyPad);
  bodyInner.appendChild(bodyBox);
  bodyShell.appendChild(bodyInner);
  // BUILT ON FIRST OPEN. This row is rebuilt for every reasoning chunk, and parsing the whole
  // block each time blocked the main thread for the length of the thinking — see the note above.
  let bodyBuilt = false;
  const buildBody = () => {
    if (bodyBuilt) return;
    bodyBuilt = true;
    // THE FULL BLOCK, as Markdown like every other reply: reasoning is written in the same
    // notation, and showing it as raw text made a list of steps look like a typo.
    try { bodyPad.appendChild(cachedMarkdown(String(text || ""))); }
    catch { bodyPad.textContent = String(text || ""); }
  };

  // OPEN WHERE THE READER LEFT IT. A row rebuilt for a message they had opened starts open: the
  // transcript repaints on every chunk, and a block that closed itself on the next token read as the
  // window undoing the click.
  if (row._message && row._message._thinkOpen) {
    row.classList.add('expanded');
    head.setAttribute('aria-expanded', 'true');
    buildBody();
  }

  const toggle = () => {
    const open = row.classList.toggle("expanded");
    // THE BODY IS BUILT BEFORE THE FIRST FRAME of the opening animation, so the height it is growing
    // into is the height it will have.
    if (open) buildBody();
    // THE READER'S OWN CLICK WINS, and it is remembered. Nothing folds a block on its own any more —
    // a block that closed itself a second after being opened reads as the window undoing the click.
    row.dataset.byReader = open ? '1' : '';
    if (row._message) row._message._thinkOpen = open;
    head.setAttribute("aria-expanded", open ? "true" : "false");
  };
  head.addEventListener("click", toggle);
  head.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
  });
  row.appendChild(head);
  row.appendChild(bodyShell);
  return row;
}

/**
 * The one-line reason a failed call names, or '' when there is nothing to say.
 *
 * The prefixes are the same contract `src/tool-status.js` uses on the CLI side: they are the
 * tools' own returned strings, so this reads that contract rather than guessing at it again.
 */
const FAIL_PREFIX = /^(Error\b|\[error:|Cannot read:|Edit rejected:|Command cannot be empty\b|Path outside workspace\b|ENOENT\b|EACCES\b|EPERM\b|EISDIR\b|ENOTDIR\b)/i;

function failureLine(text) {
  const trimmed = String(text == null ? '' : text).trim();
  if (!trimmed) return '';
  const first = trimmed.split('\n')[0].trim();
  if (!FAIL_PREFIX.test(trimmed)) {
    // A non-zero exit is a failure too, and its reason is whatever the command itself printed.
    return /\[exit code:\s*(?!0\])/.test(trimmed) ? first : '';
  }
  return first.replace(/^\[error:\s*/i, '').replace(/\]$/, '').trim();
}

function renderTool(tool, isNew = false) {
  // The CLI decides failure with the same predicate the terminal uses and puts the answer on
  // the event as `failed`; a local regex here would be a second, subtly different list. The old
  // one missed "Edit rejected:", so a refused edit wore a green dot over text saying it refused.
  const status = tool.failed ? 'err' : tool.status;
  // A FAILED CALL OPENS ITSELF. The reason is the only thing worth reading on that row, and a
  // folded card means noticing a red dot and clicking to learn what went wrong — which is not
  // what anyone does while a turn is still streaming. An explicit `open: false` still wins, so a
  // reader who collapsed it keeps it collapsed on the next repaint.
  const open = tool.open === false ? false : (tool.open || !!tool.failed);
  // ONLY A ROW THAT JUST ARRIVED ANIMATES. A full rebuild repaints every card, and a card fading
  // in because the list was redrawn says the tool ran again — which it did not.
  // A CARD THAT IS BUILT ALREADY OPEN DOES NOT ANIMATE. It is not opening; it was always that way, and
  // the rebuilt copy has to look identical to the one it replaced.
  const card = el('div', 'tool' + (open ? ' open settled' : '') + (isNew ? ' is-new' : '') + (status ? ' st-' + status : ''));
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
  // THE SHAPE SAYS WHICH TOOL BEFORE THE WORD IS READ. A column of twenty cards is scanned, not read, and the
  // eye finds a pen faster than it finds the word "编辑".
  sum.appendChild(toolIcon(tool.name));
  sum.appendChild(el('span', 'tool-kind', label.verb));
  sum.appendChild(el('span', 'tool-name', label.target || tool.name));
  if (counts.add) sum.appendChild(el('span', 'tool-counts tool-add', t('tool.added', { n: counts.add })));
  if (counts.del) sum.appendChild(el('span', 'tool-counts tool-del', t('tool.removed', { n: counts.del })));
  // A FAILURE SAYS WHY ON THE SUMMARY ROW. The reason lives in the card body, which a reader who
  // folded the card — or who is scanning a column of cards — never sees, so "编辑" over a red dot
  // named the tool that failed without naming what went wrong.
  if (status === 'err') {
    const why = failureLine(tool.output);
    if (why) {
      const note = el('span', 'tool-fail', why);
      note.title = why;
      sum.appendChild(note);
    }
  }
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
// THE CARD'S COPY BUTTON, an SVG icon like every other button in the window. Words ("copy"/"ok")
// were the interim answer to a glyph that fonts may lack; the drawn icon is the real answer — the
// same stroke language, round caps, and it cannot render as a box.
  const copyText = tool.diff ? (tool.diff.raw || tool.output || '') : (tool.output || '');
  if (String(copyText).trim()) {
    const copy = el('button', 'tool-copy');
    copy.type = 'button';
    copy.title = t('tool.copy');
    copy.appendChild(msgIcon('copy'));
    copy.addEventListener('click', async (e) => {
      e.stopPropagation();
      // THROUGH THE MAIN PROCESS. `navigator.clipboard` throws "Document is not focused" when the
      // window is not the focused one, and this catch turned that into a quiet "!" — a button that
      // had failed looked exactly like one that had done nothing.
      if (await copyToClipboard(String(copyText))) {
        copy.replaceChildren(msgIcon('check'));
        copy.classList.add('done');
      } else {
        copy.classList.add('failed');
      }
      setTimeout(() => {
        copy.replaceChildren(msgIcon('copy'));
        copy.classList.remove('done', 'failed');
      }, 1400);
    });
    sum.appendChild(copy);
  }

  // THE DISCLOSURE ANGLE, drawn by CSS (.tool-chevron::after) — an empty span that carries the
  // rotation state, never a typed character.
  sum.appendChild(el('span', 'tool-chevron'));
  // The toggle starts from what is ON SCREEN, not from the stored flag: a failed card renders open
  // while `tool.open` is still undefined, so `!tool.open` would keep it open on the first click.
  sum.addEventListener('click', () => {
    tool.open = !card.classList.contains('open');
    // FROM HERE ON THIS CARD MAY ANIMATE: it is being opened by a reader, not repainted.
    card.classList.remove('settled');
    card.classList.toggle('open', tool.open);
  });
  card.appendChild(sum);

  const detail = el('div', 'tool-detail');
  // THE SCROLLER IS A CHILD of the animated track: the track clips the height, this box owns the
  // padding and the scrollbar.
  const detailScroll = el('div', 'tool-detail-scroll');
  detail.appendChild(detailScroll);
  // The GUI shows what a tool DID, not the CLI's receipt text. Write carries the content
  // in its args; Read/Bash carry it in output. Edit uses the structured diff above.
  const name = tool.name || '';
  let detailSource = tool.output;
  let detailArgs = tool.args;
  // A FAILED CALL SHOWS WHAT IT SAID, not what it was asked to do.
  //
  // The two branches below replace the body with the ARGUMENT — a Write's content, a Bash command — because that
  // is what a successful call produced. On a failure the argument is not the answer: a rejected Write drew the
  // file it wanted to write and the reason it was refused appeared nowhere on the card. The reason comes first,
  // and the argument is only a fallback for a tool that returned nothing at all.
  const failed = tool.failed === true || status === 'err';
  if (failed && String(tool.output || '').trim()) {
    detailSource = tool.output;
    detailArgs = tool.args;
  } else {
    if (!tool.diff && name === 'Write' && tool.args && tool.args.content != null) {
      detailSource = tool.args.content;
      detailArgs = { ...tool.args, path: tool.args.path };
    }
    if (!tool.diff && /^(Edit|NotebookEdit)$/.test(name) && !failed) detailSource = '';
    if (!tool.diff && name === 'Bash') detailSource = String(tool.output || '').replace(/\n?\[exit code: \d+\]\s*$/, '');
  }
  // THE COMMAND, AS THE FIRST LINE OF ITS OWN OUTPUT.
  //
  // A page of output with nothing above it does not say what produced it, and the summary row
  // truncates the command to whatever fits. Writing it INTO the output means it is the first
  // line of the detail — so it scrolls with what it produced, and the copy button copies it
  // along with the result, which is what someone reproducing it needs.
  //
  // `>` is how a shell marks a command, and the terminal prints it this way too.
  if (!tool.diff && name === 'Bash' && tool.args && typeof tool.args.command === 'string' && tool.args.command.trim()) {
    const cmdLine = String(tool.args.command).replace(/\r?\n/g, " ").trim();
    detailSource = `> ${cmdLine}\n` + String(detailSource || "");
  }
  // NOTHING TO SHOW IS A STATE, NOT A BUG. An Edit whose diff is drawn has no body text at all — the same
  // for any tool whose output is a receipt rather than content. An empty `<pre>` under it would draw a
  // strip of padding with nothing in it, which reads as a rendering failure.
  const plain = tool.diff
    ? renderDiff(tool.diff)
    : (String(detailSource || '').trim() ? renderPlain(detailSource, detailArgs) : null);
  // ONLY-OFF ON A LONG LOG. A build failure is one line inside two hundred, and the card offers no
  // way to find it beyond scrolling. The marks the render already left are the whole mechanism:
  // a class on the card hides every line without one, and nothing is re-parsed.
  if (plain && !tool.diff && plain.querySelector && plain.querySelector('[data-err]')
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
    detailScroll.appendChild(only);
  }
  if (plain) detailScroll.appendChild(plain);
  // ReadMediaFile attaches a real image; show it in the card.
  let mediaCount = 0;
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
      detailScroll.appendChild(media);
      mediaCount++;
    }
  }
  // NOTHING TO SHOW MEANS NOTHING TO OPEN.
  //
  // The card used to append the detail box regardless, so a tool with no body — a successful Write, an Edit whose
  // diff is drawn in the summary row — still offered a chevron. Clicking it opened a strip of padding with nothing
  // in it, which reads as a card that failed to render. A row with nothing behind it now says so by not offering.
  const hasBody = !!(plain || mediaCount);
  if (hasBody) card.appendChild(detail);
  else {
    card.classList.add('no-detail');
    if (tool.open) { tool.open = false; card.classList.remove('open'); }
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
      // A GAP IS NOT A ROW. The unchanged lines it stands for were elided, and the rows around it
      // already say what happened — a blank row between them reads as a missing result, and a mark
      // in the margin reads as a scrollbar handle that belongs to no scrollbar. The terminal does
      // the same (see src/rows-tool-result.js).
      if (row.type === 'gap') continue;
      const kind = row.type === 'add' ? 'add' : row.type === 'del' ? 'del' : 'ctx';
      const line = el('div', 'diff-row ' + kind);
      line.appendChild(el('span', 'diff-num', row.no == null ? '' : String(row.no)));
      line.appendChild(el('span', 'diff-sign', kind === 'add' ? '+' : kind === 'del' ? '-' : ' '));
      line.appendChild(el('span', 'diff-text', row.text == null ? '' : String(row.text)));
      box.appendChild(line);
    }
  };
  // THE ROWS ARE COMPUTED ONCE PER DIFF. A running turn rebuilds this card on every chunk, and each
  // rebuild asked the main process to diff the same two strings again — a round trip per frame for an
  // answer that cannot change. The result is kept on the diff object itself, which the tool carries.
  if (Array.isArray(diff.rows)) { paint(diff.rows); return box; }
  if (Array.isArray(diff._rows)) { paint(diff._rows); return box; }
  if (!diff._rowsPromise && window.hncode && window.hncode.diff) {
    diff._rowsPromise = window.hncode.diff.rows(diff)
      .then((rows) => {
        diff._rows = Array.isArray(rows) ? rows : [];
        return diff._rows;
      })
      .catch(() => { diff._rowsPromise = null; return []; });
  }
  if (diff._rowsPromise) {
    diff._rowsPromise.then((rows) => {
      // THE ELEMENT MAY HAVE BEEN REPLACED by a rebuild while this waited. Painting it would be painting
      // something nobody can see; the next rebuild reads `diff._rows` and draws straight away.
      if (box.isConnected) paint(rows);
    });
  }
  return box;
}

/** Lines that name a failure, in the shapes CLI tools actually print them. ASCII only: a failure glyph in the
 *  pattern matches tool output that PRINTS the glyph rather than a failure, and reads as noise. */
const ERROR_LINE = /\b(error|failed|failure|fatal|exception|traceback|cannot|refused|denied|panic)\b|\bexit code [1-9]|ERR!/i;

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
// ONE OBSERVER FOR THE WHOLE WINDOW. Creating one per card would trade the IPC queue for a
// callback list with the same cardinality.
let highlightObserver = null;

function annotateWithCliHighlight(pre, text, filePath) {
  pre.textContent = '';
  const lines = text.split('\n');
  for (const line of lines) pre.appendChild(el('span', '', line + '\n'));
  // A LONG LISTING IS ALREADY LEGIBLE AS TEXT, and colouring it costs a round trip plus a span
  // per token run.
  if (lines.length > 400) return;

  const run = () => {
    // THE CARD MAY BE COLLAPSED, and that is fine: a `pre` that is not in the document still gets
    // coloured, and the colour is there when the card is opened. The old `isConnected` guard treated
    // "not yet visible" as "replaced", so a folded card was never highlighted at all.
    if (!pre.isConnected && pre.dataset.painted === '1') return;
    // The PATH goes over the wire, not a resolved language: main owns the name->language table,
    // and a profile object does not survive IPC. The THEME goes too — the palette is per theme.
    window.hncode.highlight.lines(lines, filePath, document.documentElement.dataset.theme || 'dark').then((coloured) => {
      if (!coloured || !pre.isConnected) return;
      pre.textContent = '';
      for (const runs of coloured) {
        // THE GUTTER IS ITS OWN COLOUR. A Read listing arrives as `<number>\t<code>` and the number was
        // coloured like the code — bright ink, where a line number is a mark in the margin. An Edit's diff
        // already draws its numbers dim (`--code-gutter`), so the two kinds of card disagreed about what a
        // gutter looks like.
        let atLineStart = true;
        for (const piece of runs) {
          let text = String(piece.text == null ? '' : piece.text);
          if (atLineStart && text) {
            const m = /^\s*\d+\t/.exec(text);
            if (m) {
              pre.appendChild(el('span', 'code-gutter', m[0].slice(0, -1)));
              text = text.slice(m[0].length);
            }
            atLineStart = false;
          }
          if (!text) continue;
          const span = el('span', '', text);
          if (piece.color) span.style.color = piece.color;
          if (piece.bold) span.style.fontWeight = '600';
          pre.appendChild(span);
          if (text.includes('\n')) atLineStart = true;
        }
        pre.appendChild(document.createTextNode('\n'));
      }
    }).catch(() => { /* the plain paint stays */ });
  };

  // A CARD THAT IS NEVER SCROLLED TO IS NEVER COLOURED. That is the point: the request is only
  // worth making when the card is near the viewport, and a conversation has far more history than
  // screen.
  const chat = pre.closest('#chatBody');
  // A FOLDED CARD HAS NO POSITION, so an observer would never fire for it. Those run now; a card in a
  // long transcript still waits until it is near the viewport, which is what the observer is for.
  if (!chat || !pre.isConnected || typeof IntersectionObserver === 'undefined') { run(); return; }
  if (!highlightObserver) {
    highlightObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        highlightObserver.unobserve(e.target);
        const job = e.target._highlightJob;
        e.target._highlightJob = null;
        if (job) job();
      }
    }, { root: chat, rootMargin: '600px' });
  }
  pre._highlightJob = run;
  pre._highlightLines = lines;
  highlightObserver.observe(pre);
}

function scrollToBottom() {
  const body = $('#chatBody');
  body.scrollTop = body.scrollHeight;
}



// ---- collaboration -----------------------------------------------------------------------------
//
// ONE CONVERSATION, TWO WINDOWS. The server owns the turn and the model; whoever joins follows it and can act
// on it. Every event arrives through the same turn-event channel the local server uses, so nothing below draws
// anything new — this is the same transcript with a different transport.
//
// While joined, an op goes to the peer instead of this machine's server. The model is the server's to decide,
// which is why the chip follows rather than offering a choice.
let collab = null;   // { info, sessionId, model, effort, title } while joined
let shareState = null;

// WHO IS HERE, as the server has it. The names are what the readers typed, and the list is the answer to "who
// else is in this conversation" — which is the only thing the session-info sheet is for.
let collabPeople = [];

// A NAME, KEPT LOCALLY. The other window has to attribute a line to somebody, and "the other window" is not
// that. It lives here rather than on the server: the server does not know who is at the keyboard.
const PEER_NAME_KEY = 'hncode.collab.name';

function peerDisplayName() {
  try { return String(localStorage.getItem(PEER_NAME_KEY) || '').trim(); } catch { return ''; }
}

/**
 * Store the name shown to the other window.
 *
 * The server keeps the roster, so the name is told to it as well — a name that only this window knows is a name
 * nobody else can attribute a line to.
 */
function setPeerDisplayName(name) {
  const v = String(name || '').trim().slice(0, 40);
  try { localStorage.setItem(PEER_NAME_KEY, v); } catch { /* a storage that refuses keeps nothing */ }
  // TELL BOTH SIDES. The window that is hosting asks its own server; the window that joined asks the host,
  // which keeps the list the conversation is about.
  window.hncode.collab.setName(v).catch(() => { /* nobody is listening yet */ });
  return v;
}

/**
 * Who is in this conversation.
 *
 * THE SERVER'S LIST, not a guess made from what this window happens to know. The server sees every connection,
 * so it is the only place the roster can be complete — a window that listed its own idea of who was there was
 * always exactly one person short.
 */
function openCollabInfo() {
  const sheet = $('#collabInfoSheet');
  if (!sheet) return;
  const list = $('#ciPeople');
  if (list) {
    list.textContent = '';
    // THE READER IS IN THE LIST TOO. The server knows them by the name they typed, and a roster that omits the
    // person reading it is a roster with a hole in it.
    const me = peerDisplayName();
    const rows = collabPeople.length ? collabPeople : [{ name: me }];
    let seenMe = false;
    for (const p of rows) {
      const who = String(p.name || '').trim();
      const mine = me && who.toLowerCase() === me.toLowerCase();
      if (mine) seenMe = true;
      const row = el('div', 'ci-person' + (mine ? ' me' : ''));
      row.appendChild(el('span', 'ci-name', who || t('collab.unnamed')));
      row.appendChild(el('span', 'ci-role', mine ? t('collab.thisWindow') : t('collab.peer')));
      list.appendChild(row);
    }
    if (!seenMe && me) {
      const row = el('div', 'ci-person me');
      row.appendChild(el('span', 'ci-name', me));
      row.appendChild(el('span', 'ci-role', t('collab.thisWindow')));
      list.appendChild(row);
    }
    if (!rows.length) {
      list.appendChild(el('div', 'ci-person', t('collab.nobody')));
    }
  }
  sheet.hidden = false;
}

$('#collabInfoBtn')?.addEventListener('click', openCollabInfo);
$('#collabInfoBtnTop')?.addEventListener('click', openCollabInfo);
$('#collabInfoClose')?.addEventListener('click', () => { $('#collabInfoSheet').hidden = true; });
$('#collabInfoSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#collabInfoSheet')) $('#collabInfoSheet').hidden = true;
});

// ---- undo ---------------------------------------------------------------------------------------
//
// THE CONVERSATION GOES BACK, AND THE FILES WITH IT. The server does the work; this sheet is the choice and the
// confirmation, because what it does cannot be done twice in the other direction.
let undoPicks = [];     // the real prompts, oldest first, as the server counted them
let undoChosen = null;  // the index the reader has picked, or null

/** The prompt's first line, the way a picker labels a choice. */
function undoLabel(m) {
  const text = String((m && (m.content ?? m.text)) || '').replace(/\s+/g, ' ').trim();
  return text.length > 64 ? text.slice(0, 61) + '…' : (text || t('undo.emptyPrompt'));
}

/**
 * A prompt the reader actually typed.
 *
 * THE SERVER HAS THE REAL PREDICATE and uses it when it rewinds; this one only has to be good enough to label the
 * choices, so it drops the obvious harness rows — system reminders and compaction handoffs — rather than importing
 * the terminal's parser into the window.
 */
function isRealUserPromptGui(m) {
  if (!m || m.role !== 'user') return false;
  const s = String(m.content ?? m.text ?? '');
  if (!s.trim()) return false;
  return !/<system-reminder>/.test(s.slice(0, 80)) && !s.startsWith('[hncode]');
}

function paintUndoList() {
  const list = $('#undoList');
  if (!list) return;
  list.textContent = '';
  if (!undoPicks.length) {
    list.appendChild(el('div', 'undo-empty', t('undo.nothing')));
    $('#undoGo').disabled = true;
    return;
  }
  // NEWEST FIRST, so "the last thing that happened" is the first row the eye meets. The count the server needs is
  // how many prompts the rewind drops, which is the position from the end — not the row's index in this list.
  for (let i = undoPicks.length - 1; i >= 0; i--) {
    const row = el('button', 'undo-row' + (i === undoChosen ? ' on' : ''));
    row.type = 'button';
    row.appendChild(el('span', 'undo-row-label', undoLabel(undoPicks[i])));
    const drops = undoPicks.length - i;
    row.appendChild(el('span', 'undo-row-sub', t('undo.drops', { n: drops })));
    row.addEventListener('click', () => { undoChosen = i; paintUndoList(); paintUndoConfirm(); });
    list.appendChild(row);
  }
}

/** The confirmation line, and the buttons that become real once a row is picked. */
function paintUndoConfirm() {
  const box = $('#undoConfirm');
  const go = $('#undoGo');
  const edit = $('#undoEdit');
  if (!box || !go) return;
  if (undoChosen == null) { box.hidden = true; go.disabled = true; if (edit) edit.disabled = true; return; }
  const drops = undoPicks.length - undoChosen;
  box.hidden = false;
  go.disabled = false;
  if (edit) edit.disabled = false;
  box.textContent = t('undo.confirm', { n: drops });
}

/**
 * The prompt the picked row holds, WHOLE. `undoLabel` truncates for display; edit wants the
 * real text, which is what the reader wrote and what they expect to get back.
 */
function undoPromptText(m) {
  return String((m && (m.content ?? m.text)) || '');
}

/** Put a prompt back into the composer, whichever of the two is on screen. */
function restorePromptToComposer(text) {
  const box = $('#newPane').hidden ? $('#prompt') : $('#newPrompt');
  if (!box) return;
  box.value = text;
  box.style.height = '';
  box.focus();
  box.setSelectionRange(text.length, text.length);
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

function openUndoSheet() {
  if (!state.currentId) { showContextNotice(t('sessions.renameNeedsSession')); return; }
  undoChosen = null;
  // THE PROMPTS COME FROM THE SERVER, not from what this window has drawn. A resumed conversation was loaded
  // from disk, and the transcript on screen may be the tail of a much longer record.
  window.hncode.sessions.read(state.currentId).then((full) => {
    undoPicks = (full && Array.isArray(full.messages) ? full.messages : []).filter(isRealUserPromptGui);
    paintUndoList();
    paintUndoConfirm();
  }).catch(() => { undoPicks = []; paintUndoList(); });
  $('#undoSheet').hidden = false;
}

$('#undoCancel')?.addEventListener('click', () => { $('#undoSheet').hidden = true; });
$('#undoSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#undoSheet')) $('#undoSheet').hidden = true;
});
$('#undoGo')?.addEventListener('click', () => {
  if (undoChosen == null || !state.currentId) return;
  const drops = undoPicks.length - undoChosen;
  const go = $('#undoGo');
  go.disabled = true;
  window.hncode.turn.undo(state.currentId, drops).then((r) => {
    $('#undoSheet').hidden = true;
    if (r && r.error) { showContextNotice(t('undo.failed', { msg: r.error })); return; }
    showContextNotice(t('undo.done', { n: r && r.count ? r.count : drops, note: (r && r.note) || '' }));
    if (r && Array.isArray(r.messages)) {
      // RELOAD THE CONVERSATION THE WAY A RESUMED ONE IS LOADED.
      //
      // A hand-built map threw away everything a message carries besides its prose — the tool calls, their
      // arguments, the diffs, the reasoning blocks — so a rewound transcript came back as a wall of plain text
      // with every card missing. `openSession` is the one path that rebuilds all of it, and a mid-turn rewind has
      // already been refused, so there is nothing here for it to stop.
      openSession(state.currentId, { keepQueue: true })
        .catch(() => { /* the notice already said the rewind happened */ });
    }
  }).catch(() => {
    go.disabled = false;
    showContextNotice(t('undo.failed', { msg: '' }));
  });
});

/**
 * EDIT, not just rewind. The picked prompt comes back into the composer AND the turns after it are
 * dropped — the codex backtrack shape: "I misspoke, let me say it again" is one decision, and making
 * the reader rewind first and retype second loses what they wrote.
 */
$('#undoEdit')?.addEventListener('click', () => {
  if (undoChosen == null || !state.currentId) return;
  const drops = undoPicks.length - undoChosen;
  const prompt = undoPromptText(undoPicks[undoChosen]);
  const go = $('#undoGo');
  const edit = $('#undoEdit');
  go.disabled = true;
  if (edit) edit.disabled = true;
  window.hncode.turn.undo(state.currentId, drops).then((r) => {
    $('#undoSheet').hidden = true;
    if (r && r.error) { showContextNotice(t('undo.failed', { msg: r.error })); return; }
    if (r && Array.isArray(r.messages)) {
      openSession(state.currentId, { keepQueue: true })
        .then(() => restorePromptToComposer(prompt))
        .catch(() => { /* the rewind still happened; the prompt is in the notice below */ });
    }
    showContextNotice(t('undo.editDone', { n: r && r.count ? r.count : drops }));
  }).catch(() => {
    go.disabled = false;
    if (edit) edit.disabled = false;
    showContextNotice(t('undo.failed', { msg: '' }));
  });
});

/**
 * ESC BACKTRACK, the codex shape: the first Esc primes it (and the footer hint says so), the second
 * opens this sheet. A reader who missespoke reaches it in two keystrokes instead of remembering that
 * a rewind button exists somewhere.
 */
let backtrackPrimed = null;   // the timer that un-primes, or null

function primeBacktrack() {
  if (backtrackPrimed) return false;
  if (!$('#newPane').hidden) return false;     // nothing to backtrack on an empty session
  if (!state.currentId) return false;
  backtrackPrimed = setTimeout(() => { backtrackPrimed = null; paintBacktrackHint(false); }, 2500);
  paintBacktrackHint(true);
  return true;
}

/** The composer's hint line, primed or not. Reuses the mic-note slot to avoid a new row. */
function paintBacktrackHint(on) {
  const note = $('#micNote');
  if (!note) return;
  note.textContent = on ? t('undo.primed') : '';
  note.hidden = !on;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.repeat) return;
  // A sheet owns Escape first — every one of them answers it — so backtrack only primes from the plain
  // view, where nothing else is waiting for the key.
  const anySheet = ['#undoSheet', '#confirmSheet', '#panelSheet', '#pickSheet', '#editorSheet',
    '#keysSheet', '#captureSheet', '#collabChatSheet', '#collabInfoSheet']
    .some((sel) => { const n = $(sel); return n && !n.hidden; });
  if (anySheet || state.activeTurn) return;
  if (backtrackPrimed) {
    clearTimeout(backtrackPrimed);
    backtrackPrimed = null;
    paintBacktrackHint(false);
    e.preventDefault();
    openUndoSheet();
  } else if (primeBacktrack()) {
    e.preventDefault();
  }
}, true);

// THE ROOM, IN A SHEET. The lines themselves are drawn in the transcript; this is where a reader goes to read
// them and to say one.
function openCollabChat() {
  const sheet = $('#collabChatSheet');
  if (!sheet) return;
  paintChatSheet();
  sheet.hidden = false;
  $('#collabChatInput')?.focus();
}

$('#collabChatBtn')?.addEventListener('click', openCollabChat);
$('#collabChatClose')?.addEventListener('click', () => { $('#collabChatSheet').hidden = true; });
$('#collabChatSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#collabChatSheet')) $('#collabChatSheet').hidden = true;
});

/** The rail row for the joined conversation, above this machine's own sessions. */
function paintJoinedRow(list) {
  if (!collab) return;
  const row = el('div', 'session collab-row' + (state.currentId === collab.sessionId ? ' active' : ''));
  row.setAttribute('role', 'option');
  row.tabIndex = 0;
  row.appendChild(el('div', 'session-title', collab.title || t('collab.peerSession')));
  row.appendChild(el('div', 'session-preview', t('collab.joinedHint', { host: collab.info.host || '' })));
  row.appendChild(el('div', 'session-meta', t('collab.remoteMeta')));
  row.addEventListener('click', () => { openSession(collab.sessionId).catch(() => { /* the rail keeps its rows */ }); });
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
  });
  list.appendChild(row);
}

/** The model chip follows the server's choice while joined. */
function paintCollabChip() {
  if (!collab) return;
  for (const nameId of ['#modelName', '#newModelName', '#settingsModelName']) {
    const n = $(nameId);
    if (n && collab.model) n.textContent = collab.model;
  }
  for (const id of ['#modelChip', '#newModelChip', '#settingsModelChip']) {
    const c = $(id);
    if (c) c.title = t('collab.modelFollows');
  }
}

/** Paint the panel from whatever this window knows. */
function paintCollabPanel() {
  // THREE STATES, THREE PANELS. Idle offers one button; sharing shows what a peer needs; joined shows who this
  // is. A single form that toggled individual pieces left the reader unable to tell which state they were in.
  const idle = $('#collabShareIdle');
  const live = $('#collabShareLive');
  if (idle) idle.hidden = !!shareState;
  if (live) live.hidden = !shareState;

  const joined = $('#collabJoinedField');
  if (joined) joined.hidden = !collab;
  if (collab) {
    const txt = $('#collabJoinedText');
    if (txt) txt.textContent = t('collab.joinedText', { host: collab.info.host || '', port: String(collab.info.port || '') });
  }

  // BEFORE THE EARLY RETURN: the room is visible while sharing OR joined, and the sharing half of this function
  // returns early when there is nothing to share.
  paintChat();

  // THE TITLE-BAR BUTTONS APPEAR ONLY WHEN THERE IS A ROOM. Two buttons for a conversation nobody else is in are
  // two controls that open an empty sheet, and a window full of controls that do nothing is a window nobody
  // trusts.
  const hasRoom = !!shareState || !!collab;
  const chatBtn = $('#collabChatBtn');
  const infoBtn = $('#collabInfoBtnTop');
  if (chatBtn) chatBtn.hidden = !hasRoom;
  if (infoBtn) infoBtn.hidden = !hasRoom;

  if (!shareState) return;

  // THE ADDRESS A PEER USES, in order of reach: the public address the router gave us, then what the reader
  // typed, then the interface address — which only works on the same network.
  const addrs = $('#collabAddresses');
  const fwd = shareState.forward || {};
  if (addrs) {
    const port = shareState.port || '';
    // THE ADDRESS COMES FROM THE PROTOCOL THAT ANSWERED. `external` already carries the port when the gateway
    // chose a different one, so it is used as-is.
    if (fwd.state === 'open' && fwd.external) addrs.textContent = fwd.external.includes(':') ? fwd.external : fwd.external + ':' + port;
    else if (shareState.publicHost) addrs.textContent = shareState.publicHost + ':' + port;
    else if (shareState.addresses && shareState.addresses.length) addrs.textContent = shareState.addresses.map((ip) => ip + ':' + port).join('  ');
    else addrs.textContent = (shareState.host || '') + ':' + port;
  }
  // WHAT THE ROUTER DID, said plainly. A share that is only reachable from this LAN must not look like one that
  // works from anywhere — the reader would send a link that silently fails.
  const route = $('#collabRoute');
  if (route) {
    if (fwd.state === 'open') route.textContent = t('collab.forwardOpen', { via: fwd.via || '?', addr: fwd.external || '' });
    else if (fwd.state === 'asking') route.textContent = t('collab.forwardAsking');
    else if (fwd.state === 'closed') route.textContent = t('collab.forwardClosed', { why: fwd.error || '?' });
    else route.textContent = '';
    route.hidden = !route.textContent;
  }

  // HOW MANY ARE IN. A shared conversation with nobody in it looks exactly like one being used, and that is the
  // one thing a sharer wants to know.
  const peers = $('#collabPeers');
  if (peers) peers.textContent = String(shareState.peers || 0);

  // THE TOKEN IS NEVER SHOWN: the link carries it, and it is the only thing that has to.
  // WHO THIS READER IS, so the roster has a name for this window before anybody joins.
  setPeerDisplayName(peerDisplayName());

  const link = $('#collabInviteLink');
  if (link) {
    window.hncode.collab.link({
      host: shareState.publicHost || (shareState.addresses && shareState.addresses[0]) || shareState.host || '127.0.0.1',
      port: shareState.port,
      token: shareState.token,
    }).then((url) => { link.value = url || ''; }).catch(() => { link.value = ''; });
  }
}

/** Read one message from the peer: what the panel and the rail need to know. */
function applyCollabInfo(info) {
  if (!collab || !info) return;
  collab.sessionId = info.sessionId || collab.sessionId;
  collab.title = info.title || '';
  collab.model = info.model || '';
  collab.effort = info.effort || '';
  // THE ROSTER COMES WITH THE INFO, so the sheet opens filled in rather than empty.
  if (Array.isArray(info.people)) collabPeople = info.people;
  paintCollabChip();
  paintCollabPanel();
  renderSessions();
}

$('#openCollab')?.addEventListener('click', () => {
  showPage('collab');
  paintCollabPanel();
});

// ---- sharing: what this window says about itself -------------------------------------------
//
// ASKED ONCE AND REMEMBERED. A name, a port and the address the internet sees are the same on the next share,
// so the sheet opens with them filled in and the second share is one click.
const SHARE_PREFS_KEY = 'hncode.collab.share';

function sharePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(SHARE_PREFS_KEY) || '{}');
    return { name: String(raw.name || ''), port: String(raw.port || ''), publicHost: String(raw.publicHost || '') };
  } catch { return { name: '', port: '', publicHost: '' }; }
}

function saveSharePrefs(next) {
  try { localStorage.setItem(SHARE_PREFS_KEY, JSON.stringify(next)); } catch { /* a refusing storage keeps nothing */ }
}

async function openShareSheet() {
  const prefs = sharePrefs();
  const name = $('#csName');
  const port = $('#csPort');
  const host = $('#csPublicHost');
  const sheet = $('#collabShareSheet');
  if (sheet) sheet.hidden = false;

  // WHAT WAS TYPED LAST TIME WINS; the system account name fills the rest. The public address is never probed —
  // it is empty by default and only a reader who knows their network can fill it in.
  if (name) name.value = prefs.name || peerDisplayName();
  if (port) port.value = prefs.port;
  if (host) host.value = prefs.publicHost;

  // WHICH CONVERSATION THIS LINK OPENS. The dialog asked only how to reach this machine, so the reader handed out
  // an invitation without knowing what was on the other end of it — and a peer joined a room with nothing in it.
  const what = $('#csWhat');
  if (what) {
    const title = String(($('#convoTitle') || {}).textContent || '').trim();
    if (!state.currentId) what.textContent = t('collab.shareNoSession');
    else what.textContent = t('collab.shareWhat', {
      title: title || t('collab.shareUntitled'),
      n: (state.messages || []).length,
    });
  }

  if (name && !name.value) {
    try {
      const defaults = await window.hncode.collab.shareDefaults();
      if (defaults && defaults.name && !name.value) name.value = defaults.name;
    } catch { /* the field stays empty and the reader types a name */ }
  }
  if (name && !name.value) name.focus();
}

function closeShareSheet() {
  const sheet = $('#collabShareSheet');
  if (sheet) sheet.hidden = true;
}

$('#collabShareBtn')?.addEventListener('click', openShareSheet);
$('#csCancel')?.addEventListener('click', closeShareSheet);
$('#collabShareSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#collabShareSheet')) closeShareSheet();
});

$('#csStart')?.addEventListener('click', async () => {
  const name = String($('#csName').value || '').trim();
  const portRaw = String($('#csPort').value || '').trim();
  const publicHost = String($('#csPublicHost').value || '').trim();
  // A name is what the other window shows beside a line, so an empty one is replaced rather than sent blank.
  const finalName = setPeerDisplayName(name) || t('collab.you');
  saveSharePrefs({ name: finalName, port: portRaw, publicHost });

  const btn = $('#csStart');
  btn.disabled = true;
  try {
    shareState = await window.hncode.collab.share({
      port: portRaw ? Number(portRaw) : 0,
      publicHost,
      name: finalName,
      // WHICH CONVERSATION IS BEING SHARED. The server holds several and cannot guess which one this window is
      // showing; a peer that connected to the wrong one would be reading something nobody meant to share.
      sessionId: state.currentId || '',
    });
    if (shareState && shareState.error) {
      showContextNotice(t('collab.shareFailed', { msg: shareState.error }));
      shareState = null;
      return;
    }
    closeShareSheet();
    // THE ROUTER IS STILL BEING ASKED. `share_start` answers as soon as the listener binds, because the UPnP call
    // takes seconds and a dialog that waited would look frozen. One poll a few seconds later is what turns the
    // "asking" line into either the address that works from anywhere or the reason it does not.
    if (shareState && (shareState.forward || {}).state === 'asking') {
      setTimeout(async () => {
        const fresh = await window.hncode.collab.shareInfo().catch(() => null);
        if (fresh && (fresh.forward || {}).state !== 'asking') {
          shareState = fresh;
          paintCollabPanel();
        }
      }, 4000);
    }
  } catch (e) {
    showContextNotice(t('collab.shareFailed', { msg: (e && e.message) || e }));
  } finally {
    btn.disabled = false;
    paintCollabPanel();
  }
});

$('#collabStopShare')?.addEventListener('click', async () => {
  await window.hncode.collab.stopSharing().catch(() => { /* the server is gone, which also ends it */ });
  shareState = null;
  paintCollabPanel();
});

// THE LINK IS THE WHOLE INVITATION, packed into the URL, so the other window needs nothing typed.
$('#collabCopyLink')?.addEventListener('click', async () => {
  const shown = $('#collabInviteLink');
  const url = shown ? shown.value : '';
  if (!url) return;
  await copyToClipboard(url).then((ok) => { if (ok) showContextNotice(t('collab.linkCopied')); });
});

$('#collabLeaveBtn')?.addEventListener('click', async () => {
  await window.hncode.collab.leave().catch(() => { /* already gone */ });
  collab = null;
  shareState = null;
  chatLines = [];
  paintCollabPanel();
  renderSessions();
  showPage(null);
});

// ---- the room -----------------------------------------------------------------------------------
//
// LINES BETWEEN THE PEOPLE SHARING THIS SESSION, not messages to the model: nothing said here runs a turn. They
// travel through the same connection the transcript does, so they are as private as the conversation is.
let chatLines = [];

/** Whether a line addresses this reader, by name. */
function chatMentionsMe(line) {
  const me = peerDisplayName().toLowerCase();
  if (!me) return false;
  return Array.isArray(line.mentions) && line.mentions.includes(me);
}

/**
 * Draw the room's lines into the transcript.
 *
 * The rows are ordinary `.msg` rows — `.msg.user` is the filled bubble on the right, `.msg.assistant` the
 * outlined one on the left — so a line between two people and a reply from the model are the same kind of thing on
 * screen. A second set of rules for the same idea drifts the moment either changes.
 */
function paintChatRows() {
  const body = $('#chatBody');
  if (!body) return;
  // THE ROWS THAT BELONG TO THE ROOM ARE REMOVED FIRST. They are not in `state.messages`, so the transcript's
  // own rebuild does not know about them and would leave them behind as duplicates.
  for (const row of body.querySelectorAll('.collab-msg')) row.remove();
  const was = state._paintedChat || 0;
  const lines = chatLines.slice(-50);
  for (let i = 0; i < lines.length; i++) {
    const row = renderChatLine(lines[i]);
    // ONLY THE LINE THAT JUST ARRIVED MOVES. Everything before it is already on screen and was already
    // animated when it came; marking them again replays every entrance in the window.
    if (i === lines.length - 1 && lines.length > was) row.classList.add('is-new');
    body.appendChild(row);
  }
}

/**
 * The sheet's own list of what was said.
 *
 * The transcript shows the lines as they arrive; the sheet is where a reader goes to read them. It is the same
 * rows in the same bubbles, because a line that looks one way in the transcript and another in the sheet is two
 * different things to remember.
 */
function paintChatSheet() {
  const log = $('#collabChatSheetLog');
  if (!log) return;
  log.textContent = '';
  if (!chatLines.length) {
    log.appendChild(el('div', 'collab-chat-empty', t('collab.chatEmpty')));
    return;
  }
  for (const line of chatLines.slice(-50)) {
    log.appendChild(renderChatLine(line));
  }
  log.scrollTop = log.scrollHeight;
}

/**
 * Draw the room.
 *
 * The title-bar button's VISIBILITY belongs to `paintCollabPanel`, because that is the one that knows whether
 * this window is hosting or joined. What is left here is the two lists of lines.
 */
function paintChat() {
  paintChatRows();
  paintChatSheet();
  state._paintedChat = chatLines.length;
}

/**
 * Whether this line is this window's own, judged by the name it carries.
 *
 * THE NAME IS THE IDENTITY. There is no account behind a shared conversation, so two windows are told apart by
 * what their readers typed — which is why the name is asked before joining rather than invented.
 */
function chatIsMine(line) {
  const me = peerDisplayName().toLowerCase();
  if (!me) return false;
  return String(line.from || '').toLowerCase() === me;
}

/** Take one line from the room, from either side of the connection. */
function receiveChat(line) {
  if (!line || !line.text) return;
  if (chatLines.some((x) => x.id === line.id)) return;
  chatLines.push(line);
  if (chatLines.length > 200) chatLines.splice(0, chatLines.length - 200);
  paintChat();
  // A LINE THAT NAMES THIS READER IS ANNOUNCED, because the panel may not be on screen.
  if (chatMentionsMe(line)) {
    showContextNotice(t('collab.mentioned', { from: line.from || '?', text: String(line.text).slice(0, 80) }));
  }
}

async function sendChat() {
  const box = $('#collabChatInput');
  const text = String(box.value || '').trim();
  if (!text) return;
  // THE BOX IS EMPTIED ONLY ONCE THE LINE IS GONE. A line that failed to send used to vanish from the box as
  // well as from the room, so the reader had to type it again — and for a long message that is a real loss.
  const restore = () => { if (!box.value) box.value = text; };
  try {
    if (collab) {
      // A JOINED WINDOW ASKS THE HOST. The line comes back over the peer connection as an event like everyone
      // else's, so nothing is drawn here.
      await window.hncode.collab.request('chat', payloadFor(text));
      box.value = '';
      return;
    }
    // THE HOST ANSWERS WITH THE LINE, and nobody sends it to this window: the broadcast goes to the attached
    // peers, and this window is not one of them. Drawing what came back is what makes its own line appear.
    const line = await window.hncode.collab.chat(payloadFor(text));
    if (!line || !line.id) throw new Error('no line came back');
    box.value = '';
    receiveChat(line);
  } catch (e) {
    // THE REASON IS LOGGED, not only announced. A line that left the window and never appeared is otherwise
    // indistinguishable from a line the server refused, and the reader cannot tell which.
    console.error('[collab] chat failed:', e && e.message);
    restore();
    showContextNotice(t('collab.chatFailed'));
  }
}

/** What a line looks like on the wire: the text and who is saying it. */
function payloadFor(text) {
  return { text, from: peerDisplayName() || t('collab.you') };
}

$('#collabChatSend')?.addEventListener('click', sendChat);
$('#collabChatInput')?.addEventListener('keydown', (e) => {
  // ENTER SENDS, SHIFT+ENTER IS A NEWLINE — the habit from every chat box, and the opposite of the composer.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void sendChat(); }
});

// THE PEER WENT AWAY: say so where the reader is looking, and put the rail back the way it was.
window.hncode.collab.onClosed(({ reason }) => {
  collab = null;
  paintCollabPanel();
  renderSessions();
  showContextNotice(t('collab.peerLeft', { reason: reason || '' }));
});

// WHAT THE PEER IS SHOWING: a title, a model, whether a turn is running.
window.hncode.collab.onInfo((info) => applyCollabInfo(info));

// SOMEONE SENT A LINK. It carries the whole invitation, so joining is one click: the panel is filled and the
// join button pressed, rather than asking the reader to decode a URL by hand.
window.hncode.collab.onInvite(async (invite) => {
  if (!invite || !invite.port || !invite.token) return;
  const box = $('#collabPaste');
  if (box) box.value = JSON.stringify(invite);
  showPage('collab');
  paintCollabPanel();
  $('#collabJoinBtn')?.click();
});

// WHAT THE PASTED INVITATION CARRIES, checked before the reader commits to it.

/**
 * What an `hncode://join` link carries, or null when it carries something else.
 *
 * The main process packs the whole invitation into the query string: it can be long, and a link that breaks
 * across lines is one nobody can send. Both forms are read — the packed one and the field-by-field one — so a
 * link from an older window still opens.
 */
function parseInviteLink(raw) {
  const text = String(raw || '');
  const at = text.indexOf('hncode://');
  if (at < 0) return null;
  try {
    const u = new URL(text.slice(at));
    // A NON-SPECIAL SCHEME PARSES ITS AUTHORITY AS THE PATH: `hncode://join?x` gives hostname '' and
    // pathname '/join'. Checking only `hostname` rejected every link this application produces.
    const where = (u.hostname || u.pathname.replace(/^\/+/, '').split('?')[0]).toLowerCase();
    if (where !== 'join') return null;
    const get = (k) => u.searchParams.get(k) || '';
    const payload = get('invite') || get('data');
    if (payload) {
      // base64url, unpadded: padded base64 has `+`, `/` and `=` for a chat client to eat.
      const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
      // `atob`, NOT `Buffer`. This runs in the window, where Buffer does not exist — the throw landed in the
      // catch below and every pasted link was reported as invalid while the same bytes decoded fine in the
      // main process.
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    const port = Number(get('port'));
    const token = get('token');
    if (!port || !token) return null;
    return { host: get('host') || '127.0.0.1', port, token };
  } catch {
    return null;
  }
}

// WHAT THE READER PASTED, held until they confirm.
let pendingInvite = null;

function closeJoinSheet() {
  const sheet = $('#collabJoinSheet');
  if (sheet) sheet.hidden = true;
  pendingInvite = null;
}

$('#collabJoinBtn')?.addEventListener('click', () => {
  const note = $('#collabJoinNote');
  const raw = String($('#collabPaste').value || '').trim();
  if (!raw) { $('#collabPaste').focus(); return; }

  // EITHER FORM: the invitation JSON, or the link that carries it packed.
  let invite = null;
  try { invite = JSON.parse(raw); } catch { invite = parseInviteLink(raw); }
  if (!invite || !invite.port || !invite.token) { if (note) note.textContent = t('collab.badInvite'); return; }

  // ASK BEFORE CONNECTING, for the one thing the link cannot carry: what to call this reader. There is no
  // certificate to compare — the token in the link is what authenticates the connection.
  pendingInvite = invite;
  const name = $('#cjName');
  if (name) name.value = peerDisplayName();
  const sheet = $('#collabJoinSheet');
  if (sheet) sheet.hidden = false;
  $('#cjConfirm')?.focus();
});

$('#cjCancel')?.addEventListener('click', closeJoinSheet);
$('#collabJoinSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#collabJoinSheet')) closeJoinSheet();
});

$('#cjConfirm')?.addEventListener('click', async () => {
  const invite = pendingInvite;
  if (!invite) { closeJoinSheet(); return; }
  const btn = $('#cjConfirm');
  btn.disabled = true;
  const note = $('#collabJoinNote');
  const nameInput = $('#cjName');
  // THE NAME IS STORED BEFORE THE JOIN: the other window may ask for it while this one is still connecting,
  // and a name that arrives late is attached to nobody.
  if (nameInput) setPeerDisplayName(nameInput.value);
  try {
    const r = await window.hncode.collab.join({
      host: invite.host || '127.0.0.1',
      port: Number(invite.port),
      token: String(invite.token),
      name: peerDisplayName(),
    });
    if (!r || !r.ok) {
      // YOUR OWN LINK, PASTED BACK HERE. A generic "join failed" would send the reader looking for a network
      // problem that does not exist; the sheet says what actually happened instead.
      if (r && r.self) {
        if (note) note.textContent = t('collab.joinSelf');
        return;
      }
      if (note) note.textContent = t('collab.joinFailed', { msg: (r && r.error) || '' });
      // THE SHEET STAYS OPEN ON FAILURE so the reason can be read and retried without retyping.
      return;
    }
    closeJoinSheet();
    collab = {
      info: invite,
      sessionId: r.info.sessionId,
      title: r.info.title || '',
      model: r.info.model || '',
      effort: r.info.effort || '',
    };
    // WHAT WAS SAID BEFORE THIS WINDOW ARRIVED, so it joins a conversation instead of the middle of one.
    chatLines = Array.isArray(r.info.chat) ? r.info.chat.slice(-50) : [];
    // AND WHO THIS READER IS, so the host's roster has a name to put next to this window.
    setPeerDisplayName(peerDisplayName());
    if (note) note.textContent = '';
    applyCollabInfo(r.info);
    showContextNotice(t('collab.joined'));
    // THE TRANSCRIPT COMES FROM THE HOST. `openSession` would read this machine's session file, and the shared
    // conversation is not on this machine — that read returned nothing and the window showed an empty room. The
    // rows are already in the info the peer answered with, built by the same function a local session uses.
    showPage(null);
    showNewPane(false);
    state.currentId = collab.sessionId;
    state.activeTurn = false;
    state.turnSessionId = null;
    state.historyStart = 0;
    state.historyTotal = Number(r.info.totalMessages) || 0;
    state.messages = rowsToMessages(r.info.messages || []);
    state._paintedCount = 0;
    state._paintedSession = null;
    paintConvoTitle(collab.title || '');
    renderModelChip();
    renderWorkspace();
    renderMessages();
    requestAnimationFrame(scrollToBottom);
  } catch (e) {
    if (note) note.textContent = t('collab.joinFailed', { msg: (e && e.message) || e });
  } finally {
    btn.disabled = false;
    paintCollabPanel();
  }
});

// AN OP GOES TO THE PEER WHILE JOINED. One function, because the alternative is editing every call site.
async function collabOp(op, payload) {
  if (!collab) return null;
  const r = await window.hncode.collab.request(op, payload);
  if (!r || !r.ok) throw new Error((r && r.error) || 'the peer refused');
  return r.result;
}

// ---- turn events -------------------------------------------------------------

/**
 * Is the turn running the one this window is showing?
 *
 * WHILE A TURN STARTS, THE IDS DO NOT MATCH YET. `send()` names it `new-…`; the server assigns the
 * real one and answers `turn:start` with it, but the turn's events are already arriving under that
 * name. Comparing the two said "not mine" for the first seconds of every turn, which is why the
 * working marker and the stop button did not appear.
 *
 * A placeholder on EITHER side means the question cannot be answered by ids, so `activeTurn` is
 * the answer: one window, one turn in flight.
 */
function turnIsMine() {
  if (!state.activeTurn) return false;
  const transient = (v) => !v || String(v).startsWith('new-');
  if (transient(state.turnSessionId) || transient(state.currentId)) return true;
  return state.turnSessionId === state.currentId;
}
function currentAssistant() {
  let m = state.messages[state.messages.length - 1];
  // A ROW WHOSE CALL HAS FINISHED IS CLOSED. See the note above: without this the reply was one
  // bubble with a tool card inside it, because the row stays `streaming` for the whole turn.
  const settled = !!m && m.role === 'assistant' && Array.isArray(m.tools)
    && m.tools.some((t) => t && t.status && t.status !== 'running');
  if (!m || m.role !== 'assistant' || !m.streaming || settled) {
    m = { role: 'assistant', text: '', tools: [], streaming: true };
    state.messages.push(m);
  }
  return m;
}

/**
 * The tool call with this id, anywhere in the transcript.
 *
 * A `tool_use` and its `tool_result` are not guaranteed to land on the same message: reply text
 * arriving in between closes the streaming message, and the result then belongs to a card that is
 * one or more messages back. Searching only the newest message lost the result entirely, so the
 * card kept its running dot over output that said it had failed.
 */
function findToolById(id) {
  if (!id) return null;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.tools)) continue;
    const hit = m.tools.find((x) => x && x.id === id);
    if (hit) return hit;
  }
  return null;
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


/**
 * Pull the trailing unterminated table out of a streaming bubble's text, holding it on the
 * message. THE CLI's holdbackTail (tui.js), ported: the scan is a TAIL SCAN, deliberately —
 * a table that closed several paragraphs ago is stable and never re-enters the holdback.
 *
 * THE HELD TEXT IS NOT LOST. `m.text` keeps everything (the hold lives on `m._held`), so the
 * turn-end rebuild — which reads `m.text` — paints the whole reply including the completed
 * table. The hold is a delay, not a loss.
 */
function holdbackTail(m) {
  if (!m || typeof m.text !== 'string') return;
  const lines = m.text.split('\n');
  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}.*\|/.test(l) || /^\s*\|[-: ]+\|/.test(l);
  // Walk BACKWARD for the start of the trailing pipe-table run: a line with a pipe, walking up
  // while every line above it also has one and there is no blank line between. A header is only
  // CONFIRMED when a delimiter follows it; prose ending in a pipe character is left alone.
  let start = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.trim()) break;                    // a blank line ends any run
    if (!l.includes('|')) break;             // non-table prose ends the run
    start = i;
  }
  if (start >= lines.length) { m._held = ''; return; }
  const tail = lines.slice(start);
  // A CONFIRMED table needs the delimiter pair. Without one, the run might be a single stray
  // pipe line — hold it anyway while streaming (one line), because its delimiter may be the very
  // next chunk; the turn-end flush releases it if it never comes.
  const confirmed = tail.some(isTableSep);
  if (!confirmed && tail.length > 1) { m._held = ''; return; }
  m._held = tail.join('\n');
  m.text = lines.slice(0, start).join('\n');
}


/** Replace the text of the last message in place, keeping its node (and its place) stable. */
// STREAMING UPDATES ARE COALESCED TO ONE PAINT PER FRAME. Chunks can arrive faster than the
// display refreshes; a querySelector + full textContent rewrite for each of them was the last
// per-token cost left after the DOM-rebuild fixes, and the reader cannot see more frames than
// the screen shows anyway.
// How often the streaming tail is re-parsed as Markdown. 90ms is about eleven frames a second:
// fast enough that a code fence opens as it arrives, slow enough that a long reply does not
// rebuild its subtree on every token.
const STREAM_MD_MS = 90;
let tailPending = null;
let tailFrameQueued = false;
// WHICH FOLD GROUPS THE READER HAS OPEN, keyed by the segment's first message index. A rebuild
// makes fresh DOM, so the choice lives here and each group restores itself when built.
const toolFolds = new Set();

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

/**
 * Repaint the reasoning row of one message, in place.
 *
 * Called from both paths: the text stream, and the reasoning-only phase where there is no text box.
 */
function paintThinkRow(last, m) {
  const prior = last.querySelector('.think-row');
  if (!String(m.thinking || '').trim()) { if (prior) prior.remove(); return; }

  const thinkLen = String(m.thinking).length;
  const grew = prior ? Number(prior.dataset.len || -1) !== thinkLen : true;
  // SAME RULE AS THE REBUILD PATH: live means the reasoning is still the last thing happening.
  const movedOn = (Array.isArray(m.tools) && m.tools.length > 0) || !!String(m.text || '').trim();
  const thinking = !!m.streaming && !movedOn && grew;

  // THE SAME NODE KEEPS ITS OFFSET. Replacing it restarted the transition from zero on every chunk,
  // because a new element has no previous `transform` to move away from.
  if (prior) {
    updateThinkRow(prior, m.thinking, thinking);
    prior.dataset.len = String(thinkLen);
    if (thinking) alignThinkTail(prior);
    return;
  }

  const row = thinkRow(m.thinking, thinking);
  row.dataset.len = String(thinkLen);
  {
    const txt = last.querySelector('.msg-text');
    if (txt) last.insertBefore(row, txt); else last.appendChild(row);
  }
  if (thinking) alignThinkTail(row);
}
/**
 * Put the streaming caret at the end of the last thing written, not on a line of its own.
 *
 * Appending it to the message box put it below whatever the Markdown produced — after a list, a table or a
 * code block, it sat on a new line at the left edge, which reads as a stray cursor in the transcript
 * rather than "the reply continues here". It belongs inside the final block, right after its last
 * character.
 */
function attachCaret(txt) {
  const caret = el('span', 'caret');
  const BLOCK = /^(PRE|TABLE|UL|OL|BLOCKQUOTE|DIV|H[1-6])$/;

  // DOWN THROUGH INLINE WRAPPERS: `<p><strong><em>text` ends inside the `<em>`.
  let host = txt;
  for (;;) {
    const lastKid = host.children[host.children.length - 1];
    if (!lastKid || BLOCK.test(lastKid.tagName)) break;
    host = lastKid;
  }

  // A TRAILING BLOCK: the caret belongs to its last cell or line, not after the block as a whole.
  const tail = host.children[host.children.length - 1];
  if (tail && BLOCK.test(tail.tagName)) {
    if (tail.tagName === 'PRE') {
      // A CODE BLOCK HAS NOWHERE INSIDE TO PUT IT: a caret in the source would be part of the code.
      tail.insertAdjacentElement('afterend', caret);
      return;
    }
    const cell = tail.tagName === 'TABLE'
      ? tail.querySelector('tr:last-child > *:last-child')
      : tail.lastElementChild;
    if (cell) { cell.appendChild(caret); return; }
  }

  host.appendChild(caret);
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
  // THE ROW THAT IS STREAMING, not merely the newest one. A tool call opens a message of its own,
  // and from then on `lastElementChild` is that empty row while the reasoning lives one place up.

  if (String(m.thinking || '').trim() && !m.text) {
    for (let n = last; n; n = n.previousElementSibling) {
      if (!n.classList.contains('msg') || !n.classList.contains('assistant')) continue;
      if (n.querySelector('.think-row')) { last = n; break; }
    }
  }
  let txt = last.querySelector('.msg-text');
  if (!txt) {
    // PROSE WITH NOWHERE TO GO MEANS THE ROW WAS BUILT WHILE IT HAD NONE. A message that reasoned
    // first was painted as a reasoning-only row; when the reply started, this painter had no text box to
    // write into and returned, and `renderMessages` was short-circuited because nothing structural had
    // changed — so the prose only appeared when the turn ended and the transcript was rebuilt. Build the
    // box here instead.
    if (String(m.text || '').trim()) {
      const shell = renderMessageNode(m);
      if (shell) {
        last.replaceWith(shell);
        last = shell;
        txt = shell.querySelector('.msg-text');
      }
    }
    if (!txt) {
      // STILL NO PROSE: paint the reasoning row, which is the only content the row has.
      paintThinkRow(last, m);
      if (state.pinnedToBottom !== false) scrollToBottom();
      return;
    }
  }
  // MARKDOWN WHILE STREAMING, THROTTLED.
  //
  // Writing `textContent` meant a reply stayed plain text until the turn ended — code fences,
  // bold and lists all appeared at once, at the end. Parsing the whole document on every token is
  // the other extreme: it rebuilds the subtree hundreds of times a second and makes a long reply
  // stutter. So the parse runs at most once per `STREAM_MD_MS`, which the eye reads as live.
  const caret = txt.querySelector('.caret');
  if (caret) caret.remove();
  const now = Date.now();
  const due = !txt._mdAt || now - txt._mdAt >= STREAM_MD_MS;
  if (due) {
    txt._mdAt = now;
    // THE CARET IS RE-ADDED AFTER the render: building the Markdown replaces every child, so a
    // span kept across the call would be dropped with the rest.
    txt.textContent = '';
    try { txt.appendChild(cachedMarkdown(m.text)); } catch { txt.textContent = m.text; }
    // WHAT WAS DRAWN IS NOW STALE, so the tail appended between parses has to start from this text.
    txt._mdShown = String(m.text || '');
  } else if (txt._mdShown != null && String(m.text || '').startsWith(txt._mdShown)) {
    // THE LETTERS THAT ARRIVED SINCE THE LAST PARSE, APPENDED AS THEY ARE.
    //
    // This branch used to record `_mdPending` and append nothing, so the reply stood still for the whole
    // interval and then jumped: every 90ms the entire subtree was cleared and rebuilt, which across a long
    // answer reads as the message animating rather than growing. The new characters are now written in
    // place, and the next parse replaces them with their Markdown form.
    const added = String(m.text || '').slice(txt._mdShown.length);
    if (added) {
      let tail = txt._mdTail;
      if (!tail || !tail.isConnected) {
        tail = el('span', 'md-tail');
        txt.appendChild(tail);
      }
      tail.textContent = String(tail.textContent || '') + added;
      txt._mdShown = String(m.text || '');
    }
  }
  if (m.streaming && String(m.text || '').trim()) attachCaret(txt);

  // THE THINKING ROW WHILE IT STREAMS. Same shape as the settled one, so the row does not
  // change height when the turn ends — that jump is what made a finished turn look like it had
  // redrawn itself.
  // THINKING IS "THE REASONING IS STILL GROWING", not "the turn is still running". Judged by
  // `m.streaming` alone the row said "thinking" for the rest of the turn — through the reply and
  // through every tool call — because the turn outlives the thought.
  paintThinkRow(last, m);

  // Only follow the tail when the reader has not scrolled up to read something earlier.
  if (state.pinnedToBottom !== false) scrollToBottom();
}

/**
 * A short notice, on screen for a moment.
 *
 * IT IS NOT PART OF THE CONVERSATION. This used to push a tool-shaped message named "Context"
 * into the transcript, so "stopped", "link copied" and a save failure each left a permanent card
 * that looked like something the model had called. Nothing produced them and they answer nothing.
 */
function showContextNotice(text) {
  const body = String(text == null ? '' : text);
  if (!body) return;
  // THE HOST IS IN THE MARKUP. Creating it on first use meant the element did not exist until
  // something had already been noticed, and a style check that only looks at the document found
  // nothing to stand on.
  const host = $('#toastHost');
  if (!host) return;
  const toast = el('div', 'toast', body);
  host.appendChild(toast);
  // Removed on a timer rather than on a click: a notice nobody has to dismiss is a notice that
  // never blocks the next thing.
  setTimeout(() => { toast.classList.add('out'); }, 2600);
  setTimeout(() => { toast.remove(); }, 3200);
}

/**
 * A BLOCK OF LINES A COMMAND WROTE, in its own sheet.
 *
 * The terminal opens a full-screen panel for these, because a diff in the scrollback is unreadable once the next
 * tool result lands under it. The window gets the same shape: a titled frame, monospace, scrollable, and a Copy
 * button because the first thing anyone does with `git log` output is take it somewhere.
 */
function showPanel(title, lines) {
  const body = $('#panelBody');
  const head = $('#panelTitle');
  if (!body || !head) return;
  head.textContent = String(title || '');
  body.textContent = (Array.isArray(lines) ? lines : []).map((l) => String(l == null ? '' : l)).join('\n');
  body.scrollTop = 0;
  $('#panelSheet').hidden = false;
}

$('#panelClose')?.addEventListener('click', () => { $('#panelSheet').hidden = true; });
$('#panelSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#panelSheet')) $('#panelSheet').hidden = true;
});
$('#panelCopy')?.addEventListener('click', async () => {
  const got = await copyToClipboard(($('#panelBody') || {}).textContent || '');
  showContextNotice(t(got ? 'panel.copied' : 'panel.copyFailed'));
});

/**
 * A LIST TO CHOOSE FROM.
 *
 * TWO SOURCES. A request from the server (`/log`, `/output-style`) carries labels only — a picker item holds
 * callbacks on the terminal side, and a callback cannot travel — so the answer is the POSITION of the row and the
 * server runs what it kept. A picker the window opened itself (`/search`, `/files`) keeps its own `onPick`, because
 * the callback is already on this side.
 *
 * A picker that is not searchable hides the field rather than showing one that filters nothing: a control that does
 * nothing is worse than no control.
 */
let pickRequest = null;

function paintPicks() {
  const list = $('#pickList');
  if (!list || !pickRequest) return;
  const q = String(($('#pickSearch') || {}).value || '').trim().toLowerCase();
  list.textContent = '';
  const rows = pickRequest.items
    .map((it, i) => ({ it, i }))
    .filter(({ it }) => !q || String(it.label || '').toLowerCase().includes(q)
      || String(it.sub || '').toLowerCase().includes(q));
  if (!rows.length) {
    list.appendChild(el('div', 'pick-empty', t('pick.none')));
    return;
  }
  for (const { it, i } of rows) {
    const row = el('button', 'pick-row');
    row.type = 'button';
    row.setAttribute('role', 'option');
    row.appendChild(el('span', 'pick-label', it.label));
    if (it.sub) row.appendChild(el('span', 'pick-sub', it.sub));
    row.addEventListener('click', () => answerPick(i, false));
    list.appendChild(row);
  }
}

/** Take the sheet down and run whichever half owns this picker. */
function answerPick(index, cancelled) {
  if (!pickRequest) return;
  const { sessionId, id, items, onPick, onCancel } = pickRequest;
  pickRequest = null;
  $('#pickSheet').hidden = true;
  if (onPick || onCancel) {
    // THE WINDOW'S OWN PICKER. Its callback is here, so it runs here — no round trip, and no timeout to wait out.
    try {
      if (cancelled) { if (onCancel) onCancel(); return; }
      const chosen = items[index];
      if (chosen && onPick) onPick(chosen, index);
    } catch (e) {
      showContextNotice(t('cmd.dispatchFailed', { name: 'pick', why: (e && e.message) || '' }));
    }
    return;
  }
  window.hncode.turn.pick(sessionId, id, index, !!cancelled).catch(() => { /* the command has its own timeout */ });
}

function openPickSheet(request) {
  const sheet = $('#pickSheet');
  if (!sheet) return;
  pickRequest = {
    sessionId: request.sessionId || state.currentId,
    id: String(request.id || ''),
    items: Array.isArray(request.items) ? request.items : [],
    onPick: typeof request.onPick === 'function' ? request.onPick : null,
    onCancel: typeof request.onCancel === 'function' ? request.onCancel : null,
  };
  $('#pickTitle').textContent = String(request.title || '');
  const hint = $('#pickHint');
  hint.textContent = String(request.hint || '');
  hint.hidden = !request.hint;
  const search = $('#pickSearch');
  search.value = '';
  search.hidden = request.searchable === false;
  paintPicks();
  sheet.hidden = false;
  if (request.searchable === false) search.blur();
  else search.focus();
}

/** Open the sheet for a picker this window owns. Named separately so a caller reads as what it does. */
function openPick(spec) { openPickSheet(spec); }

$('#pickSearch')?.addEventListener('input', paintPicks);
$('#pickSearch')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const first = $('#pickList')?.querySelector('.pick-row');
  if (first) first.click();
});
$('#pickCancel')?.addEventListener('click', () => answerPick(-1, true));
$('#pickSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#pickSheet')) answerPick(-1, true);
});

/**
 * A BUFFER A COMMAND WANTS EDITED.
 *
 * The window owns the editing surface, the command owns what the text means: `/keybindings edit` and
 * `/output-style edit` both hand over a file's text and take back whatever the reader leaves.
 */
let editorRequest = null;

function openEditorSheet(request) {
  const sheet = $('#editorSheet');
  if (!sheet) return;
  editorRequest = {
    sessionId: request.sessionId || state.currentId,
    id: String(request.id || ''),
  };
  $('#editorTitle').textContent = String(request.title || '');
  const hint = $('#editorHint');
  hint.textContent = String(request.hint || '');
  hint.hidden = !request.hint;
  const body = $('#editorBody');
  body.value = String(request.text || '');
  sheet.hidden = false;
  body.focus();
  body.setSelectionRange(0, 0);
  body.scrollTop = 0;
}

function answerEditor(text, cancelled) {
  if (!editorRequest) return;
  const { sessionId, id } = editorRequest;
  editorRequest = null;
  $('#editorSheet').hidden = true;
  window.hncode.turn.editorSave(sessionId, id, text, !!cancelled)
    .catch(() => { /* the command has its own timeout */ });
}

$('#editorSave')?.addEventListener('click', () => answerEditor(($('#editorBody') || {}).value || '', false));
$('#editorCancel')?.addEventListener('click', () => answerEditor('', true));
$('#editorSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#editorSheet')) answerEditor('', true);
});
$('#editorBody')?.addEventListener('keydown', (e) => {
  // Ctrl+S SAVES. The terminal's editor uses the same chord, and a textarea would otherwise only ever lose the
  // buffer — there is no other way out that keeps what was typed.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    answerEditor($('#editorBody').value, false);
  }
});

/**
 * AN MCP ELICITATION, AS A FORM.
 *
 * The server sent a JSON schema (`requestedSchema`) describing the answer it wants; this draws each
 * property as the control its `type` names — a string becomes a text field, a boolean a checkbox,
 * and an enum (either `enum` directly or inside an `anyOf`) a select. Everything else degrades to a
 * text field, because a question the reader cannot answer is worse than one they answer by hand.
 *
 * THE VALUES GO BACK WHOLE, keyed by property name. Cancelling is a real answer — the server is
 * told `cancel` — not an empty submission.
 */
let formRequest = null;

function openFormSheet(request) {
  const sheet = $('#formSheet');
  if (!sheet) return;
  formRequest = {
    sessionId: request.sessionId || state.currentId,
    id: String(request.id || ''),
  };
  $('#formTitle').textContent = String(request.title || '');
  const msg = $('#formMessage');
  msg.textContent = String(request.message || '');
  msg.hidden = !request.message;
  const box = $('#formFields');
  box.textContent = '';
  const schema = (request.schema && typeof request.schema === 'object') ? request.schema : {};
  const props = (schema.properties && typeof schema.properties === 'object') ? schema.properties : {};
  for (const [name, p] of Object.entries(props)) {
    const type = (p && p.type) || (p && Array.isArray(p.anyOf) && (p.anyOf.find((x) => x && x.type) || {}).type) || 'string';
    const enumValues = p && (Array.isArray(p.enum) ? p.enum : (Array.isArray(p.anyOf) ? ((p.anyOf.find((x) => x && Array.isArray(x.enum)) || {}).enum) : null));
    const label = p && typeof p.title === 'string' && p.title ? p.title : name;
    const desc = p && typeof p.description === 'string' ? p.description : '';
    const row = el('div', 'form-field');
    const lab = el('label', 'form-label', label);
    lab.htmlFor = `form-f-${name}`;
    row.appendChild(lab);
    let input;
    if (enumValues) {
      input = el('select', 'form-input');
      for (const v of enumValues) {
        const opt = el('option', '', String(v));
        opt.value = String(v);
        input.appendChild(opt);
      }
      input.id = `form-f-${name}`;
    } else if (type === 'boolean') {
      const wrap = el('label', 'form-check');
      input = document.createElement('input');
      input.type = 'checkbox';
      input.id = `form-f-${name}`;
      wrap.appendChild(input);
      if (desc) wrap.appendChild(el('span', 'form-check-desc', desc));
      row.appendChild(wrap);
      box.appendChild(row);
      continue;
    } else if (type === 'number' || type === 'integer') {
      input = document.createElement('input');
      input.type = 'number';
      input.id = `form-f-${name}`;
    } else {
      input = document.createElement('input');
      input.type = 'text';
      input.id = `form-f-${name}`;
    }
    input.className = 'form-input';
    input.dataset.field = name;
    input.dataset.type = type;
    if (desc) input.title = desc;
    // THE DEFAULT THE SERVER ASKED FOR. A form that opens blank makes the reader retype what the
    // schema already knows; `default` is the server's own suggestion.
    const dv = p && p.default;
    if (dv !== undefined) input.value = String(dv);
    row.appendChild(input);
    box.appendChild(row);
  }
  sheet.hidden = false;
  const first = box.querySelector('input, select');
  if (first) first.focus();
}

function answerForm(values, cancelled) {
  if (!formRequest) return;
  const { sessionId, id } = formRequest;
  formRequest = null;
  $('#formSheet').hidden = true;
  window.hncode.turn.formSave(sessionId, id, values || {}, !!cancelled)
    .catch(() => { /* the server has its own timeout */ });
}

$('#formSubmit')?.addEventListener('click', () => {
  const box = $('#formFields');
  if (!box) return;
  const values = {};
  for (const input of box.querySelectorAll('[data-field]')) {
    const name = input.dataset.field;
    if (input.dataset.type === 'boolean') values[name] = input.checked;
    else if (input.dataset.type === 'number' || input.dataset.type === 'integer') values[name] = Number(input.value);
    else values[name] = input.value;
  }
  answerForm(values, false);
});
$('#formCancel')?.addEventListener('click', () => answerForm(null, true));
$('#formSheet')?.addEventListener('click', (e) => {
  if (e.target === $('#formSheet')) answerForm(null, true);
});
$('#formFields')?.addEventListener('keydown', (e) => {
  // Enter SUBMITS the form — the same bargain the composer makes.
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ($('#formSubmit') || {}).click(); }
});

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

/**
 * Repaint a card's summary row: the verb and what it is acting on.
 *
 * The summary is built once, when the card is created, and the arguments arrive AFTER that — so a call whose
 * target is only known from its arguments said "搜索" with nothing after it for the whole time the query was
 * being written. This rewrites the two text spans in place, which is cheap enough to run per chunk.
 */
function updateToolSummary(tool) {
  // THE SAME CACHE `updateToolOutput` USES. Scanning every `.tool` element per argument chunk was a cost
  // that grew with the length of the conversation, and it ran for every chunk of every call.
  let card = toolCardCache.get(tool);
  if (!card || !card.isConnected) {
    card = [...document.querySelectorAll('.tool')].find((n) => n.dataset.toolId === tool.id);
    if (!card) return;
    toolCardCache.set(tool, card);
  }
  const kind = card.querySelector('.tool-kind');
  const name = card.querySelector('.tool-name');
  if (!kind || !name) return;
  const label = toolLabel(tool.name, tool.args);
  if (kind.textContent !== label.verb) kind.textContent = label.verb;
  const want = label.target || tool.name || '';
  if (name.textContent !== want) name.textContent = want;
}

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
  // THE CONTENT LIVES ONE LEVEL DOWN, inside the scroller the animated track clips.
  const box = detail.querySelector('.tool-detail-scroll') || detail;
  if (toolPaintQueued.has(detail)) return;
  toolPaintQueued.add(detail);
  requestAnimationFrame(() => {
    toolPaintQueued.delete(detail);
    if (!detail.isConnected) return;
    const pre = box.querySelector('pre');
    const source = withCommandLine(tool);
    if (pre) {
      pre.replaceWith(renderPlain(source, tool.args));
      return;
    }
    box.textContent = '';
    box.appendChild(renderPlain(source, tool.args));
  });
}

/**
 * The output a Bash card shows: the command as its first line, then what it printed.
 *
 * IT BELONGS ON BOTH PATHS. The full render prepended the command line and the streaming update did not, so
 * the line appeared while the card was folded and vanished the moment the command produced its first output,
 * leaving a page of text with nothing saying what produced it.
 *
 * The terminal does not need this: its command row unfolds in place. This is the window catching up to the
 * same idea with the one tool it can.
 */
function withCommandLine(tool) {
  const name = tool.name || '';
  if (tool.diff || name !== 'Bash') return tool.output;
  const cmd = tool.args && typeof tool.args.command === 'string' ? tool.args.command.trim() : '';
  if (!cmd) return tool.output;
  return '> ' + cmd.replace(/\r?\n/g, ' ') + '\n' + String(tool.output || '');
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
  // THE TURN THAT IS RUNNING OWNS ITS EVENTS, whatever id they carry. A new conversation is
  // named by the server, and its first events arrive before the answer that carries the name — so
  // comparing against `state.currentId` parked every one of them in a backlog for a session this
  // window had never opened.
  // A RUNNING TURN OWNS ITS EVENTS UNDER EITHER NAME. `turn:start` has not answered yet when the
  // first ones arrive, so this window still holds `new-…` while they carry the assigned id — an
  // exact comparison parked them all in a backlog and the reply showed up nowhere.
  const placeholder = !state.currentId || String(state.currentId).startsWith('new-')
    || !state.turnSessionId || String(state.turnSessionId).startsWith('new-');
  const ownsTurn = state.activeTurn
    && (placeholder || state.turnSessionId === sessionId || state.currentId === sessionId);
  if (ownsTurn && sessionId && state.currentId !== sessionId) {
    // ADOPT IT HERE RATHER THAN WAITING. The name is the one the server will answer with; taking
    // it now means the rows land under the id the rest of the turn will use.
    state.currentId = sessionId;
    state.turnSessionId = sessionId;
    state._paintedSession = sessionId;
  }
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
    case 'panel':
      // A BLOCK OF LINES A COMMAND WROTE. `/git`, `/log`, `/diff`, `/checkpoints` and the rest draw into a panel in
      // the terminal; a toast would have been gone before a diff could be read, so this gets a sheet.
      showPanel(event.title, event.lines);
      return;
    case 'picker-request':
      // A LIST A COMMAND WANTS CHOSEN FROM. Answering it is what lets the command finish: `onPick` runs on the
      // server, so the dialog is only the reader's half.
      openPickSheet(event);
      return;
    case 'editor-request':
      openEditorSheet(event);
      return;
    case 'form-request':
      // AN MCP ELICITATION. The server asked a question; the fields are drawn from the schema and
      // the values go back whole (see answerForm).
      openFormSheet(event);
      return;
    case 'data': {
      const m = currentAssistant();
      const chunk = String(event.text || '');
      m.text += chunk;
      // THE TABLE HOLDBACK, the CLI's two-region rule ported here (tui.js holdbackTail): a
      // streaming markdown table re-flows on every row, and the reader watched rows redraw.
      // The trailing unterminated pipe-table run is held OUT of the painted text until either
      // the table closes or the turn's flush releases it. Prose before the table paints as it
      // arrives, so a long reply pays the holdback only on the table it actually contains.
      // Nothing is dropped: turn-end rebuild reads m.text, which still carries everything.
      holdbackTail(m);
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
      // ONE CARD PER CALL, found by id across the transcript so a repeated announcement updates the
      // row instead of adding another.
      if (!findToolById(event.id)) {
        const m = currentAssistant();
        // STILL BEING WRITTEN: the name is in, the arguments are not. `tool_use` moves it on to
        // `running`; without the distinction the card showed one state from first paint to result.
        m.tools.push({ id: event.id, name: event.name, args: {}, output: '', status: 'writing', open: toolStartsOpen(), startedAt: null });
      }
      renderMessages();
      break;
    }
    case 'tool_args': {
      // A CARD IS MADE HERE IF NONE EXISTS. `tool_start` normally arrives first, but a provider that coalesces its
      // frames can deliver the arguments in the same batch — and a dropped event leaves the call unannounced.
      // Refusing to draw the arguments because the announcement was missed threw them away for good.
      let tool = findToolById(event.id);
      let madeNow = false;
      if (!tool && event.id) {
        const m = currentAssistant();
        tool = { id: event.id, name: event.name || '', args: {}, output: '', status: 'writing', open: toolStartsOpen(), startedAt: null };
        m.tools.push(tool);
        madeNow = true;
      }
      if (madeNow) {
        // THE CARD DID NOT EXIST, SO THERE IS NO NODE TO UPDATE — it has to be painted. `updateToolSummary`
        // reaches into the DOM for the row it already drew, and a row that was never drawn has nothing to reach.
        renderMessages();
      }
      if (tool) {
        // THE ARGUMENTS ARRIVE AS RAW JSON CHUNKS, one piece at a time — a Write's content, an Edit's
        // old and new text. The handler used to throw the chunk away and leave `args` empty, so a card
        // said "命令 Bash" with nothing under it until the call finished and the result replaced it.
        const chunk = String(event.chunk || '');
        tool.argsJson = (tool.argsJson || '') + chunk;
        // A PARTIAL JSON DOCUMENT IS NOT PARSEABLE, and that is expected — but its FIRST keys usually are.
        // A Write streams `{"path":"…","content":"…` and the path is complete long before the content is,
        // so the card can name its file while the model is still writing it.
        //
        // PARSED ONCE, NOT PER CHUNK. `JSON.parse` on the whole accumulation is O(n) per chunk and O(n²)
        // over a call; a large Write made the window stutter for exactly the argument that matters most.
        // The full parse runs when the closing brace arrives, and the cheap salvage runs before that.
        const complete = chunk.includes('}');
        if (complete) {
          try {
            const parsed = JSON.parse(tool.argsJson);
            if (parsed && typeof parsed === 'object') tool.args = parsed;
          } catch { tool.args = { ...(tool.args || {}), ...salvageArgs(tool.argsJson) }; }
        } else {
          // THE TARGET IS ALREADY IN THE BUFFER. Only the first value is needed for the title, and it is
          // the shortest thing in the document.
          const early = salvageArgs(tool.argsJson.slice(0, 400));
          if (Object.keys(early).length) tool.args = { ...(tool.args || {}), ...early };
        }
        // THE RAW TEXT IS WHAT THE CARD SHOWS WHILE IT WAITS: a long Write previews the content being
        // written instead of an empty box.
        tool.argsRaw = tool.argsJson;
        // THE TITLE IS PART OF THE CARD, so it is repainted too. Filling `args` and leaving the summary
        // alone was why the card kept saying "搜索" with nothing after it while the query streamed in.
        updateToolSummary(tool);
        updateToolOutput(tool);
      }
      break;
    }
    case 'tool_output': {
      // BY ID, ACROSS THE TRANSCRIPT. See `tool_use`: the card is not necessarily on the newest row.
      const tool = findToolById(event.id);
      if (tool) {
        tool.output += String(event.chunk || '');
        updateToolOutput(tool);
      }
      break;
    }
    case 'tool_use': {
      // ACROSS THE TRANSCRIPT, like `tool_result`: the card was made by `tool_start`, which may have
      // landed on a message that is no longer the newest one.
      let tool = findToolById(event.id);
      if (!tool) {
        // Nothing announced it (a provider that skips `tool_start`): make the card on the current row.
        const m = currentAssistant();
        tool = { id: event.id, name: event.name, args: {}, output: '', status: 'running', open: toolStartsOpen(), startedAt: Date.now() };
        m.tools.push(tool);
      }
      // THE ARGUMENTS ARE FINAL HERE, and they replace whatever was salvaged from the stream.
      //
      // `event.args || tool.args` looks right and is not: an empty object is truthy, so a call that arrived
      // with `args: {}` replaced the accumulated ones with nothing — and the card's summary, which reads its
      // target out of `args`, fell back to the tool's name. That is why a card looked different while the
      // turn ran than it did after it.
      if (event.args && typeof event.args === 'object' && Object.keys(event.args).length) {
        tool.args = event.args;
      }
      // THE RAW ACCUMULATION HAS DONE ITS JOB. Keeping it would make the next repaint think the arguments
      // are still being written.
      tool.argsJson = '';
      // HANDED OVER: the call is complete and the tool is now running. Without this the card sat in
      // `writing` until the output arrived, and the two stages looked identical.
      if (tool.status === 'writing') tool.status = 'running';
      if (!tool.startedAt) tool.startedAt = Date.now();
      renderMessages();
      break;
    }
    case 'tool_result': {
      // THE TOOL IS FOUND BY ID ACROSS THE TRANSCRIPT, not on the newest message.
      //
      // `currentAssistant()` makes a NEW message when the last one is not streaming, and a
      // `tool_result` can arrive after the reply text has begun and closed that message. Looking
      // only at the newest one meant the call was never found: the card kept its green running dot
      // while the output said "Error: old_string not found", and the failure was invisible.
      const tool = findToolById(event.id);
      if (!tool) break;
      // tool_output streams raw chunks while a command runs; tool_result carries the
      // COMPLETE text. Appending both would show every line twice.
      if (event.content != null) tool.output = String(event.content);
      else if (event.text != null) tool.output = String(event.text);
      // THE WIRE SPELLING IS `diff`. The agent calls it `editDiff`; serve renames it on the way out, so
      // reading only the agent's name here meant the card never had a diff to draw.
      if (event.diff || event.editDiff) tool.diff = event.diff || event.editDiff;
      if (event.media) { tool.media = event.media; tool.open = true; }
      tool.failed = event.failed === true;
      // HOW LONG IT TOOK, measured here. The stream carries no duration and the window already
      // sees both ends of the call: a slow command is the first thing anyone asks about when a
      // turn drags, and the alternative is a second field on the wire.
      if (tool.startedAt) tool.elapsedMs = Math.max(0, Date.now() - tool.startedAt);
      if (tool.failed) tool.status = 'err';
      else if (!tool.status || tool.status === 'running') tool.status = 'ok';
      // THE TASK SNAPSHOT RIDES ALONG. The server publishes the background-task store with every
      // result; this is what keeps the `@task:` mention list alive in a window, which has no other
      // channel to the task store.
      if (Array.isArray(event.tasks)) state.liveTasks = event.tasks;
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
      //
      // `pendingError` is the fallback: the reason can arrive as its own `error` event and be gone
      // from `result`, and a failure with no visible cause reads as the window having swallowed
      // the prompt. Whatever the run said, SOMETHING is shown.
      const raw = event.error || state.pendingError;
      if (raw || event.timedOut) {
        // THE CLI SENDS A STRING HERE, not an object: `"LLM request failed after 3 attempt(s)
        // (503): {...}"`. Reading only `.message` fell through to `String(error)` on an object
        // and printed "[object Object]", which is not a reason anybody can act on.
        const msg = event.timedOut ? t('error.timeout')
          : (typeof raw === 'string' ? raw
            : (raw && typeof raw.message === 'string' && raw.message) || '');
        // An error row, not an assistant message: a failed run did not say anything.
        state.messages.push({ role: 'tool', text: '', streaming: false,
          tool: { name: 'stderr', args: {}, output: msg ? t('error.send', { msg }) : t('error.failed'), status: 'err', open: true, failed: true } });
        renderMessages();
      }
      state.pendingError = null;
      return;
    case 'compacting':
      // THE ROW SAYS SO WHILE IT RUNS. Compaction rewrites the history, so it is the one long pause where
      // nothing else on screen moves — the placeholder text alone read as an ordinary generation. The row is
      // marked and given the compaction wording; `compacted` clears both.
      state.statusLine = t('status.compacting');
      state.compacting = true;
      paintStatusLine();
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
      // AND THE SENTENCE THE TERMINAL PRINTS. The CLI writes it (rounds, steps, tok/s) through
      // the i18n table, so this window shows the same words in the same language rather than a
      // second translation of its own.
      if (event.status) { state.statusLine = event.status; paintStatusLine(); }
      return;
    case 'compacted':
      // THE GAUGE FOLLOWS THE COMPACTION. These events carry the size AFTER the pass, and the
      // history they describe no longer exists in its old form — without this the ring kept the
      // pre-compaction figure until the next provider report, which looked like compaction freed
      // nothing.
      state.compacting = false;
      updateContextRing(Number(event.after) || 0, state.ctxMax || 0, null);
      showContextNotice(t('notice.compacted', { before: fmtTokens(event.before), after: fmtTokens(event.after) }));
      return;
    case 'results_trimmed':
      // Same rule, same reason: the trim pass reports what is left.
      if (Number(event.after) > 0) updateContextRing(Number(event.after), state.ctxMax || 0, null);
      showContextNotice(t('notice.trimmed', { n: event.elided || 0 }));
      return;
    case 'chat':
      // A LINE FROM SOMEBODY ELSE IN THE ROOM. It arrives on the same channel the transcript does, but it is not
      // part of it: nothing here touches `state.messages` or the history the model reads.
      receiveChat(event);
      return;
    case 'people':
      // THE ROSTER CHANGED. Somebody named themselves, or a window came or went, so the list is redrawn.
      collabPeople = Array.isArray(event.people) ? event.people : [];
      paintCollabPanel();
      return;
    case 'notice':
      // A COMPACTION ROW IS NOT A SENTENCE. `/compact` reports with a phase and the token counts either side of
      // the shrink, and flattening that to a toast threw the numbers away — the reader was told something happened
      // and not what it cost. The same treatment the agent's own `compacted` event gets: the ring follows the new
      // size, and the notice says before → after.
      if (event.role === 'compaction') {
        if (event.phase === 'done') {
          state.compacting = false;
          if (Number(event.after) > 0) updateContextRing(Number(event.after), state.ctxMax || 0, null);
          showContextNotice(t('notice.compacted', {
            before: fmtTokens(Number(event.before) || 0),
            after: fmtTokens(Number(event.after) || 0),
          }));
        } else if (event.phase === 'cancelled') {
          state.compacting = false;
          showContextNotice(t('notice.compactCancelled', { reason: '' }));
        } else {
          state.compacting = true;
          if (event.text) showContextNotice(String(event.text));
        }
        return;
      }
      // A BACKGROUND TASK FINISHED. The card the terminal draws is a headline and a detail line, and the task's
      // own output is deliberately NOT included — the model reads it through TaskOutput, and a reader who watched
      // that call should not see the same lines twice.
      if (event.role === 'bg_task') {
        if (event.text) showContextNotice(String(event.text));
        return;
      }
      // SOMETHING A COMMAND SAID. The server runs the terminal's own commands, and a command's output belongs in
      // the transcript — without this a `/version` that answered would look like a window that did nothing.
      if (event.text) showContextNotice(String(event.text));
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
    case 'ttsr': {
      // A STREAM RULE FIRED: the partial reply was discarded and the step retries with the rule
      // notice in front of the model. Say so, or the reader sees the answer cut off mid-word.
      showContextNotice(`rule "${event.rule}" matched — response discarded, retrying`);
      return;
    }
    case 'aborted':
    case 'stopped':
      // THE STOP IS VISIBLE ALREADY. The reader pressed it, the marker went away and the composer
      // came back; a toast saying "the turn was stopped" repeats what the window just showed.
      return;
    case 'done': {
      // The turn finished. `turn-done` does the finalising (streaming flag, session reload, queue drain);
      // this branch exists so the case is explicit rather than an accidental fall-through.
      //
      // AND IT IS THE LAST CHANCE TO SAY WHY A TURN FAILED. A run that fails before it produces anything emits
      // `error` and then `done`, with no `result` in between — the `result` branch below is what renders a
      // failure, so the reason was stored and never shown: the window went quiet and the prompt looked
      // swallowed.
      if (state.pendingError) {
        const raw = state.pendingError;
        const msg = typeof raw === 'string' ? raw : (raw && raw.message) || '';
        state.pendingError = null;
        state.messages.push({ role: 'tool', text: '', streaming: false,
          tool: { name: 'stderr', args: {}, output: msg ? t('error.send', { msg }) : t('error.failed'), status: 'err', open: true, failed: true } });
        renderMessages();
      }
      return;
    }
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
    case 'advisor_note': {
      // The advisor speaks for the user: its note becomes ghost text in the empty composer
      // and is accepted with Enter or Tab; it never enters the transcript.
      const noteText = String(event.text || '').replace(/^(note|concern|blocker):\s*/i, '').trim();
      if (noteText) {
        state.lastAdvisorNote = { severity: event.severity || 'note', text: noteText };
        paintAdvisorGhost();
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
      //
      // NOTHING IS CREATED HERE. This used to call `currentAssistant()`, which PUSHES an empty
      // assistant message when the last one is not streaming — so a run that failed before it
      // wrote one character left an empty bubble under the prompt. `onTurnDone` then re-read the
      // session record and replaced the whole list, and the prompt just sent looked swallowed.
      const reason = typeof event.error === 'string' ? event.error
        : (event.error && typeof event.error.message === 'string' && event.error.message) || '';
      if (reason) state.pendingError = reason;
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
    // A `turn-done` ON THIS CONNECTION ENDS THE REPLY STREAMING HERE. Comparing ids failed in
    // both directions — the transient `new-…` this window named versus the real one the server
    // assigned — and the early return left a finished reply marked as streaming: an empty bubble,
    // a caret, and no working marker because `activeTurn` had already been cleared.
    const wasThisTurn = state.activeTurn || state.messages.some((m) => m && m.streaming)
      || state.turnSessionId === sessionId || state.turnSessionId === finalId;
    // A TURN THAT ENDED OWNS NO PENDING DECISION, whether it ended cleanly or not. Cleared
    // first: everything below depends on nothing still waiting to be answered.
    clearTimeout(state.approvalTimer);
    state.approval = null;
    pendingApprovals.length = 0;
    state.activeTurn = false;
    state.turnSessionId = null;
    // RELEASE EVERY HELD TABLE TAIL before the final repaint (the CLI's releaseHoldback). The
    // hold lives on `_held`, and the text on `m.text` — putting the tail back is what makes the
    // finished reply show the completed table instead of ending at the prose before it.
    for (const m of state.messages) {
      if (m && m._held) {
        m.text = (m.text || '') + (m.text ? '\n' : '') + m._held;
        m._held = '';
      }
    }
    updateComposer();
    $('#approvalDock').hidden = true;
    paintWaitingTitle(false);
    if (!wasThisTurn) {
      // Not the visible session: refresh the rail and stop here, the transcript is untouched.
      await refreshSessions();
      return;
    }
    // THE STREAM IS OVER ON SCREEN TOO. Cleared before anything below can throw.
    for (const msg of state.messages) if (msg && msg.streaming) msg.streaming = false;
    // EVERY MESSAGE, not just the last: a turn that ended with a tool row left the assistant
    // message one or more behind the end, and its flag stayed set — so the next turn appended to
    // the reply before it and the transcript showed one ever-growing message.
    for (const msg of state.messages) if (msg && msg.streaming) msg.streaming = false;
    const m = state.messages[state.messages.length - 1];
    if (m && !String(m.text || '').trim() && !(m.tools || []).length && m.role === 'assistant') {
      // AN EMPTY BUBBLE IS NOT A REPLY. A turn that produced no prose (only tool calls, or none at
      // all) leaves an assistant bubble with nothing in it — a blank row between the tool cards,
      // with the copy button under it. Only the screen: the CLI is the one that writes the
      // transcript, and it does not save an empty message either.
      state.messages.pop();
    }
    // A NON-ZERO EXIT WITHOUT A RESULT MEANS THE PROCESS DIED. `turn-error` covers a failed
    // spawn and `result.error` a failed run; a crash or a kill had neither, so the window
    // showed a clean ending for a turn that produced nothing.
    //
    // AND ONLY WHEN STDERR SAID NOTHING. A CLI that failed on its own prints the reason to stderr, and that
    // reason is already on screen as its own row — adding "exited with code 1" under it is a second message
    // that explains nothing the first did not. This is the fallback for a silent death.
    if (Number(code) > 0 && !state.sawStderr) {
      state.messages.push({ role: 'tool', text: '', streaming: false,
        tool: { name: 'stderr', args: {}, output: t('error.cliExited', { code }), status: 'err', open: true, failed: true } });
    }
    state.sawStderr = false;
    state.stdinMode = false;
    state.stdinToolId = null;
    updateComposer();
    renderMessages();
    // THE TRANSCRIPT IS ALREADY RIGHT. It was built from the events as they arrived, and
    // re-reading the session file here would replace it with whatever the server had managed to
    // write — which, under a resident server, may be the state before the turn. Only the
    // metadata is refreshed: the rail (title, rounds) and the gauge.
    await refreshSessions();
    const doneId = finalId || sessionId;
    if (doneId && doneId === state.currentId) {
      const s = (state.sessions || []).find((x) => x.id === doneId);
      if (s) {
        state.rounds = Number(s.rounds) || state.rounds;
        // AWAITED, BECAUSE IT IS ASYNC. It resolves the session's cost through the price table, so the value
        // here is a Promise until it settles — assigning that to the status line printed "[object Promise]"
        // on every turn that ended with a known cost. Everything below still runs: the row is repainted when
        // the figure arrives instead of one frame earlier with the previous numbers.
        statusFromRecord(s).then((line) => {
          if (state.currentId !== doneId) return;
          state.statusLine = line;
          paintStatusLine();
        }).catch(() => { /* the previous line stays */ });
        // THE TITLE ARRIVES AFTER THE TURN, NOT BEFORE IT.
        //
        // `auto_title` names the conversation from its first exchange, so a session opened while it ran had
        // no name yet and this window never looked again — the header stayed empty for the rest of the
        // session even though the rail showed the name. The terminal writes its window title from the same
        // field and refreshed it here for the same reason.
        paintConvoTitle(s.title);
      }
    }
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
  // A FAILED TURN OWNS NO PENDING DECISION: its child is gone, so a dialog it opened can no
  // longer be answered.
  clearTimeout(state.approvalTimer);
  state.approval = null;
  pendingApprovals.length = 0;
  $('#approvalDock').hidden = true;
  paintWaitingTitle(false);
  // The error is the CLI's, not the model's. Appending it to the assistant bubble put a
  // transport failure inside the reply and styled it as prose; when the turn produced no text
  // yet, that bubble held nothing but the error, which read as the model saying it.
  //
  // ONLY AN EXISTING BUBBLE IS CLOSED. `currentAssistant()` PUSHES one when the last message is
  // not streaming, so a run that failed before writing anything left an empty assistant message
  // under the prompt — and the prompt just sent looked like it had been swallowed.
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'assistant' && last.streaming) last.streaming = false;
  // THE FAILURE BELONGS TO THE TURN THAT IS RUNNING, whatever id it was filed under. A new
  // conversation holds a transient id on this side and the named one on the other, so comparing
  // them dropped the error for exactly the case where it matters most: the first message of a
  // conversation that never answered. The cleanup above has already run, so leaving here still
  // releases the composer.
  const sameSession = finalId === state.currentId || sessionId === state.currentId;
  const ownsTurn = state.activeTurn && (!state.turnSessionId || state.turnSessionId === sessionId
    || state.turnSessionId === finalId || state.turnSessionId === state.currentId);
  if (!sameSession && !ownsTurn) { updateComposer(); return; }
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
  // THE CARD DOCKED ABOVE THE COMPOSER, not over the window. The reader needs the transcript —
  // that is what the call is about — and a modal hid it.
  $('#approvalDock').hidden = false;
  // THE COMPOSER STEPS ASIDE while a decision is pending. The turn is blocked on this answer, so
  // typing into the box would queue a message behind a call that cannot proceed until the click.
  // Keeping it visible but inert said the opposite of what was true.
  syncComposerForPendingDecision();
  // A WINDOW IN THE BACKGROUND CANNOT ASK. The card is the only sign that a turn is blocked on an
  // answer, and the CLI gives up after five minutes — so the title says it too, which is the one
  // part of the window a taskbar or an alt-tab list still shows.
  paintWaitingTitle(true);
  // The terminal answers an approval with one key; a window should not require a mouse.
  requestAnimationFrame(() => $('#approvalAllow').focus());
  // The CLI waits five minutes for an answer, then treats it as a denial. Do not leave a card on
  // screen that can no longer be answered.
  clearTimeout(state.approvalTimer);
  state.approvalTimer = setTimeout(() => {
    $('#approvalDock').hidden = true;
    paintWaitingTitle(false);
    // THE DECISION EXPIRES WITH THE CARD: the CLI has already treated the silence as a denial, so
    // keeping it here would let a stray click answer a turn that is over.
    state.approval = null;
    syncComposerForPendingDecision();
    showNextApproval();
  }, 5 * 60_000);
}

/** Is a question or an approval holding the turn? */
function hasPendingDecision() {
  return !!state.approval || !$('#questionSheet').hidden;
}

/**
 * Show or hide the composer according to whether a decision is pending.
 *
 * Docked cards share the composer's space, so the box underneath has nothing to do while one is
 * open: the turn is blocked and a typed line would sit in the queue behind it.
 */
function syncComposerForPendingDecision() {
  const pending = hasPendingDecision();
  for (const sel of ['.composer-wrap .new-card']) {
    const box = $(sel);
    if (box) box.hidden = pending;
  }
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
  if (!approved) markCallDeclined(a);
  if (approved && remember && a.name && a.args) {
    window.hncode.approvals.remember(a.sessionId, a.name, a.args);
    showContextNotice(t('approval.remembered', { what: toolLabel(a.name, a.args).target || a.name }));
  }
  state.approval = null;
  $('#approvalDock').hidden = true;
  paintWaitingTitle(false);
  syncComposerForPendingDecision();
  showNextApproval();
  if (!approved) renderMessages();
}

/**
 * Say on the card that a declined call did not run.
 *
 * NOTHING ELSE WILL. The tool never executed, so no `tool_result` arrives and the card kept its grey
 * "writing" dot for the rest of the turn - which reads as "still deciding" while the model had already
 * been told no.
 *
 * IT CANNOT BE FOUND BY ID. The approval carries its own request id (`ap-...`), generated when the prompt
 * is raised; the card is keyed by the provider's call id (`chatcmpl-tool-...`). The two never match, which
 * is why looking it up that way changed nothing on screen. The request does carry the tool's name, and the
 * card waiting for that answer is the newest one still in `writing` with the same name.
 */
function markCallDeclined(approval) {
  if (!approval || !approval.name) return;
  let match = null;
  for (const m of state.messages) {
    for (const tool of (Array.isArray(m && m.tools) ? m.tools : [])) {
      if (tool.status !== 'writing' || tool.name !== approval.name) continue;
      // THE NEWEST IS THE ONE WAITING. A turn can raise two calls of the same tool, and the older is
      // already running or finished; only the one at the end of the queue is blocked on this answer.
      if (!match || (tool.at || 0) >= (match.at || 0)) match = tool;
    }
  }
  if (!match) return;
  match.failed = true;
  match.status = 'err';
  match.output = t('approval.deniedNote');
  match.open = true;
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
const PAGES = { mcp: '#mcpPage', schedule: '#schedPage', plugins: '#pluginsPage', skills: '#skillsPage', collab: '#collabPage' };
// THE BUTTON THAT OPENS EACH VIEW. Without this the rail cannot say which one is open: `showPage` switched the
// panes and left every button looking identical. The new-session pane is in the list because it is a view too —
// it is the one the window starts on, and a rail that does not mark it reads as though nothing were open.
const PAGE_BUTTONS = {
  new: '#newSession',
  mcp: '#openMcp', schedule: '#openSchedule', plugins: '#openPlugins', skills: '#openSkills', collab: '#openCollab',
};

/** Mark the rail button for the open view, and clear the rest. */
function paintRailPage(name) {
  for (const [key, sel] of Object.entries(PAGE_BUTTONS)) {
    const b = $(sel);
    if (b) b.classList.toggle('on', key === name);
  }
}

function showPage(name) {
  const id = name && PAGES[name];
  if (!id) return hidePages();
  for (const sel of Object.values(PAGES)) {
    const el2 = $(sel);
    if (el2) el2.hidden = !(sel === id);
  }
  paintRailPage(name);
  // The conversation steps aside while a page is open, exactly as it does for a new session.
  $('.composer-wrap').hidden = true;
  $('#chatBody').hidden = true;
  $('#newPane').hidden = true;
  $('#sessionList').querySelectorAll('.session.active').forEach((n) => n.classList.remove('active'));
  if (name === 'mcp') loadMcpServers();
  if (name === 'schedule') loadSchedules();
  if (name === 'plugins') loadPluginsPage();
  if (name === 'skills') loadSkillsPage();
}

function hidePages() {
  for (const sel of Object.values(PAGES)) {
    const el2 = $(sel);
    if (el2) el2.hidden = true;
  }
  // A PAGE THAT CLOSED MUST NOT LEAVE ITS BUTTON LIT. This is every path back to the transcript, so it is the
  // one place that has to clear the mark.
  paintRailPage(null);
}

function showNewPane(on) {
  // A page is one of the main views; opening a session returns to the transcript.
  hidePages();
  // Only a REAL transition animates: `showNewPane(false)` also runs when a turn finishes and the
  // saved session is reopened, and the composer is already at the bottom then. Flipping from the
  // new-session pane's position in that case would fly it down from a place it never was.
  const fromNewPane = on ? null : flipSource();
  $('#newPane').hidden = !on;
  // THE NEW-SESSION PANE IS A PLACE LIKE ANY OTHER, so its button is marked the same way. It used to be the one
  // row that was tinted for being important rather than for being open, and a reader could not tell which of
  // the two things they were looking at.
  paintRailPage(on ? 'new' : null);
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
    // THE PANE AND THE ID ARE ONE FACT. Nothing has started, so nothing has an id — without this
    // they drift apart after a refresh, and a message sent from this pane went down the
    // existing-conversation path while the reader was looking at a fresh one. A running turn is
    // left alone: its id is what stop and steer are keyed on.
    if (!state.activeTurn) state.currentId = null;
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
  // ONLY THE SETTING DECIDES. The system preference is not read: a reader who turned motion on in HNCode asked
  // for it, and an operating system that prefers less motion elsewhere has no say over this window.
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
  // ONLY THE SETTING DECIDES. See `flipSource`: the system preference has no say over this window.
  if (document.documentElement.classList.contains('reduced-motion')) {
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
  // BOTH COMPOSERS START AT THE SAME HEIGHT.
  //
  // `autosizeComposer` only ran on `input`, so a box nobody had typed into kept the browser default for a
  // two-row textarea — 53px — while the other, having been typed into once, sat at the minimum 44px. The two
  // are the same field in two places, and they were nine pixels apart for as long as neither had focus.
  for (const id of ['#prompt', '#newPrompt']) {
    const box = $(id);
    if (box) autosizeComposer(box);
  }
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
  const mine = turnIsMine();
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
    // A FILLED GLYPH HAS TO ASK FOR IT. The stylesheet draws every icon as an outline (`fill: none`),
    // and that rule beats the element's own `fill` attribute — so the stop square, which is a solid
    // block, came out as an empty outline. `data-filled` is the flag the sheet looks for.
    if (wantStop) svg.setAttribute('data-filled', '');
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
  //
  // A CLASS, NOT `hidden`: the row slides out from under the card's top border, and `display: none`
  // cannot transition. `hidden` stays set as the "not available" mark the markup starts with, and
  // `up` is what the reader sees.
  // EVERY COPY, because only one of the two cards is displayed at a time. `#workingBar` names the
  // one in the permanent composer; the empty state carries its own. Both are driven here so
  // switching panes mid-turn does not lose the marker.
  for (const bar of document.querySelectorAll('.working-bar')) {
    if (mine) {
      // UNHIDE AND SHOW IN THE SAME TICK. The class used to be added from `requestAnimationFrame`,
      // and a later `updateComposer` could run the hide branch first — removing the class the
      // frame was about to add. The row then stayed at `opacity: 0` for the whole turn while the
      // stop button, set synchronously, was correct.
      if (bar.hidden) { bar.hidden = false; void bar.offsetWidth; }
      bar.classList.add('up');
    } else {
      bar.classList.remove('up');
      // Hidden once the fade has finished, so the row is not yanked out mid-transition.
      setTimeout(() => { if (!bar.classList.contains('up')) bar.hidden = true; }, 240);
    }
  }
  paintWorkingTodos();
  paintStackDepth();
  paintGoalLine();
  // STDIN MODE ANNOUNCEMENT. Without it the composer looked normal while every keystroke was
  // being routed into a process — a surprise the first time it happens. The placeholder states
  // it where the typing goes, and the card's outline marks the area the keystrokes land in.
  const box = $('#prompt');
  paintAdvisorGhost();
  const card = document.querySelector('.composer-wrap');
  if (card) card.classList.toggle('stdin', !!state.stdinMode);
}

/** Whether the advisor ghost may show: idle, empty composer, nothing queued. */
function advisorGhostText() {
  const note = state.lastAdvisorNote;
  if (!note || !note.text) return '';
  const box = $('#prompt');
  if (!box || box.value.trim()) return '';
  if (state.activeTurn || (state.queued || []).length) return '';
  return note.text;
}

/** Paint the advisor ghost into the empty composer placeholder, or the normal placeholder. */
function paintAdvisorGhost() {
  const box = $('#prompt');
  if (!box) return;
  const ghost = advisorGhostText();
  box.placeholder = ghost || (state.stdinMode ? t('chat.stdinPlaceholder') : t('chat.placeholder'));
  box.classList.toggle('advisor-ghost', !!ghost);
}

/** Accept the advisor ghost into the composer: it becomes an editable draft, not a send. */
function acceptAdvisorGhost() {
  const ghost = advisorGhostText();
  if (!ghost) return false;
  const box = $('#prompt');
  box.value = ghost;
  state.lastAdvisorNote = null;
  autosizeComposer(box);
  updateComposer();
  paintAdvisorGhost();
  box.setSelectionRange(ghost.length, ghost.length);
  return true;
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
  // THE PANE DECIDES, not the id. An id can still be set while the new-session pane is on
  // screen — a refresh leaves them out of step — and reading only the id sent the message down
  // the existing-conversation path: no pane switch, and every later message went to a composer
  // that had never come back.
  state.lastAdvisorNote = null;
  const isNew = !state.currentId || $('#newPane')?.hidden === false;
  const input = isNew ? $('#newPrompt') : $('#prompt');
  const text = expandPasteChips(input.value).trim();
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
  try { window.__sendLog.push('send: busyHere=' + busyHere); } catch { /* diagnostic */ }
    if (busyHere) {
      // Same shape as the ordinary path below: a queued line carries the session it was typed
      // against, or it would be drained into whichever conversation is opened next. The
      // ATTACHMENTS ride along too — a file dropped on a line that had to wait was dropped on the
      // floor, and the queued message arrived without the file it was about.
      try { window.__sendLog.push('send: QUEUED'); } catch { /* diagnostic */ }
    state.queued.push({ text, sessionId: state.turnSessionId || state.currentId, att: takeAttachments() });
      input.value = '';
      input.style.height = '';
      renderQueue();
      return;
    }
    const [command, ...rest] = text.slice(1).split(/\s+/);
    const arg = rest.join(' ');
    // Try a known command FIRST. A command like /model must not create a session id —
    // that would leave the next ordinary message looking for a saved session that does not
    // exist, and it would lose the workspace. "Known" covers both the ones this window answers
    // itself and the ones the server runs; `run` decides which, and returns false for anything
    // it will not consume.
    if (KNOWN_COMMANDS.has(command) && runCommand(command, arg)) {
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
    const att = takeAttachments();
    window.hncode.turn.start(state.currentId, withAttachmentPaths(commandText, att.paths),
      { workspace, permission: state.permission, plan: sessionPlanMode(), images: att.images, addDirs: state.addDirs.slice() });
    return;
  }

  // TEMPORARY — remove once the second message is confirmed to go through.
  try { window.__sendLog = (window.__sendLog || []); window.__sendLog.push('send: isNew=' + isNew + ' active=' + state.activeTurn + ' turnSid=' + String(state.turnSessionId).slice(-10) + ' cur=' + String(state.currentId).slice(-10)); } catch { /* diagnostic */ }
  // While a turn is running in THIS conversation, hold the line and send it when that turn ends.
  const busyHere = state.activeTurn && (!state.turnSessionId || state.turnSessionId === state.currentId);
  if (busyHere) {
    // THE LINE IS BOUND TO THE TURN'S SESSION, not to whatever is on screen. A queued line the
    // user typed against session A must not be steered into session B just because they switched
    // away while the turn ran — and `turnSessionId` is the only record of which one owns it.
    // The attachments ride along for the same reason the session id does: they belong to THIS line.
    state.queued.push({ text, sessionId: state.turnSessionId || state.currentId, att: takeAttachments() });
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

  // THE ATTACHMENTS ARE TAKEN BEFORE THE ROW IS PAINTED, so what the transcript shows is what the
  // run receives. Taking them at the `turn.start` call instead left the on-screen prompt without
  // the file paths the model was given — the two disagreed about the same message.
  const att = takeAttachments();
  const sent = withAttachmentPaths(text, att.paths);
  // THE PREVIOUS REPLY IS FINISHED. Its `streaming` flag decides whether `currentAssistant()`
  // reuses it or starts a new one, and a stale flag made every turn append to the reply before
  // it — three turns read as one ever-growing message.
  for (const prev of state.messages) if (prev && prev.streaming) prev.streaming = false;
  state.messages.push({ role: 'user', text: sent, tools: [], streaming: false });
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
  window.hncode.turn.start(state.currentId, sent, { workspace, permission: state.permission, plan: sessionPlanMode(), images: att.images, addDirs: state.addDirs.slice() })
    .then((res) => {
      // THE SERVER NAMED THE SESSION. A new conversation has no id until it does, and every
      // event arrives under the id it was given — so the window adopts it here. Without this the
      // working marker and the stop button both stayed off, because the turn they were watching
      // was running in a session the window had never heard of.
      if (res && res.ok !== false && res.sessionId) {
        const wasPlaceholder = !state.currentId || String(state.currentId).startsWith("new-");
        const moved = res.sessionId !== state.currentId;
        if (moved) {
          state.currentId = res.sessionId;
          // THE PAINTED KEYS MOVE WITH IT. The transcript already holds this turn's rows; only
          // the key they are filed under changes, and leaving the old one would make the next
          // repaint treat them as another session's.
          state._paintedSession = res.sessionId;
        }
        // THE TURN IS STILL THIS ONE. `turnSessionId` names the session whose turn is running,
        // and it was set when the click happened. Re-pointing it at the id the server chose is
        // what keeps the marker and the stop button on screen — leaving it on the old id made
        // every later `mine` test fail, so the turn appeared to end three hundred milliseconds
        // after it began.
        if (state.activeTurn) state.turnSessionId = res.sessionId;
        // PAINT FROM THE STATE THAT IS RUNNING, BEFORE THE RAIL IS REFRESHED. The rail reads
        // sessions from disk, and this one has not been written yet — a repaint driven by it
        // shows an idle conversation.
        updateComposer();
        renderMessages();
        if (wasPlaceholder) {
          // THE NEW SESSION GOES INTO THE RAIL NOW, not on the next read of the disk.
          //
          // `refreshSessions` reads the session list from disk, and the record for this turn has not been
          // written yet — so a fresh conversation ran with nothing in the rail until some later event
          // triggered a refresh. The id and the title are known here; the row is inserted optimistically and
          // the next real read replaces it.
          const known = state.sessions.find((s) => s.id === res.sessionId);
          if (!known) {
            // THE TITLE IS THE FIRST LINE, the same rule the server applies (`titleFromPrompt`). Waiting for
            // the disk meant the row read "untitled" for the whole first turn — the one turn the reader is
            // watching. Counted by code point, or an emoji in the prompt is split in half.
            const first = String(sent || '').replace(/\s+/g, ' ').trim();
            const chars = Array.from(first);
            const title = chars.length <= 20 ? first : chars.slice(0, 20).join('') + '…';
            state.sessions.unshift({
              id: res.sessionId,
              title,
              workspace: state.workspace || '',
              updatedAt: Date.now(),
              // THE DISK DOES NOT HAVE IT YET, and `refreshSessions` must not drop it when it reads a list
              // that predates the write. The next read that does include it clears the mark.
              _pending: true,
            });
            renderSessions(true);
          }
          refreshSessions();
        }
      }
      if (res && res.ok === false) {
        // THE EVENT ALREADY SAID SO. Main sends `turn-error` for the same failure, and both paths
        // wrote a row — the transcript showed one error twice. This is the fallback for a
        // failure that never reached the event channel.
        if (!state.pendingError) {
          state.messages.push({ role: 'assistant', text: t('error.start', { msg: res.error }), tools: [], streaming: false });
        }
        state.pendingError = null;
        state.activeTurn = false;
        state.turnSessionId = null;
        state.stdinMode = false;
        state.stdinToolId = null;
        updateComposer();
        renderMessages();
      }
    })
    // A REJECTED START IS A FAILED START, with the same release as the ok:false path — a
    // composer stuck in "working" over a turn that never spawned cannot be stopped.
    .catch((e) => {
      console.log("[send] REJECTED: " + ((e && e.stack) || e));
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

/** An arrow pointing down into the composer: put this line into the turn that is running. */
function iconArrow() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M8 3v7.5M4.5 7L8 10.5 11.5 7');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

/** A pencil: take this line back into the composer to change it. */
function iconPencil() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  // A diagonal nib and its baseline: the shape every editor uses for "edit", small enough for a row.
  path.setAttribute('d', 'M11 2.5l2.5 2.5-7.5 7.5H3.5V10z');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.4');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

/** A cross: drop this line from the queue. */
function iconCross() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4.5 4.5l7 7M11.5 4.5l-7 7');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  svg.appendChild(path);
  return svg;
}
/**
 * Number the visible rows of the composer stack, from the card outward.
 *
 * Step 1 is the row closest to the card; each layer beyond it adds one. Unused roles do not take a
 * number, so a plan alone is step 1 and the same plan with a queue above it becomes step 2.
 *
 * The order is bottom-up, which is the order they appear on screen: queue sits on the card, the plan
 * above it, the working row above that.
 */
function paintStackDepth() {
  // BOTTOM-UP: the layer nearest the card takes rung 1, each one above it another. Unused roles do
  // not consume a rung, so a plan alone is rung 1 and the same plan with a queue under it becomes
  // rung 2.
  const layers = ['#queueBar', '#workingTodos'];
  let step = 0;
  for (const sel of layers) {
    const n = $(sel);
    if (!n) continue;
    if (n.hidden) { n.style.removeProperty('--tint'); continue; }
    step += 1;
    n.style.setProperty('--tint', `var(--tint-${Math.min(step, 3)})`);
  }
  // THE WORKING ROW IS THE TOP OF WHICHEVER STACK IS ON SCREEN: one rung beyond whatever is under it.
  // Both copies take it, or the two panes show different colours for the same state.
  const top = `var(--tint-${Math.min(step + 1, 3)})`;
  for (const n of document.querySelectorAll('.working-bar')) {
    n.style.setProperty('--tint', top);
  }
}
/** The queued lines, shown above the composer so nobody wonders where their message went. */
function renderQueue() {
  const box = $('#queueBar');
  if (!box) return;
  box.textContent = '';
  box.hidden = !state.queued.length;

  state.queued.forEach((item, i) => {
    const row = el('div', 'queue-item');
    // THE LAYER, AS A LITERAL PERCENTAGE. `color-mix` will not evaluate `calc()` in its percentage,
    // so the step has to arrive pre-computed: the first queued line is one step beyond the queue,
    // and each one after it another.
    row.style.setProperty('--q-depth', `${22 + i * 6}%`);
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

    // TWO ICONS, NOT TWO WORDS. The terminal steers with Ctrl-S, which a window has no key for;
    // an arrow with a title is the same operation and costs no width on a one-line row. Remove
    // exists because a line queued by mistake could otherwise only be taken back by sending it.
    const steer = el('button', 'queue-act queue-steer');
    steer.type = 'button';
    steer.title = t('queue.steerHint');
    steer.setAttribute('aria-label', t('queue.steer'));
    steer.appendChild(iconArrow());
    steer.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.queued.splice(i, 1);
      renderQueue();
      window.hncode.turn.steer(item.sessionId || state.currentId, line);
    });
    row.appendChild(steer);

    // EDIT PUTS IT BACK IN THE COMPOSER. Steer sends it, the cross drops it, and neither lets a reader fix
    // a typo: a line queued by mistake could only be taken back by sending it.
    const edit = el('button', 'queue-act queue-edit');
    edit.type = 'button';
    edit.title = t('queue.edit');
    edit.setAttribute('aria-label', t('queue.edit'));
    edit.appendChild(iconPencil());
    edit.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.queued.splice(i, 1);
      renderQueue();
      const target = $('#prompt') || $('#newPrompt');
      if (!target) return;
      target.value = line;
      target.style.height = '';
      target.focus();
      target.setSelectionRange(target.value.length, target.value.length);
      target.dispatchEvent(new Event('input', { bubbles: true }));
    });
    row.appendChild(edit);

    const drop = el('button', 'queue-act queue-drop');
    drop.type = 'button';
    drop.title = t('queue.remove');
    drop.setAttribute('aria-label', t('queue.remove'));
    drop.appendChild(iconCross());
    drop.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.queued.splice(i, 1);
      renderQueue();
    });
    row.appendChild(drop);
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
  const mine = turnIsMine();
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
  // PUT THE QUEUED ATTACHMENTS BACK, so `send()` takes them exactly as it takes a live drop. They
  // were collected when the line was queued; without this the message would arrive without the
  // file it was written about, and the person would have no sign it had been dropped.
  if (next && typeof next === 'object' && next.att) {
    const all = [...(next.att.images || []), ...(next.att.paths || []).map((p) => ({ path: p, name: String(p).split(/[\\/]/).pop() || p }))];
    if (all.length) { state.attachments = all; paintAttachments(); }
  }
  send();
}

// @ file references in the composer, with the same token semantics as the terminal.
/**
 * A dropped file becomes an ATTACHMENT, whatever it is.
 *
 * It used to depend on the type: an image attached, everything else had its path typed into the
 * box. That made the same gesture mean two different things — a dropped PDF put a line of text in
 * the middle of what you were writing, and a dropped screenshot did not — and the path it inserted
 * was not obviously a file at all once the prompt got long.
 *
 * An attachment says what it is for every kind. An image carries its BYTES, because the provider
 * takes them as an image part and a screenshot has no file the model could open. Anything else
 * carries its PATH, which is what the read tools need and what the terminal inserts.
 */
async function handleDrop(e) {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!file) return;
  e.preventDefault();                 // otherwise the browser navigates to the file
  if (file.type && file.type.startsWith('image/')) { await attachImage(file, e.currentTarget); return; }
  const p = file.path;                // Electron's File carries the real path
  if (!p) return;
  state.attachments.push({ path: p, name: file.name || p.split(/[\\/]/).pop() || p, mimeType: file.type || '' });
  paintAttachments();
  return;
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
      // WHICH KIND IT IS, in a WORD: an image travels as bytes and a file as a path, and a
      // reader who cannot tell them apart has no way to predict what the model will receive.
      // Glyphs like / render as boxes in fonts that lack them; "img"/"file" never do.
      chip.appendChild(el('span', 'attach-kind', a.data ? 'img' : 'file'));
      chip.appendChild(el('span', 'attach-name', a.name || t('chat.imageN', { n: i + 1 })));
      const x = el('button', 'attach-x', '\u00d7');
      x.type = 'button';
      x.addEventListener('click', () => { state.attachments.splice(i, 1); paintAttachments(); });
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }
}

/**
 * Take the pending attachments, leaving nothing behind for the next message.
 *
 * Split by kind, because the two travel differently: an image goes over as BYTES in the `images`
 * option, and a file goes as its PATH appended to the prompt. Sending a path as an image part
 * would be a lie about its type, and sending bytes the provider cannot decode is a failed request.
 */
function takeAttachments() {
  const all = state.attachments.slice();
  state.attachments = [];
  paintAttachments();
  return {
    images: all.filter((a) => a.data),
    paths: all.filter((a) => a.path).map((a) => a.path),
  };
}

/** The prompt text with any attached file paths on the end, as lines of their own. */
function withAttachmentPaths(text, paths) {
  if (!paths || !paths.length) return text;
  return [String(text || ''), ...paths].join('\n');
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
// Collapsed paste chip, mirroring the TUI: the marker sits in the composer and expandPasteChips
// puts the full text back at send time. A large text paste folds even on one line.
const PASTE_STORE = { next: 1, map: new Map() };
/** Insert text at the caret of a textarea, replacing the selection. */
function composerInsert(box, text) {
  const start = box.selectionStart, end = box.selectionEnd;
  box.value = box.value.slice(0, start) + text + box.value.slice(end);
  box.setSelectionRange(start + text.length, start + text.length);
  box.dispatchEvent(new Event('input', { bubbles: true }));
}
/** Store the full text and return the chip text that stands in for it. */
function collapsePaste(rawText) {
  const text = String(rawText);
  const id = PASTE_STORE.next++;
  PASTE_STORE.map.set(id, text);
  const lines2 = text.split('\n').length;
  if (lines2 > 1) return `[paste #${id} +${lines2} lines]`;
  return `[paste #${id} ${text.length} chars]`;
}
/** Replace every [paste #N ...] marker with its stored text. */
function expandPasteChips(text) {
  const s = String(text || '');
  if (!s.includes('[paste #')) return s;
  return s.replace(/\[paste #(\d+) (?:\+\d+ lines|\d+ lines|\d+ chars|1 line|image)\]/g, (whole, id) => {
    const t2 = PASTE_STORE.map.get(Number(id));
    return t2 != null ? t2 : whole;
  });
}

async function onComposerPaste(e) {
  const dt = e.clipboardData;
  if (!dt) return;
  // THE SUPPRESS WINDOW STARTS HERE. See the keydown handlers — an Enter inside 120ms of this
  // paste is part of the paste, not a submit (the codex paste_burst window).
  lastPasteAt = Date.now();
  const pasted = String(dt.getData('text/plain') || '');
  // A CLIPBOARD THAT CARRIES AN IMAGE IS AN IMAGE, whatever else it also carries.
  //
  // Snipaste and the Windows snipping tool put the bitmap AND a string on the clipboard at once — often
  // the image's own path, sometimes an empty string. The text branch returned early on that string, so the
  // screenshot was dropped and the path was typed into the composer instead. The bitmap is what the person
  // meant: nothing else explains why a paste would carry one.
  const items = [...(dt.items || [])];
  const imageItem = items.find((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'));
  if (imageItem) {
    e.preventDefault();
    const file = imageItem.getAsFile();
    const ok = file ? await attachImage(file, e.currentTarget).catch(() => false) : false;
    if (!ok) showContextNotice(t('chat.imageFailed', { name: (file && file.name) || 'image' }));
    return;
  }
  const hasText = (dt.types || []).includes('text/plain') && pasted.trim();
  if (hasText) {
    // A PASTE THAT IS BIGGER THAN THE WINDOW SHOULD SAY SO. Dropping a whole log into the composer
    // is the usual way to fill a context by accident, and the number is the only thing that makes
    // the size visible before the send.
    // A BIG PASTE FOLDS INTO A CHIP, like the TUI: 600+ chars or multi-line.
    const pasteLines = (pasted.match(/\n/g) || []).length + 1;
    if (pasted.length >= 600 || pasteLines > 1) {
      e.preventDefault();
      composerInsert(e.currentTarget, collapsePaste(pasted));
      if (pasted.length > 8000) showContextNotice(t('chat.pastedLarge', { n: Math.round(pasted.length / 1000) }));
      return;
    }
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
  for (const file of files) {
    if (file.type && file.type.startsWith('image/')) {
      // The bytes are held for the next message; the composer text is untouched.
      const ok = await attachImage(file, input).catch(() => false);
      if (!ok) showContextNotice(t('chat.imageFailed', { name: file.name || 'image' }));
      continue;
    }
    // A PASTED FILE IS AN ATTACHMENT, NOT A LINE OF TEXT.
    //
    // It used to be typed into the composer as a bare path, which looked like something the reader had
    // written and could be edited into a path that no longer resolved. Dropping a file already attaches it;
    // pasting one now does the same, so both gestures produce the same chip and travel the same way.
    const p = file.path;
    if (!p) continue;
    if (state.attachments.some((a) => a.path === p)) continue;
    state.attachments.push({ path: p, name: file.name || p.split(/[\\/]/).pop() || p, mimeType: file.type || '' });
  }
  paintAttachments();
  // THE COMPOSER IS UNCHANGED: the file is a chip above it, not text inside it.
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
  // The clipboard goes through the main process — see `copyToClipboard`.
  copyText: (text) => copyToClipboard(text),
  // The drawn icon set the message rows use, so one stroke language everywhere. Without it the
  // action bar had no icon to draw and threw on the first copy.
  msgIcon,
});

// THE PLAN DOCK OPENS AND CLOSES.
// THE GRIP RESIZES THE LIST.
//
// A plan can be three items or thirty, and one fixed cap is wrong for both. The height the
// reader drags to is kept on `state`, so a repaint mid-turn does not snap the list back.
$('#todoDockGrip')?.addEventListener('pointerdown', (e) => {
  const list = $('#todoDockList');
  if (!list || list.hidden) return;
  e.preventDefault();
  const grip = $('#todoDockGrip');
  grip.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing-dock');
  const startY = e.clientY;
  const startH = list.getBoundingClientRect().height;
  const move = (ev) => {
    const next = Math.max(48, Math.min(600, startH + (ev.clientY - startY)));
    // THE LIST SCROLLS, SO ITS HEIGHT IS WHAT THE DRAG SETS; the cap above keeps a long plan
    // from pushing the composer off the screen.
    list.style.maxHeight = next + 'px';
    state.todoDockHeight = next;
  };
  const up = () => {
    document.body.classList.remove('resizing-dock');
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up);
    grip.removeEventListener('pointercancel', up);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
});

// THE HEADER IS THE TOGGLE. The state lives on `aria-expanded`, not on a flag, so a repaint in the
// middle of a turn cannot re-open a dock the reader had folded.
$('#todoDockHead')?.addEventListener('click', () => {
  const head = $('#todoDockHead');
  const open = head.getAttribute('aria-expanded') !== 'true';
  head.setAttribute('aria-expanded', open ? 'true' : 'false');
  paintWorkingTodos();
});
// ---- wiring ------------------------------------------------------------------

// AskUserQuestion: the tool blocks until this resolves, so the dialog owns the whole turn.
const questionDialog = createQuestionDialog({
  t, $,
  // BOTH EFFECTS OF A BLOCKED TURN: the title says so for a window in the background, and the
  // composer steps aside because the answer this card waits for comes before any new line.
  onWaiting: (waiting) => { paintWaitingTitle(waiting); syncComposerForPendingDecision(); },
});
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
    // A READ THAT CAME BACK EMPTY DOES NOT CLEAR THE CHOICE.
    //
    // This fires right after a save, and it used to assign whatever it got: when the read raced the write,
    // `current` and `effort` both came back empty and the chip fell back to the placeholder — a model that
    // HAD been saved looked lost, which is exactly the "I picked one and it says model again" report. An
    // empty answer here means "nothing to say yet", not "the user has no model".
    const pack = await window.hncode.models.read().catch(() => null);
    if (pack && pack.current) {
      state.models = pack;
      state.selectedModel = pack.current;
      state.selectedEffort = pack.effort || '';
    }
    renderModelChip();
    renderPermission();
    applyTheme((await window.hncode.theme.get()).configured);
    applyLang(await window.hncode.lang.get());
    // The font is a SETTING, not window state: it lives in config.toml beside the theme, so a
    // restart brings it back. Absent means the built-in stack.
    try {
      // THE FACE FIRST. A stored family name means nothing until its @font-face exists, so the
      // bytes are registered before the name is applied.
      restorePickedFont();
      const s = await window.hncode.settings.read();
      applyUiFont(s && s.ui_font ? s.ui_font : '');
    } catch { /* no config yet: the built-in stack stays */ }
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

// THE FONT APPLIES AS YOU TYPE and is written once typing stops. A font is a look, not a value
// with consequences — waiting for a Save button would mean judging a typeface from a text field.
// The write is debounced because a config.toml rewrite per keystroke is a disk write per keystroke.
let uiFontTimer = null;
$('#uiFontInput')?.addEventListener('input', (e) => {
  applyUiFont(e.target.value);
  clearTimeout(uiFontTimer);
  uiFontTimer = setTimeout(() => {
    window.hncode.settings.save('ui_font', String(e.target.value || '').trim()).catch(() => { /* retried on the next edit */ });
  }, 500);
});
// A PICKED FONT FILE IS REFERENCED BY ITS PATH.
//
// The text field already takes a CSS font-family list; what a file picker adds is the ability to
// use a face that is not installed. The file is declared as `@font-face` from a `file://` URL and
// the family that declaration names goes into the field — so the setting is a path plus a name,
// both readable, and the next launch re-declares it from the same path.
//
// The font must be re-declared on every launch because `@font-face` lives in the document, not in
// the config; the PATH is what is stored, so there is nothing to keep in sync.
const FONT_PATH_KEY = 'hncode.uiFontPath';

/** The family name a picked file is declared under. Stable for a given path. */
function fontFamilyFor(fontPath) {
  const base = String(fontPath || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  // A CSS ident: letters, digits, dash and underscore. The hash of the path keeps two files with
  // the same name in different folders apart.
  let h = 0;
  const s = String(fontPath || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return 'ui-' + base.replace(/[^A-Za-z0-9_-]/g, '') + '-' + h.toString(36);
}

/** Declare the @font-face for a file path, once. Returns the family name. */
function installFontFace(fontPath) {
  const family = fontFamilyFor(fontPath);
  const id = 'fontface-' + family;
  if (document.getElementById(id)) return family;
  // A FILE URL, because the renderer cannot read an arbitrary path but can load a URL. Backslashes
  // are replaced and the path is escaped: a Windows path pasted in unchanged is not a valid URL.
  const url = fontPath.startsWith('file:') ? fontPath : 'file:///' + String(fontPath).replace(/\\/g, '/');
  const style = document.createElement('style');
  style.id = id;
  style.textContent = `@font-face { font-family: "${family}"; src: url("${encodeURI(url)}"); font-display: swap; }`;
  document.head.appendChild(style);
  // A FONT THAT DOES NOT LOAD IS WORTH A WORD. `document.fonts.check` reports whether the face is
  // usable for a character once it has had a moment to load; a missing file leaves it false and
  // the setting silently stops meaning anything.
  if (document.fonts && document.fonts.load) {
    document.fonts.load(`16px "${family}"`).then(() => {
      if (!document.fonts.check(`16px "${family}"`)) noteFontMissing();
    }).catch(() => noteFontMissing());
  }
  return family;
}

/** Say, once, that the stored font file could not be loaded. */
let fontMissingNoted = false;
function noteFontMissing() {
  if (fontMissingNoted) return;
  fontMissingNoted = true;
  const note = $('#uiFontLoaded');
  if (note) {
    note.hidden = false;
    note.textContent = t('settings.uiFontMissing');
  }
}

/** Re-declare the stored font, so a restart keeps the face. */
function restorePickedFont() {
  try {
    const fontPath = localStorage.getItem(FONT_PATH_KEY) || '';
    if (fontPath) installFontFace(fontPath);
    return fontPath;
  } catch { return ''; }
}

$('#uiFontPick')?.addEventListener('click', async () => {
  const note = $('#uiFontLoaded');
  const picked = await window.hncode.ui.pickFont().catch(() => null);
  if (!picked) return;
  if (!picked.ok) {
    if (note) { note.hidden = false; note.textContent = t('settings.uiFontBad'); }
    return;
  }
  const family = installFontFace(picked.path);
  try { localStorage.setItem(FONT_PATH_KEY, picked.path); } catch { /* the face still applies */ }
  const input = $('#uiFontInput');
  // THE FAMILY FIRST, THEN THE STACK: a face with no glyph for a character falls back to the
  // built-in fonts instead of drawing a box.
  const value = `"${family}", sans-serif`;
  if (input) input.value = value;
  applyUiFont(value);
  window.hncode.settings.save('ui_font', value).catch(() => { /* the face still applies */ });
  if (note) { note.hidden = false; note.textContent = t('settings.uiFontLoaded'); }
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
  // A SNAPSHOT THAT DOES NOT NAME THIS CONVERSATION IS NOT EVIDENCE. While `turn:start` is in
  // flight the id here is the transient `new-…` and the snapshot is keyed by the assigned one, so
  // the lookup misses — and reading that miss as "not running" ended the turn a second after it
  // began. Only a snapshot that actually mentions this session may clear the flag.
  const known = me !== undefined;
  const active = !!(me && me.active);
  if (known && active !== state.activeTurn) {
    state.activeTurn = active;
    updateComposer();
  }
  // THE RAIL IS REBUILT AT MOST ONCE PER FRAME. A turn emits a start and an end, but a stop or a
  // remap can land several in one tick, and `renderSessions` touches every visible row.
  scheduleSessionsPaint();
});
// THE TERMINAL WRITES THE SAME SESSION FILES. When one changes on disk the rail and the open
// conversation are re-read — this is what makes a turn somebody is running in `hncode` appear here
// as it happens, without this window having to poll or spawn anything.
window.hncode.sessions.onStoreChanged(() => {
  // THE RAIL IS CHEAP: a header per session, and the list is what tells the reader a conversation
  // exists at all.
  refreshSessions();
  // A TURN RUNNING ANYWHERE HOLDS THIS. The file a turn is writing lags that turn, and reading it back
  // mid-stream replaces rows that are still arriving. `runtime` knows about every session, not only
  // this window's own turn — so a conversation running in a terminal no longer rebuilds the transcript
  // here on every save, which is what kept closing every card the reader had opened.
  const anyRunning = Object.values(state.runtime || {}).some((r) => r && r.active);
  if (state.activeTurn || anyRunning) return;
  if (!state.currentId || String(state.currentId).startsWith("new-")) return;
  // ONE RE-READ PER SECOND, NOT ONE PER SAVE. A turn saves every couple of seconds, and opening the
  // conversation each time re-reads a file that can be megabytes for a difference of a few messages.
  const now = Date.now();
  if (now - (state._storeReadAt || 0) < 1000) return;
  state._storeReadAt = now;
  openSession(state.currentId).catch(() => { /* the next change will try again */ });
});
window.hncode.turn.onEvent(onTurnEvent);
window.hncode.turn.onDone(onTurnDone);
window.hncode.turn.onError(onTurnError);

// RIGHT-CLICK ANYWHERE GIVES THE TEXT MENU. Electron draws none of its own, so without this a
// reply could not be copied by right-clicking at all. The rail's rows install their own handler
// with a different set of actions, and this stands aside for them.
document.addEventListener('contextmenu', (e) => {
  if (e.target && e.target.closest && e.target.closest('.rail-list')) return;
  e.preventDefault();
  openTextMenu(e);
});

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
  // NO EMPTY BUBBLE IS CREATED. `currentAssistant()` pushes one when the last message is not
  // streaming, so a CLI failure before any reply left a blank assistant row under the prompt.
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'assistant' && last.streaming) last.streaming = false;
  // THE REASON IS ALREADY ON SCREEN. The exit handler reads this to decide whether "exited with code N" adds
  // anything; when stderr spoke, it does not.
  state.sawStderr = true;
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

// WHAT THE PLUGINS ASKED FOR. Both arrive from the main process: a notice a plugin raised, and a
// request to repaint after it changed something the window draws.
if (window.hncode.plugins) {
  window.hncode.plugins.onNotice(({ text }) => {
    // The same quiet card every other context line uses; a plugin's message is informational in
    // the same way a compaction notice is.
    showContextNotice(String(text));
  });
  window.hncode.plugins.onRepaint(() => {
    paintPluginRail();
    renderMessages();
  });
  // The rows are drawn once the DOM exists; a plugin that registers nothing leaves the box hidden.
  paintPluginRail();
  loadPluginCommands();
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

/**
 * The segmented context bar, as one element.
 *
 * THE SEGMENTS AND THEIR ORDER ARE THE TERMINAL'S (`src/context-bar.js`): system prompt, user
 * messages, assistant, thinking, then tool results. Order is part of the reading — the session
 * grows left to right in the sequence the context does — and a window that reordered them would
 * be showing a different bar under the same numbers.
 *
 * `usage` fills the whole width, not the sum of the segments: the provider's count includes the
 * framing and the tool definitions that the per-message estimate cannot see, so drawing the
 * estimate as the bar made a 5%-full window look 95% empty. Each segment keeps its SHARE of the
 * estimate, and the empty tail is the room actually left.
 */
function contextBarNode(b, used, cap) {
  const wrap = el('div', 'ctx-bar-row');
  const bar = el('div', 'ctx-seg-bar');
  const byRole = b.byRole || {};
  // TWO FIGURES NEED COMPUTING, AND BOTH ARE SUBTRACTIONS.
  //
  // Thinking has no per-message source: `agent.js` keeps reasoning out of `messages` because it
  // must not be sent back, so it is whatever the gauge counts that the conversation does not — the
  // same subtraction `contextSegments` does in the terminal.
  //
  // Tool definitions ARE in the conversation's accounting but not in any message, so they are added
  // to `known` before that subtraction and then ride with the tool segment. Leaving them out of
  // `known` counted them as thinking AND drew them under tools: the same tokens twice.
  const toolDefs = Number(b.toolDefTokens) || 0;
  const known = (Number(byRole.system) || 0) + (Number(byRole.user) || 0)
    + (Number(byRole.assistant) || 0) + (Number(byRole.tool) || 0) + (Number(byRole.other) || 0) + toolDefs;
  const thinking = Math.max(0, (Number(used) || 0) - known);
  const segs = [
    { key: 'system', label: t('ctx.system'), tokens: Number(byRole.system) || 0 },
    { key: 'prompt', label: t('ctx.user'), tokens: Number(byRole.user) || 0 },
    { key: 'assistant', label: t('ctx.assistant'), tokens: Number(byRole.assistant) || 0 },
    { key: 'thinking', label: t('ctx.thinking'), tokens: thinking },
    { key: 'tools', label: t('ctx.toolResults'), tokens: (Number(byRole.tool) || 0) + toolDefs },
  ].filter((s) => s.tokens > 0);

  if (!segs.length) {
    wrap.appendChild(el('div', 'ctx-bar-note', t('ctx.unavailable')));
    return wrap;
  }

  // EVERY NON-ZERO SEGMENT GETS ROOM TO BE SEEN, and together they fill only the used part.
  //
  // `flex-grow` shares the width in proportion to the token counts; `min-width` is what keeps a 1%
  // segment from collapsing to a fraction of a pixel — which is what made this bar read as two
  // colours when it held five. The terminal has the same rule (`allocateBarColumns`: one column
  // minimum each) for the same reason: a segment nobody can see is a segment nobody can read.
  //
  // The free tail's basis is the room ACTUALLY left, so the coloured part ends where the
  // percentage beside it says it should.
  const sum = segs.reduce((n, s) => n + s.tokens, 0) || 1;
  for (const s of segs) {
    const piece = el('div', 'ctx-seg ctx-seg-' + s.key);
    piece.style.flex = `${s.tokens} 1 0`;
    piece.style.minWidth = '3px';
    const pct = Math.round(s.tokens / sum * 100);
    piece.title = `${s.label} ${fmtTokens(s.tokens)} (${pct}%)`;
    bar.appendChild(piece);
  }
  // The free tail takes the rest: `flex-grow` on its own would let it grow to an equal share, so
  // its basis is the room actually left.
  const free = el('div', 'ctx-seg-free');
  free.style.flex = cap > 0 ? `${Math.max(0, cap - used)} 1 0` : '1 1 0';
  bar.appendChild(free);
  wrap.appendChild(bar);

  const left = cap > 0 ? Math.max(0, cap - used) : 0;
  wrap.appendChild(el('div', 'ctx-bar-note', `${t('ctx.free')} ${fmtTokens(left)}`));
  return wrap;
}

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

  // THE BAR THE TERMINAL DRAWS UNDER ITS STATUS LINE. The panel listed shares as separate bars,
  // one per category, which answers "how big is each" but not "what is the whole made of" — the
  // question the ring above it invites. This is one bar, in the terminal's own order and colours,
  // so the two front ends show the same picture of the same window.
  box.appendChild(contextBarNode(b, used, cap));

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
  // WHERE THE MENU WAS OPENED DECIDES THIS ROW. From the composer it is the only way to reach
  // credential setup without leaving the conversation. From Settings it duplicates a pane that is
  // already listed by that name, and inside a three-row menu it read as a third model choice.
  const providers = $('#configProviders');
  if (providers) providers.hidden = state.modelSlot !== 'model' || !!state.modelOpenedFromSettings;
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
  // KEEP IN STEP WITH .mm-sub's width in style.css: this number is what decides the side.
  const SUB_W = 420;
  const style = sub.style;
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
    // THE LEVEL GOES WITH IT. `models.save` deletes the `effort` key when it is not given one, so
    // choosing a model without saying which level wrote away the level that was in force: the
    // next start read no level and the window showed the default. The level travels unless the
    // new model does not offer it.
    const entry = state.models.models.find((x) => x.id === id);
    const offer = (entry && entry.effortLevels) || [];
    const effort = state.selectedEffort && (!offer.length || offer.includes(state.selectedEffort))
      ? state.selectedEffort : '';
    // A REFUSED SAVE IS NOT SILENT. This call used to be fire-and-forget, so a write that failed left the
    // chip showing the new choice and config.toml holding the old one — the next start read the old value and
    // the click looked like it had never happened.
    window.hncode.models.save({ model: id, effort }).then((ok) => {
      if (ok !== false) return;
      showContextNotice(t('settings.saveFailed'));
      // PUT THE CHIP BACK. `state.selectedModel` was changed by the click, and leaving it wrong makes the
      // window describe a configuration that is not on disk.
      state.selectedModel = state.models.current || '';
      renderModelChip();
    }).catch((e) => {
      showContextNotice(t('settings.saveFailed'));
      console.error('[model] save failed:', e && e.message);
    });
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
  // would land on an unrelated model after a keystroke. The KEYBOARD STATE resets with it — the
  // tint went away with the list, and the next list has not been keyed through yet.
  modelCursor = 0;
  modelCursorActive = false;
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
      // ONLY THE TICK. The row already carries the `on` class and the highlight; a second label
      // saying the same thing in words was noise at the right edge of every row. The mark itself is
      // DRAWN by CSS (see .mi-check), so the element carries no text at all.
      if (m.id === state.selectedModel) row.appendChild(el('span', 'mi-check'));
      row.addEventListener('click', () => {
        // Only the DEFAULT slot is what the composer sends. A subagent or secondary choice is
        // a different setting, and moving the composer's chip for it would misreport the turn.
        if (state.modelSlot === 'model') {
          state.selectedModel = m.id;
          // THE LEVEL TRAVELS WITH THE MODEL UNLESS THE NEW ONE CANNOT TAKE IT. It used to be
          // cleared here, and clearing it DELETED the `effort` key from config.toml — so the next
          // start found no level and the window showed the default instead of the one that was
          // chosen. A level the new model does not offer is not a preference, it is noise, so that
          // one is dropped; every other level is kept.
          const entry = state.models.models.find((x) => x.id === m.id);
          const offer = (entry && entry.effortLevels) || [];
          if (state.selectedEffort && offer.length && !offer.includes(state.selectedEffort)) {
            state.selectedEffort = '';
          }
        }
        chooseModelFor(state.modelSlot, m.id);
        // THE CATALOGUE'S "CURRENT" MARK COMES FROM `state.models.current`, which only moves when
        // the pack is re-read. Writing the choice and leaving the catalogue stale made the models
        // page keep marking the OLD one — which reads as "the choice did not save" — and left its
        // "use as default" button offering a model that was already default.
        window.hncode.models.read().then((pack) => {
          // A PACK WITH NO `current` IS A READ THAT LOST A RACE, not a user who unset the model. Assigning
          // it moved the catalogue's mark to nothing and the chip to the placeholder, right after a click
          // that had just written a value.
          if (pack && pack.current) state.models = pack;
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
        // Same guard as the list rows: a pack with no `current` is a read that raced the write.
        if (pack && pack.current) state.models = pack;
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
  // THE CURSOR IS A KEYBOARD STATE, NOT A HIGHLIGHT. Painting it on the first row as soon as the
  // list renders read as a selection — a tint on a row the reader never touched. The class goes on
  // only once the arrow keys have actually moved it.
  if (!modelCursorActive) {
    rows.forEach((r) => r.classList.remove('cursor'));
    return;
  }
  rows.forEach((r, i) => r.classList.toggle('cursor', i === modelCursor));
  const at = rows[modelCursor];
  // Only when the input has focus: a hovered menu with a highlighted row would suggest a
  // selection the keyboard does not own at that moment.
  if (at && document.activeElement === $('#modelSearch')) at.scrollIntoView({ block: 'nearest' });
}
// Whether the arrow keys have moved the cursor since the list was drawn. False until they do.
let modelCursorActive = false;
function moveModelCursor(delta) {
  const rows = modelListRows();
  if (!rows.length) return;
  modelCursor = (modelCursor + delta + rows.length) % rows.length;
  modelCursorActive = true;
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
    if (level === chosen) row.appendChild(el('span', 'mi-check'));
    row.addEventListener('click', () => {
      state.selectedEffort = level;
      window.hncode.models.save({ model: state.selectedModel, effort: level });
      renderEffortList();
      renderModelRoot();
      renderModelChip();
      // THE LIST STAYS OPEN. Picking a level used to fold it away at the moment the reader most
      // wants to compare, so the other levels were never seen again without reopening the menu.
      // The check mark moves instead.
    });
    list.appendChild(row);
  }
  if (!levels.length) list.appendChild(el('div', 'mm-empty', t('model.noEffort')));
}

/**
 * Put the model menu beside its chip, on whichever side has room.
 *
 * IT ALWAYS OPENED UPWARD, which is right for the composer — that chip sits at the bottom of
 * the window, and growing up is the only direction available. The settings pane opens the same
 * menu from the TOP of the page, where "upward" means the box is squeezed into the strip above
 * the chip and most of the list is cut off. The direction is now decided from the space that
 * actually exists, the same way `placePopover` decides for every other popover.
 */
function placeModelPopover(pop, chip) {
  if (!pop || !chip) return;
  const r = chip.getBoundingClientRect();
  // THE ROOT'S width, which the left clamp needs. The submenu's own width lives in .mm-sub.
  const W = 268;
  const GAP = 8;

  pop.style.left = Math.min(window.innerWidth - W - 12, Math.max(12, r.left)) + 'px';

  // The list needs room; the root is short. A menu that opens downward when there is a whole
  // page below the chip is the difference between a list and a slit.
  const above = r.top - GAP - 12;
  const below = window.innerHeight - r.bottom - GAP - 12;
  // Prefer the larger side, but always honour the side that actually fits a usable menu.
  const MIN = 220;
  const goUp = above >= below || below < MIN;

  pop.style.top = goUp ? 'auto' : (r.bottom + GAP) + 'px';
  pop.style.bottom = goUp ? (window.innerHeight - r.top + GAP) + 'px' : 'auto';
  // Capped to the room on the chosen side: the CSS ceiling is viewport-relative and cannot know
  // where the anchor sits, so a tall list walked off the edge it was growing toward.
  pop.style.maxHeight = Math.max(120, (goUp ? above : below)) + 'px';

  // VISIBLE, not hidden: the list opens BESIDE the root, so an overflow clip on the box would
  // cut it to nothing. The panes cap their own heights instead.
  pop.style.overflow = 'visible';
  // The submenu is anchored to the root's bottom edge; when the menu grows DOWNWARD that edge is
  // the wrong one, so the root sits at the top instead.
  pop.classList.toggle('down', !goUp);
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
  // IN A COLLABORATION THE LIST IS THE HOST'S. The shared turn runs on the peer's machine with the
  // peer's providers; a menu drawn from this machine's config advertised models it would never use
  // and hid the ones it would. `share_info` carries the server's own list — refresh it here, and
  // render whatever is available now so the menu is never blank while the request is in flight.
  // THE SCROLL POSITION RETURNS, so a long list is not a climb from the top on every open. The
  // choice lives in localStorage; a fresh window starts at the top.
  renderModelList('');
  if (collab) {
    window.hncode.collab.shareInfo().then((info) => {
      if (!info || !Array.isArray(info.models) || !info.models.length) return;
      state.models = { ...state.models, models: info.models, current: info.model || state.models.current };
      state.selectedModel = info.model || state.selectedModel;
      state.selectedEffort = info.effort || '';
      renderModelChip();
      if (!pop.hidden) { renderModelRoot(); renderModelList($('#modelSearch').value); renderEffortList(); }
    }).catch(() => { /* the peer is gone; the local list stays */ });
  }
  renderEffortList();
  openSub(null);
  restoreModelScroll();
}

// THE LIST'S SCROLL POSITION, remembered between opens. A long list re-opened from the top makes
// the reader climb to where they were; a chosen model does not move, so neither should the view.
// In localStorage, because the menu is opened and closed dozens of times in a session and the
// position is a preference, not a state this window must reconstruct.
const MODEL_SCROLL_KEY = 'hncode.modelMenuScroll';
function savedModelScroll() {
  const n = Number(localStorage.getItem(MODEL_SCROLL_KEY));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function rememberModelScroll() {
  const list = $('#modelList');
  if (list) { try { localStorage.setItem(MODEL_SCROLL_KEY, String(list.scrollTop)); } catch { /* nothing to do */ } }
}
function restoreModelScroll() {
  const list = $('#modelList');
  if (list) list.scrollTop = savedModelScroll();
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
 * on an event that might not arrive — a window with reduced motion on, a panel whose entrance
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

function closeModelPopover() {
  // THE POSITION IS SAVED ON THE WAY OUT, not on the way in: scrolling happens while the menu is
  // open, so the last view before closing is the one to restore next time.
  rememberModelScroll();
  hidePopover($('#modelPopover'));
}


// ---- wiring ------------------------------------------------------------------

for (const id of ['#sendBtn', '#newSendBtn']) {
  $(id)?.addEventListener('click', (e) => {
    // STOP IS THE SESSION'S OWN, matching `updateComposer`: the button only shows a stop glyph
    // when this conversation owns the turn, so it must only stop that one.
    const mine = turnIsMine();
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
  const mine = turnIsMine();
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
  const micNew = $('#newMicBtn');
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  // NO RECOGNISER MEANS NO BUTTON, on EITHER composer. The empty state carries its own mic (the new
  // session is where a conversation begins), and hiding only one of them left a visible button that did
  // nothing at all — which is exactly the "点不动" a reader reported.
  if (!Rec || (!mic && !micNew)) {
    if (mic) mic.hidden = true;
    if (micNew) micNew.hidden = true;
    return { available: false, toggle() {}, holdStart() {}, holdEnd() {} };
  }
  const note = $('#micNote');
  const noteNew = $('#newMicNote');
  // THE NOTE BESIDE WHICHEVER MIC WAS TOUCHED. The two composers are siblings and only one is on screen;
  // painting the failure beside the other one put the message on a hidden row.
  const notes = () => [note, noteNew].filter(Boolean);
  const paintNote = (msg, bad) => {
    for (const n of notes()) {
      n.textContent = msg || '';
      n.hidden = !msg;
      n.classList.toggle('failed', !!bad);
    }
  };
  let rec = null;
  let on = false;
  let held = false;
  let base = '';          // what the field held when this utterance began
  // WHY THE LAST ATTEMPT DID NOT WORK, said next to the button. The failure used to arrive as a
  // transcript row far from the thing that was clicked, so a button that lit up for 300ms and went
  // dark again looked like it had done nothing at all.
  const mics = () => [mic, micNew].filter(Boolean);
  let sayTimer = null;
  const say = (msg) => {
    for (const m of mics()) m.title = msg || t('voice.hint');
    if (!msg) return;
    paintNote(msg, true);
    for (const m of mics()) m.classList.add('failed');
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => {
      for (const m of mics()) m.classList.remove('failed');
      for (const m of mics()) m.title = t('voice.hint');
      paintNote('', false);
    }, 8000);
  };
  const setOn = (v) => {
    on = v;
    for (const m of mics()) {
      m.classList.toggle('on', v);
      m.setAttribute('aria-pressed', v ? 'true' : 'false');
      m.title = v ? t('voice.listening') : t('voice.hint');
    }
    if (v) { clearTimeout(sayTimer); paintNote(t('voice.listening'), false); }
    else if (!notes().some((n) => n.classList.contains('failed'))) paintNote('', false);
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
  // BOTH BUTTONS TOGGLE. Only the conversation's mic was wired, so the new-session pane's mic drew
  // itself, accepted the click, and did nothing — the report was "点不动".
  for (const m of mics()) m.addEventListener('click', () => toggle());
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
  if (!q) { paintFindCount(); return; }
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
  // CTRL+G, the terminal's external-editor chord. The composer's whole draft goes to the system
  // editor and comes back as whatever was saved: a long prompt is easier to write in an editor
  // that has real navigation than in a growing textarea. The main process owns the spawn.
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
    const editing = document.activeElement;
    if (!editing || !(editing.tagName === 'TEXTAREA' || editing.tagName === 'INPUT') || editing.id === 'findInput' || editing.id === 'pickSearch') return;
    e.preventDefault();
    const box = editing;
    (async () => {
      const r = await window.hncode.shell.compose(box.value || '');
      if (!r || !r.ok) { showContextNotice(r && r.error ? r.error : t('editor.failed')); return; }
      applyExternalEdit(box, String(r.text || '').replace(/\r\n/g, '\n'));
      showContextNotice(t('editor.done'));
    })().catch(() => showContextNotice(t('editor.failed')));
  }
}, true);

/**
 * Apply an externally edited draft — the codex apply_external_edit contract.
 *
 * THE ATTACHMENTS FOLLOW THE TEXT. A paste chip the reader deleted while in the editor must not
 * come back, and one they re-typed a marker for must not silently vanish: each attachment SURVIVES
 * only while its name still appears in the returned text. The composer value, the attachment strip
 * and the caret all land in the state the reader expects — cursor at the end, where an editor hand-off
 * naturally resumes.
 */
function applyExternalEdit(box, text) {
  box.value = text;
  if (Array.isArray(state.attachments) && state.attachments.length) {
    state.attachments = state.attachments.filter((a) => {
      const name = String(a.name || '');
      return !name || text.includes(name);
    });
    paintAttachments();
  }
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}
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
  if (histSearch && !(e.ctrlKey || e.metaKey) && e.key !== 'Control' && e.key !== 'Meta') histSearch = null;
  // Advisor ghost: Enter or Tab accepts it into the composer instead of sending.
  if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.isComposing && !$('#prompt').value.trim()) {
    if (acceptAdvisorGhost()) { e.preventDefault(); return; }
  }
  if (composerKillKey(e, e.target)) return;
  if (composerHistorySearch(e, e.target)) return;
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
  // PASTE ENTER SUPPRESSION, the codex paste_burst window (PASTE_ENTER_SUPPRESS_WINDOW, 120ms).
  // An Enter arriving just after a paste is part of the paste — clipboard managers and IMEs
  // replay programmatic key events, and a multi-line paste followed by a keydown Enter in the
  // same burst SUBMITTED the message and threw away the rest of the clipboard. Inside the
  // window, Enter is a newline; a real second press (a human re-presses) still submits.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && Date.now() - lastPasteAt < 120) {
    e.preventDefault();
    return;
  }
  // Prompt history, the terminal's ↑. One implementation for both composers.
  if (walkHistory(e, e.target)) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); rememberPrompt(e.target.value, state.attachments); send(); }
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
    // THE DRAFT'S OWN ATTACHMENTS ARE STASHED WITH ITS TEXT. Moving through history must be able
    // to put both back, or stepping down to the draft restores the words and drops the picture.
    state.historyDraft = input.value;
    state.historyDraftAtt = state.attachments.slice();
    state.historyIdx = hist.length;
  }
  state.historyIdx += up ? -1 : 1;
  if (state.historyIdx >= hist.length) {
    state.historyIdx = -1;
    input.value = state.historyDraft || '';
    state.attachments = (state.historyDraftAtt || []).slice();
    paintAttachments();
  } else if (state.historyIdx < 0) {
    state.historyIdx = 0;
    applyHistoryEntry(hist[0], input);
  } else {
    applyHistoryEntry(hist[state.historyIdx], input);
  }
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * One history entry onto the composer: its text and, when it carried attachments, those too.
 *
 * THE ATTACHMENT BAR IS THE PROOF. Text restored alone would leave the reader believing the picture
 * is still there when the bar is empty; restoring both is the only state that tells the truth. An
 * entry older than this feature carries no `att`, which reads exactly as "no attachments" — the same
 * reading a bare string always had.
 */
function applyHistoryEntry(entry, input) {
  input.value = histText(entry);
  state.attachments = histAtt(entry).slice();
  paintAttachments();
}

const PROMPT_HISTORY_MAX = 200;
function promptHistory() {
  try { return JSON.parse(localStorage.getItem('hncode.history.' + (state.currentId || 'new')) || '[]'); }
  catch { return []; }
}
/**
 * Send-time snapshot of the composer: the text AND what was attached to it.
 *
 * ONE ENTRY SHAPE, TWO FIELDS. Older history stored a bare string; every reader below accepts both,
 * so nothing breaks on the first run after this change. An attachment whose data was a pasted IMAGE
 * rides as its data URL (it already does — `state.attachments` holds `{data, name, mimeType}`), so
 * a restored draft re-attaches the picture exactly as it went out.
 */
function rememberPrompt(text, attachments) {
  const t2 = String(text || '').trim();
  if (!t2) return;
  const key = 'hncode.history.' + (state.currentId || 'new');
  let hist = [];
  try { hist = JSON.parse(localStorage.getItem(key) || '[]'); } catch { /* start over */ }
  const last = hist[hist.length - 1];
  const lastText = typeof last === 'string' ? last : (last && last.text);
  if (lastText === t2) return;
  const att = (Array.isArray(attachments) && attachments.length) ? attachments.slice() : null;
  hist.push(att ? { text: t2, att } : t2);
  while (hist.length > PROMPT_HISTORY_MAX) hist.shift();
  try { localStorage.setItem(key, JSON.stringify(hist)); } catch { /* quota: history is a nicety */ }
  state.historyIdx = -1;
  state.historyDraft = '';
}

/** The text of a history entry, whatever shape it was stored in. */
function histText(entry) {
  return typeof entry === 'string' ? entry : String((entry && entry.text) || '');
}

/** The attachments of a history entry, or [] when it predates them. */
function histAtt(entry) {
  return (entry && Array.isArray(entry.att)) ? entry.att : [];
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
  // AND ITS PARKED DRAFT. Both live under the session id, and both are work the reader typed —
  // a session that is gone takes both with it, or they sit on disk forever.
  try { localStorage.removeItem('hncode.draft.' + id); } catch { /* nothing to remove */ }
  state.draftsBySession.delete(id);
}

/**
 * The composer draft, parked on DISK by session.
 *
 * `draftsBySession` (the in-memory map) already survives a session switch; this is the half it
 * cannot cover — a window restart. localStorage under the session id, written on every park and
 * read when the session opens. An empty draft REMOVES the entry: a park that keeps stale text
 * after the user cleared the box would resurrect words they deliberately deleted.
 */
function parkDraft(id, text) {
  if (!id) return;
  const key = 'hncode.draft.' + id;
  try {
    const t = String(text || '');
    if (t.trim()) localStorage.setItem(key, t);
    else localStorage.removeItem(key);
  } catch { /* quota: a draft is a nicety */ }
  // The in-memory map stays the working copy for the current window.
  if (String(text || '').trim()) state.draftsBySession.set(id, String(text));
  else state.draftsBySession.delete(id);
}

function loadDraft(id) {
  if (!id) return '';
  // THE LIVE MAP FIRST — a draft parked this session is fresher than the disk copy, which may
  // predate edits made since.
  if (state.draftsBySession.has(id)) return state.draftsBySession.get(id) || '';
  try { return localStorage.getItem('hncode.draft.' + id) || ''; }
  catch { return ''; }
}

/**
 * Grow the composer to fit its text, without forcing a layout on every keystroke.
 *
 * The obvious version — set `height: auto`, read `scrollHeight`, write the height back — is a forced
 * synchronous layout, and it measured 319ms per keystroke on a conversation with 30 rows on screen. Every
 * character paid it, which is what "typing is slow in a long conversation" actually was.
 *
 * Two changes make it cheap. The height is computed from the LINE COUNT, which the browser gives us
 * without layout, and it is only written when the count changes — so typing inside a line touches the
 * style attribute not at all.
 */
const COMPOSER_LINE = 22;
const COMPOSER_MIN = 44;
const COMPOSER_MAX = 160;
function autosizeComposer(box) {
  if (!box) return;
  const explicit = String(box.value || '').split('\n').length;
  // WRAPPED TEXT IS NOT COUNTED HERE. Measuring it needs `scrollHeight`, which is the layout this
  // function exists to avoid; a long paragraph grows one step late, on the frame after the text wraps.
  const wanted = Math.min(COMPOSER_MAX, Math.max(COMPOSER_MIN, explicit * COMPOSER_LINE + 20));
  // COMPARED AGAINST THE STYLE, not a private field: callers clear the height to collapse the box, and a
  // cached value would then disagree with what is on screen.
  if (box.style.height === wanted + 'px') return;
  box.style.height = wanted + 'px';
}

// Emacs-style kill ring for the composer: Ctrl+K kills to end of line, Ctrl+W kills the
// previous word, Ctrl+Y yanks the most recent entry; consecutive kills accumulate.
const killRing = { ring: [], limit: 10, index: -1 };
function killPush(text, accumulate) {
  if (!text) return;
  if (accumulate && killRing.ring.length) killRing.ring[killRing.ring.length - 1] += text;
  else { killRing.ring.push(text); if (killRing.ring.length > killRing.limit) killRing.ring.shift(); }
  killRing.index = -1;
}
function killYank(pop) {
  if (!killRing.ring.length) return null;
  if (pop && killRing.index >= 0) {
    killRing.index = (killRing.index - 1 + killRing.ring.length) % killRing.ring.length;
  } else {
    killRing.index = killRing.ring.length - 1;
  }
  return killRing.ring[killRing.index];
}
let lastEditKind = null;

/** Apply the kill ring to a composer keydown; returns true when the key was consumed. */
function composerKillKey(e, box) {
  if (!box || e.isComposing) return false;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey || e.shiftKey) return false;
  const key = e.key.toLowerCase();
  if (key !== 'k' && key !== 'w' && key !== 'y') return false;
  const value = box.value;
  const caret = box.selectionStart;
  if (key === 'k') {
    const tail = value.slice(caret);
    if (!tail) return false;
    e.preventDefault();
    killPush(tail, lastEditKind === 'kill');
    box.value = value.slice(0, caret);
    box.setSelectionRange(caret, caret);
    lastEditKind = 'kill';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (key === 'w') {
    const before = value.slice(0, caret);
    const cut = before.replace(/\S+\s*$|\s+$/, '').length;
    const killed = before.slice(cut);
    if (!killed) return false;
    e.preventDefault();
    killPush(killed, lastEditKind === 'kill');
    box.value = before.slice(0, cut) + value.slice(caret);
    box.setSelectionRange(cut, cut);
    lastEditKind = 'kill';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  const entry = killYank(lastEditKind === 'yank');
  if (entry == null) return false;
  e.preventDefault();
  box.value = value.slice(0, caret) + entry + value.slice(caret);
  box.setSelectionRange(caret + entry.length, caret + entry.length);
  lastEditKind = 'yank';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

// Ctrl+R history search: cycles backwards through prompt history matching what is typed.
let histSearch = null;
/** Ctrl+R in the composer: search history; returns true when the key was consumed. */
function composerHistorySearch(e, box) {
  if (!box || e.isComposing) return false;
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
  if (e.key.toLowerCase() !== 'r') return false;
  e.preventDefault();
  e.stopPropagation();
  const hist = promptHistory().map(histText);
  if (!hist.length) return true;
  if (!histSearch) histSearch = { query: box.value, cursor: hist.length, tried: new Set() };
  const q = histSearch.query.toLowerCase();
  for (let i = histSearch.cursor - 1; i >= 0; i--) {
    const text = String(hist[i] || '');
    if (q && !text.toLowerCase().includes(q)) continue;
    if (q && histSearch.tried.has(text)) continue;
    histSearch.cursor = i;
    histSearch.tried.add(text);
    box.value = text;
    box.setSelectionRange(text.length, text.length);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return true;
}

$('#prompt').addEventListener('input', (e) => {
  if (lastEditKind !== 'kill' && lastEditKind !== 'yank') lastEditKind = null;
  state.lastAdvisorNote = null;
  autosizeComposer(e.target);
  state.commandIndex = 0;
  updateCommandPanel();
  updateComposer();
  mention.changed(e.target);
  // The queue held back while this box had a draft. Clearing it is the signal that the draft is
  // gone, so this is the moment to try again — once, and only if a turn is not running.
  if (!e.target.value.trim() && state.queued.length && !state.activeTurn) setTimeout(drainQueue, 0);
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
      parkDraft(state.currentId, leaving);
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

// ONE TARGET FOR BOTH ROUTES: click opens the folder picker, a drop hands over the path. The copy
// and the visual match the skills page's install box, so the two affordances read the same.
const dropZone = $('#wsDrop');
dropZone.addEventListener('click', async () => {
  // THE PICKER CLOSES WHETHER OR NOT THE CHOICE STICKS. An awaited call that rejects used to
  // leave the popover open with nothing said, which reads as a click that did nothing.
  const dir = await window.hncode.ws.pick().catch(() => null);
  if (dir) setWorkspace(dir);
  hidePopover($('#wsPopover'));
});
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dropZone.click(); }
});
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
    const pop = $('#permPopover');
    // ON ITS WAY OUT IS NOT OPEN: `hidePopover` leaves `hidden` false for the length of the exit
    // animation, so a click inside that window read "already open" and closed it again.
    if (!pop.hidden || pop.classList.contains('closing')) { hidePopover(pop); return; }
    renderPermission();
    placePopover(pop, e.currentTarget);
  });
}

// One handler closes every transient popover, so clicking anywhere else dismisses them.
document.addEventListener('click', (e) => {
  for (const id of ['#wsPopover', '#permPopover']) {
    const pop = $(id);
    // THE SAME ANIMATION WINDOW. Setting `hidden` here while `closing` is set cut the exit short;
    // going through `hidePopover` keeps the panel on its own schedule and idempotent.
    if (!pop.hidden && !pop.classList.contains('closing') && !pop.contains(e.target)) hidePopover(pop);
  }
});

// THE READER'S SCROLL WINS OVER THE STREAM.
//
// `pinnedToBottom` was decided only in the `scroll` handler, and while a reply streams
// `scrollToBottom()` sets `scrollTop` every frame — which fires `scroll`, which asks "am I at the
// bottom?" and answers yes, because the program has just put it there. A wheel gesture in the
// middle of that race was overwritten before it could take effect: scrolling up while the model
// typed did nothing at all.
//
// A wheel event is an EXPLICIT act, so it detaches immediately and the state stays detached until
// the reader comes back to the bottom by their own scrolling.
const chatBody = $('#chatBody');
chatBody.addEventListener('wheel', (e) => {
  // Only an UPWARD gesture detaches: scrolling down towards the tail is the reader asking to
  // follow again, and the `scroll` handler below re-attaches when they arrive.
  if (e.deltaY < 0) state.pinnedToBottom = false;
}, { passive: true });
// The same for a touch drag, which on a trackpad arrives as a wheel but on a screen arrives as
// this.
chatBody.addEventListener('touchmove', () => { state.pinnedToBottom = false; }, { passive: true });

chatBody.addEventListener('scroll', (e) => {
  const n = e.currentTarget;
  const gap = n.scrollHeight - n.scrollTop - n.clientHeight;
  // RE-ATTACHING NEEDS A REAL RETURN TO THE TAIL. The old test was a 48px band, which is inside
  // the range a single streamed line moves the content by — so one frame of a growing reply
  // re-pinned a reader who had just scrolled away. Coming back means being within a few pixels.
  if (gap < 8) state.pinnedToBottom = true;
  else if (gap > 48) state.pinnedToBottom = false;
  refreshJumpLatest();
  // THE PAGE-IN IS THROTTLED, the codex reflow debounce at window scale: a fast scroll to the top
  // fires dozens of scroll events inside a second, and each one would start a 300-message read and
  // a full rebuild before the previous one landed. One in-flight page plus a 150ms quiet gap is the
  // same behaviour the reader sees, without the pile-up.
  const now = Date.now();
  if (n.scrollTop < 80 && !state.loadingHistory
      && now - (state._lastPageIn || 0) > 150) {
    state._lastPageIn = now;
    loadEarlierMessages();
  }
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
  const mine = turnIsMine();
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
  // THE SAME PASTE-ENTER WINDOW as the main composer (the codex paste_burst suppression).
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && Date.now() - lastPasteAt < 120) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); rememberPrompt(e.target.value, state.attachments); send(); }
});
$('#newPrompt').addEventListener('input', (e) => {
  autosizeComposer(e.target);
  state.commandIndex = 0;
  // THE SAME TWO PANELS AS THE MAIN COMPOSER. This handler updated the height and the composer
  // and stopped there, so `/` and `@` did nothing in a new conversation.
  updateCommandPanel();
  updateComposer();
  mention.changed(e.target);
});

// Explicit call: as a bare handler the event object would arrive as `reset`.
$('#searchInput').addEventListener('input', () => renderSessions(true));
$('#searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('#searchInput').value = ''; renderSessions(true); $('#searchInput').blur(); }
});

// THE VIEW CONTROLS, as ICONS on the search row — the codex set: Filter, Status (archive), Sort.
// Each is a reading habit kept in localStorage. Icons rather than the codex text toolbar because
// that toolbar's line exists in a full-screen picker; in a 300px column it was four words of
// chrome standing between the reader and the list.

// ARCHIVED: whether the list reads the live half of the store or the archived one. Rows are the
// same shape and the same menu in both halves; the menu already offers the right verb for a row
// with `archived` set.
$('#railArchiveToggle')?.addEventListener('click', () => {
  state.railArchived = !state.railArchived;
  paintArchiveToggle();
  renderSessions(true);
});

function paintArchiveToggle() {
  const btn = $('#railArchiveToggle');
  if (!btn) return;
  const archived = !!state.railArchived;
  btn.classList.toggle('on', archived);
  btn.title = t(archived ? 'sessions.showArchivedOff' : 'sessions.showArchived');
  btn.dataset.i18nTitle = archived ? 'sessions.showArchivedOff' : 'sessions.showArchived';
  btn.setAttribute('aria-pressed', archived ? 'true' : 'false');
}
paintArchiveToggle();

// SORT: updated / created. The meta rows re-read the key, so the list rebuild is the whole repaint.
$('#railSortToggle')?.addEventListener('click', () => {
  state.railSortKey = state.railSortKey === 'updated' ? 'created' : 'updated';
  try { localStorage.setItem('hncode.railSortKey', state.railSortKey); } catch { /* a private window refuses */ }
  paintSortToggle();
  renderSessions(true);
});

function paintSortToggle() {
  const btn = $('#railSortToggle');
  if (!btn) return;
  const created = state.railSortKey === 'created';
  btn.classList.toggle('on', created);
  btn.title = t(created ? 'sessions.sortUpdated' : 'sessions.sortCreated');
  btn.dataset.i18nTitle = created ? 'sessions.sortUpdated' : 'sessions.sortCreated';
  btn.setAttribute('aria-pressed', created ? 'true' : 'false');
}
paintSortToggle();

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
  ['#modelChip', 'model', false],
  ['#newModelChip', 'model', false],
  ['#settingsModelChip', 'model', true],
  ['#subagentModelChip', 'subagent_model', true],
  ['#secondaryModelChip', 'secondary_model', true],
];
for (const [id, slot, fromSettings] of MODEL_CHIPS) {
  const chip = $(id);
  if (!chip) continue;
  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('#modelPopover').hidden) {
      state.modelSlot = slot;
      state.modelOpenedFromSettings = !!fromSettings;
      openModelPopover(chip);
    } else closeModelPopover();
  });
}

// Configure providers, reachable from the menu the composer opens. In Settings the same thing has
// its own pane, so the row is hidden there rather than duplicated.
$('#configProviders')?.addEventListener('click', () => {
  closeModelPopover();
  openSettings('providers');
});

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
//
// `onSaved` RE-READS THE MODEL LIST for the composer's picker. The pane can only refresh itself, and the
// picker holds what `startApp` gave it — so without this a provider added in Settings did not reach the
// model menu until the window was restarted.
const providerPane = createProviderPane({
  bridge: window.hncode, t, state, $, askConfirm,
  onSaved: async () => {
    const pack = await window.hncode.models.read();
    if (!pack) return;
    state.models = pack;
    // THE CURRENT MODEL MAY BE GONE: the provider it belonged to can be renamed or removed in the same
    // save, and a chip naming a model that no longer exists sends the next turn to a provider that is not
    // there. An empty answer leaves the choice to the user rather than silently picking one.
    if (!(pack.models || []).some((m) => m.id === state.selectedModel)) {
      state.selectedModel = pack.current || '';
    }
    renderModelChip();
  },
});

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
  // A WINDOWS-ONLY ROW APPEARS ONLY ON WINDOWS.
  //
  // The settings sheet is static markup, and `shell` means nothing on a POSIX box: there is one kind of shell
  // there. The row ships hidden and is revealed here, so no other platform has to know the setting exists.
  const onWindows = /Win/i.test(navigator.platform || navigator.userAgent || '');
  document.querySelectorAll('[data-win-only]').forEach((row) => { row.hidden = !onWindows; });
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
  // THE INSTALLED VERSION, on the row that offers to look for a newer one. It is re-read on every pane switch
  // because this line is not static text: a check may have replaced it with its own answer.
  try {
    const info = await window.hncode.info();
    const note = $('#updateCheckNote');
    if (note && info && info.version) note.textContent = t('settings.updateCheckHint', { v: info.version });
  } catch { /* the row keeps what it had */ }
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
  const mine = turnIsMine();
  if (e.key !== 'Escape' || !mine) return;
  const dialogs = ['#approvalDock', '#questionSheet', '#providerSheet', '#modelPopover', '#commandPanel'];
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
$('#openPlugins')?.addEventListener('click', () => showPage('plugins'));
$('#openSkills')?.addEventListener('click', () => showPage('skills'));
$('#openSchedule')?.addEventListener('click', () => showPage('schedule'));

// The two install boxes. A name is what the repository indexes by, so the button does one thing:
// ask the CLI to fetch it, then redraw from the list the CLI now reports.
$('#pluginInstall')?.addEventListener('click', async () => {
  const name = String($('#pluginInstallName').value || '').trim();
  if (!name) return;
  $('#pluginInstallName').value = '';
  await runRegistry('plugins', 'install', name);
});
$('#skillInstall')?.addEventListener('click', async () => {
  const name = String($('#skillInstallName').value || '').trim();
  if (!name) return;
  $('#skillInstallName').value = '';
  await runRegistry('skills', 'install', name);
});
$('#pluginReload')?.addEventListener('click', async () => {
  const res = await window.hncode.registry.reload().catch((e) => ({ ok: false, error: String(e) }));
  if (res && res.ok) showContextNotice(t('registry.reloaded', { n: (res.loaded || []).length }));
  else showContextNotice(t('registry.failed', { error: (res && res.error) || '' }));
  await loadRegistryPage('plugins');
});
// Enter in either box is the same as its button.
for (const [id, btn] of [['#pluginInstallName', '#pluginInstall'], ['#skillInstallName', '#skillInstall']]) {
  $(id)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $(btn)?.click(); } });
}

// A SKILL FROM THIS MACHINE: pick one, or drop one on the box.
//
// Both routes end at the same main-process call, so a skill installed by clicking and one installed
// by dragging are the same file in the same directory with the same name rule. The DROP handler
// reads `dataTransfer.files` for the path — Electron gives a real path for a dropped file, which is
// the one thing a browser cannot do and the reason this is wired here rather than in the page.
$('#skillDrop')?.addEventListener('click', () => importSkillFromDisk());
$('#skillDrop')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); importSkillFromDisk(); }
});

async function importSkillFromDisk(paths) {
  const drop = $('#skillDrop');
  let res;
  if (Array.isArray(paths) && paths.length) res = await window.hncode.registry.importSkillFiles(paths);
  else res = await window.hncode.registry.pickSkillFile();
  if (!res || res.canceled) return;
  if (res.ok) {
    const n = (res.installed || []).length;
    const names = (res.installed || []).map((s) => s.name).join(', ');
    showContextNotice(t('skills.installedFromFile', { n, names }));
  } else {
    const why = (res.failed && res.failed[0] && res.failed[0].error) || res.error || '';
    showContextNotice(t('skills.installFailed', { error: why }));
  }
  await loadRegistryPage('skills');
  if (drop) drop.classList.remove('over');
}

{
  const drop = $('#skillDrop');
  if (drop) {
    const over = (on) => (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.toggle('over', on); };
    drop.addEventListener('dragenter', over(true));
    drop.addEventListener('dragover', over(true));
    drop.addEventListener('dragleave', over(false));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      drop.classList.remove('over');
      // `File.path` IS ELECTRON'S, not the web standard: a dropped file has a real path here, and
      // the main process is the only side allowed to open it.
      const paths = [...((e.dataTransfer && e.dataTransfer.files) || [])]
        .map((f) => f.path)
        .filter(Boolean);
      if (paths.length) importSkillFromDisk(paths);
    });
  }
}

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

// ---- plugins and skills pages -------------------------------------------------
//
// THE TABS ARE THE TERMINAL'S. `/plugins` and `/skills` each show what is installed, what is
// running, and what the repository offers, because those three answer different questions and a
// single list made "I installed it but nothing happened" impossible to see. The window keeps the
// same three, in the same order, drawn as a row of buttons.
const REGISTRY_TABS = {
  skills: [
    { id: 'local', label: 'skills.tabLocal' },
    { id: 'remote', label: 'skills.tabRemote' },
  ],
  plugins: [
    { id: 'local', label: 'plugins.tabLocal' },
    { id: 'loaded', label: 'plugins.tabLoaded' },
    { id: 'remote', label: 'plugins.tabRemote' },
  ],
};

const registryState = {
  skills: { tab: 'local', data: { local: [], remote: [], loaded: [] } },
  plugins: { tab: 'local', data: { local: [], remote: [], loaded: [] } },
};

/** The rows one tab shows, from the list the CLI returned. */
function registryRows(kind, tab) {
  const d = registryState[kind].data || {};
  // EVERY LIST IS TREATED AS A LIST. One of these was an object rather than an array — a failed
  // fetch's answer, a half-built state — and `.map` on it threw inside a render, which took the
  // whole window down instead of drawing one empty tab.
  const listOf = (v) => (Array.isArray(v) ? v : []);
  if (tab === 'loaded') return listOf(d.loaded).map((name) => ({ name, description: '', status: 'loaded' }));
  if (tab === 'remote') {
    const have = new Set(listOf(d.local).map((x) => (typeof x === 'string' ? x : x.name)));
    return listOf(d.remote).map((x) => {
      const name = typeof x === 'string' ? x : x.name;
      const desc = typeof x === 'string' ? '' : (x.description || '');
      return { name, description: desc, status: have.has(name) ? 'installed' : 'available' };
    });
  }
  return listOf(d.local).map((x) => (typeof x === 'string'
    ? { name: x, description: '', status: 'installed' }
    : { name: x.name, description: x.description || '', status: 'installed' }));
}

/** Draw one registry page: its tabs, then the rows of the chosen tab. */
function paintRegistry(kind) {
  const st = registryState[kind];
  const tabBox = $(kind === 'skills' ? '#skillTabs' : '#pluginTabs');
  const list = $(kind === 'skills' ? '#skillList' : '#pluginList');
  if (!tabBox || !list) return;

  tabBox.textContent = '';
  for (const tab of REGISTRY_TABS[kind]) {
    const n = registryRows(kind, tab.id).length;
    const b = el('button', 'reg-tab' + (st.tab === tab.id ? ' on' : ''), `${t(tab.label)} ${n}`);
    b.type = 'button';
    b.addEventListener('click', () => { st.tab = tab.id; paintRegistry(kind); });
    tabBox.appendChild(b);
  }

  list.textContent = '';

  // NO SOURCE LINE. The repository is where the names come from, but printing it above the list
  // is noise: the tab already says "Repository", and the address belongs next to the error
  // message that is actually about not reaching it.
  if (st.tab === 'remote' && st.data.remoteError) {
    list.appendChild(el('div', 'reg-error', st.data.remoteError));
  }

  const rows = registryRows(kind, st.tab);
  if (!rows.length) {
    list.appendChild(el('div', 'catalog-empty', st.tab === 'remote' ? t('registry.remoteEmpty') : t('registry.none')));
    return;
  }
  for (const row of rows) {
    const line = el('div', 'reg-row');
    const main = el('div', 'reg-main');
    main.appendChild(el('span', 'reg-name', row.name));
    if (row.description) main.appendChild(el('span', 'reg-desc', row.description));
    line.appendChild(main);

    // AN ACTION PER STATE, and only the ones that make sense there.
    if (st.tab === 'remote') {
      if (row.status === 'installed') {
        // ALREADY HERE. Installing it again OVERWRITES the local copy, which is how an update
        // happens; so the action says so rather than repeating "Install" for something that is
        // already installed.
        line.appendChild(el('span', 'reg-badge', t('registry.installed')));
        const upd = el('button', 'link-btn', t('registry.update'));
        upd.type = 'button';
        upd.title = t('registry.updateHint');
        upd.addEventListener('click', () => runRegistry(kind, 'install', row.name, true));
        line.appendChild(upd);
      } else {
        const add = el('button', 'link-btn', t('registry.install'));
        add.type = 'button';
        add.addEventListener('click', () => runRegistry(kind, 'install', row.name));
        line.appendChild(add);
      }
    } else if (st.tab === 'local' || st.tab === 'loaded') {
      // A LOCAL COPY CAN BE UPDATED FROM THE REPOSITORY TOO, and that is the only way a fix
      // published upstream reaches a machine that installed it once.
      if (row.status === 'installed' && st.data.remote.some((r) => r.name === row.name)) {
        const upd = el('button', 'link-btn', t('registry.update'));
        upd.type = 'button';
        upd.title = t('registry.updateHint');
        upd.addEventListener('click', () => runRegistry(kind, 'install', row.name, true));
        line.appendChild(upd);
      }
      const del = el('button', 'link-btn danger', t('registry.remove'));
      del.type = 'button';
      del.addEventListener('click', async () => {
        const ok2 = await askConfirm(t('registry.confirmRemove', { name: row.name }), t('registry.remove'), t('settings.cancel'));
        if (ok2) runRegistry(kind, 'remove', row.name);
      });
      line.appendChild(del);
    }
    list.appendChild(line);
  }
}

/** Install or remove one row, then refresh — the list is the CLI's, so it is asked again. */
async function runRegistry(kind, action, name, isUpdate = false) {
  // AN UPDATE OVERWRITES THE LOCAL COPY, and the installer says so only after the fact. Asking
  // first is the difference between "Update" replacing a file the person edited and the same
  // button quietly doing it.
  if (action === 'install' && isUpdate) {
    const ok = await askConfirm(t('registry.confirmUpdate', { name }), t('registry.update'), t('settings.cancel'));
    if (!ok) return;
  }
  const fn = action === 'install' ? window.hncode.registry.install : window.hncode.registry.remove;
  const res = await fn(kind, name).catch((e) => ({ ok: false, error: String(e) }));
  if (res && res.ok) {
    // FRESH INSTALL OR UPDATE: the CLI knows which, because the installer reports whether it
    // replaced something. Saying "Installed" for an update reads as if it were new.
    const replaced = action === 'install' && res.replaced;
    showContextNotice(t(action === 'install'
      ? (replaced ? 'registry.updatedOk' : 'registry.installedOk')
      : 'registry.removedOk', { name }));
    // A NEW PLUGIN NEEDS A RELOAD to be running: the install only wrote files, and saying nothing
    // about that is how "installed but nothing happened" becomes a bug report.
    if (kind === 'plugins' && action === 'install') showContextNotice(t('registry.reloadHint'));
  } else {
    showContextNotice(t('registry.failed', { error: (res && res.error) || '' }));
  }
  await loadRegistryPage(kind);
}

/**
 * Load one registry page.
 *
 * THE LOCAL LIST COMES FIRST AND NEVER WAITS FOR THE NETWORK. The repository is a GitHub round
 * trip, and a person who opened the page to DELETE something was held hostage by it: the page
 * stayed empty until the fetch finished, and stayed empty for good when it failed. So the local
 * half is read on its own and drawn immediately, and the remote half fills in afterwards.
 */
async function loadRegistryPage(kind) {
  const st = registryState[kind];
  // The local half: a directory listing, no network. Drawn before anything else is asked for.
  try {
    const local = await window.hncode.registry.local(kind);
    st.data = { ...st.data, local: local.local || [], loaded: local.loaded || [] };
    paintRegistry(kind);
  } catch (e) {
    st.data = { ...st.data, localError: String((e && e.message) || e) };
  }
  // The remote half: a GitHub fetch. Its failure is a message next to the repository tab, never
  // a reason the local tab is empty.
  try {
    const remote = await window.hncode.registry.remote(kind);
    st.data = {
      ...st.data,
      remote: remote.remote || [],
      remoteError: remote.remoteError || '',
    };
  } catch (e) {
    st.data = { ...st.data, remote: [], remoteError: String((e && e.message) || e) };
  }
  // A REPOSITORY THAT COULD NOT BE READ LEAVES THE PERSON ON WHAT THEY CAN STILL DO. The tab they
  // were on is empty and useless, and the message about it is on a tab they would have to find.
  // The local list is right there and it works, so the page goes there and says what happened.
  if (st.data.remoteError && st.tab === 'remote') {
    st.tab = 'local';
    showContextNotice(t('registry.remoteFailed', { error: st.data.remoteError }));
  }
  paintRegistry(kind);
}

const loadPluginsPage = () => loadRegistryPage('plugins');
const loadSkillsPage = () => loadRegistryPage('skills');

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
$('#approvalDock').addEventListener('keydown', (e) => {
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
  // THE VISIBLE BOX, not whichever one exists. A new conversation keeps its own composer, and
  // reading `#prompt` there meant the panel answered for a field nobody was typing in — so `/`
  // in the new-session pane showed nothing at all.
  // `field` and not `box`: the placement code below already uses `box` for the composer's rect.
  const field = $('#newPane').hidden ? $('#prompt') : $('#newPrompt');
  if (!field) return;
  const value = field.value;
  const panel = $('#commandPanel');
  if (!value.startsWith('/') || value.includes(' ')) { panel.hidden = true; return; }
  const q = value.slice(1).toLowerCase();
  // Only offer commands with a real control here; the rest would be sent as a prompt the
  // headless CLI does not dispatch, which looks like a click that does nothing. "Real control"
  // includes the ones the server runs — a forwarded command still ends somewhere.
  const native = state.commands.filter((c) => KNOWN_COMMANDS.has(c.name)
    && (c.name.toLowerCase().includes(q)
      || (c.aliases || []).some((al) => al.toLowerCase().includes(q))));
  // A PLUGIN'S entry has a real control too — its own, in the main process — so it belongs in the
  // same list. `applyCommand` tells the two apart by name, so nothing else has to know.
  const fromPlugins = [...(state.pluginCommands || new Map()).values()]
    .filter((c) => String(c.name).toLowerCase().includes(q))
    .map((c) => ({ name: c.name, desc: c.description || '', _plugin: true }));
  state.commandMatches = [...fromPlugins, ...native];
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
  // THE COMPOSER THAT IS ON SCREEN. `#composer` is always in the DOM — hidden while the
  // new-session pane is up — so anchoring to it positioned the panel from a zero rect, off the
  // bottom of the window. That reads exactly like `/` doing nothing.
  const anchor = $('#newPane').hidden ? $('#composer') : ($('#newComposer') || $('#composer'));
  if (!anchor) { panel.hidden = true; return; }
  const rect = anchor.getBoundingClientRect();
  panel.style.left = Math.round(rect.left) + 'px';
  panel.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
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
/**
 * The status sentence for a session that is not running.
 *
 * THE WORDING IS THE CLI'S, NOT A SECOND COPY OF IT. While a turn runs the CLI builds this
 * sentence and sends it already translated; between turns there is no event to carry it, so this
 * asks the same function for the same sentence, passing the record's totals. A window that
 * spelled the parts out itself printed the figures WITHOUT the cost and the token rate the
 * terminal prints beside them.
 */
async function statusFromRecord(s) {
  const rounds = Number(s && s.rounds) || 0;
  const steps = Number(s && s.steps) || 0;
  if (!rounds && !steps) return "";
  // The price is computed from the usage, which means a round trip to the price table; the row
  // appears when the figure is known rather than showing a number that changes a moment later.
  const cost = await costTextFor(s);
  // THE RATE IS THE LAST TURN'S, read back from the record. It is what the row showed while
  // that turn ran, and losing it the moment the turn ended is the same as never having measured
  // it. An old session that predates this field simply has no figure, and the part is omitted.
  const tokRate = Number(s && s.tokRate) || 0;
  return statusTallyText({ rounds, steps, tokRate, cost });
}

/**
 * The session's cost as money, or '' when no price is known.
 *
 * THE PRICE IS COMPUTED, NOT STORED. A session record carries `usage` — token counts — and has
 * never carried a price; the terminal works the money out from the model's rate at the moment it
 * prints the row. Reading a `cost` field that no writer ever sets is why the window showed no
 * figure at all.
 *
 * A GUESS IS WORSE THAN A BLANK: a model with no price yields '' rather than `0.00`, because
 * `0.00` reads as "this was free" rather than "this is unknown".
 */
async function costTextFor(s) {
  if (!s || !s.usage || typeof s.usage !== "object") return "";
  const input = Number(s.usage.input) || 0;
  const output = Number(s.usage.output) || 0;
  if (!input && !output) return "";
  try {
    const r = await window.hncode.models.cost(s.model || state.selectedModel, s.usage);
    const n = Number(r && r.usd);
    if (!Number.isFinite(n) || n <= 0) return "";
    // THE ENDPOINT FORMATS IT: it knows the currency symbol, the exchange rate and the precision
    // rules, and a second formatter here would print a different number for the same spend.
    return String(r.text || (n < 0.01 ? "<0.01" : n.toFixed(2)));
  } catch { return ""; }
}

/** Put the status sentence under the composer, and hide the row when there is nothing to say. */
function paintStatusLine() {
  const box = $('#convoStatus');
  const text = $('#convoStatusText');
  if (!box || !text) return;
  const s = String(state.statusLine || '');
  // The ICON IS A SIBLING, not part of this string: writing textContent on the row would delete
  // it, and the row's whole job is to be recognisable at a glance.
  text.textContent = s;
  box.hidden = !s;
  // A COMPACTION IS NOT A GENERATION. It rewrites the history and can take a while, and a row identical to
  // every other one gave no sign the turn was doing something else. The class carries the colour; the
  // wording is set where the event arrives.
  box.classList.toggle('compacting', !!state.compacting);
}

// A todo node children list, whatever key the payload used.
function todoKidsOf(t) {
  if (!t) return [];
  if (Array.isArray(t.children)) return t.children;
  if (Array.isArray(t.subtasks)) return t.subtasks;
  return [];
}

// A category lights when any descendant is in_progress.
function todoDescendantActive(t) {
  for (const k of todoKidsOf(t)) {
    if (!k) continue;
    if (k.status === 'in_progress') return true;
    if (todoDescendantActive(k)) return true;
  }
  return false;
}

// Flatten the todo tree in reading order with depth, so a tree renders nested.
function todoRowsOf(list) {
  const out = [];
  const walk = (arr, depth) => {
    for (const t of arr || []) {
      if (!t) continue;
      out.push({ todo: t, depth });
      const kids = todoKidsOf(t);
      if (kids.length) walk(kids, depth + 1);
    }
  };
  walk(list, 0);
  return out;
}

/** Draw the agent todo list from the latest event: a tree, categories lit when a child runs. */
function paintTodos() {
  const box = $('#todoBody');
  box.textContent = '';
  const todos = state.liveTodos || [];
  if (!todos.length) { box.appendChild(el('div', 'mm-empty', t('todo.empty'))); return; }
  for (const { todo: item, depth } of todoRowsOf(todos)) {
    const row = el('div', 'todo-item' + (depth ? ' todo-child' : ''));
    row.style.paddingLeft = (depth * 14) + 'px';
    const isCategory = todoKidsOf(item).length > 0;
    const lit = item.status === 'in_progress' || (isCategory && todoDescendantActive(item));
    const mark = el('span', 'todo-mark ' + (item.status || 'pending') + (lit ? ' lit' : ''), '');
    row.appendChild(mark);
    const title = el('span', 'todo-title', item.title || '');
    if (item.status === 'done') title.classList.add('done');
    if (isCategory) title.classList.add('category');
    if (lit) title.classList.add('lit');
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
        if (await copyToClipboard(v)) {
          val.textContent = t('stats.copied');
          setTimeout(() => { val.textContent = v; }, 1200);
        }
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
    idRow.addEventListener('click', () => { void copyToClipboard(s.id); });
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

// WHAT THE COMMAND RUNNER IS GIVEN. The comments name the two additions; the call itself is one argument
// per line, because the wiring test reads this list and a comment inside it is a name it cannot resolve.
//
// `openUndoSheet` — the command and any button that offers it open the same sheet, so the list of prompts and
// the confirm step cannot end up defined twice.
//
// `sendText` — `/import-session` attaches a file's text to a message, and that message is sent the way a typed
// one is: queued if a turn is running, and shown as the reader's own words rather than as something the window
// did behind their back.
/** A COMMAND THAT SENDS SOMETHING, through the composer. */
function sendTextThroughComposer(text) {
  const box = $('#prompt');
  if (!box) return;
  box.value = String(text || '');
  box.dispatchEvent(new Event('input', { bubbles: true }));
  void send();
}

const runCommand = createCommandRunner({
  $, el, t, state, notice: showContextNotice, paintGoalLine, openSettings, renderPermission, closeModelPopover, openSub, openModelPopover,
  openStatsPanel,
  openUndoSheet,
  openPick,
  sendText: sendTextThroughComposer,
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
  // A PLUGIN'S PALETTE COMMAND RUNS IN THE MAIN PROCESS, where its install() put it. Nothing
  // about it is native to this window, so it is dispatched by name and never typed into the
  // composer — sending it as a prompt would ask the model to run a command it cannot see.
  if (window.hncode.plugins && state.pluginCommands && state.pluginCommands.has(command)) {
    hidePopover($('#commandPanel'));
    window.hncode.plugins.paletteRun(command, arg)
      .then((res) => { if (res && res.ok === false && res.error) showContextNotice(res.error); })
      .catch((e) => showContextNotice(String((e && e.message) || e)));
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

// CHECK NOW. The launch-time check runs before anyone is looking and says nothing when the build is current,
// so "is this the newest version" had no answer inside the app.
$('#updateCheck')?.addEventListener('click', async () => {
  const btn = $('#updateCheck');
  const note = $('#updateCheckNote');
  const was = btn.textContent;
  btn.disabled = true;
  btn.textContent = t('settings.updateChecking');
  try {
    const r = await window.hncode.update.check();
    if (!r || !r.ok) {
      // NO FEED IS THE ORDINARY ANSWER IN A DEV RUN, not a fault to report as one.
      if (note) note.textContent = t('settings.updateCheckFailed');
      return;
    }
    if (note) {
      note.textContent = r.newer
        ? t('settings.updateAvailable', { v: r.latest })
        : t('settings.updateCurrent', { v: r.current });
    }
  } catch {
    if (note) note.textContent = t('settings.updateCheckFailed');
  } finally {
    btn.disabled = false;
    btn.textContent = was;
  }
});

// THE INSTALLED VERSION is filled by `loadSwitches`, which runs on every switch to the settings pane.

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
  // THE USER HOME, for HOME-RELATIVE paths in the rail (~/code/project). Fetched once; the rail
  // renders on this same pass, so it has to be in hand before the first sessionRow draws.
  try { _userHome = String(await window.hncode.home() || ''); } catch { _userHome = ''; }
  // The newest session's folder is the default for a new session. Without this the composer
  // has no workspace until a manual pick, and the send button cannot become enabled.
  if (!state.workspace) {
    try { state.workspace = await window.hncode.ws.default(); } catch { /* picker stays available */ }
  }
  try {
    state.commands = await window.hncode.commands.list();
    state.models = await window.hncode.models.read();
    // ONE RETRY WHEN THE ANSWER IS EMPTY. A read that races the server's own config reload comes back
    // with no `current`, and a window starting on that answer shows the placeholder for a model that IS
    // configured. The second read is cheap and lands after the write it raced.
    if (!state.models || !state.models.current) {
      await new Promise((r) => setTimeout(r, 400));
      const again = await window.hncode.models.read().catch(() => null);
      if (again && again.current) state.models = again;
    }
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
  // EVERY COPY: the empty state and the conversation each carry one, and only one is displayed.
  const targets = document.querySelectorAll('.working-bar .working-stat');
  if (!targets.length) return;
  const mine = turnIsMine();
  const text = mine && state.turnStartedAt ? fmtElapsed(Date.now() - state.turnStartedAt) : '';
  for (const n of targets) n.textContent = text;
}
/** One ticker for the whole window: it only runs while a turn does. */
function syncWorkingTicker() {
  const mine = turnIsMine();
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
  paintStackDepth();
  const box = $('#workingTodos');
  if (!box) return;
  const todos = state.liveTodos || [];
  // A FINISHED LIST IS NOT SHOWN. Every item done means the plan is over, and a row that stays
  // to say so occupies space for work nobody has left to do.
  const open = todos.filter((x) => x.status !== 'done').length;
  if (!todos.length || !open) { box.hidden = true; return; }

  box.hidden = false;
  const done = todos.length - open;
  const running = todos.filter((x) => x.status === 'in_progress').length;

  // THE HEADER: the counts, in the same words the terminal uses. Not a fraction — "2 done, 1 in
  // progress, 3 to go" says the shape of the work at a glance, where "6/9" does not.
  const parts = [];
  if (done) parts.push(t('todo.progressDone', { n: done }));
  if (running) parts.push(t('todo.progressActive', { n: running }));
  if (open - running) parts.push(t('todo.progressPending', { n: open - running }));
  const progress = $('#todoDockProgress');
  if (progress) progress.textContent = parts.join(' · ');

  // THE LIST IS BUILT ONLY WHILE IT IS OPEN. A folded dock is one header line; building ten rows
  // under it to hide them costs a repaint per chunk of every streaming turn.
  const list = $('#todoDockList');
  const head = $('#todoDockHead');
  const expanded = head && head.getAttribute('aria-expanded') === 'true';
  const chev = $('#todoDockChev');
  if (chev) chev.textContent = expanded ? '\u25be' : '\u25b8';
  const grip = $('#todoDockGrip');
  if (grip) grip.hidden = !expanded;
  if (!list) return;
  list.hidden = !expanded;
  if (!expanded) { list.textContent = ''; return; }
  // THE HEIGHT THE READER DRAGGED TO, restored on every repaint. Without this a chunk of the
  // reply arriving mid-turn would snap the list back to its default cap while it was being
  // read.
  if (state.todoDockHeight) list.style.maxHeight = state.todoDockHeight + "px";

  // CREATION ORDER, always: a task list is a sequence, and a view that reorders it shows
  // something the agent never planned.
  list.textContent = '';
  for (const { todo: item, depth } of todoRowsOf(todos)) {
    const isCategory = todoKidsOf(item).length > 0;
    const lit = item.status === 'in_progress' || (isCategory && todoDescendantActive(item));
    const row = el('li', 'todo-dock-row ' + (item.status || 'pending') + (lit ? ' lit' : ''));
    row.style.paddingLeft = (depth * 14) + 'px';
    row.appendChild(el('span', 'todo-dock-dot'));
    const title = el('span', 'todo-dock-text', item.title || '');
    if (item.status === 'done') title.classList.add('done');
    if (isCategory) title.classList.add('category');
    row.appendChild(title);
    list.appendChild(row);
  }
}

/**
 * No longer drawn. The goal was a bare unstyled line above the composer, a thing the terminal
 * does not show either; the objective stays reachable through the pause control it used to carry,
 * which now lives nowhere — but a goal still announces itself through the work it produces.
 */
function paintGoalLine() {
  const box = document.getElementById('goalBar');
  if (box) box.hidden = true;
}
