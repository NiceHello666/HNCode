// HNCode GUI renderer.
//
// The message list is built from two sources and they are kept strictly apart:
//   1. history — read from the session JSON when a session is opened
//   2. live — events from a running `hncode --output-format stream-json` child
// A turn appends to the LIVE list; when it ends, the history is re-read so the two never
// disagree about what was saved.

import { t, setLang, getLang } from './i18n.js';

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const state = {
  sessions: [],
  currentId: null,
  messages: [],        // display rows: { role, text, tools:[], streaming }
  activeTurn: false,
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
};

// ---- i18n --------------------------------------------------------------------

function applyLang(lang) {
  setLang(lang);
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach((n) => { n.textContent = t(n.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach((n) => { n.placeholder = t(n.dataset.i18nPh); });
  document.querySelectorAll('[title][data-i18n-title]').forEach((n) => { n.title = t(n.dataset.i18nTitle); });
  $('#langSegment').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.value === lang));
  if (state.sessions.length) renderSessions();
  renderMessages();
  renderModelChip();
  updateAbout();
}

async function initLang() {
  const lang = await window.hncode.lang.get();
  applyLang(lang);
}

// ---- theme -------------------------------------------------------------------

// The theme that should actually be painted. 'auto' means the desktop's light/dark mode,
// which main resolved for us from hncode's own config.toml plus nativeTheme.
function resolvedTheme() {
  if (state.theme === 'auto') return state.systemTheme === 'dark' ? 'dark' : 'light';
  return state.theme === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme) {
  state.theme = theme === 'light' || theme === 'dark' ? theme : 'auto';
  document.documentElement.dataset.theme = resolvedTheme();
  // Persisted through main, into the SAME config.toml the CLI reads.
  window.hncode.theme.set(state.theme);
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

function renderSessions() {
  const list = $('#sessionList');
  list.textContent = '';
  const q = ($('#searchInput').value || '').trim().toLowerCase();
  const shown = state.sessions.filter((s) => !q
    || String(s.title).toLowerCase().includes(q)
    || String(s.preview).toLowerCase().includes(q));

  if (!shown.length) {
    const empty = el('div', 'rail-empty');
    empty.appendChild(el('strong', '', q ? t('sessions.noMatch') : t('sessions.empty')));
    if (!q) empty.appendChild(el('span', '', t('sessions.emptyHint')));
    list.appendChild(empty);
    return;
  }

  for (const s of shown) {
    const row = el('div', 'session' + (s.id === state.currentId ? ' active' : ''));
    row.setAttribute('role', 'option');
    row.appendChild(el('div', 'session-title', s.title));
    row.appendChild(el('div', 'session-preview', s.preview || s.workspace));
    row.appendChild(el('div', 'session-meta', `${relativeTime(s.updatedAt)} · ${s.messageCount}`));
    row.addEventListener('click', () => openSession(s.id));
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (confirm(t('sessions.confirmDelete'))) {
        window.hncode.sessions.remove(s.id).then(refreshSessions);
      }
    });
    list.appendChild(row);
  }
}

async function refreshSessions() {
  state.sessions = await window.hncode.sessions.list();
  renderSessions();
}

// ---- conversation ------------------------------------------------------------

async function openSession(id) {
  if (state.activeTurn) window.hncode.turn.stop(state.currentId);
  state.currentId = id;
  const s = state.sessions.find((x) => x.id === id);
  $('#convoTitle').textContent = s ? s.title : '';
  $('#convoMeta').textContent = s ? `${s.model || ''} · ${s.workspace || ''}` : '';
  const page = await window.hncode.sessions.messages(id);
  state.historyStart = page.start;
  state.historyTotal = page.total;
  state.messages = page.rows.map((m) => (m.role === 'tool'
    ? { role: 'tool', tool: { name: m.name, args: m.args, output: m.text, status: m.failed ? 'err' : 'ok', open: false } }
    : { role: m.role, text: m.text, tools: [], streaming: false }));
  renderMessages();
  renderSessions();
  requestAnimationFrame(scrollToBottom);
}

function renderMessages() {
  const body = $('#chatBody');
  body.textContent = '';
  if (!state.messages.length) {
    const empty = el('div', 'chat-empty');
    empty.appendChild(el('strong', '', t('chat.empty')));
    empty.appendChild(el('span', '', t('chat.emptyHint')));
    body.appendChild(empty);
    return;
  }
  for (const m of state.messages) {
    // A tool call is its own card, in sequence. Folding tool output into the assistant
    // bubble made a long turn one enormous block that could not be scanned.
    if (m.role === 'tool') {
      if (m.tool) body.appendChild(renderTool(m.tool));
      continue;
    }
    const node = el('div', `msg ${m.role === 'user' ? 'user' : 'assistant'}`);
    node.appendChild(el('div', 'msg-role', m.role === 'user' ? t('chat.you') : t('chat.assistant')));
    const txt = el('div', 'msg-text');
    txt.textContent = m.text;
    if (m.streaming) {
      const caret = el('span', 'caret');
      txt.appendChild(caret);
    }
    node.appendChild(txt);
    body.appendChild(node);


  }
}

function renderTool(tool) {
  const card = el('div', 'tool' + (tool.open ? ' open' : ''));
  const sum = el('div', 'tool-summary');
  const dot = el('span', 'tool-status' + (tool.status ? ' ' + tool.status : ''));
  const label = toolLabel(tool.name, tool.args);

  // Counts come from the diff when the tool reported one, and from the output otherwise.
  const counts = tool.diff ? countsOfDiff(tool.diff) : parseDiff(tool.output);

  sum.appendChild(dot);
  sum.appendChild(el('span', 'tool-kind', label.verb));
  sum.appendChild(el('span', 'tool-name', label.target || tool.name));
  if (counts.add) sum.appendChild(el('span', 'tool-counts tool-add', t('tool.added', { n: counts.add })));
  if (counts.del) sum.appendChild(el('span', 'tool-counts tool-del', t('tool.removed', { n: counts.del })));
  sum.appendChild(el('span', 'tool-chevron', '▶'));
  sum.addEventListener('click', () => { tool.open = !tool.open; card.classList.toggle('open', tool.open); });
  card.appendChild(sum);

  const detail = el('div', 'tool-detail');
  detail.appendChild(tool.diff ? renderDiff(tool.diff) : renderPlain(tool.output, tool.args));
  card.appendChild(detail);
  return card;
}

/**
 * Added/removed counts from a structured diff.
 *
 * The payload from hncode's Edit tool is FLAT: { old, new, context, startLine, rows } where
 * each row is { type: 'ctx'|'add'|'del', text, no }. There are no hunks to walk.
 */
function countsOfDiff(diff) {
  let add = 0;
  let del = 0;
  for (const row of diff.rows || []) {
    if (row.type === 'add') add++;
    else if (row.type === 'del') del++;
  }
  return { add, del };
}

/** A unified diff with line numbers, from the rows the tool produced. */
function renderDiff(diff) {
  const box = el('div', 'diff');
  for (const row of diff.rows || []) {
    const kind = row.type === 'add' ? 'add' : row.type === 'del' ? 'del' : 'ctx';
    const line = el('div', 'diff-row ' + kind);
    line.appendChild(el('span', 'diff-num', row.no == null ? '' : String(row.no)));
    line.appendChild(el('span', 'diff-sign', kind === 'add' ? '+' : kind === 'del' ? '-' : ' '));
    line.appendChild(el('span', 'diff-text', row.text == null ? '' : String(row.text)));
    box.appendChild(line);
  }
  return box;
}

/** The fallback: the raw output, still coloured when it happens to look like a diff. */
function renderPlain(output, args) {
  const pre = el('pre');
  const text = output || (args ? JSON.stringify(args, null, 2) : '');
  if (!text) return pre;
  for (const line of String(text).split('\n')) {
    const span = el('span', /^\+[^+]/.test(line) ? 'diff-add' : /^-[^-]/.test(line) ? 'diff-del' : '');
    span.textContent = line + '\n';
    pre.appendChild(span);
  }
  return pre;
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

function onTurnEvent({ sessionId, event }) {
  if (sessionId !== state.currentId) return;
  const m = currentAssistant();
  switch (event.type) {
    case 'data':
      m.text += String(event.text || '');
      break;
    case 'think':
      // Thinking is folded into the assistant's note rather than shown as a separate bubble.
      break;
    case 'tool_start':
      m.tools.push({ id: event.id, name: event.name, args: {}, output: '', status: 'running', open: false });
      break;
    case 'tool_args': {
      const tool = m.tools.find((x) => x.id === event.id);
      if (tool) tool.args = tool.args || {};
      break;
    }
    case 'tool_output': {
      const tool = m.tools.find((x) => x.id === event.id);
      if (tool) tool.output += String(event.chunk || '');
      break;
    }
    case 'tool_use': {
      let tool = m.tools.find((x) => x.id === event.id);
      if (!tool) { tool = { id: event.id, name: event.name, args: event.args, output: '', status: 'running', open: false }; m.tools.push(tool); }
      tool.args = event.args || tool.args;
      break;
    }
    case 'tool_result': {
      const tool = (event.id && m.tools.find((x) => x.id === event.id)) || m.tools[m.tools.length - 1];
      if (tool) {
        if (event.content != null) tool.output += String(event.content);
        else if (event.text != null) tool.output += String(event.text);
        if (event.editDiff) tool.diff = event.editDiff;
        if (event.failed === true) tool.status = 'err';
        else if (!tool.status || tool.status === 'running') tool.status = 'ok';
      }
      break;
    }
    case 'approval-request':
      showApproval(sessionId, event);
      break;
    case 'error':
      m.text += `\n\n${t('error.send', { msg: (event.error && event.error.message) || String(event.error) })}`;
      break;
    default:
      return;
  }
  renderMessages();
  requestAnimationFrame(scrollToBottom);
}

function onTurnDone({ sessionId }) {
  if (sessionId !== state.currentId) return;
  const m = state.messages[state.messages.length - 1];
  if (m && m.streaming) m.streaming = false;
  state.activeTurn = false;
  updateComposer();
  renderMessages();
  refreshSessions();
  openSession(sessionId);   // re-read what was actually saved
}

function onTurnError({ sessionId, error }) {
  if (sessionId !== state.currentId) return;
  const m = currentAssistant();
  m.text += `\n\n${t('error.send', { msg: error })}`;
  m.streaming = false;
  state.activeTurn = false;
  updateComposer();
  renderMessages();
}

// ---- approval ----------------------------------------------------------------

function showApproval(sessionId, event) {
  state.approval = { sessionId, id: event.id, name: event.name, args: event.args };
  $('#approvalAsk').textContent = t('approval.ask', { name: event.name });
  const detail = $('#approvalDetail');
  detail.textContent = JSON.stringify(event.args || {}, null, 2);
  detail.hidden = true;
  $('#approvalSheet').hidden = false;
}

function answerApproval(approved) {
  const a = state.approval;
  if (!a) return;
  window.hncode.turn.approve(a.sessionId, a.id, approved);
  state.approval = null;
  $('#approvalSheet').hidden = true;
}

// ---- composer ----------------------------------------------------------------

function updateComposer() {
  const send = $('#sendBtn');
  send.classList.toggle('stop', state.activeTurn);
  send.title = state.activeTurn ? t('chat.stop') : t('chat.send');
}

function send() {
  const input = $('#prompt');
  const text = input.value.trim();
  if (!text) return;
  if (state.activeTurn) {
    window.hncode.turn.stop(state.currentId);
    return;
  }
  if (!state.currentId) {
    // A fresh session: hncode creates one on the first turn; we discover its id from the
    // session list once the turn ends. For now use a transient id.
    state.currentId = 'new-' + Date.now().toString(36);
  }
  state.messages.push({ role: 'user', text, tools: [], streaming: false });
  input.value = '';
  input.style.height = '';
  state.activeTurn = true;
  updateComposer();
  renderMessages();
  const s = state.sessions.find((x) => x.id === state.currentId);
  window.hncode.turn.start(state.currentId, text, { workspace: s && s.workspace });
}

// ---- wiring ------------------------------------------------------------------

window.hncode.turn.onEvent(onTurnEvent);
window.hncode.turn.onDone(onTurnDone);
window.hncode.turn.onError(onTurnError);

// ---- model picker -----------------------------------------------------------

function renderModelChip() {
  const m = state.selectedModel || state.models.current || 'model';
  $('#modelName').textContent = m;
  $('#modelEffort').textContent = state.selectedEffort && state.selectedEffort !== 'off'
    ? state.selectedEffort : '';
}

function renderModelList(filter) {
  const list = $('#modelList');
  list.textContent = '';
  const q = String(filter || '').trim().toLowerCase();
  const shown = state.models.models.filter((m) => !q || m.id.toLowerCase().includes(q));
  for (const m of shown.slice(0, 200)) {
    const row = el('div', 'model-item' + (m.id === state.selectedModel ? ' on' : ''));
    row.appendChild(el('span', 'mi-name', m.label));
    if (m.id === state.selectedModel) row.appendChild(el('span', 'mi-check', '✓'));
    row.addEventListener('click', () => {
      state.selectedModel = m.id;
      state.selectedEffort = '';
      window.hncode.models.save({ model: m.id });
      renderModelList(q);
      renderEffort(m);
      renderModelChip();
    });
    list.appendChild(row);
  }
}

function renderEffort(m) {
  const row = $('#effortRow');
  const seg = $('#effortSegment');
  seg.textContent = '';
  const levels = (m && m.effortLevels) || [];
  if (!levels.length) { row.hidden = true; return; }
  row.hidden = false;
  const chosen = state.selectedEffort || (levels.includes(state.models.effort) ? state.models.effort : levels[0]);
  for (const level of levels) {
    const b = el('button', level === chosen ? 'on' : '', level);
    b.type = 'button';
    b.dataset.value = level;
    b.addEventListener('click', () => {
      state.selectedEffort = level;
      window.hncode.models.save({ model: state.selectedModel, effort: level });
      renderEffort(m);
      renderModelChip();
    });
    seg.appendChild(b);
  }
}

function openModelPopover() {
  const chip = $('#modelChip');
  const pop = $('#modelPopover');
  pop.hidden = false;
  const r = chip.getBoundingClientRect();
  const w = 300;
  const left = Math.min(window.innerWidth - w - 12, Math.max(12, r.left));
  pop.style.left = left + 'px';
  pop.style.bottom = (window.innerHeight - r.top + 8) + 'px';
  const m = state.models.models.find((x) => x.id === state.selectedModel) || null;
  renderModelList('');
  renderEffort(m);
}

function closeModelPopover() { $('#modelPopover').hidden = true; }

// ---- wiring ------------------------------------------------------------------

$('#composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
$('#prompt').addEventListener('keydown', (e) => {
  const open = !$('#commandPanel').hidden;
  if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    const n = state.commandMatches.length;
    state.commandIndex = (state.commandIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    updateCommandPanel();
    return;
  }
  if (open && e.key === 'Enter') {
    e.preventDefault();
    const c = state.commandMatches[state.commandIndex];
    if (c) applyCommand(c.name);
    return;
  }
  if (open && e.key === 'Escape') { e.preventDefault(); $('#commandPanel').hidden = true; return; }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
$('#prompt').addEventListener('input', (e) => {
  const n = e.target;
  n.style.height = 'auto';
  n.style.height = Math.min(160, n.scrollHeight) + 'px';
  state.commandIndex = 0;
  updateCommandPanel();
});

$('#newSession').addEventListener('click', () => {
  state.currentId = null;
  state.messages = [];
  $('#convoTitle').textContent = '';
  $('#convoMeta').textContent = '';
  renderMessages();
  renderSessions();
  $('#prompt').focus();
});

$('#searchInput').addEventListener('input', renderSessions);
$('#searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('#searchInput').value = ''; renderSessions(); $('#searchInput').blur(); }
});

$('#modelChip').addEventListener('click', (e) => {
  e.stopPropagation();
  if ($('#modelPopover').hidden) openModelPopover();
  else closeModelPopover();
});
document.addEventListener('click', (e) => {
  if (!$('#modelPopover').hidden && !$('#modelPopover').contains(e.target)) closeModelPopover();
});
$('#configProviders').addEventListener('click', () => {
  closeModelPopover();
  openSettings('providers');
});

// ---- settings: categories, switches, providers -------------------------------

async function openSettings(pane = 'appearance') {
  $('#settingsSheet').hidden = false;
  await showPane(pane);
}

async function showPane(name) {
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('on', b.dataset.pane === name));
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.id !== 'pane-' + name; });
  $('#settingsTitle').textContent = t('settings.' + name);
  if (name === 'providers') await renderProviders();
  if (name === 'about') await updateAbout();
  if (name !== 'providers') await loadSwitches();
}

/** Fill every switch from the real config the CLI reads. */
async function loadSwitches() {
  await loadNumbers();
  const settings = await window.hncode.settings.read();
  // ---- numeric and enumerated settings -----------------------------------------

/** Fill the range sliders and enum segments from config, the same way switches are filled. */
async function loadNumbers() {
  const settings = await window.hncode.settings.read();
  document.querySelectorAll('.range').forEach((r) => {
    const v = settings[r.dataset.key];
    if (v != null && v !== '') r.value = String(v);
    const out = document.querySelector('[data-out="' + r.dataset.key + '"]');
    if (out) out.textContent = r.value;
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
    window.hncode.settings.save(r.dataset.key, Number(r.value));
  });
});

document.querySelectorAll('[data-enum]').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    window.hncode.settings.save(seg.dataset.enum, b.dataset.value);
  });
});

document.querySelectorAll('.switch').forEach((el2) => {
    const key = el2.dataset.key;
    const v = settings[key];
    el2.checked = v === true || v === 'true';
  });
}

async function renderProviders() {
  const list = $('#providerList');
  list.textContent = '';
  const providers = await window.hncode.models.readProviders();
  for (const p of providers) {
    const card = el('div', 'provider');
    card.appendChild(el('div', 'provider-name', p.name));

    const urlRow = el('div', 'provider-row');
    urlRow.appendChild(el('label', '', t('settings.baseUrl')));
    const url = el('input');
    url.value = p.baseUrl;
    url.spellcheck = false;
    url.addEventListener('change', () => {
      window.hncode.models.saveProvider({ name: p.name, baseUrl: url.value.trim() });
    });
    urlRow.appendChild(url);
    card.appendChild(urlRow);

    const keyRow = el('div', 'provider-row');
    keyRow.appendChild(el('label', '', t('settings.apiKey')));
    const key = el('input');
    key.value = '';
    key.placeholder = p.hasKey ? p.keyHint : t('settings.notSet');
    key.spellcheck = false;
    // Written only when the user types something: an empty field must not erase the key.
    key.addEventListener('change', () => {
      if (!key.value.trim()) return;
      window.hncode.models.saveProvider({ name: p.name, apiKey: key.value.trim() });
      key.value = '';
      key.placeholder = t('settings.saved');
    });
    keyRow.appendChild(key);
    card.appendChild(keyRow);

    list.appendChild(card);
  }
}

$('#openSettings').addEventListener('click', () => openSettings('appearance'));
$('#closeSettings').addEventListener('click', () => { $('#settingsSheet').hidden = true; });
$('#settingsSheet').addEventListener('click', (e) => { if (e.target.id === 'settingsSheet') e.currentTarget.hidden = true; });

$('.settings-nav')?.addEventListener('click', (e) => {
  const b = e.target.closest('.nav-item');
  if (b) showPane(b.dataset.pane);
});

document.querySelectorAll('.switch').forEach((el2) => {
  el2.addEventListener('change', () => {
    window.hncode.settings.save(el2.dataset.key, el2.checked);
  });
});
$('#themeSegment').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-value]');
  if (b) applyTheme(b.dataset.value);
});
$('#langSegment').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-value]');
  if (!b) return;
  await window.hncode.lang.set(b.dataset.value);
  applyLang(b.dataset.value);
});

$('#approvalAllow').addEventListener('click', () => answerApproval(true));
$('#approvalDeny').addEventListener('click', () => answerApproval(false));
$('#approvalDetailToggle').addEventListener('click', () => {
  const d = $('#approvalDetail');
  d.hidden = !d.hidden;
});

async function updateAbout() {
  const info = await window.hncode.info();
  $('#aboutText').textContent = '';
  const row = (k, v) => {
    const d = el('div');
    d.appendChild(el('span', 'k', k));
    d.appendChild(document.createTextNode(v));
    $('#aboutText').appendChild(d);
  };
  row(t('settings.version', { v: info.version }));
  row(t('settings.hncode'), info.bin || t('settings.notFound'));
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
  state.commandMatches = state.commands.filter((c) =>
    c.name.toLowerCase().includes(q)
    || (c.aliases || []).some((al) => al.toLowerCase().includes(q)));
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

/** Put "/name " into the composer and close the palette. */
function applyCommand(name) {
  const input = $('#prompt');
  input.value = '/' + name + ' ';
  input.focus();
  $('#commandPanel').hidden = true;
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
$('#winMax').addEventListener('click', () => window.hncode.win.maximize());
$('#winClose').addEventListener('click', () => window.hncode.win.close());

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

async function startApp() {
  state.commands = await window.hncode.commands.list();
  state.models = await window.hncode.models.read();
  state.selectedModel = state.models.current;
  state.selectedEffort = state.models.effort;
  renderModelChip();
  await refreshSessions();
  if (state.sessions.length) openSession(state.sessions[0].id);
  else renderMessages();
}

(async () => {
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
