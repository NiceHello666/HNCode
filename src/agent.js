// The agent loop: sends the message history to the LLM, consumes the normalized

import { LLM, setToolsList } from './llm.js';
import { resolveModelArg } from './config.js';
import { advisorNote } from './advisor.js';
import { tools, combinedTools, getTool, llmTools } from './tools/index.js';
import { validateToolArgs } from './tools/validate-args.js';
import { DELEGATION_TOOLS } from './subagent-types.js';
import { ruleNotice } from './ttsr.js';
import { estimateMessagesTokens, estimateRequestOverhead, estimateTokens, measureToolDefTokens, messageTokens, TokenLedger, forgetMessageTokens } from './term.js';
import { contextBreakdown } from './context.js';
import { runHooks, runPatch, runPatchSync } from './plugin.js';
import { loadHooks, runShellHooks } from './hooks.js';
import {
  shapeToolResult, trimToolResults, DEFAULT_TRIM_THRESHOLD, DEFAULT_TRIM_KEEP_RATIO,
} from './tool-result.js';
// ---- compaction text (kimi's shapes) ----------------------------------------

// Wraps harness-generated text so it reads as a system note rather than something
// the user actually typed.
function wrapSystemReminder(content) {
  return `<system-reminder>\n${String(content).trim()}\n</system-reminder>`;
}

/** An error as text, for anything that crosses a process boundary as JSON. */
function errorText(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string' && err.message) return err.message;
  // A provider that rejected with a bare object still has something worth reading in it.
  try { return JSON.stringify(err); } catch { return String(err); }
}

// ---- token accounting -------------------------------------------------------
export function addUsage(total, u) {
  const out = { ...(total || {}) };
  if (!u) return out;
  for (const key of ['input', 'output', 'cached', 'cacheWrite', 'reasoning']) {
    if (typeof u[key] === 'number' && Number.isFinite(u[key])) out[key] = (out[key] || 0) + u[key];
  }
// Count how many requests contributed.
  if (u.output !== undefined) out.calls = (out.calls || 0) + 1;
  return out;
}


const COMPACTION_SUMMARY_PREFIX = [
  'The conversation so far has been compacted to free up context. What follows is your own working summary of this task — use it to continue your train of thought rather than starting over.',
  'Treat it as notes, not proof: where it says a step was done, tests passed, or a fix worked, verify that yourself before relying on it.',
  'User messages earlier in this context are preserved verbatim from the compacted conversation. The summary records which earlier requests were already addressed.',
].join(' ');

// The instruction given to the model that WRITES the summary. Adapted from
const COMPACTION_INSTRUCTION = [
  'You are about to run out of context. Create a handoff summary for the model that will resume this task after the earlier conversation is cleared.',
  '',
  'This message is a direct task, not part of the above conversation.',
  '',
  'Write it in the same language the conversation has been using — do not switch to English just because these instructions are in English.',
  '',
  'Make the summary self-sufficient: the next turn will see only the preserved messages and this summary. In your own words, preserve what is genuinely needed to continue:',
  '',
  '- What the latest request actually asks for, and any ambiguity you have already resolved. If the latest request is large (a big paste or file) and may be truncated in the kept messages, preserve the actual ask.',
  '- The instructions and constraints currently in force (user preferences, project rules, environment limits), with settled decisions kept separate from open questions, so neither is reopened nor mistaken for decided.',
  '- What has actually been done, at high fidelity: exact commands run, exact file paths touched, and their results — the concrete values, key lines and error text — not just the commands. Keep only the final working version of any code; drop intermediate attempts and already-resolved errors.',
  '- What you still do not know: files referenced but not read, APIs assumed but unseen, questions the user has not answered. Name these gaps so the next turn checks them instead of assuming.',
  '- The forward plan: the exact next step, the sequence to finish, decisions already made for those steps, foreseeable obstacles and how you mean to handle them.',
  '',
  'Be honest about uncertainty. If an earlier step claimed something was done but was never verified, say so plainly and treat it as unverified rather than fact.',
  '',
  'Be concise and proportional: a long multi-step task warrants detail, a nearly finished exchange needs only a sentence or two.',
  '',
  'Respond with text only. Do not call any tools. Any tool-call syntax in your answer is discarded and scores the handoff as failed.',
  '',
  'That includes XML-style tool syntax such as `<||DSML||invoke name="...">` or `<function_call>`: no such tag is',
  'recognised here, so it becomes part of the summary and the next turn reads it as a step that happened.',
].join('\n');
// Trailing note: the model should RESUME, not answer the summary.

/** The clock, as one line: the LOCAL time first, with its zone, then the same instant in UTC. */
export function timeStamp(now = new Date()) {
  const zone = (() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; }
    catch { return ""; }
  })();
  // `sv-SE` is the locale whose date format is already `YYYY-MM-DD HH:MM:SS`, so the result is
  // sortable and unambiguous without a hand-rolled formatter.
  let local = "";
  try {
    local = now.toLocaleString("sv-SE", { hour12: false }).replace(",", "");
  } catch { local = now.toISOString().slice(0, 19).replace("T", " "); }
  const offsetMin = -now.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const oh = String(Math.floor(Math.abs(offsetMin) / 60)).padStart(2, "0");
  const om = String(Math.abs(offsetMin) % 60).padStart(2, "0");
  const off = `${sign}${oh}:${om}`;
  return `${local} ${off}${zone ? ` (${zone})` : ""} | UTC ${now.toISOString().slice(0, 19).replace("T", " ")}`;
}

/** Where this machine is, as a country and the language its people write in. */
const ZONE_PLACES = {
  'Asia/Shanghai': { country: 'China', language: 'Chinese' },
  'Asia/Chongqing': { country: 'China', language: 'Chinese' },
  'Asia/Harbin': { country: 'China', language: 'Chinese' },
  'Asia/Urumqi': { country: 'China', language: 'Chinese' },
  'Asia/Hong_Kong': { country: 'Hong Kong', language: 'Chinese' },
  'Asia/Macau': { country: 'Macau', language: 'Chinese' },
  'Asia/Taipei': { country: 'Taiwan', language: 'Chinese' },
  'Asia/Tokyo': { country: 'Japan', language: 'Japanese' },
  'Asia/Seoul': { country: 'South Korea', language: 'Korean' },
  'Asia/Singapore': { country: 'Singapore', language: 'English' },
  'Asia/Kolkata': { country: 'India', language: 'English' },
  'Asia/Calcutta': { country: 'India', language: 'English' },
  'Asia/Dubai': { country: 'United Arab Emirates', language: 'English' },
  'Europe/London': { country: 'United Kingdom', language: 'English' },
  'Europe/Dublin': { country: 'Ireland', language: 'English' },
  'Europe/Paris': { country: 'France', language: 'French' },
  'Europe/Berlin': { country: 'Germany', language: 'German' },
  'Europe/Madrid': { country: 'Spain', language: 'Spanish' },
  'Europe/Rome': { country: 'Italy', language: 'Italian' },
  'Europe/Moscow': { country: 'Russia', language: 'Russian' },
  'Europe/Lisbon': { country: 'Portugal', language: 'Portuguese' },
  'Europe/Amsterdam': { country: 'Netherlands', language: 'Dutch' },
  'Europe/Warsaw': { country: 'Poland', language: 'Polish' },
  'Europe/Stockholm': { country: 'Sweden', language: 'Swedish' },
  'Europe/Oslo': { country: 'Norway', language: 'Norwegian' },
  'Europe/Copenhagen': { country: 'Denmark', language: 'Danish' },
  'Europe/Helsinki': { country: 'Finland', language: 'Finnish' },
  'Europe/Istanbul': { country: 'Turkey', language: 'Turkish' },
  'Europe/Kyiv': { country: 'Ukraine', language: 'Ukrainian' },
  'Europe/Kiev': { country: 'Ukraine', language: 'Ukrainian' },
  'America/New_York': { country: 'United States', language: 'English' },
  'America/Chicago': { country: 'United States', language: 'English' },
  'America/Denver': { country: 'United States', language: 'English' },
  'America/Los_Angeles': { country: 'United States', language: 'English' },
  'America/Phoenix': { country: 'United States', language: 'English' },
  'America/Toronto': { country: 'Canada', language: 'English' },
  'America/Vancouver': { country: 'Canada', language: 'English' },
  'America/Mexico_City': { country: 'Mexico', language: 'Spanish' },
  'America/Sao_Paulo': { country: 'Brazil', language: 'Portuguese' },
  'America/Argentina/Buenos_Aires': { country: 'Argentina', language: 'Spanish' },
  'America/Santiago': { country: 'Chile', language: 'Spanish' },
  'America/Bogota': { country: 'Colombia', language: 'Spanish' },
  'Australia/Sydney': { country: 'Australia', language: 'English' },
  'Australia/Melbourne': { country: 'Australia', language: 'English' },
  'Pacific/Auckland': { country: 'New Zealand', language: 'English' },
  'Africa/Cairo': { country: 'Egypt', language: 'Arabic' },
  'Africa/Johannesburg': { country: 'South Africa', language: 'English' },
  'Africa/Lagos': { country: 'Nigeria', language: 'English' },
  'Africa/Nairobi': { country: 'Kenya', language: 'English' },
};

/** The country and language for a zone, or null when the zone is not one this table knows. */
export function placeOf(zone) {
  const key = String(zone || '');
  if (!key) return null;
  if (ZONE_PLACES[key]) return ZONE_PLACES[key];
  // A zone with a sub-region this table has no entry for still names its area: `Europe/Oslo` split at the slash
  // is `Europe`, which is not a country and is not returned.
  return null;
}

/** The block appended to the turn's last message. */
export function envBlock({ time = true, place = true, affinity = '', now = new Date() } = {}) {
  const parts = [];
  if (time) parts.push(`Current time: ${timeStamp(now)}`);
  if (place) {
    const zone = (() => {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
    })();
    const here = placeOf(zone);
    if (here) parts.push(`Location: ${here.country} — answer in ${here.language} unless the user writes in another language`);
  }
  if (affinity) parts.push(`Affinity — ${affinity}`);
  if (!parts.length) return '';
  return `\n\n<env>${parts.join('\n')}</env>`;
}

/** The place+affinity block: stable across a session, safe to sit inside the cached prefix. */
export function stableEnvBlock({ place = true, affinity = '' } = {}) {
  const parts = [];
  if (place) {
    const zone = (() => {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
    })();
    const here = placeOf(zone);
    if (here) parts.push(`Location: ${here.country} — answer in ${here.language} unless the user writes in another language`);
  }
  if (affinity) parts.push(`Affinity — ${affinity}`);
  if (!parts.length) return '';
  return `\n\n<env>${parts.join('\n')}</env>`;
}

/** The time-only block: changes every request, so it must sit AFTER the cache boundary. */
export function timeEnvBlock({ time = true, now = new Date() } = {}) {
  if (!time) return '';
  return `\n\n<env>Current time: ${timeStamp(now)}</env>`;
}


// A summariser can answer with tool-call syntax even when no tools were offered: the format is in its
function stripToolCallText(text) {
  if (typeof text !== 'string' || !text) return text || '';

// NOTHING WAS CALLED, SO THE BLOCK IS NOISE: but removing it outright can leave nothing at all.
  let out = text;
  // A special-token block: closed form, or an unterminated one running to the end of its line.
  out = out.replace(/<\|tool_call\|>[^\n]*(?:<\|\/tool_call\|>)?/g, '');
  // A fenced block form.
  out = out.replace(/```tool_call[\s\S]*?```/g, '');
  // A bare JSON object on its own lines that declares a tool invocation.
  out = out.replace(/^\s*\{[^\n]*"name"\s*:\s*"[^"]+"[^\n]*"arguments"[^\n]*\}\s*$/gm, '');
// THE DSML DIALECT. Some models write a tool call as an XML-ish block with a doubled delimiter around the
  out = out.replace(/<\|+\|?DSML\|?\|+[\s\S]*?(?=<\/\|\|+DSML\|\|+>|$)/gi, '');
  out = out.replace(/<\/?\|+\|?DSML\|?\|+[^>]*>/gi, '');
  // THE `<function_call>` DIALECT and its `<tool_call>` sibling: a JSON payload wrapped in a tag. Removed with
  // its body when both tags are present, and on its own when the body follows on the next line.
  out = out.replace(/<(function_call|tool_call)>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(function_call|tool_call)>[^\n]*/gi, '');
  out = out.replace(/\n{3,}/g, '\n\n').trim();

  if (out.length > 0) return out;

  // Every remaining character was a tool call: keep the original, marked for what it is.
  return [
    '(The summariser answered with a tool call instead of a summary. No tool was actually run — the text is',
    'reproduced below unchanged so nothing is lost. Treat it as a summary that was never written.)',
    '',
    text.trim(),
  ].join('\n');
}

const COMPACTION_CONTINUATION_TEXT = 'Context compaction is complete — continue the work that was in progress when it began.';

// Clip to a TOKEN budget, counting non-ASCII as one token per character (the same
function clipToTokens(text, maxTokens) {
  if (maxTokens <= 0) return '';
  const s = String(text ?? '');
  let ascii = 0, nonAscii = 0, end = 0;
  for (const ch of s) {
    if (ch.codePointAt(0) <= 127) ascii++; else nonAscii++;
    if (Math.ceil(ascii / 4) + nonAscii > maxTokens) break;
    end += ch.length;
  }
  return end >= s.length ? s : s.slice(0, end) + '\n…[clipped]';
}

// May the history be split between `index` and `index + 1`? Mirrors kimi's
export function canSplitAfter(messages, index) {
  if (index < 0 || index >= messages.length) return false;
  const m = messages[index];
  if (!m) return false;
  if (m.role === 'user') return false;
  if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) return false;
  const next = messages[index + 1];
  if (next && next.role === 'tool') return false;
  return !prefixEndsWithOpenToolExchange(messages, index);
}

// True when the prefix [0..index] ends with an assistant that issued MORE tool
// calls than have results so far: cutting there would leave a call unanswered.
function prefixEndsWithOpenToolExchange(messages, index) {
  if (!messages[index] || messages[index].role !== 'tool') return false;
  let results = 0;
  for (let i = index; i >= 0; i--) {
    const m = messages[i];
    if (!m) return false;
    if (m.role === 'tool') { results++; continue; }
    return m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > results;
  }
  return false;
}


// A short, stable key for the prompt cache, derived from the conversation's
function hashKey(s) {
  let h = 0x811c9dc5;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(36) + '-' + str.length.toString(36);
}

// Render what an Edit actually changed, for the MODEL's tool result.

// Render what an Edit actually changed, for the MODEL's tool result.
export function formatEditDiffForModel(diff, maxLines = 400) {
  if (!diff || typeof diff.old !== 'string' || typeof diff.new !== 'string') return '';
  const split = (s) => String(s).replace(/\r\n/g, '\n').split('\n');
  const oldLines = split(diff.old);
  const newLines = split(diff.new);
  const startLine = Number(diff.startLine) > 0 ? Number(diff.startLine) : 1;
  const out = [];
  out.push('');
  out.push('--- diff ---');
// Unchanged lines above and below, unmarked, so the change can be LOCATED. Without them this
  const before = (diff.context && Array.isArray(diff.context.before)) ? diff.context.before : [];
  const after = (diff.context && Array.isArray(diff.context.after)) ? diff.context.after : [];
  for (const c of before) out.push('  ' + String(c.n).padStart(4) + '   ' + c.text);
  let n = startLine;
  for (const l of oldLines) out.push('  ' + String(n++).padStart(4) + ' - ' + l);
  n = startLine;
  for (const l of newLines) out.push('  ' + String(n++).padStart(4) + ' + ' + l);
  for (const c of after) out.push('  ' + String(c.n).padStart(4) + '   ' + c.text);
  // A whole-file edit (a Write-sized `new`) must not be echoed back in full.
  if (out.length > maxLines + 3) {
    const hidden = out.length - (maxLines + 3);
    out.length = maxLines + 3;
    out.push('  … ' + hidden + ' more diff line(s) omitted');
  }
  return out.join('\n');
}

// Final instruction appended to the system prompt (see SYSTEM_PROMPT).
// (The wording lives in SYSTEM_PROMPT itself, under "Finishing a turn".)


// Tools whose execution cannot affect what any OTHER tool call in the same step
const READ_ONLY_TOOLS = new Set([
  'Read', 'Grep', 'Glob', 'FileLines', 'FetchURL', 'WebSearch',
  'TaskList', 'TaskOutput',
]);

// Debug switch for the size/age control in tool-result.js, mirroring Claude
function toolResultLimitsEnabled() {
  return !/^(0|off|false|no)$/i.test(String(process.env.HNCODE_TOOL_RESULT_LIMITS || ''));
}

/** A tool's return value, as the STRING the model can be sent. */
/** Settle `promise`, or reject as soon as `signal` aborts, whichever happens first. */
function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
    // A tool that resolves AFTER the abort must not become an unhandled rejection.
    Promise.resolve(promise).catch(() => {});
  });
}

function toolResultText(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  if (typeof value === 'object') {
    // Leave a media result alone: the caller needs the parts, not a sentence about them.
    if (Array.isArray(value.media)) return null;
    if (typeof value.content === 'string') return value.content;
    if (typeof value.error === 'string') return value.error;
    if (typeof value.text === 'string') return value.text;
    try { return formatJsonCompact(value); } catch { return String(value); }
  }
  return String(value);
}

/** A JSON object as ONE readable line, or the compact stringify when that is already fine. */
function formatJsonCompact(value) {
  const s = JSON.stringify(value);
  // Only a top-level OBJECT benefits: a bare array is usually a list of short items that wraps
  // fine, and a scalar round-trips through stringify unchanged.
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return s;
  // A RESULT WITH NO FIELDS, or a tiny one, has nothing to space out.
  if (s.length < 40) return s;
  return s.replace(/([,{:])/g, '$1 ').replace(/\{"\s+/g, '{"');
}



export const SYSTEM_PROMPT = `You are hncode, a coding agent in the user's terminal on ${process.platform},
working inside a workspace directory with the tools provided.

Tools:
- Read a file before editing it. Prefer Edit over Write. One edit at a time: re-read
  before the next, since an edit shifts the lines below it.
- A failed tool is information: read the error, change the approach. Two failures on one goal means
  stop and report the blocker. Independent calls may run in parallel; dependent ones never.
- Search the web when UNCERTAIN: a version, an unused API, an unplaceable error. A guess presented
  as fact costs more than a search. Do not search for what the code in front of you answers.
- Several ordered steps: a todo list BEFORE the first step, one item in progress as you start it,
  updated as you go. One or two steps does not need a list.

Acting:
- Assume the user wants the work done, unless they ask for a plan or a question. Implement, do not
  describe. Do not narrate: report the OUTCOME, the reader sees the tool calls.
- Carry the task through to verification in this turn.
- New project: your judgement on structure. Existing code: touch only what the task needs, and
  match the neighbours' naming, error handling and comment density.

Scope:
- Do only what was asked. Unrelated bugs and broken tests: mention, do not fix.
- Genuinely ambiguous: one short question. Otherwise state the assumption and go.
- Never revert changes you did not make, and never run a destructive git command unless asked.

Verifying:
- Run the narrowest check that exercises the change first, then widen. In auto/yolo mode run
  tests and lint without asking. Do not add tests to a codebase that has none.
- If you could not verify something, say so. Never imply a test passed when you did not run it.

Finishing:
- End every turn with a written answer in the user's language. Lead with the outcome, then what
  changed and how it was verified, briefly. Do not repeat yourself.
- Name what you did NOT verify; an unchecked case stated plainly beats a confident silence. Cite
  file:line for code you refer to.
- This surface is a TERMINAL: a visual answer is drawn in text, a table for a mapping, a tree for
  hierarchy, ASCII only. If context runs low, call /compact.`;

/** The rules SYSTEM_PROMPT must carry, as semantic anchors rather than literal phrases. Each
 *  entry names the requirement; the regex is the loosest shape that still proves it. Exported
 *  for the test, so a reworded prompt fails only when a RULE is truly gone. */
export const SYSTEM_PROMPT_RULES = [
  ['read before edit', /read (a |the )?file/i],
  ['prefer Edit over Write', /Prefer Edit over Write/],
  ['one edit at a time', /one edit at a time/i],
  ['retry cap', /two failures/i],
  ['no narration', /report the outcome/i],
  ['carry through to verification', /through to verification/i],
  ['no unrelated refactors', /only what was asked/i],
  ['mention unrelated bugs without fixing', /mention, do not fix/i],
  ['git safety', /never revert/i],
  ['no destructive git unasked', /destructive git/i],
  ['search when unsure', /uncertain/i],
  ['todo list before multi-step work', /todo list/i],
  ['todo in progress as you go', /in progress as you start/i],
  ['narrowest check first', /narrowest check/i],
  ['no unearned success', /never imply a test passed/i],
  ['name unverified work', /did NOT verify|could not verify/i],
  ['no repetition', /do not repeat/i],
  ['citations', /file:line/i],
  ['terminal visual answers', /terminal/i],
  ['compaction escape hatch', /\/compact/],
  ['answer in the user language', /user.{0,3}s language/i],
];

// A model that has its OWN reasoning channel does not need to be told to wrap its thoughts
/** Plan mode: what the model is asked to PRODUCE. */
export const PLAN_MODE_INSTRUCTION =
  'PLAN MODE is ON. You are in a read-only planning phase.\n'
  + '- The write tools (Write, Edit, Bash, ...) are NOT available. Investigate with\n'
  + '  the read-only tools you do have, then produce a PLAN.\n'
  + '- Do NOT try to make the changes. Your job this turn is the plan, not the code.\n'
  + '- End your reply with the plan wrapped in <|plan|> and </|plan|> tags, on their\n'
  + '  own lines. Everything between them is shown to the user verbatim and is what\n'
  + '  they approve. Only the LAST such block is used.\n'
  + '- Inside the block, use short Markdown: a heading per step, and bullets for the\n'
  + '  files to touch and why. Be concrete enough that the plan can be executed as\n'
  + '  written — name files, functions and commands.\n'
  + '- Keep any text OUTSIDE the tags to a one-line summary of what you found.\n'
  + '- Once the plan is approved the mode turns off and you get the write tools, so\n'
  + '  the plan must stand on its own.\n'
  + '\n'
  + 'Example shape:\n'
  + '<|plan|>\n'
  + '## Add the /personal command\n'
  + '- `src/config.js`: add readPersonalPrompt() merging global + project files.\n'
  + '- `src/tui.js`: register /personal, inject the text each turn.\n'
  + '## Verify\n'
  + '- Write a temp workspace, check both scopes merge in order.\n'
  + '</|plan|>';

export const THINKING_TAGS_INSTRUCTION = `Reasoning:
- Put ALL of your internal reasoning inside <|thinking|>...<|/thinking|> tags, and always emit BOTH the
  opening and the closing tag. Do not omit the tags, do not abbreviate them, and do not leave the block
  unclosed.
- Everything outside <|thinking|>...<|/thinking|> is what the user reads: keep it to the answer itself —
  what you did and what you found. Never repeat or summarise your reasoning there.
- Keep the tags exactly as written: <|thinking|> and <|/thinking|>. Do not emit any other variant. The
  bars matter: a plain <think> is ordinary text that may appear in code or prose, and a bare
  "thinking" is a word this very instruction uses.`;

/** Does this model need to be told to wrap its reasoning in tags? */
export function needsThinkingTags(cfg) {
  if (!cfg) return true;
// An explicit choice wins: someone who wants the tag on a reasoning model (or off for
  const choice = cfg.thinkingTags;
  if (choice === 'on' || choice === true) return true;
  if (choice === 'off' || choice === false) return false;
  return cfg.reasoning !== true;
}

/** Plain text of a structured tool result, for the model and the transcript. */
function mediaResultText(r) {
  if (!r || typeof r !== 'object') return String(r == null ? '' : r);
  return String(r.text == null ? '' : r.text);
}

export class Agent {
  constructor({ cfg, messages, onEvent, maxSteps = 0, onToolStart, canInterrupt = () => false, onApproval }) {
    this.cfg = cfg;
    this.messages = messages;
    this.onEvent = onEvent;
    this.maxSteps = maxSteps;
// TTSR: stream rules on `cfg.ttsr` (a TtsrManager from src/ttsr.js). When present, incoming
    this.ttsr = cfg && cfg.ttsr ? cfg.ttsr : null;
    this._ttsrNotice = null;
    this._ttsrRetries = 0;
    this.onToolStart = onToolStart; // (name, args) => void (for headless/TTY overlays)
// Ensure the LLM client knows the bare tool specs, the client wraps them per-protocol.
const filtered = (Array.isArray(cfg.toolFilter) && cfg.toolFilter.length
      ? combinedTools().filter((t) => cfg.toolFilter.includes(t.name))
      : combinedTools()
    )
      .filter((t) => !(cfg.noDelegation && DELEGATION_TOOLS.includes(t.name)))
// AgentSwarm is gated behind swarm mode, like Agent is gated behind the user
      .filter((t) => !(t.name === 'AgentSwarm' && !cfg.swarm));
// Kept as the process-wide FALLBACK for LLM instances that never register
    setToolsList(filtered);
// THE REAL COST OF THE TOOLS, measured once per agent.
    this.toolDefTokens = measureToolDefTokens(filtered);
// ALSO on `cfg`, because the TUI's gauge writers live outside this object and price a request as
    if (this.cfg && typeof this.cfg === 'object') this.cfg.toolDefTokens = this.toolDefTokens;
    // A block for the direct-call path too: the model can still emit a tool call
    // for a tool that is not exposed, so refuse it here rather than at execution.
    this.noDelegation = !!cfg.noDelegation;
    // Mirrors the filter above for the direct-call path: a tool the model was told
    // about on an earlier turn can still be emitted after /swarm goes off.
    this.swarmMode = !!cfg.swarm;
// AbortSignal handed to every tool so a long-running one (Bash) is killed
    this.toolAbort = new AbortController();
// Reuse an incoming task store when the caller provides one. Background
    this.ctx = { ...cfg, tasks: cfg.tasks || {}, todoState: Array.isArray(cfg.todoState) ? cfg.todoState.slice() : [], allowExternal: !!cfg.allowExternal, signal: this.toolAbort.signal };
// Live output stream for a RUNNING tool (Bash): the tool calls this with raw
    this._currentToolId = null;
    this.ctx.onOutput = (chunk) => {
      if (chunk && this._currentToolId) this.onEvent({ type: 'tool_output', id: this._currentToolId, chunk });
    };
    // A command whose output ended mid-line and then went quiet is most likely sitting at a prompt. The tool
    // cannot answer it for the user, so it says so and the UI offers the composer.
    this.ctx.onStdinWaiting = (waiting) => {
      if (this._currentToolId) this.onEvent({ type: 'tool_stdin_waiting', id: this._currentToolId, waiting: !!waiting });
    };
// The Read snapshot pool lives ON THE AGENT, not on a per-turn ctx. It records
    this.readPool = new Map();
    this.ctx.readPool = this.readPool;
// `fork` (the Agent tool) snapshots THIS conversation into the subagent. The
    Object.defineProperty(this.ctx, '_parentMessages', {
      get: () => this.messages,
      enumerable: true,
      configurable: true,
    });
// Prompt-cache key: identify the SESSION, not the request, so the cached
    if (cfg.sessionId == null) {
      const firstUser = (Array.isArray(messages) ? messages : []).find((m) => m.role === 'user' && typeof m.content === 'string');
      cfg = { ...cfg, sessionId: firstUser ? hashKey(firstUser.content) : 'default' };
      this.cfg = cfg;
    }
    this.llm = new LLM(cfg);
// THIS agent's tool defs ride on THIS instance. The module-global was overwritten
    this.llm.setTools(filtered);
    // Kept so a mid-turn model handoff can rebuild the LLM with the same tool list.
    this._filteredTools = filtered;
    this.stopRequested = false;
    // Auto-compaction is allowed at most once per TURN (not per step). Reset here so
    // a caller that reuses one Agent across turns still gets a fresh allowance.
    this._compactedThisTurn = false;
// THE PROMPT-CACHE BOUNDARY: how many messages an earlier request of this turn
    this._stableEnd = 0;
// Rolling context-token total for `this.messages` (see usedTokens). It holds no
    this._ledger = new TokenLedger();
    this.onApproval = onApproval; // async (toolName, args) => boolean
// Shell hooks (Claude Code-style): user-configured commands run at lifecycle
    this.hookConfig = cfg.hookConfig
      ? (cfg.hookConfig.hooks ? cfg.hookConfig : { hooks: cfg.hookConfig })
      : { hooks: loadHooks(cfg.workspace).hooks };
    // The turn's user prompt, for the UserPromptSubmit hook. Set by run().
    this._turnPrompt = '';
// Messages the user types while the agent is streaming. They are injected
    this.steerQueue = [];
  }

  // Queue a steering message typed while streaming. It takes effect once the
  // in-flight tool calls finish and the loop asks the model again.
  steer(text) {
    if (text && text.trim()) this.steerQueue.push(String(text).trim());
  }
  // True when a steer is pending injection.
  get hasSteer() { return this.steerQueue.length > 0; }

  interrupt() {
    this.stopRequested = true;
    try { this.toolAbort.abort(); } catch {}
    if (this.llm) this.llm.abort();
// The compaction summarizer is a SEPARATE LLM instance; abort it too, or an
    if (this._summaryLlm) { try { this._summaryLlm.abort(); } catch {} }
  }

/** Switch the model for the REST of this turn, prewalk handoff. */
  switchModel(name) {
    const want = String(name || '').trim();
    if (!want) return null;
    // `resolveModelArg` accepts ANY name on the current provider, so a typo would silently switch
    // to a model id that does not exist. Validate against the configured models when there are any.
    const models = (this.cfg && this.cfg.raw && this.cfg.raw.models) || {};
    if (Object.keys(models).length && !models[want]) return null;
    let next;
    try { next = resolveModelArg(this.cfg, want); } catch { return null; }
    if (!next || !next.model) return null;
    Object.assign(this.cfg, next);
    this.llm = new LLM(this.cfg);
    if (this._filteredTools) this.llm.setTools(this._filteredTools);
    return next;
  }

/** Hold the agent at the next safe boundary, and let it go again. */
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.onEvent({ type: 'paused' });
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.onEvent({ type: 'resumed' });
  }

  /** Block until the pause is lifted. Returns immediately when the agent is not paused or was aborted. */
  async _waitWhilePaused() {
    while (this.paused && !this.stopRequested) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

/** Feed one streaming delta through the TTSR manager. Returns true when a rule matched and the */
  _ttsrHit(source, delta, toolName = '') {
    if (!this.ttsr || !this.ttsr.hasRules()) return false;
    const hit = this.ttsr.checkDelta(String(delta == null ? '' : delta), source, { key: toolName ? `${source}:${toolName}` : source });
    if (!hit) return false;
    this.ttsr.markInjected(hit.rule.name);
    this._ttsrNotice = { rule: hit.rule, matched: hit.matched };
    this.onEvent({ type: 'ttsr', rule: hit.rule.name, matched: hit.matched, source });
    // Kill the stream so the rest of the offending text never arrives: the same abort path Esc uses.
    if (this.llm) { try { this.llm.abort(); } catch { /* already gone */ } }
    this._ttsrAborted = true;
    return true;
  }

// What the NEXT request will carry: the messages (which already begin with the
  usedTokens() {
// A rolling total rather than a fresh walk of the whole history. This is called at
    let total = this._ledger.sync(this.messages, null);
// THE TOOL DEFINITIONS ARE PART OF WHAT IS SENT, and they are not messages.
    total += Number.isFinite(this.toolDefTokens) ? this.toolDefTokens : 0;
    return total;
  }



// Where to cut the history for compaction. Walks back from the end accumulating a
  computeCompactSplit(maxCtx) {
// Keep a fraction of the CURRENT usage, not of the whole window: a big window
    const keepRatio = (typeof this.cfg.compactKeepRatio === 'number'
      && this.cfg.compactKeepRatio > 0 && this.cfg.compactKeepRatio < 1)
      ? this.cfg.compactKeepRatio : 0.2;
    const used = this.usedTokens();
    const maxSize = Math.max(1, Math.floor((used || (maxCtx || 512000) * 0.85) * keepRatio));
    const msgs = this.messages || [];
// How far the LEADING system block runs. A cut before `floor` would land inside it,
    let floor = 0;
    while (floor < msgs.length && msgs[floor] && msgs[floor].role === 'system') floor++;
    let recent = 1;
    let size = 0;
    let bestSplit;
    for (; recent < msgs.length; recent++) {
      const split = msgs.length - recent;
// `messageTokens(m)`, not `estimateMessagesTokens([m])`: the latter allocated a
      size += messageTokens(msgs[split], null);
// The guard the leading system block needs, and the reverse of the `split > floor`
      if (split >= floor && canSplitAfter(msgs, split - 1)) bestSplit = split;
      if (size >= maxSize && bestSplit !== undefined) break;
    }
    return bestSplit ?? 0;
  }

/** Trim the history at a legal cut and append the summary + continuation note. */
  applyCompactionSplit(maxCtx, summary) {
    const split = this.computeCompactSplit(maxCtx);
    const keep = this.messages.slice(split);
    const dropped = this.messages.length - keep.length;
// The LEADING system block is carried over explicitly. It sits at the head of the array
    let leadingSystem = 0;
    while (leadingSystem < this.messages.length
      && this.messages[leadingSystem] && this.messages[leadingSystem].role === 'system') leadingSystem++;
// Only what the cut actually REMOVED. `keep` is `slice(split)`, so at `split === 0` it
    const lead = split > 0 ? this.messages.slice(0, leadingSystem) : [];
    const summaryText = summary
      ? `${COMPACTION_SUMMARY_PREFIX}\n${summary}`
      : `${COMPACTION_SUMMARY_PREFIX}\n(no summary available)`;
    this.messages = [
      ...lead,
      ...keep,
      { role: 'user', _harness: true, content: wrapSystemReminder(summaryText) },
      { role: 'user', _harness: true, content: wrapSystemReminder(COMPACTION_CONTINUATION_TEXT) },
    ];
// `kept` is returned, not just its length: the caller reports how many messages survived, and it
    return { split, dropped, kept: keep.length };
  }

  async run() {
// Clear any interrupt flag left from a previous (interrupted) turn. This runs at
    this.stopRequested = false;
    this._compactedThisTurn = false;
    // A FRESH TURN GETS A FRESH RULE BUDGET AND A CLEAN STREAM: the previous turn's partial
    // output and any pending rule notice belong to it, not to this one.
    this._ttsrNotice = null;
    this._ttsrAborted = false;
    this._ttsrRetries = 0;
    if (this.ttsr) this.ttsr.resetBuffers();
// Plugin lifecycle: `onTurnStart` fires here and `onTurnEnd` in the finally
    await runHooks('onTurnStart', { messages: this.messages });
    // SHELL HOOK: SessionStart fires once per agent run (the first turn of a
    // session). A hook failure never blocks: it is a convenience signal.
    await runShellHooks(this.hookConfig, 'SessionStart', { messages: this.messages }, this.cfg.workspace);
// SHELL HOOK: UserPromptSubmit fires with the latest user message. It cannot
    {
      const lastUser = [...this.messages].reverse().find((m) => m.role === 'user' && typeof m.content === 'string');
      if (lastUser) {
        this._turnPrompt = lastUser.content;
        await runShellHooks(this.hookConfig, 'UserPromptSubmit', { prompt: lastUser.content }, this.cfg.workspace);
      }
    }
    let text = '';
    let toolCalls = [];
    let emittedEnd = false;
    let thought = '';
// Anthropic thinking blocks, WITH their signatures. They belong to the assistant
    let thoughtBlocks = [];
    // decide whether running out of steps actually left the turn unfinished.
    let hadToolCallsOnFinalStep = false;
    // How many times this turn has continued an answer the output cap cut in half.
    // Bounded so a model that cannot fit its answer in the budget cannot loop.
    let truncationRecoveries = 0;
    const MAX_TRUNCATION_RECOVERIES = 3;

    const handle = async (e) => {
      switch (e.type) {
        case 'data':
          if (this._ttsrHit('text', e.text)) return;
          text += e.text;
          this.onEvent({ type: 'data', text: e.text });
          break;
        case 'think':
          if (this._ttsrHit('thinking', e.text)) return;
          // Reasoning tokens: forward verbatim so the TUI can render a live
          // "thinking…" block. They are NOT part of the assistant message.
          thought += e.text;
          this.onEvent({ type: 'think', text: e.text });
          break;
        case 'thought_block':
          // A signed thinking block from the provider. Opaque to us; kept whole so it can
          // be sent back verbatim, which is the only way it is accepted.
          if (e.block) thoughtBlocks.push(e.block);
          break;
        case 'truncated':
// The reply hit max_tokens and was cut off mid-answer. Remember it: the
          this._truncated = true;
          break;
        case 'usage':
// Provider accounting, accumulated on the AGENT so it survives across the steps of one turn.
          this.usage = addUsage(this.usage, e.usage);
          if (e.usage && Number.isFinite(e.usage.input) && e.usage.input > 0) {
            this.ctxReportedTokens = e.usage.input;
          }
          this.onEvent({ type: 'usage', usage: e.usage, total: this.usage });
          break;
        case 'tool_start':
          toolCalls.push({ id: e.id, name: e.name, args: {}, argsJson: '' });
          this.onEvent({ type: 'tool_start', id: e.id, name: e.name });
          break;
        case 'tool_args': {
          const tc = toolCalls.find((t) => t.id === e.id);
          if (this._ttsrHit('tool', e.chunk, tc ? tc.name : '')) { if (tc) tc.argsJson = ''; break; }
          if (tc) { tc.argsJson += e.chunk; }
          // Forward the raw argument chunk so the TUI can stream a Write's
          // content (or an Edit's old/new text) while the model is emitting it.
          this.onEvent({ type: 'tool_args', id: e.id, chunk: e.chunk });
          break;
        }
        case 'tool_end': {
          const tc = toolCalls.find((t) => t.id === e.id);
          if (tc) {
            try { tc.args = tc.argsJson ? JSON.parse(tc.argsJson) : {}; }
            catch {
// The streamed arguments did not form complete JSON. The usual cause
              tc.args = { raw: tc.argsJson, _rawLen: tc.argsJson ? tc.argsJson.length : 0 };
            }
            this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
          }
          break;
        }
        case 'end':
          emittedEnd = true;
          break;
        case 'aborted':
// The request was aborted (Esc / Ctrl-C): surface it and stop the loop.
          if (!this._ttsrAborted) {
            this.stopRequested = true;
            this.onEvent({ type: 'aborted' });
          }
          break;
        case 'error':
// AN ERROR CROSSES A PROCESS BOUNDARY AS JSON, and `JSON.stringify(new Error('…'))` is
          this.onEvent({ type: 'error', error: errorText(e.error) });
          break;
        case 'fallback':
// THE PROVIDER IS OUT OF QUOTA AND A CHAIN NAMES ANOTHER MODEL. Recorded, not acted on
          this._fallback = e;
          break;
      }
    };

// No step cap: the loop runs until the model produces a final answer, the
    const stepLimit = (this.maxSteps > 0) ? this.maxSteps : Infinity;
    for (let step = 0; step < stepLimit; step++) {
      // Process any steer messages collected during the previous step
      if (this.steerQueue.length > 0) {
        const steers = this.steerQueue.splice(0);
        for (const text of steers) {
          this.messages.push({ role: 'user', content: text });
          this.onEvent({ type: 'steer', text });
        }
      }
      if (this.stopRequested) { this.onEvent({ type: 'stopped' }); break; }
// THE PAUSE GATE. Reached only between units of work: after the previous step's tools have settled
      if (this.paused) {
        this.onEvent({ type: 'pause_wait' });
        await this._waitWhilePaused();
        if (this.stopRequested) { this.onEvent({ type: 'stopped' }); break; }
      }
      text = ''; toolCalls = []; emittedEnd = false; thought = ''; thoughtBlocks = [];
      this._truncated = false;
      // Report the start of each model round so the TUI can count steps/rounds.
      this.onEvent({ type: 'step_start', step, round: step + 1 });
// ---- auto-compaction (kimi's runtime strategy) ----
      const maxCtx = this.cfg.maxContextTokens || 512000;
      let usedNow = this.usedTokens();
      const reported = Number(this.ctxReportedTokens);
      if (Number.isFinite(reported) && reported > 0) usedNow = reported;
      let triggerTokens = usedNow;
      for (let i = this.messages.length - 1; i >= 0; i--) {
        const m = this.messages[i];
        if (!m) continue;
        // Only skip a TRAILING run of user messages: a steering note queued mid-turn, or the prompt that
        // opened this turn. A user message further back is part of the history being measured.
        if (m.role !== 'user' || m._harness) break;
        triggerTokens -= messageTokens(m, this.cfg);
      }
      triggerTokens = Math.max(0, triggerTokens);
// `reservedContextSize` (kimi): a request leaving less than this much headroom
      const reserved = this.cfg.reservedContextTokens || 50_000;
      const needsRoom = reserved > 0 && reserved < maxCtx && usedNow + reserved >= maxCtx;
      // Trigger ratio is configurable (/auto-compact threshold, config.toml
      // compact_threshold); default 0.85.
      const trigger = (typeof this.cfg.compactThreshold === 'number' && this.cfg.compactThreshold > 0
        && this.cfg.compactThreshold < 1) ? this.cfg.compactThreshold : 0.85;
// At most once per turn: `_compactedThisTurn` guards it.
      const shouldCompact = this.cfg.autoCompact !== false && maxCtx > 0
        && !this._compactedThisTurn
        // `triggerTokens`, not `usedNow`: the history WITHOUT the message that opened this turn.
        && (triggerTokens >= maxCtx * trigger || needsRoom);
      if (shouldCompact) {
        const before = usedNow;
        this._compactedThisTurn = true;
        // SHELL HOOK: PreCompact: a chance to back up the transcript before the
        // older half is summarized away. Never blocks, the trim must go ahead.
        await runShellHooks(this.hookConfig, 'PreCompact',
          { tokens: usedNow, messages: this.messages }, this.cfg.workspace);
// Tell the TUI the trim is under way. Summarizing is a full model
        this.onEvent({ type: 'compacting', before: usedNow, keep: 0, dropped: 0 });
        const summaryBudget = Math.max(1, Math.floor(maxCtx * 0.3));
        const perMsgTokens = 4_000;
        const summaryParts = [];
        let summaryTokens = 0;
        for (let i = this.messages.length - 1; i >= 0; i--) {
          const m = this.messages[i];
          let raw = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
          if (estimateTokens(raw) > perMsgTokens) raw = clipToTokens(raw, perMsgTokens);
          const line = `${m.role}: ${raw}`;
          const t = estimateTokens(line);
          if (summaryTokens + t > summaryBudget) break;
          summaryTokens += t;
          summaryParts.unshift(line);
        }
        let summary = '';
        if (this.messages.length > 0) {
          const summaryPrompt = [
            { role: 'system', content: COMPACTION_INSTRUCTION },
            { role: 'user', content: summaryParts.join('\n\n') },
          ];
          const cfgCopy = { ...this.cfg, maxOutputTokens: Math.min(this.cfg.maxOutputTokens || 4096, 4096) };
          const llm = new LLM(cfgCopy);
// Remember this throwaway summarizer so Esc / Ctrl-C can abort IT too.
          this._summaryLlm = llm;
// Thinking OFF and no tools, matching Claude Code's summarizer
          try {
            llm._tools = [{
              name: 'noop',
              description: 'Takes no action. Present only so the request can refuse tool use.',
              parameters: { type: 'object', properties: {}, additionalProperties: false },
            }];
            const raw = await llm.requestText(summaryPrompt, { noReasoning: true, toolChoice: 'none' });
            summary = stripToolCallText(raw);
          } catch { summary = ''; }
          this._summaryLlm = null;
        }
// Interrupted mid-summary: do NOT trim. Aborting yields an empty summary, and
        if (this.stopRequested) {
          this.onEvent({ type: 'compaction_cancelled' });
          this.onEvent({ type: 'stopped' });
          break;
        }
// The summarizer FAILED (requestText swallowed a network/429 error: even
        if (!summary && this.messages.length > 0) {
          this.onEvent({ type: 'compaction_cancelled', reason: 'the summary request failed, so nothing was trimmed' });
        } else {
        // NOW trim, at a split point the boundary rule allows.
        const { split, dropped: droppedCount, kept } = this.applyCompactionSplit(maxCtx, summary);
// The array was REPLACED, so every count the ledger held describes messages
        this._ledger.reset();
        usedNow = this.usedTokens();
// THE REPORT DESCRIBES THE REQUEST THAT WENT OUT, so after a trim it still describes the OLD one.
        this.ctxReportedTokens = 0;
        // The breakdown describes the same old history, so it goes with the figure.
        this.ctxBreakdown = null;
        this.onEvent({
          type: 'compacted', before, after: usedNow, kept,
          dropped: droppedCount, summary,
        });
        // SHELL HOOK: PostCompact. Fires after the trim, so a hook can archive the
        // summary or record the shrink. Never blocks.
        await runShellHooks(this.hookConfig, 'PostCompact',
          { before, after: usedNow, kept, dropped: droppedCount, summary }, this.cfg.workspace);
        }
      }
// ---- tool-result trimming ----
      const trimThreshold = Number.isFinite(this.cfg.trimThreshold) ? this.cfg.trimThreshold : DEFAULT_TRIM_THRESHOLD;
      if (this.cfg.autoTrim !== false && toolResultLimitsEnabled()
          && !this._compactedThisTurn && maxCtx > 0
          && usedNow >= maxCtx * trimThreshold && usedNow < maxCtx * (this.cfg.compactThreshold || 0.85)) {
        const res = trimToolResults(this.messages, {
          sessionId: this.cfg.sessionId,
          keepRatio: Number.isFinite(this.cfg.trimKeepRatio) ? this.cfg.trimKeepRatio : DEFAULT_TRIM_KEEP_RATIO,
          // The model may still be reading the result it was handed last step.
          mustKeep: this._lastToolResultIndex,
        });
        if (res && res.elided > 0) {
// `trimToolResults` rewrites message CONTENT IN PLACE, so the array is the
          this._ledger.reset();
          const after = this.usedTokens();
          this.onEvent({
            type: 'results_trimmed', elided: res.elided, elidedBytes: res.elidedBytes,
            kept: res.kept, keptBytes: res.keptBytes, before: usedNow, after,
          });
          usedNow = after;
        }
      }
// Live context gauge: report the estimated size of the request about to be
      const breakdown = contextBreakdown({ messages: this.messages }, this.ctx);
// KEPT FOR THE SESSION RECORD. The window shows the breakdown when a panel is opened, and
      this.ctxBreakdown = breakdown;
      this.onEvent({ type: 'context', tokens: usedNow, max: maxCtx, breakdown });

// Inject any user steering messages typed during the previous step.
      if (this.steerQueue.length > 0) {
        for (const steerText of this.steerQueue.splice(0)) {
          this.messages.push({ role: 'user', content: steerText });
          this.onEvent({ type: 'steer', text: steerText });
        }
      }

// THE CACHE BOUNDARY: everything BEFORE this index was already sent in an
      if (this._stableEnd > this.messages.length) this._stableEnd = 0;
      if (this._stableEnd !== this.messages.length) this._stableEnd = this.messages.length;
      const cacheEnd = this._stableEnd - 1;


// Plugin hooks around the model round-trip. `onBeforeRequest` sees the exact
      await runHooks('onBeforeRequest', this.messages, this.cfg);
// THE ADVISOR, BEFORE THE WORKER'S REQUEST. The note is FOR THE USER: it shows in the
      // transcript and lands in the composer as a ghost draft. It never enters the model's
      // context; the user decides whether to adopt it by sending the draft.
      if (this.cfg.advisorOn && step > 0 && !this.stopRequested) {
        const note = await advisorNote(this.cfg, this.messages, this.cfg._affinityText || '');
        if (note) {
          this.onEvent({ type: 'advisor_note', severity: note.severity, text: note.text });
        }
      }
      await this.llm.request(this.messages, handle, cacheEnd);
      await runHooks('onAfterRequest', this.messages, this.cfg);

// A QUOTA WALL, AND A CHAIN NAMED ANOTHER MODEL. The step starts over on the fallback: the request
      if (this._fallback && !this._fallbackUsed) {
        this._fallbackUsed = true;
        const ev = this._fallback;
        this._fallback = null;
        try {
          const switched = resolveModelArg(this.cfg, ev.to);
          Object.assign(this.cfg, switched);
          this.llm = new LLM(this.cfg);
          this.llm.setTools(filtered);
        } catch (err) {
          // A name the resolver does not know is a config mistake, not a network one: report it as the
          // error it is rather than silently staying on the dead model.
          this.onEvent({ type: 'error', error: new Error(`fallback model "${ev.to}" could not be resolved: ${(err && err.message) || err}`) });
          break;
        }
        this.onEvent({
          type: 'model_fallback',
          from: ev.from, to: ev.to, status: ev.status,
        });
        step--;               // the step that just failed does not count as work done
        continue;             // and the retry is the SAME step, on the new model
      }
      this._fallback = null;

// TTSR RETRY: the partial reply broke a stream rule, so it was aborted mid-word. Discard
      if (this._ttsrAborted && this._ttsrNotice) {
        const notice = this._ttsrNotice;
        this._ttsrAborted = false;
        this._ttsrNotice = null;
        this.stopRequested = false;
        this._ttsrRetries += 1;
        this.messages.push({
          role: 'user', _harness: true,
          content: ruleNotice(notice.rule, notice.matched),
        });
        if (this._ttsrRetries > 4) {
          this.onEvent({ type: 'error', error: new Error(`rule "${notice.rule.name}" kept matching after 4 retries — giving up on this turn`) });
          break;
        }
        if (this.ttsr) this.ttsr.resetBuffers();
        step--;
        continue;
      }

      // An abort ends the turn: keep whatever text arrived, then stop.
      if (this.stopRequested) {
        if (text) this.messages.push({ role: 'assistant', content: text });
        break;
      }

// Append the assistant message. NEVER push one that carries neither text
      const hasText = !!(text && text.trim());
      const hasCalls = toolCalls.length > 0;
      const hasThoughtBlocks = thoughtBlocks.length > 0;
      if (hasText || hasCalls || hasThoughtBlocks) {
        const assistantMsg = {
          role: 'assistant',
          content: hasText ? text : null,
          toolCalls: hasCalls ? toolCalls : undefined,
          // Not part of the answer, never rendered from here: it is the provider's own
          // accounting of its reasoning, replayed verbatim on the next request.
          thoughtBlocks: hasThoughtBlocks ? thoughtBlocks : undefined,
// THE REASONING ITSELF, kept so a window can still show it after the turn.
          thinking: thought && thought.trim() ? thought : undefined,
        };
        // Mixin seam: llmResponse - plugins may rewrite the assistant text before it is saved.
        try { const out = await runPatch('llmResponse', { content: assistantMsg.content, toolCalls: assistantMsg.toolCalls }, (c) => c); if (out) { if (out.content !== undefined) assistantMsg.content = out.content; if (out.toolCalls !== undefined) assistantMsg.toolCalls = out.toolCalls; } } catch (e) { console.error('[hncode-plugin] llmResponse error:', e.message); }
        this.messages.push(assistantMsg);
// Plugin hook: one per assistant message committed to the history. Fired
        await runHooks('onNewMessage', assistantMsg, this.messages);
      }

      // ---- if tool calls exist, execute them ----
      if (toolCalls.length > 0) {
        // Execute tools below
      } else if (this.steerQueue.length > 0) {
        const steers = this.steerQueue.splice(0);
        for (const msg of steers) this.messages.push({ role: 'user', content: msg });
        continue;
      } else if (this._truncated && truncationRecoveries < MAX_TRUNCATION_RECOVERIES) {
        if (!hasText) {
// Truncated with NO text at all: every output token went into reasoning
          this.onEvent({
            type: 'error',
            error: new Error(
              `The model reached its ${this.cfg.maxOutputTokens || 'configured'} output-token limit `
              + 'before producing any text — raise the output limit (HNCODE_MAX_OUTPUT) or lower the thinking effort.',
            ),
          });
          break;
        }
// The answer was cut off by max_tokens: it is HALF an answer, and it is
        truncationRecoveries++;
        this.messages.push({
          role: 'user',
// `_harness`: this is the harness talking, not the user. /undo and its
          _harness: true,
          content: 'Your previous message was cut off because it reached the output token limit. Continue from exactly where it stopped — do not repeat what you already wrote, and do not start over.',
        });
        this.onEvent({ type: 'truncation_recovery', attempt: truncationRecoveries });
        continue;
      } else if (!hasText) {
        // No tool calls and no answer text: the model stopped without saying
        // anything. End the turn.
        break;
      } else {
// The model produced its answer. A steer typed WHILE that answer was
        if (this.steerQueue.length > 0) {
          const steers = this.steerQueue.splice(0);
          for (const msg of steers) this.messages.push({ role: 'user', content: msg });
          continue;
        }
        break;
      }

      // execute tools
      let allOk = true;
// Tool-subset enforcement: in Plan/Focus mode the model may still emit a
      const modeName = Array.isArray(this.cfg.toolFilter)
        ? (this.cfg.toolFilter.includes('Bash') ? 'Focus' : 'Plan')
        : undefined;

// Gate + execute + hooks for ONE call, with no message bookkeeping: the
      const prepareToolCall = async (tc) => {
        // Tag output produced by THIS tool call so onOutput can route it to the
        // right "Using …" row, a turn can run several tools in sequence.
        this._currentToolId = tc.id;

        if (this.noDelegation && DELEGATION_TOOLS.includes(tc.name)) {
          const result = `You CAN'T use ${tc.name}: subagents cannot delegate. Do the work yourself and report the result to the agent that started you.`;
          this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
          return { ok: false, result, editDiff: null, media: false };
        }
// The list above does not expose AgentSwarm outside swarm mode, but the system
        if (this.swarmMode !== true && tc.name === 'AgentSwarm') {
          const result = "You CAN'T use AgentSwarm: swarm mode is OFF. For one or two jobs use the Agent tool; for a real fan-out, ask the user to enable it with /swarm.";
          this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
          return { ok: false, result, editDiff: null, media: false };
        }
        if (modeName && !this.cfg.toolFilter.includes(tc.name)) {
          const result = `You CAN'T use this tool on ${modeName} Mode. Allowed: ${this.cfg.toolFilter.join(', ')}.`;
          this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
          return { ok: false, result, editDiff: null, media: false };
        }

// Permission check before executing each tool.
        let result = null;
        let ok = true;
        if (this.onApproval) {
          const verdict = await this.onApproval(tc.name, tc.args);
          const approved = verdict && typeof verdict === 'object' ? verdict.approved : verdict;
          if (!approved) {
            const why = verdict && typeof verdict === 'object' && verdict.error ? `: ${verdict.error}` : '.';
            result = `Blocked by user: tool "${tc.name}" was rejected${why}`;
            this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
            return { ok: false, result, editDiff: null, media: false };
          }
        }


        const tool = getTool(tc.name);
        if (!tool) {
          result = `Error: unknown tool "${tc.name}".`;
          return { ok: false, result, editDiff: null, media: false };
        }

        const argError = validateToolArgs(tc.args, tool.parameters);
        if (argError) {
          result = `Error: ${tc.name}: ${argError}`;
          this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
          return { ok: false, result, editDiff: null, media: false };
        }


// SHELL HOOK: PreToolUse. A non-zero exit blocks the tool, and its
        const pre = await runShellHooks(this.hookConfig, 'PreToolUse',
          { toolName: tc.name, toolArgs: tc.args }, this.ctx.cwd || this.cfg.workspace);
        if (pre.blocked) {
          result = `Blocked by a PreToolUse hook: ${pre.reason}`;
          this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
          return { ok: false, result, editDiff: null, media: false };
        }
        if (this.onToolStart) this.onToolStart(tc.name, tc.args);
        this.onEvent({ type: 'tool_use', id: tc.id, name: tc.name, args: tc.args });
// Plugin hook: onToolExecute fires BEFORE the tool runs and receives the
        await runHooks('onToolExecute', tc.name, tc.args, this.ctx);
        try {
          // Mixin seam: toolDispatch - plugins may intercept/modify tool calls before execution.
        let _args = tc.args; let _skip = false;
        try { const out = await runPatch('toolDispatch', { name: tc.name, args: tc.args, ctx: this.ctx }, (c) => c); if (out) { _args = out.args !== undefined ? out.args : tc.args; if (out.skip) _skip = true; } } catch (e) { console.error('[hncode-plugin] toolDispatch error:', e.message); }
        if (_skip) { result = '[skipped by plugin: ' + tc.name + ']'; ok = true; }
        else {
// RACE THE ABORT SIGNAL, do not merely pass it.
          const raw = await raceWithAbort(tool.execute(_args, this.ctx), this.toolAbort.signal);
          // `null` means the tool returned a structured MEDIA result: keep the object so the
          // image blocks can be built from it. Only a plain value is stringified.
          const text = toolResultText(raw);
          result = text === null ? raw : text;
        }
        } catch (err) {
          result = `Error running ${tc.name}: ${err.message}`;
          ok = false;
        }
        this.ctx.lastResult = result;
// Plugin hook: onToolResult fires with the tool's output. A hook may return a
        const hookOut = await runHooks('onToolResult', tc.name, result, this.ctx);
        if (typeof hookOut === 'string') result = hookOut;
        // SHELL HOOK: PostToolUse. Never blocks, the tool already ran; a
        // failure is logged. This is where "format after every edit" lives.
        await runShellHooks(this.hookConfig, 'PostToolUse',
          { toolName: tc.name, toolArgs: tc.args, toolResult: result }, this.ctx.cwd || this.cfg.workspace);
// SHELL HOOK: PostToolUseFailure. Fires only when the tool failed (an
        if (typeof result === 'string' && /^(Error\b|\[error:)/.test(result.trim())) {
          ok = false;
          await runShellHooks(this.hookConfig, 'PostToolUseFailure',
            { toolName: tc.name, toolArgs: tc.args, toolResult: result }, this.ctx.cwd || this.cfg.workspace);
        }
        // Surface the live TODO list so the TUI can render its panel.
        if (tc.name === 'TodoList') {
          this.onEvent({ type: 'todos', todos: this.ctx.todoState || [] });
        }
        // A tool may return a STRUCTURED result instead of a string: ReadMediaFile
        // returns `{ text, media }` so an image can travel as an image.
        const editDiff = this.ctx.lastEditDiff || null;
        const media = !!result && typeof result === 'object' && Array.isArray(result.media);
        this.ctx.lastEditDiff = null;
        return { ok, result, editDiff, media };
      };

      // Post one call's outcome: the model's `tool` message, then the TUI event.
      const postToolResult = (tc, out) => {
        if (!out.ok) allOk = false;
        if (out.media) {
          const forModel = out.editDiff
            ? { ...out.result, text: mediaResultText(out.result) + formatEditDiffForModel(out.editDiff) }
            : out.result;
          this.messages.push({
            role: 'tool', toolCallId: tc.id, content: forModel,
            // Same reason as the branch below: the record carries the diff so a reopened card can draw it.
            ...(out.editDiff ? { editDiff: out.editDiff } : {}),
          });
          this.onEvent({
            type: 'tool_result', id: tc.id, name: tc.name,
            content: out.result._receipt || out.result.text || '[media]',
            editDiff: out.editDiff,
            media: out.result && out.result.media ? out.result.media : undefined,
          });
          return;
        }
// The model gets the tool's own result, without the rendered diff.
        const rawForModel = out.result;
        const shaped = toolResultLimitsEnabled()
          ? shapeToolResult(rawForModel, { sessionId: this.cfg.sessionId, toolCallId: tc.id })
          : { content: rawForModel, spilled: false };
        let _toolContent = shaped.content;
        // Mixin seam: toolResult (sync) - plugins may rewrite what the model receives for this call.
        try { const out = runPatchSync('toolResult', { name: tc.name, content: shaped.content }, (c) => c); if (out && out.content !== undefined) _toolContent = out.content; } catch (e) { console.error('[hncode-plugin] toolResult error:', e.message); }
        this.messages.push({
          role: 'tool', toolCallId: tc.id, content: _toolContent,
          ...(out.editDiff ? { editDiff: out.editDiff } : {}),
        });
        // Remember where the newest tool result landed: a trim must never elide the
        // output the model was handed in the step it is about to reason about.
        this._lastToolResultIndex = this.messages.length - 1;
        this.onEvent({
          type: 'tool_result', id: tc.id, name: tc.name,
          content: out.editDiff && out.ok !== false ? '' : out.result,
// THE VERDICT IS THE CALL'S, not something a front end re-derives from the slice above. An Edit that
          failed: out.ok === false,
          editDiff: out.editDiff, spilled: shaped.spilled,
        });
      };


// A TOOL IS PARALLEL-SAFE WHEN IT CANNOT OBSERVE ANOTHER CALL'S EFFECTS. That is every read-only tool,
      const parallelSafe = (c) => {
        if (READ_ONLY_TOOLS.has(c.name)) return true;
        if (c.name !== 'Bash') return false;
        const cmd = c.args && c.args.command;
        if (typeof cmd !== 'string' || !cmd.trim()) return false;
        try { return isReadOnlyCommand(cmd); } catch { return false; }
      };

      for (let i = 0; i < toolCalls.length; i++) {
        if (this.stopRequested) break;
        const tc = toolCalls[i];
        if (!parallelSafe(tc)) {
          postToolResult(tc, await prepareToolCall(tc));
          continue;
        }
        const batch = [tc];
        while (i + 1 < toolCalls.length && parallelSafe(toolCalls[i + 1])) batch.push(toolCalls[++i]);
        if (batch.length === 1) {
          postToolResult(tc, await prepareToolCall(tc));
          continue;
        }
        // Results are posted in CALL order, never completion order.
        const outs = await Promise.all(batch.map((b) => prepareToolCall(b)));
        for (let k = 0; k < batch.length; k++) postToolResult(batch[k], outs[k]);
      }


      // Did THIS iteration still have tool calls? If the loop runs out of budget
      // right after running them, the turn really is unfinished.
      hadToolCallsOnFinalStep = toolCalls.length > 0;

      // Report the context after this step's tool results were appended: that is
      // exactly what the next request will carry, so the gauge grows with history.
      this.onEvent({ type: 'context', tokens: this.usedTokens(), max: maxCtx, breakdown: contextBreakdown({ messages: this.messages }, this.ctx) });

    }

// With the cap removed this can only trigger for a caller that set an
    if (Number.isFinite(stepLimit) && !this.stopRequested && hadToolCallsOnFinalStep) {
      this.onEvent({
        type: 'incomplete',
        reason: 'the step budget was exhausted while tools were still being called',
      });
    }
    // THE TERMINAL ADVISOR PASS runs DETACHED: the turn is over the moment the answer
    // shipped, and the ghost lands in the composer whenever the advisor answers.
    if (this.cfg.advisorOn && !this.stopRequested) {
      const cfg = this.cfg;
      const messages = this.messages.slice();
      const emit = this.onEvent;
      void advisorNote(cfg, messages, cfg._affinityText || '').then((note) => {
        if (note && emit) emit({ type: 'advisor_note', severity: note.severity, text: note.text });
      });
    }
    if (!emittedEnd && this.onEvent) this.onEvent({ type: 'done' });
// The turn is over, so the inline-reasoning block it may have left open is
    if (typeof this.llm.resetThink === 'function') this.llm.resetThink();
    // Plugin lifecycle: the turn is over (normally, interrupted, or out of steps).
    // In a finally-equivalent position: every exit path above reaches here.
    await runHooks('onTurnEnd', { messages: this.messages, stopped: this.stopRequested });
    // SHELL HOOK: Stop fires when the turn ends, whether it finished or was
    // interrupted. Never blocks.
    await runShellHooks(this.hookConfig, 'Stop',
      { messages: this.messages, stopped: this.stopRequested, prompt: this._turnPrompt }, this.cfg.workspace);
  }
}

/** The env blocks, for stripping them out of text that is about to be saved. Both the
 *  time-only block (on the last user message) and the stable place+affinity block (on
 *  the first) match. */
export const ENV_BLOCK_RE = /\n\n<env>(?:Current time:|Location:|Affinity)[\s\S]*?<\/env>/g;

/** `text` with any env block removed. */
export function stripEnvBlock(text) {
  return typeof text === 'string' ? text.replace(ENV_BLOCK_RE, '') : text;
}
