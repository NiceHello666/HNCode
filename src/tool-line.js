// The `Using Tool (arg)` row, and the colour a transcript row is drawn in.

import { C } from './colors.js';
import { col, sanitizeText } from './text.js';
import { cycleMs, lightOrigin, shimmerText, TOOL_STEP_MS } from './animate.js';
import { fmtDuration } from './format.js';

/** The tool name's resting colour, and the one BOTH states share. */
const TOOL_NAME_BASE = [0, 150, 185];
/** The light: a SHADE of the same hue, not a jump to white. A pale white against cyan reads as a state change. */
const TOOL_NAME_GLINT = [95, 205, 235];

/** A truecolor escape for the name, falling back to the nearest 256-colour cell where the terminal has no truecolor. */
function nameColor(rgb) {
  if (process.env.COLORTERM === 'truecolor' || process.env.COLORTERM === '24bit') {
    return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
  }
  const [r, g, b] = rgb;
  const to6 = (v) => Math.max(0, Math.min(5, Math.round(v / 51)));
  const idx = 16 + 36 * to6(r) + 6 * to6(g) + to6(b);
  return `\x1b[38;5;${idx}m`;
}

/** The colour a transcript row is drawn in, by role: rich output carries its own ANSI and
 *  stays unwrapped, system runs neutral grey, bash echoes in the shell-mode violet, warn
 *  rows in orange, queued rows in grey, steer notes in yellow, image rows in grey. */
export function msgColorFor(role, text) {
  if (role === 'rich') return '';
  if (role === 'system' && typeof text === 'string' && text.startsWith('[turn took')) return C.gray;
  if (role === 'system') return C.gray;
  if (role === 'user') return C.cyan;
  if (role === 'bash') return C.shellMode;
  if (role === 'warn') return C.orange;
  if (role === 'queued') return C.gray;
  if (role === 'steer') return C.yellow;
  if (role === 'tool') return C.blue;
  if (role === 'tool_result') return C.gray;
  if (role === 'skill') return C.blue;
  if (role === 'image') return C.gray;
  return C.fg;
}

// Which argument best identifies a call, so a tool line reads `Using Read (src/tui.js)`.
const KEY_ARG = {
  Bash: ['command'],
  Read: ['path', 'file_path'],
  Write: ['path', 'file_path'],
  Edit: ['path', 'file_path'],
  Grep: ['pattern'],
  Glob: ['pattern'],
  FileLines: ['path', 'file_path'],
  FetchURL: ['url'],
  WebSearch: ['query'],
  Agent: ['description', 'prompt'],
  TaskOutput: ['task_id'],
  TaskStop: ['task_id'],
  // TodoList has no identifying string arg. Empty list: the streamed args of an
  // array-valued tool arrive as the NESTED pairs (status/title), and falling back
  // to Object.keys printed the last todo's status as "(done)" next to the name.
  TodoList: [],
};

const MAX_ARG = 60;

/** The one argument worth showing next to a tool's name. `expanded` lifts the length cut,
 *  keeps newlines so a multi-line script shows as written, and neutralises escapes before
 *  measuring. A trailing blank line is dropped so a command ending in a newline is not
 *  counted as having one more line; paths display with forward slashes. */
export function keyArgument(name, args, workspace, expanded = false, budget = MAX_ARG) {
  if (!args || typeof args !== 'object') return '';
  const keys = KEY_ARG[name] || Object.keys(args);
  if (expanded) {
    for (const k of keys) {
      const v = args[k];
      if (typeof v !== 'string' || !v.length) continue;
      const full = sanitizeText(v).replace(/\r\n/g, '\n');
      return (k === 'path' || k === 'file_path') ? full.replace(/\\/g, '/') : full;
    }
    return '';
  }
  for (const k of keys) {
    const v = args[k];
    if (typeof v !== 'string' || !v.length) continue;
    const valueLines = sanitizeText(v).replace(/\r\n/g, '\n').split('\n');
    while (valueLines.length > 1 && valueLines[valueLines.length - 1].trim() === '') valueLines.pop();
    let text = valueLines[0];
    const rest = valueLines.length > 1 ? valueLines.length - 1 : 0;
    if (text.length > budget) {
      text = (k === 'path' || k === 'file_path')
          ? '…' + text.slice(text.length - (budget - 1))
          : text.slice(0, budget - 1) + '…';
    } else if (rest) {
      const withCount = `… (+${rest} line${rest === 1 ? '' : 's'})`;
      text += text.length + withCount.length <= budget
        ? withCount
        : '…';
    }
    if (k === 'path' || k === 'file_path') text = text.replace(/\\/g, '/');
    return text;
  }
  return '';
}

/** The `● Using Name (arg)` row: a pending call shimmers and is keyed by its own id with
 *  `??` so tick 0 stays a valid anchor. A finished call keeps the same base colour with no
 *  light. A Write shows its streamed size, an Edit its +N -N counts, the argument is
 *  coloured per line, and the took-time sits at the end. */
export function formatToolLine(msg, workspace, spin, pulseStart, shimmerEdge, expanded = false, reducedMotion = false, width = 0) {
  const name = msg.toolName || '';
  const argBudget = width > 0
    ? Math.max(8, width - (msg.pending ? 'Using' : 'Used').length - 1 - name.length - 3)
    : 60;
  const arg = keyArgument(name, msg.toolArgs, workspace, expanded, argBudget);
  const verb = msg.pending ? 'Using' : 'Used';
  let nameDisplay;
  if (msg.pending) {
    const anchorSpin = pulseStart ?? spin;
    const rowKey = msg && (msg.id || msg.toolId) ? `tool:${msg.id || msg.toolId}` : `tool:${name}`;
    const elapsedMs = Math.max(0, Date.now() - lightOrigin(rowKey, anchorSpin, spin));
    const phaseMs = elapsedMs % cycleMs(name.length, TOOL_STEP_MS);
    nameDisplay = reducedMotion
      ? col(name, nameColor(TOOL_NAME_BASE))
      : shimmerText(name, phaseMs, TOOL_NAME_BASE, TOOL_NAME_GLINT, shimmerEdge || 'cosine', TOOL_STEP_MS);
  } else {
    nameDisplay = col(name, nameColor(TOOL_NAME_BASE));
  }
  let sizeStr = '';
  if (name === 'Write' && typeof msg.streamContent === 'string' && msg.streamContent.length) {
    const bytes = Buffer.byteLength(msg.streamContent, 'utf8');
    sizeStr = bytes >= 1048576 ? ` ${(bytes / 1048576).toFixed(1)}MB`
      : bytes >= 1024 ? ` ${(bytes / 1024).toFixed(1)}KB`
      : ` ${bytes}B`;
  }
  let diffStr = '';
  const edDiff = (Array.isArray(msg.diff) && msg.diff.length) ? msg.diff : msg._diffCounts;
  if (name === 'Edit' && !msg.pending && Array.isArray(edDiff) && edDiff.length) {
    const adds = edDiff.filter((d) => d.type === 'add').length;
    const deletes = edDiff.filter((d) => d.type === 'del').length;
    if (adds || deletes) {
      diffStr = ' ' + (adds ? col(`+${adds}`, C.green) : '') + ' ' + (deletes ? col(`-${deletes}`, C.red) : '');
    }
  }
  let argText = '';
  if (arg) {
    const argLines = `${arg}`.split('\n');
    const painted = argLines.map((l, i) => col(
      (i === 0 ? '(' : '') + l + (i === argLines.length - 1 ? ')' : ''),
      C.gray,
    ));
    argText = ' ' + painted.join('\n');
  }
  let timeStr = '';
  if (typeof msg.startAt === 'number' && msg.startAt > 0) {
    const ended = typeof msg.endedAt === 'number' && msg.endedAt > 0
      ? msg.endedAt
      : (msg.pending ? Date.now() : 0);
    const tookMs = ended >= msg.startAt ? ended - msg.startAt : 0;
    if (tookMs >= 1000) timeStr = ' ' + col(`(${fmtDuration(tookMs)})`, C.gray);
  }
  return col(verb, C.white) + ' ' + nameDisplay + argText + col(sizeStr, C.gray) + diffStr + timeStr;
}
