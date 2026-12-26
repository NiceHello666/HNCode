// The stacked panels above the composer: the title strip, the todo list and the queue.

import { C, isLightTheme } from './colors.js';
import { col, fitAnsi, wrapWords, visualCol } from './text.js';
import { uiText } from './i18n.js';
import { breatheColour, breathePair, glintFor, openRows, reducedMotionOn, rgbEsc, tweenTo, tweenValue, mixEsc } from './animate.js';

// The bright shade the running animations breathe toward: the accent lifted part-way to white,
// so the pulse changes brightness within the same hue rather than jumping to a second colour.
const TODO_PULSE_PEAK = glintFor([0, 215, 255]);
const TITLE_RULE_PEAK = glintFor([70, 130, 180]);

// ---- open-unfold motion ---------------------------------------------------
const PANEL_OPEN_MS = 250;
function panelRows(state, key, full, open, stamp) {
  const n = Math.max(0, Math.round(full) || 0);
  const target = open ? n : 0;
  if (reducedMotionOn(state)) return target;
  const bag = state._panelRows || (state._panelRows = {});
  const now = Date.now();
  let rec = bag[key];
  if (!rec) {
// First sight of this state: a freshly-opened panel (stamp inside the window) unfolds
    const at = Number(stamp) || 0;
    rec = at && now - at < PANEL_OPEN_MS
      ? { from: 0, to: target, at, dur: PANEL_OPEN_MS }
      : { from: target, to: target, at: now - PANEL_OPEN_MS, dur: PANEL_OPEN_MS };
  } else if (rec.to !== target) {
    rec = tweenTo(rec, target, now, PANEL_OPEN_MS);
  }
  bag[key] = rec;
  return Math.max(0, Math.min(Math.max(n, rec.from, rec.to), Math.round(tweenValue(rec, now))));
}
// A hover colour faded by its 0..1 amount: `rest` → `peak` without a hard switch.
function hoverFade(amount, rest, peak) {
  const a = typeof amount === 'number' ? Math.max(0, Math.min(1, amount)) : (amount ? 1 : 0);
  return a <= 0 ? rest : a >= 1 ? peak : mixEsc(rest, peak, a);
}

// ---- title strip ----------------------------------------------------------

/** The title strip along the top of the screen. */
export function renderTitleBar(state, w, hover, maxRows) {
  const title = String(state.sessionTitle || '').trim();
  // A NAMELESS SESSION IS NOT A BLANK BAND. `Untitled` says the strip is there and can be clicked; an empty row reads
  // as a rendering gap.
  const label = title || 'Untitled';
  const out = [];
  // ONE LEADING SPACE, matching the transcript's own left margin so the name lines up with the messages below.
  const PAD = ' ';
  const room = Math.max(1, w - PAD.length);
  const rows = Math.max(1, Math.round(maxRows) || 1);
  // Wrap the name to the width, keeping ANSI out of it: the colour is applied per row below.
  const wrapped = wrapWords(label, room);
  const shownRows = wrapped.slice(0, rows);
  // A name with more rows than the band can show ends in `…` on its last visible row.
  const more = wrapped.length > shownRows.length;
// THE PLACEHOLDER IS THE SAME COLOUR AS A REAL NAME. Dimming it made a fresh session's band look disabled: as if the
  const h = typeof hover === 'number' ? Math.max(0, Math.min(1, hover)) : (hover ? 1 : 0);
  const textColor = h <= 0 ? C.cyan : h >= 1 ? C.heading : mixEsc(C.cyan, C.heading, h);
  const ruleColor = h <= 0 ? C.border : h >= 1 ? C.cyan : mixEsc(C.border, C.cyan, h);
// AN ACTIVE COMPACTION MAKES THE RULE BREATHE: the same slow pulse the Working row has, one
  const pulse = state && state.running && state.compacting
    ? breathePair(C.border, rgbEsc(TITLE_RULE_PEAK), Date.now(), 1800, reducedMotionOn(state))
    : ruleColor;
  for (let i = 0; i < shownRows.length; i++) {
    let line = shownRows[i];
    if (i === shownRows.length - 1 && more) {
      // Trim one column so the ellipsis fits inside the width instead of pushing the row over.
      line = fitAnsi(line, room - 1).trimEnd() + '…';
    }
    out.push(fitAnsi(PAD + col(line, textColor + C.bold), w));
  }
  out.push(col('─'.repeat(w), pulse));
  return out;
}

/** How many rows the title needs at this width, ignoring any drag. */
export function titleRowsNeeded(state, w) {
  const title = String(state.sessionTitle || '').trim() || 'Untitled';
  const room = Math.max(1, w - 1);
  return Math.max(1, wrapWords(title, room).length);
}

/** Name rows currently shown: the dragged height when set, otherwise as many as the name needs. */
export function titleRowCount(state) {
  const need = titleRowsNeeded(state, state.cols || process.stdout.columns || 80);
  const set = Math.round(Number(state.titleRows) || 0);
  return set > 0 ? Math.min(set, need) : need;
}

// ---- todo panel -----------------------------------------------------------

/** How many todo rows the panel shows when nothing has been dragged. */
export const TODO_MAX_VISIBLE = 5;

/** Flatten a todo tree in reading order, tagging each entry with its depth and parent index. */
export function flattenTodos(todos) {
  const out = [];
  const walk = (list, depth, parentIndex, parentLast) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item) continue;
      const kids = Array.isArray(item.children) ? item.children : (Array.isArray(item.subtasks) ? item.subtasks : []);
      const last = i === list.length - 1;
      const index = out.length;
      out.push({ todo: item, depth, last, kids: kids.length, parentIndex, parentLast });
      if (kids.length) walk(kids, depth + 1, index, last);
    }
  };
  walk(todos, 0, -1, false);
  return out;
}

// Only the leaves count as tasks: a parent with children is a grouping, not a unit.
export function countTodosTree(todos) {
  let total = 0;
  let done = 0;
  let active = 0;
  for (const entry of flattenTodos(todos)) {
    if (entry.kids > 0) continue;
    total++;
    const s = entry.todo.status;
    if (s === 'done' || s === 'completed') done++;
    else if (s === 'in_progress') active++;
  }
  return { done, total, active };
}

/** First `max` flattened rows in creation order. Each row carries `{ todo, depth, last, */
export function selectVisibleTodos(todos, max = TODO_MAX_VISIBLE) {
  const flat = flattenTodos(todos);
  const limit = Number.isFinite(max) ? Math.max(0, Math.round(max)) : TODO_MAX_VISIBLE;
  if (flat.length <= limit) {
    const rows = flat.map((e, i) => ({ todo: e.todo, depth: e.depth, last: e.last, entryIndex: i, lastAtDepth: isLastAtDepth(flat, i) }));
    return { rows, hidden: 0, counts: {} };
  }
  const rows = flat.slice(0, limit).map((e, i) => ({ todo: e.todo, depth: e.depth, last: e.last, entryIndex: i, lastAtDepth: isLastAtDepth(flat, i) }));
  const counts = { done: 0, in_progress: 0, pending: 0 };
  for (let i = limit; i < flat.length; i++) {
    const s = flat[i] && flat[i].todo && flat[i].todo.status;
    counts[s] = (counts[s] || 0) + 1;
  }
  return { rows, hidden: flat.length - rows.length, counts };
}

function isLastAtDepth(flat, i) {
  // A row's connector branch closes (`└─`) when no later sibling or child follows it on the
  // same parent's line: i.e. it is the last entry in its parent's subtree.
  const cur = flat[i];
  if (!cur.last) return false;
  for (let k = i + 1; k < flat.length; k++) {
    if (flat[k].depth <= cur.depth) break;
  }
  return true;
}

/** Whether a todo is a category (groups children) rather than a leaf task. */
export function todoIsCategory(todo) {
  const kids = Array.isArray(todo && todo.children) ? todo.children
    : (Array.isArray(todo && todo.subtasks) ? todo.subtasks : []);
  return kids.length > 0;
}

/** True when any descendant of `todo` is in_progress: the category lights up from below. */
function descendantActive(todo) {
  const kids = Array.isArray(todo && todo.children) ? todo.children
    : (Array.isArray(todo && todo.subtasks) ? todo.subtasks : []);
  for (const k of kids) {
    if (!k) continue;
    if (k.status === 'in_progress') return true;
    if (descendantActive(k)) return true;
  }
  return false;
}

function todoLineBody(todo, state) {
  const active = todo.status === 'in_progress';
  if (todoIsCategory(todo)) {
    // A category is a heading, not a task: it has no bullet, and it lights up
    // whenever a child is in progress so the branch carrying work reads at a glance.
    const lit = active || descendantActive(todo);
    const label = String(todo.title || '');
    if (lit) {
      const pulse = state && state.running && !reducedMotionOn(state)
        ? breathePair(C.cyan + C.bold, rgbEsc(TODO_PULSE_PEAK) + C.bold, Date.now(), 1800, false)
        : C.cyan + C.bold;
      return col(label, pulse);
    }
    return col(label, C.white + C.bold);
  }
  const done = todo.status === 'done' || todo.status === 'completed';
  const dropped = todo.status === 'abandoned' || todo.status === 'cancelled' || todo.status === 'dropped';
  if (done) return col(`✓ ${todo.title}`, C.green);
  if (dropped) return col('○', C.red) + ' ' + col(todo.title, C.gray);
  if (active) {
    const pulse = state && state.running && !reducedMotionOn(state)
      ? breathePair(C.cyan + C.bold, rgbEsc(TODO_PULSE_PEAK) + C.bold, Date.now(), 1800, false)
      : C.cyan + C.bold;
    return col('●', pulse) + ' ' + col(todo.title, C.white + C.bold);
  }
  return col('○', C.gray) + ' ' + col(todo.title, C.gray);
}

export function todoRow(todo, w, state, depth = 0, branch = '├─') {
  const indent = '  ' + '  '.repeat(depth) + branch + ' ';
  return fitAnsi(col(indent, C.gray) + todoLineBody(todo, state), Math.max(1, w - 3));
}

// `Todo 1/4 · ● next`: the one-line summary for short terminals. Same leaf-only count
// as the header bar; a parent grouping is not a task.
export function todoCompactLine(todos, maxW = 40) {
  const { done, total } = countTodosTree(todos);
  const flat = flattenTodos(todos).filter((e) => e.kids === 0);
  const next = flat.find((e) => e.todo.status !== 'done' && e.todo.status !== 'completed' && e.todo.status !== 'abandoned');
  const head = col(uiText('Todo'), C.cyan + C.bold) + col(` ${done}/${total}`, C.gray) + col(' · ', C.gray);
  const tail = next ? todoLineBody(next.todo, null) : col('✓ done', C.green);
  return fitAnsi(head + tail, maxW);
}

/** Is this list FINISHED — every item done, and at least one item? */
export function todosAllComplete(list) {
  const todos = Array.isArray(list) ? list : [];
  return todos.length > 0 && todos.every((t) => t && t.status === 'done');
}

/** The same question, asked of a TUI state object rather than a bare array. */
export function todoListFinished(state) {
  return todosAllComplete(state && state.todos);
}

/** How many todo ROWS the panel shows. */
export function todoRowCount(state) {
  const todos = state.todos || [];
  if (!todos.length) return 0;
  // A finished list has no rows: see `todoListFinished`.
  if (todoListFinished(state)) return 0;
  const totalRows = flattenTodos(todos).length;
  const manual = state.todoRows;
  let rows;
  if (typeof manual === 'number' && Number.isFinite(manual)) {
    rows = Math.round(manual);
  } else {
    rows = state.todosExpanded ? totalRows : selectVisibleTodos(todos).rows.length;
  }
  return Math.max(1, Math.min(totalRows, rows));
}

export function todoPanelHeight(state) {
  const todos = state.todos || [];
  const finished = todoListFinished(state);
  const want = finished ? 0 : todoRowCount(state);
  const extra = (todos.length > 0 && flattenTodos(todos).length > want ? 1 : 0) * (finished ? 0 : 1);
  const target = todos.length && !finished ? 2 + want + extra : 0;
  return panelRows(state, 'todo', target, true, state._todoOpenAt);
}

// Progress bar: done cells in the accent, active cells in a muted accent between the accent and the track, pending on the track.
function horizontalProgressBar(done, active, total, cells) {
  const n = Math.max(2, cells | 0);
  const doneN = Math.max(0, Math.min(n, Math.round((done / Math.max(1, total)) * n)));
  const activeN = active > 0 && done + active <= total ? Math.max(1, Math.round((active / Math.max(1, total)) * n)) : 0;
  const a = Math.min(n, doneN + activeN);
  return col('━'.repeat(doneN), C.cyan) + col('━'.repeat(Math.max(0, a - doneN)), mixEsc(C.cyan, C.gray, 0.8)) + col('─'.repeat(Math.max(0, n - a)), C.gray);
}

function toNode(item) {
  const kids = Array.isArray(item.children) ? item.children : (Array.isArray(item.subtasks) ? item.subtasks : []);
  return { item, kids: kids.map(toNode) };
}

/** Flatten once with `{ todo, depth, last, ancestorsOpen }` per row. */
function visibleTreeRows(todos) {
  const out = [];
  const walk = (nodes, depth, ancestorsOpen) => {
    nodes.forEach((node, i) => {
      const last = i === nodes.length - 1;
      out.push({ todo: node.item, depth, last, ancestorsOpen });
      if (node.kids.length) walk(node.kids, depth + 1, [...ancestorsOpen, !last]);
    });
  };
  walk(todos.map(toNode), 0, []);
  return out;
}

export function renderTodoPanel(state, w, hoverTop, dragTop) {
  const todos = state.todos || [];
  const finished = todoListFinished(state);
  const want = finished ? 0 : todoRowCount(state);
  const flatLen = flattenTodos(todos).length;
  const extra = (flatLen > want ? 1 : 0) * (finished ? 0 : 1);
  const full = todos.length && !finished ? 2 + want + extra : 0;
  if (full <= 0) return [];
  const cap = panelRows(state, 'todo', full, true, state._todoOpenAt);
  if (cap <= 0) return [];
  const out = [];
  const ruleColor = dragTop ? C.scrollThumbActive : hoverFade(hoverTop, C.border, C.hover);
  out.push(col('─'.repeat(w), ruleColor));

  const { done: doneCount, active: activeCount, total } = countTodosTree(todos);
  const bar = horizontalProgressBar(doneCount, activeCount, total, 10);
  out.push(col(uiText('  Todo'), C.cyan + C.bold) + '  ' + bar + col(` ${doneCount}/${total}`, C.gray));

  const visible = visibleTreeRows(todos).slice(0, want);
  for (let i = 0; i < visible.length; i++) {
    const r = visible[i];
    let spine = '';
    for (let a = 0; a < r.depth; a++) spine += r.ancestorsOpen[a] ? '│  ' : '   ';
    const branch = r.last ? '└─' : '├─';
    const prefix = '  ' + spine + branch + ' ';
    out.push(fitAnsi(col(prefix, C.gray) + todoLineBody(r.todo, state), Math.max(1, w - 2)));
  }
  if (extra) {
    const hidden = Math.max(0, flatLen - want);
    const dist = uiText(`… +${hidden} more · ctrl+t to expand`);
    out.push(fitAnsi('  ' + col('└─ ', C.gray) + col(dist, C.gray), Math.max(1, w - 2)));
  }
  return out.slice(0, cap);
}

// ---- queue panel ----------------------------------------------------------

/** How many queued messages the panel shows when nothing has been dragged. */
export const QUEUE_MAX_VISIBLE = 5;

/** How many queue ROWS the panel shows. */
export function queueRowCount(state) {
  const queued = state.queued || [];
  if (!queued.length) return 0;
  const manual = state.queueRows;
  let rows;
  if (typeof manual === 'number' && Number.isFinite(manual)) {
    rows = Math.round(manual);
  } else {
    rows = Math.min(queued.length, QUEUE_MAX_VISIBLE);
  }
  return Math.max(1, Math.min(queued.length, rows));
}

/** Height (in rows) the queue panel will occupy, for layout math. Mirrors renderQueuePanel:
 *  ONE group header + `rows` message rows + the `└ ↑ to edit` footer. */
export function queuePanelHeight(state) {
  const queued = state.queued || [];
  const rows = queued.length ? queueRowCount(state) : 0;
  const target = queued.length ? 3 + rows : 0;
  return panelRows(state, 'queue', target, true, state._queueOpenAt);
}

/** The queue band: a top divider (the drag handle), a `Queue · N` header, dim indexed rows */
export function renderQueuePanel(state, w, hoverTop, dragTop) {
  const queued = state.queued || [];
  const want = queued.length ? queueRowCount(state) : 0;
  const target = queued.length ? 3 + want : 0;
  // Same as the todo panel: once the queue drained, the frame composer draws the last
  // snapshot while `panelRows` folds the height away, so there is nothing live to draw.
  if (target <= 0) return [];
  const cap = panelRows(state, 'queue', target, true, state._queueOpenAt);
  if (cap <= 0) return [];

  const out = [];
  // Top divider: separates the transcript from the queue block, same as the todo panel
  // above it and the composer below it. It is the drag handle; the header is not.
  const ruleColor = dragTop ? C.scrollThumbActive : hoverFade(hoverTop, C.border, C.hover);
  out.push(col('─'.repeat(w), ruleColor));
  // The header carries only its name and count; the key hints live ONCE on the footer line.
  out.push(col(uiText('  Queue'), C.cyan + C.bold) + col(`  ·  ${queued.length}`, C.gray));

  const rows = queued.slice(0, want);
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i];
    const text = typeof item === 'string' ? item : String((item && item.text) || '');
    const single = text.replace(/\s+/g, ' ').trim();
    // Indexed, not branched: the single `└` belongs to the hint line that closes the band.
    const lead = `    ${i + 1}. `;
    const leadW = visualCol(lead);
    out.push(col(lead, C.gray) + col(fitAnsi(single, Math.max(1, w - leadW - 1)), C.white));
  }

  const hidden = queued.length - rows.length;
  const base = state.running ? uiText('↑ to edit · ctrl-s to steer now') : uiText('↑ to edit');
  const moreHint = hidden > 0 ? `  ${uiText(`… +${hidden} more`)}` : '';
  out.push(col('  └ ' + fitAnsi(base + moreHint, Math.max(1, w - 5)), C.gray));
  return out.slice(0, cap);
}
