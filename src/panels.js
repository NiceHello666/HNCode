// The stacked panels above the composer: the title strip, the todo list and the queue.
//
// Each pair of functions here is a HEIGHT and a RENDERER for the same panel. Keeping them in one module is what stops
// them disagreeing: a reserved height that does not match the drawn rows shifts every row below it by one.

import { C } from './colors.js';
import { col, fitAnsi, wrapWords } from './text.js';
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
const PANEL_OPEN_MS = 500;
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

/** One todo line: a status mark and the title, coloured by status. */
export function todoRow(todo, w, state) {
  // THE IN-PROGRESS MARKER BREATHES while a turn runs — the same slow pulse as the title rule,
  // one shade of the cyan toward white, so the row the model is working on reads as alive. A
  // stopped turn (or a hand-built state without one) keeps the flat cyan it always had.
  const pulse = state && state.running && !reducedMotionOn(state)
    ? breathePair(C.cyan + C.bold, rgbEsc(TODO_PULSE_PEAK) + C.bold, Date.now(), 1800, false)
    : C.cyan + C.bold;
  const mark = todo.status === 'in_progress' ? col('●', pulse)
    : todo.status === 'done' ? col('✓', C.green)
    : col('○', C.gray);
  const title = todo.status === 'in_progress' ? col(todo.title, C.white + C.bold)
    : todo.status === 'done' ? col(todo.title, C.gray)
    : col(todo.title, C.white);
  return '  ' + mark + ' ' + fitAnsi(title, Math.max(1, w - 4));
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
  const target = todos.length && !finished ? 2 + want + extra : 0;
  return panelRows(state, 'todo', target, true, state._todoOpenAt);
}

export function renderTodoPanel(state, w, hoverTop, dragTop) {
  const todos = state.todos || [];
  const finished = todoListFinished(state);
  const want = finished ? 0 : todoRowCount(state);
  const extra = (todos.length > want ? 1 : 0) * (finished ? 0 : 1);
  const full = todos.length && !finished ? 2 + want + extra : 0;
  // `full` is ZERO once the list is empty or finished: the frame composer supplies the
  // last drawn rows while `panelRows` folds the height away, so drawing the hint alone
  // during the fold would replace the panel with a stray line.
  if (full <= 0) return [];
  const cap = panelRows(state, 'todo', full, true, state._todoOpenAt);
  if (cap <= 0) return [];
  const out = [];
  // Hover colour faded in and out (numeric amount from the frame composer).
  const ruleColor = dragTop ? C.scrollThumbActive : hoverFade(hoverTop, C.border, C.hover);
  out.push(col('─'.repeat(w), ruleColor));
  out.push(col(uiText('  Todo'), C.cyan + C.bold));
  // CREATION ORDER, ALWAYS. Which rows fit is still the panel's decision — it takes the first `want` in order.
  const rows = todos.slice(0, want);
  for (const t of rows) out.push(todoRow(t, w, state));
  const hidden = todos.length - rows.length;
  if (hidden > 0) {
    const counts = { done: 0, in_progress: 0, pending: 0 };
    for (const t of todos) if (!rows.includes(t)) counts[t.status] = (counts[t.status] || 0) + 1;
    const dist = [['done', 'done'], ['in_progress', 'in progress'], ['pending', 'pending']]
      .filter(([k]) => counts[k] > 0).map(([k, label]) => `${counts[k]} ${uiText(label)}`).join(', ');
    // The hint appears exactly when rows are hidden — which is exactly when Ctrl+T is useful — so this is where the key
    // has to be discoverable.
    out.push(col(`  ${uiText(`… +${hidden} more`)}${dist ? ` (${dist})` : ''} ${uiText('· ctrl+t to expand · drag the top rule to resize')}`, C.gray));
  }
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

/** Height (in rows) the queue panel will occupy, for layout math. */
export function queuePanelHeight(state) {
  const queued = state.queued || [];
  const rows = queued.length ? queueRowCount(state) : 0;
  const extra = queued.length > rows ? 1 : 0; // the "… +N more" hint
  const target = queued.length ? 2 + rows + extra : 0;
  // Same retained tween as the todo panel: appears and disappears with an unfold/fold.
  return panelRows(state, 'queue', target, true, state._queueOpenAt);
}

/**
 * The queue pane: one rule, one line per queued message, one dim hint line.
 *
 * Queued input is held while the agent is streaming and is injected by Ctrl+S (or by the agent itself at the next tool
 * boundary). Supports auto-collapse and drag-to-resize like the todo panel.
 */
export function renderQueuePanel(state, w, hoverTop, dragTop) {
  const queued = state.queued || [];
  const want = queued.length ? queueRowCount(state) : 0;
  const extra = queued.length > want ? 1 : 0;
  const full = queued.length ? 2 + want + extra : 0;
  // Same as the todo panel: once the queue drained, the frame composer draws the last
  // snapshot while `panelRows` folds the height away, so there is nothing live to draw.
  if (full <= 0) return [];
  const cap = panelRows(state, 'queue', full, true, state._queueOpenAt);
  if (cap <= 0) return [];

  const out = [];
  const ruleColor = dragTop ? C.scrollThumbActive : hoverFade(hoverTop, C.border, C.hover);
  out.push(col('─'.repeat(w), ruleColor));
  out.push(col(uiText('  Queue'), C.cyan + C.bold));

  const rows = queued.slice(0, want);
  for (const text of rows) {
    // Collapse to a single line, so one queued message is one row however it was typed.
    const single = String(text).replace(/\s+/g, ' ').trim();
    out.push(col('  ', C.cyan) + col('> ', C.cyan) + col(fitAnsi(single, Math.max(1, w - 6)), C.white));
  }

  const hidden = queued.length - rows.length;
  if (hidden > 0) {
    const more = uiText(`… +${hidden} more`);
    const hint = state.running
      ? `${more} · ${uiText('↑ to edit · ctrl-s to steer immediately')} · ${uiText('drag top rule to resize')}`
      : `${more} · ${uiText('↑ to edit · will send now')} · ${uiText('drag top rule to resize')}`;
    out.push(col('  ' + hint, C.gray));
  } else {
    const hint = state.running ? uiText('↑ to edit · ctrl-s to steer immediately') : uiText('↑ to edit · will send now');
    out.push(col('  ' + hint, C.gray));
  }

  return out;
}
