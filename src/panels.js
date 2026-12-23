// The stacked panels above the composer: the title strip, the todo list and the queue.
//
// Each pair of functions here is a HEIGHT and a RENDERER for the same panel. Keeping them in one module is what stops
// them disagreeing: a reserved height that does not match the drawn rows shifts every row below it by one.

import { C } from './colors.js';
import { col, fitAnsi, wrapWords, visualCol } from './text.js';
import { uiText } from './i18n.js';
import { breatheColour, breathePair, glintFor, openRows, reducedMotionOn, rgbEsc, tweenTo, tweenValue, mixEsc } from './animate.js';

// The bright shade the running animations breathe toward: the accent lifted part-way to white,
// so the pulse changes brightness within the same hue rather than jumping to a second colour.
const TODO_PULSE_PEAK = glintFor([0, 215, 255]);
const TITLE_RULE_PEAK = glintFor([70, 130, 180]);

// ---- open-unfold motion ---------------------------------------------------
// A panel does not appear at full height: it unfolds row by row over this many milliseconds,
// and FOLDS BACK on the way out. The count is a retained tween retargeted in place, so an
// interruption (Ctrl+T mid-open, a queue draining mid-fold) reverses from the height on screen.
// The height is an INTEGER, and BOTH the height function and the renderer ask for it, so the
// reserved rows and the drawn rows cannot disagree.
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
    // from 0; any other first sight is settled at its target so a hand-built state or a
    // first paint has no motion to replay.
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

/**
 * The title strip along the top of the screen.
 *
 * `maxRows` is how many rows of name to show. A name that fits on one row uses one; a longer one WRAPS, and the rows it
 * needs are reserved for it — a terminal is narrow, and cutting a session name to its first forty characters loses the
 * part that told them apart. The last visible row ends in `…` when the name continues below.
 *
 * `state.titleRows` is the height the user dragged the rule to. `0` or unset means "as many as the name needs", which
 * is what a fresh session wants. The rule is always the LAST row, so it is always in the same place to grab.
 */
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
  // Wrap the name to the width, keeping ANSI out of it — the colour is applied per row below.
  const wrapped = wrapWords(label, room);
  const shownRows = wrapped.slice(0, rows);
  // A name with more rows than the band can show ends in `…` on its last visible row.
  const more = wrapped.length > shownRows.length;
  // THE PLACEHOLDER IS THE SAME COLOUR AS A REAL NAME. Dimming it made a fresh session's band look disabled — as if the
  // strip were not there to be clicked. The word already says the session has no name.
  // Hover is a 0..1 amount faded in and out by the frame composer (true/false from a
  // hand-built state still works): the text lifts cyan → heading, the rule border → cyan.
  const h = typeof hover === 'number' ? Math.max(0, Math.min(1, hover)) : (hover ? 1 : 0);
  const textColor = h <= 0 ? C.cyan : h >= 1 ? C.heading : mixEsc(C.cyan, C.heading, h);
  const ruleColor = h <= 0 ? C.border : h >= 1 ? C.cyan : mixEsc(C.border, C.cyan, h);
  // AN ACTIVE COMPACTION MAKES THE RULE BREATHE — the same slow pulse the Working row has, one
  // step of the theme's own border hue toward white, so the band reads as "working on it" without
  // becoming a second colour. Idle frames keep `ruleColor` exactly, so nothing changes on screen
  // when no work is in flight.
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

/**
 * Name rows currently shown: the dragged height when set, otherwise as many as the name needs.
 *
 * Reading it from `state.titleRows` rather than from the frame keeps the drag arithmetic independent of what was last
 * painted.
 */
export function titleRowCount(state) {
  const need = titleRowsNeeded(state, state.cols || process.stdout.columns || 80);
  const set = Math.round(Number(state.titleRows) || 0);
  return set > 0 ? Math.min(set, need) : need;
}

// ---- todo panel -----------------------------------------------------------

/** How many todo rows the panel shows when nothing has been dragged. */
export const TODO_MAX_VISIBLE = 5;

/**
 * The first `max` entries, in the order they were written.
 *
 * This used to RANK: in-progress first, then one done item, then pending. On a status change the panel therefore
 * reshuffled — the item being worked on jumped to the top and a finished one followed it — and the list stopped
 * describing the order the work was planned in. A task list is a sequence; a view that reorders it is showing something
 * other than what was written.
 */
export function selectVisibleTodos(todos, max = TODO_MAX_VISIBLE) {
  const list = Array.isArray(todos) ? todos : [];
  const limit = Number.isFinite(max) ? Math.max(0, Math.round(max)) : TODO_MAX_VISIBLE;
  if (list.length <= limit) return { rows: list, hidden: 0, counts: {} };
  const rows = list.slice(0, limit);
  const counts = { done: 0, in_progress: 0, pending: 0 };
  for (let i = limit; i < list.length; i++) {
    const s = list[i] && list[i].status;
    counts[s] = (counts[s] || 0) + 1;
  }
  return { rows, hidden: list.length - rows.length, counts };
}

const STRIKE = '\x1b[9m';
const END_STRIKE = '\x1b[29m';

function todoLineBody(todo, state) {
  const done = todo.status === 'done' || todo.status === 'completed';
  const dropped = todo.status === 'abandoned' || todo.status === 'cancelled' || todo.status === 'dropped';
  const active = todo.status === 'in_progress';
  if (done) return col(`✓ ${todo.title}`, C.green + STRIKE) + END_STRIKE;
  if (dropped) return col(`○ ${todo.title}`, C.red + STRIKE) + END_STRIKE;
  if (active) {
    const pulse = state && state.running && !reducedMotionOn(state)
      ? breathePair(C.cyan + C.bold, rgbEsc(TODO_PULSE_PEAK) + C.bold, Date.now(), 1800, false)
      : C.cyan + C.bold;
    return col('●', pulse) + ' ' + col(todo.title, C.cyan + C.bold);
  }
  return col('○', C.gray) + ' ' + col(todo.title, C.gray);
}

export function todoRow(todo, w, state) {
  return '  ' + col('├─', C.gray) + ' ' + fitAnsi(todoLineBody(todo, state), Math.max(1, w - visualCol('├─') - 3));
}

/** `Todo 2/5 · ○ next task`: the one-line summary for short terminals. */
export function todoCompactLine(todos, maxW = 40) {
  const list = Array.isArray(todos) ? todos : [];
  const done = list.filter((t) => t && (t.status === 'done' || t.status === 'completed')).length;
  const next = list.find((t) => t && t.status !== 'done' && t.status !== 'completed' && t.status !== 'abandoned');
  const head = col(uiText('Todo'), C.cyan + C.bold) + col(` ${done}/${list.length}`, C.gray) + col(' · ', C.gray);
  const tail = next ? todoLineBody(next, null) : col('✓ done', C.green);
  return fitAnsi(head + tail, maxW);
}

/**
 * Is this list FINISHED — every item done, and at least one item?
 *
 * A finished list is DROPPED, not merely hidden: it has stopped being a list of what is left to do, so the data goes as
 * well as the panel. Hiding alone left the array to be persisted with the session and handed back to the model as
 * `cfg.todoState`, which is a finished plan being described as current work.
 *
 * `every` on an EMPTY array is true, so the length check is load-bearing: this must not fire for "no todos", which is a
 * different state with its own handling everywhere else.
 */
export function todosAllComplete(list) {
  const todos = Array.isArray(list) ? list : [];
  return todos.length > 0 && todos.every((t) => t && t.status === 'done');
}

/** The same question, asked of a TUI state object rather than a bare array. */
export function todoListFinished(state) {
  return todosAllComplete(state && state.todos);
}

/**
 * How many todo ROWS the panel shows.
 *
 * `state.todoRows` (set by dragging the top rule) wins when present; otherwise the automatic heuristic decides. Always
 * clamped to [1, todos.length]: at least ONE row, never more than exist.
 */
export function todoRowCount(state) {
  const todos = state.todos || [];
  if (!todos.length) return 0;
  // A finished list has no rows: see `todoListFinished`.
  if (todoListFinished(state)) return 0;
  const manual = state.todoRows;
  let rows;
  if (typeof manual === 'number' && Number.isFinite(manual)) {
    rows = Math.round(manual);
  } else {
    rows = state.todosExpanded ? todos.length : selectVisibleTodos(todos).rows.length;
  }
  return Math.max(1, Math.min(todos.length, rows));
}

/**
 * Height (in rows) the todo panel will occupy, for layout math.
 *
 * The height is a RETAINED TWEEN: opening unfolds the panel in, a finished list folds it
 * away, and Ctrl+T mid-flight retargets from the height on screen. The visible rows stay
 * lazy (first call per state shows the settled height) and clamp to what the state has now.
 */
export function todoPanelHeight(state) {
  const todos = state.todos || [];
  const finished = todoListFinished(state);
  const want = finished ? 0 : todoRowCount(state);
  const extra = (todos.length > want ? 1 : 0) * (finished ? 0 : 1);
  // top divider + title + task rows (and hidden-more row) + closing elbow.
  const target = todos.length && !finished ? 3 + want + extra : 0;
  return panelRows(state, 'todo', target, true, state._todoOpenAt);
}

const TODO_TAIL_CELLS = 6;

export function renderTodoPanel(state, w, hoverTop, dragTop) {
  const todos = state.todos || [];
  const finished = todoListFinished(state);
  const want = finished ? 0 : todoRowCount(state);
  const extra = (todos.length > want ? 1 : 0) * (finished ? 0 : 1);
  const full = todos.length && !finished ? 3 + want + extra : 0;
  if (full <= 0) return [];
  const cap = panelRows(state, 'todo', full, true, state._todoOpenAt);
  if (cap <= 0) return [];
  const out = [];
  const ruleColor = dragTop ? C.scrollThumbActive : hoverFade(hoverTop, C.border, C.hover);
  out.push(col('─'.repeat(w), ruleColor));
  out.push(col(uiText('  Todo'), C.cyan + C.bold));

  // The closing elbow fills by completion ratio; branches follow each task's status.
  const isDone = (t) => t && (t.status === 'done' || t.status === 'completed');
  const closed = todos.filter(isDone).length;
  const total = Math.max(1, todos.length);
  const horizCount = Math.max(1, Math.floor((TODO_TAIL_CELLS - 2) / Math.max(1, visualCol('─'))));
  const litHoriz = closed >= total
    ? horizCount
    : Math.min(horizCount - 1, Math.max(closed > 0 ? 1 : 0, Math.round((closed / total) * horizCount)));

  const rows = todos.slice(0, want);
  const hidden = todos.length - rows.length;
  for (let i = 0; i < rows.length; i++) {
    const branch = col('├─', isDone(rows[i]) ? C.cyan : C.gray);
    const leadW = visualCol('├─');
    const bodyW = Math.max(1, w - leadW - 3);
    out.push('  ' + branch + ' ' + fitAnsi(todoLineBody(rows[i], state), bodyW));
  }
  if (extra) {
    // Whole-sentence lookup so NOTICE_ZH's `{n}` placeholder fills in the count.
    const dist = uiText(`… +${hidden} more · ctrl+t to expand`);
    out.push('  ' + col('├─', C.gray) + ' ' + col(fitAnsi(dist, Math.max(1, w - 6)), C.gray));
  }
  // Closing elbow `└────`: its fill continues the completion proportion (`litHoriz` of
  // `horizCount`), so a half-done list shows a half-lit tail.
  out.push(
    '  ' + col('└', litHoriz > 0 || closed > 0 ? C.cyan : C.gray)
    + col('─'.repeat(litHoriz), C.cyan)
    + col('─'.repeat(Math.max(0, horizCount - litHoriz)), C.gray),
  );
  return out.slice(0, cap);
}

// ---- queue panel ----------------------------------------------------------

/** How many queued messages the panel shows when nothing has been dragged. */
export const QUEUE_MAX_VISIBLE = 5;

/**
 * How many queue ROWS the panel shows.
 *
 * `state.queueRows` (set by dragging the top rule) wins when present; otherwise show all items up to the cap. Always
 * clamped to [1, queued.length]: at least ONE row, never more than exist.
 */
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

/**
 * The queue band: a top divider (the drag handle), a `Queue · N` header, dim indexed rows
 * of one line each, and a closing `└` line with the actions a reader can take.
 *
 * Queued entries are plain strings that wait for the turn to yield; Ctrl+S injects them
 * into the turn in flight, so the hints name those two actions only. Widths come from
 * `visualCol`, never `.length` (`└` is an ambiguous-width character).
 */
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
  out.push(col('  Queue', C.cyan + C.bold) + col(`  ·  ${queued.length}`, C.gray));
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
