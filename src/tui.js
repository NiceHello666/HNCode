// hncode TUI: raw-TTY renderer (no blessed).

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import {
  C, TRUECOLOR, blockCursor, showCursor, hideCursor, alternateScreen, clearScreen, clearAndSetBg, setTheme, setLightBackground, currentTheme, THEME_NAMES, THEME_LABELS, isLightTheme, hasTheme, lerpColor, bgRgb, fgRgb,
} from './colors.js';
import { copyText, readText, warmClipboard, readClipboardContentAsync, readClipboardTextOnly, imageUrlFromClipboardText, cleanupPastedImages, stopClipboardHelper, copyViaOsc52 } from './clipboard.js';
import { Dictation } from './voice.js';
import { visualWidth, estimateTokens, estimateTokensFloat, estimateMessagesTokens, estimateMessageTokens, messageTokens, expandTabs } from './term.js';
import { contextBreakdown } from './context.js';
import { collectWorkspaceFiles } from './files.js';
// The extracted modules are pulled in as NAMESPACES and unpacked into local bindings. That way adding a helper to
import * as text from './text.js';
import * as anim from './animate.js';
import * as comp from './composer.js';
import * as diffMod from './diff.js';

const {
  ESC, stripAnsi, sanitizeText, tailChars, LIVE_OUTPUT_MAX_CHARS,
  visualCol, col, fitAnsi, wrapWords,
} = text;
const {
  SPINNER, REDUCED_MOTION_DOT, REDUCED_MOTION_CYCLE_MS, SPIN_PLACEHOLDER,
  reducedMotionOn, spinnerFrame, sweepSettle, sweepPulse,
  LIGHT_FRACTION, SPIN_TICK_MS, lightWidth, TAIL_CHARS, ANIM_FPS, FRAME_MS,
  STEP_MS, TOOL_STEP_MS, ENTRY_EXIT_CHARS, lightMargin, crossMs, REST_MS, cycleMs,
  lightOrigin, lightAt, shimmerText, glintFor, STEP_CHARS, SWEEP_TICKS, SWEEP_TRAVEL_PAD, bandCharsFor, framesPerChar,
  breatheColour, fadeIn01, fadeOut01, fadeEsc, breath01, easeOut, openRows,
  TYPEWRITER_MS, typewriterCount, typewriterSlice,
  mixEsc, tweenTo, tweenValue, tweenLive, hoverAmount, tweensLive, escRgb,
} = anim;
const {
  composerInput, pasteMarker, PASTE_MARKER_RE, expandPastes, highlightPasteMarkers,
  pasteMarkerIdAt, expandPasteMarkerAt, highlightSelection, adjacentPasteMarker,
} = comp;
const {
  DIFF_CONTEXT_LINES, paintCode, alignLines, elideContext, editDiffRows, lineDiff,
} = diffMod;

// These names were `export function` declarations in this file until they moved into the modules above. Anything that
export {
  DIFF_CONTEXT_LINES, paintCode, alignLines, elideContext, editDiffRows, lineDiff,
} from './diff.js';
export {
  composerInput, pasteMarker, PASTE_MARKER_RE, expandPastes, highlightPasteMarkers,
  pasteMarkerIdAt, expandPasteMarkerAt, highlightSelection, adjacentPasteMarker,
  stripDamagedMarkers,
} from './composer.js';
export {
  SPINNER, REDUCED_MOTION_DOT, REDUCED_MOTION_CYCLE_MS, SPIN_PLACEHOLDER,
  reducedMotionOn, spinnerFrame, sweepSettle, sweepPulse,
  LIGHT_FRACTION, SPIN_TICK_MS, lightWidth, TAIL_CHARS, ANIM_FPS, FRAME_MS,
  STEP_MS, TOOL_STEP_MS, ENTRY_EXIT_CHARS, lightMargin, crossMs, REST_MS, cycleMs,
  lightOrigin, lightAt, shimmerText, STEP_CHARS, SWEEP_TICKS, bandCharsFor, framesPerChar,
  breatheColour,
} from './animate.js';
export {
  ESC, stripAnsi, sanitizeText, tailChars, LIVE_OUTPUT_MAX_CHARS,
  visualCol, col, fitAnsi, wrapWords, expandTabs,
} from './text.js';

import * as md from './markdown.js';
import { PasteBurst } from './paste-burst.js';
import { KillRing } from './kill-ring.js';
import { UndoStack } from './undo-stack.js';

const {
  MD_RENDER_VERSION, renderMdIncremental, splitBlocks, renderMdText, renderTable,
  markdownLineToRows, mathImageCapable, MATH_INK, mathCellHeight, mathBlockRows,
  stripMathDelimiters, placeTex, looksLikeInlineMath, inlineMarkdown, onMermaidReady,
} = md;

export {
  MD_RENDER_VERSION, renderMdIncremental, splitBlocks, renderMdText, renderTable,
  markdownLineToRows, mathImageCapable, MATH_INK, mathCellHeight, mathBlockRows,
  stripMathDelimiters, placeTex, looksLikeInlineMath, inlineMarkdown,
} from './markdown.js';

import * as toolLine from './tool-line.js';
import { isFailureResult, failureReason } from './tool-status.js';

const { msgColorFor, keyArgument, formatToolLine } = toolLine;

export { msgColorFor, keyArgument, formatToolLine } from './tool-line.js';

import * as panelMod from './panels.js';

const {
  TODO_MAX_VISIBLE, QUEUE_MAX_VISIBLE, selectVisibleTodos, todoRow, todosAllComplete,
  todoListFinished, todoRowCount, todoPanelHeight, renderTodoPanel,
  queueRowCount, queuePanelHeight, renderQueuePanel,
  renderTitleBar, titleRowsNeeded, titleRowCount, todoCompactLine,
} = panelMod;

export {
  TODO_MAX_VISIBLE, QUEUE_MAX_VISIBLE, selectVisibleTodos, todoRow, todosAllComplete,
  todoListFinished, todoRowCount, todoPanelHeight, renderTodoPanel,
  queueRowCount, queuePanelHeight, renderQueuePanel,
  renderTitleBar, titleRowsNeeded, titleRowCount,
} from './panels.js';

import { planRows, bgTaskRows } from './rows-plan-bg.js';
import { compactionRows, thinkingRows } from './rows-status.js';
import { toolResultRows, TOOL_MARKER_PREFIX, TOOL_MARKER_INDENT } from './rows-tool-result.js';

import * as fmt from './format.js';

const {
  trimDecimal, scaleUnit, fmtTokens, fmtCount, moneyAmount, formatCost, sparkChart,
  usagePercent, fmtDuration, fmtTokensShort, proseSummary, elapsedTail, justify,
  stallIntensity, STALL_AFTER_MS, STALL_FADE_MS,
} = fmt;

export {
  trimDecimal, scaleUnit, fmtTokens, fmtCount, moneyAmount, formatCost, sparkChart,
  usagePercent, fmtDuration, fmtTokensShort, proseSummary, elapsedTail, justify,
  stallIntensity, STALL_AFTER_MS, STALL_FADE_MS,
} from './format.js';
import { highlightLine, langForPath } from './highlight.js';
// The picker is composited onto the frame as a cell layer rather than assigned over
// it (see src/cell-buffer.js), so the transcript BESIDE the card survives.
import { parseCells, renderCells, drawFrameBuffer } from './cell-buffer.js';
// Streaming text is paced through a backlog so a coalescing provider (Anthropic) looks
// as smooth as a token-level one (OpenAI); see src/stream-buffer.js.
import { StreamBuffer, StreamOp } from './stream-buffer.js';
// What the terminal can actually do, ASKED rather than guessed (synchronized output,
// the Kitty keyboard protocol, a readable theme for the detected background).
import { probeTerminal, terminalCaps, syncOutputUsable, kittyKeysUsable, kittyKeysOff, isLightBg, stripProbeReplies } from './term-caps.js';
// Makes "the terminal has that frame" observable, so the geometry consumers stop assuming
// it. See src/flush-tick.js.
import { noteTerminalFlush, getTerminalFlushTick } from './flush-tick.js';
import { forkOf } from './fork.js';
import { appendLog } from './log-file.js';
// The terminal UI's own strings. Only what a PERSON reads is translated: command
import { t, tOr, noticeText, uiText, setUiLang as i18nSetUiLang, getUiLang as i18nGetUiLang } from './i18n.js';
// See src/row-cache.js for why the bound is by USE, not by position, and why the key
import { makeRowKey, rowCacheGet, rowCacheSet } from './row-cache.js';
import { renderContextBar, segmentCaption } from './context-bar.js';
// `doctor` is NOT imported here: it is reached only from /doctor and loads itself on first use.
import { profileMemory, renderMemoryProfile } from './memory-profile.js';
import { loadKeybindings, resolveKey, describeKeybindings, readOrEmpty, writeKeybindings, normalizeKey } from './keybindings.js';
import { describeRuns, listRuns, sendToRun, interruptRun, interruptAll, closeRun } from './subagent-control.js';
import { buildTree, visibleRows, allDirs, renderTree, moveSel } from './file-tree.js';
import { walkFiles } from './tools/ignore.js';


import { Agent, SYSTEM_PROMPT, THINKING_TAGS_INSTRUCTION, needsThinkingTags, addUsage, PLAN_MODE_INSTRUCTION } from './agent.js';
import { LLM } from './llm.js';
import * as sess from './session.js';
import { convRowFor } from './session.js';
import { resolveProvider, resolveModelArg, addProvider, removeProvider, addModel, upsertModel, replaceProviderModels, fetchModels, fetchCatalog, modelKey, modelLabel, bareModelId, effortOptions, effortWire, effortsFromReasoning, rememberModel, hncodeConfigFile, resolveConfig, setConfigString, setConfigBool, readPersonalPrompt, readPersonalPromptRaw, writePersonalPrompt, personalPromptFile, readAgentsMd, agentsFilesFor, readMemory, readMemoryRaw, writeMemoryRaw, memoryFile, ensureWebToken, effectiveSnapshot, costFromCatalog, modelCost, usageCost, AFFINITY_LEVELS, AFFINITY_ALIASES, resolveAffinity, setNarratorDetectedHook } from './config.js';
import { pluginCommands, renderWidgets, runHooks, runPatch, runPatchSync, runKeybindsSync, pluginKeybinds, setPluginLoggerTui, unloadPlugins, loadPlugins, takePluginNotices, setPluginHost, setPluginSurface } from './plugin.js';
import { OTHER_LABEL, SUPPLEMENT_LABEL } from './tools/ask-user-question.js';
import { render as renderTodos } from './tools/todo.js';
import { openHistorySearch, closeHistorySearch, stepHistorySearch } from './history-search.js';
// `latex.js` is NOT imported here. `renderLatex` had no call site in this file: the same dead import mermaid had, and
// the same cost: inline-math support pulled into every startup for a function nothing reached. `markdown.js` owns it.
import { bannerLines } from './banner.js';
// The TeX raster pipeline is NOT imported here: `setImageRegenerator` below reaches it only when the terminal can show
let texRegen = null;
let texRegenLoading = null;
function loadTexRegen() {
  if (texRegen) return texRegen;
  if (!texRegenLoading) {
    texRegenLoading = import('./tex/index.js')
      .then((m) => { texRegen = m; return m; })
      .catch(() => { texRegenLoading = null; return null; });
  }
  return null;
}
import { isImageRow, imageBytes, parseImageRow, encodeImageRow as encodeImageRowHelper } from './image-row.js';
import { createScreen, pools as screenPools } from './screen.js';
import { paintRows, screenToRows } from './screen-paint.js';
import { diffScreens, placementKey, placementRows, setImageRegenerator } from './screen-diff.js';
// Mermaid is NOT imported here. It is only reachable from a ```mermaid fence, which `markdown.js` loads on first use;
import { getTool, toolNames } from './tools/index.js';
import { installGoalStore, getGoal } from './tools/goal.js';
import { describeRules, selfTestRules, describeSelfTest } from './permissions.js';
import { isDestructiveCommand as shellIsDestructiveCommand, isReadOnlyCommand as shellIsReadOnlyCommand } from './shell-safety.js';
import { usdRate, syncRate, convert, normalizeCurrency, SUPPORTED_CURRENCIES, costCurrency } from './fx.js';
import { approvalKey, sessionApprovalLabel, rememberApproval, describeSessionApprovals } from './session-approvals.js';
import { decideApproval } from './permission-gate.js';
import { statusTallyText, setStatusLang } from './status-line.js';
import { listStyles, findStyle, styleReminder, writeStyleTemplate, styleDirs, nameFromFile } from './output-styles.js';
import { EXPERIMENTS, experimentState, enabledExperiments, mergeExperiments, pruneUnknown, describeExperiments, isExperiment } from './experiments.js';
import { forkMessages, SideThread, recapMessages, digestStats, SIDE_RO_TOOLS, SIDE_TOOL_REFUSAL, sideToolAllowed } from './side-thread.js';
import { matchKeywords, keywordInstructions } from './magic-keywords.js';
import { makeExperiment, iterationPrompt, segmentRuns } from './autoresearch.js';
import { listSchedules, dueSchedules, markRun, describeSchedules, validateEntry, dueWithHistory, readHistory as readScheduleHistory, writeHistory as writeScheduleHistory } from './schedule.js';
import { packSession, serializeTeleport, parseTeleport, unpackInto, teleportFileName, describeTeleport } from './teleport.js';
import { buildSteps, renderStep, replaySummary, stateAtStep } from './rollout.js';
import { renderBtwPanel, btwPanelHeight } from './btw-panel.js';
import { FAMILIES, TASKS, buildPreset, presetLabel } from './prompt-presets.js';
import { tuiView } from './session-view.js';
import { SessionCore } from './session-core.js';
import { SessionHost } from './session-host.js';
import { CollabHost } from './collab-host.js';
import { transcriptRows } from './transcript-rows.js';
import * as teamMod from './team/team.js';
import * as protocolMod from './team/protocol.js';
import { stopTeammate } from './team/spawn.js';
import * as mailMod from './team/mailbox.js';
import { TEAM_LEAD_NAME } from './team/constants.js';
import { makeTeamPanel, renderTeamPanel, handleTeamPanelKey, sendFromPanel, noteActivity } from './team-panel.js';
import { markAllRead } from './team/mailbox.js';
import { answerPermission, asPermissionRequest } from './team/permission.js';
import { leadTeam, setLeadTeam, clearLeadTeam } from './session-core.js';
import * as upd from './update.js';
import { prewalkTarget, prewalkArmed, isImplementationTool } from './prewalk.js';
import { createTtsr, loadRules, rulesDir } from './ttsr.js';
import { AUTOLEARN_NUDGE, autolearnGuidance, shouldCapture } from './autolearn.js';
import { renderTasksBrowser, handleTasksBrowserKey, visibleTasks } from './tasks-browser.js';
import { renderRegistryBrowser, handleRegistryBrowserKey } from './registry-browser.js';
import {
  SETTINGS_SCHEMA, SETTING_BY_KEY, populatedTabs, settingsForTab,
  coerceSetting, effectiveValue, isSet, displayValue, changedSettings,
} from './settings-schema.js';
import { renderTaskOutputViewer, handleViewerKey, makeViewerState } from './task-output-viewer.js';
import { renderSwarmProgress } from './swarm-progress.js';
import { sortedTasks, getTask, settleTask, STATUS_LABEL, backgroundTaskCard } from './agent-task.js';
import { localVersion } from './version.js';
import { notifyDesktop } from './notify.js';
import { listSkills, readSkill, importSkill, installSkillFromGitHub, deleteSkill, skillPrompt, skillCompletions, normalizeSkillName, SKILL_PREFIX, skillsDir } from './skills.js';
import { loadHooks, describeHooks, runShellHooks, HOOK_EVENTS } from './hooks.js';
import { beginTurn, rewind as rewindFiles, describeRewind, listCheckpoints, restoreCheckpoint, describeCheckpoints, checkpointDelta } from './file-history.js';
import { trimToolResults } from './tool-result.js';
import * as gitmod from './git.js';
import { reviewLines, savePlan, filesReferenced, planStats, listPlans, plansDir } from './plan.js';
import { loadMcpConfig, describeServers, getLiveConnections } from './mcp.js';
import { killLspClientsSync } from './tools/diagnostics.js';
import { startControlServer } from './ci.js';

const VERSION = localVersion();

// Well-known base URLs for catalog providers that do not publish an `api` field
const CATALOG_DEFAULT_URLS = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai',
  'google-vertex': 'https://aiplatform.googleapis.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  mistral: 'https://api.mistral.ai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  xai: 'https://api.x.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  together: 'https://api.together.xyz/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  perplexity: 'https://api.perplexity.ai/v1',
  deepinfra: 'https://api.deepinfra.com/v1/openai',
};
function catalogDefaultUrl(id) {
  return CATALOG_DEFAULT_URLS[String(id || '').toLowerCase()] || '';
}

// The Type field's label <-> the wire protocol. Three protocols: chat/completions
const PROTOCOL_TYPES = ['OpenAI Compatible', 'OpenAI Responses', 'Anthropic'];
function typeToProtocol(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'anthropic') return 'anthropic';
  if (t.includes('responses')) return 'responses';
  return 'openai';
}
function protocolToType(protocol) {
  if (protocol === 'anthropic') return 'Anthropic';
  if (protocol === 'responses') return 'OpenAI Responses';
  return 'OpenAI Compatible';
}

function cfgCnyPerUsd(cfg) {
  const raw = cfg && ((cfg.raw && cfg.raw.cny_per_usd) ?? cfg.cnyPerUsd);
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// A model entry's pricing fields, ready to spread into `cfg.raw.models[key]`.
function costEntry(cost) {
  if (!cost) return {};
  return {
    cost_input: cost.input,
    cost_output: cost.output,
    cost_cache_read: cost.cacheRead,
    cost_cache_write: cost.cacheWrite,
  };
}

// ---- the UI's language ----
let uiLang = 'en';

/** Point the UI at a language id. Called once, from startTUI. */
export function setUiLang(lang) { uiLang = lang === 'zh' ? 'zh' : 'en'; i18nSetUiLang(uiLang); setStatusLang(uiLang); }
/** The language the UI is currently speaking. */
export function getUiLang() { return i18nGetUiLang(); }

/** Translate one key, falling back to `fallback`, the English text at the call site. */
export function tr(key, fallback, vars) {
  const s = tOr(uiLang, key, fallback);
// The placeholders are filled in WHICHEVER string came back: the translation or the
  if (!vars) return s;
  let out = s;
  for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k]));
  return out;
}

/** Translate a dialog TITLE. Titles are composed all over the command handlers, with no */
export function trTitle(title) {
  return uiText(title);
}

// ---- Slash command registry ----
let searchSeq = 0;
// ---- which front end a command belongs to ----
export { COMMANDS, TUI_ONLY_COMMANDS, commandsForSurface } from './commands.js';
import { COMMANDS, commandsForSurface } from './commands.js';

/** The command list as the user sees it: names as typed, descriptions translated. */
function localizedCommands() {
  return allCommands().map((c) => {
    const translated = tOr(uiLang, `cmd.${c.name}`, null);
    return translated ? { ...c, desc: translated, description: translated } : c;
  });
}

// The shortcuts the web UI shows as buttons. They are ordinary slash commands: 
export const QUICK_COMMANDS = [
  { label: 'compact', cmd: '/compact' },
  { label: 'usage', cmd: '/usage' },
  { label: 'status', cmd: '/status' },
  { label: 'git', cmd: '/git' },
  { label: 'diff', cmd: '/diff' },
  { label: 'permissions', cmd: '/permissions' },
  { label: 'external', cmd: '/external' },
  { label: 'memory', cmd: '/memory' },
  { label: 'tasks', cmd: '/tasks' },
  { label: 'plan', cmd: '/plan' },
];


// Plugin commands are merged into the built-in list at runtime. Plugins are
// loaded before the TUI starts, so this reflects any registered commands.
function allCommands() {
  return [...COMMANDS, ...pluginCommands.map((c) => ({
    name: c.name, description: c.description, desc: c.description, aliases: c.aliases,
    argumentHint: c.argumentHint, priority: c.priority || 50,
    _plugin: true, run: c.run,
  }))].sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.name.localeCompare(b.name));
}

// Resolve a typed name (or alias) to a registry entry.
export function findCommand(name) {
  const n = String(name || '').replace(/^\//, '');
  return COMMANDS.find((c) => c.name === n || (c.aliases || []).includes(n))
    || pluginCommands.find((c) => c.name === n || (c.aliases || []).includes(n));
}

/** Colour ONLY a complete command name at the start of a composer row. */
export function highlightCommandName(row) {
  const s = String(row);
  // A composer row starts with its `> ` or `! ` prompt glyph; the command follows it. The hint belongs on the
  // WORD only, so the marker and every argument keep their own colour.
  const m = /^(\s*(?:[>!]\s+)?)((?:\/)[^\s]*)(.*)$/.exec(s);
  if (!m) return s;
  const cmd = findCommand(m[2]);
  if (!cmd) return s;
  return m[1] + col(m[2], C.cyan + C.bold) + m[3];
}

// Check if a command name refers to a plugin command.
export function isPluginCommand(name) {
  const n = String(name || '').replace(/^\//, '');
  return !!pluginCommands.find((c) => c.name === n || (c.aliases || []).includes(n));
}

// ---- user affinity -------------------------------------------------------------------------
export const AFFINITY_INSTRUCTIONS = {
  blunt: 'AFFINITY: blunt. The work and nothing around it: no preamble, no summary of the request, no '
    + 'suggestions, no next steps.',
  calm: 'AFFINITY: calm. Quiet and hands-off: the outcome in a line or two, no opinions, alternatives or '
    + 'follow-up ideas.',
  focused: 'AFFINITY: focused. The task, and the rest to a minimum. No suggestion unless the work needs one.',
  friendly: 'AFFINITY: friendly. The task, plus what a careful colleague would mention: a problem you saw, a '
    + 'trade-off you made. Do not fix it unasked, and do not propose work nobody asked for.',
  eager: 'AFFINITY: eager. An engaged collaborator, not only an executor. Recommend the approach when there is '
    + 'a real choice, name risks that bear on the task, offer a next step when it is obvious.',
};

/** The tools this turn can actually reach, for a keyword that names one. */
function keywordTools(cfg) {
  const filter = cfg && Array.isArray(cfg.toolFilter) ? cfg.toolFilter : null;
  if (filter) return new Set(filter);
  try { return new Set(toolNames()); } catch { return new Set(); }
}

/** The prompt-cache key for this turn: the session id, plus an epoch once /fresh has bumped one. */
function cacheSessionKey(session, cfg) {
  const id = (session && session.id) || (cfg && cfg.sessionId) || '';
  const epoch = Number(session && session.freshEpoch) || 0;
  return epoch > 0 ? `${id}:f${epoch}` : id;
}

// Appended to the system prompt while PLAN MODE is on (/plan). Without this the
export const SWARM_MODE_INSTRUCTION =
  'SWARM MODE is ON. The user expects large parallel decomposition.\n'
  + '- First do a SMALL amount of exploratory work to decide how to split the task.\n'
  + '- Then do not handle the main work yourself. Use AgentSwarm with a\n'
  + '  prompt_template containing the {{item}} placeholder and an items array\n'
  + '  partitioning the problem, so each subagent gets a distinct part.\n'
  + '- Give each subagent a distinct scope; avoid duplicating work or assigning\n'
  + '  conflicting changes.\n'
  + '- Do not conserve agents: AgentSwarm queues launches automatically. Decompose\n'
  + '  as finely as the work allows while keeping scopes non-conflicting.\n'
  + '- This mode IS the explicit permission to delegate: the rule against spawning\n'
  + '  subagents unprompted still applies everywhere else.\n'
  + '- If after exploring you conclude no subagent is needed, say why and stop.';

// Appended to the system prompt while VIBE MODE is on (/vibe): the top-level session is a DIRECTOR.
export const VIBE_MODE_INSTRUCTION =
  'VIBE MODE is ON — you are the DIRECTOR of persistent background workers, not an editor.\n'
  + '- You do NOT edit or run commands yourself: those tools are not available.\n'
  + '- Split the request into independent workstreams and start one persistent worker per stream with\n'
  + '  the Agent tool (run_in_background: true). Give each a self-contained brief: files, constraints,\n'
  + '  and observable acceptance criteria. A worker never sees this conversation.\n'
  + '- Keep directing other workers while turns are in flight. Reach a running worker with AgentMessage\n'
  + '  (a mid-turn steer) and stop one with AgentInterrupt or AgentClose; AgentList shows the live roster.\n'
  + '- When a result arrives, READ the touched files yourself (Read, Grep) before accepting the claim —\n'
  + '  worker completion means the turn settled, not that its work is correct.\n'
  + '- Use TodoList to reconcile verified work; you own the final outcome.';


// Sent back to the model once the user approves a plan. Plan mode is off by then,
export const PLAN_EXECUTE_PREFIX =
  'The user approved the plan. Plan mode is OFF — you now have the write tools.\n'
  + 'Execute the plan you produced. Do not produce another plan and do not re-ask\n'
  + 'for approval; if a step turns out to be impossible, do the rest and report\n'
  + 'plainly what you could not do.\n\n';

// The plan block's delimiters. Pipe-delimited on purpose: `<plan>` is a bare word in
export const PLAN_OPEN_TAG = '<|plan|>';
export const PLAN_CLOSE_TAG = '</|plan|>';

// Pull the LAST <|plan|>…</|plan|> block out of an assistant reply. Returns null when
// there is none, so callers can tell "no plan offered" from "empty plan".
export function extractPlan(text) {
  const s = String(text || '');
  const open = /<\|plan\|>\s*/gi;
  let match = null, m;
  while ((m = open.exec(s)) !== null) match = m;
  if (!match) return null;
  const start = match.index + match[0].length;
// The CLOSE is matched case-insensitively too: a model that capitalises the opening
  const close = /<\/\|plan\|>/i.exec(s.slice(start));
  const body = (close ? s.slice(start, start + close.index) : s.slice(start)).trim();
  return body || null;
}

export const TIPS = [
// Kept short on purpose: a tip shares the status line with the model, cwd, git
  'Press Esc to interrupt the current turn',
  '!git status runs a shell command directly',
  '/init writes an AGENTS.md from your codebase',
  'Use /mcp to manage MCP servers',
  'The context line shows live token usage',
  '/goal starts a self-driving objective',
  'Paste multiline content — it becomes one token',
  '/usage shows token and context statistics',
  'Ctrl+C aborts the current turn',
  'The spinner cycles status messages while working',
  '/model opens a picker — Tab switches providers',
  '/provider lets you add or switch AI providers',
  'Tool calls stream their arguments live',
  '/think adds inline reasoning instructions',
  'The todo list updates live as the agent progresses',
  '/focus gives the agent Read, Write, Edit, and Bash',
  'System messages are green — instructions, not chat',
  'Queued messages wait for the turn to finish',
  '/steer injects a message into the running turn',
  'Ctrl+R reloads the current session from disk',
  'Alt+R re-fetches the provider\'s model list',
  '/help shows available commands at any time',
  '/undo rolls back the transcript AND the files',
  '/fork copies the session so you can branch',
  '/sessions lists saved conversations here',
  '/all-sessions lists them from every workspace',
  '/title names the current session',
  '/compact [ratio] summarizes older history',
  '/tasks lists background Bash jobs',
  '/status prints model, provider, endpoint',
  '/statusline toggles the bottom status bar items',
  '/memory shows or edits notes for later sessions',
  '/personal edits your standing preferences',
  '/permissions shows allow/ask/deny rules for tools',
  '/external toggles access outside the workspace',
  '/add-dir grants access to another directory',
  '/reload re-reads config.toml without restarting',
  '/skills install <name> pulls one from the repo',
  '/logout clears the stored API key',
  '/version prints the hncode version string',
  '/feedback opens a prefilled GitHub issue',
  '/copy puts the last answer on the clipboard',
  '/export-md writes the session to a Markdown file',
  '/import-session attaches a Markdown file',
  '/new starts a fresh conversation',
  '/goal pause pauses the objective',
  '/goal resume resumes the objective',
  '/plan on makes every tool read-only',
  '/focus on gives the agent Write tools and Bash',
  '/permission opens the picker for Ask / Yolo / Auto',
  '/settings opens the combined settings menu',
  '/yolo auto-approves anything inside the workspace',
  '/auto never interrupts you; everything runs',
  '/usage shows the real token totals, not an estimate',
  '/cost [usd|cny] shows what this session has spent',
  'The session cost appears in the status row once prices are known',
  'Shift+Arrow selects text in the composer',
  'Shift+Enter inserts a newline without sending',
  'Ctrl+T expands or collapses the todo panel',
  'Ctrl+P opens the command palette',
  'Ctrl+O expands tool output and Edit diffs',
  'Ctrl+B backgrounds a running Bash command',
  'Ctrl+Shift+V pastes as a bracketed paste',
  'Ctrl+Shift+C copies the selection or last answer',
  'Ctrl+L expands or collapses the plugin load log',
  'Ctrl+Up / Ctrl+Down scroll the AI output area',
  '↑ recalls the newest queued message',
  '↑/↓ walks through your input history',
  'PgUp / PgDn scroll the transcript',
  'Mouse-wheel over the composer scrolls the chat',
  'Drag the right-edge scrollbar to jump',
  'Double-click a row to select the whole line',
  'Right-click a row for the copy / paste menu',
  'Esc closes any open picker, form, or menu',
  'Esc aborts the in-flight model request',
  'Ctrl+C twice exits hncode',
  'Ctrl+C with a dialog open closes the dialog',
  'The `/` menu filters as you type',
  'Enter on a `/` item runs it',
  'Tab on a `/` item completes its name',
  'The context gauge turns red near the limit',
  'Auto-compaction triggers at 85% of the context',
  'Old tool results are elided at 50% of the window',
  '/compact summarizes older history, keeping 20%',
  'Long tool results collapse — Ctrl+O expands them',
  'A red bullet means the command exited non-zero',
  'A green bullet means the tool succeeded',
  'The `[turn took …]` line shows the turn duration',
  '/provider add picks a provider from models.dev',
  '/model groups models by provider — Tab cycles',
  'Typing `/` opens the command palette'
];

// Layout constants (kimi-code-cli style: no top chrome; the chat fills to the
const CTX_H = 2;                 // context bar + the notice/tip row beneath it
const STATUS_H = 1;              // status line (above the context bar)
const INPUT_BASE_H = 3;          // input box: top border + input line + bottom border
const MAX_MENU = 6;              // menu rows shown (matches the ~6 you see)
const MAX_PICKER = 200;            // max picker list rows shown at once
// How many rendered rows of a tool's arguments the approval box may print before it starts cutting.
const APPROVAL_MAX_ROWS = 10;
// How many of the MOST RECENT messages keep their wrapped-row cache. The cache
const CACHE_KEEP = 300;
const TIP_INTERVAL = 15000;
// How long a foreground Bash command runs before its card advertises Ctrl+B, and
// the hint text itself. Mirrors kimi-code's tool-call card (DETACH_HINT_*).
const DETACH_HINT_DELAY_MS = 10_000;
const DETACH_HINT_TEXT = 'Press Ctrl+B to run in background';

// The phrase the Working row shows while a compaction is running, in place of a
export const COMPACTING_MSG = 'Compacting Context...';

// Rotating status messages for the "Working..." line: all mean "the agent is
// thinking / working", but vary the wording so it doesn't look stuck.
const WORKING_MESSAGES = [
  // ---- A (100) ----
  'Accelerating', 'Accessing', 'Acclaiming', 'Acclimating', 'Accommodating', 'Accompanying', 'Accomplishing', 'Accounting', 'Accrediting', 'Accruing',
  'Accumulating', 'Achieving', 'Acknowledging', 'Acquainting', 'Acquiring', 'Acting', 'Activating', 'Actualizing', 'Adapting', 'Adding',
  'Addressing', 'Adhering', 'Adjusting', 'Administering', 'Admiring', 'Adopting', 'Adorning', 'Advancing', 'Advocating', 'Affirming',
  'Affording', 'Aggregating', 'Agreeing', 'Aiding', 'Aiming', 'Aligning', 'Alleviating', 'Allocating', 'Allowing', 'Alluring',
  'Altering', 'Amalgamating', 'Amassing', 'Amending', 'Amplifying', 'Analyzing', 'Anchoring', 'Animating', 'Annotating', 'Announcing',
  'Answering', 'Anticipating', 'Appealing', 'Applauding', 'Applying', 'Appointing', 'Appraising', 'Appreciating', 'Approaching', 'Approving',
  'Architecting', 'Archiving', 'Arranging', 'Articulating', 'Ascending', 'Ascertaining', 'Aspiring', 'Assembling', 'Asserting', 'Assessing',
  'Assigning', 'Assimilating', 'Assisting', 'Assuring', 'Astonishing', 'Attaining', 'Attempting', 'Attending', 'Attracting', 'Auditing',
  'Augmenting', 'Authenticating', 'Authoring', 'Authorizing', 'Automating', 'Awakening', 'Awarding', 'Attuning', 'Absorbing', 'Accenting',
  'Acquiescing', 'Adjudicating', 'Adventuring', 'Alerting', 'Ameliorating', 'Allying', 'Annexing', 'Aping', 'Availing', 'Averaging',
  // ---- B (100) ----
  'Babbling', 'Backing', 'Backtracking', 'Balancing', 'Ballooning', 'Banking', 'Bargaining', 'Bartering', 'Basing', 'Basking',
  'Batching', 'Bathing', 'Battling', 'Beaching', 'Beaming', 'Bearing', 'Beating', 'Beautifying', 'Beckoning', 'Becoming',
  'Bedazzling', 'Befriending', 'Beginning', 'Behaving', 'Beholding', 'Believing', 'Belonging', 'Benchmarking', 'Bending', 'Benefiting',
  'Bequeathing', 'Beseeching', 'Bestowing', 'Bettering', 'Bidding', 'Biding', 'Billowing', 'Binding', 'Birthing', 'Biting',
  'Blasting', 'Blazing', 'Bleaching', 'Bleeding', 'Blending', 'Blessing', 'Blinking', 'Blooming', 'Blossoming', 'Blowing',
  'Blurring', 'Blushing', 'Boarding', 'Boasting', 'Boiling', 'Bolstering', 'Bonding', 'Booking', 'Booming', 'Boosting',
  'Bootstrapping', 'Borrowing', 'Bottling', 'Bouncing', 'Bounding', 'Bowing', 'Bowling', 'Boxing', 'Bracing', 'Brainstorming',
  'Braiding', 'Branching', 'Branding', 'Braving', 'Breaking', 'Breathing', 'Breeding', 'Breezing', 'Brewing', 'Bridging',
  'Briefing', 'Brightening', 'Bringing', 'Broadcasting', 'Broadening', 'Bronzing', 'Browsing', 'Brushing', 'Bubbling', 'Budding',
  'Budgeting', 'Buffering', 'Building', 'Bulking', 'Bundling', 'Buoying', 'Burnishing', 'Bustling', 'Buying', 'Buzzing',
  // ---- C (100) ----
  'Caching', 'Cajoling', 'Caking', 'Calibrating', 'Calling', 'Calming', 'Campaigning', 'Camping', 'Canoodling', 'Canvasing',
  'Capitalizing', 'Captioning', 'Captivating', 'Capturing', 'Caring', 'Carving', 'Cascading', 'Cashing', 'Casting', 'Cataloging',
  'Catapulting', 'Catching', 'Categorizing', 'Catering', 'Cautioning', 'Ceasing', 'Celebrating', 'Cementing', 'Centralizing', 'Certifying',
  'Chaining', 'Chairing', 'Chalking', 'Challenging', 'Championing', 'Channeling', 'Chanting', 'Chaperoning', 'Charging', 'Charting',
  'Chasing', 'Chatting', 'Cheering', 'Cherishing', 'Chewing', 'Chilling', 'Chiming', 'Chipping', 'Chirping', 'Chiseling',
  'Choosing', 'Chopping', 'Choreographing', 'Chronicling', 'Chugging', 'Ciphering', 'Circling', 'Circulating', 'Citing', 'Civilizing',
  'Clamping', 'Clanging', 'Clapping', 'Clarifying', 'Clashing', 'Classifying', 'Clawing', 'Cleaning', 'Cleansing', 'Clearing',
  'Cleaving', 'Climbing', 'Clinching', 'Clipping', 'Cloaking', 'Clocking', 'Cloning', 'Closing', 'Clouding', 'Clustering',
  'Clutching', 'Coaching', 'Coalescing', 'Coating', 'Coaxing', 'Cocooning', 'Codifying', 'Coexisting', 'Cogitating', 'Cohering',
  'Coiling', 'Coinciding', 'Collaborating', 'Collapsing', 'Collating', 'Collecting', 'Coloring', 'Combining', 'Comforting', 'Dabbling',
  // ---- D (100) ----
  'Dampening', 'Dancing', 'Daring', 'Darting', 'Dashing', 'Dating', 'Dawdling', 'Dazzling', 'Deactivating', 'Debugging',
  'Debuting', 'Decanting', 'Decelerating', 'Decentralizing', 'Deciding', 'Deciphering', 'Decking', 'Declaring', 'Decoding', 'Decomposing',
  'Decorating', 'Decoupling', 'Dedicating', 'Deducing', 'Deepening', 'Defeating', 'Defending', 'Defining', 'Deflecting', 'Defragmenting',
  'Defusing', 'Degreasing', 'Dehydrating', 'Delegating', 'Deliberating', 'Delighting', 'Delivering', 'Delving', 'Demanding', 'Demarcating',
  'Demonstrating', 'Demystifying', 'Denoting', 'Densifying', 'Departing', 'Depending', 'Deploying', 'Depicting', 'Depositing', 'Depressurizing',
  'Deriving', 'Descending', 'Describing', 'Desiring', 'Despatching', 'Detailing', 'Detecting', 'Deterring', 'Determining', 'Detoxing',
  'Devaluing', 'Developing', 'Deviating', 'Devising', 'Devoting', 'Diagnosing', 'Diagramming', 'Dialing', 'Digesting', 'Digging',
  'Digitizing', 'Diluting', 'Dimensioning', 'Directing', 'Disarming', 'Disbursing', 'Discarding', 'Discerning', 'Discharging', 'Disciplining',
  'Disclosing', 'Disconnecting', 'Discounting', 'Discovering', 'Discrediting', 'Discussing', 'Disentangling', 'Disguising', 'Disinfecting', 'Dislodging',
  'Dismantling', 'Dismissing', 'Dispatching', 'Dispensing', 'Dispersing', 'Displaying', 'Disposing', 'Disproving', 'Dissecting', 'Disseminating',
  'Dissipating', 'Dissolving', 'Distilling', 'Distinguishing', 'Distributing', 'Diversifying', 'Diverting', 'Dividing', 'Divining', 'Divulging',
  'Docking', 'Documenting', 'Dodging', 'Domesticating', 'Dominating', 'Donating', 'Doodling', 'Dosing', 'Doubling', 'Dovetailing',
  'Downloading', 'Drafting', 'Draining', 'Dramatizing', 'Drawing', 'Dreaming', 'Dredging', 'Dressing', 'Drifting', 'Drilling',
  'Driving', 'Dropping', 'Drumming', 'Drying', 'Ducking', 'Dusting', 'Dwelling', 'Dyeing', 'Earning', 'Easing',
  // ---- E (100) ----
  'Echoing', 'Eclipsing', 'Economizing', 'Edging', 'Editing', 'Educating', 'Effecting', 'Effervescing', 'Elaborating', 'Elating',
  'Electing', 'Electrifying', 'Elevating', 'Eliciting', 'Eliminating', 'Elucidating', 'Emancipating', 'Embarking', 'Embedding', 'Embellishing',
  'Embodying', 'Embracing', 'Embroidering', 'Emerging', 'Emitting', 'Empathizing', 'Emphasizing', 'Empowering', 'Emulating', 'Enabling',
  'Enacting', 'Encapsulating', 'Enchanting', 'Encircling', 'Enclosing', 'Encoding', 'Encouraging', 'Encrypting', 'Endearing', 'Endeavoring',
  'Endorsing', 'Endowing', 'Enduring', 'Energizing', 'Enforcing', 'Engaging', 'Engineering', 'Engraving', 'Enhancing', 'Enjoying',
  'Enlarging', 'Enlightening', 'Enlisting', 'Enlivening', 'Enriching', 'Enrolling', 'Ensuring', 'Entering', 'Entertaining', 'Enthralling',
  'Enthusing', 'Enticing', 'Entitling', 'Enumerating', 'Enveloping', 'Envisioning', 'Equipping', 'Equalizing', 'Erecting', 'Erasing',
  'Escalating', 'Escaping', 'Escorting', 'Establishing', 'Esteeming', 'Estimating', 'Eulogizing', 'Evaluating', 'Evaporating', 'Evolving',
  'Examining', 'Exceeding', 'Excelling', 'Exchanging', 'Exciting', 'Excluding', 'Executing', 'Exercising', 'Exhaling', 'Exhibiting',
  'Exhilarating', 'Existing', 'Expanding', 'Expecting', 'Expediting', 'Experiencing', 'Experimenting', 'Explaining', 'Exploring', 'Exporting',
  'Exposing', 'Expressing', 'Extending', 'Externalizing', 'Extracting', 'Extrapolating', 'Eyeing', 'Fabricating', 'Facilitating', 'Facing',
  'Factoring', 'Fading', 'Farming', 'Fascinating', 'Fashioning', 'Fastening', 'Fathoming', 'Favoring', 'Feathering', 'Featuring',
  'Feeding', 'Feeling', 'Fencing', 'Fermenting', 'Ferrying', 'Fertilizing', 'Fetching', 'Fiddling', 'Fielding', 'Figuring',
  'Filing', 'Filling', 'Filtering', 'Financing', 'Finding', 'Fingerprinting', 'Finishing', 'Firing', 'Firming', 'Fishing',
  'Fitting', 'Fixing', 'Flagging', 'Flanking', 'Flashing', 'Flattening', 'Flattering', 'Flavoring', 'Fleshing', 'Flexing',
  'Flicking', 'Flinging', 'Flipping', 'Floating', 'Flooding', 'Flooring', 'Flourishing', 'Flowing', 'Flushing', 'Fluttering',
  'Flying', 'Foaming', 'Focusing', 'Folding', 'Following', 'Forging', 'Forgiving', 'Formalizing', 'Forming', 'Formulating',
  'Fortifying', 'Forwarding', 'Fostering', 'Founding', 'Fragmenting', 'Framing', 'Freeing', 'Freezing', 'Freshening', 'Frosting',
  'Frying', 'Fueling', 'Fulfilling', 'Functioning', 'Funding', 'Furnishing', 'Furthering', 'Fusing', 'Fussing', 'Factorizing',
  'Fantasizing', 'Faultfinding', 'Federating', 'Fending', 'Ferreting', 'Filming', 'Finalizing', 'Finessing', 'Fireproofing', 'Fizzing',
  'Flameproofing', 'Fleecing', 'Flickering', 'Flitting', 'Fluctuating', 'Fluorescing', 'Freewheeling', 'Gaining', 'Galloping', 'Galvanizing',
  'Gaming', 'Gardening', 'Garlanding', 'Garnering', 'Gathering', 'Gauging', 'Gazing', 'Gearing', 'Generalizing', 'Generating',
  'Gesticulating', 'Gesturing', 'Getting', 'Gifting', 'Giggling', 'Gilding', 'Girding', 'Giving', 'Glancing', 'Glazing',
  'Gleaming', 'Gleaning', 'Glimmering', 'Glimpsing', 'Gliding', 'Glistening', 'Glittering', 'Glowing', 'Glueing', 'Goading',
  'Gobbling', 'Golfing', 'Governing', 'Grabbing', 'Graduating', 'Grafting', 'Granting', 'Graphing', 'Grasping', 'Gratifying',
  'Grating', 'Greasing', 'Greeting', 'Gridding', 'Grilling', 'Grinding', 'Gripping', 'Grooving', 'Grooming', 'Grounding',
  'Grouping', 'Growing', 'Guaranteeing', 'Guarding', 'Guessing', 'Guiding', 'Gushing', 'Gusting', 'Gutting', 'Guzzling',
  'Gamboling', 'Gating', 'Gazetting', 'Gelling', 'Gentrifying', 'Germinating', 'Gestating', 'Ghosting', 'Glaciating', 'Gladdening',
  'Globalizing', 'Glorifying', 'Glossing', 'Gonging', 'Gouging', 'Grandstanding', 'Granulating', 'Gravitating', 'Grazing', 'Greening',
  'Grimacing', 'Grubbing', 'Gurgling', 'Gyrating', 'Gabbing', 'Gaffing', 'Gallivanting', 'Galumphing', 'Garbling', 'Garrisoning',
  'Gasping', 'Gentling', 'Geotagging', 'Gimballing', 'Glinting', 'Gorging', 'Grinning', 'Habilitating', 'Hacking', 'Haggling',
  'Hailing', 'Hammering', 'Handcrafting', 'Handing', 'Handling', 'Hanging', 'Happening', 'Harboring', 'Hardening', 'Harmonizing',
  'Harnessing', 'Harvesting', 'Hashing', 'Hastening', 'Hatching', 'Hauling', 'Having', 'Heading', 'Healing', 'Heaping',
  'Hearing', 'Heartening', 'Heating', 'Heaving', 'Hedging', 'Heeding', 'Helping', 'Heralding', 'Herding', 'Hesitating',
  'Hibernating', 'Hiding', 'Highlighting', 'Hiking', 'Hinging', 'Hinting', 'Hiring', 'Hitting', 'Hoarding', 'Hoisting',
  'Hollowing', 'Homing', 'Honing', 'Honoring', 'Hooking', 'Hopping', 'Hoping', 'Horsing', 'Hosting', 'Hotfixing',
  'Hovering', 'Howling', 'Huddling', 'Hugging', 'Hulling', 'Humanizing', 'Humbling', 'Humming', 'Hunting', 'Hurling',
  'Hurrying', 'Hushing', 'Hustling', 'Hybridizing', 'Hydrating', 'Hydroplaning', 'Hymning', 'Hyping', 'Hypothesizing', 'Habituating',
  'Hairdressing', 'Hallowing', 'Halving', 'Handholding', 'Handpicking', 'Handwriting', 'Hankering', 'Hardcoding', 'Harkening', 'Hawking',
  'Haymaking', 'Headhunting', 'Headlining', 'Heartwarming', 'Heightening', 'Heehawing', 'Homesteading', 'Homeschooling', 'Honeying', 'Hooping',
  'Hornswoggling', 'Hosing', 'Hounding', 'Huckstering', 'Humoring', 'Idealizing', 'Identifying', 'Igniting', 'Ignoring', 'Illuminating',
  'Illustrating', 'Imagining', 'Imitating', 'Immersing', 'Immortalizing', 'Impacting', 'Imparting', 'Impersonating', 'Implementing', 'Implicating',
  'Importing', 'Imposing', 'Impressing', 'Imprinting', 'Improving', 'Improvising', 'Inaugurating', 'Incentivizing', 'Inching', 'Including',
  'Incorporating', 'Increasing', 'Incrementing', 'Incubating', 'Incurring', 'Indenting', 'Indexing', 'Indicating', 'Inducting', 'Indulging',
  'Industrializing', 'Inferring', 'Infiltrating', 'Inflating', 'Influencing', 'Informing', 'Infusing', 'Ingesting', 'Inhabiting', 'Inhaling',
  'Inheriting', 'Inhibiting', 'Initializing', 'Initiating', 'Injecting', 'Injuring', 'Inking', 'Innovating', 'Inoculating', 'Inquiring',
  'Inscribing', 'Inserting', 'Insisting', 'Inspecting', 'Inspiring', 'Installing', 'Instantiating', 'Instigating', 'Instilling', 'Instituting',
  'Instructing', 'Insulating', 'Insuring', 'Integrating', 'Intending', 'Intensifying', 'Interacting', 'Intercepting', 'Interfacing', 'Interleaving',
  'Interlinking', 'Interlacing', 'Interlocking', 'Interning', 'Interpolating', 'Interpreting', 'Interrogating', 'Intersecting', 'Intervening', 'Interviewing',
  'Interweaving', 'Intoning', 'Introducing', 'Intuiting', 'Inventing', 'Inventorying', 'Inverting', 'Investing', 'Investigating', 'Invigorating',
  'Inviting', 'Involving', 'Ionizing', 'Iterating', 'Jabbing', 'Jacketing', 'Jailing', 'Jamming', 'Jangling', 'Jarring',
  'Jaunting', 'Jazzing', 'Jeering', 'Jelling', 'Jeopardizing', 'Jerking', 'Jesting', 'Jettisoning', 'Jeweling', 'Jibing',
  'Jiggling', 'Jigsawing', 'Jilting', 'Jingling', 'Jiving', 'Jobbing', 'Jockeying', 'Jogging', 'Joining', 'Joking',
  'Jollying', 'Jolting', 'Jostling', 'Jotting', 'Journeying', 'Jousting', 'Joyriding', 'Judging', 'Juggling', 'Julienning',
  'Jumping', 'Junketing', 'Justifying', 'Jutting', 'Juxtaposing', 'Jabbering', 'Jading', 'Jalousing', 'Japing', 'Jargonizing',
  'Jauncing', 'Jawboning', 'Jawing', 'Jeopardying', 'Jellifying', 'Jemmying', 'Jettying', 'Jewelling', 'Jibbing', 'Jigging',
  'Jitterbugging', 'Jinxing', 'Jittering', 'Jobhunting', 'Joggling', 'Joisting', 'Jokifying', 'Jollifying', 'Jonesing', 'Joshing',
  'Jouking', 'Journalling', 'Jovializing', 'Jowing', 'Joying', 'Joypopping', 'Jubilating', 'Juddering', 'Judoing', 'Juking',
  'Jumbling', 'Jumpstarting', 'Junking', 'Jurifying', 'Jurying', 'Justling', 'Juicing', 'Jouncing', 'Javelining', 'Jocundizing',
  'Japering', 'Japonicaing', 'Jasperizing', 'Jazzercising', 'Jellyfishing', 'Jerrybuilding', 'Jerseying', 'Jessying', 'Jobseeking', 'Jointing',
  'Junketeering', 'Jawbreaking', 'Jaywalking', 'Keeling', 'Keening', 'Keeping', 'Kenning', 'Kerbing', 'Kerneling', 'Kettling',
  'Keyboarding', 'Keying', 'Keynoting', 'Kibitzing', 'Kicking', 'Kidding', 'Kidnapping', 'Kilning', 'Kindling', 'Kinging',
  'Kinking', 'Kissing', 'Kitting', 'Kneading', 'Kneeling', 'Knifing', 'Knighting', 'Knitting', 'Knocking', 'Knotting',
  'Knowing', 'Knuckling', 'Koshering', 'Kowtowing', 'Kvetching', 'Karaoking', 'Kayoing', 'Kecking', 'Kedging', 'Keeking',
  'Kelping', 'Kenneling', 'Keratinizing', 'Kerfing', 'Kernelling', 'Kibbutzing', 'Kiboshing', 'Kickboxing', 'Kickstarting', 'Kiddying',
  'Kiltering', 'Kippering', 'Kiting', 'Kittening', 'Klaxoning', 'Knapping', 'Kneecapping', 'Knelling', 'Knobbling', 'Knolling',
  'Kodaking', 'Konking', 'Kooking', 'Koreanizing', 'Kremlining', 'Krumping', 'Kudosing', 'Kurbling', 'Kvelling', 'Kingmaking',
  'Kyanising', 'Kyboshing', 'Kything', 'Kaolinizing', 'Kaputing', 'Katalysing', 'Kathoding', 'Keshing', 'Keypunching', 'Khediving',
  'Kalsomining', 'Kamiing', 'Kantianing', 'Karaokeing', 'Karateing', 'Karstifying', 'Katabolizing', 'Kathing', 'Kazaching', 'Kebabbing',
  'Kebobbing', 'Keeving', 'Keelhauling', 'Keenlying', 'Keepnetting', 'Keltering', 'Kerseying', 'Ketling', 'Keyframing', 'Keyseating',
  'Kibbling', 'Kickboarding', 'Kickflipping', 'Kidneystoning', 'Kieving', 'Kimchifying', 'Kimmering', 'Kindergartening', 'Kinescoping', 'Kingfishing',
  'Kirkifying', 'Kirshening', 'Kitbagging', 'Kitchening', 'Kitesurfing', 'Klondiking', 'Kludging', 'Knackering', 'Kneippering', 'Knobkerrying',
  'Knowledging', 'Kohlrabiing', 'Koorifying', 'Kotowing', 'Kronaing', 'Krytroning', 'Kugelhopfing', 'Kumquating', 'Kurrajonging', 'Kyanizing',
  'Labeling', 'Laboring', 'Lacing', 'Laddering', 'Lading', 'Lagging', 'Lambasting', 'Laminating', 'Landing', 'Languishing',
  'Lapping', 'Lapsing', 'Larding', 'Lashing', 'Lasting', 'Latching', 'Lathering', 'Lauding', 'Laughing', 'Launching',
  'Laundering', 'Lavishing', 'Laying', 'Lazing', 'Leaching', 'Leading', 'Leafing', 'Leaking', 'Leaning', 'Leaping',
  'Learning', 'Leasing', 'Leathering', 'Leaving', 'Lecturing', 'Ledgering', 'Leeching', 'Leering', 'Legitimizing', 'Lending',
  'Lengthening', 'Lessening', 'Letting', 'Leveling', 'Leveraging', 'Levying', 'Liberating', 'Licensing', 'Licking', 'Lifting',
  'Lightening', 'Lighting', 'Liking', 'Limbering', 'Lining', 'Linking', 'Lionizing', 'Liquidating', 'Lisping', 'Listening',
  'Litigating', 'Littering', 'Living', 'Loading', 'Loafing', 'Loaning', 'Lobbying', 'Lobing', 'Localizing', 'Locating',
  'Locking', 'Lodging', 'Lofting', 'Logging', 'Longing', 'Looking', 'Looping', 'Loosening', 'Looting', 'Loping',
  'Losing', 'Lounging', 'Loving', 'Lowering', 'Lubricating', 'Lugging', 'Lulling', 'Lumbering', 'Lumping', 'Lunching',
  'Lunging', 'Luring', 'Lurking', 'Lustering', 'Lustrating', 'Luxuriating', 'Lying', 'Lynching', 'Lyricizing', 'Machining',
  'Magnetizing', 'Magnifying', 'Maintaining', 'Mainstreaming', 'Making', 'Managing', 'Mandating', 'Maneuvering', 'Mangling', 'Manifesting',
  'Manipulating', 'Manning', 'Manufacturing', 'Mapping', 'Marching', 'Marketing', 'Marking', 'Marrying', 'Marshaling', 'Marveling',
  'Mashing', 'Masking', 'Massaging', 'Massing', 'Mastering', 'Matching', 'Materializing', 'Matriculating', 'Mattering', 'Maximizing',
  'Meaning', 'Measuring', 'Mediating', 'Meditating', 'Meeting', 'Melding', 'Mellowing', 'Melting', 'Memorizing', 'Mending',
  'Mentioning', 'Mentoring', 'Merging', 'Meriting', 'Meshing', 'Mesmerizing', 'Messaging', 'Metabolizing', 'Metalworking', 'Metamorphosing',
  'Metering', 'Microblogging', 'Microchipping', 'Microfilming', 'Micromanaging', 'Migrating', 'Milking', 'Milling', 'Mimicking', 'Mincing',
  'Minding', 'Mingling', 'Miniaturizing', 'Minimizing', 'Mining', 'Ministering', 'Minting', 'Mirroring', 'Misaligning', 'Miscalculating',
  'Misdiagnosing', 'Misfiring', 'Misjudging', 'Mislaying', 'Mismatching', 'Misplacing', 'Misquoting', 'Misreading', 'Misspelling', 'Mistaking',
  'Misting', 'Misunderstanding', 'Mitigating', 'Mixing', 'Moaning', 'Mobilizing', 'Mocking', 'Modeling', 'Moderating', 'Modernizing',
  'Modifying', 'Modularizing', 'Modulating', 'Moistening', 'Moisturizing', 'Molding', 'Mollifying', 'Monitoring', 'Monetizing', 'Monogramming',
  'Monologuing', 'Monopolizing', 'Mooring', 'Moralizing', 'Morphing', 'Mortgaging', 'Moseying', 'Motivating', 'Motoring', 'Mottling',
  'Moulding', 'Mounting', 'Mountaineering', 'Mourning', 'Mousetrapping', 'Mouthing', 'Moving', 'Mowing', 'Muckraking', 'Muddling',
  'Mudslinging', 'Muffling', 'Mulching', 'Multiplying', 'Multiplexing', 'Multitasking', 'Mumbling', 'Mummifying', 'Munching', 'Murmuring',
  'Muscling', 'Musicalizing', 'Musing', 'Musseling', 'Mustering', 'Mutating', 'Muting', 'Mutinying', 'Muttering', 'Mutualizing',
  'Muzzling', 'Mystifying', 'Mailing', 'Mamboing', 'Manacling', 'Manhandling', 'Manicuring', 'Mansplaining', 'Mantling', 'Marinating',
  'Marooning', 'Marring', 'Masquerading', 'Masterminding', 'Masticating', 'Mauling', 'Meandering', 'Mechanizing', 'Meddling', 'Meliorating',
  'Melodizing', 'Memorializing', 'Menacing', 'Mercerizing', 'Merchandising', 'Metallizing', 'Mildewing', 'Militating', 'Mimeographing', 'Mindmapping',
  'Minesweeping', 'Misappropriating', 'Misconstruing', 'Misrepresenting', 'Nabbing', 'Nailing', 'Naming', 'Nanosizing', 'Napping', 'Narrating',
  'Narrowing', 'Nattering', 'Naturalizing', 'Navigating', 'Neatening', 'Nebulizing', 'Necessitating', 'Necking', 'Necropsying', 'Needling',
  'Negating', 'Negotiating', 'Nerving', 'Nesting', 'Nestling', 'Netting', 'Nettling', 'Networking', 'Neutralizing', 'Newscasting',
  'Nibbling', 'Nicking', 'Nicknaming', 'Nictitating', 'Niggling', 'Nipping', 'Nitpicking', 'Nobbling', 'Nocking', 'Nodding',
  'Noising', 'Nominating', 'Nonplussing', 'Noodling', 'Normalizing', 'Nosediving', 'Nosing', 'Notarizing', 'Notating', 'Notching',
  'Noticing', 'Notifying', 'Noting', 'Nourishing', 'Novelizing', 'Nucleating', 'Nudging', 'Nuggetting', 'Nuking', 'Nullifying',
  'Numbering', 'Numbing', 'Nursemaiding', 'Nursing', 'Nurturing', 'Nutmegging', 'Nuzzling', 'Narrowcasting', 'Obeying', 'Objecting',
  'Objectivizing', 'Obligating', 'Obliging', 'Obliterating', 'Obnubilating', 'Obscuring', 'Observing', 'Obsessing', 'Obsoleting', 'Obstructing',
  'Obtaining', 'Obtruding', 'Obviating', 'Occasioning', 'Occupying', 'Occurring', 'Offering', 'Officiating', 'Offloading', 'Offsetting',
  'Ogling', 'Oiling', 'Okaying', 'Ominating', 'Omitting', 'Onboarding', 'Oozing', 'Opacifying', 'Opalescing', 'Opening',
  'Operating', 'Opining', 'Opposing', 'Optimizing', 'Optioning', 'Orating', 'Orbiting', 'Orchestrating', 'Ordaining', 'Ordering',
  'Organizing', 'Orienting', 'Originating', 'Ornamenting', 'Orphaning', 'Oscillating', 'Ossifying', 'Ostracizing', 'Outbidding', 'Outclassing',
  'Outdoing', 'Outfitting', 'Outgrowing', 'Outlasting', 'Outlining', 'Outmaneuvering', 'Outpacing', 'Outperforming', 'Outreaching', 'Outsmarting',
  'Outsourcing', 'Outstripping', 'Outwitting', 'Overachieving', 'Overarching', 'Overbalancing', 'Overbooking', 'Overbuilding', 'Overcoming', 'Overcompensating',
  'Overdelivering', 'Overdoing', 'Overeating', 'Overemphasizing', 'Overestimating', 'Overflowing', 'Overhauling', 'Overhearing', 'Overheating', 'Overlaying',
  'Overloading', 'Overlooking', 'Overpowering', 'Overprinting', 'Overproducing', 'Overreaching', 'Overriding', 'Overruling', 'Overseeing', 'Overshadowing',
  'Overshooting', 'Oversimplifying', 'Oversleeping', 'Overstating', 'Overstepping', 'Overstocking', 'Overstretching', 'Overtaking', 'Overthinking', 'Overthrowing',
  'Overturning', 'Overvaluing', 'Overwatching', 'Overwhelming', 'Owing', 'Owning', 'Oxidizing', 'Oxygenating', 'Ozonizing', 'Obolizing',
  'Pacing', 'Packaging', 'Packing', 'Padding', 'Paddling', 'Paging', 'Painting', 'Pairing', 'Palatalizing', 'Palling',
  'Palming', 'Palpating', 'Pampering', 'Panelizing', 'Panicking', 'Pantomiming', 'Papering', 'Parachuting', 'Parading', 'Paragliding',
  'Paralysing', 'Paraphrasing', 'Parceling', 'Pardoning', 'Parenting', 'Pariking', 'Parking', 'Parleying', 'Parodying', 'Paroling',
  'Parrying', 'Parsing', 'Partaking', 'Partitioning', 'Partnering', 'Partying', 'Passing', 'Passivizing', 'Pasting', 'Pastoring',
  'Patching', 'Patenting', 'Patrolling', 'Patronizing', 'Patterning', 'Paving', 'Pawing', 'Paying', 'Peaking', 'Pealing',
  'Pecking', 'Pedaling', 'Peeking', 'Peeling', 'Peering', 'Pegging', 'Pelting', 'Penalizing', 'Penciling', 'Penetrating',
  'Pensioning', 'Peppering', 'Perceiving', 'Perching', 'Perfecting', 'Perforating', 'Performing', 'Perfuming', 'Perishing', 'Permeating',
  'Permitting', 'Permuting', 'Perpetuating', 'Perplexing', 'Persevering', 'Persisting', 'Personalizing', 'Personifying', 'Persuading', 'Perving',
  'Pestering', 'Petitioning', 'Petrifying', 'Pettifogging', 'Phaseing', 'Philandering', 'Philosophizing', 'Phoneing', 'Photocopying', 'Photographing',
  'Photosynthesizing', 'Phrasing', 'Picking', 'Picnicking', 'Picturing', 'Piecing', 'Piercing', 'Piggybacking', 'Pilfering', 'Piloting',
  'Pinching', 'Pinging', 'Pinning', 'Pioneering', 'Piping', 'Pitching', 'Pitying', 'Pivoting', 'Placating', 'Placing',
  'Plagiarizing', 'Plaiting', 'Planning', 'Planting', 'Plastering', 'Plating', 'Playing', 'Pleading', 'Pleasuring', 'Pledging',
  'Plodding', 'Plotting', 'Ploughing', 'Plowing', 'Plucking', 'Plugging', 'Plumbing', 'Plummeting', 'Plumping', 'Plundering',
  'Plunging', 'Pluralizing', 'Plying', 'Poaching', 'Pocketing', 'Podcasting', 'Poeticizing', 'Pointing', 'Poising', 'Poisoning',
  'Poking', 'Polarizing', 'Policing', 'Polishing', 'Politicizing', 'Pollinating', 'Polling', 'Pondering', 'Pooling', 'Popping',
  'Popularizing', 'Populating', 'Poring', 'Porting', 'Portioning', 'Portraying', 'Posing', 'Positioning', 'Positing', 'Possessing',
  'Posting', 'Postponing', 'Postulating', 'Posturing', 'Potting', 'Pouncing', 'Pounding', 'Pouring', 'Pouting', 'Powdering',
  'Powering', 'Practicing', 'Praising', 'Prancing', 'Prattling', 'Praying', 'Preaching', 'Preambleing', 'Preceding', 'Precipitating',
  'Precluding', 'Precooking', 'Predicting', 'Predisposing', 'Prefacing', 'Preferring', 'Prefiguring', 'Prefixing', 'Preheating', 'Prejudging',
  'Preluding', 'Premising', 'Preoccupying', 'Preordaining', 'Preparing', 'Prepaving', 'Prepaying', 'Preponderating', 'Prerecording', 'Prescribing',
  'Presenting', 'Preserving', 'Presetting', 'Presiding', 'Pressuring', 'Pressurizing', 'Prestressing', 'Presuming', 'Pretending', 'Prettifying',
  'Prevailing', 'Preventing', 'Previewing', 'Preying', 'Pricing', 'Pricking', 'Pridiing', 'Priming', 'Printing', 'Prioritizing',
  'Privatizing', 'Privileging', 'Prizing', 'Probing', 'Proceeding', 'Processing', 'Proclaiming', 'Procrastinating', 'Procuring', 'Prodding',
  'Producing', 'Profaning', 'Professing', 'Profiling', 'Profiting', 'Programming', 'Progressing', 'Prohibiting', 'Projecting', 'Proliferating',
  'Prolonging', 'Promenading', 'Promising', 'Promoting', 'Prompting', 'Promulgating', 'Pronouncing', 'Proofing', 'Proofreading', 'Propagating',
  'Propelling', 'Prophesying', 'Proposing', 'Propping', 'Proroguing', 'Prosecuting', 'Proselytizing', 'Prospecting', 'Prospering', 'Protecting',
  'Protesting', 'Protruding', 'Proving', 'Providing', 'Provisioning', 'Provoking', 'Prowling', 'Pruning', 'Psyching', 'Publicizing',
  'Publishing', 'Puckering', 'Puffing', 'Pulling', 'Pulping', 'Pulsating', 'Pulverizing', 'Pummeling', 'Pumping', 'Punching',
  'Puncturing', 'Punishing', 'Punning', 'Purging', 'Purifying', 'Purloining', 'Purporting', 'Purring', 'Pursuing', 'Pushing',
  'Putting', 'Puzzling', 'Pyramiding', 'Quacking', 'Quadrupling', 'Quaffing', 'Quailing', 'Qualifying', 'Quantifying', 'Quarreling',
  'Quarrying', 'Quartering', 'Quashing', 'Quavering', 'Queening', 'Quelling', 'Quenching', 'Querying', 'Questing', 'Questioning',
  'Queueing', 'Quickening', 'Quieting', 'Quilting', 'Quipping', 'Quivering', 'Quizzing', 'Quoting', 'Racing', 'Racking',
  'Radiating', 'Raffling', 'Rafting', 'Raging', 'Raining', 'Raising', 'Rallying', 'Rambling', 'Ramifying', 'Ramping',
  'Ransacking', 'Ransoming', 'Ranting', 'Rapping', 'Rapproching', 'Rapturing', 'Raring', 'Rasping', 'Ratifying', 'Rating',
  'Rationalizing', 'Rationing', 'Rattling', 'Ravaging', 'Raving', 'Reaching', 'Reacting', 'Readjusting', 'Readying', 'Realigning',
  'Realizing', 'Reallocating', 'Reanimating', 'Reaping', 'Reappearing', 'Reapplying', 'Rearranging', 'Reasoning', 'Reassembling', 'Reasserting',
  'Reassessing', 'Reassigning', 'Reassuring', 'Rebalancing', 'Rebating', 'Rebelling', 'Rebooting', 'Rebounding', 'Rebranding', 'Rebuilding',
  'Rebuking', 'Recalculating', 'Recalibrating', 'Recalling', 'Recanting', 'Recapping', 'Recapturing', 'Receding', 'Receiving', 'Recentering',
  'Recharging', 'Rechecking', 'Rechristening', 'Recirculating', 'Reciting', 'Reclaiming', 'Reclassifying', 'Reclining', 'Recognizing', 'Recoiling',
  'Recollecting', 'Recommending', 'Recommissioning', 'Recompiling', 'Reconciling', 'Reconfiguring', 'Reconsidering', 'Reconstituting', 'Reconstructing', 'Recording',
  'Recounting', 'Recouping', 'Recreating', 'Recruiting', 'Rectifying', 'Recuperating', 'Recurring', 'Recycling', 'Redacting', 'Redefining',
  'Redeploying', 'Redesigning', 'Redeveloping', 'Redialing', 'Redirecting', 'Rediscovering', 'Redistributing', 'Redoing', 'Redoubling', 'Redrafting',
  'Reducing', 'Reeling', 'Refactoring', 'Referencing', 'Referring', 'Refilling', 'Refinancing', 'Refining', 'Refitting', 'Reflecting',
  'Reformatting', 'Reforming', 'Refracting', 'Refraining', 'Refreshing', 'Refueling', 'Refunding', 'Refurbishing', 'Refuting', 'Regaining',
  'Regaling', 'Regarding', 'Regenerating', 'Registering', 'Regressing', 'Regretting', 'Regrouping', 'Regulating', 'Rehabilitating', 'Rehearsing',
  'Reigning', 'Reimbursing', 'Reinforcing', 'Reining', 'Reinstalling', 'Reinstating', 'Reintegrating', 'Reinterpreting', 'Reintroducing', 'Reinventing',
  'Reinvesting', 'Reissuing', 'Reiterating', 'Rejecting', 'Rejoicing', 'Rejoining', 'Rejuvenating', 'Rekindling', 'Relating', 'Relaxing',
  'Relaying', 'Releasing', 'Relegating', 'Relenting', 'Relieving', 'Relighting', 'Relishing', 'Reliving', 'Reloading', 'Relocating',
  'Relying', 'Remaining', 'Remanding', 'Remarking', 'Remarrying', 'Remastering', 'Remedying', 'Remembering', 'Reminding', 'Reminiscing',
  'Remitting', 'Remodeling', 'Remolding', 'Remonstrating', 'Removing', 'Rendering', 'Rendezvousing', 'Reneging', 'Renegotiating', 'Renewing',
  'Renouncing', 'Renovating', 'Renting', 'Reopening', 'Reorganizing', 'Repacking', 'Repairing', 'Repaying', 'Repealing', 'Repeating',
  'Repelling', 'Repenting', 'Repercussing', 'Replacing', 'Replaying', 'Replenishing', 'Replicating', 'Replying', 'Repointing', 'Reporting',
  'Reposing', 'Repositioning', 'Representing', 'Repressing', 'Reprimanding', 'Reprinting', 'Reproaching', 'Reprocessing', 'Reproducing', 'Reprogramming',
  'Reproving', 'Repulsing', 'Repurposing', 'Requesting', 'Requiring', 'Requisitioning', 'Requiting', 'Rescinding', 'Rescuing', 'Researching',
  'Reselling', 'Resembling', 'Resenting', 'Reserving', 'Resetting', 'Resettling', 'Reshaping', 'Residing', 'Resigning', 'Resisting',
  'Reskilling', 'Resoling', 'Resolving', 'Resonating', 'Resorting', 'Resounding', 'Respecting', 'Respiring', 'Responding', 'Restarting',
  'Restating', 'Resting', 'Restocking', 'Restoring', 'Restraining', 'Restricting', 'Restructuring', 'Resulting', 'Resuming', 'Resurfacing',
  'Resurging', 'Resurrecting', 'Retailing', 'Retaining', 'Retaliating', 'Retelling', 'Rethinking', 'Retiring', 'Retorting', 'Retouching',
  'Retracing', 'Retracting', 'Retraining', 'Retranslating', 'Retreating', 'Retrieving', 'Retrofitting', 'Returning', 'Reunifying', 'Reuniting',
  'Reusing', 'Revealing', 'Reveling', 'Revenging', 'Reverberating', 'Revering', 'Reversing', 'Reverting', 'Reviewing', 'Reviling',
  'Revising', 'Revisiting', 'Revitalizing', 'Reviving', 'Revoking', 'Revolting', 'Revolutionizing', 'Revolving', 'Rewarding', 'Rewiring',
  'Rewording', 'Reworking', 'Rewriting', 'Rhapsodizing', 'Rhyming', 'Ribbing', 'Ridding', 'Riding', 'Riffling', 'Rifling',
  'Rigging', 'Righting', 'Rimming', 'Ringing', 'Rinsing', 'Rioting', 'Ripping', 'Rippling', 'Rising', 'Risking',
  'Rivaling', 'Riveting', 'Roaming', 'Roaring', 'Roasting', 'Robbing', 'Robing', 'Rocking', 'Rolling', 'Romancing',
  'Romanticizing', 'Roofing', 'Rooming', 'Rooting', 'Roping', 'Rorting', 'Rostering', 'Rotating', 'Roting', 'Roughening',
  'Rounding', 'Rousing', 'Rousting', 'Roving', 'Rowing', 'Rubbing', 'Ruining', 'Ruling', 'Rumbling', 'Ruminating',
  'Rummaging', 'Running', 'Ruptioning', 'Rushing', 'Rusticating', 'Rustling', 'Reticulating',
];

// ---- ANSI helpers ----

// A message the USER actually typed, as opposed to one the harness injected with
export function isRealUserPrompt(m) {
  if (!m || m.role !== 'user') return false;
  if (m._harness) return false;
  const text = typeof m.content === 'string' ? m.content : '';
  if (/^<system-reminder>/.test(text.trim())) return false;
  return true;
}

// Extract a (possibly still-streaming) JSON string value by key from a partial
export function extractJsonString(json, key) {
  if (!json) return '';
  const idx = json.indexOf(`"${key}"`);
  if (idx < 0) return '';
  const colon = json.indexOf(':', idx + key.length + 2);
  if (colon < 0) return '';
  let i = colon + 1;
  while (i < json.length && /\s/.test(json[i])) i++;
  if (json[i] !== '"') return '';
  i++;
  let out = '';
  while (i < json.length) {
    const ch = json[i];
    if (ch === '\\') {
      const nxt = json[i + 1];
      if (nxt === undefined) break;
      const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f' };
      if (nxt === 'u') {
        const hex = json.slice(i + 2, i + 6);
        if (hex.length < 4) break;
        out += String.fromCharCode(parseInt(hex, 16) || 0);
        i += 6; continue;
      }
      out += map[nxt] !== undefined ? map[nxt] : nxt;
      i += 2; continue;
    }
    if (ch === '"') break;
    out += ch;
    i++;
  }
  return out;
}

// (Diff construction and its syntax colouring live in src/diff.js.)
function wrapAnsiWords(str, width) {
  width = Math.max(1, width | 0);
  const tokens = String(str).split(/(\s+)/); // keep whitespace as tokens
  const out = [];
  let line = '';
  let lineW = 0;
// THE COLOUR ACTIVE AT THE BREAK, carried onto the next row.
  let active = '';
  const scan = (text) => {
    for (const m of text.matchAll(/\x1b\[([0-9;]*)m/g)) {
      active = m[1] === '0' || m[1] === '' ? '' : `\x1b[${m[1]}m`;
    }
  };
  const push = () => { if (line !== '') out.push(line); line = active; lineW = 0; };
  for (const tok of tokens) {
    if (tok === '') continue;
    const tw = visualCol(tok);
    if (/^\s+$/.test(tok)) {
      if (lineW > 0) { line += tok; lineW += tw; }
      continue;
    }
    if (lineW > 0 && lineW + tw > width) push();
    scan(tok);
    if (tw > width && visualCol(tok) > width) {
      // Hard-split an over-long token by visible columns.
      let chunk = '';
      let cw = 0;
      for (const ch of tok) {
        const chw = visualCol(ch);
        if (cw + chw > width) { out.push(chunk); chunk = active; cw = 0; }
        chunk += ch; cw += chw;
      }
      if (chunk) { line = chunk; lineW = cw; }
      continue;
    }
    line += tok;
    lineW += tw;
  }
  if (line !== '') out.push(line);
  if (out.length === 0) out.push('');
  // Rows that were seeded with a carried colour but ended up holding nothing are dropped: they would
  // render as an invisible escape-only line.
  return out.map((s) => s.replace(/^\x1b\[[0-9;]*m$/, '')).filter((s) => s !== '' || out.length === 1);
}

// Word-aware wrap that also returns each row's starting offset in the source
// string, so the caret can be mapped to a (row, col) inside the composer.
function wrapWithOffsets(text, width) {
  const out = [];
  const n = text.length;
  if (n === 0) return [{ text: '', start: 0 }];
  let i = 0;
  while (i < n) {
    let w = 0;
    let j = i;
    let lastSpace = -1;
    while (j < n) {
      const ch = text[j];
      const cw = visualWidth(ch);
      if (w + cw > width) break;
      if (ch === ' ') lastSpace = j;
      w += cw;
      j++;
    }
    if (j === i) j = i + 1; // always make progress (wide char > width)
    if (j < n && lastSpace > i) {
      out.push({ text: text.slice(i, lastSpace), start: i });
      i = lastSpace + 1;
    } else {
      out.push({ text: text.slice(i, j), start: i });
      i = j;
    }
  }
  return out;
}

// The composer is ONLY for messages to the model. Dialogs (pickers, forms) do
export function tintRange(row, col0, col1, amount = 1) {
  const s = String(row);
  if (col1 <= col0) return s;
// The hover layer fades in and out. `amount` 1 is the full highlight; anything below
  const amt = Math.max(0, Math.min(1, amount));
  if (!(amt > 0)) return s;
  const full = amt >= 1;
  let out = '';
  let cur = ''; // the row's own SGR state so far (replayed after the span)
  let col = 0;
  let i = 0;
  let tinting = false;
  let hover = '';
// The named-16 colours the theme itself sets (`C.gray`, `C.red`, …) as their
  const NAMED_RGB = () => [
    ['gray', C.gray], ['marker', C.marker], ['comment', C.comment],
    ['cyan', C.cyan], ['teal', C.teal], ['fg', C.fg], ['border', C.border],
    ['white', C.white], ['heading', C.heading], ['branch', C.branch],
    ['shellMode', C.shellMode], ['orange', C.orange], ['spring', C.spring],
    ['red', C.red], ['green', C.green], ['yellow', C.yellow], ['magenta', C.magenta],
  ];
  const blendFor = () => {
    if (full) return C.hover;
    // Prefer the truecolor foreground inside the run; fall back to a theme colour with
    // the same escape text; the last resort is the full tint, never darker than the row.
    if (escRgb(cur)) return mixEsc(cur, C.hover, amt);
    for (const [, esc] of NAMED_RGB()) {
      if (esc && cur.includes(esc)) return mixEsc(esc, C.hover, amt);
    }
    return C.hover;
  };
// THE HOVER IS A COLOUR, NOT A BOLD. `C.hover` carries a BOLD, and on the status line: 
  const hoverColour = () => String(blendFor()).replace(/\x1b\[1m/g, '');
  while (i < s.length) {
    if (s[i] === ESC) {
      const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(s.slice(i))
        || /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(s.slice(i));
      if (m) {
        const seq = m[0];
        if (seq.endsWith('m') && !isHoverSgr(seq)) { // track the row's OWN state
          const p = seq.slice(2, -1);
          if (p === '' || p.split(';').includes('0')) cur = '';
          else cur += seq;
        }
        out += seq;
// Re-apply the highlight AFTER every SGR while tinting, so it always WINS.
        if (tinting) { hover = hoverColour(); out += hover; }
        i += seq.length;
        continue;
      }
    }
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = visualWidth(ch);
    const want = col >= col0 && col < col1;
    if (want && !tinting) { hover = hoverColour(); out += hover; tinting = true; }
    else if (!want && tinting) { out += C.reset + cur; tinting = false; }
    out += ch;
    col += cw;
    i += cp > 0xffff ? 2 : 1;
  }
  if (tinting) out += C.reset + cur;
  return out;
}

// True for the sequences `C.hover` itself is made of. They must not be echoed back
function isHoverSgr(seq) {
  return C.hover.includes(seq);
}

// Wrap the single visible cell at column `col` in reverse video: our own block
export function caretBlock(row, col) {
  const s = String(row);
  if (col < 0) return s;
  let out = '';
  let shown = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] === ESC) {
      const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(s.slice(i))
        || /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(s.slice(i));
      if (m) { out += m[0]; i += m[0].length; continue; }
    }
    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = visualWidth(ch);
    if (col >= shown && col < shown + cw) {
      // Invert exactly one cell; ESC[7m .. ESC[27m leaves the row's colours alone.
      out += '\x1b[7m' + ch + '\x1b[27m';
    } else {
      out += ch;
    }
    shown += cw;
    i += cp > 0xffff ? 2 : 1;
  }
  return out;
}

// Lay the composer out as display rows. The first row carries the prompt
export function composerLayout(state, insideW) {
  const { text: rawText, caret: rawCaret, prefix } = composerInput(state);
  const text = rawText;
  const caret = Math.max(0, Math.min(text.length, rawCaret));
  const cont = ' '.repeat(visualCol(prefix));
  const rows = [];
  // Per display row: the text offsets it covers plus the visual width of its
  // prefix, so a mouse click can be mapped back to a text index (click-to-caret).
  const meta = [];
  let caretRow = 0;
  let caretCol = 1 + visualCol(prefix);
  let base = 0;
  const paras = text.split('\n');
  for (let pi = 0; pi < paras.length; pi++) {
    const p = paras[pi];
    const pre = pi === 0 ? prefix : cont;
    const bodyW = Math.max(1, insideW - visualCol(pre));
    const segs = wrapWithOffsets(p, bodyW);
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si];
      const rowPre = si === 0 ? pre : cont;
      rows.push(rowPre + seg.text);
// `line` records which LOGICAL line (paragraph) the row belongs to, and
      meta.push({ start: base + seg.start, end: base + seg.start + seg.text.length, preWidth: visualCol(rowPre), line: pi, segIdx: si, segCount: segs.length });
      const absStart = base + seg.start;
      const absEnd = absStart + seg.text.length;
      if (caret >= absStart && caret <= absEnd) {
        caretRow = rows.length - 1;
        caretCol = 1 + visualCol(rowPre) + visualCol(seg.text.slice(0, caret - absStart));
      }
    }
    base += p.length + 1; // + the '\n' we split on
  }
  if (rows.length === 0) { rows.push(prefix); meta.push({ start: 0, end: 0, preWidth: visualCol(prefix) }); }
  return { rows, meta, caretRow, caretCol };
}

// Map a click inside the composer content (colInside = 0-based column within the
function charIndexForVisualCol(line, col) {
  const raw = String(line == null ? '' : line);
  let w = 0;
  let idx = 0;
  for (const ch of raw) {
    const cw = visualWidth(expandTabs(ch));
    if (w + cw > col) break;
    w += cw;
    idx += 1;
  }
  return idx;
}

export function composerTextIndexAt(layout, rowIdx, colInside) {
  const m = layout.meta[rowIdx];
  if (!m) return 0;
  const colInSeg = colInside - m.preWidth; // columns into the segment text
  if (colInSeg <= 0) return m.start;
  // Walk the row's text to find the character whose cumulative width passes colInSeg.
  const rowText = layout.rows[rowIdx].slice(m.preWidth);
  let w = 0;
  let idx = 0;
  for (const ch of rowText) {
    const cw = visualWidth(ch);
    if (w + cw > colInSeg) break;
    w += cw;
    idx += ch.length;
  }
  return Math.min(m.end, m.start + idx);
}

// A Bash result is a FAILURE when the command exited non-zero or the spawn itself errored.

// (The tool line and the per-role colour live in src/tool-line.js.)

// (The title strip, the todo panel and the queue pane live in src/panels.js.)

// The unselected completion row, and its match. Fixed light greys rather than theme entries: the theme grey is tuned
// to sit quiet against the page, and at menu size it read as disabled rather than as a list to choose from.
const MATCH_BASE = '\x1b[38;2;153;153;153m';          // #999999
const MATCH_HIT = '\x1b[38;2;173;173;173m\x1b[1m';    // #adadad, bold

/** A completion row with every occurrence of the typed text picked out. */
export function highlightMatches(text, query, selected) {
  const src = String(text);
  const base = selected ? C.cyan : MATCH_BASE;
  if (!query) return col(src, base);
  const q = query.toLowerCase();
  const lower = src.toLowerCase();
  const hit = selected ? (C.cyan + C.bold) : MATCH_HIT;
  let out = '';
  let at = 0;
  let found = lower.indexOf(q, at);
  if (found < 0) return col(src, base);
  while (found >= 0) {
    if (found > at) out += col(src.slice(at, found), base);
    out += col(src.slice(found, found + q.length), hit);
    at = found + q.length;
    found = lower.indexOf(q, at);
  }
  if (at < src.length) out += col(src.slice(at), base);
  return out;
}

/** Wrap the advisor note into one or two ghost lines for the empty composer: the note is
 *  short by construction, so the whole text must stay visible instead of being cut at 120. */
function advisorGhostLines(noteText, textW) {
  const note = String(noteText || '');
  const lines = wrapWords(note, Math.max(8, textW - 2));
  return lines.slice(0, 2).map((l, i) => (i === 0 ? l : '  ' + l));
}


// Render one chat message into display lines.
function messageLines(msg, width, workspace, expanded, spin, pulseStart, rawMode, shimmerEdge, reducedMotion = false) {
  if (rawMode && (msg.role === 'assistant' || msg.role === 'thinking')) {
    const src = String(msg.text == null ? '' : msg.text);
    // escape the ANSI bytes so a stray `\x1b[31m` in the model's output cannot
    // repaint the terminal: the point is to SEE it, not to obey it.
    const out = src.replace(/\x1b/g, '^[').split('\n').map((t, i) => ({
      text: t, ind: i === 0 ? '' : '', color: C.gray,
    }));
    return out.length ? out : [{ text: '', ind: '', color: C.gray }];
  }
  // Tool calls render as a single "● Using/Used Name (arg)" line (kimi style).
  // The body already carries its own ANSI colours, so mark it pre-colored.
  if (msg.role === 'tool') {
    // The bullet's width is known before the body is built, and the body needs it: a pending tool's name is
    // swept across the row it has, not across its own four characters.
    const bodyW = Math.max(1, width - visualCol('● '));
    const body = formatToolLine(msg, workspace, spin, pulseStart, shimmerEdge, expanded, reducedMotion, bodyW);
    // Red bullet for a failed call, a Bash non-zero exit / [error: …].
    const failed = msg.failed === true || (msg.role === 'tool' && msg.failed === true);
    const pre = col('● ', msg.pending ? C.orange : (failed ? C.red : C.green));
// EXPANDED: break the body at the newlines the command actually has, so a multi-line script renders
    const segments = expanded && body.includes('\n') ? body.split('\n') : [body];
// Mark every CONTINUATION boundary with a trailing `…` so a wrapped command never looks like it
    const wrapped = [];
    for (const segment of segments) {
      const willBreak = visualCol(segment) > bodyW;
      const room = willBreak ? Math.max(1, bodyW - 1) : bodyW;
      const parts = wrapAnsiWords(segment, room);
      for (let i = 0; i < parts.length; i++) {
        const last = i === parts.length - 1;
        const alreadyMarked = /…\s*$/.test(stripAnsi(parts[i]));
        wrapped.push(last || alreadyMarked ? parts[i] : parts[i] + col('…', C.gray));
      }
    }
    const out = wrapped.map((t, i) => ({
      text: t,
      ind: i === 0 ? pre : '  ',
      raw: true,   // text already contains ANSI; do not wrap in another colour
    }));
    const name = msg.toolName || '';
    const indent = '  ';
    const avail = Math.max(1, width - visualCol(indent));

// AgentSwarm renders kimi's live progress BLOCK instead of a `↳` output dump:
    if (name === 'AgentSwarm' && Array.isArray(msg.swarmMembers) && msg.swarmMembers.length) {
      const block = renderSwarmProgress({
        description: msg.swarmDescription || '',
        model: msg.swarmModel || '',
        members: msg.swarmMembers,
        failed: msg.swarmFailed === true,
      }, width, { indent: ' ', availableGridHeight: 8 });
      for (const line of block) out.push({ text: line, ind: '', raw: true });
      return out;
    }

// Live output of a RUNNING command (Bash): rendered under the "Using …"
    if (msg.pending && msg.toolName === 'Bash') {
// THE OUTPUT AREA EXISTS BEFORE THERE IS ANY OUTPUT. A Bash call used to grow a row only once the
      const bodyW = Math.max(1, width - visualCol('  '));
      const rawLines = sanitizeText(msg.liveOutput || '').replace(/\r\n/g, '\n').split('\n');
      const MAX_RUN_LINES = expanded ? Infinity : 8;
      // A trailing newline leaves an empty element; keeping it drew two blank rows for an empty output.
      if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();
      const shown = rawLines.length ? rawLines.slice(-MAX_RUN_LINES) : [''];
      // The `↳` on the first row costs two columns, exactly as it does on the finished result.
      let liveEmitted = 0;
      if (rawLines.length > MAX_RUN_LINES) {
        const more = col(`… ${rawLines.length - MAX_RUN_LINES} earlier line(s)`, C.gray);
        out.push({ text: C.termBg + fitAnsi(more.replace(/\x1b\[0m/g, `\x1b[0m${C.termBg}`), bodyW) + C.bgReset, ind: indent, raw: true });
      }
// THE TERMINAL SURFACE APPLIES WHILE IT RUNS TOO, not only once the result lands. The row is the same thing
      for (const ln of shown) {
        for (const t of (ln === '' ? [''] : wrapWords(ln, bodyW))) {
          const painted = col(t, C.gray);
          const surfaced = painted.replace(/\x1b\[0m/g, `\x1b[0m${C.termBg}`);
          const firstLive = liveEmitted++ === 0;
// `bodyW` ALREADY EXCLUDES THE MARKER
          const marker = firstLive ? C.marker + TOOL_MARKER_PREFIX + C.reset : TOOL_MARKER_INDENT;
          const rowW = bodyW;
          out.push({ text: C.termBg + fitAnsi(surfaced, rowW) + C.bgReset, ind: marker, raw: true });
        }
      }
    }

// THE HINT IS ALWAYS THERE WHILE THE COMMAND RUNS, and it is grey.
    if (msg.pending && msg.toolName === 'Bash') {
      out.push({
        text: col(uiText('Ctrl+G: send a line to this command'), C.gray),
        ind: '  ', raw: true,
      });
    }

// Ctrl+B detach hint, mirrors kimi-code. A foreground Bash/Agent call that
    if (msg.pending && (name === 'Bash' || name === 'Agent' || name === 'AgentSwarm') && msg.startAt) {
      const waited = Date.now() - msg.startAt;
      const delay = name === 'Bash' ? DETACH_HINT_DELAY_MS : 0;
      if (waited >= delay) {
        // Translated at RENDER time, not at definition: the constant is module level and
        // `uiText` reads whichever language is active when the row is drawn.
        out.push({ text: col(uiText(DETACH_HINT_TEXT), C.gray), ind: indent, raw: true });
      }
    }

    // Write: stream the file content while the model is still emitting it.
    if (name === 'Write' && typeof msg.streamContent === 'string' && msg.streamContent.length) {
// Only the first MAX lines are drawn, so sanitize+split a bounded PREFIX.
      const SCAN_BYTES = 64 * 1024;
      const head = msg.streamContent.length > SCAN_BYTES ? msg.streamContent.slice(0, SCAN_BYTES) : msg.streamContent;
      const lines = sanitizeText(head).replace(/\r\n/g, '\n').split('\n');
// A file's content almost always ends in a newline, and `split('\n')` turns
      if (lines.length > 1 && lines[lines.length - 1] === '' && /\n$/.test(head)) lines.pop();
// TABS ARE EXPANDED HERE TOO. A Go file is tab-indented, and a raw `\t` in a row is
      for (let k = 0; k < lines.length; k++) lines[k] = expandTabs(lines[k]);
// CTRL+O EXPANDS IT, like every other body in the transcript. This block was
      const MAX = expanded ? lines.length : 20;
      // The TRUE line count comes from the message: `lines` only covers the scanned
      // prefix, so counting it would understate a large file's size.
      const totalLines = expanded ? lines.length : (msg._streamLineCount || lines.length);
      const wNum = String(totalLines).length;
      // THE FILE'S OWN SYNTAX, from its own path. The path is on the tool row, which is the only place that
      // still knows it: the result message does not carry it.
      const writeLang = msg.toolArgs && (msg.toolArgs.path || msg.toolArgs.file_path)
        ? langForPath(msg.toolArgs.path || msg.toolArgs.file_path)
        : null;
      // The comment state travels between the rows, so a block comment that opens on one line and closes on
      // the next stays grey all the way down.
      let writeInComment = false;
      const markerRaw = TOOL_MARKER_PREFIX;
      const contRaw = TOOL_MARKER_INDENT;
      lines.slice(0, MAX).forEach((ln, i) => {
        const num = String(i + 1).padStart(wNum);
// A LINE LONGER THAN THE PANEL IS CUT, not wrapped. `raw: true` means the renderer does not wrap it for us,
        const room = Math.max(1, width - visualCol(contRaw) - num.length - 1);
        // The whole preview sits on the CODE SURFACE, number included, so the block reads as one recessed field.
        if (!writeLang) {
          out.push({ text: C.codeBg + col(`${num} ${fitAnsi(ln, room)}`.replace(/\x1b\[0m/g, `\x1b[0m${C.codeBg}`), C.white) + C.bgReset, ind: i === 0 ? markerRaw : contRaw, raw: true });
          return;
        }
        const painted = paintCode(ln, writeLang, '', writeInComment);
        writeInComment = painted.inComment;
          const writeRow = (col(num + ' ', C.white) + fitAnsi(painted.text, room)).replace(/\x1b\[0m/g, `\x1b[0m${C.codeBg}`);
          out.push({ text: C.codeBg + writeRow + C.bgReset, ind: i === 0 ? markerRaw : contRaw, raw: true });
      });
      const shown = Math.min(lines.length, MAX);
      if (totalLines > shown) out.push({ text: col(uiText(`… ${totalLines - shown} more lines, ctrl+o to expand`), C.gray), ind: indent, raw: true });
    }

    // The Edit diff is NOT drawn here: it rides on the tool_result message and is

// The Edit diff is NOT drawn here: it rides on the tool_result message and is
    return out;
  }
// A PLAN block (Plan mode): the model's <|plan|>…</|plan|> body, rendered as a
  if (msg.role === 'plan') return planRows(msg, width);

  // A BACKGROUND TASK lifecycle card (kimi-style).
  if (msg.role === 'bg_task') return bgTaskRows(msg, width, expanded);

// Tool output: a single "↳ " marker on the first line, then the output
  if (msg.role === 'tool_result') return toolResultRows(msg, width, expanded);

  // Compaction block. Expanded state is the SHARED Ctrl+O one, so one key reveals tool output and compaction summaries
  // alike.
  if (msg.role === 'compaction') return compactionRows(msg, width, expanded, spin);

  // Reasoning ("thinking") block. All of it is dim text.
  if (msg.role === 'thinking') return thinkingRows(msg, width, expanded);


  let icon = '';
  switch (msg.role) {
    case 'system': icon = ''; break;
    case 'user': icon = '>'; break;
    case 'bash': icon = '!'; break;   // shell-mode echo
    case 'warn': icon = '⚑'; break;   // ⚑ unfinished-turn warning
// `queued` keeps the SAME marker as a user message: it is a user message, just
    case 'queued': icon = '>'; break;
    case 'steer': icon = '>'; break;
// A skill activation is its own kind of row, not a user message: kimi prints
    case 'skill': icon = '▶'; break;
    // A pasted image is its own row type: the marker says what was pasted, and the
    // picture (when the terminal can draw one) follows it.
    case 'image': icon = '▣'; break;
    case 'aborted': icon = ''; break;
    default: icon = '';
  }
  const prefix = icon ? icon + ' ' : ''; // Restore original: no extra blank column
  const preW = visualCol(prefix);
  const contPad = ' '.repeat(preW);
  const bodyW = Math.max(1, width - preW);
  const fg = msgColorFor(msg.role, msg.text);
// The marker keeps the theme colour (cyan) while a USER message renders its
  const indColor = msg.role === 'user' ? C.cyan : msg.role === 'bash' ? C.shellMode : fg;
  const bodyFg = msg.role === 'user' ? C.white : msg.role === 'bash' ? C.shellMode : fg;
  const codeFg = C.cyan;
  const lines = [];
  // 'rich' panels already contain their own ANSI; emit each source line VERBATIM
  // (raw), because wrapWords would treat the escape bytes as text and shred them.
  if (msg.role === 'rich') {
    for (const raw of String(msg.text || '').split('\n')) {
      lines.push({ text: raw, ind: '', raw: true });
    }
    if (lines.length === 0) lines.push({ text: '', ind: '', raw: true });
    return lines;
  }
// A SKILL activation: kimi's card is
  if (msg.role === 'skill') {
    lines.push({ text: prefix + uiText('Activated skill: ') + C.bold + String(msg.text || ''), ind: '', color: C.blue });
    const args = String(msg.args || '').trim();
    if (args) {
      const w = Math.max(1, width - 2);
      for (const seg of wrapWords(args, w)) lines.push({ text: seg, ind: '  ', color: C.gray });
    }
    return lines;
  }
  if (msg.role === 'team') {
    const who = String(msg.from || 'team');
    lines.push({ text: prefix + C.bold + col(who, C.cyan) + col(' → you', C.gray), ind: '', raw: true });
    const w = Math.max(1, width - 2);
    for (const ln of String(msg.text || '').replace(/\r\n/g, '\n').split('\n')) {
      if (ln === '') { lines.push({ text: '', ind: '  ', raw: true }); continue; }
      for (const seg of wrapWords(ln, w)) lines.push({ text: seg, ind: '  ', color: fg });
    }
    return lines;
  }
  // A pasted IMAGE. The row NAMES the file: that is the receipt for what the model received,
  // and it is the only thing shown, because the terminal is not asked to draw a picture.
  if (msg.role === 'image') {
    const file = String(msg.image || msg.text || '');
    const label = file ? file.split(/[\\/]/).pop() : 'image';
    lines.push({ text: prefix + label, ind: '', color: fg });
    return lines;
  }
// A collapsible PLUGIN LOG: collapsed shows the single summary line already in
  if (msg.pluginLog) {
    const src = msg.expanded && Array.isArray(msg.allLines) ? msg.allLines : [String(msg.text || '')];
    src.forEach((line) => {
      for (const ln of wrapWords(expandTabs(String(line)), bodyW)) {
        // Marker on the first row only; every later line gets the continuation pad.
        const firstRow = lines.length === 0;
        lines.push({ text: ln, ind: firstRow ? prefix : contPad, color: firstRow ? bodyFg : C.gray });
      }
    });
    if (!lines.length) lines.push({ text: '', ind: prefix, color: bodyFg });
    return lines;
  }
  // Only assistant/thinking output benefits from Markdown; user/system/tool
  // stay plain so their text is never mangled. Assistant text should be WHITE by default.
  const useMd = msg.role === 'assistant';
  if (useMd) {
// THE VISIBLE TEXT ENDS AT THE HOLDBACK. `_heldFrom` marks an unterminated table the
    const holdFrom = msg._heldFrom > 0 ? msg._heldFrom : 0;
    const visible = holdFrom ? String(msg.text || '').slice(0, holdFrom - 1) : String(msg.text || '');
// Split into the STABLE head (already-complete blocks) and the growing tail.
    const { headRows, tailRows, headCut } = renderMdIncremental(msg, visible, bodyW, fg, codeFg, { streaming: !!msg.pending });
    const c = msg._mdCache;
    let headWrapped = c && c.headWrapped;
    if (!headWrapped || c.headWrappedCut !== headCut || c.headWrappedVersion !== MD_RENDER_VERSION) {
// ONLY the first row of the whole message carries the `>` marker; every later
      headWrapped = headRows.map((ml, i) => ({ text: ml, ind: i === 0 ? prefix : contPad, raw: true }));
      if (c) {
        c.headWrapped = headWrapped;
        c.headWrappedCut = headCut;
        c.headWrappedVersion = MD_RENDER_VERSION;
      }
    }
    for (const w of headWrapped) lines.push(w);
    const tailBase = lines.length;
    tailRows.forEach((ml, i) => {
      lines.push({ text: ml, ind: (tailBase === 0 && i === 0) ? prefix : contPad, raw: true });
    });
    if (!lines.length) lines.push({ text: '', ind: prefix, color: fg });
  } else {
    let code = false;
    for (const raw of expandTabs(String(msg.text || '')).split('\n')) {
      if (raw.trimStart().startsWith('```')) { code = !code; continue; }
      if (code) lines.push({ text: raw.slice(0, bodyW), ind: contPad, color: codeFg });
      else {
        for (const ln of wrapWords(raw, bodyW)) {
// The marker is emitted only for the message's FIRST row. Using a
          const firstRow = lines.length === 0;
          lines.push({ text: ln, ind: firstRow ? prefix : contPad, color: bodyFg, indColor: firstRow ? indColor : undefined });
        }
      }
    }
  }
  if (lines.length === 0) lines.push({ text: '', ind: prefix, color: fg });
  return lines;
}

// Block-level Markdown rendering lives in src/markdown.js: headings, rules, quotes, lists, tables, fenced code, math
// fences and the incremental block cache.

// Flatten chat buffer into visible colored lines.

function span(text, color) { return { content: text, color: '' + (color || '') }; }

// Merge the selection background into a span's colour string. Codewhale uses
function selStyled(color) { return C.selBg + (color || ''); }

// Apply a selection range to one line's spans (Codewhale apply_selection_to_line).


// Convert a single messageLines row into a Line ({spans:[...]}).
function rowToLine(r) {
  const ind = r.ind || '';
  const body = r.text || '';
// If raw, text already has ANSI codes; otherwise apply color.
  if (r.raw) return ind + body;
  if (r.indColor && ind) {
    const tail = r.color ? (r.color + body + C.reset) : body;
    return r.indColor + ind + C.reset + tail;
  }
  const text = ind + body;
  if (r.color) return r.color + text + C.reset;
  return text;
}

// Pull the string values that are ALREADY complete out of a partially streamed
function extractPartialArgs(raw, prev) {
  const out = { ...(prev || {}) };
  const s = String(raw || '');
  const re = /"([A-Za-z_][\w-]*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const key = m[1];
    const val = m[2]
      .replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t')
      .replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    out[key] = val;
  }
  return out;
}

// Incremental scanner for a streamed JSON arguments blob.
export function createArgStream() {
  return {
    pairs: {},       // complete "key":"value" pairs
    mode: 'seekKey', // seekKey | inKey | seekColon | seekVal | inVal
    key: '',
    cur: '',         // key whose value is currently being read
    val: '',
    esc: false,      // previous char was a backslash inside a string
    uni: null,       // non-null while collecting the 4 hex digits of \uXXXX
// Newlines in the value currently being read (or, once closed, in the pair
    valLines: 1,
    lastKey: '',
    lastKeyLines: 1,
  };
}

const ARG_ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };

// Feed one chunk into the stream. Returns the stream for chaining.
export function feedArgStream(st, chunk) {
  const s = String(chunk == null ? '' : chunk);
  if (!st || !s) return st;

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (st.mode === 'seekKey') {
      if (c === '"') { st.mode = 'inKey'; st.key = ''; }
      continue;
    }
    if (st.mode === 'inKey') {
      if (st.esc) { st.key += c; st.esc = false; continue; }
      if (c === '\\') { st.esc = true; continue; }
      if (c === '"') { st.mode = 'seekColon'; continue; }
      st.key += c;
      continue;
    }
    if (st.mode === 'seekColon') {
      if (c === ':') { st.mode = 'seekVal'; continue; }
      if (/\s/.test(c)) continue;
// A quoted string that is NOT followed by `:` is not a key: it is an array
      st.mode = 'seekKey';
      i--;
      continue;
    }
    if (st.mode === 'seekVal') {
      if (/\s/.test(c)) continue;
      if (c === '"') { st.mode = 'inVal'; st.val = ''; st.cur = st.key; st.valLines = 1; continue; }
      // A non-string value (number/bool/null/object/array). We do not track those,
      // so resume scanning for the next key. Every char is still consumed once.
      st.mode = 'seekKey';
      continue;
    }
    // mode === 'inVal'
    if (st.uni !== null) {
      st.uni += c;
      if (st.uni.length === 4) {
        const cp = parseInt(st.uni, 16) || 0;
        st.val += String.fromCharCode(cp);
        if (cp === 10) st.valLines++;
        st.uni = null;
      }
      continue;
    }
    if (st.esc) {
      st.esc = false;
      if (c === 'u') { st.uni = ''; continue; }
      const dec = ARG_ESCAPES[c] !== undefined ? ARG_ESCAPES[c] : c;
      st.val += dec;
      if (dec === '\n') st.valLines++;
      continue;
    }
    if (c === '\\') { st.esc = true; continue; }
    if (c === '"') {
      st.pairs[st.cur] = st.val;
      st.lastKey = st.cur;
      st.lastKeyLines = st.valLines;
      st.cur = ''; st.val = '';
      st.mode = 'seekKey';
      continue;
    }
// Fast path: copy the whole run of ordinary characters (no quote, backslash
    {
      let j = i;
      while (j < s.length) {
        const cj = s.charCodeAt(j);
        if (cj === 34 /* " */ || cj === 92 /* \ */ || cj === 10 /* \n */) break;
        j++;
      }
      if (j > i) { st.val += s.slice(i, j); i = j - 1; continue; }
    }
    st.val += c;
    if (c === '\n') st.valLines++;
  }
  return st;
}

// The value of `key`: the completed one when the pair has closed, otherwise the
// partial text decoded so far, which is what a live Write preview needs.
export function argStreamValue(st, key) {
  if (!st) return '';
  if (Object.prototype.hasOwnProperty.call(st.pairs, key)) return st.pairs[key];
  if (st.mode === 'inVal' && st.cur === key) return st.val;
  return '';
}

// Line count of `key`'s value, tracked incrementally (no re-scan). Used by the
// streaming Write preview for its "… N more lines" note.
export function argStreamLineCount(st, key) {
  if (!st) return 1;
  if (st.mode === 'inVal' && st.cur === key) return st.valLines;
  if (st.lastKey === key) return st.lastKeyLines;
  const v = argStreamValue(st, key);
  if (!v) return 1;
  let n = 1;
  for (let i = 0; i < v.length; i++) if (v.charCodeAt(i) === 10) n++;
  return n;
}

// Cheap fingerprint of a string for render-cache keys.
const FP_VERBATIM_MAX = 4096;
const FP_CACHE_MAX = 8192;
const fpCache = new Map();
function fp(s) {
  if (s == null) return '0';
  const str = typeof s === 'string' ? s : String(s);
  const hit = fpCache.get(str);
  if (hit !== undefined) return hit;
  const n = str.length;
  // Short strings keep the text inline, cheap and collision-free; long ones use
  // the length alone, as before.
  const out = n <= FP_VERBATIM_MAX ? n + ':' + str : n + ':';
  if (fpCache.size >= FP_CACHE_MAX) {
    const oldest = fpCache.keys().next().value;
    if (oldest !== undefined) fpCache.delete(oldest);
  }
  fpCache.set(str, out);
  return out;
}


// Fingerprint of a tool-args object for the render-cache key. `JSON.stringify`
function fpArgs(args) {
  if (!args || typeof args !== 'object') return '0';
  const keys = Object.keys(args);
  if (!keys.length) return '0';
  let out = '';
  for (const k of keys) {
    const v = args[k];
    out += k + '=' + (typeof v === 'string' ? fp(v) : (v === undefined ? 'u' : String(v).slice(0, 32))) + ';';
  }
  return out;
}

/** The shared-store key for a rendered message. */
function lruKeyFor(m, rowWidth, expanded, spinKey, state) {
  const argsFp = m.toolArgs ? fpArgs(m.toolArgs) : '';
  const edge = state.shimmerEdge || (state.cfg && state.cfg.shimmerEdge) || 0;
  const theme = currentTheme();
  const raw = !!state.rawMode;
  const pending = !!m.pending;
  const failed = !!m.failed;
  const pluginExpanded = m.pluginLog ? !!m.expanded : null;
  const prev = m._lruKey;
  if (prev
    && prev.text === m.text && prev.stream === m.streamContent && prev.live === m.liveOutput
    && prev.diff === m.diff && prev.counts === m._diffCounts && prev.args === argsFp
    && prev.w === rowWidth && prev.expanded === expanded && prev.spin === spinKey
    && prev.edge === edge && prev.theme === theme && prev.raw === raw
    && prev.pending === pending && prev.failed === failed
    && prev.pluginExpanded === pluginExpanded) {
    return prev.key;
  }
  const key = makeRowKey({
    id: `${m.role}:${m.toolName || ''}` + (m.toolCallId ? `:${m.toolCallId}` : ''),
    text: [m.text, m.streamContent, m.liveOutput, m.diff, m._diffCounts, argsFp]
      .map((v) => String(v == null ? '' : v)).join('\u0000'),
    w: rowWidth,
    fg: m.role,
    codeFg: edge,
    expanded: m.pluginLog ? !!m.expanded : expanded,
    raw,
    pending,
    failed,
    theme,
    spin: spinKey,
  });
  m._lruKey = {
    text: m.text, stream: m.streamContent, live: m.liveOutput,
    diff: m.diff, counts: m._diffCounts, args: argsFp,
    w: rowWidth, expanded, spin: spinKey, edge, theme, raw,
    pending, failed, pluginExpanded, key,
  };
  return key;
}

export function renderChatLines(state, w, viewport) {
  const out = [];
  const expanded = !!state.expanded;
  const PAD = ' ';
  const padW = visualCol(PAD);
  const innerW = Math.max(1, w - padW);
  // Reduced motion swaps the rotating glyph for a breathing dot, so this is the one
  // place the substitution is decided for the whole transcript.
  const spinFrame = spinnerFrame(state).glyph;
  const chat = state.chat;
  const n = chat.length;

// Pass 1: exact row count per message, and the total. Every message's cache
  let prevBordered = false;
  let rowStart;
  let msgLen;
  let sigs;
  let cursor = 0;
// Reuse the previous paint's metrics when the transcript and layout are
  const mem = state._metrics;
  // THE SAME MEMO `chatRowTotal` USES. A scrolling frame asks for the total and then paints; both used to walk every
  // message to compute this hash, so a long transcript paid for it twice per frame to answer one question.
  const hit = state._sigCache;
  const layoutSame = !!(mem && mem.w === w && mem.expanded === expanded && mem.innerW === innerW);
  let stableFrom;
  if (layoutSame && mem.sigs && mem.sigs.length === n) {
// `stableFrom` is the first index that has to be laid out again: the walk starts at the LAST message and stops as
    let at = n - 1;
    while (at >= 0 && mem.sigs[at] === messageSignature(chat[at])) at--;
    stableFrom = at < 0 ? 0 : at;
  }
  const sig = layoutSame
    ? (hit && hit.w === w && hit.expanded === expanded && hit.n === n && hit.metrics === mem
      ? hit.sig
      : metricsSignatureIncremental(state, n, w, expanded, innerW, stableFrom))
    : 0;
  if (mem && sig && mem.sig === sig) {
    rowStart = mem.rowStart;
    msgLen = mem.msgLen;
    cursor = mem.total;
    prevBordered = mem.prevBordered;
    sigs = mem.sigs;
  } else {
  const prevSigs = (mem && mem.w === w && mem.expanded === expanded && mem.innerW === innerW
    && mem.sigs && mem.sigs.length <= n) ? mem.sigs : null;
  let reuse = 0;
  if (prevSigs && mem.rowStart && mem.msgLen) {
// REUSE THE BOUNDARY THIS FUNCTION ALREADY COMPUTED for the signature.
    if (Number.isFinite(stableFrom)) {
      reuse = stableFrom;
    } else {
      // A different message count (append, a trim, a row removed): the prefix may still be intact, so scan forwards.
      // It runs once per structural change, not once per streamed chunk.
      while (reuse < prevSigs.length && reuse < n
        && prevSigs[reuse] === messageSignature(chat[reuse])) reuse++;
    }
  }
// NOT `const`: `sigs` was declared beside `rowStart` so the unchanged-transcript branch can carry it
  sigs = new Uint32Array(n);
  rowStart = new Int32Array(n);
  msgLen = new Int32Array(n);
  if (reuse > 0) {
    rowStart.set(mem.rowStart.subarray(0, reuse), 0);
    msgLen.set(mem.msgLen.subarray(0, reuse), 0);
    sigs.set(prevSigs.subarray(0, reuse), 0);
    cursor = rowStart[reuse - 1] + msgLen[reuse - 1];
    prevBordered = chat[reuse - 1].role === 'queued';
  }
  for (let mi = reuse; mi < n; mi++) {
    const m = chat[mi];
// ONLY `queued` IS DRAWN INSIDE A FRAME. A user message and a shell echo are a filled surface with no walls, so
    const border = m.role === 'queued';
    rowStart[mi] = cursor;
// THE RULES BELONG TO THE FRAME, and only `queued` still draws one: a user message and a shell echo are a
    const drawsFrame = m.role === 'queued';
    const rules = drawsFrame ? (prevBordered ? 1 : 2) : 0;
    sigs[mi] = messageSignature(m);
    // Reuse/minimal layout for the row count: same width/border arithmetic as
    // the layout path below. We need boxText for bordered messages.
    const boxInner = Math.max(1, innerW - 4);
    const boxText = Math.max(1, boxInner - Math.min(1, Math.max(0, boxInner - 1)) * 2);
    const rowWidth = border ? boxText : innerW;
    const cached = m._cache;
// Which rows animate? A pending tool call and a running compaction block do, and their appearance
    const animating = (m.role === 'tool' && m.pending) || (m.role === 'compaction' && m.phase === 'running');
    const spinKeyNow = animating ? Math.floor(Date.now() / TOOL_STEP_MS) : 0;
    const valid = cached
      && cached.rowW === rowWidth && cached.expanded === expanded
      && cached.textRef === m.text && cached.streamRef === m.streamContent
      && cached.liveRef === m.liveOutput && cached.failed === m.failed
      && cached.diffRef === m.diff && cached.countsRef === m._diffCounts
      && cached.keyArgs === (m.toolArgs ? fpArgs(m.toolArgs) : '0')
      && cached.spinKey === spinKeyNow
// THE GUTTER WIDTH COMES FROM THE LINE COUNT, so the count is part of the layout key.
      && cached.streamLines === (m._streamLineCount || 0)
// The collapsible plugin log renders from `m.expanded` + `m.allLines`, which
      && cached.pluginExpanded === (m.pluginLog ? !!m.expanded : null)
      && cached.isPending === (m.pending ? 1 : 0)
// /raw changes how an assistant row is built, so the cache must be invalidated
      && cached.raw === !!state.rawMode
// THE PALETTE. Every cached row is finished text, escapes included, so a theme
      && cached.theme === currentTheme();
// An evicted message keeps only `m._count`. When its layout key still matches,
    const countKey = (rowWidth * 64)
      + (expanded ? 1 : 0) + (m.pending ? 2 : 0) + (m.pluginLog && m.expanded ? 4 : 0)
      + (state.rawMode ? 8 : 0);
// The count is only reusable if the message's TEXT is the same one it was
    const countLen = typeof m.text === 'string' ? m.text.length : 0;
// Only a NON-ANIMATING message can be answered from its row count. See the note below.
    const textNow = typeof m.text === 'string' ? m.text : '';
    if (!m._mathFence || m._mathFenceFor !== textNow) {
      m._mathFence = /```+\s*(latex|tex|math)\b/i.test(textNow);
      m._mathFenceFor = textNow;
    }
    const hasFence = m._mathFence;
    if (!hasFence && !valid && !cached && !animating && m._count && m._count.key === countKey && m._count.textLen === countLen) {
      msgLen[mi] = m._count.len + rules;
      cursor += msgLen[mi];
    prevBordered = drawsFrame;
      continue;
    }
    if (valid) {
      msgLen[mi] = cached.rows.length + rules;
    } else {
// Before re-rendering, ask the SHARED store. This is the path that makes the
      const shared = rowCacheGet(lruKeyFor(m, rowWidth, expanded, spinKeyNow, state));
      if (shared && shared.rowW === rowWidth && shared.expanded === expanded
        && shared.spinKey === spinKeyNow && shared.isPending === (m.pending ? 1 : 0)
        && shared.raw === !!state.rawMode
// The content fields are compared by REFERENCE here, exactly as in the local
        && shared.textRef === m.text && shared.streamRef === m.streamContent
        && shared.liveRef === m.liveOutput && shared.diffRef === m.diff
        && shared.countsRef === m._diffCounts
        && shared.keyArgs === (m.toolArgs ? fpArgs(m.toolArgs) : '0')
        && shared.v === MD_RENDER_VERSION
        && shared.pluginExpanded === (m.pluginLog ? !!m.expanded : null)) {
        m._cache = shared;
        msgLen[mi] = shared.rows.length + rules;
      } else {
        const rows = messageLines(m, rowWidth, state.cwd, expanded, state.spin, state.pulseStart, state.rawMode,
          state.shimmerEdge || (state.cfg && state.cfg.shimmerEdge),
          reducedMotionOn(state));
        const wrapped = rows.map(rowToLine);
        const isPending2 = m.pending ? 1 : 0;
        const cc = {
// The palette is part of the key: `rows` are finished strings with their escapes
          theme: currentTheme(),
          rowW: rowWidth, expanded, spinKey: spinKeyNow, isPending: isPending2,
          textRef: m.text, streamRef: m.streamContent, liveRef: m.liveOutput,
          failed: m.failed, diffRef: m.diff, countsRef: m._diffCounts,
          keyArgs: m.toolArgs ? fpArgs(m.toolArgs) : '0',
          pluginExpanded: m.pluginLog ? !!m.expanded : null,
          raw: !!state.rawMode,
          // The gutter width of a streaming preview follows the total line count, so the
          // count belongs to the layout key: see the `valid` test above.
          streamLines: m._streamLineCount || 0,
          rows: wrapped, spinRows: null,
          v: MD_RENDER_VERSION,   // invalidates rows built by an older renderer
        };
        for (let i = 0; i < wrapped.length; i++)
          if (wrapped[i].indexOf(SPIN_PLACEHOLDER) >= 0) {
            if (!cc.spinRows) cc.spinRows = new Set();
            cc.spinRows.add(i);
          }
        m._cache = cc;
// The ROW COUNT is all the scroll maths needs, and it is stable for a given
        m._count = { key: countKey, textLen: countLen, len: wrapped.length };
        msgLen[mi] = wrapped.length + rules;
      }
    }
// Drop the local copy for anything far from the tail, and hand its rows to the
    if (mi < n - CACHE_KEEP && m._cache) {
      rowCacheSet(lruKeyFor(m, rowWidth, expanded, spinKeyNow, state), m._cache);
      m._cache = null;
    }
    cursor += msgLen[mi];
    prevBordered = drawsFrame;
  }
  }
  const total = cursor;
  state._chatTotal = total;
// Memo for the count-only caller (scrollChat). These metrics do NOT depend on
  state._metrics = {
    sig: sig || metricsSignature(state, n, w, expanded, innerW),
    // The per-message signatures, so the NEXT frame can find the first message that changed instead of
    // re-validating every row. See the reuse block above pass 1.
    sigs,
    w, expanded, innerW, total, rowStart, msgLen, prevBordered,
  };

// Visible window: [total - bodyH - scroll, total - scroll), with a small
  let visibleFrom = 0, visibleTo = -1;
  if (viewport && Number.isFinite(viewport.bodyH) && viewport.bodyH > 0) {
    const bodyH = viewport.bodyH;
    const maxScroll = Math.max(0, total - bodyH);
    const asked = Math.max(0, viewport.scroll || 0);

// ---- scroll anchoring --------------------------------------------------
    const pin = state._anchorPin;
    let scroll;
    if (pin && pin.bodyH === bodyH) {
// The view has not been moved deliberately since the last paint, so carry
      scroll = pin.scroll === 0 ? 0 : pin.scroll + (total - pin.total);
    } else {
      scroll = asked;
    }
    scroll = Math.min(maxScroll, Math.max(0, scroll));
    state.scroll = scroll;
    state._anchorPin = { total, scroll, bodyH };

    const end = total - scroll;
    const start = end - bodyH;
    visibleFrom = Math.max(0, start - 12);
    visibleTo = Math.min(total, end + 12);
  }

// Pass 2: assemble final strings, but only for messages that overlap the visible range (or the whole transcript when
  let firstMi = 0;
  if (visibleTo >= 0 && rowStart && msgLen && n > 0) {
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rowStart[mid] + msgLen[mid] <= visibleFrom) lo = mid + 1;
      else hi = mid;
    }
    firstMi = lo;
  }
  cursor = firstMi > 0 ? rowStart[firstMi] : 0;
// `out` must stay exactly `total` rows long: callers index it by ABSOLUTE row, and `state._chatTotal` is what the
  if (cursor > 0) {
    const CH = 2048;
    for (let k = 0; k < cursor; k += CH) {
      out.push(...new Array(Math.min(CH, cursor - k)).fill(''));
    }
  }
// The two rule strings depend ONLY on `innerW` and the box colour, and there are just
  const ruleCache = { top: new Map(), bot: new Map() };
  const ruleText = Math.max(1, innerW - 4);
  const rule = (top, color) => {
    const m = top ? ruleCache.top : ruleCache.bot;
    let got = m.get(color);
    if (got === undefined) {
      got = PAD + col((top ? '╭' : '╰') + '─'.repeat(ruleText) + (top ? '╮' : '╯'), color);
      m.set(color, got);
    }
    return got;
  };

  for (let mi = firstMi; mi < n; mi++) {
    const msg = chat[mi];
    const bordered = msg.role === 'user' || msg.role === 'queued' || msg.role === 'bash';
    const boxColor = msg.role === 'bash' ? C.shellMode : C.border;
    let boxPad = 1, boxText = innerW;
    if (bordered) {
      const boxW = innerW - 2;
      const boxInner = Math.max(1, boxW - 2);
      boxPad = Math.min(1, Math.max(0, boxInner - 1));
      boxText = Math.max(1, boxInner - boxPad * 2);
    }
// Shared wall with the previous bordered message, its bottom rule is ours.
    let shared = false;
    if (bordered && mi > 0) {
      const prev = chat[mi - 1];
      shared = prev.role === 'queued' && rowStart[mi - 1] + msgLen[mi - 1] === cursor;
    }
    const len = msgLen[mi];
// A message that may contain a bitmap is always built, visible or not: a row COUNT cannot represent a picture, and
    const mayHoldImage = msg._mathFence === true;
    const visible = mayHoldImage
      || visibleTo < 0
      || (cursor + len > visibleFrom && cursor < visibleTo);
    if (visible) {
// Pass 1 may have skipped building the rows for a message far from the
      const cachedRows = msg._cache && msg._cache.rows;
      let ccc;
      if (cachedRows && cachedRows.length === len) {
        ccc = { rows: cachedRows, spinRows: msg._cache.spinRows || null };
      } else {
        const src = messageLines(msg, bordered ? boxText : innerW, state.cwd, expanded, state.spin,
          state.pulseStart, state.rawMode, state.shimmerEdge || (state.cfg && state.cfg.shimmerEdge));
        ccc = { rows: src.map(rowToLine), spinRows: null };
        for (let i = 0; i < ccc.rows.length; i++) {
          if (ccc.rows[i].indexOf(SPIN_PLACEHOLDER) >= 0) {
            if (!ccc.spinRows) ccc.spinRows = new Set();
            ccc.spinRows.add(i);
          }
        }
      }
      const spinRows = ccc.spinRows;
      const liveAt = (r, i) => (spinRows && spinRows.has(i) ? r.split(SPIN_PLACEHOLDER).join(spinFrame) : r);
      const asSurface = msg.role === 'user' || msg.role === 'bash';
      if (bordered && !shared && !asSurface) out.push(rule(true, boxColor));
// A USER MESSAGE IS DRAWN AS A FILLED SURFACE, the same one the composer uses: what was typed and what is
      const surfaceFor = msg.role === 'bash' ? C.termBg
        : (msg.role === 'user' || msg.role === 'steer') ? C.composerBg
        : '';
      if (surfaceFor && !shared) {
        for (let i = 0; i < ccc.rows.length; i++) {
          const rowText = liveAt(ccc.rows[i], i);
          if (isImageRow(rowText)) { out.push(rowText); continue; }
          const surfaced = rowText.replace(/\x1b\[0m/g, `\x1b[0m${surfaceFor}`);
          out.push(PAD + surfaceFor + fitAnsi(surfaced, innerW) + C.bgReset);
        }
      } else if (bordered) {
        const pad = ' '.repeat(boxPad);
        const wall = col('│', boxColor);
        for (let i = 0; i < ccc.rows.length; i++) {
          const rowText = liveAt(ccc.rows[i], i);
          if (isImageRow(rowText)) {
            // Emitted as-is: the frame writer turns it into a cursor move plus the bitmap.
            out.push(rowText);
            continue;
          }
          out.push(PAD + wall + pad + fitAnsi(rowText, boxText) + pad + wall);
        }
      } else {
        for (let i = 0; i < ccc.rows.length; i++) {
          const rowText = liveAt(ccc.rows[i], i);
          // An image row must arrive at the cursor with nothing in front of its introducer.
          out.push(isImageRow(rowText) ? rowText : PAD + rowText);
        }
      }
      if (bordered && !asSurface) out.push(rule(false, boxColor));
    } else {
      for (let i = 0; i < len; i++) out.push('');
    }
    cursor += len;
  }
// NO SELECTION HERE. `state.selection` is in SCREEN rows and this function does not know where its
  return out;
}

/** One message's contribution to the layout signature. */
export function messageSignature(m) {
  let h = 2166136261 >>> 0;
  const mix = (v) => { h ^= (v | 0); h = Math.imul(h, 16777619) >>> 0; };
  mix(typeof m.text === 'string' ? m.text.length : 0);
  mix(typeof m.streamContent === 'string' ? m.streamContent.length : 0);
  mix(m._streamLineCount || 0);
  mix(m.pending ? 1 : 0);
  mix(m.pluginLog && m.expanded ? 1 : 0);
  mix(m._cache ? 1 : 0);
  mix(m._count ? 1 : 0);
  if (m.pending) mix(Math.floor(Date.now() / STEP_MS));
  return h >>> 0;
}

// A cheap signature of everything pass 1 depends on. Values are only compared
export function metricsSignature(state, n, w, expanded, innerW) {
  let h = 2166136261 >>> 0;
  const mix = (v) => { h ^= (v | 0); h = Math.imul(h, 16777619) >>> 0; };
// NOT `state.spin`. The spin changes four times a second and only ever picks which glyph an animation
  mix(n); mix(w); mix(innerW); mix(expanded ? 1 : 0);
// THE PALETTE. This signature decides whether the WHOLE transcript is walked at all, so a
  for (let ci = 0; ci < currentTheme().length; ci++) {
    h ^= currentTheme().charCodeAt(ci);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // rawMode changes every assistant row's shape, so it is part of the layout
  // identity: without this, toggling /raw left the cached rows on screen.
  mix(state.rawMode ? 1 : 0);
  const chat = state.chat;
  for (let i = 0; i < n; i++) {
    mix(i);
    mix(messageSignature(chat[i]));
    // The animation clock is deliberately NOT hashed here: see the note above the signature.
  }
  return h;
}

/** How far into the transcript the stored hash is known to be valid, so a streaming frame can resume there. */
export function metricsSignatureIncremental(state, n, w, expanded, innerW, stableFrom) {
  const chat = state.chat;
  // The prefix is keyed on everything that feeds the hash BEFORE the messages: the layout numbers, the theme and
  // `rawMode`. A miss anywhere means the stored prefix describes a different transcript.
  const theme = currentTheme();
  const key = `${w}|${innerW}|${expanded ? 1 : 0}|${state.rawMode ? 1 : 0}|${theme}`;
  const memo = state._prefixHash;

  const reusable = !!(memo && memo.key === key && memo.n === n
    && memo.steps && memo.steps.length === n + 1
    && Number.isFinite(stableFrom) && stableFrom <= n);
  const steps = reusable ? memo.steps : new Uint32Array(n + 1);

  let from;
  let cur;
  if (reusable && stableFrom > 0) {
    // Everything before the boundary is intact, so its hash is already in `steps`.
    from = stableFrom;
    cur = steps[from];
  } else {
    cur = 2166136261 >>> 0;
    const mix = (v) => { cur ^= (v | 0); cur = Math.imul(cur, 16777619) >>> 0; };
    mix(n); mix(w); mix(innerW); mix(expanded ? 1 : 0);
    for (let ci = 0; ci < theme.length; ci++) {
      cur ^= theme.charCodeAt(ci);
      cur = Math.imul(cur, 16777619) >>> 0;
    }
    mix(state.rawMode ? 1 : 0);
    steps[0] = cur;
    from = 0;
  }
  for (let i = from; i < n; i++) {
    cur ^= i; cur = Math.imul(cur, 16777619) >>> 0;
    cur ^= messageSignature(chat[i]) | 0; cur = Math.imul(cur, 16777619) >>> 0;
    steps[i + 1] = cur;
  }
  state._prefixHash = { key, n, steps };
  return cur;
}


/** Total transcript rows WITHOUT building a single rendered string. Reuses the */
export function chatRowTotal(state, w) {
  const mem = state._metrics;
  const expanded = !!state.expanded;
  const innerW = Math.max(1, w - 1);
  const n = state.chat.length;
  const hit = state._sigCache;
  let sig;
  if (hit && hit.w === w && hit.expanded === expanded && hit.n === n && hit.metrics === mem) {
    sig = hit.sig;
  } else {
    sig = metricsSignature(state, n, w, expanded, innerW);
    state._sigCache = { w, expanded, n, metrics: mem, sig };
  }
  if (mem && mem.sig === sig) return mem.total;
  renderChatLines(state, w);           // fills state._metrics
  return state._chatTotal || 0;
}

// ---- scroll anchoring --------------------------------------------------------
function dropScrollPin(state) {
  state._anchorPin = null;
}

/** Open the incremental transcript search bar (Ctrl+F or `/find`). Saves the current scroll */
export function openTranscriptFind(state, initialQuery = '') {
  state.transcriptFind = {
    query: String(initialQuery || ''),
    matches: [],
    cur: -1,
    savedScroll: state.scroll || 0,
  };
  if (initialQuery) runTranscriptFind(state);
}

/** Close the find bar. `commit` keeps the current match position; `false` restores the saved scroll. */
export function closeTranscriptFind(state, commit = true) {
  const tf = state.transcriptFind;
  if (!tf) return;
  if (!commit) {
    state.scroll = tf.savedScroll;
    dropScrollPin(state);
  }
  state.transcriptFind = null;
}

/** Recompute matches across the whole chat text and jump to the first one. */
export function runTranscriptFind(state) {
  const tf = state.transcriptFind;
  if (!tf) return;
  const q = String(tf.query || '').toLowerCase();
  tf.matches = [];
  tf.cur = -1;
  if (!q) return;
  const chat = Array.isArray(state.chat) ? state.chat : [];
  for (let i = 0; i < chat.length; i++) {
    const text = String((chat[i] && (chat[i].text != null ? chat[i].text : chat[i].content)) || '');
    const at = text.toLowerCase().indexOf(q);
    if (at >= 0) tf.matches.push(i);
  }
  if (tf.matches.length) {
    // Jump to the NEWEST match first, a reader searches for what just happened, then steps
    // walk back toward older messages.
    tf.cur = tf.matches.length - 1;
    scrollToMessageIndex(state, tf.matches[tf.cur]);
  }
}

function stepTranscriptFind(state, dir) {
  const tf = state && state.transcriptFind;
  if (!tf || !tf.matches.length) return;
  tf.cur = (tf.cur + dir + tf.matches.length) % tf.matches.length;
  scrollToMessageIndex(state, tf.matches[tf.cur]);
}

/** Position `scroll` so chat message `mi`'s rows are near the top of the visible body. */
function scrollToMessageIndex(state, mi) {
  dropScrollPin(state);
  const metrics = state._metrics;
  const total = state._chatTotal || 0;
  const bodyH = state._bodyH || 10;
  const cols = state.cols || process.stdout.columns || 80;
  const colWidth = Math.max(20, cols - 2);
  if (metrics && metrics.rowStart && metrics.msgLen && mi < metrics.msgLen.length) {
    const endRow = metrics.rowStart[mi] + (metrics.msgLen[mi] || 1);
    state.scroll = Math.max(0, Math.min(Math.max(0, total - bodyH), total - endRow + Math.min(bodyH - 1, 3)));
    return;
  }
  // No metrics yet (first frame before a paint): estimate by lines above message `mi`.
  const chat = state.chat || [];
  let rowsAbove = 0;
  for (let i = 0; i < mi && i < chat.length; i++) {
    rowsAbove += Math.max(1, wrapWords(String((chat[i] && chat[i].text) || ''), colWidth).length + 1);
  }
  const approxTotal = Math.max(rowsAbove + 4, total);
  state.scroll = Math.max(0, approxTotal - rowsAbove - 3);
}



// Serialise a Line (array of spans) to an ANSI string.
function lineToString(line) {
  let s = '';
  for (const sp of line.spans) {
// Emit the span's colour prefix, then the content, then RESET so a
    s += sp.color + sp.content + C.reset;
  }
  return s;
}

function modeLabel(mode) {
// One word per mode, matching the command names (/ask, /yolo, /auto) so the
  if (mode === 'auto') return 'Auto';
  if (mode === 'yolo') return 'Yolo';
  return 'Ask';
}


// The session's spend, cached on `state` for the status bar. Called wherever its
export function refreshCost(state, cfg) {
  const cost = modelCost(cfg);
  const usage = state.usage || {};
  const hasUsage = !!usage.calls;
  const usd = (hasUsage && cost) ? usageCost(usage, cost) : null;
  const currency = costCurrency(cfg);
  state._costKnown = !!cost;
  state._costUsd = usd;
  state._costCurrency = currency;
  // A sync lookup only: the rate has to have been warmed already (startup, or the
  // /cost that switched the currency). Converting here would need an await.
  const fx = usd === null ? null : syncRate(currency, { override: cfgCnyPerUsd(cfg) });
  const amount = (usd === null || !fx) ? null : convert(usd, currency, fx.rate);
  state._costRate = fx ? fx.rate : null;
  // The symbol leads, the same way formatCost writes it in /cost: `$0.0523`, not
  // `0.0523$`. One spelling for the number across both readouts.
  if (amount === null) state._costText = usd === null ? null : formatCost(usd);
  else state._costText = formatCost(amount, currency);
}

// The currency the cost readouts use, from config.toml (`cost_currency`), the
export { costCurrency };

// (Number, money and time formatting live in src/format.js.)

// Height of the composer box, top border + content rows + bottom border.
export function composerHeight(state, cols) {
  const insideW = Math.max(0, (cols | 0) - 2);
  return composerLayout(state, insideW).rows.length;
}

// UNCLAMPED height of the AskUserQuestion box. `composeFrame` caps the real
export function questionBoxHeight(state, insideW) {
  const qs = state.question;
  if (!qs) return 0;
  const cur = qs.items[qs.index] || { question: '', options: [] };
  const innerW = Math.max(1, insideW - 2);
  const isLast = qs.index === qs.items.length - 1;
  const optRows = (cur.options || []).length + 1 + (isLast ? 1 : 0);   // + Other (+ supplement)
  const qRows = Math.max(1, wrapWords(cur.question, Math.max(1, innerW - 2)).length);
  return 2 + 1 + qRows + optRows + 1;
}

// The height the box ACTUALLY emits, given the terminal height `h` and the rows
export function questionBoxClampedHeight(state, insideW, h, chromeH) {
  const want = questionBoxHeight(state, insideW);
  if (!want) return 0;
  const cap = Math.max(1, h - chromeH - 1);
  const q = Math.min(want, cap);
  const qs = state.question;
  const cur = qs.items[qs.index] || { question: '', options: [] };
  const innerW = Math.max(1, insideW - 2);
  const isLast = qs.index === qs.items.length - 1;
  const optRows = (cur.options || []).length + 1 + (isLast ? 1 : 0);
  const qRows = Math.max(1, wrapWords(cur.question, Math.max(1, innerW - 2)).length);
  const boxBudget = q - 2 - qRows;                  // room for options (+hint)
  const showHint = boxBudget >= optRows + 1;
  const optShown = Math.min(optRows, Math.max(0, boxBudget - (showHint ? 1 : 0)));
  return 2 + qRows + optShown + (showHint ? 1 : 0);
}

// ---- scrollbar (Codewhale's TranscriptScrollbar) ---------------------------
/** Sub-cell resolution of the scrollbar, in eighths of a row. */
const SUB_CELLS = 8;

/** The scrollbar thumb is this many cells tall, always. */
const THUMB_CELLS = 2;

export function scrollbarGeometry({ total, bodyH, scroll }) {
  const maxScroll = Math.max(0, total - bodyH);
  const pos = Math.min(maxScroll, Math.max(0, scroll || 0));

  if (total <= bodyH || bodyH <= 0) {
    // Everything fits: no rail, and nothing is drawn for a control that would have nothing to say.
    return {
      thumbStart: 0,
      thumbLen: bodyH,
      thumbLenF: bodyH,
      maxThumbStartF: 0,
      virtualThumbStart: 0,
      virtualThumbSize: bodyH * SUB_CELLS,
      virtualTrack: bodyH * SUB_CELLS,
      bodyH,
      total,
      maxScroll,
    };
  }

// PROPORTIONAL HEIGHT, WHOLE ROWS, at least one: Codewhale's rule:
  const visible = Math.max(1, Math.min(total, bodyH));
  const thumbLen = Math.max(1, Math.min(bodyH, Math.ceil((bodyH * visible) / total)));
  const travel = Math.max(0, bodyH - thumbLen);
  // `scroll` counts UP from the tail, the rail runs top-down, so the offset is inverted here.
  const thumbStart = maxScroll === 0 ? 0 : Math.min(travel, travel - Math.floor((travel * pos) / maxScroll));

  return {
    thumbStart,
    thumbLen,
    thumbLenF: thumbLen,
    maxThumbStartF: travel,
    virtualThumbStart: thumbStart * SUB_CELLS,
    virtualThumbSize: thumbLen * SUB_CELLS,
    virtualTrack: bodyH * SUB_CELLS,
    bodyH,
    total,
    maxScroll,
  };
}

/** The glyph for one body row, from the thumb's coverage of that row. */
/** The vertical eighth-blocks, tallest last. */
/** One row of the scrollbar. */
/** One row of the scrollbar, assembled so the drawn height matches the thumb. */
export function scrollbarGlyph(g, row) {
  if (!g || row < 0 || row >= g.bodyH) return ' ';
  // Codewhale draws the thumb as a solid block and the rest of the rail as a vertical line, so the
  // control reads as a track with a handle on it rather than as a stick floating on nothing.
  if (g.total <= g.bodyH) return ' ';   // nothing to scroll: no rail
  return row >= g.thumbStart && row < g.thumbStart + g.thumbLen ? '█' : '│';
}

// Map a position on the track to a transcript scroll offset. `rowF` is the mouse
export function scrollFromThumbPos(g, rowF, grabOffset = 0) {
  if (!g) return 0;
  const track = Math.max(1e-6, g.maxThumbStartF != null
    ? g.maxThumbStartF
    : Math.max(1, g.bodyH - (g.thumbLenF != null ? g.thumbLenF : g.thumbLen)));
  const frac = Math.max(0, Math.min(1, (rowF - grabOffset) / track));
  return Math.round((1 - frac) * g.maxScroll);
}

// Paint the scrollbar glyph into the LAST column of a body row. The row already
// has exactly `w` visible columns; we replace the final one with the gutter.

// ---- mouse text selection (Codewhale-style: modify object properties, not strings) ---
function applySelectionToRow(lines, idx, sel, w) {
  if (idx < 0) return lines;
  const a = sel.anchor, h = sel.head;
  if (!a || !h) return lines;
  const start = (h.row < a.row || (h.row === a.row && h.col < a.col)) ? h : a;
  const end = start === a ? h : a;
  if (idx < start.row || idx > end.row) return lines;
  
  let c0, c1;
  if (start.row === end.row) { 
    c0 = start.col; 
    c1 = end.col; 
  }
  else if (idx === start.row) { 
    c0 = start.col; 
    c1 = Infinity; 
  }
  else if (idx === end.row) { 
    c0 = 0; 
    c1 = end.col; 
  }
  else { 
    c0 = 0; 
    c1 = Infinity; 
  }
  
  // Apply selection background to each line object in the array
  for (const lineObj of lines) {
    // Calculate visual column position for this line object
    let col = 0;
    const text = lineObj.text || '';
    
    // Check if this line object overlaps with selection
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      const cw = visualWidth(ch);
      
      if (col >= c0 && col < c1) {
        // Apply selection background by setting color property
        // If already has color, merge with selection bg
        if (lineObj.color) {
          // Merge colors: keep original foreground, add selection background
          lineObj.color = C.selBg + lineObj.color;
        } else {
          lineObj.color = C.selBg;
        }
      }
      
      col += cw;
      i += cp > 0xffff ? 2 : 1;
      
      if (col >= w) break;
    }
  }
  
  return lines;
}

/** Paint the selection background over visible columns [c0, c1) of one rendered row. */
function highlightAnsiRange(row, c0, c1, w) {
  const s = String(row);
  const cells = parseCells(s);
  // The background in force BEFORE the selection, so ending it can put that back instead of ESC[49m (which
  // means "the terminal default" and shows through on any row painted on a surface of its own).
  const ownBg = cells.map((_, c) => {
    const rgb = cellBg(cells, c);
    return rgb ? `\x1b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m` : '';
  });
  const m = /48;2;(\d+);(\d+);(\d+)/.exec(C.selBg);
  const selRgb = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
// The SELECTION WINS. A hint of the row's own wash stays in the mix so a selected deletion still reads as a
  const selectedBg = () => C.selBg;
  // One past the last cell holding anything but a space. The frame pads every row to full width for the page
  // colour, and those padding cells are not content: a drag reaching into them must not paint them as selected.
  let contentEnd = 0;
  for (let k = 0; k < cells.length; k++) if (cells[k].ch !== ' ' && cells[k].ch !== '') contentEnd = k + 1;
  const lo = Math.max(c0, 1);
  let out = '';
  let col = 0;
  let i = 0;
  let inSel = false;

  while (i < s.length) {
    if (s[i] === '\x1b') {
      // Emit the escape, then RE-ASSERT the background for the column it was emitted at: the row embeds its own
      // resets, a markdown span ends in ESC[0m, and a bare reset clears the background too.
      const esc = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(s.slice(i)) || /^\x1b\[[0-9;?]* [a-zA-Z]/.exec(s.slice(i));
      if (esc) {
        out += esc[0];
// The row writes its OWN background back after every syntax token: `paintCode` re-asserts the diff wash
        const isBg = /^\x1b\[48;|^\x1b\[49m$/.test(esc[0]);
        if (inSel && (isBg || esc[0] === '\x1b[0m' || esc[0] === '\x1b[m')) out += selectedBg();
        else if (!inSel && (esc[0] === '\x1b[0m' || esc[0] === '\x1b[m')) out += ownBg[col] || '';
        i += esc[0].length;
        continue;
      }
    }

    const cp = s.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = visualWidth(ch);
    const want = col >= lo && col < c1 && col < contentEnd;

    if (want && !inSel) { out += selectedBg(); inSel = true; }
    else if (!want && inSel) {
// FALL BACK TO THE PAGE COLOUR, NOT TO ESC[49m.
      out += ownBg[col] || C.bg;
      inSel = false;
    }

    out += ch;
    col += cw;
    i += cp > 0xffff ? 2 : 1;
    if (col >= w) break;
  }

  if (inSel) out += C.reset;
  return out;
}

/** Paint the mouse selection over a finished set of chat rows. */
function applySelection(rows, sel) {
  if (!sel || !sel.anchor || !sel.head) return rows;
  const a = sel.anchor;
  const h = sel.head;
  if (!Number.isFinite(a.row) || !Number.isFinite(h.row)) return rows;

  // Whichever end is earlier on screen, so dragging upwards works like dragging downwards.
  const start = (h.row < a.row || (h.row === a.row && h.col < a.col)) ? h : a;
  const end = start === a ? h : a;

  for (let i = 0; i < rows.length; i++) {
    if (i < start.row || i > end.row) continue;
    let c0;
    let c1;
    // +1: the end column is the cell under the pointer and is selected too.
    if (start.row === end.row) { c0 = start.col; c1 = end.col + 1; }
    else if (i === start.row) { c0 = start.col; c1 = Infinity; }
    else if (i === end.row) { c0 = 0; c1 = end.col + 1; }
    else { c0 = 0; c1 = Infinity; }
    // The width bound is the row's own length: `highlightAnsiRange` stops there anyway, and passing a
    // number derived from the terminal would be wrong for a row rendered at a different width.
    rows[i] = highlightAnsiRange(rows[i], c0, c1, Infinity);
  }
  return rows;
}

// Truncate an ANSI string to exactly `width` visible columns (no padding).
function sliceAnsi(s, width) {
  const str = String(s);
  if (width <= 0) return '';
  let out = '';
  let col = 0;
  let i = 0;
  while (i < str.length) {
    if (str[i] === '\x1b') {
      const m = /^\x1b\[[0-9;?]*[a-zA-Z]/.exec(str.slice(i)) || /^\x1b\[[0-9;?]* [a-zA-Z]/.exec(str.slice(i));
      if (m) { out += m[0]; i += m[0].length; continue; }
    }
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = visualWidth(ch);
    if (col + cw > width) break;
    out += ch;
    col += cw;
    i += cp > 0xffff ? 2 : 1;
  }
  return out + (out.includes('\x1b') ? C.reset : '');
}

/** Add FAINT to the visible columns [from, to) of an ANSI row, leaving every cell's */
/** The background colour a cell carries, as `[r, g, b]`, or null when the cell has no */
function cellBg(cells, c) {
  const cell = cells[c];
  if (!cell) return null;
  let m = null;
  for (const hit of cell.style.matchAll(/48;(?:2;(\d+);(\d+);(\d+)|5;(\d+))/g)) m = hit;
  if (!m) return null;
  if (m[1] !== undefined) return [Number(m[1]), Number(m[2]), Number(m[3])];
// 256-colour index -> rgb. Only the two families a palette can plausibly use here: the
  const n = Number(m[4]);
  if (n >= 232 && n <= 255) {
    const v = 8 + (n - 232) * 10;
    return [v, v, v];
  }
  if (n >= 16 && n <= 231) {
    const c6 = (n - 16) / 36 | 0;
    const g6 = ((n - 16) % 36) / 6 | 0;
    const b6 = (n - 16) % 6;
    const step = (v) => (v === 0 ? 0 : 55 + v * 40);
    return [step(c6), step(g6), step(b6)];
  }
  return null;
}

// A CELL'S DIMMED STYLE DEPENDS ONLY ON ITS STYLE STRING AND `k`: NOT ON ITS COLUMN.
let dimCache = new Map();
let dimCacheKey = null;

export function dimRange(row, from, to, amount = 1) {
  if (to <= from) return row;
  const cells = parseCells(row);
// A 0.1 amount drives a fade: at 1 it is the full backdrop dim; below it the cell's
  const k = Math.max(0, Math.min(1, amount));
  if (!(k > 0)) return row;
  const full = k >= 1;
  // One generation per opacity. `Object.is` rather than `===` so NaN starts a generation
  // instead of comparing equal to itself and serving nothing.
  if (!Object.is(dimCacheKey, k)) { dimCache = new Map(); dimCacheKey = k; }
  for (let c = from; c < to && c < cells.length; c++) {
    // Prefix the cell's own style, so it keeps its colour and merely gains faint.
    const cell = cells[c];
    if (cell.style.includes(C.dim)) continue;
    // A cell whose style has already been resolved under this opacity reuses the answer
    // outright: no background scan, no fill strip, no colour maths.
    const memo = dimCache.get(cell.style);
    if (memo !== undefined) {
      if (memo !== cell.style) cells[c] = { ...cell, style: memo };
      continue;
    }
// `ESC[2m` fades the FOREGROUND only. A cell painted with a BACKGROUND: the context
    const bg = cellBg(cells, c);
    const faded = bg ? dimmedBg(bg) : '';
// ORDER MATTERS, and getting it wrong is invisible in a stripped-text check.
    const withoutFill = cell.style.replace(/\x1b\[48;(?:5;\d+|2;\d+;\d+;\d+)m/g, '');
// THE PAGE'S DIMMED FORM. The page colour is MOST of the backdrop, and `dimmedBg`
    const pageRgb = (() => {
      const pg = /48;2;(\d+);(\d+);(\d+)/.exec(C.bg);
      if (!pg) return null;
      const base = [Number(pg[1]), Number(pg[2]), Number(pg[3])];
      const toward = 1 - (1 - DIM_BACKGROUND_SCALE) * 0.55;
      return {
        base,
        dimmed: [Math.round(base[0] * toward), Math.round(base[1] * toward), Math.round(base[2] * toward)],
      };
    })();
    const atPage = pageRgb && (!bg || (bg[0] === pageRgb.base[0] && bg[1] === pageRgb.base[1] && bg[2] === pageRgb.base[2]));
// THE FULL DIM IS STATED IN COLOURS, NOT IN FAINT. A terminal that applies
    const dimmedFgOf = (style, kk) => {
      let fg = null;
      if (TRUECOLOR) for (const h of style.matchAll(/38;2;(\d+);(\d+);(\d+)/g)) fg = h;
      if (!fg) return '';
      const f = 1 - (1 - DIM_BACKGROUND_SCALE) * kk;
      return fgRgb(
        Math.round(Number(fg[1]) * f),
        Math.round(Number(fg[2]) * f),
        Math.round(Number(fg[3]) * f),
      );
    };
    const stripFg = (style) => style.replace(/\x1b\[38;2;(\d+);(\d+);(\d+)m/g, '');
    let style;
    if (full) {
      if (faded) {
        // The fill is already at its dimmed form. Restate a truecolor fg dimmed
        // alongside it; never add faint on top of a rewritten fill.
        const dfg = dimmedFgOf(cell.style, 1);
        const rest = dfg ? stripFg(withoutFill) : withoutFill;
        style = faded + (dfg ? dfg + rest : rest);
      } else if (atPage && pageRgb) {
        const dfg = dimmedFgOf(cell.style, 1);
        const rest = dfg ? stripFg(withoutFill) : withoutFill;
        style = bgRgb(pageRgb.dimmed[0], pageRgb.dimmed[1], pageRgb.dimmed[2]) + (dfg ? dfg + rest : rest);
      } else {
        style = cell.style + C.dim;
      }
    } else {
// A partial fade must CHANGE the cell, or the backdrop only has two states: 
      const fr = faded ? escRgb(faded, '48;2;') : null;
      let dimFill = bg && fr ? bgRgb(
        Math.round(fr[0] * k + bg[0] * (1 - k)),
        Math.round(fr[1] * k + bg[1] * (1 - k)),
        Math.round(fr[2] * k + bg[2] * (1 - k)),
      ) : '';
      if (!dimFill && TRUECOLOR && pageRgb) {
        const end = pageRgb.dimmed;
        const cur = bg || pageRgb.base;
        dimFill = bgRgb(
          Math.round(end[0] * k + cur[0] * (1 - k)),
          Math.round(end[1] * k + cur[1] * (1 - k)),
          Math.round(end[2] * k + cur[2] * (1 - k)),
        );
      }
      if (dimFill) {
        const dfg = dimmedFgOf(cell.style, k);
        style = dimFill + (dfg ? dfg + stripFg(withoutFill) : withoutFill);
      } else {
        style = faded ? faded + withoutFill : cell.style;
      }
    }
// Remember the answer for this style under this opacity, then paint the cell. The
    dimCache.set(cell.style, style);
    if (style !== cell.style) cells[c] = { ...cell, style };
  }
  return renderCells(cells);
}

/** Fade ONE cell toward the page colour by `opacity` (1 = fully opaque, 0 = invisible). */
function fadeCell(cell, opacity) {
  const k = Math.max(0, Math.min(1, opacity));
  if (k >= 1) return cell;
  const page = /48;2;(\d+);(\d+);(\d+)/.exec(C.bg);
  const pageBg = page ? [Number(page[1]), Number(page[2]), Number(page[3])] : [0, 0, 0];
  const mix = (a, b) => Math.round(a * k + b * (1 - k));
  let style = cell.style.replace(/\x1b\[48;2;(\d+);(\d+);(\d+)m/g, (m, r, g, b) =>
    TRUECOLOR ? bgRgb(mix(Number(r), pageBg[0]), mix(Number(g), pageBg[1]), mix(Number(b), pageBg[2])) : m);
  style = style.replace(/\x1b\[38;2;(\d+);(\d+);(\d+)m/g, (m, r, g, b) => {
    if (!TRUECOLOR) return m;
    const rr = mix(Number(r), pageBg[0]);
    const gg = mix(Number(g), pageBg[1]);
    const bb = mix(Number(b), pageBg[2]);
    return `\x1b[38;2;${rr};${gg};${bb}m`;
  });
  return { ...cell, style };
}

/** /** How far a background is pulled toward the page when the page dims. */
// HOW FAR A FILL RECEDES, as a fraction of ITS OWN DISTANCE FROM THE PAGE.
const DIM_BACKGROUND_SCALE = 0.55;
const DIM_BACKGROUND_FLOOR = 28;

/** The dimmed form of a background, or '' to leave it alone. */
function dimmedBg(rgb) {
  if (!TRUECOLOR) return '';
  // The page, parsed once per call: this runs per cell while a picker is open, and `C.bg` is a string.
  const page = /48;2;(\d+);(\d+);(\d+)/.exec(C.bg);
  if (!page) return '';
  const base = [Number(page[1]), Number(page[2]), Number(page[3])];
  // Move each channel the given fraction of the way from the fill to the page. A fill already AT the page comes
  // out unchanged, and the caller then leaves it alone rather than drawing a hole.
  const toward = (v, i) => Math.round(base[i] + (v - base[i]) * (1 - DIM_BACKGROUND_SCALE));
  const out = [toward(rgb[0], 0), toward(rgb[1], 1), toward(rgb[2], 2)];
  if (out[0] === rgb[0] && out[1] === rgb[1] && out[2] === rgb[2]) return '';
  return bgRgb(out[0], out[1], out[2]);
}

/** Replace the visible columns [from, to) of an ANSI row with blank cells, keeping every */
function blankRange(row, from, to) {
  if (to <= from) return row;
  const cells = parseCells(row);
// A WIDE glyph is one cell plus a continuation cell, and `renderCells` emits the
  for (let c = from; c < to && c < cells.length; c++) {
    let start = c;
    if (cells[c].cont) start = c - 1;
    if (start < 0) continue;
    cells[start] = { ch: ' ', style: '', blank: false };
    // The glyph's second column is inside the range, or it is not: either way it has
    // to go with the first, or the pair no longer accounts for two columns.
    if (cells[start + 1] && cells[start + 1].cont) {
      cells[start + 1] = { ch: ' ', style: '', blank: false };
    }
  }
  return renderCells(cells);
}

// ---- git status for the status line ----------------------------------------
const GIT_REFRESH_MS = 15000;

// Re-resolve the hover highlight against a FRESH frame.
const NO_HOVER_TINT = new Set(['composerRow', 'editor', 'panelBody', 'pickerBody']);

export function resolveHoverHit(state, hitboxes) {
  const m = state._lastMouse;
  if (!m) return null;
  const row = (m.row || 1) - 1;
  const col = (m.col || 1) - 1;
  const boxes = hitboxes || state._hitboxes || [];
  for (let i = boxes.length - 1; i >= 0; i--) {
    const hb = boxes[i];
    if (hb.row !== row) continue;
    if (col < hb.col0 || col > hb.col1) continue;
    if (NO_HOVER_TINT.has(hb.kind)) return null;
// `kind` travels with the hit: the hover tint only needs the span, but a hit that has
    return { row: hb.row, col0: hb.col0, col1: hb.col1, kind: hb.kind, data: hb.data };
  }
  return null;
}

export function refreshGitInfo(state, opts = {}) {
  const cwd = state.cwd || state.workspace || '';
  if (!cwd) return;
  const now = Date.now();
  const force = opts.force === true;
// Mid-turn the agent is about to write more files, so a POLL would only produce a value that is
  if (!force && state.running) return;
  state._gitCwd = cwd;
  state._gitAt = now;
// ASYNC: does not block the caller. On the startup path this is what lets the
  const seq = (state._gitSeq = (state._gitSeq || 0) + 1);
  gitmod.statuslineInfoAsync(cwd)
    .then((info) => {
      if (state._gitSeq !== seq) return;      // superseded by a newer refresh
      state._gitInfo = info;
      if (typeof state._requestRender === 'function') state._requestRender();
    })
    .catch(() => {
      if (state._gitSeq !== seq) return;
      state._gitInfo = null;   // a git failure must never break rendering
      if (typeof state._requestRender === 'function') state._requestRender();
    });
}

/** The same breakdown in the shape the bar draws it, CACHED. */
export function contextSegments(state, cfg) {
  const msgs = (state.session && state.session.messages) || [];
// The system prompt is assembled fresh each turn and deliberately kept OUT of
  const hasSystemMsg = msgs.some((m) => m && m.role === 'system');
  const sysText = (!hasSystemMsg && typeof state.turnSystemPrompt === 'string') ? state.turnSystemPrompt : '';
  const priced = sysText ? [{ role: 'system', content: sysText }, ...msgs] : msgs;
  const total = state.ctxTokens || 0;
  const key = `${msgs.length}:${total}:${state.rounds || 0}:${sysText.length}`;
  const hit = state._ctxSegs;
  if (hit && hit.key === key) return hit.segments;

  const { byRole } = contextBreakdown({ messages: priced }, cfg);
// Reasoning is not a session message: `agent.js` keeps it out of `messages` because it
  const counted = byRole.system + byRole.user + byRole.assistant + byRole.tool + byRole.other;
// The gauge's total and the sum of the per-message estimates are NOT the same number, and
  const scale = counted > 0 && total > counted ? total / counted : 1;
  const share = (n) => Math.round(n * scale);
  const conversation = share(byRole.system) + share(byRole.user) + share(byRole.assistant)
    + share(byRole.tool) + share(byRole.other);
  const segments = {
    system: share(byRole.system),
    prompt: share(byRole.user),
    assistant: share(byRole.assistant),
    thinking: state.seenThinking ? Math.max(0, total - conversation) : 0,
    tools: share(byRole.tool) + share(byRole.other),
  };
  state._ctxSegs = { key, segments };
  return segments;
}

// ---- pure frame composer (no TTY side effects) ----
/** The selected COLUMN RANGE on text line `idx`, or null when that line has none. */
function editorSelectionOnLine(ed, idx) {

  const sel = ed && ed.sel;

  if (!sel || !sel.anchor || !sel.head) return null;

  const a = sel.anchor;

  const h = sel.head;

  // Normalise so `top` is the earlier line regardless of which way the drag went.

  const top = a.row <= h.row ? a : h;

  const bot = a.row <= h.row ? h : a;

  if (idx < top.row || idx > bot.row) return null;

  const lineLen = String((ed.text.split("\n")[idx]) || "").length;

  const from = idx === top.row ? top.col : 0;

  const to = idx === bot.row ? bot.col : lineLen;

  return { from: Math.min(from, to), to: Math.max(from, to) };
}

/** The last row in `chat` that satisfies `pred`, or undefined. */
function findLastIn(chat, pred) {
  for (let i = chat.length - 1; i >= 0; i--) if (pred(chat[i])) return chat[i];
  return undefined;
}

/** The current turn as PLAIN TEXT: from the most recent user prompt to the tail, ready for the */
function turnPlainText(chat, workspace) {
  const list = Array.isArray(chat) ? chat : [];
  let from = list.length - 1;
  while (from >= 0 && !(list[from] && list[from].role === 'user')) from--;
  const slice = from >= 0 ? list.slice(from) : list.slice(-12);
  const plain = (s) => stripAnsi(String(s == null ? '' : s));
  const parts = [];
  for (const m of slice) {
    if (!m || !m.role) continue;
    if (m.role === 'user' || m.role === 'steer' || m.role === 'queued') parts.push(plain(m.text));
    else if (m.role === 'assistant') { const t = plain(m.text); if (t) parts.push(t); }
    else if (m.role === 'tool') {
      const line = formatToolLine(m, workspace, 0, 0, 'cosine', false, false, 0);
      if (line) parts.push(plain(line));
    } else if (m.role === 'system' && m.text && !String(m.text).startsWith('[turn took')) {
      parts.push(plain(m.text));
    }
  }
  return parts.filter(Boolean).join('\n\n');
}

/** Row-hash anchor-stability report between two painted frames, for diagnoses only. */
export function anchorStability(prev, cur) {
  if (!prev || !cur) return null;
  if (prev.width !== cur.width || prev.scroll !== cur.scroll || prev.following !== cur.following) return null;
  const a = prev.hashes, b = cur.hashes;
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) return null;
  // Vote on the offset that maps old rows to new ones. Blank rows (hash 0) never vote.
  const votes = new Map();
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    for (let j = 0; j < b.length; j++) {
      if (b[j] === a[i]) {
        const off = j - i;
        votes.set(off, (votes.get(off) || 0) + 1);
      }
    }
  }
  let shift = 0;
  let best = 0;
  for (const [off, n] of votes) if (n > best) { best = n; shift = off; }
  let displaced = 0, appeared = 0, vanished = 0, survived = 0;
  for (let i = 0; i < b.length; i++) {
    if (!b[i]) continue;
    const old = b[i];
    const at = i - shift;
    if (at >= 0 && at < a.length && a[at] === old) survived++;
    else if (a.includes(old)) displaced++;
    else appeared++;
  }
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    const at = i + shift;
    if (at < 0 || at >= b.length || b[at] !== a[i]) vanished++;
  }
  return {
    shift, survived, displaced, appeared, vanished,
    // A big single-frame insertion is what a reader sees as a POP; a mass vanish is a reflow.
    pop: appeared >= 5 && survived < appeared,
    reflow: a.filter(Boolean).length >= 8 && survived < a.filter(Boolean).length * 0.5,
  };
}

/** Hash a painted row to a small integer for `anchorStability` (blank rows hash 0). */
export function rowHash(row) {
  const s = stripAnsi(String(row == null ? '' : row)).trim();
  if (!s) return 0;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

/** The colour a notice is drawn in: its own kind colour, flat. The entrance/exit motion */
const NOTICE_LIFE_MS = 4000;
const NOTICE_OUT_MS = 250;
function noticeFade(state) {
  return state.noticeKind === 'error' ? C.red : C.gray;
}

/** The notice text as far as it has typed out: the same 1000ms typewriter reveal the */
function noticeTyped(state) {
  const text = state.notice || '';
  const at = Number(state._noticeAt) || 0;
  if (!at) return text;
  const elapsed = Date.now() - at;
  if (elapsed < 0 || reducedMotionOn(state)) return text;
  const n = text.length;
  if (!n) return text;
  // Entrance: the boot typewriter's 1000ms reveal, left to right.
  if (elapsed < TYPEWRITER_MS) return text.slice(0, typewriterCount(elapsed, n, TYPEWRITER_MS, false));
// Exit: the REVERSE typewriter. As the last NOTICE_OUT_MS of the life elapses the
  const left = NOTICE_LIFE_MS - elapsed;
  if (left < NOTICE_OUT_MS) {
    return text.slice(0, typewriterCount(Math.max(0, left), n, NOTICE_OUT_MS, false));
  }
  return text;
}

// THE BOOT REVEAL: every text row fades IN over this many milliseconds of the first
const BOOT_TYPEWRITER_MS = 250;
const BOOT_EXIT_MS = 250;
function bootReveal(padded, state, skipRange) {
// THE STAMP IS TAKEN HERE, NOT AT STARTUP. Building the first frame of a long
  if (state && state._bootArm) { state._bootArm = false; state._bootAt = Date.now(); }
  const exitAt = Number(state && state._bootExitAt) || 0;
  const at = Number(state && state._bootAt) || 0;
  if (exitAt) {
    // THE OUT: the same blend reversed, LINEARLY: an eased curve front-loads the
    // change so the screen looks unchanged and then snaps at the end.
    const left = BOOT_EXIT_MS - (Date.now() - exitAt);
// THE FADE ENDS DARK. Returning the un-faded frame the moment the window closed drew
    if (left <= 0 && !state._quitting) { state._bootExitAt = 0; return padded; }
    const k = Math.max(0, Math.min(1, left / BOOT_EXIT_MS));
    const out = padded.slice();
    for (let i = 0; i < out.length; i++) {
      if (skipRange && i >= skipRange.from && i <= skipRange.to) continue;
      const row = out[i];
      if (isImageRow(row)) continue;
      const cells = parseCells(row).map((c) => fadeCell(c, k));
      out[i] = renderCells(cells);
    }
    return out;
  }
  if (!at || reducedMotionOn(state)) return padded;
  const elapsed = Date.now() - at;
  if (elapsed >= BOOT_TYPEWRITER_MS) return padded;
  // LINEAR: out-cubic put 74% of the fade in the first 90ms, which read as a snap
  // rather than a 250ms fade.
  const k = Math.max(0, Math.min(1, elapsed / BOOT_TYPEWRITER_MS));
  const out = padded.slice();
  for (let i = 0; i < out.length; i++) {
    // A CONTINUED/RESUMED SESSION leaves the composer untouched: only the transcript,
    // title and statusline fade in; the input block stays fully drawn from frame 0.
    if (skipRange && i >= skipRange.from && i <= skipRange.to) continue;
    const row = out[i];
    if (isImageRow(row)) continue;
    const cells = parseCells(row).map((c) => fadeCell(c, k));
    out[i] = renderCells(cells);
  }
  return out;
}

// A chrome surface that has just appeared (the `/` menu, the `@` list) slides into
const ENTER_SLIDE_MS = 250;
const ENTER_SLIDE_ROWS = 2;
/** Rows to offset a chrome surface that has just opened. */
function enterSlide(stamp, state) {
  const at = Number(stamp) || 0;
  if (!at || reducedMotionOn(state)) return 0;
  const elapsed = Date.now() - at;
  if (elapsed < 0 || elapsed >= ENTER_SLIDE_MS) return 0;
  return Math.max(0, Math.round((1 - easeOut(elapsed, ENTER_SLIDE_MS, 'out-cubic')) * ENTER_SLIDE_ROWS));
}

// THE PICKER CARD FADES, IT DOES NOT SLIDE. A 0.1 opacity tween retained on the state:
const PICKER_RISE_MS = 250;
const PICKER_FALL_MS = 250;
function pickerOpacity(state, live) {
  if (reducedMotionOn(state)) return live ? 1 : 0;
  const rec = state._pickerTween;
// NO TWEEN = SETTLED. A live card the user is reading sits at full opacity; a ghost
  if (!rec) return live ? 1 : 0;
  if (rec.from == null) rec.from = live ? 0 : 1;
  if (rec.to == null) rec.to = live ? 1 : 0;
  const now = Date.now();
  const done = now >= rec.at + Math.max(1, rec.dur);
  if (done) {
    const landed = rec.to == null ? 0 : rec.to;
    state._pickerTween = null;
    if (!live) state._pickerGhost = null;
    return landed;
  }
  return Math.max(0, Math.min(1, tweenValue(rec, now)));
}
// TRUE WHILE A DISMISSED CARD IS STILL FADING. The ghost counts as an overlay (dimmed
function pickerFalling(state) {
  if (!state._pickerGhost) return false;
  if (reducedMotionOn(state)) return false;
  const rec = state._pickerTween;
  if (!rec) return false;
  if (rec.to == null) return true;   // a fade-out settles inside the next frame
  return tweenLive(rec, Date.now());
}

// A chrome surface that has just opened (the `/` menu, the `@` list, a panel) ANIMATES ITS ROWS
const LIST_OPEN_MS = 250;
function listOpenCap(state, full, stamp, key = 'list') {
  const n = Math.max(0, Math.round(full) || 0);
  if (!n || reducedMotionOn(state)) return n;
  const bag = state._listTween || (state._listTween = {});
  const now = Date.now();
  const at = Number(stamp) || 0;
  let rec = bag[key];
// THE STAMP IS THE CLOCK, NOT THE TWEEN. `refreshMenu` re-stamps `_menuOpenAt` every
  if (!rec || rec.to !== n || at && Math.abs(rec.openStamp - at) > 1) {
    rec = at && now - at < LIST_OPEN_MS
      ? { from: 0, to: n, at, dur: LIST_OPEN_MS, openStamp: at }
      : { from: n, to: n, at: now - LIST_OPEN_MS, dur: LIST_OPEN_MS, openStamp: at };
  }
  bag[key] = rec;
  return Math.max(0, Math.min(n, Math.floor(tweenValue(rec, now))));
}

/** The transcript a NEW session opens with. */
export function startupChat(width, opts = {}) {
  let w = 0;
  try { w = Number(width) || process.stdout.columns || 80; } catch { w = 80; }
// THE COLOUR IS PAINTED HERE, into the text. `rich` is the role that passes text through untouched, which is
  const art = bannerLines(
    w,
    (s) => C.cyan + s + C.reset,
    (s) => C.cyanDeep + s + C.reset,
  ).join('\n');
  if (!stripAnsi(art).trim()) return [];
  // A blank line above the wordmark, so it does not touch the top edge of the terminal.
  const rows = ['', art];

// THE NAME, AND WHAT THIS SESSION IS: version, model, directory.
  const cfg = opts.cfg || {};
  const name = 'HNCode';
  const version = opts.version || VERSION;
  // A blank row between the mark and the name, so the wordmark reads as artwork and the name as its caption.
  rows.push('');
  // THE THREE LINES SHARE A RULE, the way a Markdown blockquote does: the bar takes the theme colour and the text
  // stays quiet, so the block reads as one annotation about the session rather than as three unrelated lines.
  const line = (text) => C.cyan + '▍ ' + C.reset + text;
// A LIGHT GREY, bold: the annotations below are `C.gray`, so this is one step brighter than them and reads as
  rows.push(line(C.bold + C.heading + name + C.reset + ' ' + C.gray + 'v' + version + C.reset));

  const model = modelLabel(cfg) || uiText('(no model)');
  // The effort is only meaningful when the model reasons; showing "off" for a model that never thinks is noise.
  const effort = cfg.reasoning && cfg.effort && cfg.effort !== 'off' ? ` (${cfg.effort})` : '';
  rows.push(line(C.gray + uiText('Model: ') + model + effort + C.reset));

  const dir = opts.workspace || cfg.workspace || '';
  if (dir) rows.push(line(C.gray + dir + C.reset));
  rows.push('');
  // One tip on the welcome card: nothing else is on screen yet and the user has not
  // typed, so it gets read here before it joins the rotating status-row tips.
  if (TIPS.length) {
    const i = Math.floor(Math.random() * TIPS.length);
    rows.push(C.gray + uiText(stripTipPrefix(TIPS[i])) + C.reset);
  }
  return [{ role: 'rich', text: rows.join('\n') }];
}

export function composeFrame(state, cols, rows) {
  const w = Math.max(20, cols | 0);
  const h = Math.max(12, rows | 0);
  // HOVER FADES: every hover highlight is an amount 0..1 eased per target; the ticker
  // keeps repainting while one is still moving (see `tweensLive` in startTUI).
  const reduced = reducedMotionOn(state);
  const hAmt = (key, on) => (reduced ? (on ? 1 : 0) : hoverAmount(state, key, on));
// THE LIST SLIDES DOWN ON DISMISS: clearing `menuOpen`/`mentionOpen` used to drop the
  const syncGhost = (key, open, items, sel, offset, extra) => {
    const ghostKey = '_' + key + 'Ghost';
    const closeKey = '_' + key + 'CloseAt';
    const snapKey = '_' + key + 'Snap';
    const g = state[ghostKey];
    if (open && items && items.length) {
      // settled list: remember the window a later dismissal has to slide away
      state[snapKey] = { items: items.slice(), sel, offset, ...extra };
      state[ghostKey] = null;
      state[closeKey] = 0;
      return null;
    }
    if (!open) {
      if (!g && state[snapKey]) {
        state[ghostKey] = state[snapKey];
        state[closeKey] = Date.now();
      }
      if (state[ghostKey]) {
        const at = Number(state[closeKey]) || 0;
        if (Date.now() - at >= LIST_OPEN_MS) {
          state[ghostKey] = null;
          state[closeKey] = 0;
          state[snapKey] = null;
          return null;
        }
        return { snap: state[ghostKey], closeAt: at };
      }
    }
    return null;
  };
  const menuGhost = syncGhost('menu', state.menuOpen, state.menuList, state.menuSel || 0, state.menuOffset || 0, {});
  const mentionGhost = syncGhost('mention', state.mentionOpen, state.mentionList, state.mentionSel || 0, state.mentionOffset || 0, {});
// NOTE: no git call here. The render path only READS state._gitInfo; refreshing
  const takeoverFrame = (lines, hbs) => {
// Resolve from the POINTER, not from `state.hoverHit`: each takeover records
    const hv = resolveHoverHit(state, hbs);
    if (hv && hv.row >= 0 && hv.row < lines.length) {
      const amt = reducedMotionOn(state) ? 1 : hoverAmount(state, 'hover', true);
      lines[hv.row] = tintRange(lines[hv.row], hv.col0, hv.col1 + 1, amt);
    }
    return { ansi: '', lines, cursor: { row: 0, col: 0 }, cursorVisible: false,
             width: w, height: h, cursorRow: 0, cursorCol: 0, cursorShape: hideCursor(),
             hitboxes: hbs, composerMeta: [] };
  };
  if (state.tasksViewer) {
    const lines = renderTaskOutputViewer(state.tasksViewer, w, h);
    return takeoverFrame(lines, []);
  }
  if (state.tasksPanel) {
    const lines = renderTasksBrowser(state.tasksPanel, w, h);
    // The browser records its own click targets; the shape matches what hitAt()
    // expects, so the generic dispatch works unchanged.
    return takeoverFrame(lines, (state.tasksPanel._taskHits || []).slice());
  }
  // The team panel: the roster, each member's traffic, and a composer. A full-screen
  // takeover like the tasks browser, so it follows the same shape.
  if (state.teamPanel) {
    return takeoverFrame(renderTeamPanel(state.teamPanel, w, h), []);
  }
  // The /skills and /plugins manager is a full-screen takeover like the browser above.
  if (state.registryBrowser) {
    const lines = renderRegistryBrowser(state.registryBrowser, w, h);
    return takeoverFrame(lines, (state.registryBrowser._regHits || []).slice());
  }

  // The file tree browser (/files) is another takeover. It re-renders from ITS OWN state
  // every frame, so a directory opened with the arrows is reflected immediately.
  if (state.fileTree) {
    const ctx = state.fileTree;
    const rows = visibleRows(ctx.root, ctx.expanded);
    const view = renderTree({
      root: ctx.root, rows, sel: ctx.sel, scroll: ctx.scroll,
      width: w, height: h, filter: ctx.filter, expandedSet: ctx.expanded,
    });
    // Remember what was drawn: the key handler needs the same `rows` this frame used, or
    // an arrow or a click would act on a list the user is not looking at.
    ctx._rows = rows;
    ctx.sel = view.sel;
    ctx.scroll = view.scroll;
    return takeoverFrame(view.lines, []);
  }
  const insideW = Math.max(0, w - 2);

// A full-screen overlay: it takes the whole body and the composer is hidden.
  const ghostPicker = pickerFalling(state);
  const dialog = state.editor || state.picker || state.form || state.panel
    || (ghostPicker ? {} : null);

// TRUE TAKEOVER: an overlay that owns the whole body and REPLACES the composer.
const takeover = state.editor || state.panel || null;

  // ---- geometry ----
  const composer = composerLayout(state, insideW);
  // codex-rust typing preview: a held first char, paste-burst flicker suppression
  // still paints, so normal typing never flashes blank for one frame.
  const heldPreview = (state.pasteBurst && state.pasteBurst.heldChar()) || '';
  // Cap the input box height so a long paste cannot push the transcript off screen; scroll
  // the window to keep the caret's row inside it.
  const COMPOSER_MAX_ROWS = 8;
  state._composerScroll = Math.max(
    0,
    Math.min(Math.max(0, composer.rows.length - COMPOSER_MAX_ROWS), state._composerScroll || 0),
  );
  if (composer.caretRow < (state._composerScroll || 0)) state._composerScroll = composer.caretRow;
  else if (composer.caretRow >= (state._composerScroll || 0) + COMPOSER_MAX_ROWS) {
    state._composerScroll = composer.caretRow - COMPOSER_MAX_ROWS + 1;
  }
  const composerShown = Math.min(composer.rows.length, COMPOSER_MAX_ROWS);
  // +2 for the two separator rules bounding the input.
  const composerBoxH = takeover ? 0 : composerShown + 2;
// A CLOSED LIST STILL OCCUPIES ROWS WHILE ITS GHOST SLIDES DOWN; the same count has
  const ghostRows = (g, key) => {
    if (!g || !g.snap || !g.snap.items || !g.snap.items.length) return 0;
    const n = Math.min(g.snap.items.length, MAX_MENU) + 1;
    const bag = state._listTween || (state._listTween = {});
    const now = Date.now();
    const gk = key + 'Ghost';
    let rec = bag[gk];
    const expiry = Number(g.closeAt) + LIST_OPEN_MS;
// THE CLOSE STAMP IS THE CLOCK. `syncGhost` re-stamps `_menuCloseAt` on every
    const fresh = !rec || Math.abs((rec.closeStamp || 0) - Number(g.closeAt)) > 1;
    if (fresh) {
      const remain = Math.max(0, 1 - (now - Number(g.closeAt)) / LIST_OPEN_MS);
      rec = { from: Math.ceil(n * remain), to: 0, at: now, dur: Math.max(1, expiry - now), kind: 'in-cubic', closeStamp: Number(g.closeAt) };
    } else if (rec.to !== 0) {
      rec = tweenTo(rec, 0, now, Math.max(1, expiry - now), 'in-cubic');
      rec.closeStamp = Number(g.closeAt);
    }
    bag[gk] = rec;
    return Math.max(0, Math.min(n, Math.round(tweenValue(rec, now))));
  };
  const menuItems = takeover ? 0
    : (state.menuOpen && state.menuList.length)
      ? listOpenCap(state, Math.min(state.menuList.length, MAX_MENU) + 1, state._menuOpenAt, 'menu')
      : ghostRows(menuGhost, 'menu');
  // The notice no longer reserves a row: it is drawn ON the context row (see the
  // bottom of this function), so `noticeH` only selects the colour there.
const noticeH = state.notice ? 1 : 0;
// The confirm prompt now works the way the notice above it does: drawn ON the context row,
  const confirmH = 0;
  const workingH = (!takeover && state.running) ? 1 : 0;
// The todo and queue panels sit directly above the composer, so they stay visible
const todoCompact = !takeover && h < 18 && !!(state.todos && state.todos.length);
const todoH = takeover || todoCompact ? 0 : todoPanelHeight(state);
const queueH = takeover ? 0 : queuePanelHeight(state);
  // The side-thread box takes its rows OUT of the transcript, the same way the queue
  // panel does: otherwise it would overlap the chat.
  const btwH = (!takeover && state.btwPanel && state.btwPanel.turns && state.btwPanel.turns.length)
    ? btwPanelHeight(state, h, insideW)
    : 0;
// The question box is chrome above the composer, so its rows must come OUT of
  const mentionItems = takeover ? 0
    : (state.mentionOpen && state.mentionList.length)
      ? listOpenCap(state, Math.min(state.mentionList.length, MAX_MENU) + 1, state._mentionOpenAt, 'mention')
      : ghostRows(mentionGhost, 'mention');
  const chromeH = todoH + queueH + btwH + workingH + composerBoxH + menuItems + mentionItems + STATUS_H + CTX_H;
// NOTE the extra `- 1`: `bodyH` below is clamped to a MINIMUM of 1 row, so that
  const questionH = (!takeover && state.question)
    ? Math.min(questionBoxHeight(state, insideW), Math.max(1, h - chromeH - 1))
    : 0;
  const bottomH = chromeH + questionH;
// THE TITLE BAND IS AS TALL AS ITS NAME, plus the rule.
  const titleRoom = takeover ? 0 : Math.max(1, wrapWords(String(state.sessionTitle || '').trim() || 'Untitled', Math.max(1, w - 1)).length);
  const titleMax = takeover ? 0 : Math.max(1, Math.min(titleRoom + 1, h - bottomH - 1));
  // `title_display` off means the band takes NO rows: reserving them and drawing nothing would leave a blank
  // strip at the top of every frame, and the transcript is what should have that space.
  const topH = takeover || state.titleDisplay === false
    ? 0
    : Math.max(2, Math.min(titleMax, (state.titleRows || titleRoom) + 1));
  const bodyH = Math.max(1, h - bottomH - topH);

  const lines = [];
  const body = [];    // the whole transcript; `lines` receives the window onto it
  let dialogCaret = null;
  // The AskUserQuestion box's free-text caret, recorded as an absolute frame row
  // (the box sits mid-frame, not at the top), corrected with topPad/topTrim below.
  let questionCaret = null;
  const hits = [];
  const addHit = (row, col0, col1, hit) => hits.push({ row, col0, col1, ...hit });
// THE TITLE BAND GOES FIRST: before the transcript, so it sits at the very top and takes no part in the top trim.
  if (topH && !state.editor && !state.panel) {
    const band = renderTitleBar(state, w, hAmt('title', state.titleHover), topH - 1);
    const titleTop = lines.length;
    for (let r = 0; r < band.length - 1; r++) addHit(titleTop + r, 0, w - 1, { kind: 'titleBar' });
    addHit(titleTop + band.length - 1, 0, w - 1, { kind: 'titleResize' });
    for (const l of band) lines.push(l);
  }
// Built by the picker branch below and PAINTED after the chat body, so the
  let pickerOverlay = null;
  // Where the picker card landed, so the whole frame can be dimmed once every row
  // exists, the status line and context row are pushed after the card is drawn.
  let pickerCard = null;
// The card's first and last BODY-relative rows, set when the overlay is placed
  let overlayCardRows = null;
// The FORM's card spec, when one is open. /provider and /model editing open a form,
  let popupCard = null;
  // Composition-time row where the chat body starts, set when it is drawn.
  let chatOrigin = null;
// Cleared every frame: the body records its origin only when it is actually
  state._bodyScreenTop = null;


  if (state.editor) {
    // A simple modal multiline editor: the text, a caret we draw ourselves, and a
    // key hint. Ctrl+S saves, Esc cancels. The view follows the caret.
    const ed = state.editor;
    const rule = col('─'.repeat(w), C.border);
    const textLines = ed.text.split('\n');
// The title is CLAMPED to one row. An overlong title (e.g. /personal's, which
    lines.push(col(fitAnsi(ed.title || uiText('Edit'), w), C.cyan + C.bold));
    lines.push(rule);
    const hint = ed.hint || 'Ctrl+S save · Esc cancel · Enter newline';
    // Clamped like the title: an overlong hint would wrap on screen and shift the
    // body the same way.
    lines.push(col(fitAnsi(hint, w), C.gray));
    lines.push('');
// Viewport height for the editor body. The editor's own rows are:
    const edFixed = ed.notice ? 7 : 6;
    const viewH = Math.max(1, bodyH - edFixed);
    // Keep the caret row in view.
    let top = Math.max(0, ed.top || 0);
    if (ed.caretRow < top) top = ed.caretRow;
    if (ed.caretRow >= top + viewH) top = ed.caretRow - viewH + 1;
    ed.top = top;
    for (let i = 0; i < viewH; i++) {
      const idx = top + i;
      const txt = idx < textLines.length ? expandTabs(textLines[idx]) : '';
      const span = editorSelectionOnLine(ed, idx);
      if (span && span.to > span.from) {
        const before = txt.slice(0, span.from);
        const mid = txt.slice(span.from, span.to);
        const after = txt.slice(span.to);
        const fitted = fitAnsi(before + mid + after, w);
        // Re-split after fitting: `fitAnsi` may have cut the row, so the boundaries are re-derived from the
        // fitted text rather than assumed.
        const b = fitted.slice(0, Math.min(before.length, fitted.length));
        const m = fitted.slice(b.length, Math.min(before.length + mid.length, fitted.length));
        const a = fitted.slice(b.length + m.length);
        lines.push(col(b, C.white) + col(m, C.selBg) + col(a, C.white));
      } else {
        lines.push(col(fitAnsi(txt, w), C.white));
      }
// Mouse click on this body row moves the caret to that line. The payload is
      addHit(lines.length - 1, 0, w - 1, { kind: 'editor', line: idx });
    }
    lines.push(col(fitAnsi(`  line ${ed.caretRow + 1}/${textLines.length} · ${textLines.length} lines`, w), C.gray));
    if (ed.notice) lines.push(col(fitAnsi('  ' + ed.notice, w), ed.noticeKind === 'error' ? C.red : C.green));
    lines.push(rule);
// Caret position = caret column within the visible window. The `+ 4` is the
    dialogCaret = {
      row: 4 + Math.max(0, Math.min(viewH - 1, ed.caretRow - top)),
      col: Math.min(w - 1, visualCol(expandTabs(textLines[ed.caretRow] || '').slice(0, ed.caretCol))),
    };
    while (lines.length < bodyH) lines.push(' '.repeat(w));
  } else if (state.panel) {
    const p = state.panel;
    const rule = col('─'.repeat(w), C.border);
    const bodyLines = p.lines || [];
    const viewH = Math.max(1, bodyH - 5);
    const maxTop = Math.max(0, bodyLines.length - viewH);
    const top = Math.min(maxTop, Math.max(0, p.top || 0));
    const panelTop = lines.length;   // first row of the panel (its title)
    lines.push(col(p.title || '', C.cyan + C.bold));
    lines.push(rule);
    for (let i = 0; i < viewH; i++) {
      const idx = top + i;
      lines.push(col(fitAnsi(idx < bodyLines.length ? bodyLines[idx] : '', w), C.white));
    }
    const up = top > 0 ? '▲' : ' ';
    const down = top + viewH < bodyLines.length ? `▼ ${bodyLines.length - top - viewH} more` : '';
    lines.push(col(fitAnsi(`  ${up} ${down}`, w), C.gray));
    lines.push(col('Esc close · ↑/↓ scroll', C.gray));
    lines.push(rule);
// A hitbox for EVERY rendered row of the panel. A click INSIDE the panel must
    for (let r = panelTop; r < lines.length; r++) addHit(r, 0, w - 1, { kind: 'panelBody' });
    while (lines.length < bodyH) lines.push(' '.repeat(w));
  } else if (state.form) {
    const f = state.form;
// A rule row starts as a SENTINEL, exactly as in the picker: the popup box is
    const RULE = { __rule: true };
    const fields = f.fields || [];
// An optional DESCRIPTION under the title, wrapped to the box. /settings uses it: the
    const body = [col(f.title || '', C.cyan + C.bold)];
    if (f.note) {
// `cols`, not `innerW`: the card's own width is decided later, in the overlay step, and
      for (const l of wrapWords(f.note, Math.max(20, cols - 8))) body.push(col(l, C.gray));
    }
    body.push(RULE, '');
    const fieldBodyRows = [];
    // A form with no fields is a pure chooser. The Type row below is then the whole form, and
    // the cursor starts there rather than on a field that does not exist.
    if (!f.hideFields) fields.forEach((field, i) => {
        const active = i === f.fieldIdx;
        const label = col((uiText(field.label) + ':').padEnd(f.labelW + 1), active ? C.cyan : C.gray);
        const shown = active ? renderFieldValue(field, true) : renderFieldValue(field, false);
        fieldBodyRows.push(body.length);
        body.push(label + shown);
        if (i === f.fieldIdx) dialogCaret = { row: body.length - 1, col: visualCol(label) + fieldCaretCol(field, active) };
    });
    let typeBodyRow = -1;
    let typeOpts = [];
    if (!f.hideType) {
      body.push('');
// "OpenAI Responses" sits right after "OpenAI" and maps to the Responses API
      const types = (f.types && f.types.length) ? f.types : PROTOCOL_TYPES;
      const typeActive = f.fieldIdx === fields.length;
      const labelW = visualCol(`${f.typeLabel}:`.padEnd(f.labelW + 1));
// THE OPTIONS START AFTER THE LABEL. `typeLabel` renders `padEnd(f.labelW + 1)`: 
      let colCursor = labelW + 1;
      typeOpts = types.map((t) => {
        const brick = (t === f.type && typeActive ? '> ' : '') + t;
        const cw = visualCol(brick);
        const rec = { opt: t, colStart: colCursor, colEnd: colCursor + cw };
        colCursor += cw + 2;
        return rec;
      });
      const typeStr = types.map((t) => t === f.type
        ? col((typeActive ? '> ' : '') + t, typeActive ? (C.cyan + C.bold) : C.cyan)
        : col(t, C.gray)).join('  ');
      const typeLabel = col(`${uiText(f.typeLabel)}:`.padEnd(f.labelW + 1), typeActive ? C.cyan : C.gray);
      const typeHint = f.type ? '' : col(uiText('  ← choose'), C.yellow);
      body.push(typeLabel + typeStr + typeHint);
      typeBodyRow = body.length - 1;
    }
    body.push('');
    body.push(col(f.hint ? uiText(f.hint) : uiText('Tab next field · Enter submit · Esc cancel'), C.gray));
    body.push(RULE);
// The form is a POPUP, like the picker: it used to be a full-screen takeover,
    popupCard = { body, fieldBodyRows, typeBodyRow, typeOpts, anchor: null };
  }
// THE GHOST CARD: a dismissed picker is captured under `state._pickerGhost` so it can drop
  if (!state.picker && state._pickerGhost) pickerOpacity(state, false);
  const pickerBody = state.picker
    ? state.picker
    : (pickerFalling(state) ? state._pickerGhost : null);
  if (pickerBody) {
    const pick = pickerBody;
    const query = state.picker ? (state.pickerQuery || '') : (pick._query || '');
    const list = state.picker
      ? pickerFiltered(state)
      : (pick._items || []);
    const selIdx = Math.max(0, Math.min(list.length - 1, pick.sel || 0));
// A rule row starts as a SENTINEL: the popup box is narrower than the
    const RULE = { __rule: true };
    const hintText = pick.hint || tr('tui.hint.navSelect', '↑↓ navigate · Enter select · Esc cancel');
// THE HEADER IS ONE ROW: title, and the live query when searching. The old header
    const body = [];
    let pickCaret = null;
    if (pick.searchable !== false && query) {
      // Searching: the query IS the title line, in the accent, with the caret after it.
      body.push(col(pick.title || '', C.cyan + C.bold) + col('  ', C.gray) + col(query, C.white));
      pickCaret = { row: 0, col: visualCol(pick.title || '') + 2 + visualCol(query) };
    } else if (pick.searchable !== false) {
      body.push(col(pick.title || '', C.cyan + C.bold)
        + col('  ' + tr('tui.hint.typeToSearch', 'type to search'), C.gray));
    } else {
      body.push(col(pick.title || '', C.cyan + C.bold));
    }
// Category tabs (if the picker defines them): "All" + one per group.
    let catBodyRow = -1;
    const catTabs = [];
    if (pick.categories && pick.categories.length > 1) {
      const allItems = pick.items || [];
      const cats = pick.categories;
      catBodyRow = body.length;
      body.push({
        __categories: true,
        active: (state.picker ? state.pickerCategory : pick._category) || cats[0],
        segments: cats.map((name, ci) => ({
          label: name,
          // Item count, so a tab says how much is behind it.
          count: ci === 0
            ? allItems.filter((it) => !it.action).length   // "All" = every non-action item
            : allItems.filter((it) => it.category === name).length,
        })),
// Filled in by the overlay: `{ label, row, colStart, colEnd }` per tab, with `row`
        tabs: catTabs,
        rows: [],
      });
    }
    body.push(RULE);
// RULE becomes ONE blank spacer row in the overlay, there is no frame to draw, so
    const tailRows = (() => {
      let n = 0;
      // description: blank separator + up to 3 wrapped lines
      if (typeof pick.hintFor === 'function') {
        const d = list[selIdx] ? pick.hintFor(list[selIdx]) : '';
        if (d) n += 1 + Math.min(3, wrapWords(String(d), Math.max(24, cols - 10)).length);
      }
      // the blank row above the hint footer
      n += 1;
      // key-hint footer: ONE line, always
      n += 1;
      // Thinking footer: blank above it is shared with the description's trailing blank
      if (pick.footer && !(typeof pick.hintFor === 'function' && list[selIdx] && pick.hintFor(list[selIdx]))) n += 1;
      if (pick.footer) n += 1;
      return n;
    })();
    // Overhead: header rows (body.length) + the exact tail + one spare for the "more" line.
    const overhead = body.length + tailRows + 1;
// The picker is a floating BOX, not the whole body: cap its height so the
    const popBudget = Math.max(4, Math.min(h - 2, Math.floor(h * 0.66)));
    const maxItems = Math.max(1, Math.min(MAX_PICKER, popBudget - overhead - (list.length > 0 ? 1 : 0)));
    let first = Math.max(0, selIdx - Math.floor((maxItems - 1) / 2));
    if (first + maxItems > list.length) first = Math.max(0, list.length - maxItems);
    const shown = list.slice(first, first + maxItems);
    const itemBodyRows = [];
    // Empty state: distinguish "still searching" from "no hits".
    if (!shown.length) {
      const msg = pick._loading ? uiText('Searching…') : (pick.searchable !== false && query ? uiText('No matches') : '');
      if (msg) body.push(col('  ' + msg, C.gray));
    }
// Group headings (omp's prefs page): a picker may declare `groupsFor(item, index)`: 
    let lastGroup;
    shown.forEach((item, j) => {
      const idx = first + j;
      if (typeof pick.groupsFor === 'function') {
        const g = pick.groupsFor(item, idx);
        if (g && g !== lastGroup) {
          lastGroup = g;
          body.push('');
          body.push(col('  ' + uiText(String(g)), C.cyan + C.bold) + col('  ────', C.border));
        } else if (!g) lastGroup = undefined;
      }
      const isSel = idx === selIdx;
      const ptr = isSel ? col('> ', C.cyan) : '  ';
// Every picker's rows pass through here, so this is the one place that translates
      const labelText = uiText(String(item.label));
      const label = col(labelText, isSel ? (C.cyan + C.bold) : C.white);
      const sub = item.sub != null && item.sub !== '' ? col('  ' + uiText(String(item.sub)), C.gray) : '';
      const cur = item.current ? col(uiText('   ← current'), C.green) : '';
// THE VALUE COLUMN. The label is PADDED so every value starts on the same column:
      let tag = '';
      if (item.valueTag != null && item.valueTag !== '') {
        const raw = String(item.valueTag);
        const labelCol = Math.min(34, Math.max(14, ...shown.map((it) => visualCol(uiText(String(it.label))))));
        const gutter = 4;
        const room = Math.min(40, Math.max(8, cols - labelCol - gutter - visualCol(ptr + sub + cur) - 4));
        const text = visualCol(raw) > room ? `${raw.slice(0, Math.max(1, room - 1))}…` : raw;
        const padTo = Math.max(1, labelCol + gutter - visualCol(ptr) - visualCol(labelText) - visualCol(uiText(String(item.sub || '')).length ? 0 : 0));
        tag = col(
          ' '.repeat(Math.max(1, padTo)) + text,
// Grey for the default, and colour ONLY for a value the user has actually changed.
          item.valueTagChanged ? C.orange : C.gray,
        );
      }
      itemBodyRows.push(body.length);
      body.push(ptr + label + sub + cur + tag);
    });
    if (list.length > maxItems) body.push(col(`▼ ${list.length - (first + shown.length)} more`, C.gray));
    // SECTION BREATHING ROOM. Between the list and whatever follows (description, footer,
    // Region separators live in the description and footer branches below.
    if (typeof pick.hintFor === 'function') {
      const sel = list[selIdx];
      const d = sel ? pick.hintFor(sel) : '';
      if (d) {
        body.push('');
        const wrapped = wrapWords(String(d), Math.max(24, cols - 10)).slice(0, 3);
        for (const line of wrapped) body.push(col('  ' + line, C.gray));
      }
    }
    let footerBodyRow = -1;
    let footerOpts = [];
    if (pick.footer) {
      body.push('');
      const f = pick.footer;
      const label = col(`${f.label || 'Thinking'}:  `, C.gray);
      const labelW = visualCol(`${f.label || 'Thinking'}:  `);
      let colCursor = labelW;
      const bricks = (f.options || []).map((o) => {
        const brick = f.focused
          ? (o === f.value ? `[ ${o} ]` : ` ${o} `)
          : ` ${o} `;
        const cw = visualCol(brick);
        footerOpts.push({ opt: o, colStart: colCursor, colEnd: colCursor + cw });
        colCursor += cw + 1;
        return o === f.value ? col(brick, C.cyan + C.bold) : col(brick, C.gray);
      }).join(' ');
      const row = label + bricks + (f.focused && !f.value ? col('  ← choose', C.yellow) : '');
      body.push(row);
      footerBodyRow = body.length - 1;
      if (f.focused) {
        pickCaret = { row: body.length - 1, col: visualCol(label) + 1 };
      }
    }
    // The hint footer closes the card; its blank comes from the description/footer above.
    body.push(col(hintText, C.gray));
// Do NOT paint here. The picker is a POPUP drawn over the transcript: the
    pickerOverlay = {
      body, itemBodyRows, catBodyRow, catTabs, footerBodyRow, footerOpts,
      caret: pickCaret, first, anchor: pick.anchor || null,
    };
  }
// The chat body is the LAST fallback for an open overlay. It used to be the
  if (!state.editor && !state.panel) {
// Windowed: renderChatLines computes the visible tail from bodyH+scroll and
    const chat = state._forceFullRender
      ? renderChatLines(state, w)
      : renderChatLines(state, w, { bodyH, scroll: state.scroll || 0 });
// THE SELECTION IS ALREADY PAINTED, inside `renderChatLines`.
    const total = chat.length;
    const maxScroll = Math.max(0, total - bodyH);
    const scroll = Math.min(maxScroll, Math.max(0, state.scroll || 0));
    const start = total <= bodyH ? 0 : total - bodyH - scroll;
    const showBar = total > bodyH && w > 4;
    const sb = showBar ? scrollbarGeometry({ total, bodyH, scroll }) : null;

// Body row 0's index inside `lines`, captured BEFORE the loop pushes anything.
    const bodyScreenTop = lines.length;
// The selection, in SCREEN rows. `state.selection` comes from mouse coordinates, which are screen
    if (state.selection && state.selection.anchor && state.selection.head) {
      applySelection(chat, state.selection);
    }
// EVERY TRANSCRIPT ROW, not just the visible ones: the frame describes the whole content, so a change
    const loopFrom = Math.min(start, 0);
    const loopTo = Math.min(Math.max(total, bodyH), start + bodyH);
    for (let i = loopFrom; i < loopTo; i++) {
      const idx = i;
      // A negative `idx` is padding: there is no transcript row there, and `row` stays empty.
      const screenRow = idx - start;
      let row = '';
      if (idx >= 0 && idx < total) {
        row = chat[idx] || '';
      }
// THE BAR IS ADDRESSED BY SCREEN ROW, not by transcript row.
      if (sb && screenRow >= 0 && screenRow < bodyH) {
// The scrollbar cell is drawn EXACTLY the way OpenTUI's SliderRenderable draws
        const glyphChar = scrollbarGlyph(sb, screenRow);
        const onThumb = glyphChar === '█';   // the rail is `│`, the handle is `█`
        let fg;
        if (onThumb) {
          if (state.sbDrag) fg = C.scrollThumbActiveFg;
          else {
            // Hover fades between the resting thumb colour and the hover shade instead of
            // flipping in one frame.
            const a = hAmt('sb', state.sbHover);
            fg = a <= 0 ? C.scrollThumbFg : a >= 1 ? C.scrollThumbHoverFg : mixEsc(C.scrollThumbFg, C.scrollThumbHoverFg, a);
          }
        } else {
          fg = C.scrollTrackFg;
        }
        const bg = C.scrollTrackBg;
// A bitmap row is a terminal payload, so it cannot be clipped: but the SCROLLBAR STILL BELONGS ON IT.
        if (isImageRow(row)) {
          const rail = fg + bg + glyphChar;
          row = row + rail;
        } else {
          // NO TRAILING RESET. The page-colour pass already closes the row, and the next row re-asserts its own
          // background at the front: a reset here only overwrote this cell's track colour or left a stray escape.
          row = fitAnsi(row, w - 1) + fg + bg + glyphChar;
        }
      }
// `body` IS INDEXED BY TRANSCRIPT ROW, so the padding must not be appended to it. The loop starts at
      if (idx >= 0) body.push(row);
      // Only the window reaches the frame; the rest lives in `body` for the diff to compare.
      if (screenRow >= 0 && screenRow < bodyH) lines.push(row);
    }
    state._sb = sb;
    state._bodyTop = start;
    state._bodyH = bodyH;
// Where body row 0 lands in the FINAL `lines` array. `start` is a transcript


// No leading padding: short transcripts grow down from the title rather than sinking towards the composer.
    state._bodyScreenTop = bodyScreenTop;
    state._bodyPadTop = 0;
  }

// ---- popup card ------------------------------------------------------------
  const cardSpec = pickerOverlay || popupCard;
  if (cardSpec) {
    const ov = cardSpec;
    // Measure the content first: the box hugs it instead of spanning the screen.
    let contentW = 1;
    for (const b of ov.body) {
      if (typeof b === 'string') { contentW = Math.max(contentW, visualCol(b)); continue; }
// The category strip is NOT a width candidate. It used to join the measurement,
    }
// +2 for one space of padding each side of the content: the same breathing
    const inner = Math.max(8, Math.min(w - 6, contentW + 2));

// THE CATEGORY STRIP WRAPS HERE, now that the width exists.
    for (let bi = 0; bi < ov.body.length; bi++) {
      const b = ov.body[bi];
      if (!b || !b.__categories) continue;
      // THE STRIP HAS NO `Categories:` LABEL. It sat before the first tab in the same grey,
      // read as a 17th category, and ate width that belonged to the tabs themselves.
      const PREFIX = '';
// THE STRIP NEVER WIDENS THE CARD. It used to join the width measurement, so on
      const wrapAt = Math.max(12, inner);
      const placed = [];
      let row = 0;
      let atCol = visualCol(PREFIX);
      for (const s of b.segments) {
        const on = s.label === b.active;
        // Same text for both states: the STATE is the styling, not the text, so a
        // switch never re-wraps the strip.
        const text = `${s.label} ${s.count}`;
        const tw = visualCol(text);
        // Break BEFORE placing, so a label is never split across two rows.
        if (atCol > 0 && atCol + 1 + tw > wrapAt) { row++; atCol = 0; }
        if (atCol > 0) atCol += 2;                       // the joining gap
        placed.push({ label: s.label, row, colStart: atCol, colEnd: atCol + tw - 1, text, on });
        atCol += tw;
      }
      const out = [];
      for (let r = 0; r <= row; r++) {
        let line = r === 0 ? col(PREFIX, C.gray) : '';
        for (const p of placed) {
          if (p.row !== r) continue;
          const have = visualCol(line);
          if (p.colStart > have) line += ' '.repeat(p.colStart - have);
// The active tab is UNDERLINED, not filled: a filled chip collides with the
          line += p.on
            ? col(p.text, C.cyan + C.bold + '\x1b[4m')
            : col(p.text, C.gray);
        }
        out.push(line);
      }
// Rows go back into the body in place of the sentinel, so the indices the hitbox step
      const grew = out.length - 1;
      ov.body.splice(bi, 1, ...out);
      if (grew > 0) {
        const shift = (i) => (i > bi ? i + grew : i);
        if (Array.isArray(ov.itemBodyRows)) {
          for (let k = 0; k < ov.itemBodyRows.length; k++) ov.itemBodyRows[k] = shift(ov.itemBodyRows[k]);
        }
        if (Array.isArray(ov.fieldBodyRows)) {
          for (let k = 0; k < ov.fieldBodyRows.length; k++) ov.fieldBodyRows[k] = shift(ov.fieldBodyRows[k]);
        }
        if (ov.footerBodyRow > bi) ov.footerBodyRow += grew;
        if (ov.typeBodyRow > bi) ov.typeBodyRow += grew;
        if (ov.catBodyRow > bi) ov.catBodyRow += grew;
      }
      // The tabs, with their row recorded ABSOLUTELY: a hitbox carries one row and the
      // strip now spans several.
      if (Array.isArray(b.tabs)) {
        b.tabs.length = 0;
        for (const p of placed) b.tabs.push({ label: p.label, row: bi + p.row, colStart: p.colStart, colEnd: p.colEnd });
      }
      if (ov.catBodyRow === bi) ov.catBodyRow = bi;
      break;
    }
    const boxW = inner + 2;
// An ANCHORED box opens at the given screen position (the right-click context
    let padLeft = Math.max(0, Math.floor((w - boxW) / 2));
    let padTop = null;   // null = centred vertically
    if (ov.anchor) {
      padLeft = Math.max(0, Math.min(w - boxW, Math.round(ov.anchor.col)));
      padTop = Math.max(0, Math.min(h - 1, Math.round(ov.anchor.row)));
    }
// The card is a FILLED PANEL, not a bordered box: no frame, no side walls, no
    const PANEL_BG = C.bgPanel;
    const padRow = (content) => ' ' + fitAnsi(content, Math.max(1, boxW - 2)) + ' ';
    const box = [padRow('')];
    for (const b of ov.body) {
      // Rule sentinels become a blank spacer row now that there is no frame to rule off.
      if (b && b.__rule) { box.push(padRow('')); continue; }
      box.push(padRow(b));
    }
    box.push(padRow(''));
    const fit = box.slice(0, h);
// An anchored box keeps the row it was given, clamped above; a normal one is
    const top = padTop != null
      ? padTop
      : Math.max(0, Math.floor((h - fit.length) / 2));
// Clamp against the FRAME height, not `lines.length`: `lines` is still short at this
    const at = Math.max(0, Math.min(h - fit.length, top));
// THE CARD FADES ON ONE RETAINED TWEEN: a fresh open fades the layer in, a dismissal
    const exiting = !state.picker && !!state._pickerGhost;
    const opacity = pickerOpacity(state, !exiting);
    const atDraw = at;
// The card is a floating LAYER, composited cell-by-cell onto the row.
    const layer = fit.map((row) => {
      const cells = parseCells(row);
      for (let i = 0; i < cells.length; i++) {
        cells[i] = { ...cells[i], style: PANEL_BG + cells[i].style };
        if (opacity < 1) cells[i] = fadeCell(cells[i], opacity);
      }
      return cells;
    });
    pickerCard = { at: atDraw, padLeft, boxW, height: fit.length, layer, opacity };
// The card's rows, BODY-relative here and corrected with the same topPad/topTrim
    overlayCardRows = [atDraw, atDraw + fit.length - 1];
// Panel-relative row/column of the CONTENT. `body` index 0 is the panel's blank
    const rowOf = (bodyRow) => atDraw + 1 + bodyRow;
    const col0 = padLeft;
    const col1 = padLeft + boxW - 1;
    const contentCol0 = padLeft + 1;
    const contentCol1 = padLeft + boxW - 2;
// Row-wide panel hit FIRST: a click on the title/hint/padding is INSIDE the panel
    for (let i = 0; i < fit.length; i++) addHit(atDraw + i, col0, col1, { kind: 'pickerBody' });
// Row-wide box hit FIRST: a click on the title/hint/border is INSIDE the
    for (let i = 0; i < fit.length; i++) addHit(atDraw + i, col0, col1, { kind: 'pickerBody' });
    if (ov.itemBodyRows) {
      ov.itemBodyRows.forEach((bi, j) => addHit(rowOf(bi), contentCol0, contentCol1, { kind: 'pickerItem', index: ov.first + j }));
    }
    if (ov.catBodyRow >= 0) {
      ov.catTabs.forEach((tab) => {
// `tab.row` is the tab's OWN body row. The strip used to be a single row, so every
        addHit(rowOf(tab.row), padLeft + 1 + tab.colStart, padLeft + 1 + tab.colEnd,
          { kind: 'pickerCategory', label: tab.label });
      });
    }
    if (ov.footerBodyRow >= 0) {
      ov.footerOpts.forEach((rec) => {
        addHit(rowOf(ov.footerBodyRow), padLeft + 1 + rec.colStart, padLeft + 1 + rec.colEnd,
          { kind: 'pickerFooterOpt', option: rec.opt });
      });
    }
// The form's own hits: a field row spans the card's CONTENT (not its walls, for
    if (ov.fieldBodyRows) {
      ov.fieldBodyRows.forEach((bi, i) => addHit(rowOf(bi), contentCol0, contentCol1, { kind: 'formField', index: i }));
    }
    if (ov.typeBodyRow >= 0) {
      ov.typeOpts.forEach((rec) => {
        addHit(rowOf(ov.typeBodyRow), padLeft + 1 + rec.colStart, padLeft + 1 + rec.colEnd,
          { kind: 'formType', option: rec.opt });
      });
    }
    // The form's caret is BODY-relative, like the picker's: it is converted here,
    // where the card's position is finally known.
    if (popupCard && dialogCaret) {
      dialogCaret = { row: rowOf(dialogCaret.row), col: padLeft + 1 + dialogCaret.col };
    }
    if (ov.caret) {
// Absolute frame row/col; the cursor step adds the same `+ topPad` the
      dialogCaret = { row: rowOf(ov.caret.row), col: padLeft + 1 + ov.caret.col };
    }
  }

// AskUserQuestion prompt: a box sitting directly above the composer (not a
  if (state.question && !takeover) {
    const qs = state.question;
    const cur = qs.items[qs.index] || { question: '', options: [] };
    const promptW = insideW;
    const innerW = Math.max(1, promptW - 2);
    const bar = (ch) => col(ch, C.border);
    const boxRow = (content) => bar('│') + ' ' + fitAnsi(content, innerW) + ' ' + bar('│');
    lines.push(bar('╭' + '─'.repeat(promptW) + '╮'));
    const box = [];
// ---- tab bar: each question, plus a trailing "Other" (whole-request note) ----
    const onOtherTab = qs.index >= qs.items.length;
    // Where each tab lands inside the box, so a CLICK can select it. The tab bar is the only way to reach an
    // earlier question with the mouse; without these the labels were plain text and a click did nothing.
    const tabHits = [];
    {
      // ALWAYS DRAWN. The trailing Other tab means even one question has two destinations, and
      // hiding the strip hid that the note existed at all.
      let tabs = '';
      const tabName = (i) => {
      const it = qs.items[i];
      return String((it && it.header) || `Q${i + 1}`).trim() || `Q${i + 1}`;
      };
      for (let i = 0; i <= qs.items.length; i++) {
      const name = i === qs.items.length ? OTHER_LABEL : tabName(i);
      const on = i === qs.index;
      const colStart = visualCol(tabs);
      const label = ' ' + name + ' ';
      tabs += on ? col(label, C.selBg + C.cyan + C.bold) : col(label, C.gray);
      tabHits.push({ index: i, colStart, colEnd: colStart + visualCol(label) - 1 });
      tabs += ' ';
      }
      box.push(boxRow(fitAnsi(tabs, innerW - 2)));
    }
    const itemRows = [];
    let caretInBox = -1;
    let caretColInBox = -1;
    if (onOtherTab) {
      // The Other tab holds the whole-request free-text note (may be blank).
      for (const seg of wrapWords('Add extra context for the whole request (optional).', innerW - 2)) {
        box.push(boxRow(col('  ' + seg, C.gray)));
      }
      const label = OTHER_LABEL + ': ';
      const text = String(qs.supplement || (qs.editing === 'supplement' ? qs.editingText : '') || '');
      const ec = Math.max(0, Math.min(text.length, qs.editing === 'supplement' && qs.editingCaret != null ? qs.editingCaret : text.length));
      caretInBox = box.length;
      caretColInBox = visualCol(label) + visualCol(text.slice(0, ec));
      box.push(boxRow(col(label, C.gray) + col(text, C.white)));
      box.push(boxRow(col('Enter submit · Tab/arrows switch', C.gray)));
    } else {
          // ---- the question text, wrapped by DISPLAY width (CJK-safe) ----
          for (const seg of wrapWords(cur.question, innerW - 2)) {
            box.push(boxRow(col('  ' + seg, C.white)));
          }
// Options: the model's options, then our per-question "Other" (free answer).
          if (cur.freeText) {
// THE FIELD IS THE ONLY INTERACTIVE ROW, so it carries the hit: a click on it keeps focus where it already
          itemRows.push({ boxIdx: box.length, index: 0 });
          // THE LIVE BUFFER, not the committed value. Typing writes `editingText`; `otherText` only holds what was
          // committed when the field was left, so rendering it made the field look empty while the user typed into it.
          const typed = qs.editing === 'other' ? String(qs.editingText || '') : (qs.otherText || '');
          const caretAt = Math.max(0, Math.min(typed.length, qs.editingCaret == null ? typed.length : qs.editingCaret));
          // The marker plus the padding on each side is what the text cannot use.
          const bodyW = Math.max(1, innerW - 2 - visualCol('> '));
          // A PLACEHOLDER SITS INSIDE THE FIELD, grey, and vanishes on the first keystroke.
          const empty = typed === '';
          const shown = empty ? 'type your answer, then Enter' : typed;
          const paint = empty ? C.gray : C.white;
// WRAP, so a long answer stays visible instead of being clipped at the box edge.
          const segs = [];
          {
            let base = 0;
            const paras = shown.split('\n');
            for (let pi = 0; pi < paras.length; pi++) {
              const para = paras[pi];
              for (const w of wrapWithOffsets(para, bodyW)) segs.push({ text: w.text, start: base + w.start });
              base += para.length + 1;   // + the newline we split on
            }
            // A trailing empty line matters while typing: it is where the next character will go. Without it a full
            // row leaves the caret with nowhere to sit.
            if (!empty && caretAt === typed.length && !/\n$/.test(typed)) segs.push({ text: '', start: typed.length });
            }
            // The caret belongs to the segment that CONTAINS it; the LAST match wins on a boundary so the cursor sits at
            // the end of the text rather than jumping to the next row.
            let caretRow = Math.max(0, segs.length - 1);
            let caretCol = 0;
            for (let si = 0; si < segs.length; si++) {
              const seg = segs[si];
              const segEnd = seg.start + seg.text.length;
              if (caretAt >= seg.start && caretAt <= segEnd) {
                caretRow = si;
                caretCol = visualCol(seg.text.slice(0, caretAt - seg.start));
              }
              // The first row carries the prompt glyph; the rest are indented to match it.
              const marker = si === 0 ? col('> ', C.cyan) : '  ';
              // Padded to the full body width: a short row would leave the right wall short and the next row would appear
              // to run into it.
              const body = col(seg.text, paint) + ' '.repeat(Math.max(0, bodyW - visualCol(seg.text)));
              box.push(boxRow(col(marker + body, '')));
            }
            // How many rows the field took, so the caret row can be located in the box.
            qs.freeTextRows = segs.length;
            caretInBox = box.length - segs.length + Math.min(caretRow, segs.length - 1);
            caretColInBox = 2 + caretCol;
          } else {
          const opts = cur.options.map((o) => ({ label: o.label, description: o.description, kind: 'option' }));
          opts.push({ label: OTHER_LABEL, description: '', kind: 'other' });
          const boxBudget = (questionH || Infinity) - 2 - box.length;
          const showHint = boxBudget >= opts.length + 1;
          const bodyBudget = Math.max(0, boxBudget - (showHint ? 1 : 0));
          let firstOpt = 0;
          if (opts.length > bodyBudget && bodyBudget > 0) {
            firstOpt = Math.min(Math.max(0, qs.sel - bodyBudget + 1), opts.length - bodyBudget);
          }
          const shownOpts = opts.slice(firstOpt, firstOpt + (bodyBudget || opts.length));
          shownOpts.forEach((o, k) => {
            const j = firstOpt + k;
            const isSel = j === qs.sel;
            const chosen = qs.picked.has(j);
            // Marker: single-select draws `> ` on the current row; multi-select shows an
            // empty/filled square (filled = picked). Plain block glyphs, never emoji.
            let marker;
            if (cur.multiSelect) marker = chosen ? '\u25a0 ' : '\u25a1 ';
            else marker = isSel ? '> ' : '  ';
// The current row is marked by `> ` (single) / the filled square (multi); no
            const markerPaint = isSel ? (chosen ? (C.cyan + C.bold) : C.cyan) : (chosen ? C.cyan : C.gray);
            const labelPaint = chosen
              ? (C.cyan + C.bold)
              : (isSel ? (C.selBg + C.cyan) : C.white);
            const typed = (o.kind === 'other' && qs.otherText) ? `: ${qs.otherText}` : '';
            const head = col(marker, markerPaint) + col(String(o.label) + typed, labelPaint);
            const desc = o.description ? col('  ' + o.description, C.gray) : '';
            itemRows.push({ boxIdx: box.length, index: j });
            box.push(boxRow(fitAnsi(head + desc, innerW - 2)));
          });
    if (qs.editing === 'other' && showHint) {
      const label = OTHER_LABEL + ': ';
      const text = String(qs.editingText || '');
      const ec = Math.max(0, Math.min(text.length, qs.editingCaret == null ? text.length : qs.editingCaret));
      caretInBox = box.length;
      caretColInBox = visualCol(label) + visualCol(text.slice(0, ec));
      box.push(boxRow(col(label, C.gray) + col(text, C.white)));
    } else if (showHint) {
      const hint = cur.multiSelect
        ? '↑↓ move · Space toggle · Enter confirm · Esc dismiss'
        : '↑↓ move · Enter select · Esc dismiss';
      box.push(boxRow(col(hint, C.gray)));
            }
          }
    }
    const boxTop = lines.length;
    for (const b of box) lines.push(b);
    lines.push(bar('╰' + '─'.repeat(promptW) + '╯'));
// THE TAB LABELS ARE CLICKABLE. The tab bar is the box's first row, so each label's column span becomes a
    tabHits.forEach((t) => addHit(boxTop, t.colStart + 2, t.colEnd + 2, { kind: 'questionTab', index: t.index }));
    itemRows.forEach((r) => addHit(boxTop + r.boxIdx, 2, Math.max(2, w - 3), { kind: 'questionItem', index: r.index }));
    if (caretInBox >= 0) {
// The box is mid-frame (chat above, composer below), NOT pinned to the top,
      questionCaret = { row: boxTop + caretInBox, col: 2 + caretColInBox };
    }
  }

  if (workingH) {
    const frameInfo = spinnerFrame(state);
    const frame = frameInfo.glyph;
// Reduced motion turns the whole row into its resting form: no type-on, no
    const still = reducedMotionOn(state);
// ---- shared palette for the whole Working row -------------------------
    const GREY_RGB = [150, 150, 150];
    const ORANGE_RGB = [255, 140, 0];
    const greyEsc = lerpColor(GREY_RGB[0], GREY_RGB[1], GREY_RGB[2], GREY_RGB[0], GREY_RGB[1], GREY_RGB[2], 0);
    const orangeEsc = lerpColor(ORANGE_RGB[0], ORANGE_RGB[1], ORANGE_RGB[2], ORANGE_RGB[0], ORANGE_RGB[1], ORANGE_RGB[2], 0);
    const BLUE_RGB = [90, 124, 255];
    const COMPACT_FADE_MS = 600;
    if (state.compacting && !state.compactingSince) state.compactingSince = Date.now();
    if (!state.compacting && state.compactingSince) {
      // Keep the stamp for one fade so the return to orange is smooth too.
      if (Date.now() - state.compactingSince > COMPACT_FADE_MS) state.compactingSince = null;
    }
    const compactRaw = state.compactingSince
      ? (state.compacting
        ? Math.min(1, (Date.now() - state.compactingSince) / COMPACT_FADE_MS)
        : Math.max(0, 1 - (Date.now() - state.compactingSince) / COMPACT_FADE_MS))
      : (state.compacting ? 1 : 0);
    // Nonlinear: smoothstep eases both ends and is nearly flat at zero, so the very first
    // frame is still exactly orange, a cubic ease-out crosses a rounding step immediately.
    const compactT = compactRaw <= 0 ? 0 : compactRaw >= 1 ? 1 : compactRaw * compactRaw * (3 - 2 * compactRaw);
    const mixRgb = (a, b, t) => [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
    ];
    const ACCENT_RGB = compactT > 0 ? mixRgb(ORANGE_RGB, BLUE_RGB, compactT) : ORANGE_RGB;
    const accentEsc = compactT > 0
      ? lerpColor(ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2], ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2], 0)
      : orangeEsc;
    const elapsed = state.turnStart
      ? col(` [${elapsedTail(Date.now() - state.turnStart, state.turnOutputTokens)}]`, greyEsc)
      : '';
    const stepNote = col(` (step ${Math.max(1, state._turnSteps || 0)})`, greyEsc);
// The wording was chosen once at turn start; the gradient below loops
    const workMsg = state.compacting
      ? COMPACTING_MSG
      : (state.workMsg || WORKING_MESSAGES[0]);
    const spin = state.spin || 0;

// ---- reduced motion: the resting row ----
    if (still) {
      const dim = frameInfo.dim;
      const dotEsc = dim ? greyEsc : accentEsc;
      lines.push(
        (dim ? C.dim : '') + col(frame, dotEsc) + ' '
        + col(workMsg, compactT > 0 ? accentEsc : greyEsc) + elapsed + (dim ? C.reset : ''),
      );
    }
// ---- turn-start animation ----
    else if (state.startAnim) {
// 0.5s total: 0.25s types `Working.. [0s]` out in grey, then 0.25s sweeps the
      const DUR = 250;
      const t = Math.min(1, (Date.now() - state.startAnim.start) / DUR);
      const phase = t < 0.5 ? 'type' : 'color';
      const phaseT = t < 0.5 ? t * 2 : (t - 0.5) * 2; // 0→1 within each phase

      const phrase = workMsg;
      const tailText = state.turnStart
        ? ` [${elapsedTail(Date.now() - state.turnStart, state.turnOutputTokens)}]`
        : '';
// THE STEP MARKER IS PART OF THE ROW, so it types and sweeps with it.
      const stepText = ` (step ${Math.max(1, state._turnSteps || 0)})`;
      const totalChars = phrase.length + tailText.length + stepText.length;
      const out = [];

      if (phase === 'type') {
        // Type the WHOLE row (phrase + tail + step) left → right, all in the grey.
        const typedCount = Math.floor(phaseT * totalChars);
        for (let i = 0; i < phrase.length; i++) {
          out.push(i < typedCount ? col(phrase[i], greyEsc) : ' ');
        }
        const tailTyped = Math.max(0, typedCount - phrase.length);
        const tailAll = tailText + stepText;
        for (let i = 0; i < tailAll.length; i++) {
          out.push(i < tailTyped ? col(tailAll[i], greyEsc) : ' ');
        }
        // The tail is already inside `out`, so do NOT append `elapsed` here.
        lines.push(col(frame, accentEsc) + ' ' + out.join(''));
      } else {
        // Colour sweep: only the PHRASE goes grey → orange. The tail stays grey
        // (it is appended as the colored `elapsed` chunk after `out`).
        const BAND = bandCharsFor(phrase.length) / phrase.length;
// head sweeps from the far edge of the band to the settle point, so the first
        const head = -BAND + phaseT * (1 + BAND * SWEEP_TRAVEL_PAD);
// SETTLE, not pulse: a character the head has passed stays orange, so the
        const edge = state.shimmerEdge || (state.cfg && state.cfg.shimmerEdge) || 'cosine';
        for (let i = 0; i < phrase.length; i++) {
          const charAt = i / phrase.length;
          const tChar = sweepSettle(head - charAt, BAND, edge);
          const r = Math.round(GREY_RGB[0] + (ACCENT_RGB[0] - GREY_RGB[0]) * tChar);
          const g = Math.round(GREY_RGB[1] + (ACCENT_RGB[1] - GREY_RGB[1]) * tChar);
          const b = Math.round(GREY_RGB[2] + (ACCENT_RGB[2] - GREY_RGB[2]) * tChar);
          out.push(col(phrase[i], lerpColor(r, g, b, r, g, b, 0)));
        }
        lines.push(col(frame, accentEsc) + ' ' + out.join('') + elapsed + col(stepText, greyEsc));
      }
// The cutoff has to be the SAME number as `DUR`. They were separate literals (1000 here, 1000
      if ((Date.now() - state.startAnim.start) >= DUR) {
        state.startAnim = null;
// The colour phase has just finished painting the phrase orange. Anchor
        state.pulseStart = state.spin || 0;
      }
    }
// ---- turn-finish animation ----
    else if (state.finishAnim) {
      const DUR = 250;
      const t = Math.min(1, (Date.now() - state.finishAnim.start) / DUR);
      const wordFrom = state.finishAnim.wordFrom || '';
      const wordTo = state.finishAnim.wordTo || 'turn took';
      const tail = state.finishAnim.tail || '';   // ` <duration>]`, never changes
// SWEEP: start from the LIVE word (`Working..`), pad it on the right to
      const width = Math.max(wordFrom.length, wordTo.length);
      const from = wordFrom.padEnd(width, '.');
      const toPadded = wordTo.padEnd(width, '');
      const done = t >= 1 ? width : Math.floor(t * width);   // chars overwritten so far
      let word = '';
      for (let i = 0; i < width; i++) {
        word += (i < done) ? (toPadded[i] || '') : from[i];
      }
      // Colour: orange → grey over the animation. Uses the SAME shared constants
      // so the row does not shift shade when the finish morph begins.
      const r = Math.round(ACCENT_RGB[0] + (GREY_RGB[0] - ACCENT_RGB[0]) * t);
      const g = Math.round(ACCENT_RGB[1] + (GREY_RGB[1] - ACCENT_RGB[1]) * t);
      const b = Math.round(ACCENT_RGB[2] + (GREY_RGB[2] - ACCENT_RGB[2]) * t);
      const animColor = lerpColor(r, g, b, r, g, b, 0);
      lines.push(col(frame, animColor) + ' ' + col('[', animColor) + col(word, animColor) + col(tail, greyEsc));
    } else {
// A light flashes across the phrase roughly once a second: the text stays orange and
    const anchorSpin = state.pulseStart ?? spin;
    const turnKey = state.turnStart || 0;
    const phaseMs = Math.max(0, Date.now() - lightOrigin(`work:${turnKey}:${anchorSpin}`, anchorSpin, spin)) % cycleMs(workMsg.length);

// THE GLINT IS A STEP AWAY FROM THE BASE, not a jump to another colour.
    const GLINT = glintFor(ACCENT_RGB);

    const chars = workMsg;
    const lightEdge = state.shimmerEdge || (state.cfg && state.cfg.shimmerEdge) || 'cosine';
    // ONE shimmer for both rows: see `shimmerText`.
    const out = shimmerText(chars, phaseMs, ACCENT_RGB, GLINT, lightEdge);
    const stall = state.compacting ? 0 : stallIntensity({
      sinceLastTokenMs: state.lastTokenAt ? Date.now() - state.lastTokenAt : 0,
      hasActiveTools: !!state.hasActiveTools,
    });
    const baseFrame = stall > 0 ? col(frame, lerpColor(
      ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2],
      255, 90, 90, stall,
    )) : col(frame, accentEsc);
    lines.push(baseFrame + ' ' + out + elapsed + stepNote);
    }
  }

  if (!takeover && todoH > 0) {
// ONLY THE HEADER IS THE DRAG HANDLE, not the whole panel.
    const todoTopRow = lines.length;
// Hover fades in and out on the rule. The rows drawn come from the live list, or: 
    const todoLive = renderTodoPanel(state, w, hAmt('todoRule', state.todoResizeHover), state.todoResizeDrag);
    let todoPanel = todoLive;
    if (todoLive.length) state._todoLastRows = todoLive.slice();
    else if (state._todoLastRows && state._todoLastRows.length) todoPanel = state._todoLastRows.slice(0, todoH);
// THE DRAWN PANEL MUST FILL ITS RESERVED ROWS. The layout budget above already took
    while (todoPanel.length < todoH) todoPanel.push(' '.repeat(w));
    // The top rule alone is the grab area; the `Todo` header is not.
    if (!dialog) addHit(todoTopRow, 0, w - 1, { kind: 'todoResize' });
    for (const l of todoPanel) lines.push(l);
    if (todoPanel.length <= 1) state._todoLastRows = null;
  }

  // Queued (not yet sent) messages, directly above the composer: these are what
  // Ctrl-S steers into the running turn. See renderQueuePanel.
  if (!takeover && queueH > 0) {
    // Only the TOP RULE is the drag handle, never the header or the first message.
    const queueTopRow = lines.length;
    const queueLive = renderQueuePanel(state, w, hAmt('queueRule', state.queueResizeHover), state.queueResizeDrag);
    let queuePanel = queueLive;
    if (queueLive.length) state._queueLastRows = queueLive.slice();
    else if (state._queueLastRows && state._queueLastRows.length) queuePanel = state._queueLastRows.slice(0, queueH);
    // Same padding rule as the todo panel: a shrinking resize tween must not leave the
    // frame shorter than the terminal, or the title band moves down with the drag.
    while (queuePanel.length < queueH) queuePanel.push(' '.repeat(w));
    if (queuePanel.length > 0 && !dialog) {
      addHit(queueTopRow, 0, w - 1, { kind: 'queueResize' });
    }
    for (const l of queuePanel) lines.push(l);
    if (queuePanel.length <= 1) state._queueLastRows = null;
  }


// Side-thread box (/btw), docked directly above the composer: the placement kimi
  if (!takeover && state.btwPanel && state.btwPanel.turns && state.btwPanel.turns.length) {
    for (const l of renderBtwPanel(state, w, { terminalRows: h })) lines.push(l);
  }



// Approval pending overlay - same width as the composer, placed above it.
  if (state.approvalPending && !dialog) {
    const ap = state.approvalPending;
    const promptW = insideW;
    const promptBarColour = breatheColour(C.border, C.hover, Date.now(),
      2400, reducedMotionOn(state));
// Content span: promptW - 2 leaves one padding space on each side, so the
    const innerW = Math.max(1, promptW - 2);
    const bar = (ch) => col(ch, promptBarColour);
    const boxRow = (content) => bar('│') + ' ' + fitAnsi(content, innerW) + ' ' + bar('│');
    const verb = col('Approve', C.white + C.bold);
    const cmd = col(ap.toolName + '?', C.cyan + C.bold);
    lines.push(bar('╭' + '─'.repeat(promptW) + '╮'));
    lines.push(boxRow(verb + ' ' + cmd));
    const detailLines = Array.isArray(ap.detail) && ap.detail.length ? ap.detail : (ap.desc ? [ap.desc] : []);
    const promptRows = [];
    for (const ln of detailLines) {
      for (const seg of wrapWords(ln === '' ? ' ' : ln, innerW)) promptRows.push(seg);
    }
// HOW TALL MAY IT GET. Two limits, and the smaller wins: a quarter of the terminal
    const roomForContent = Math.max(1, Math.floor(h / 4) - 5);
    const budget = Math.min(promptRows.length, APPROVAL_MAX_ROWS, Math.max(3, roomForContent));
    const shown = promptRows.slice(0, budget);
    for (const seg of shown) lines.push(boxRow(col(seg, C.gray)));
    if (promptRows.length > shown.length) {
      const more = promptRows.length - shown.length;
      lines.push(boxRow(col(`… ${more} more line${more === 1 ? '' : 's'} — Ctrl+V to read the whole thing`, C.yellow)));
    }
    lines.push(boxRow(col('Enter approve | Ctrl+A approve for session | Esc reject', C.gray)));
    lines.push(bar('╰' + '─'.repeat(promptW) + '╯'));
  }

// Plan review: shown once the model hands over a <|plan|> in Plan mode. Same box
  if (state.planPending && !dialog) {
    const promptW = insideW;
    const innerW = Math.max(1, promptW - 2);
    // The same breath as a tool approval: both block the agent on the user, and both used to be flat chrome.
    const planBarColour = breatheColour(C.border, C.hover, Date.now(),
      2400, reducedMotionOn(state));
    const bar = (ch) => col(ch, planBarColour);
    const boxRow = (content) => bar('│') + ' ' + fitAnsi(content, innerW) + ' ' + bar('│');
    lines.push(bar('╭' + '─'.repeat(promptW) + '╮'));
    lines.push(boxRow(col('Review', C.white + C.bold) + ' ' + col('this plan', C.cyan + C.bold)));
    // The plan body is ALREADY shown in its table above: summarise it here.
    let review = [];
    try { review = reviewLines(state.planPending.plan, state.workspace); } catch { review = []; }
    for (const r of review) lines.push(boxRow(col(r, C.gray)));
    lines.push(bar('╰' + '─'.repeat(promptW) + '╯'));
  }
  
  let composerFirstRow = -1;
  if (!takeover) {
// A SEPARATOR BETWEEN THE TRANSCRIPT AND THE INPUT. With the border gone, the last line of the conversation sat
    const ruleCol = state.stdinMode ? C.orange : (state.inputMode === 'bash' ? C.shellMode : C.border);
    lines.push(col('─'.repeat(w), ruleCol));
    composerFirstRow = lines.length;
// THE COMPOSER SPANS THE FULL WIDTH. It used to keep the transcript's 1-column left margin so its walls
    const CPAD = '';
    const cInner = Math.max(1, insideW + 2);   // the full terminal width: insideW is w - 2
// NO FILLED SURFACE. The input is separated from the transcript by the rule above it and from the status
    const winStart = state._composerScroll || 0;
    const winEnd = Math.min(composer.rows.length, winStart + COMPOSER_MAX_ROWS);
    const hiddenAbove = winStart;
    for (let ri = winStart; ri < winEnd; ri++) {
      addHit(lines.length, 0, cInner, { kind: 'composerRow', rowIdx: ri });
      // Colour the prompt glyph like the transcript's user marker and keep the typed TEXT white. The prefix is the
      // first `> ` of the row, the continuation rows are padded with spaces instead.
      const rawRow = composer.rows[ri] + (ri === composer.caretRow ? heldPreview : '');
// Which chip the pointer is over, if any. `state.pasteHover` is the paste NUMBER, set by the mousehover
      const pasteAmt = state.pasteHover == null ? 0 : hAmt(`paste:${state.pasteHover}`, true);
      const styledRow = highlightCommandName(highlightPasteMarkers(rawRow, state.pasteHover, C.bg, pasteAmt));
      const pre = composerInput(state).prefix;
      const textW = Math.max(1, cInner - 2);
      // Apply composer text selection highlight if a selection is active.
      const sel = state.composerSel;
      const rowMeta = composer.meta[ri] || {};
      let rowAnsi;
      if (rawRow.startsWith(pre)) {
        const textPart = styledRow.slice(pre.length);
        const textStart = rowMeta.start != null ? rowMeta.start : 0;
        const highlighted = (sel && sel.anchor !== sel.head)
          ? highlightSelection(textPart, textStart, sel.anchor, sel.head)
          : textPart;
        // The `!` (shell mode) prefix is BOLD: it is a mode marker, not punctuation, and it should out-weigh
        // the `>` prompt glyph at a glance.
        const preCol = state.stdinMode ? (C.orange + C.bold)
          : state.inputMode === 'bash' ? (C.shellMode + C.bold)
          : C.cyan;
        rowAnsi = ' ' + col(pre, preCol) + C.white
          + fitAnsi(highlighted, Math.max(1, textW - visualCol(pre))) + ' ';
      } else {
// THE INDENT IS NOT TEXT. A continuation row arrives as `cont + text`: two spaces standing in for
        const contWidth = rowMeta.preWidth != null ? rowMeta.preWidth : visualCol(pre);
        const indent = styledRow.slice(0, contWidth);
        const textPart = styledRow.slice(contWidth);
        const textStart = rowMeta.start != null ? rowMeta.start : 0;
        const highlighted = (sel && sel.anchor !== sel.head)
          ? highlightSelection(textPart, textStart, sel.anchor, sel.head)
          : textPart;
        rowAnsi = ' ' + indent + C.white + fitAnsi(highlighted, Math.max(1, textW - contWidth)) + ' ';
      }
      if (ri === winStart && hiddenAbove > 0) {
        const tag = ` +${hiddenAbove} above `;
        const room = insideW + 2 - visualCol(rowAnsi) - 2;
        if (visualCol(tag) <= room) {
          rowAnsi = fitAnsi(rowAnsi, insideW + 2 - visualCol(tag)) + col(tag, C.gray);
        }
      }
      lines.push(fitAnsi(rowAnsi, insideW + 2));
    }
// A placeholder drawn INSIDE the empty composer row would overlap the caret, which sits
    if (!(state.input || '') && !state.menuOpen && !state.mentionOpen) {
      const note = state._lastAdvisorNote;
      const ghostOk = note && !state.running && !(state.queued || []).length
        && !(String(state.objective || '').trim() && !state.goalPaused);
      if (ghostOk) {
        if (!note.shown) {
          if ((state._advisorGhostShown || 0) < 2
            && (state._turnsCompleted || 0) >= (state._advisorGhostNextTurn || 0)) {
            note.shown = true;
            state._advisorGhostShown = (state._advisorGhostShown || 0) + 1;
          }
        }
        if (note.shown) {
          const textW = Math.max(1, insideW - 4);
          const ghostLines = advisorGhostLines(note.text, textW);
          const pre = composerInput(state).prefix;
          const baseIdx = lines.length - 1;
          for (let gi = 0; gi < ghostLines.length; gi++) {
            const rowIdx = baseIdx + gi;
            lines[rowIdx] = fitAnsi(' ' + col(gi === 0 ? pre : '  ', C.cyan) + ' ' + col(ghostLines[gi], C.gray), insideW + 2);
          }
        }
      }
    }
    // AND THE RULE UNDER IT, mirroring the one above: the input is bounded by two faint rules, so it reads as a
    // field between the conversation and the status line rather than as a block touching both.
    lines.push(col('─'.repeat(w), ruleCol));
  }
  
  // NO LEFT MARGIN: the menu's rule sits in column 0, aligned with the composer's own edge, instead of one
  // column in and looking detached from it.
  const MPAD = '';
  // The row is `│ content │`, and `insideW` is `w - 2`, so the content gets two columns less.
  const mInner = Math.max(1, insideW - 2);
  const menuRow = (content) => MPAD + col('│', C.border) + ' ' + fitAnsi(content, mInner) + ' ' + col('│', C.border);
// THE LIST UNFOLDS IN: on the frames right after it opens, only the rows that have reached
  const menuLive = state.menuOpen && state.menuList && state.menuList.length;
  const menuSrc = menuLive ? state.menuList : (menuGhost && menuGhost.snap ? menuGhost.snap.items : null);
  const menuCap = menuLive
    ? listOpenCap(state, Math.min(menuSrc.length, MAX_MENU) + 1, state._menuOpenAt, 'menu')
    : ghostRows(menuGhost, 'menu');
  if (menuSrc && menuSrc.length && !takeover && menuCap > 0) {
    const menuSel = menuLive ? state.menuSel : (menuGhost.snap.sel || 0);
    const menuOff = menuLive ? (state.menuOffset || 0) : (menuGhost.snap.offset || 0);
    const menuTop = lines.length;
    const totalMatches = menuSrc.length;
    const sel = menuSel + 1;
    const off = menuOff;
    const shown = menuSrc.slice(off, off + MAX_MENU);
// The second level lists ARGUMENT words, whose `name` is only the completion
    const isArgLevel = shown.some((c) => c._argWord);
    shown.forEach((cmd, j) => {
      if (lines.length - menuTop >= menuCap - 1) return;
      const selected = off + j === menuSel;
      const mark = selected ? col('> ', C.cyan) : '  ';
      const label = isArgLevel && cmd._argWord
        ? (cmd._argPrefix || '') + cmd.name
        : cmd.name;
// The query is compared against the row as the user typed it, minus the leading slash. At the ARGUMENT level
      const typed = (!isArgLevel && state.input && state.input.startsWith('/'))
        ? state.input.slice(1).toLowerCase()
        : '';
      // BOTH THE NAME AND THE DESCRIPTION carry the highlight: the query is compared against the whole row, so a
      // command that merely CONTAINS the letters is lit in its own name as well as in its text.
      const nameField = highlightMatches(label, typed, selected);
      const hint = cmd.argumentHint ? col(' ' + cmd.argumentHint, C.gray) : '';
      const pad = Math.max(2, 18 - visualCol(label) - visualCol(hint));
      // `description` for a skill completion, `desc` for a command: both spellings exist, so accept either.
      const descText = cmd.desc || cmd.description || '';
      const desc = highlightMatches(descText, typed, selected);
      if (menuLive) addHit(lines.length, 2, mInner, { kind: 'menuItem', index: off + j });
      lines.push(menuRow(mark + nameField + hint + ' '.repeat(pad) + desc));
    });
    const footer = isArgLevel
      ? `(${sel}/${totalMatches})  ${tr('tui.hint.insertDismiss', 'Enter or Tab to insert · Esc to dismiss')}`
      : `(${sel}/${totalMatches})`;
    if (lines.length - menuTop < menuCap) lines.push(menuRow(col(footer, C.gray)));
  }

// Inline `@file` candidate list: the same widget as the `/` menu above, so the
  const mentionLive = state.mentionOpen && state.mentionList && state.mentionList.length
    && !(state.menuOpen && state.menuList && state.menuList.length);
  const mentionSrc = mentionLive ? state.mentionList : (mentionGhost && mentionGhost.snap ? mentionGhost.snap.items : null);
  const mentionCap = mentionLive
    ? listOpenCap(state, Math.min(mentionSrc.length, MAX_MENU) + 1, state._mentionOpenAt, 'mention')
    : ghostRows(mentionGhost, 'mention');
  if (mentionSrc && mentionSrc.length && !takeover && mentionCap > 0) {
    const mentionSel = mentionLive ? state.mentionSel : (mentionGhost.snap.sel || 0);
    const mentionTop = lines.length;
    const totalMatches = mentionSrc.length;
    const sel = mentionSel + 1;
// Render the VISIBLE WINDOW, but decide "is this row the selected one" by the
    const off = mentionLive
      ? windowOffset(mentionSel, state.mentionOffset, totalMatches)
      : (mentionGhost.snap.offset || 0);
    const shown = mentionSrc.slice(off, off + MAX_MENU);
    shown.forEach((it, j) => {
      if (lines.length - mentionTop >= mentionCap - 1) return;
      const globalIndex = off + j;
      const selected = globalIndex === mentionSel;
      const mark = selected ? col('> ', C.cyan) : '  ';
      const rel = String(it.rel || it.label || '');
      const isDir = !!it.isDir;
// The SELECTED row highlights its WHOLE path; unselected rows use the dim
      const label = col(rel, selected ? (C.cyan + C.bold) : C.gray);
      const pad = Math.max(2, 40 - visualCol(rel));
      if (mentionLive) addHit(lines.length, 2, mInner, { kind: 'mentionItem', index: globalIndex });
      lines.push(menuRow(mark + label + ' '.repeat(pad)));
    });
    if (lines.length - mentionTop < mentionCap) {
      lines.push(menuRow(col(`(${sel}/${totalMatches})  ${tr('tui.hint.insertDismiss', 'Enter or Tab to insert · Esc to dismiss')}`, C.gray)));
    }
  }

  const cwd = state.cwd || '';
// Thinking suffix: "<model> thinking <level>". The level is shown whenever one
  const thinkLevel = state.effort && state.effort !== 'off' ? String(state.effort) : '';
  const thinking = state.reasoning
    ? (thinkLevel ? ` thinking ${thinkLevel}` : ' thinking')
    : state.seenThinking ? ' thinking' : '';
  const label = state.modelLabel || state.model || '';
// Plan / Focus / Swarm / PTC are mutually exclusive modes, so at most one badge is shown. Swarm uses a
  const modeBadge = state.ptcMode ? col('PTC', C.orange + C.bold)
    : state.vibe ? col('Vibe', C.spring + C.bold)
    : state.plan ? col('Plan', C.cyan + C.bold)
    : state.focus ? col('Focus', C.blue + C.bold)
    : state.swarm ? col('Swarm', C.spring + C.bold)
    : '';
  const parts = [];
  // Track the column range of the two fields made CLICKABLE, mode group and model,
  // so this row can register hitboxes for them. Everything else stays decoration.
  const statusRow = lines.length;        // the status line's frame row
  const slHits = [];                     // { col0, col1, kind }
  let slCol = 0;                         // running visual column
  const pushPart = (text, hit) => {
    if (parts.length) slCol += 2;        // parts are joined with two spaces
    const cw = visualCol(text);
    if (hit) slHits.push({ ...hit, col0: slCol, col1: slCol + cw - 1 });
    slCol += cw;
    parts.push(text);
  };
// The permission mode and the Plan/Focus badge are both "what mode am I in",
  let modeGroup = state.slMode !== false ? col(modeLabel(state.mode), C.orange + C.bold) : '';
  if (modeBadge) modeGroup = modeGroup ? modeGroup + ' ' + modeBadge : modeBadge;
  if (modeGroup) pushPart(modeGroup, { kind: 'statusMode' });
  if (state.slModel !== false && label) {
    const think = state.slEffort !== false ? thinking : '';
    pushPart(col(`${label}${think}`, C.white), { kind: 'statusModel' });
  }
  if (state.slTasks !== false) {
// Two SEPARATE badges, mirroring kimi-code's footer: `bashTasks` counts
    const ts = Object.values(state.tasks || {});
    const running = ts.filter((t) => t.status === 'running');
    const bashTasks = running.filter((t) => t.kind !== 'agent').length;
    const agentTasks = running.filter((t) => t.kind === 'agent').length;
// The badges are CLICKABLE: they open the task panel, which is where the running
    if (bashTasks > 0) {
      pushPart(col(tr('status.tasksBash', '[{n} task(s) running]', { n: bashTasks }), C.cyan), { kind: 'statusTasks' });
    }
    if (agentTasks > 0) {
      pushPart(col(tr('status.tasksAgent', '[{n} agent(s) running]', { n: agentTasks }), C.spring), { kind: 'statusTasks' });
    }
  }
  if (state.slCwd !== false && cwd) parts.push(col(cwd, C.gray));
// GIT badge: branch, then the working-tree diff totals. Placed AFTER the path so
  if (state.slGit !== false) {
    const gi = state._gitInfo;
    if (gi && gi.branch) {
// Branch name: pale yellow + bold. Branch and its diff are ONE part, joined
      let badge = C.bold + col(gi.branch, C.branch);
      if (gi.insertions || gi.deletions) {
        // Two colours so the direction is readable at a glance: +N green, -N red.
        const bits = [];
        if (gi.insertions) bits.push(col(`+${gi.insertions}`, C.green));
        if (gi.deletions) bits.push(col(`-${gi.deletions}`, C.red));
        badge += ' ' + bits.join(' ');
      }
// Push it, or the whole git segment: branch AND `+N -N`: is computed and
      parts.push(badge);
    }
  }
  const statusLeft = parts.join('  ');
// The session tallies: cost, turns, steps, tokens/sec: ride the RIGHT of this row. They
  const countsRight = col(
    statusTallyText({
      rounds: state.rounds || 0,
      steps: state.steps || 0,
      tokRate: state.tokRate || 0,
      cost: state._costText || '',
    }),
    C.white,
  );
  let statusRight = countsRight;
  if (todoCompact && !state.picker && !state.form) {
    statusRight = todoCompactLine(state.todos, Math.max(20, Math.floor(w * 0.45)));
  }
  // Plugin TUI widgets render into the status bar's right side.
  try { const wid = renderWidgets(); if (wid) statusRight && (statusRight += '   '); if (wid) statusRight = (statusRight || '') + wid; } catch {}
  lines.push(justify(statusLeft, statusRight, w));
// Clickable status fields: the mode group opens /permissions, the model name
  for (const h of slHits) addHit(statusRow, h.col0, h.col1, { kind: h.kind });

// The context row is now a BAR: the window's composition as colour, with the same
  const ctxText = `${uiText('context')} ${state.ctxPercent}% (${fmtTokens(state.ctxTokens || 0)}/${fmtTokens(state.ctxMax || 1)})`;
  const ctxSegs = contextSegments(state, state.cfg);
  const barRow = lines.length;
  const bar = state.ctxMax > 0
    ? renderContextBar(ctxSegs, state.ctxTokens || 0, state.ctxMax, w, ctxText)
    : { text: '', hits: [] };
  lines.push(bar.text || ' '.repeat(w));
// Every segment is a hover target, INCLUDING one too narrow to carry a label: pointing at
  for (const hit of bar.hits) {
    addHit(barRow, hit.col0, hit.col1, { kind: 'ctxSegment', data: hit.data });
  }

// The last row: a hovered segment's caption, else the short-lived notice, on the left; the
  const barHover = resolveHoverHit(state, hits);
  const segCaption = (barHover && barHover.kind === 'ctxSegment' && barHover.row === barRow)
    ? segmentCaption(barHover.data, ctxSegs[barHover.data] || 0)
    : '';
  const tipText = (state.slTips !== false && state.tip) ? col(state.tip, C.gray) : '';
// The confirm prompt takes this slot ahead of the hover caption and the notice. It is the
  const noticeText = noticeH ? col(noticeTyped(state), noticeFade(state)) : '';
  const leftText = state.confirmExit
    ? col(fitAnsi('Press Ctrl+C again to exit', w - visualCol(tipText) - 2), C.yellow)
    : (segCaption
      ? col(segCaption, C.white)
      : noticeText);
  if (state.historySearch) {
    const hs = state.historySearch;
    lines.push(fitAnsi(col('  ' + uiText('History search') + ': ', C.cyan) + col(hs.query, C.white) + col('  ' + uiText('Ctrl+R next older · ↓ newer · Enter keep · Esc cancel'), C.gray), w));
  } else if (state.transcriptFind) {
    const tf = state.transcriptFind;
    const label = `${uiText('Find: ')}${tf.query}  `;
    const countText = tf.query
      ? (tf.matches.length ? `${tf.cur + 1}/${tf.matches.length}` : uiText('no matches'))
      : uiText('Enter next · ↑ prev · Esc close');
    lines.push(fitAnsi(col('  ' + label, C.cyan) + col(countText, tf.matches.length || !tf.query ? C.gray : C.red), w));
  } else {
    lines.push(justify(leftText, tipText, w));
  }


// Normalize EVERY row to exactly `w` columns BEFORE anything composites onto it.

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] == null ? '' : lines[i];
    lines[i] = isImageRow(l) ? l : fitAnsi(l, w);
  }
  let topPad = 0;
  if (lines.length < h) { topPad = h - lines.length; }
  while (lines.length < h) lines.unshift(' '.repeat(w));
  let topTrim = 0;
  if (lines.length > h) { topTrim = lines.length - h; lines.splice(0, topTrim); }
// An OPEN OVERLAY ABSORBS THE POINTER. Every control the frame registered while the
  const overlayRows = overlayCardRows
    ? { from: overlayCardRows[0] + topPad - topTrim, to: overlayCardRows[1] + topPad - topTrim }
    : null;
  const hitboxes = hits
    .map((hb) => ({ ...hb, row: hb.row + topPad - topTrim }))
    .filter((hb) => hb.row >= 0 && hb.row < h)
    .filter((hb) => !overlayRows || (hb.row >= overlayRows.from && hb.row <= overlayRows.to));
// The body's screen origin needs the SAME correction the hitboxes just got:
  if (state._bodyScreenTop != null) state._bodyScreenTop += topPad - topTrim;

// NOTE: the hover tint is applied AFTER the picker's cell layer, further down. It used

  let cursor;
  let cursorVisible;
  if (dialogCaret) {
// A dialog is drawn at the TOP of the frame: the filler rows go BELOW it
    cursor = { row: Math.min(dialogCaret.row + topPad, h - 1), col: Math.min(dialogCaret.col, w - 1) };
    cursorVisible = true;
  } else if (questionCaret) {
// The AskUserQuestion box sits MID-frame (chat above, composer below), so its
    cursor = {
      row: Math.max(0, Math.min(questionCaret.row + topPad - topTrim, h - 1)),
      col: Math.min(questionCaret.col, w - 1),
    };
    cursorVisible = true;
  } else if (dialog) {
    cursor = { row: 0, col: 0 };
    cursorVisible = false;
  } else {
    const menuH = (state.menuOpen && state.menuList.length && !dialog)
      ? listOpenCap(state, Math.min(state.menuList.length, MAX_MENU) + 1, state._menuOpenAt, 'menu')
      : ghostRows(menuGhost, 'menu');
// The `@file` list occupies the same rows as the `/` menu, and it pushes the
    const mentionH = (state.mentionOpen && state.mentionList.length && !dialog)
      ? listOpenCap(state, Math.min(state.mentionList.length, MAX_MENU) + 1, state._mentionOpenAt, 'mention')
      : ghostRows(mentionGhost, 'mention');
    // The confirm prompt is NOT a term here: it shares the tip row, which is already inside
    // STATUS_H, so counting it made the caret jump up a line every time Ctrl+C was pressed.
    const bottomChrome = STATUS_H + CTX_H + menuH + mentionH;
    // `- 2`: the two rules that bound the composer. The input's last row sits above the lower rule, which sits above
    // the status line.
    const caretScreenRow = h - bottomChrome - 2 - (composer.rows.length - 1 - composer.caretRow);
    cursor = {
      row: Math.max(0, Math.min(caretScreenRow, h - 1)),
      col: Math.min(Math.max(0, composer.caretCol), w - 1),
    };
    cursorVisible = true;
  }

// Modal backdrop + the card's cell layer. Both run LAST, once every row of the frame
  if (pickerCard) {
// The frame geometry is only final here: `topPad` rows were pushed above and
    const at = pickerCard.at + topPad - topTrim;
// The card's columns, plus the one-column gutter on each side. The card's own
    const gutterL = pickerCard.padLeft - 1;
    const gutterR = pickerCard.padLeft + pickerCard.boxW;
    // Pass 1: recede the backdrop by the SAME opacity the card carries, so opening
    // fades the whole scene in and dismissal fades it out together.
    const backDim = pickerCard.opacity != null ? pickerCard.opacity : 1;
    for (let r = 0; r < lines.length; r++) {
      if (lines[r] == null) continue;
      const inCard = r >= at && r < at + pickerCard.height;
      if (!inCard) { lines[r] = dimRange(lines[r], 0, w, backDim); continue; }
      lines[r] = dimRange(dimRange(lines[r], 0, pickerCard.padLeft, backDim), pickerCard.padLeft + pickerCard.boxW, w, backDim);
      // The gutters are cleared AFTER the dimming, never before: blanking resets a
      // cell's style, so a blank written first would simply be dimmed again.
      if (gutterL >= 0) lines[r] = blankRange(lines[r], gutterL, gutterL + 1);
      if (gutterR < w) lines[r] = blankRange(lines[r], gutterR, gutterR + 1);
    }
// Pass 2: composite the card's cell layer over the dimmed backdrop. Every cell of
    for (let i = 0; i < pickerCard.layer.length; i++) {
      const r = at + i;
      if (r < 0 || r >= lines.length) continue;
      lines[r] = drawFrameBuffer(lines[r] == null ? ' '.repeat(w) : lines[r], pickerCard.layer[i], pickerCard.padLeft);
    }
  }

  {
// Hover tint, resolved EVERY frame from the current pointer against this frame's
    const hv = resolveHoverHit(state, hitboxes);
    const reduced = reducedMotionOn(state);
    if (hv && hv.row >= 0 && hv.row < lines.length) {
      const key = `${hv.row}:${hv.col0}:${hv.col1}`;
// A DIFFERENT TARGET THAN THE LAST ONE FADES THE OLD ONE OUT. The pointer moving
      if (state._hoverFade && state._hoverFade.key !== key) {
        const dying = state._hoverFade;
        const outAmt = reduced ? 0 : hoverAmount(state, dying.key, false);
        if (outAmt > 0 && dying.row >= 0 && dying.row < lines.length && dying.row !== hv.row) {
          lines[dying.row] = tintRange(lines[dying.row], dying.col0, dying.col1 + 1, outAmt);
        }
      }
      const amt = reduced ? 1 : hoverAmount(state, key, true);
// `col1` is the LAST included column (see hitAt), but tintRange takes a
      lines[hv.row] = tintRange(lines[hv.row], hv.col0, hv.col1 + 1, amt);
      state._hoverFade = { row: hv.row, col0: hv.col0, col1: hv.col1, key };
    } else if (state._hoverFade) {
      const f = state._hoverFade;
      const amt = reduced ? 0 : hoverAmount(state, f.key, false);
      if (amt > 0 && f.row >= 0 && f.row < lines.length) {
        lines[f.row] = tintRange(lines[f.row], f.col0, f.col1 + 1, amt);
      } else {
        state._hoverFade = null;
      }
    }
  }

  // Back-to-bottom chip at the bottom-right of the chat area, shown only while scrolled
  // up. A filled chip rather than box-drawing glyphs: `╭ ╰` and `↓` are ambiguous-width.
  {
    const total = state._chatTotal || 0;
    const bodyTop = state._bodyScreenTop;
    const bodyH = state._bodyH || 0;
    const scrolledUp = (state.scroll || 0) > 0;
    const bodyClear = !pickerCard && !dialog;
    if (scrolledUp && total > bodyH && bodyClear && bodyTop != null && bodyH > 0) {
      const last = bodyTop + bodyH - 1;
      const btn = ' ↓ ';
      const bw = visualCol(btn);
      const col0 = w - 2 - bw;                    // one column in from the scrollbar rail
      if (col0 > 1 && last < lines.length) {
// BG FIRST, then the fg: the scrollbar test reads a rail cell as `fg-escape
        const m = state._lastMouse;
        const hovered = !!m && ((m.row || 1) - 1) === last
          && (m.col || 1) - 1 >= col0 && (m.col || 1) - 1 < col0 + bw;
        const fill = hovered ? C.selBg : C.bgPanel;
        lines[last] = drawFrameBuffer(lines[last] == null ? ' '.repeat(w) : lines[last], parseCells(col(btn, fill + C.cyan)), col0);
        // Push into `hitboxes` directly: `hits` was already copied into it before this overlay.
        hitboxes.push({ row: last, col0, col1: col0 + bw - 1, kind: 'backToBottom' });
      }
    }
  }

// THE PAGE COLOUR IS THE BASE OF EVERY ROW, and it is re-asserted after every reset the row embeds: an
  let pageBase = C.bg;
  if (pickerCard && pickerCard.opacity != null && TRUECOLOR) {
    const pg = /48;2;(\d+);(\d+);(\d+)/.exec(C.bg);
    if (pg) {
      const base = [Number(pg[1]), Number(pg[2]), Number(pg[3])];
      const toward = 1 - (1 - DIM_BACKGROUND_SCALE) * 0.55;
      const k = Math.max(0, Math.min(1, pickerCard.opacity));
      // k=1 lands on the SAME dimmed page the full dim uses, so the blank columns a row
      // carries past its text don't snap back to the raw page on the last fade frame.
      pageBase = bgRgb(
        Math.round((base[0] * toward) * k + base[0] * (1 - k)),
        Math.round((base[1] * toward) * k + base[1] * (1 - k)),
        Math.round((base[2] * toward) * k + base[2] * (1 - k)),
      );
    }
  }
  let padded = lines.map((l) => {
    if (isImageRow(l)) return l;   // a bitmap payload is not text; a trailing background would corrupt it
    const base = fitAnsi(l, w).replace(/\x1b\[0m/g, `\x1b[0m${pageBase}`);
    return pageBase + base;
  });
// It used to skip the bottom status block on a continued/resumed session (the note
  padded = bootReveal(padded, state, null);
  // Mixin seam: beforeRender - plugins may rewrite the painted lines. Runs before the
  // ANSI string is built so the change actually reaches the screen.
  try { const out = runPatchSync('beforeRender', { lines: padded, state, cols: w, rows: h }, (c) => c); if (out && Array.isArray(out.lines)) padded = out.lines; } catch (e) {}
// Draw the block caret ourselves (composer OR dialog field / search box) and
  if (cursorVisible && cursor.row >= 0 && cursor.row < padded.length) {
    padded[cursor.row] = caretBlock(padded[cursor.row], cursor.col);
  }
  const cursorShape = hideCursor();

  const ansi = `\x1b[H` + padded.join('\n')
    + `\x1b[${cursor.row + 1};${cursor.col + 1}H` + cursorShape;
// Lift every image payload out of the text rows. What remains in `padded` is blank, which is what the
  const viewportTop = Math.max(0, (state && state._bodyTop) || 0);
  // Lift the pictures out of BODY rows: that is the grid the painter compares. `padded` is the window cut
  // from the body afterwards, so its own copies of those rows have to be blanked as well.
  const images = [];
// Where body row `_bodyTop` sits on the final screen. A body row only equals its screen row when the
  const bodyOrigin = state && state._bodyScreenTop != null
    ? { screenTop: state._bodyScreenTop, bodyTop: state._bodyTop != null ? state._bodyTop : 0 }
    : null;
  const scanStart = Math.max(0, viewportTop - (12 - 1));   // TEX_MAX_ROWS from src/tex/index.js
  const bodyScanEnd = Math.min(body.length, viewportTop + bodyH);
  for (let i = scanStart; i < bodyScanEnd; i++) {
    const bodyRow = body[i];
    if (!bodyRow) continue;
    if (!isImageRow(bodyRow)) continue;
    const parsed = parseImageRow(bodyRow);
    if (!parsed) continue;
    if (bodyOrigin) {
      const screenRow = bodyOrigin.screenTop + (i - bodyOrigin.bodyTop);
      const panelTop = Math.max(0, bodyOrigin.screenTop);
      const panelBottom = Math.min(h, bodyOrigin.screenTop + bodyH);
      const firstRow = Math.max(screenRow, panelTop);
      const lastRow = Math.min(screenRow + parsed.rows, panelBottom);
      if (lastRow > firstRow) {
        // The column is part of the placement: every transcript row opens with a one-column pad. A picture
        // clipped at the top keeps its `row` negative so the painter knows how many pixel rows to cut.
        images.push({
          row: screenRow,
          rows: parsed.rows,
          cols: parsed.cols,
          seq: parsed.sequence,
          col: 1,
          // What produced the payload, so the painter can regenerate it from a later pixel row when the
          // picture straddles the top of the window. See `placeImage`.
          source: parsed.source,
          // The rows this picture may occupy, so the painter can clip the bottom as well as the top.
          clipTop: panelTop,
          clipBottom: panelBottom,
        });
      }
    }
    body[i] = '';
    for (let r = 1; r < parsed.rows && i + r < body.length; r++) body[i + r] = '';
  }

  // The same rows, in the window array.
  for (let i = 0; i < padded.length; i++) {
    if (isImageRow(padded[i])) padded[i] = '';
  }

  let _frame = { ansi, lines: padded, body, images, viewportTop, cursor, cursorVisible, width: w, height: h,
           cursorRow: cursor.row, cursorCol: cursor.col, cursorShape, hitboxes, composerMeta: composer.meta };
  // Mixin seam: afterRender - plugins may modify the final frame (overlay, banner).
  try { const out = runPatchSync('afterRender', { frame: _frame, state }, (c) => c); if (out && out.frame) _frame = out.frame; } catch (e) {}
  return _frame;
}

// Differential paint: emit cursor-positioning + content for ONLY the rows whose
const CR = '\r';
// Synchronized output: the terminal holds the frame until END, so a repaint that
// rewrites 30 rows lands as one update instead of 30 visible steps.
const SYNC_BEGIN = '\x1b[?2026h';
const SYNC_END = '\x1b[?2026l';

// The painter crops a picture that straddles the top of the window, and it must crop on a PIXEL row, not on a
setImageRegenerator((source, skipTop, maxColumns, maxHeight) => {
  const capable = mathImageCapable();
  if (!capable) return null;
  // Loaded on first use: until it arrives the painter keeps the existing bitmap rather than re-cropping it, which is
  // the same frame it would have drawn anyway.
  const T = loadTexRegen();
  if (!T) return null;
  const image = T.encodeTexImage(source, {
    protocol: capable.protocol,
    cell: capable.cell,
    colour: MATH_INK,
    skipTop,
    maxWidth: maxColumns,
    maxHeight,
  });
  return image ? image.sequence : null;
});

/** Turn a frame into the bytes that update the screen. */
// ---- the cell-grid painter ----------------------------------------------

// The frame composer still produces rows of styled strings, because every surface here was written against
const screenState = screenPools();
let prevScreen = null;

export function paintCellFrame(frame, resendImages) {
  const rows = frame.lines || [];
  const bodyRows = frame.body || rows;
  const width = frame.width || 80;
  const height = Math.max(1, frame.height || rows.length);
  const images = frame.images || [];

// THE `shownImages` RECORD IS NEVER CLEARED HERE.

// WHICH PICTURES THIS FRAME CAN ACTUALLY HAVE ON SCREEN, decided BEFORE any cell is touched.
  const drawable = [];
  let budget = IMAGE_FRAME_BUDGET;
  for (const img of images.slice(0, IMAGE_FRAME_MAX)) {
    // Visible inside BOTH the screen and the transcript panel: a picture clipped away at the bottom no
    // longer reaches into the composer.
    const span = placementRows(img, height);
    if (span.to <= span.from) continue;
    if (img.seq.length > budget) continue;                        // over this frame's payload budget
    budget -= img.seq.length;
    drawable.push(img);
  }

  const screen = createScreen(width, height, screenState.charPool, screenState.stylePool);
  paintRows(screen, rows, screenState.stylePool);
  // Blank ONLY the cells a picture will cover, and only its own columns: the last column of these rows is
  // the scrollbar, and the rest of the row still belongs to the interface.
  for (const img of drawable) {
    const span = placementRows(img, height);
    const from = Math.min(width, Math.max(0, img.col || 0) + 1);
    const to = Math.min(width, from + Math.max(0, img.cols) - 1);
    const w = to - from;
    const h = span.to - span.from;
    if (w > 0 && h > 0) screen.clear(from, span.from, w, h, 0);
  }

  const cursorRow = (frame.cursorRow || 0);
  const cursor = `\x1b[${Math.max(1, cursorRow + 1)};${(frame.cursorCol || 0) + 1}H` + (frame.cursorShape || '');
  const out = diffScreens(prevScreen, screen, drawable.map((img) => ({ ...img, col: img.col || 0 })), {
    cursor,
    shown: shownImages,
    budget: IMAGE_FRAME_BUDGET,
    maxImages: IMAGE_FRAME_MAX,
    cellHeight: mathCellHeight(),
    before: syncOutputUsable() ? SYNC_BEGIN : '',
    after: syncOutputUsable() ? SYNC_END : '',
  });



// The rows the pictures own THIS frame, so the NEXT frame knows which rows to repaint as text once a
  const owned = [];
  for (const img of drawable) {
    const span = placementRows(img, height);
    for (let y = span.from; y < span.to; y++) owned.push(y);
  }
  screen.imageRows = owned;
  screen.bodyRows = bodyRows.length;
  prevScreen = screen;
  return out;
}

/** What the terminal is currently believed to be showing: one entry per placement, keyed by raster AND */
const shownImages = new Map();

/** Bytes of picture payload one frame may carry. */
const IMAGE_FRAME_BUDGET = 256 * 1024;
/** At most this many pictures in one frame, for the same reason the byte budget exists. */
const IMAGE_FRAME_MAX = 12;

/** Forget every picture the terminal is believed to show, so the next paint sends them all again. */
export function resetShownImages() {
  shownImages.clear();
}

/** Forget the previous grid, so the next paint is a full one. */
export function resetCellFrame() {
  prevScreen = null;
}

export function diffFrame(prev, next, resendImages = true) {
  let shape = '';
  if (!prev || prev.cursorShape !== next.cursorShape) shape = next.cursorShape;
  const pos = `\x1b[${next.cursorRow + 1};${next.cursorCol + 1}H`;

// Synchronized output (DEC 2026) is wrapped around every write only when the
  const before = syncOutputUsable() ? SYNC_BEGIN : '';
  const after = syncOutputUsable() ? SYNC_END : '';

  const sizeChanged = !prev || prev.width !== next.width || prev.height !== next.height;
  if (sizeChanged) {
    let out = before;
    for (let i = 0; i < next.lines.length; i++) {
      if (isImageRow(next.lines[i])) {
        const parsed = parseImageRow(next.lines[i]);
        if (!resendImages) {
          // The terminal is still showing it; only skip the rows it occupies so they are not blanked.
          if (parsed && parsed.rows > 1) i += parsed.rows - 1;
          continue;
        }
        const placed = imageBytes(next.lines[i], i, '\x1b[0m');
        if (placed) {
          out += placed.bytes;
          i += Math.max(0, placed.covered - 1);
          continue;
        }
      }
      out += `\x1b[${i + 1};1H\x1b[2K` + next.lines[i] + CR;
    }
    out += after + pos + shape;
    return out;
  }

  const maxLines = Math.max(prev.lines.length, next.lines.length);
  let first = -1, last = -1;
  for (let i = 0; i < maxLines; i++) {
    const a = i < prev.lines.length ? prev.lines[i] : '';
    const b = i < next.lines.length ? next.lines[i] : '';
    if (a !== b) { if (first === -1) first = i; last = i; }
  }
  if (first === -1) {
    return pos + shape;
  }

  let out = before;
// Only [first, last] changed; rewriting to the bottom of the screen made a
  let reach = Math.min(next.lines.length, last + 1);
  for (let i = 0; i < next.lines.length; i++) {
    if (!isImageRow(next.lines[i])) continue;
    const p = parseImageRow(next.lines[i]);
    if (p) reach = Math.max(reach, Math.min(next.lines.length, i + p.rows));
  }

  for (let i = first; i < reach; i++) {
    if (isImageRow(next.lines[i])) {
      const placed = imageBytes(next.lines[i], i, '\x1b[0m');
      if (placed) {
        out += placed.bytes;
        i += Math.max(0, placed.covered - 1);
        continue;
      }
    }
    out += `\x1b[${i + 1};1H\x1b[2K` + next.lines[i] + CR;
  }

// No "clear the trailing rows" pass is needed: composeFrame always returns
  out += after;
  out += pos + shape;
  return out;
}


function renderFieldValue(field, active) {
  const val = field.value || '';
  if (field.kind === 'mask') {
    const masked = '•'.repeat(val.length);
    return active ? col(masked || ' ', C.white) : col(masked, C.white);
  }
  return active ? col(val || ' ', C.white) : col(val, C.white);
}
function fieldCaretCol(field, active) {
  const val = field.value || '';
  const shown = field.kind === 'mask' ? '•'.repeat(val.length) : val;
  const c = Math.max(0, Math.min(shown.length, field.caret || 0));
  return visualCol(shown.slice(0, c));
}
// ---- prompt history (persisted across restarts, PER SESSION) ----------------
const HISTORY_MAX = 500;

/** The history file for a session. No id falls back to the shared file, which is what a session that was never */
function historyFile(sessionId) {
  const dir = (() => {
    try { return path.dirname(hncodeConfigFile()); } catch { return path.join(os.homedir(), '.hncode'); }
  })();
  // One directory, one file per session: the id is a hex-ish token, so it is safe as a filename, but it is
  // sanitised anyway: a session id from an imported file must not be able to name a path.
  const safe = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!safe) return path.join(dir, 'history.json');
  return path.join(dir, 'history', `${safe}.json`);
}

export function loadHistory(sessionId) {
  try {
    const raw = fs.readFileSync(historyFile(sessionId), 'utf8');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => typeof x === 'string' && x.trim() !== '').slice(-HISTORY_MAX);
  } catch {
    return [];
  }
}

export function saveHistory(list, sessionId) {
  try {
    const file = historyFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Newest last, capped, and de-duplicated while keeping order.
    const seen = new Set();
    const out = [];
    for (const x of (list || []).slice(-HISTORY_MAX)) {
      if (typeof x !== 'string' || !x.trim()) continue;
      if (seen.has(x)) continue;
      seen.add(x);
      out.push(x);
    }
    fs.writeFileSync(file, JSON.stringify(out, null, 0), 'utf8');
  } catch { /* history is a convenience; never break the session over it */ }
}

/** The directory holding one history file per session. */
function historyDir() {
  const dir = (() => {
    try { return path.dirname(hncodeConfigFile()); } catch { return path.join(os.homedir(), '.hncode'); }
  })();
  return path.join(dir, 'history');
}

/** Forgets one session's prompt history. */
export function deleteHistory(sessionId) {
  try { fs.unlinkSync(historyFile(sessionId)); return true; } catch { return false; }
}

/** Drops history files whose session no longer exists. */
export function pruneHistory(liveIds) {
  const keep = liveIds instanceof Set ? liveIds : new Set(liveIds || []);
  const dir = historyDir();
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; }   // no directory yet: nothing to prune
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (keep.has(id)) continue;
    try { fs.unlinkSync(path.join(dir, name)); removed++; } catch { /* locked or already gone */ }
  }
  return removed;
}

// ---- state factory ----
export function makeState({ cfg, session, opts }) {
  const cwd = session.workspace || cfg.workspace || process.cwd();
// The session's thinking level. Restored from the session (so a resume keeps the
  const effort = (session && session.effort) || cfg.effort || (cfg.reasoning ? 'on' : 'off');
  return {
    // No model chosen yet: the interface says so instead of refusing to start.
    modelMissing: !!(opts && opts.modelMissing),
    workspace: cwd,
    cfg,
// The SAME session local this function already reads for `effort`, kept on the state
    session: session || null,
    provider: cfg.provider || '',
    model: cfg.model || '',
// REDUCED MOTION and the sweep-edge shape are copied onto the STATE, not read
    reducedMotion: !!cfg.reducedMotion,
    shimmerEdge: cfg.shimmerEdge || 'cosine',
// THE ASYNC NARRATOR PROBE. resolveConfig answered `false` synchronously to keep the launch
    reducedMotionLive: (() => {
      setNarratorDetectedHook(() => {
        if (!cfg.reducedMotion && state && state.reducedMotion !== true) {
          state.reducedMotion = true;
          viewCur && viewCur.renderSoon && viewCur.renderSoon();
        }
      });
      return true;
    })(),
// How much of the display-only transcript is written to disk. These rows: a notice, a
    saveHistory: !(session && session.saveHistory === false),
// Reasoning is split out because it is the bulk of the cost: a long session's file
    saveThinking: !(session && session.saveThinking === false),
    modelLabel: modelLabel(cfg) || cfg.model || '',
    // CLI flags win; otherwise resume whatever the session was left in.
    mode: opts.auto ? 'auto' : opts.yolo ? 'yolo' : ((session && session.mode) || 'ask'),
    reasoning: effort !== 'off',
    // The grade itself, so `/effort` and the status line agree from the first frame instead of only after the
    // picker has been opened once.
    effort: effort === 'on' ? 'on' : effort,
    seenThinking: false,
    expanded: false,
// A finished list is not restored. A session saved BEFORE this rule existed can still carry one,
    todos: (session && Array.isArray(session.todos) && !todosAllComplete(session.todos))
      ? session.todos
      : [],
    todosExpanded: false,
    cwd,
    cwdOverride: null,
    tip: '',
    ctxPercent: (session && session.ctxReportedOnce && Number.isFinite(session.ctxTokens)
      && Number.isFinite(session.ctxMax) && session.ctxMax > 0)
      ? usagePercent(session.ctxTokens, session.ctxMax)
      : 0,
    // Set once the endpoint reports a real context size; from then on the local estimate is not used.
    ctxReportedOnce: !!(session && session.ctxReportedOnce && Number.isFinite(session.ctxTokens)),
    ctxTokens: (session && session.ctxReportedOnce && Number.isFinite(session.ctxTokens))
      ? session.ctxTokens
      : 0,
    ctxMax: (session && Number.isFinite(session.ctxMax) && session.ctxMax > 0)
      ? session.ctxMax
      : (cfg.maxContextTokens || 512000),
    rounds: (session && session.rounds) || 0,
    turnStart: 0,
    steps: (session && session.steps) || 0,
    lastTurnMs: (session && session.lastTurnMs) || 0,
    // Step-size history for /usage's trend chart, persisted on the session so it
    // survives a --resume (in-memory only otherwise). Bounded at write time.
    tokenHistory: (session && Array.isArray(session.tokenHistory)) ? session.tokenHistory.slice() : [],
    _stepsBase: 0,
    _turnSteps: 0,
// How many times the session-naming request has been tried this run. Capped
    titleAttempts: 0,
    tokRate: 0,
    chat: [],
    scroll: 0,
    selection: null,
    sbDrag: false,
    sbDragOffset: 0,
    sbHover: false,
// Todo panel resize: the top rule is a drag handle. `todoRows` is the
    todoRows: undefined,
    todoResizeHover: false,
    todoResizeDrag: false,
    todoResizeStart: null,
// Queue panel resize: the top rule is a drag handle. `queueRows` is the
    queueRows: undefined,
    queueResizeHover: false,
    queueResizeDrag: false,
    queueResizeStart: null,
    // Turn-start animation: while non-null, the Working row renders the typing
    // and color-fill animation for 1s before starting the normal pulse cycle.
    startAnim: null,   // { start }
    hoverHit: null,
    input: '',
    caret: 0,
// 'prompt' (talk to the model) or 'bash' (run the line in the shell). Typing
    inputMode: 'prompt',
    composerSel: null,
    pastes: new Map(),
    pasteCounter: 0,
// A QUEUED LINE SURVIVES A RESTART. The composer collects these while a turn runs, and they used to live only
    queued: Array.isArray(session && session.queued) ? session.queued.slice() : [],
    running: false,
    spin: 0,
    workMsg: WORKING_MESSAGES[0],   // chosen once per turn
// (swarm state is set below from the session: see the `swarm:` line after
    finishAnim: null,   // { start, from, to }
    mouse: true,
    menuOpen: false,
    menuList: [],
    menuSel: 0,
    menuOffset: 0,
// Inline `@file` candidate list: the same widget as the `/` menu, rendered in
    mentionOpen: false,
    mentionList: [],
    mentionSel: 0,
    mentionOffset: 0,
// THE GOAL IS SESSION STATE, like `plan` and `focus` right below it. It used to start empty on
    objective: (session && session.objective) || '',
    goalPaused: !!(session && session.goalPaused),
    goalOwner: (session && session.goalOwner) || 'agent',
    plan: !!(session && session.plan),
    planPath: (session && session.planPath) || null,
    focus: !!(session && session.focus),
    // PTC mode is per-SESSION for the same reason as focus: it changes which tools the model is even offered, so a
    // resume that forgot it would quietly hand the model a different toolset than the one it was working with.
    ptcMode: !!(session && session.ptcMode),
// PREWALK (/prewalk): plan on this session's model, then hand implementation to a cheaper model.
    prewalk: !!(session && session.prewalk),
    prewalkUsed: !!(session && session.prewalkUsed),
    prewalkFrom: (session && session.prewalkFrom) || '',
    prewalkInto: (session && session.prewalkInto) || '',
    // AUTORESEARCH (/autoresearch): the experiment record for the optimization loop. Null when off.
    autoresearch: (session && session.autoresearch) || null,
// Swarm mode is per-SESSION, like plan/focus, not just per-config: it is
    swarm: !!(session && session.swarm),
    effort,
    // Theme removed - forced dark only
    addDirs: [],
    tasks: {},
// Output-token timestamps behind the tok/s readout, and the last computed rate.
    _tokTimes: [],
    tokRate: 0,
    pickerQuery: '',
    pickerCategory: null,  // active filter category (null = "All")
    pickerCategories: null,
    form: null,
    // AskUserQuestion dialog: { items, index, sel, picked:Set, multiSelect-going
    // state, editing, text, resolve }. Non-null while the user is answering.
    question: null,
    // Plan approval: { plan, resolve } while the user reviews a <|plan|> in Plan
    // mode. Mirrors approvalPending, but for the whole plan rather than one tool.
    planPending: null,
    // /tasks full-screen browser: { tasks, filter, selectedIndex, listScroll,
    // pendingStop, flash, flashTimer } or null when closed.
    tasksPanel: null,
    // Output viewer state (makeViewerState result) or null.
    tasksViewer: null,
    // Swarm mode (/swarm): when on, the prompt tells the model to decompose work
    // across parallel subagents via AgentSwarm.
    swarm: false,
    // VIBE MODE (/vibe): per-SESSION like swarm and focus. The director keeps only read tools and
    // worker-control tools; the write tools are filtered out (see the toolFilter block in runTurn).
    vibe: !!(session && session.vibe),
    panel: null,
    notice: '',
    noticeKind: 'info',
    confirmExit: false,
    // Per session: ↑ must offer what was typed in THIS conversation, not in another one.
    history: loadHistory(session && session.id),
    historyIdx: -1,
    // dsh-TUI draft-ownership rule: a composer draft belongs to ONE session. Switching
    // sessions parks it under the old id and restores the target session's own draft,
    // so text never crosses a /new or /resume boundary.
    draftBySession: new Map(),
    draftOwner: (session && session.id) || '',
    pasteBurst: new PasteBurst(),
    killRing: new KillRing(),
    undoStack: new UndoStack(),
    lastAction: null,
    _tipIndex: 0,
// Provider-reported token totals for the whole session (see the `usage`
    usage: (session && session.usage) || {},
    // The most recent single request's report, for a per-request readout.
    lastUsage: null,
// Spend cache for the status bar (see refreshCost). Declared here with the rest
    _costUsd: null,
    _costKnown: false,
    _costText: null,        // the amount as printed, in the display currency
    _costCurrency: 'USD',
    _costRate: null,        // the rate used, or null when the figure is USD
    // The last rate MEASURED, kept so it survives the end of the turn that produced it. The
    // live window is a second wide; see the timer that reads it.
    _lastTokRate: 0,
  };
}

// Pick a RANDOM tip, never the same one twice in a row. Any legacy "Tip #N:"
// prefix is stripped so the status line never shows a number.
export function setTip(state) {
  if (TIPS.length === 0) return;
  if (TIPS.length === 1) { state.tip = uiText(stripTipPrefix(TIPS[0])); return; }
  let i;
  do { i = Math.floor(Math.random() * TIPS.length); }
  while (i === state._tipIndex);
  state._tipIndex = i;
  state.tip = uiText(stripTipPrefix(TIPS[i]));
}

function stripTipPrefix(s) {
  return String(s).replace(/^Tip #\d+:\s*/i, '');
}

// `convRowFor` lives in session.js now: the Web daemon needs the same

// Split a history into { kept, dropped } for compaction. Pure, so the boundary
export function planCompaction(msgs, cfg, ratio, maxCtx) {
  const list = Array.isArray(msgs) ? msgs : [];
// With an explicit ratio, keep `1 - ratio` OF THE CURRENT HISTORY. Without one,
  const used = estimateMessagesTokens(list, cfg);
  const keepRatio = (cfg && typeof cfg.compactKeepRatio === 'number'
    && cfg.compactKeepRatio > 0 && cfg.compactKeepRatio < 1) ? cfg.compactKeepRatio : 0.2;
  const keepBudget = (ratio !== null)
    ? Math.max(1, Math.floor(used * (1 - ratio)))
    : Math.max(1, Math.floor((used || (maxCtx || 512000) * 0.85) * keepRatio));

// Price each message ONCE, and memoise it. `tokOf(m)` used to call
  const tokOf = (m) => messageTokens(m, cfg);
  let keepFrom = list.length;
  let keptTokens = 0;
  while (keepFrom > 0) {
    const n = list.length - keepFrom;              // already-kept count
    if (n >= 2 && keptTokens >= keepBudget) break;
    const t = tokOf(list[keepFrom - 1]);
    // Always keep at least the last two messages, however big they are.
    if (n >= 2 && keptTokens + t > keepBudget) break;
    keptTokens += t;
    keepFrom--;
  }
  while (keepFrom > 0 && keepFrom < list.length && list[keepFrom].role === 'tool') keepFrom--;
  return { kept: list.slice(keepFrom), dropped: list.slice(0, keepFrom) };
}

export function reconstructChat(s) {
// Shell commands the user ran with `!` are shown on resume at the position they
  const shellByAnchor = new Map();
  const shells = (s && s.shellHistory) || [];
  for (const sh of shells) {
    // A malformed entry must not take the whole resume down: `sh.anchor` on a
    // null threw right here, before the guard inside emitShells() could help.
    if (!sh || typeof sh !== 'object') continue;
    const a = Number(sh.anchor != null ? sh.anchor : 0);
    if (!shellByAnchor.has(a)) shellByAnchor.set(a, []);
    shellByAnchor.get(a).push(sh);
  }
  // Emit the shell block for anchor `a` (command + its output) onto `out`.
  const emitShells = (out, a) => {
    for (const sh of shellByAnchor.get(a) || []) {
      // Same junk-entry guard as the messages loop: a malformed shellHistory
      // entry must not take the whole resume down with it.
      if (!sh || typeof sh !== 'object') continue;
      out.push({ role: 'bash', text: String(sh.cmd || '') });
// `ok` is null while the command is still running (the entry is written
      if (sh.result) out.push({ role: 'tool_result', text: String(sh.result), failed: sh.ok === false });
// The `[cmd: done in 1s]` receipt is added to the transcript AFTER the
      if (sh.ok === true || sh.ok === false) {
        const ms = (sh.doneAt && sh.ts) ? Math.max(0, sh.doneAt - sh.ts) : 0;
        const label = `${String(sh.cmd || '').split('\n')[0]} — ${sh.ok ? 'done' : 'failed'} in ${fmtDuration(ms)}`;
        out.push({ role: 'system', text: `[${label}]` });
      }
    }
  };

// Rows that live ONLY on screen, from an earlier session. `session.messages` holds what
  const transcriptByAnchor = new Map();
  for (const ev of ((s && s.transcript) || [])) {
    if (!ev || typeof ev !== 'object' || !ev.row) continue;
    const a = Number(ev.anchor != null ? ev.anchor : 0);
    if (!transcriptByAnchor.has(a)) transcriptByAnchor.set(a, []);
    transcriptByAnchor.get(a).push(ev.row);
  }
  const emitTranscript = (out, a) => {
    for (const row of transcriptByAnchor.get(a) || []) {
      if (!row || typeof row !== 'object') continue;
      // `pending` is live state: a spinner that ended before the session was closed must
      // not start spinning again on resume: so it is settled on the way back in.
      out.push(row.pending ? { ...row, pending: false } : { ...row });
    }
  };

  const out = [];
  const msgs = (s && s.messages) || [];
  for (let mi = 0; mi < msgs.length; mi++) {
    const m = msgs[mi];
// Inject shell commands that anchored BEFORE this message (in the slot after
    emitShells(out, mi);
    emitTranscript(out, mi);
// Skip junk entries. A session file can carry a null (older writer, hand
    if (!m || typeof m !== 'object') continue;
    const role = m.role;
    const text = typeof m.content === 'string' ? m.content : '';

// `_conv` marks a row as mirroring an entry in session.messages. Rows that
    for (const row of convRowFor(m)) out.push({ ...row, _conv: true });
  }

  // Any shell commands and transcript rows anchored at/past the end land at the very tail.
  emitShells(out, msgs.length);
  emitTranscript(out, msgs.length);
  return out;
}

export function pickerFiltered(state) {
  if (!state.picker) return [];
  const items = state.picker.items || [];
  const q = (state.pickerQuery || '').trim().toLowerCase();
  let filtered = items;
  if (q) {
// A query that matches nothing must yield an EMPTY list, so the renderer can
    filtered = items.filter((it) => {
      const hay = it._search != null ? String(it._search) : String(it.label);
      return hay.toLowerCase().includes(q);
    });
  }
  // Category filter: only narrow when the selected category actually has items.
  // ("All", or no category, keeps everything.)
  const cat = state.pickerCategory;
  if (cat && cat !== 'All') {
    filtered = filtered.filter((it) => it.category === cat);
  }
  return filtered;
}

// ---- argument completion (the second level of the `/` menu) ----


export function argCompletionsFor(name, dynamicFor) {
// A command may supply its completions from live state instead of a static hint
  if (typeof dynamicFor === 'function') {
    try {
      const dyn = dynamicFor(String(name || '').toLowerCase());
      if (Array.isArray(dyn) && dyn.length) return dyn;
    } catch { /* fall through to the static hint */ }
  }
  const entry = allCommands().find((c) => c.name === name);
  if (!entry || !entry.argumentHint) return [];
// The hint is a small grammar: `|` separates alternatives, `[..]` wraps an
  const words = [];
  const chunks = String(entry.argumentHint).split('|');
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i].trim();
    if (!chunk) continue;
// Strip an optional-group bracket, but only from THIS chunk: `[on|off` splits
    const openedOnly = chunk.startsWith('[') && !chunk.endsWith(']');
    const closedOnly = chunk.endsWith(']') && !chunk.startsWith('[');
    let inner = chunk.replace(/^\[/, '').replace(/\]$/, '').trim();
    // A self-contained single-word group is a VALUE, not a choice: `[count]`,
    // `[ratio]`, `[msg]`, `[branch]`. Offering it would insert the placeholder name.
    if (!openedOnly && !closedOnly && /^\[[^\s\]]+\]$/.test(chunk)) continue;
    // `<path>`, `<file.md>`, but ALSO `threshold <n>`: take the literal word that
    // precedes the placeholder, and drop the chunk when the placeholder comes first.
    if (/</.test(inner)) {
      const head = inner.split(/</)[0].trim();
      if (!head) continue;
      inner = head;
      // A chunk that was ONLY a placeholder (`<objective>`) leaves nothing usable.
      if (/^[^\s<]*>/.test(chunk.replace(/^\[/, ''))) continue;
    }
    if (/>/.test(inner)) inner = inner.split(/>/).pop().trim();
    // `-f`, `--staged`, numbers, `50%`: not something to offer as a word.
    const first = inner.split(/\s+/)[0] || '';
    if (!/^[a-z][a-z0-9-]*$/i.test(first)) continue;
    if (!words.includes(first)) words.push(first);
  }
  return words;
}


// Build the second-level list for `/cmd <partial>`.
function buildArgMenu(entry, rest, dynamicFor) {
  // `rest` is everything after "/cmd ". Split off the word being typed: a trailing
  // space means the word is finished and we are completing the NEXT one.
  const trailingSpace = /\s$/.test(rest);
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const partial = trailingSpace ? '' : (tokens[tokens.length - 1] || '');
  const priorTokens = trailingSpace ? tokens : tokens.slice(0, -1);

// ONLY THE FIRST POSITIONAL SLOT IS COMPLETED. A command like
  const words = argCompletionsFor(entry.name, dynamicFor);
  if (!words.length) return [];
  if (priorTokens.length) return [];

  const matches = words.filter((w) => w.startsWith(partial.toLowerCase()));
  const fresh = matches;

  const items = fresh.map((w) => ({
    name: partial ? w.slice(partial.length) : w,
    full: w,
    argumentHint: '',
    desc: entry.argumentHint,
    _argWord: true,
    _argPrefix: partial,
    _cmdName: entry.name,
  }));
  // Nothing matches a partial the user typed: keep the hint visible so the menu
  // does not simply disappear mid-word.
  if (!items.length && partial) {
    items.push({
      name: '', full: '', argumentHint: '', desc: `${entry.name} ${entry.argumentHint}`,
      _argWord: false, _cmdName: entry.name,
    });
  }
  return items;
}

// Accept the highlighted menu entry into the composer. Handles BOTH levels:
export function acceptMenuSelection(state) {
  const sel = state.menuList[state.menuSel];
  if (!sel) return;
  if (!sel._argWord) {
    state.input = '/' + sel.name;
    state.caret = state.input.length;
    return;
  }
  // For argument entries `name` holds only the completion SUFFIX (see buildArgMenu).
  const before = state.input.slice(0, state.caret);
  state.input = before + (sel.name || '') + ' ';
  state.caret = state.input.length;
}

// Live argument completions. A few commands complete from RUNTIME state rather
let argCompletionProvider = null;
export function setArgCompletionProvider(fn) { argCompletionProvider = typeof fn === 'function' ? fn : null; }

export function refreshMenu(state) {
  const wasOpen = state.menuOpen === true;
  const noteOpen = () => { if (!wasOpen && state.menuOpen) state._menuOpenAt = Date.now(); };
  const val = state.input || '';
  if (val === '' || !val.startsWith('/')) {
    state.menuOpen = false;
    state.menuList = [];
    state.menuSel = 0;
    state.menuOffset = 0;
    return;
  }
// A space means the command name is settled and we are now in its ARGUMENTS.
  if (val.includes(' ')) {
    const m = /^\/([^\s]+)\s+([\s\S]*)$/.exec(val);
    const cmdEntry = m ? allCommands().find((c) => c.name === m[1].toLowerCase()
      || (c.aliases || []).includes(m[1].toLowerCase())) : null;
    const argMenu = cmdEntry ? buildArgMenu(cmdEntry, m[2], argCompletionProvider) : [];
    // A command with no completable arguments (a free-form `<title>` or `<path>`)
    // has nothing to offer, so the menu closes as it always did: but only there.
    state.menuList = argMenu;
    state.menuSel = Math.min(state.menuSel, Math.max(0, state.menuList.length - 1));
    state.menuOpen = state.menuList.length > 0;
    noteOpen();
    ensureMenuVisible(state);
    return;
  }
  const prefix = val.slice(1).toLowerCase();
// `/skill:` and `/skill:<partial>` list the installed skills as menu entries so
  if (prefix.startsWith(SKILL_PREFIX)) {
    const partial = prefix.slice(SKILL_PREFIX.length);
    state.menuList = skillCompletions(partial).map((s) => ({
      name: s.insert,
      description: s.description || 'skill',
      _skill: true,
    }));
    state.menuSel = Math.min(state.menuSel, Math.max(0, state.menuList.length - 1));
    state.menuOpen = state.menuList.length > 0;
    noteOpen();
    ensureMenuVisible(state);
    return;
  }
// Merge skills into the general `/` list so they are visible the moment `/` is
  const skillIntent = prefix === 'skill' || prefix.startsWith(SKILL_PREFIX);
  const skillPrefix = prefix.startsWith(SKILL_PREFIX)
    ? prefix.slice(SKILL_PREFIX.length)
    : (prefix === 'skill' ? '' : prefix);
  const filteredSkills = skillCompletions(skillPrefix).map((s) => ({
    name: s.insert,
    description: s.description || 'skill',
    _skill: true,
  }));
// When the prefix intends the skill area, only show skills. Otherwise show
  const cmdList = skillIntent
    ? []
    : rankByMatch(localizedCommands(), prefix);
  state.menuList = [...cmdList, ...filteredSkills];
  state.menuSel = Math.min(state.menuSel, Math.max(0, state.menuList.length - 1));
  state.menuOpen = state.menuList.length > 0;
  noteOpen();
  ensureMenuVisible(state);
}

/** The commands whose name CONTAINS `prefix`, the ones that START with it first. */
function rankByMatch(commands, prefix) {
  if (!prefix) return commands.slice();
  const q = prefix.toLowerCase();
  const starts = [];
  const inside = [];
  for (const c of commands) {
    const name = String(c.name || '').toLowerCase();
    if (name.startsWith(q)) starts.push(c);
    else if (name.includes(q)) inside.push(c);
  }
  return [...starts, ...inside];
}

// Scroll a fixed-height selection window so the selected row stays visible.
export function windowOffset(sel, offset, count, max = MAX_MENU) {
  if (!count) return 0;
  const s = Math.max(0, Math.min(sel || 0, count - 1));
  let off = Math.max(0, Math.min(offset || 0, Math.max(0, count - max)));
  if (s < off) off = s;
  else if (s > off + max - 1) off = Math.max(0, s - max + 1);
  return off;
}

function ensureMenuVisible(state) {
  if (!state.menuList.length) return;
  state.menuOffset = windowOffset(state.menuSel, state.menuOffset, state.menuList.length);
}

// ---- command dispatch ----
/** Fire a TUI-side hook and FORGET it. These are notifications, not decisions: a slow or failing hook must not */
function fireHook(event, payload, ws) {
  try {
    const { hooks } = loadHooks(ws);
    if (!(hooks[event] || []).length) return;
    void runShellHooks({ hooks }, event, payload, ws).catch(() => {});
  } catch { /* a broken hook config is a reason to carry on, not to fail the command */ }
}

export async function dispatch(cmdRaw, arg, state, cfg, session, h, submit, stdout, renderFrameArg) {
  const { addChat, openPicker, openForm, notice, sendPrompt, quit, saveSession, openEditor } = h;

// ---- command alias expansion ----
  {
    const full = String(cmdRaw || '').replace(/^\/+/, '');
    const rawName = full.split(/\s+/)[0].toLowerCase();
    const aliases = (cfg && cfg.command_aliases) || {};
    const here = aliases[rawName];
    const ws = (state && (state.cwd || state.workspace)) || process.cwd();
    if (here && (here.scope === 'global' || here.workspace === ws)) {
      const rest = full.slice(rawName.length).replace(/^\s+/, '');
      const expanded = `${here.to} ${rest}`.trim();
      cmdRaw = expanded;
      // arg is recomputed from the expanded command so the rest of dispatch sees
      // the resolved name and its trailing args consistently.
      const sp = expanded.indexOf(' ');
      arg = sp === -1 ? '' : expanded.slice(sp + 1).trim();
    }
  }

// The repaint hook: the parameter is kept for callers that pass it, but the
  const renderFrame = (typeof renderFrameArg === 'function') ? renderFrameArg
    : (typeof h.renderFrame === 'function') ? h.renderFrame
    : () => {};
  const entry = findCommand(cmdRaw);
  const cmd = entry ? entry.name : String(cmdRaw || '').replace(/^\//, '');
  const app = (m) => notice(m, 'info');
  // Settings changed through a command must be written to the session at once.
  const persist = () => { try { h.persistState && h.persistState(); } catch {} };
  const appErr = (m) => notice(m, 'error');
  const say = (m) => addChat({ role: 'system', text: m });
// A panel whose colours are embedded in the text (grey labels, white values).
  const sayRich = (m) => addChat({ role: 'rich', text: m });
// A panel from plain text: the FIRST line is a white/bold heading, every other
  const sayPanel = (text) => {
    const parts = String(text == null ? '' : text).split('\n');
    const out = parts.map((line, i) => {
      const body = line.startsWith(' ') || line === '' ? line
        : (line.startsWith('│') || line.startsWith('┌') || line.startsWith('└') ? line : '  ' + line);
      if (i === 0 && line.trim()) return C.white + C.bold + line + C.reset;
      return C.gray + body + C.reset;
    });
    addChat({ role: 'rich', text: out.join('\n') });
  };

/** Write one setting, through the single validation point in the schema. */
  function applySetting(key, value) {
    const def = SETTING_BY_KEY.get(key);
    if (!def) { appErr(`Unknown setting: ${key}. Try /settings.`); return false; }
    const coerced = coerceSetting(key, value);
    if (!coerced.ok) { appErr(coerced.error); return false; }

    try {
      if (def.kind === 'bool') setConfigBool(key, coerced.value === 'true');
      else setConfigString(key, coerced.value);
    } catch (e) { appErr(`Could not write config.toml: ${e.message}`); return false; }

// Live-apply: mutate `cfg` AND `cfg.raw`, because some readers look at one and some at
    const raw = coerced.value;
    if (def.kind === 'bool') {
      const v = raw === 'true';
      cfg[key] = v; cfg.raw[key] = v;
      // The names the rest of the code actually reads, where they differ from the key.
      if (key === 'auto_compact') cfg.autoCompact = v;
      if (key === 'auto_trim') cfg.autoTrim = v;
      if (key === 'auto_update') cfg.autoUpdate = v;
      if (key === 'title_display') cfg.titleDisplay = v;
      if (key === 'auto_title') cfg.autoTitle = v;
      if (key === 'turn_notify') cfg.turnNotify = v;
// `swarm_mode` is deliberately absent: swarm is a per-session switch toggled with /swarm,
      if (key === 'tool_allow_external_paths') cfg.allowExternal = v;
      if (key === 'sampling' && !v) {
        // Off means NONE of them is sent: not their defaults, which is what a provider rejecting them
        // would receive otherwise.
        cfg.temperature = undefined; cfg.topP = undefined; cfg.presencePenalty = undefined;
      }
    } else {
      cfg[key] = raw; cfg.raw[key] = raw;
      if (key === 'compact_threshold') cfg.compactThreshold = Number(raw) / 100;
      if (key === 'compact_keep_ratio') cfg.compactKeepRatio = Number(raw) / 100;
      if (key === 'trim_threshold') cfg.trimThreshold = Number(raw) / 100;
      if (key === 'trim_keep_ratio') cfg.trimKeepRatio = Number(raw) / 100;
      // AFFINITY: a LEVEL, an old alias, or friendly. An unknown value falls back rather than disabling the
      // feature, because a typo in config.toml must not silently change what the agent volunteers.
      if (key === 'affinity') cfg.affinity = resolveAffinity(raw);
      // SAMPLING: a NUMBER, or gone. The generic writer stores the typed string, and `llm.js` sends it
      // straight into the request: a provider given `"0.3"` rejects it or ignores it.
      if (key === 'temperature' || key === 'top_p' || key === 'presence_penalty') {
        const field = { temperature: 'temperature', top_p: 'topP', presence_penalty: 'presencePenalty' }[key];
        const n = raw === '' ? null : Number(raw);
        // Clearing the field removes the parameter, so the provider applies its own default: which is not
        // the same thing as sending 0.
        cfg[field] = n == null || !Number.isFinite(n) ? undefined : n;
      }
      if (key === 'max_context_tokens') cfg.maxContextTokens = Number(raw) || cfg.maxContextTokens;
      if (key === 'provider') cfg.provider = raw;
      // THE FALLBACK CHAIN is a comma-separated string in the settings UI and an array on cfg. Split once here,
      // so every reader (the LLM client, /model) sees the same list.
      if (key === 'fallback_models') {
        cfg.fallbackModels = raw.split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (key === 'model') { cfg.model = raw; state.modelLabel = raw; }
      if (key === 'effort') { cfg.effort = raw; state.effort = raw; }
      if (key === 'secondary_model') cfg.secondaryModel = raw;
      if (key === 'judge_model') {
        cfg.judgeModel = raw;
        try {
          cfg.judgeCfg = raw ? { ...resolveModelArg(cfg, raw), reasoning: false, effort: '', temperature: undefined, topP: undefined, presencePenalty: undefined, maxOutputTokens: 64, maxRetries: 1, promptCache: false } : null;
        } catch (e) { cfg.judgeCfg = null; appErr(`Judge model could not be resolved: ${e.message}`); }
      }
      if (key === 'subagent_model') cfg.subagentModel = raw;
      if (key === 'prewalk_into') cfg.prewalkInto = raw;
      if (key === 'prewalk') cfg.prewalk = raw === true || raw === 'true';
      if (key === 'autolearn') cfg.autolearn = raw === true || raw === 'true';
      if (key === 'autolearn_auto_continue') cfg.autolearnAutoContinue = raw === true || raw === 'true';
      if (key === 'autolearn_min_tool_calls') cfg.autolearnMinToolCalls = Number(raw) || 5;
      if (key === 'tool_result_max_bytes') cfg.toolResultMaxBytes = Number(raw);
      if (key === 'tool_result_preview_bytes') cfg.toolResultPreviewBytes = Number(raw);
      if (key === 'probe_timeout_ms') cfg.probeTimeoutMs = Number(raw);
      if (key === 'log_level') cfg.logLevel = raw;
      if (key === 'shell') cfg.shell = raw;
// The WebSearch keys are read as `cfg.webSearchApiKey` (the camelCase built in resolveConfig), not as
      if (key === 'web_search_api_key') cfg.webSearchApiKey = raw;
    }

// Effects that are not a plain field: switching the theme has to repaint every cell,
    if (key === 'theme') { setTheme(raw); state._forceRepaint = true; }
    if (key === 'system_prompt') cfg.systemPrompt = raw;
    if (key === 'append_system_prompt') cfg.appendSystemPrompt = raw;
    if (key === 'plan_instructions') cfg.planInstructions = raw;
    if (key === 'focus_instructions') cfg.focusInstructions = raw;
    if (key === 'swarm_instructions') cfg.swarmInstructions = raw;
    fireHook('ConfigChange', { key, value: coerced.value, source: 'settings' }, state.workspace || cfg.workspace);
    if (typeof renderFrameArg === 'function') renderFrameArg();
    return true;
  }

  const raw = (arg || '').trim();

  switch (cmd) {
    case 'permission': {
      const named = { ask: 'ask', manual: 'ask', yolo: 'yolo', auto: 'auto' }[raw.toLowerCase()];
      if (named) { setPermission(state, named); persist(); app(`Permission mode: ${PERMISSION_LABEL[named]}`); return; }
      openPicker({
        title: 'Select permission mode',
        items: [
          { label: 'Ask', sub: uiText('read-only tools and read-only shell commands run automatically; everything else asks'), current: state.mode === 'ask', value: 'ask' },
          { label: 'Yolo', sub: 'runs anything inside the workspace, and any non-destructive command; asks for a path OUTSIDE the workspace and for a destructive command', current: state.mode === 'yolo', value: 'yolo' },
          { label: 'Auto', sub: uiText('never asks and never waits for approval: everything runs and is decided automatically (an explicit deny or ask rule still wins)'), current: state.mode === 'auto', value: 'auto' },
        ],
        sel: ['ask', 'yolo', 'auto'].indexOf(state.mode),
        searchable: false,
        hint: '↑↓ navigate · Enter select · Esc cancel',
        onPick: (it) => { setPermission(state, it.value); persist(); app(`Permission mode: ${PERMISSION_LABEL[it.value]}`); return true; },
      });
      return;
    }
    case 'yolo': setPermission(state, 'yolo'); persist(); app(`Permission mode: ${PERMISSION_LABEL.yolo}`); return;
    case 'auto': setPermission(state, 'auto'); persist(); app(`Permission mode: ${PERMISSION_LABEL.auto}`); return;
    case 'ask': setPermission(state, 'ask'); persist(); app(`Permission mode: ${PERMISSION_LABEL.ask}`); return;

    case 'plan': {
      const a = raw.toLowerCase();
      // `/plan saved` lists the plans persisted to <workspace>/.hncode/plans.
      if (a === 'saved' || a === 'list') {
        const items = listPlans(state.workspace || cfg.workspace);
        if (!items.length) { say(uiText('No saved plans yet. Approve a plan in Plan mode to save it.')); return; }
        h.openPanel('hncode — saved plans', [
          `${items.length} plan(s) in ${plansDir(state.workspace || cfg.workspace)}:`,
          '',
          ...items.map((p) => `  ${p.name}   ${new Date(p.mtimeMs).toISOString().slice(0, 16).replace('T', ' ')}`),
        ]);
        return;
      }
      if (a === 'clear') { state.plan = false; state.planPath = null; persist(); app(uiText('Plan cleared.')); return; }
      if (a === 'on') state.plan = true;
      else if (a === 'off') state.plan = false;
      else state.plan = !state.plan;
      if (state.plan) { state.focus = false; state.swarm = false; }
      persist();
      app(`Plan mode: ${state.plan ? uiText('ON (read-only planning)') : uiText('OFF')}`);
      return;
    }
    case 'focus': {
      const a = raw.toLowerCase();
      let want = !state.focus;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      state.focus = want;
      if (state.focus) { state.plan = false; state.swarm = false; }
      persist();
      app(`Focus mode: ${state.focus ? uiText('ON (Read/Write/Edit/Bash only)') : uiText('OFF (all tools)')}`);
      return;
    }
    case 'websearch-api': {
      openEditor({
        title: 'WebSearch API keys — one per line, tried in order',
        text: String(effectiveValue(cfg, 'web_search_api_key')),
        caretRow: 0,
        caretCol: 0,
        // `applySetting` writes config.toml AND updates `cfg.webSearchApiKey`, which is the field the tool
        // reads: so the next search uses the new keys without a restart.
        onSave: (value) => {
          applySetting('web_search_api_key', String(value == null ? '' : value));
          const count = String(value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).length;
          app(count
            ? `${uiText('Saved')} ${count} WebSearch ${uiText('key')}${count === 1 ? '' : 's'}. ${uiText('The next search uses them.')}`
            : uiText('WebSearch keys cleared — searches use keyless mode (rate-limited per IP).'));
        },
      });
      return;
    }

    case 'settings': {
// A PICKER, not a screen takeover. Every other chooser in hncode is a picker: /model,
      const arg = raw.trim().toLowerCase();
      const tabs = populatedTabs();
      const argTab = tabs.find((t) => t.id === arg);
      const items = [];
      for (const t of tabs) {
        for (const d of settingsForTab(t.id)) {
          const value = displayValue(cfg, d.key);
// The row carries the NAME and the VALUE, nothing else. A description here made
          const changed = isSet(cfg, d.key) && value !== d.default;
          const label = tr('setting.label.' + d.key, d.ui.label || d.key);
          items.push({
            label,
            // A prose value is summarised by its SIZE. Printing the paragraph truncated to
            // forty characters told the user nothing except that it did not fit.
            valueTag: d.kind === 'text' ? proseSummary(value) : value,
            valueTagChanged: changed,
            // Which tab this row belongs to, for the category filter.
            category: t.id,
            // Carried through to onPick: the key, its kind, and the description the form
            // needs: none of it belongs on the row.
            setKey: d.key,
            setKind: d.kind,
            setHint: tr('setting.hint.' + d.key, d.ui ? d.ui.hint : ''),
          });
        }
      }
      const catLabels = ['All', ...tabs.map((t) => t.id)];
      const groupLabel = (d) => tr('setting.group.' + d.ui.group, d.ui.group);
      openPicker({
        title: 'Settings',
        items,
        categories: catLabels.length > 1 ? catLabels : null,
        category: argTab ? argTab.id : null,
        // Open on the tab named on the command line, else on the first row.
        sel: 0,
// Page-group headings between the rows (omp's prefs page): the schema's `group`
        groupsFor: (it) => {
          const def = SETTING_BY_KEY.get(it.setKey);
          return def && def.ui ? groupLabel(def) : '';
        },
        // The selected row's description, under the list: what a setting does is visible
        // where the cursor is, without opening the editor to read it.
        hintFor: (it) => it.setHint || '',
        hint: '↑↓ navigate · Enter change · Tab category · /search · Esc close',
        onPick: (it) => {
          if (!it || !it.setKey) return true;
          const key = it.setKey;
          const def = SETTING_BY_KEY.get(key);
// A bool opens the SAME chooser every other kind uses, with on/off as its options.
          if (def.kind === 'bool') {
            openForm({
              title: def.ui ? def.ui.label : key,
// NO fields. The chooser is the whole form, and `fieldIdx === fields.length`
              fields: [],
              types: ['on', 'off'],
              // Start ON the value in force. Without this the chooser opened with nothing
              // selected, and the first arrow key jumped to the top of the list.
              type: effectiveValue(cfg, key) === 'true' ? 'on' : 'off',
              hideType: false,
              // No text field: the chooser is the whole question.
              hideFields: true,
              typeLabel: 'Value',
              labelW: 18,
              note: it.setHint || (def.ui ? def.ui.hint : ''),
              hint: '← → choose · Enter save · Esc cancel',
              onSubmit: (values, chosen) => {
// `chosen` is what the chooser landed on; the free-text field is ignored for a
                applySetting(key, chosen || (values && values.value));
                void dispatch('/settings', raw.trim(), state, cfg, session, h, submit, stdout);
              },
            });
            return true;
          }
// A PROSE setting opens the multi-line editor. A paragraph cannot be edited in a
          if (def.kind === 'text') {
            openEditor({
              title: def.ui ? def.ui.label : key,
              text: String(effectiveValue(cfg, key)),
              caretRow: 0,
              caretCol: 0,
              // The description is shown in the editor: this is where the user decides what
              // the text should say, so it is the moment the description is worth reading.
              onSave: (value) => { applySetting(key, String(value == null ? '' : value)); },
            });
            return true;
          }
          // Everything else opens a one-line prompt, pre-filled with the value in force.
          openForm({
            title: def.ui ? def.ui.label : key,
            fields: [{
              key: 'value',
              label: 'Value',
              value: String(effectiveValue(cfg, key)),
            }],
            type: null,
            hideType: true,
            labelW: 18,
            // The description left the list row, so the form is where it appears.
            note: it.setHint || (def.ui ? def.ui.hint : ''),
            hint: def.values
              ? `one of: ${def.values.join(', ')} · Enter save · Esc cancel`
              : 'Enter save · Esc cancel',
            onSubmit: (values) => {
              applySetting(key, values && values.value);
              // Back to the list, so the next setting is one keystroke away.
              void dispatch('/settings', raw.trim(), state, cfg, session, h, submit, stdout);
            },
          });
          return true;
        },
      });
      return;
    }



    case 'sampling': {
      const parts = String(raw || '').trim().split(/\s+/).filter(Boolean);
      const show = () => {
        const row = (label, v, note) => `  ${label.padEnd(18)} ${v == null ? '(provider default)' : v}${note ? '   ' + note : ''}`;
        sayPanel([
          uiText('Sampling parameters'),
          '',
          row('send them', cfg.sampling === false ? 'off' : 'on', cfg.sampling === false ? 'nothing is sent' : ''),
          row('temperature', cfg.temperature),
          row('top_p', cfg.topP),
          row('presence_penalty', cfg.presencePenalty, uiText('OpenAI-compatible only')),
          '',
          'Set with /sampling temperature 0.3, /sampling top_p 0.9, /sampling off',
        ].join('\n'));
      };
      if (!parts.length) { show(); return; }
      if (parts[0] === 'on' || parts[0] === 'off') {
        applySetting('sampling', parts[0] === 'on' ? 'true' : 'false');
        app(`Sampling: ${parts[0]}`);
        show();
        return;
      }
      const key = parts[0] === 'top-p' ? 'top_p' : parts[0] === 'presence-penalty' ? 'presence_penalty' : parts[0];
      if (!['temperature', 'top_p', 'presence_penalty'].includes(key)) {
        appErr(uiText('Usage: /sampling [on|off] | temperature <0-2> | top_p <0-1> | presence_penalty <-2-2>'));
        return;
      }
      if (parts.length === 1) { show(); return; }
      // An empty value clears it: the field means "let the provider decide", and `0` is a real temperature.
      const value = parts.slice(1).join(' ').trim();
      if (!applySetting(key, value)) return;
      app(value === '' ? `${key} cleared` : `${key} = ${value}`);
      show();
      return;
    }
    case 'set': {
      // `/set <key> <value>`: the direct path, so any setting is reachable without
      // remembering which command owns it. `/set` alone lists what is changed.
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) {
        const changed = changedSettings(cfg);
        if (!changed.length) {
          sayPanel([uiText('Nothing is set away from its default.'), '', uiText('Browse everything with /settings,'),
            uiText('or set one directly: /set <key> <value>')].join('\n'));
          return;
        }
        const lines = [`${changed.length} setting(s) differ from the default:`, ''];
        for (const d of changed) {
          lines.push(`  ${d.key.padEnd(28)} ${proseSummary(displayValue(cfg, d.key))}   (default ${d.default})`);
        }
        sayPanel(lines.join('\n'));
        return;
      }
      const key = parts[0];
      if (!SETTING_BY_KEY.has(key)) {
        appErr(`Unknown setting: ${key}. Run /settings to browse, or /set to list what is changed.`);
        return;
      }
      if (parts.length === 1) {
        const d = SETTING_BY_KEY.get(key);
        sayPanel([
          `  ${d.key}`,
          `  value     ${proseSummary(displayValue(cfg, key))}`,
          `  default   ${d.default}`,
          `  type      ${d.kind}${d.values ? ` (${d.values.join(', ')})` : ''}`,
          d.ui ? `  where     ${d.ui.tab} › ${d.ui.group}` : '  (no settings row; set by /set only)',
          '',
          d.ui ? `  ${d.ui.hint}` : '',
        ].join('\n'));
        return;
      }
      applySetting(key, parts.slice(1).join(' '));
      return;
    }


    case 'lang': {
// `/lang` with no argument reports the current one; with an argument it switches.
      const want = String(raw || '').trim().toLowerCase();
      if (!want) {
        const now = getUiLang();
        app(uiText(now === 'zh' ? 'Interface language: 中文' : 'Interface language: English') + '  (/lang zh|en)');
        return;
      }
      if (want !== 'zh' && want !== 'en') {
        appErr(uiText('Usage: /lang zh|en'));
        return;
      }
      setUiLang(want);
      try { setConfigString('lang', want); } catch { /* an unwritable config must not undo the switch */ }
      if (cfg) cfg.lang = want;
      app(uiText(want === 'zh' ? 'Interface language: 中文' : 'Interface language: English'));
      return;
    }

    case 'model': {
      const models = (cfg.raw && cfg.raw.models) || {};
      let names = Object.keys(models);
      if (!names.length) {
        const pr = (cfg.raw && cfg.raw.providers) || {};
        names = Object.keys(pr);
        if (!names.length) { appErr(uiText('No providers configured. Add one first: /provider')); return; }
        if (raw) {
          if (!pr[raw]) { appErr(`Unknown provider: ${raw}`); return; }
          applyModel(state, cfg, resolveProvider(cfg, raw));
          app(`Model → ${cfg.model || '(unset)'} via ${raw}`);
          return;
        }
        openPicker({
          title: 'Select a provider',
          items: names.map((n) => ({ label: n, sub: ((pr[n] || {}).base_url || '').replace(/^https?:\/\//, ''), current: n === cfg.provider })),
          sel: Math.max(0, names.indexOf(cfg.provider)),
          onPick: (it) => { applyModel(state, cfg, resolveProvider(cfg, it.label)); app(`Provider → ${cfg.provider}`); return true; },
        });
        return;
      }
      if (raw) {
        if (!models[raw]) { appErr(`Unknown model alias: ${raw}`); return; }
        applyModel(state, cfg, resolveModelArg(cfg, raw));
        app(`Model → ${cfg.model}`);
        return;
      }
      {
        // Build categories: "All" + one per configured provider.
        const _providers = Object.keys(cfg.raw.providers || {});
        const _catLabels = ['All', ..._providers];
        openPicker({
          title: 'Select a model',
          items: [
            ...names.map((n) => ({ label: n, sub: models[n].provider || cfg.provider || '', current: n === cfg.model, category: models[n].provider || '' })),
            { label: '＋ Add model…', sub: 'register a model under a provider', action: 'add-model' },
          ],
          categories: _catLabels,
          category: null,  // start on "All"
// Trimmed to fit the row, which is clipped (not wrapped) at the terminal
          hint: '↑↓ navigate · Enter select · Tab category · Ctrl+E edit',
          sel: Math.max(0, names.indexOf(cfg.model)),
// Ctrl+E edits the selected model's stored details (display name, context
          onCtrlE: (item) => {
            if (!item || item.action === 'add-model') { appErr(uiText('Select a model first, then Ctrl+E to edit it.')); return; }
            const entry = models[item.label] || {};
            const provider = entry.provider || cfg.provider || '';
            const modelId = entry.model || bareModelId(provider, item.label, entry);
            openForm({
              title: `Edit ${item.label}`,
              fields: [
                { key: 'display_name', label: 'Display Name', value: entry.display_name || entry.displayName || '' },
                { key: 'context', label: 'Context Tokens', value: String(entry.context_length || entry.contextLength || '') },
                { key: 'output', label: 'Max Output Tokens', value: String(entry.max_output_tokens || entry.maxOutputTokens || entry.max_tokens || '') },
              ],
              type: null,
              hideType: true,
              labelW: 20,
              hint: 'Tab next field · Enter save · Esc cancel (blank clears the value)',
              onSubmit: (values) => {
                const num = (v) => { const n = Number(String(v || '').replace(/[^0-9]/g, '')); return n > 0 ? n : undefined; };
// Reasoning is NOT edited here: the thinking LEVEL is chosen in the
                upsertModel(provider, modelId, {
                  display_name: (values.display_name || '').trim() || undefined,
                  contextLength: num(values.context),
                  maxOutputTokens: num(values.output),
                });
                // Keep the in-memory config in sync so the status line / next turn see
                // the change immediately, a restart is not required.
                cfg.raw.models = cfg.raw.models || {};
                const k = modelKey(provider, modelId);
                cfg.raw.models[k] = {
                  ...entry,
                  provider,
                  model: modelId,
                  display_name: (values.display_name || '').trim() || undefined,
                  context_length: num(values.context),
                  max_output_tokens: num(values.output),
                };
                applyModel(state, cfg, resolveProvider(cfg, provider));
                app(`Saved ${item.label}: context ${num(values.context) || 'default'}, output ${num(values.output) || 'default'}`);
              },
            });
          },
          footerFor: (item) => {
            if (!item || item.action === 'add-model') return { label: 'Thinking', options: ['off', 'on'], value: state.effort || 'off', focused: false };
            const itemOpts = effortOptions(cfg, item.label);
            if (!itemOpts.length) return null;
            const cur = item.label === cfg.model ? (state.effort && itemOpts.includes(state.effort) ? state.effort : 'off') : (itemOpts.includes(state.effort) ? state.effort : itemOpts.includes('off') ? 'off' : itemOpts[0]);
            return { label: 'Thinking', options: itemOpts, value: cur, focused: false };
          },
          // Choosing a model has TWO parts here: the model and its thinking level: so a
          // CLICK on a row must not close the menu before the level can be clicked.
          clickKeepsOpen: true,
          onFooterPick: (level) => {
            setEffort(state, cfg, level);
            persist();
            app(`Model → ${cfg.model}${state.effort && state.effort !== 'off' ? ` (thinking ${state.effort})` : ''}`);
            return true;
          },
          onPick: (it) => {
            if (it.action === 'add-model') {
            const pr = (cfg.raw && cfg.raw.providers) || {};
            const providers = Object.keys(pr);
            if (!providers.length) { appErr(uiText('No providers configured. Add one first: /provider')); return true; }
            openPicker({
              title: 'Add model — choose a provider',
              items: providers.map((n) => ({ label: n, sub: ((pr[n] || {}).base_url || '').replace(/^https?:\/\//, ''), provider: n })),
              searchable: true,
              onPick: (pit) => {
                openForm({
                  title: tr('tui.title.addModelTo', 'Add A Model To {name}', { name: pit.label }),
                  fields: [
                    { key: 'model', label: 'Model ID' },
                    { key: 'display_name', label: 'Display Name' },
                  ],
                  type: null,
                  hideType: true,
                  hint: 'Tab next field · Enter save · Esc cancel (display name defaults to the id)',
                  onSubmit: (values) => {
                    if (!values.model) { appErr(uiText('Cancelled: model id is required.')); return; }
                    const disp = values.display_name || values.model;
                    addModel(pit.provider, values.model, { display_name: values.display_name });
                    cfg.raw.models = cfg.raw.models || {};
                    cfg.raw.models[modelKey(pit.provider, values.model)] = { provider: pit.provider, model: values.model, display_name: values.display_name || undefined };
                    app(`Model added: ${pit.provider}/${values.model} (${disp})`);
                  },
                });
                return true;
              },
            });
            return true;
          }
          applyModel(state, cfg, resolveModelArg(cfg, it.label));
// THE FOOTER BELONGED TO THE MODEL JUST REPLACED. Reading it before the switch carried that model's
          if (typeof h.refreshPickerFooter === 'function') h.refreshPickerFooter();
          const fo = state.picker && state.picker.footer;
          if (fo && fo.value) setEffort(state, cfg, fo.value);
          app(`Model → ${cfg.model}${state.effort && state.effort !== 'off' ? ` (thinking ${state.effort})` : ''}`);
          return true;
        },
        });
      }
      return;
    }
    case 'effort': {
      const opts = effortOptions(cfg);
      if (!opts.length) { appErr(uiText('The current model has no thinking control.')); return; }
      if (raw) {
        const v = raw.toLowerCase();
// NO VALIDATION against `opts`. The list is what a model is KNOWN to accept: from the catalog,
        setEffort(state, cfg, v);
        persist();
        app(`Thinking effort → ${v}`);
        return;
      }
      openPicker({
        title: 'Select thinking effort',
        items: opts.map((o) => ({
          label: o,
          sub: o === 'off' ? 'no reasoning tokens'
            : o === 'auto' ? 'picked per request from the prompt'
            : `${o} reasoning budget`,
          current: (state.effort || 'off') === o,
        })),
        sel: Math.max(0, opts.indexOf(state.effort || 'off')),
        searchable: false,
        onPick: (it) => { setEffort(state, cfg, it.label); persist(); app(`Thinking effort → ${it.label}`); return true; },
      });
      return;
    }
    case 'provider': {
// The provider list is rebuilt in three places: on open, after a delete, and
      const providerItems = () => {
        const pr = (cfg.raw && cfg.raw.providers) || {};
        const rows = Object.keys(pr).map((name) => ({
          label: name,
          sub: (pr[name].base_url || pr[name].baseUrl || '').replace(/^https?:\/\//, '') || '(no base_url)',
          current: name === cfg.provider,
        }));
        rows.push({ label: uiText('＋ Add provider…'), sub: uiText('create a new [providers.*] entry'), action: 'add' });
        return rows;
      };
      const pr = (cfg.raw && cfg.raw.providers) || {};
      const names = Object.keys(pr);
// The whole picker is a named function so the EDIT path can build a fresh one:
      const openProviderPicker = (selName) => {
        const keys = Object.keys(cfg.raw.providers || {});
        return openPicker({
          title: keys.length ? 'Select a provider' : 'No providers yet',
          items: providerItems(),
          sel: Math.max(0, keys.indexOf(selName || cfg.provider)),
// The hint must NAME the keys this picker actually handles. It defines
          hint: '↑↓ navigate · Enter edit · Del remove · Ctrl+R refresh',
// Ctrl+R: re-fetch the selected provider's models from /v1/models, or from
        onCtrlR: (it) => {
          if (!it || it.action === 'add') { appErr(uiText('Select a provider first, then Ctrl+R to refresh its models.')); return; }
          refreshProviderModels(state, cfg, it.label, h).catch((e) => appErr(`Refresh failed: ${e.message}`));
        },
        onDelete: (it) => {
          if (!it || it.action === 'add') return false;
          removeProvider(it.label);
          delete (cfg.raw.providers || {})[it.label];
          for (const key of Object.keys(cfg.raw.models || {})) {
            if (key.split('/')[0] === it.label) delete cfg.raw.models[key];
          }
          // The picker is still open here (Delete runs from the list), so the rows
          // are refreshed in place.
          if (state.picker) {
            state.picker.items = providerItems();
            state.picker.sel = Math.max(0, Math.min(state.picker.sel, state.picker.items.length - 1));
          }
          if (cfg.provider === it.label) { cfg.provider = ''; state.provider = ''; }
          app(`Provider removed: ${it.label}`);
          return true;
        },
        onPick: (it) => {
          if (it.action === 'add') {
            // Show a submenu to choose between known providers and custom
            openPicker({
              title: 'Add a provider',
              items: [
                { label: 'Known provider', sub: 'browse models.dev catalog', action: 'known' },
                { label: 'Custom provider', sub: 'enter base URL, key and protocol yourself', action: 'custom' },
              ],
              searchable: false,
              hint: '↑↓ navigate · Enter select · Esc cancel',
              onPick: (subIt) => {
                if (subIt.action === 'custom') {
                  openForm({
                    title: 'Add A Custom Provider',
                    fields: [
                      { key: 'name', label: 'Provider Name' },
                      { key: 'base_url', label: 'Base URL' },
                      { key: 'api_key', label: 'API Key', kind: 'mask' },
                    ],
                    type: null,
// Same as the edit form: picking a Type IS the final decision
                    typeClickSubmits: true,
                    hint: 'Tab next field · ↑/↓ field · ←/→ type · Enter save · Esc cancel',
                    onSubmit: (values, type) => {
                      if (!values.name) { appErr(uiText('Cancelled: provider name is required.')); return; }
                      if (!type) { appErr(uiText('Cancelled: choose a Type (OpenAI / OpenAI Responses / Anthropic).')); return; }
                      const protocol = typeToProtocol(type);
                      // A hand-entered provider is NOT from the catalog: known=false.
                      registerProvider(state, cfg, h, values.name, values.base_url, values.api_key, protocol, type, false);
                    },
                  });
                  return true;
                }
                // Known provider: load catalog and show list
                app(uiText('Loading provider list…'));
                fetchCatalog().then((catalog) => {
                  const entries = catalog
                    ? Object.values(catalog)
                        .filter((p) => p && p.id)
                        .map((p) => ({
                          id: p.id,
                          name: p.name || p.id,
                          api: p.api || catalogDefaultUrl(p.id),
                          npm: p.npm || '',
                          doc: p.doc || '',
                          models: p.models || {},
                        }))
                        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
                    : [];
                  const items = entries.map((p) => ({
                    label: p.name,
                    sub: p.id,
                    providerId: p.id,
                    base_url: p.api,
                    npm: p.npm,
                    catalogModels: p.models,
                    action: 'pickKnown',
                  }));
                  if (!items.length) {
                    appErr(uiText('No known providers found in catalog.'));
                    return;
                  }
                  openPicker({
                    title: 'Select a known provider',
                    items,
                    searchable: true,
                    hint: '↑↓ navigate · type to search · Enter select · Esc cancel',
                    onPick: (pit) => {
// Protocol is DETECTED, not asked: models.dev marks the SDK via
                      const protocol = /anthropic/i.test(pit.npm || '') ? 'anthropic' : 'openai';
                      openForm({
                        title: `Add ${pit.label}`,
// Name is PRE-FILLED with the catalog id but editable: you may
                        fields: [
                          // Pre-fill the DISPLAY name (mixed case, e.g. "Deep Infra"),
                          // not the catalog id: it reads better and the user can edit it.
                          { key: 'name', label: 'Provider Name', value: pit.label || pit.providerId },
                          { key: 'api_key', label: 'API Key', kind: 'mask', value: '' },
                        ],
                        type: null,
                        hideType: true,
                        hint: 'Tab next field · Enter save · Esc cancel',
                        onSubmit: async (values) => {
                          const name = (values.name || '').trim() || pit.label || pit.providerId;
                          const base_url = pit.base_url;
                          // known=true records the SOURCE (models.dev); the catalog id is
                          // kept separately so a renamed provider still maps to its entry.
                          registerProvider(state, cfg, h, name, base_url, values.api_key, protocol, protocolToType(protocol), true, pit.providerId);

// Auto-fetch models; the catalog's own per-model limits
                          try {
                            const models = await fetchModels({ baseUrl: base_url, apiKey: values.api_key, protocol });
                            const cat = pit.catalogModels || {};
                            const enrich = (id, base = {}) => {
                              const c = cat[id] || {};
                              return {
                                ...base,
                                limit: (base.limit) || c.limit || {},
                                reasoning: base.reasoning !== undefined ? base.reasoning : c.reasoning,
                                reasoningOptions: base.reasoningOptions || c.reasoning_options,
                                cost: base.cost || c.cost,
                              };
                            };
                            const merged = models.length
                              ? models.map((m) => enrich(m.id, m))
                              : Object.entries(cat).map(([id, m]) => enrich(id, { id, display: m.name || id }));
                            if (merged.length > 0) {
                              for (const m of merged) {
                                const lim = m.limit || {};
                                const ctxLen = m.contextLength || lim.context || undefined;
                                const maxOut = m.maxOutputTokens || lim.output || undefined;
// Thinking levels come ONLY from models.dev's
                                const efforts = m.efforts || effortsFromReasoning(m.reasoningOptions);
                                // Pricing comes from the catalog too. Without it /usage
                                // can only report tokens, never what they cost.
                                const cost = costFromCatalog(m.cost);
                                const key = modelKey(name, m.id);
                                addModel(name, m.id, {
                                  display_name: m.display,
                                  contextLength: ctxLen,
                                  maxTokens: m.maxTokens,
                                  maxOutputTokens: maxOut,
                                  reasoning: m.reasoning === true,
                                  efforts,
                                  cost,
                                });
                                if (!cfg.raw.models) cfg.raw.models = {};
// Merge over any existing entry: fields this fetch
                                cfg.raw.models[key] = mergeRefreshedModelEntry(name, m, cfg.raw.models[key]);
                              }
                              app(`Added ${merged.length} model(s) with limits from the catalog.`);
                            } else {
                              app(`Provider added. No models found at this endpoint or in the catalog.`);
                            }
                          } catch (error) {
                            app(`Provider added. Failed to fetch models: ${error.message}`);
                          }
                        },
                      });
                      return true;
                    },
                  });
                  });
                return true;
              },
            });
            return true;
          }
          // Enter on a regular provider opens the edit form (Ctrl+E removed).
          const p = cfg.raw.providers && cfg.raw.providers[it.label] || {};
          openForm({
            title: `Edit Provider: ${it.label}`,
            fields: [
              { key: 'name', label: 'Provider Name', value: it.label },
              { key: 'base_url', label: 'Base URL', value: p.base_url || p.baseUrl || '' },
              { key: 'api_key', label: 'API Key', kind: 'mask', value: p.api_key || p.apiKey || '' },
            ],
// `type` here is the LABEL the form cycles through, so convert the stored
            type: protocolToType(p.protocol || 'openai'),
// The Type field is SHOWN here: editing a provider is exactly where you
            hideType: false,
// Clicking a Type finishes the edit, like Enter does: the type is the
            typeClickSubmits: true,
            hint: 'Tab next field · ←/→ type · Enter save · Esc cancel',
            onSubmit: (values, type) => {
              if (!values.name) { appErr(uiText('Cancelled: provider name is required.')); return; }
              // The chosen Type arrives as the SECOND arg (`values` holds only the
              // text fields): `values.type` was undefined and silently saved 'openai'.
              const protocol = typeToProtocol(type);
              // Preserve the source flags of the entry being edited, known / catalog,
              // otherwise a rename would silently forget it is a models.dev provider.
              const catalogId = p.catalog;
              const wasKnown = p.known;
// A RENAME has to delete the old `[providers.<old>]` block explicitly:
              if (values.name !== it.label) removeProvider(it.label);
              addProvider(values.name, { base_url: values.base_url, api_key: values.api_key, protocol, known: wasKnown, catalog: catalogId });
              delete (cfg.raw.providers || {})[it.label];
// Keep the IN-MEMORY provider table in step with the file: without this
              cfg.raw.providers = cfg.raw.providers || {};
              cfg.raw.providers[values.name] = {
                base_url: values.base_url || undefined,
                api_key: values.api_key || undefined,
                protocol,
                known: wasKnown,
                catalog: catalogId,
              };
// The picker is GONE by now: openForm set `state.picker = null`
              if (values.name === cfg.provider) {
                // Re-resolve so a protocol/URL change takes effect on the NEXT turn
                // instead of waiting for a restart.
                applyModel(state, cfg, resolveProvider(cfg, values.name));
              }
              // Re-discover models under the new name, the old list was just dropped.
              fetchAndRegisterModels(state, cfg, values.name, h);
              app(`Provider updated: ${values.name}`);
              openProviderPicker(values.name);
              return true;
            },
          });
          return true;
        },
          });   // closes openPicker({ … })
      };        // closes the openProviderPicker arrow body
      // Open the picker for the first time. Everything above only DEFINED the
      // handlers; without this call the command rendered nothing.
      openProviderPicker(cfg.provider);
      return;
    }

    case 'new':
      // Save current session's todos before switching
      if (session && Array.isArray(state.todos)) {
        session.todos = state.todos.slice();
        saveSession(session);
      }
      
      // A NEW SESSION OPENS THE SAME WAY STARTUP DOES: with the mark, first.
      state.chat = startupChat(undefined, { cfg, workspace: state.workspace || cfg.workspace });
      if (state.draftOwner !== session.id) state.draftOwner = session.id;
      state.draftBySession.set(state.draftOwner, state.draftInput || '');
      Object.assign(session, { id: sess.newId(), title: '', messages: [], createdAt: Date.now(), rounds: 0, steps: 0, lastTurnMs: 0 });
      // A NEW SESSION HAS NO HISTORY. The list is per session now, so leaving the previous one in place would
      // offer prompts from the conversation that was just abandoned.
      state.history = loadHistory(session.id);
      state.historyIdx = -1;
      state.draftOwner = session.id;
      state.draftInput = state.draftBySession.get(session.id) || '';
      state.objective = '';
      state.rounds = 0; state.steps = 0; state.lastTurnMs = 0;
      // New session starts with empty TODO list
      state.todos = [];
      session.todos = [];
      // The fresh session has no title yet, so this restores the default rather than leaving
      // the previous session's name on the window.
      writeWindowTitle(session, stdout);
// A LONG SESSION'S FIRST FRAME IS SLOW, AND IT USED TO BE A BLANK SCREEN. The first paint
  {
    const n = (session && session.messages) ? session.messages.length : 0;
    if (n > 200) {
      const cols = Math.max(20, (stdout.columns || 80));
      stdout.write(fitAnsi(col(`  ${tr('tui.state.restoring', 'Restoring {n} messages…', { n })}`, C.gray), cols) + '\n');
    }
  }
// A fresh session has no history, so the context gauge must go back to 0
      state.ctxTokens = 0;
      state.ctxPercent = 0;
      state.ctxMax = cfg.maxContextTokens || state.ctxMax;
      state.tokRate = 0;
      state._tokTimes = [];
      // The last measured rate belongs to the conversation that just ended, for the same
      // reason the spend does: a new session starts from zero.
      state._lastTokRate = 0;
// The spend belongs to the session that is ending, so a new session starts
      state.usage = {};
      state.lastUsage = null;
      refreshCost(state, cfg);
// `shellHistory` belongs to the conversation that just ended. The session object
      session.shellHistory = [];
      delete session.usage;
      saveSession(session);
      app(`Started a new session (${session.id}).`);
      return;
    case 'sessions':
    case 'all-sessions': {
      const everyWorkspace = cmd === 'all-sessions';
      const all = sess.listSessions();
      const cwd = path.resolve(state.cwd || state.workspace || process.cwd());
// `/sessions` is scoped to THIS directory; `/all-sessions` deliberately is not,
      const list = everyWorkspace ? all : all.filter((s) => {
        const sessionCwd = s.workspace ? path.resolve(s.workspace) : null;
        return sessionCwd === cwd;
      });
      if (!list.length) {
        app(everyWorkspace
          ? uiText('No saved sessions.')
          : (all.length ? `No sessions in this directory (${cwd}). Try /all-sessions.` : uiText('No saved sessions.')));
        return;
      }
      openPicker({
        title: everyWorkspace ? 'Resume a session (all workspaces)' : 'Resume a session',
        // The hint names the delete key: a listener with no advertised shortcut is the same as no feature.
        hint: '↑↓ move · Enter resume · Del delete · Esc close',
        items: list.slice(0, 50).map((s) => ({
          label: (s.title || 'untitled').slice(0, 30),
          sub: `${new Date(s.updatedAt || s.createdAt || 0).toLocaleString().slice(0, 19)} · ${(s.messages || []).length} msgs · ${s.workspace || ''}${s.lastTurnMs ? ` · last turn ${fmtDuration(s.lastTurnMs)}` : ''}`,
          id: s.id,
        })),
        onDelete: (it) => {
          if (!it || !it.id) return false;
          if (it.id === session.id) {
            appErr(uiText('That is the session you are in. Use /new first, or pick another one.'));
            return false;
          }
          const ok = sess.deleteSession(it.id);
          deleteHistory(it.id);
          app(ok ? `Deleted session ${it.id.slice(0, 8)}.` : `Could not delete ${it.id.slice(0, 8)}.`);
          return true;
        },
        onPick: (it) => {
          const meta = list.find((s) => s.id === it.id);
          if (meta) {
// The list only carries METADATA (no messages: readSessionMeta strips
            const full = sess.loadSession(meta.id);
            if (!full) { app(`Could not load session ${meta.id}`); return true; }
            const keepModel = cfg.model;
            const keepInner = cfg.innerModel;
            const keepProvider = cfg.provider;
            Object.assign(session, full);
            cfg.model = keepModel;
            cfg.innerModel = keepInner;
            cfg.provider = keepProvider;
// The window title follows the session that is now current: `/sessions` swaps the
            writeWindowTitle(session, stdout);
            state.chat = reconstructChat(session);
// THE KEYSTROKE HISTORY FOLLOWS THE CONVERSATION. It is stored per session, so switching without
            state.history = loadHistory(session.id);
            state.historyIdx = -1;
            state.draftInput = '';
            state.scroll = 0;
            dropScrollPin(state);   // fresh transcript: re-seed the anchor on paint
            state.rounds = session.rounds || 0;
            state.steps = session.steps || 0;
            state.lastTurnMs = session.lastTurnMs || 0;
// THE GOAL COMES BACK WITH THE SESSION, like rounds and steps above. `/goal status`
            state.objective = String(session.objective || '');
            state.goalPaused = !!session.goalPaused;
            state.goalOwner = String(session.goalOwner || 'agent');
            // The todo list is session state too, and the panel is drawn from `state.todos`.
            state.todos = Array.isArray(session.todos) ? session.todos.slice() : [];
// The resumed session may live in another directory, and EVERY tool path
            if (full.workspace) {
              state.cwd = full.workspace;
              state.workspace = full.workspace;
              cfg.workspace = full.workspace;
              cfg.cwd = full.workspace;
              // An in-flight agent holds its own ctx copy; keep it in step so a
              // resume while a turn is running cannot split the two.
              if (state.agent && state.agent.ctx) {
                state.agent.ctx.cwd = full.workspace;
                state.agent.ctx.workspace = full.workspace;
              }
              refreshGitInfo(state, { force: true });
            }

// Update context gauge based on restored session messages.
            if (session.ctxReportedOnce && Number.isFinite(session.ctxTokens)) {
              state.ctxTokens = session.ctxTokens;
              state.ctxReportedOnce = true;
            } else {
              state.ctxTokens = estimateMessagesTokens(session.messages, cfg) + (cfg.toolDefTokens || 0);
              state.ctxReportedOnce = false;
            }
            state.ctxMax = cfg.maxContextTokens || state.ctxMax;
            // THE PERCENTAGE MUST BE COMPUTED FROM THE SAME NUMBER IT IS SHOWN WITH.
            state.ctxPercent = usagePercent(state.ctxTokens, state.ctxMax);
            
            const dur = session.lastTurnMs ? ` · last turn ${fmtDuration(session.lastTurnMs)}` : '';
            app(`Resumed ${meta.id} (${meta.title || 'untitled'}) · ${(session.messages || []).length} messages.${dur}`);
          }
          return true;
        },
      });
      return;
    }
    case 'archive': {
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (sub === 'list' || sub === 'archived') {
        const rows = sess.listSessions(undefined, { archived: true });
        if (!rows.length) { app(uiText('No archived sessions.')); return; }
        openPicker({
          title: uiText('Archived sessions'),
          hint: '↑↓ move · Enter restore · Del delete · Esc close',
          items: rows.slice(0, 100).map((s) => ({
            label: (s.title || uiText('untitled')).slice(0, 30),
            sub: `${new Date(s.updatedAt || s.createdAt || 0).toLocaleString().slice(0, 19)} · ${s.workspace || ''}`,
            id: s.id,
          })),
          onPick: (it) => {
            if (!it || !it.id) return true;
            const ok = sess.setArchived(it.id, false);
            app(ok ? `Restored ${it.id.slice(0, 8)}.` : `Could not restore ${it.id.slice(0, 8)}.`);
            return true;
          },
          onDelete: (it) => {
            if (!it || !it.id) return false;
            const ok = sess.deleteSession(it.id);
            deleteHistory(it.id);
            app(ok ? `Deleted session ${it.id.slice(0, 8)}.` : `Could not delete ${it.id.slice(0, 8)}.`);
            return true;
          },
        });
        return;
      }
      if (!session || !session.id) { appErr(uiText('There is no session to archive yet.')); return; }
      const want = sub === 'off' || sub === 'unarchive' || sub === 'restore' ? false : true;
      const ok = sess.setArchived(session.id, want);
      if (!ok) { appErr(`Could not ${want ? 'archive' : 'restore'} ${session.id.slice(0, 8)}.`); return; }
      app(want
        ? uiText('Archived this session. /sessions archived lists them; /archive off brings it back.')
        : uiText('This session is no longer archived.'));
      return;
    }
    case 'fresh': {
      const sid = (session && session.id) || '';
      if (!sid) { appErr(uiText('There is no session yet.')); return; }
      if (state.running) { appErr(uiText('A turn is running — stop it first.')); return; }
      const next = (Number(session.freshEpoch) || 0) + 1;
      session.freshEpoch = next;
      state.freshEpoch = next;
      try { saveSession(session); } catch { /* best effort: the key still changed for this run */ }
      app(uiText('Provider stream state reset. The conversation is unchanged; the next request opens a fresh cache key.'));
      renderFrame();
      return;
    }
    case 'advisor': {
      // A switch over the SECONDARY model, not its own model slot: bare /advisor reports,
      // on/off toggles `cfg.advisorOn`. The model is `secondary_model` (/secondary-model).
      const arg = raw.trim().toLowerCase();
      if (!arg) {
        app(cfg.advisorOn
          ? `Advisor: on — ${cfg.secondaryModel || cfg.model || uiText('no model')} suggests the next step.`
          : uiText('Advisor: off. /advisor on to have a model review each step.'));
        return;
      }
      if (arg === 'off' || arg === 'none') {
        cfg.advisorOn = false;
        try { setConfigString('advisor_on', 'false'); } catch (e) { appErr(`Could not save this setting: ${e.message}`); }
        app(uiText('Advisor: off.'));
        return;
      }
      if (arg === 'on') {
        if (!cfg.secondaryModel && !cfg.model) { appErr(uiText('No model set yet. /model picks one first.')); return; }
        cfg.advisorOn = true;
        try { setConfigString('advisor_on', 'true'); } catch (e) { appErr(`Could not save this setting: ${e.message}`); }
        const which = cfg.secondaryModel ? `${cfg.secondaryModel}` : `${cfg.model} (no secondary set — reviewing on the current model)`;
        app(`Advisor: on — ${which} suggests the next step and may leave one note, or stays silent.`);
        return;
      }
      appErr(uiText('Usage: /advisor [on|off]'));
      return;
    }
    case 'pause': {
      const arg = raw.trim().toLowerCase();
      const agent = state.agent;
      if (arg === 'resume' || arg === 'on' || arg === 'go') {
        if (!agent || !agent.paused) { app(uiText('The agent is not paused.')); return; }
        agent.resume();
        app(uiText('Resumed.'));
        renderFrame();
        return;
      }
      if (!state.running || !agent) { appErr(uiText('No turn is running.')); return; }
      if (agent.paused) { app(uiText('Already paused — /pause resume to let it continue.')); return; }
      agent.pause();
      app(uiText('Pausing at the next safe boundary — in-flight calls finish first. /pause resume to continue.'));
      renderFrame();
      return;
    }
    case 'tasks': {
      // Open the full-screen task browser (kimi's TASK BROWSER). Through the host:
      // dispatch is module-level and the panel lives inside startTUI.
      h.openTasksPanel();
      return;
    }
    case 'swarm': {
// Swarm mode: tell the model to decompose work across parallel subagents.
      const a = raw.toLowerCase();
      let want;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      else want = !state.swarm;
      state.swarm = want;
      if (want) { state.plan = false; state.focus = false; }
      app(want
        ? uiText('Swarm mode ON - the model will decompose work across parallel subagents (AgentSwarm)')
        : 'Swarm mode OFF');
      return;
    }
    case 'subagent-model': {
// Which model subagents run on. Empty/unset = follow this session's model
      const models = (cfg.raw && cfg.raw.models) || {};
      const names = Object.keys(models);
      const desired = raw.trim();

      const showCurrent = () => (cfg.subagentModel
        ? `Subagent model: ${cfg.subagentModel}`
        : `Subagent model: default (this session's — ${cfg.model || 'unset'})`);

      const setSubagentModel = (value) => {
        const v = value || '';
        try { setConfigString('subagent_model', v); }
        catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
        cfg.subagentModel = v;
        cfg.raw.subagent_model = v;
        app(v ? `Subagent model → ${v}` : `Subagent model → default (this session's model)`);
      };

      // `/subagent-model default` (or `none`/`reset`) clears the override.
      if (desired) {
        const d = desired.toLowerCase();
        if (d === 'default' || d === 'none' || d === 'reset' || d === 'clear') { setSubagentModel(''); return; }
        if (!models[desired]) { appErr(`Unknown model alias: ${desired}. Run /subagent-model to pick one.`); return; }
        setSubagentModel(desired);
        return;
      }
      if (!names.length) {
        appErr(uiText('No models configured. Add one first: /provider'));
        return;
      }
      // The same model menu as /model, with a subagent-scoped title and a
      // "default" row that clears the override.
      const providers = Object.keys(cfg.raw.providers || {});
      openPicker({
        title: 'Select a subagent model',
        items: [
          {
            label: 'default',
            sub: `follow this session's model (${cfg.model || 'unset'})`,
            action: 'default',
            current: !cfg.subagentModel,
          },
          ...names.map((n) => ({
            label: n,
            sub: models[n].provider || cfg.provider || '',
            current: n === cfg.subagentModel,
            category: models[n].provider || '',
          })),
        ],
        categories: ['All', ...providers],
        category: null,
        hint: '↑↓ navigate · Tab switch category · Enter select · Esc cancel',
        onPick: (it) => {
          if (it.action === 'default') { setSubagentModel(''); return true; }
          setSubagentModel(it.label);
          return true;
        },
      });
      return;
    }
    case 'fork': {
// Forking is the whole point of the command: the two conversations must be able to
      const forked = forkOf(session, sess.newId);
      sess.saveSession(forked);
      app(`Session forked (${forked.id}). Still in the original; switch via /sessions.`);
      renderFrame();
      return;
    }
    case 'undo': {
      const msgs = session.messages || [];
// Indexes of REAL user prompts. Harness-generated `role: 'user'` notes (the
      const promptIdx = [];
      for (let i = 0; i < msgs.length; i++) if (isRealUserPrompt(msgs[i])) promptIdx.push(i);

// Bare `/undo` opens a PICKER of the prompts (cline-style): choose one and the
      const argStr = String(raw || '').trim();
      if (argStr && (!/^\d+$/.test(argStr) || Number(argStr) < 1 || Number(argStr) > promptIdx.length)) {
        appErr(`Usage: /rewind [1-${promptIdx.length}]`);
        return;
      }
      if (!argStr) {
        if (!promptIdx.length) { app(uiText('Nothing to undo.')); return; }
        const items = promptIdx.map((mi, k) => {
          const text = String(msgs[mi].content == null ? '' : msgs[mi].content).replace(/\s+/g, ' ').trim();
          return {
            label: text.length > 64 ? text.slice(0, 61) + '…' : (text || '(empty prompt)'),
            sub: `prompt ${k + 1} of ${promptIdx.length} · rewinds ${promptIdx.length - k} turn(s)`,
            _k: k,
          };
        });
        openPicker({
          title: 'Rewind to just before…',
          items,
          searchable: true,
          hint: '↑↓ navigate · type to filter · Enter rewind · Esc cancel',
          onPick: (it) => {
            if (!it || it._k == null) return true;
            const count = promptIdx.length - it._k;   // turns to drop, newest first
            confirmUndo(count, it.label, () => doUndo(count));
            return true;
          },
        });
        return;
      }

      const count = Math.max(1, parseInt(argStr, 10) || 1);
// CONFIRM before rewinding. This destroys work: the transcript truncates AND
      const confirmUndo = (n, summary, run) => {
        openPicker({
          title: `Rewind ${n} prompt(s)?`,
          searchable: false,
          hint: '↑↓ choose · Enter confirm · Esc cancel',
          items: [
            { label: 'Cancel', sub: 'keep everything as it is' },
            { label: 'Rewind', sub: `${summary} — the transcript truncates and the files those turns changed are restored (no redo)` },
          ],
          onPick: (it) => {
            if (it && it.label === 'Rewind') run();
            else app(uiText('Rewind cancelled.'));
            return true;
          },
        });
        renderFrame();
      };
// Shared rewind used by both paths, numeric arg and picker. Defined here so
      const doUndo = (count) => {
        const cur = session.messages || [];
        let ci = cur.length;
        for (let i = 0; i < count; i++) {
          let j = ci - 1;
          while (j >= 0 && !isRealUserPrompt(cur[j])) j--;
          if (j < 0) break;
          ci = j;
        }
        if (ci >= cur.length) { app(uiText('Nothing to undo.')); return; }
// Truncate the model's context AND rebuild the displayed transcript from that point. The two have different
        session.messages = cur.slice(0, ci);
        // Transcript-only rows and tool receipts do not correspond one-to-one with model messages. Reconstruct
        // from the truncated session rather than dropping a guessed number of painted rows from its tail.
        session.transcript = (session.transcript || []).filter((ev) => Number(ev.anchor) < ci);
        session.shellHistory = (session.shellHistory || []).filter((ev) => Number(ev.anchor) < ci);
        state.chat = reconstructChat(session);
        if (state.agent && state.agent._ledger) {
          try { state.agent._ledger.reset(); } catch { /* best-effort */ }
        }
        saveSession(session);
// Rewind the FILES too. This used to only truncate the transcript and then
        const rewound = rewindFiles(session.id, count);
        const filesNote = describeRewind(rewound);
// The files on disk are now older than what the model Read, so every hash in
        if (state.agent && state.agent.readPool) {
          try { state.agent.readPool.clear(); } catch { /* best-effort */ }
        }
        if (rewound.failed.length) {
          for (const f of rewound.failed) appErr(`Could not restore ${f.path}: ${f.error}`);
        }
        app(`Undid ${count} prompt${count > 1 ? 's' : ''}${filesNote ? ` — ${filesNote}` : ' (no files changed)'}.`);
        renderFrame();
      };
      confirmUndo(count, `the last ${count} prompt(s)`, () => doUndo(count));
      return;
    }
    case 'auto-title': {
      const a = raw.trim().toLowerCase();
      let want;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      else if (a === '') { app(`Auto title: ${cfg.autoTitle === false ? 'off' : 'on'}. /auto-title [on|off]`); return; }
      else { appErr(uiText('Usage: /auto-title [on|off]')); return; }
      cfg.autoTitle = want;
      try { setConfigString('auto_title', want ? 'true' : 'false'); }
      catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
      app(want
        ? uiText('Auto title: ON — the first message names the session.')
        : 'Auto title: OFF — the name comes only from /title.');
      return;
    }
    case 'autolearn': {
// AUTOLEARN: after a substantive turn, run one hidden capture turn so the model can save a
      const a = String(raw || '').trim().toLowerCase();
      const statusLine = () => (cfg.autolearn
        ? `Auto-learn: on${cfg.autolearnAutoContinue ? ' (capture turn on)' : ' (guidance only — /autolearn capture on for the hidden turn)'}; threshold ${cfg.autolearnMinToolCalls} tool call(s).`
        : 'Auto-learn: off. /autolearn on|off');
      if (a === '' || a === 'status') { app(statusLine()); return; }
      if (a === 'on' || a === 'off') {
        cfg.autolearn = a === 'on';
        state.autolearn = cfg.autolearn;
        try { setConfigBool('autolearn', cfg.autolearn); } catch { /* read-only config: the value still holds for this session */ }
        app(statusLine());
        return;
      }
      if (a === 'capture on' || a === 'capture off') {
        cfg.autolearnAutoContinue = a.endsWith('on');
        try { setConfigBool('autolearn_auto_continue', cfg.autolearnAutoContinue); } catch { /* session-only */ }
        app(statusLine());
        return;
      }
      appErr(uiText('Usage: /autolearn [on|off|capture on|capture off]'));
      return;
    }
    case 'retry': {
// RETRY THE LAST PROMPT. The turn it ran in failed (an error event) or was interrupted, so
      if (state.running) { appErr(uiText('A turn is already running — stop it first.')); return; }
      const last = state._lastPrompt;
      if (!last || !last.text) { app(uiText('Nothing to retry — no prompt has been sent yet.')); return; }
      try { sessHost.runAgent(last.text, { _replay: true }); }
      catch (e) { appErr(`Could not retry: ${(e && e.message) || e}`); return; }
      app(`Retrying: ${last.text.length > 60 ? last.text.slice(0, 57) + '…' : last.text}`);
      return;
    }
    case 'ttsr': {
// TTSR STREAM RULES: `/ttsr` lists the loaded rules, `/ttsr reload` re-reads them from disk,
      const sub = String(raw || '').trim().toLowerCase();
      const ensure = () => {
        if (!state.ttsr) state.ttsr = createTtsr(state.workspace || cfg.workspace || process.cwd());
        return state.ttsr;
      };
      if (sub === 'reload') {
        state.ttsr = createTtsr(state.workspace || cfg.workspace || process.cwd());
        app(`TTSR: ${state.ttsr.rules.length} rule(s) loaded from ${rulesDir(state.workspace || cfg.workspace)}.`);
        return;
      }
      if (sub === 'off' || sub === 'on') {
        ensure().enabled = sub === 'on';
        app(sub === 'on' ? 'TTSR on.' : 'TTSR off.');
        return;
      }
      const m = ensure();
      if (!m.rules.length) {
        app(`TTSR: no rules found. Add Markdown files with a \`condition\` regex under ${rulesDir(state.workspace || cfg.workspace)}.`);
        return;
      }
      const lines = [`TTSR: ${m.enabled ? 'on' : 'off'}, ${m.rules.length} rule(s):`];
      for (const r of m.rules) lines.push(`  ${r.name} — /${(r.conditions || []).join('/')}/`);
      sayPanel(lines.join('\n'));
      return;
    }
    case 'vibe': {
// VIBE MODE: the session becomes a DIRECTOR over persistent background workers instead of
      const a = raw.trim();
      const low = a.toLowerCase();
      let want;
      if (low === 'on') want = true;
      else if (low === 'off') want = false;
      else if (low === '') want = !state.vibe;
      else want = true; // a prompt enters vibe mode and becomes the first directive
      state.vibe = want;
      if (state.vibe) {
        state.ptcMode = false; state.plan = false; state.swarm = false; state.focus = false;
      }
      persist();
      app(state.vibe
        ? uiText('Vibe mode: ON — you direct persistent workers; edits go through the Agent tool.')
        : uiText('Vibe mode: OFF — direct tools are available again.'));
      if (state.vibe && a && low !== 'on' && low !== 'off') void submit(a);
      return;
    }
    case 'autoresearch': {
// AUTORESEARCH: an autonomous optimization loop. `/autoresearch <goal>` starts it,
      const arg = String(raw || '').trim();
      const sub = arg.toLowerCase();
      const persistAr = () => {
        if (!session) return;
        session.autoresearch = state.autoresearch || null;
        try { sess.saveSession(session); } catch { /* best-effort */ }
      };
      const statusAr = () => {
        const ar = state.autoresearch;
        if (!ar || !ar.active) return 'Autoresearch: off. /autoresearch <goal> to start.';
        return `Autoresearch: on — goal: ${ar.goal || '(none)'}; metric ${ar.metric} (${ar.direction} is better); `
          + `segment ${ar.segment}; ${segmentRuns(ar)} run(s)${ar.maxIterations ? ` of ${ar.maxIterations}` : ''}; `
          + `baseline ${ar.baseline == null ? 'none' : ar.baseline}; best ${ar.best == null ? 'none' : ar.best}.`;
      };
      if (sub === 'off' || sub === 'stop' || sub === 'clear') {
        if (!state.autoresearch) { app('Autoresearch: off.'); return; }
        state.autoresearch.active = false;
        state.autoresearch._armResume = false;
        persistAr();
        app(sub === 'clear' ? 'Autoresearch cleared.' : 'Autoresearch: off.');
        return;
      }
      if (sub === 'status' || sub === '') {
        if (sub === '') { app(statusAr()); return; }
        app(statusAr());
        return;
      }
      if (sub === 'new' || sub === 'new-segment' || sub === 'baseline') {
        const ar = state.autoresearch;
        if (!ar) { appErr(uiText('Autoresearch is not on. Start it with /autoresearch <goal>.')); return; }
        ar.segment += 1;
        ar.active = true;
        ar._armResume = true;
        ar.endedReason = '';
        persistAr();
        app(`Autoresearch: new segment ${ar.segment} — run a baseline next (Autoresearch tool action run, then log as baseline).`);
        return;
      }
      // START: everything not a verb is the goal. The goal is also sent as the opening user
      // message so the model starts planning the first experiment without waiting to be poked.
      const prior = state.autoresearch;
      state.autoresearch = makeExperiment({
        goal: arg,
        metric: (prior && prior.metric) || 'metric',
        direction: (prior && prior.direction) || 'lower',
        maxIterations: (prior && prior.maxIterations) || 0,
      });
      state.autoresearch._armResume = true;
      persistAr();
      app(statusAr());
      if (arg) void submit(arg);
      return;
    }
    case 'prewalk': {
// PREWALK: plan on this session's model, then hand implementation to the secondary model.
      const a = String(raw || '').trim().toLowerCase();
      const into = prewalkTarget(cfg);
      const mark = () => {
        if (!session) return;
        session.prewalk = !!state.prewalk;
        session.prewalkUsed = !!state.prewalkUsed;
        session.prewalkFrom = state.prewalkFrom || '';
        session.prewalkInto = state.prewalkInto || '';
        try { sess.saveSession(session); } catch { /* a preference; a save failure must not block the mode */ }
      };
      const statusLine = () => (state.prewalk
        ? `Prewalk: on — plan on ${state.prewalkFrom || cfg.model || 'this model'}, implement on ${into || '(no secondary model configured)'}.`
        : 'Prewalk: off. /prewalk on|off|restart');
      if (a === '' || a === 'status') { app(statusLine()); return; }
      if (a === 'on') {
        if (!into) {
          appErr(uiText('No secondary model configured. Set one with /secondary-model or prewalk_into in config.toml.'));
          return;
        }
        state.prewalk = true;
        state.prewalkUsed = false;
        state.prewalkFrom = cfg.model || '';
        state.prewalkInto = into;
        mark();
        app(statusLine());
        return;
      }
      if (a === 'off') {
        state.prewalk = false;
        state.prewalkUsed = false;
        mark();
        app('Prewalk: off.');
        return;
      }
      if (a === 'restart') {
        // Go back to the planning model for the NEXT turn's planning phase. The current arm is reset so
        // a new implementation tool hands off again after planning.
        if (!into) { appErr(uiText('No secondary model configured. Set one with /secondary-model.')); return; }
        const back = state.prewalkFrom || '';
        if (back && back !== cfg.model) {
          try { applyModel(state, cfg, resolveModelArg(cfg, back)); } catch { /* keep the current model */ }
        }
        state.prewalk = true;
        state.prewalkUsed = false;
        state.prewalkInto = into;
        mark();
        app(`Prewalk: restarted — planning on ${cfg.model || '(unset)'}, implementation on ${into}.`);
        return;
      }
      appErr(uiText('Usage: /prewalk [on|off|restart]'));
      return;
    }
    case 'ptc': {
// PTC MODE: the only tool the model is given is `PTC`, and every real tool call happens inside its sandbox.
      const a = raw.trim().toLowerCase();
      let want;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      else if (a === '') { app(`PTC mode: ${state.ptcMode ? 'on' : 'off'}. /ptc [on|off]`); return; }
      else { appErr(uiText('Usage: /ptc [on|off]')); return; }
      state.ptcMode = want;
      if (session) session.ptcMode = want;
      try { sess.saveSession(session); } catch { /* a preference; a failed save must not block the mode */ }
      app(want
        ? uiText('PTC mode: ON — the model gets only the PTC tool and reaches everything else through its sandbox.')
        : 'PTC mode: OFF — direct tool calls are available again.');
      return;
    }
    case 'title': {
      if (raw) {
        session.title = raw.slice(0, 200);
        saveSession(session);
        // The window title follows the session, in ONE place (see writeWindowTitle).
        writeWindowTitle(session, stdout);
        app(`Session title set to: "${session.title || uiText('Untitled')}"`);
      } else {
        app(`Session title: ${session.title || 'not set'}`);
      }
      return;
    }
    case 'compact': {
      const msgs = session.messages || [];
      if (msgs.length <= 2) { app(uiText('Nothing to compact yet.')); return; }
// 0 AND 1 ARE VALID ENDS. The check was exclusive, so the hint's own range: `0-1`: was
      const ratio = raw ? parseFloat(raw) : null;
      if (ratio !== null && !(ratio >= 0 && ratio <= 1)) {
        app(uiText('Invalid ratio; use 0-1 (e.g., 0.2 to drop the oldest 20% of messages)'));
        return;
      }
      // 0 DROPS NOTHING, so there is no work and no history to rewrite.
      if (ratio === 0) { app(uiText('Nothing to compact yet.')); return; }

// Summarising is a full model round-trip. Without this, a second /compact
      if (state.running) { app(uiText('Busy — wait for the current turn to finish.')); return; }
      state.running = true;
      // The Working row takes over the progress display: it shows `Compacting Context...` for as
      // long as this runs, so the summary round-trip is visible without adding a transcript row.
      state.compacting = true;
      renderFrame();

      const maxCtx = cfg.maxContextTokens || state.ctxMax || 512000;
      const plan = planCompaction(msgs, cfg, ratio, maxCtx);
      const droppedMsgs = plan.dropped;
      const kept = plan.kept;
      const dropped = droppedMsgs.length;


// Summarize the dropped portion, so context survives the trim
      let summary = '';
      const liveBlock = {
        role: 'compaction', phase: 'running', startedAt: Date.now(), instruction: '',
      };
      if (droppedMsgs.length > 0) {
        const llm = new LLM(cfg);
        // Let Esc abort the summary request (see the escape handler).
        state._compactLlm = llm;
        try {
// Thinking off, no tools: same reasoning as the automatic path in
          summary = await llm.requestText([
            {
              role: 'system',
              content: 'You are an expert at summarizing coding-agent conversations. Summarize the conversation history below. Capture: the user\'s original request, key decisions made, files created or modified, errors encountered and how they were resolved, and the current state of any ongoing work or remaining tasks. Be concise but thorough — aim for 3-5 short paragraphs that let the model continue the task with full context. Do NOT include meta-commentary, only the facts.\n\n'
                + 'THIS IS A SUMMARY, NOT A TOOL CALL. No tools are available and none may be requested. Do not '
                + 'emit any tool-call markup of any kind — no `<||DSML||…>`, no `<function_call>`, no JSON tool '
                + 'block, no XML tags at all. Reply in plain prose only: the text you write is stored verbatim as '
                + 'context for the next turn, so any markup in it becomes part of the conversation.',
            },
            ...droppedMsgs,
          ], { noReasoning: true, noTools: true });
        } catch (e) {
          // A THROWN ERROR IS A FAILURE, not an empty answer.
          summary = null;
        }
        state._compactLlm = null;
      }
// Interrupted (Esc): abort yields an empty summary; do NOT trim
      if (state._compactAborted) {
        state._compactAborted = false;
        state.compacting = false;
        liveBlock.phase = 'cancelled';
        liveBlock._cache = null;
        addChat(liveBlock);
        state.running = false;
        renderFrame();
        // A CANCELLED COMPACTION STILL RELEASES THE QUEUE. Anything typed while it ran was held back, and
        // leaving it there meant the message waited for another Enter press.
        if (state.queued.length) {
          const next = state.queued.shift();
          // THROUGH `h`: `viewCur` is a `startTUI` binding and does not exist here: the same trap that made
          // `sessHost` throw a few lines above. The host carries the publisher.
          try { if (typeof h.pubStatusField === 'function') h.pubStatusField('queued', [...state.queued]); } catch { /* best-effort */ }
          if (next) void submit(next);
        }
        return;
      }
      const compactedSummary = summary
        ? `[hncode] Earlier conversation context was compacted. ${dropped} older message(s) were replaced by this summary:\n\n${summary}`
        : `[hncode] ${dropped} earlier message(s) were compacted without a summary. Their detail is no longer available.`;

// The summary MUST be a `user` message, NOT `system`. runAgent() skips every
      const summaryMsg = { role: 'user', content: compactedSummary };

      session.messages = [summaryMsg, ...kept];
// `convRowFor` returns an ARRAY (one assistant message expands into its own
      const promptRows = [];
      for (let i = state.chat.length - 1; i >= 0; i--) {
        const m = state.chat[i];
        if (m && m.role === 'user' && !m._conv) { promptRows.push(m); break; }
      }
      state.chat = [
        ...promptRows,
        { role: 'user', text: compactedSummary, _conv: true },
        ...kept.flatMap((m) => convRowFor(m).map((r) => ({ ...r, _conv: true }))),
      ];

      saveSession(session);
      // Same formula as everywhere else: messages PLUS the tool schemas.
      state.tokens = estimateMessagesTokens(session.messages, cfg) + (cfg.toolDefTokens || 0);
// THROUGH `h`, NOT `sessHost`. `dispatch` is module level and has no `sessHost` binding: only the host it
      if (typeof h.noteCtxAfterShrink === 'function') h.noteCtxAfterShrink(state.tokens);
      // Same rule as everywhere else: the percentage comes from the number the row prints, not from the
      // estimate. Using `state.tokens` here made a compacted session show `696k/1M` beside 57%.
      state.ctxPercent = usagePercent(state.ctxTokens, state.ctxMax || maxCtx);
// The transcript was just replaced with a much shorter one. Drop the scroll
      dropScrollPin(state);
      state.scroll = 0;
      state.running = false;
      state.compacting = false;
// One transcript row, at the END, recording what happened: "Compaction complete
      liveBlock.phase = 'done';
      liveBlock.tokensBefore = estimateMessagesTokens(msgs, cfg);
      liveBlock.tokensAfter = state.tokens;
      liveBlock.text = summary || '';
      liveBlock._cache = null;
      addChat(liveBlock);
      renderFrame();
// ANYTHING TYPED WHILE THIS RAN BECOMES THE NEXT TURN. The queue is drained by the end of a turn, and a
      if (state.queued.length) {
        const next = state.queued.shift();
        // THROUGH `h`: `viewCur` is a `startTUI` binding and does not exist here: the same trap that made
        // `sessHost` throw a few lines above. The host carries the publisher.
        try { if (typeof h.pubStatusField === 'function') h.pubStatusField('queued', [...state.queued]); } catch { /* best-effort */ }
        if (next) void submit(next);
      }
      return;
    }

    case 'set-system-prompt': {
      // Two steps: pick a source, then edit it. Showing the editor straight away
      // (the old behaviour) left no way to start from a preset.
      const builtin = SYSTEM_PROMPT;
      const custom = cfg.raw && cfg.raw.system_prompt ? String(cfg.raw.system_prompt) : '';

// Open the editor on `text`. Saving writes it to config.toml; an EMPTY value
      const edit = (text, presetName) => {
        openEditor({
          title: presetName
            ? `System prompt — preset "${presetName}" (edit, then Ctrl+S to save)`
            : (custom
              ? 'System prompt (custom — saving replaces it; clear it to restore the built-in)'
              : 'System prompt (built-in — saving overrides it)'),
          text,
          caretRow: 0,
          caretCol: 0,
          onSave: (value) => {
            const trimmed = String(value).trim();
            try {
              setConfigString('system_prompt', trimmed);
            } catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
            cfg.systemPrompt = trimmed;
            cfg.raw.system_prompt = trimmed;
            if (trimmed) app(`System prompt saved (${trimmed.length} chars) → ${hncodeConfigFile()}`);
            else app(uiText('System prompt override cleared; the built-in prompt is in use again.'));
          },
        });
      };

// A preset only lands in the editor: never written straight to config.toml.
      const items = [
        {
          label: 'Edit current prompt',
          sub: custom ? 'edit the custom prompt in use' : 'edit the built-in prompt',
          action: 'edit-current',
        },
        {
          label: 'Start from a preset…',
          sub: `${FAMILIES.length} model families × ${TASKS.length} tasks`,
          action: 'presets',
        },
      ];
      if (custom) {
        items.push({
          label: 'Restore built-in',
          sub: 'clear the override and go back to the shipped prompt',
          action: 'restore',
        });
      }
      openPicker({
        title: 'System prompt',
        items,
        searchable: false,
        hint: '↑↓ navigate · Enter select · Esc cancel',
        onPick: (it) => {
          if (it.action === 'edit-current') {
            edit(custom || builtin);
            return true;
          }
          if (it.action === 'restore') {
            try { setConfigString('system_prompt', ''); }
            catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return true; }
            cfg.systemPrompt = '';
            cfg.raw.system_prompt = '';
            app(uiText('System prompt override cleared; the built-in prompt is in use again.'));
            return true;
          }
// Preset picker: the FAMILY is the list (↑↓), the TASK is a footer row
          const presetState = { task: 'general' };
          const taskLabel = () => {
            const t = TASKS.find((x) => x.id === presetState.task) || TASKS[0];
            return t.label;
          };
          openPicker({
            title: 'System prompt presets',
            items: FAMILIES.map((f) => ({
              label: f.label,
              sub: f.sub,
              presetId: f.id,
            })),
            hint: '↑↓ family · Tab focus task · Enter load into editor · Esc cancel',
            footer: {
              label: 'Task',
              options: TASKS.map((t) => t.label),
              value: taskLabel(),
              focused: false,
            },
            onPick: (it) => {
              // Tab/←→ moved the footer; Enter on a list row applies (family, task).
              const task = TASKS.find((t) => t.label === state.picker.footer.value) || TASKS[0];
              const text = buildPreset(it.presetId, task.id);
// An empty result means the preset could not be built (unknown family,
              if (!text) { appErr(`Could not build the "${it.presetId}" preset.`); return false; }
              edit(text, presetLabel(it.presetId, task.id));
              return true;
            },
          });
          return true;
        },
      });
      return;
    }

    case 'personal': {
// Personal preferences: free-form notes injected into the system prompt on
      const workspace = state.workspace || cfg.workspace || process.cwd();
      const openScope = (scope) => {
        const file = personalPromptFile(scope, workspace);
        openEditor({
          title: `Personal preferences (${scope}) — ${file}`,
          text: readPersonalPromptRaw(scope, workspace),
          caretRow: 0,
          caretCol: 0,
          onSave: (value) => {
            try { writePersonalPrompt(scope, workspace, value); }
            catch (e) { appErr(uiText('Could not write ') + file + ': ' + e.message); return; }
            if (String(value).trim()) app(`Personal preferences saved (${scope}) → ${file}`);
            else app(`Personal preferences cleared (${scope}); nothing will be injected.`);
          },
        });
      };
      const firstLine = (scope) => {
        const t = readPersonalPromptRaw(scope, workspace).trim();
        return t ? t.split('\n')[0].slice(0, 48) : '(empty)';
      };
      const a = raw.toLowerCase();
      if (a === 'global' || a === 'g' || a === 'user') { openScope('global'); return; }
      if (a === 'project' || a === 'p' || a === 'local') { openScope('project'); return; }
      if (a === '') {
        openPicker({
          title: 'Personal preferences — choose a scope',
          items: [
            { label: 'project', sub: `this workspace only — ${firstLine('project')}` },
            { label: 'global', sub: `all workspaces — ${firstLine('global')}` },
          ],
          onPick: (it) => { openScope(it.label); return true; },
        });
        return;
      }
      appErr(uiText('Usage: /personal [global|project]'));
      return;
    }

    case 'memory': {
// The AGENT's own notes, the Memory tool writes them. Same two scopes as
      const workspace = state.workspace || cfg.workspace || process.cwd();
      const a = raw.trim().toLowerCase();
      const openScope = (scope) => {
        const file = memoryFile(scope, workspace);
        openEditor({
          title: `Agent memory (${scope}) — ${file}`,
          text: readMemoryRaw(scope, workspace),
          caretRow: 0,
          caretCol: 0,
          onSave: (value) => {
            try { writeMemoryRaw(scope, workspace, value); }
            catch (e) { appErr(uiText('Could not write ') + file + ': ' + e.message); return; }
            if (String(value).trim()) app(`Agent memory saved (${scope}) → ${file}`);
            else app(`Agent memory cleared (${scope}); nothing will be injected.`);
          },
        });
      };
      const summary = (scope) => {
        const t = readMemoryRaw(scope, workspace).trim();
        if (!t) return '(empty)';
        const n = t.split('\n').filter((l) => l.trim().startsWith('-')).length;
        return `${n} note${n === 1 ? '' : 's'}`;
      };
      if (a === 'clear' || a === 'reset') {
        openPicker({
          title: 'Clear agent memory — choose a scope',
          items: [
            { label: 'project', sub: `this workspace only — ${summary('project')}` },
            { label: 'global', sub: `all workspaces — ${summary('global')}` },
          ],
          onPick: (it) => {
            const file = memoryFile(it.label, workspace);
            try { writeMemoryRaw(it.label, workspace, ''); }
            catch (e) { appErr(uiText('Could not clear ') + file + ': ' + e.message); return true; }
            app(`Agent memory cleared (${it.label}) — ${file}`);
            return true;
          },
        });
        return;
      }
      if (a === 'global' || a === 'g' || a === 'user') { openScope('global'); return; }
      if (a === 'project' || a === 'p' || a === 'local') { openScope('project'); return; }
      if (a === '') {
        openPicker({
          title: 'Agent memory — choose a scope',
          items: [
            { label: 'project', sub: `this workspace only — ${summary('project')}` },
            { label: 'global', sub: `all workspaces — ${summary('global')}` },
          ],
          onPick: (it) => { openScope(it.label); return true; },
        });
        return;
      }
      appErr(uiText('Usage: /memory [global|project|clear]'));
      return;
    }

    case 'permissions': {
// Standing allow / ask / deny rules (see permissions.js). They are read from
      const rules = cfg.permissions || {};
      const n = (k) => (Array.isArray(rules[k]) ? rules[k].length : 0);
      if (raw.trim().toLowerCase() === 'edit') {
        const file = hncodeConfigFile();
        openEditor({
          title: `Permissions — ${file}`,
          text: (() => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } })(),
          caretRow: 0,
          caretCol: 0,
          onSave: (value) => {
            try { fs.writeFileSync(file, String(value)); }
            catch (e) { appErr(uiText('Could not write ') + file + ': ' + e.message); return; }
            // Re-read so the new rules apply on the NEXT tool call, without a restart.
            const fresh = resolveConfig();
            cfg.permissions = fresh.permissions;
            app(`Permissions saved. allow=${(cfg.permissions.allow || []).length} `
              + `ask=${(cfg.permissions.ask || []).length} deny=${(cfg.permissions.deny || []).length}`
              + ' — effective immediately.');
          },
        });
        return;
      }
      const selfTest = selfTestRules(rules);
      const lines = [
        'Standing permission rules, checked BEFORE the mode shortcuts',
        '(so a deny cannot be bypassed with Auto, and an ask still prompts):',
        '',
        describeRules(rules),
        '',
        'Session approvals:',
        describeSessionApprovals(session.sessionApprovals),
        '',
        'Rule self-test:',
        describeSelfTest(selfTest),
        '',
        `Config file: ${hncodeConfigFile()}`,
        'Edit with:   /permissions edit',
        '',
        'Syntax:',
        '  Bash                    every Bash call',
        '  Bash(npm run test)      that exact command',
        '  Bash(npm run test *)    a command starting with `npm run test `',
        '  Read(./src/**)          a tool whose path argument matches the glob',
        '',
        'Examples, checked here and reported above:',
        '  Bash(git push *)  # match: git push origin | not_match: git pull',
      ];
      h.openPanel('Permissions', lines);
      if (selfTest.failed.length) {
        appErr(`${selfTest.failed.length} rule example(s) failed — see /permissions.`);
      }
      if (!n('allow') && !n('ask') && !n('deny')) {
        app(uiText('No permission rules set — /permissions edit to add some.'));
      }
      return;
    }

    case 'external': {
// Outside-the-workspace access. Persisted to config.toml as
      const a = raw.trim().toLowerCase();
      const cur = !!cfg.allowExternal;
      let want;
      if (a === 'on' || a === 'true' || a === 'yes' || a === '1') want = true;
      else if (a === 'off' || a === 'false' || a === 'no' || a === '0') want = false;
      else if (a === '') want = !cur;
      else { appErr(uiText('Usage: /external [on|off]')); return; }

      const envForced = process.env.HNCODE_ALLOW_EXTERNAL === '1';
      try { setConfigBool('tool_allow_external_paths', want); }
      catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
      cfg.allowExternal = want;
      if (cfg.raw) cfg.raw.tool_allow_external_paths = want;
      // Push it into the RUNNING agent too: it snapshotted cfg at construction, so
      // without this the switch would only take effect on the next turn.
      if (state.agent && state.agent.ctx) state.agent.ctx.allowExternal = want;
      app(want
        ? uiText('External paths: ON — tools may read and write outside the workspace.')
        : 'External paths: OFF — tools are confined to the workspace.');
      if (envForced && !want) {
        appErr(uiText('Note: HNCODE_ALLOW_EXTERNAL=1 is set, so access stays ON until you unset it.'));
      }
      return;
    }

    case 'affinity': {
// HOW MUCH THE AGENT VOLUNTEERS BEYOND THE TASK. Five levels, persisted, injected with every request: 
      const a = raw.toLowerCase().trim();
// A LEVEL, an old alias, or: with no argument: the next one toward `blunt`, wrapping back to `eager`.
      const pickLevel = (word) => {
        const exact = AFFINITY_LEVELS.find((l) => l === word) || AFFINITY_ALIASES[word];
        if (exact) return exact;
        const byInitial = AFFINITY_LEVELS.filter((l) => l[0] === word[0]);
        return byInitial.length === 1 ? byInitial[0] : '';
      };
      const level = a
        ? pickLevel(a)
        : AFFINITY_LEVELS[(AFFINITY_LEVELS.indexOf(String(cfg.affinity || 'friendly')) + 1) % AFFINITY_LEVELS.length];
      if (!level) {
        appErr(uiText('Usage: /affinity [eager|friendly|focused|calm|blunt] — how much the agent volunteers beyond the task'));
        return;
      }
      try { setConfigString('affinity', level); }
      catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
      cfg.affinity = level;
      cfg.raw.affinity = level;
      // The stored word is English; what the reader is told is localised, because the label is the only part
      // they did not choose from a menu. `t` reads the message table by key: `uiText` translates a literal.
      const lang = getUiLang();
      app(`${t(lang, 'affinity.label')}: ${t(lang, `affinity.${level}`)} — ${t(lang, `affinity.${level}Hint`)}`);
      return;
    }

    case 'init': {
      if (!cfg.model) { appErr(uiText('LLM not set. Configure a provider with /provider first.')); return; }
// Optional free-text instructions, like /compact's optional ratio: whatever
      const instructions = raw.trim();
      // Already have one? Then this is likely an UPDATE, and overwriting silently
      // would throw away whatever the user hand-edited in there.
      const existing = agentsFilesFor(state.cwd || cfg.workspace, cfg.workspace || state.cwd || process.cwd())
        .filter((f) => /(^|[\\/])agents?\.md$/i.test(f.path) && !/override/i.test(f.path));
      const base = 'Analyze this codebase and write an AGENTS.md file at the workspace root. '
        + 'Keep it concise instructions for future agents: project layout, build/test commands, '
        + 'and conventions. Prefer concrete commands and paths over prose.';
      const update = existing.length
        ? `\n\nThere is already an AGENTS.md at ${existing[0].path}. Read it first, then revise it `
          + 'in place: keep what is still accurate, correct what is stale, and add what is missing. '
          + 'Do not discard existing instructions unless they are wrong.'
        : '';
      const extra = instructions ? `\n\nThe user asked you to focus on this:\n${instructions}` : '';
      say(instructions
        ? '/init — generating AGENTS.md, guided by your instructions…'
        : '/init — analyzing the workspace to generate AGENTS.md…');
      sendPrompt(base + update + extra);
      return;
    }

    case 'goal': {
      const a = raw.toLowerCase();
// EVERY WRITE GOES THROUGH THE STORE the Goal tool reads, so /goal and the tool can never disagree
      const applyGoal = (value, paused) => {
        const before = String(state.objective || '');
        state.objective = String(value || '');
        state.goalPaused = !!paused;
        // AN OBJECTIVE THE USER WROTE BELONGS TO THEM. The Goal tool refuses to replace or clear one, so this is what
        // marks it as not the agent's to change. `''` (a cancel) leaves no owner behind.
        state.goalOwner = String(value || '').trim() ? 'user' : 'agent';
        // A NEW OBJECTIVE STARTS COUNTING FROM ONE. The round number says how far THIS goal has gone, so a
        // replaced or cancelled goal must not inherit the old one's figure.
        if (before !== state.objective) state._goalRounds = 0;
        persist();
        renderFrame();
      };
      if (!raw || a === 'status') {
        if (state.objective) sayPanel(`Goal: ${state.objective}\nStatus: ${state.goalPaused ? 'paused' : 'active'}`);
        else say('No goal set. Start one with /goal <objective>.');
        return;
      }
      if (a === 'pause') { applyGoal(state.objective, true); app(uiText('Goal paused. Use /goal resume to continue.')); return; }
      if (a === 'resume') {
        if (!state.objective) { app(uiText('No goal to resume.')); return; }
        applyGoal(state.objective, false);
        app(uiText('Goal resumed.'));
        sendPrompt('Resume the active goal.');
        return;
      }
      // BOTH SPELLINGS. `/goal cancel` is the command word; uiText('cancel') is what it reads as
      // in a translated interface. Comparing only against the translation meant an English `cancel` fell through to the catch-all below and SET THE GOAL to the literal word 'cancel'.
      if (a === 'cancel' || a === 'clear' || a === uiText('cancel')) { applyGoal('', false); app(uiText('Goal cancelled.')); return; }
      if (a.startsWith('replace ')) { applyGoal(raw.slice(8).trim(), false); app(uiText('Goal replaced.')); return; }
      applyGoal(raw, false);
      app(`Goal set: ${raw}`);
      sendPrompt([
        `You are now working towards a GOAL: ${raw}`,
        '',
        'The turn loop reopens this work until the goal is met or cleared, so do not stop early and do not ask',
        'whether to continue — keep working. When the goal is fully met, call the Goal tool with action "clear"',
        'so the loop stops. If it is not met yet, report what you did and keep going.',
      ].join('\n'));
      return;
    }

    case 'help': {
// GROUPED, and filterable: `/help git` shows only what matches.
      const filter = String(raw || '').trim().toLowerCase();
      // Titles and the shortcut column come from the i18n table. A key with no translation
      // falls back to the English text written beside it here, so the panel is never blank.
      const groups = [
        [tr('tui.help.groupEveryday', 'Everyday'), ['settings', 'set', 'model', 'provider', 'permission', 'yolo', 'lang']],
        [tr('tui.help.groupSession', 'Session'), ['new', 'sessions', 'all-sessions', 'resume', 'save', 'export', 'compact', 'goal', 'init', 'jump']],
        [tr('tui.help.groupContext', 'Context'), ['context', 'tokens', 'usage', 'cost', 'memory', 'personal', 'output-style']],
        [tr('tui.help.groupWork', 'Work'), ['plan', 'focus', 'swarm', 'goal', 'team', 'btw', 'tasks']],
        [tr('tui.help.groupExtend', 'Extend'), ['skills', 'plugins', 'import-skill', 'plugin-manager']],
        [tr('tui.help.groupDiagnostics', 'Diagnostics'), ['doctor', 'status', 'version', 'raw', 'reduced-motion', 'help']],
        [tr('tui.help.groupKeys', 'Keys'), ['keybindings']],
      ];
      const byName = new Map(localizedCommands().map((c) => [c.name, c]));
      const shown = new Set();
      const row = (c) => `  /${c.name.padEnd(14)} ${(c.argumentHint || '').padEnd(26)} ${c.description || c.desc}`;
      const hits = (c) => !filter || `${c.name} ${c.desc || c.description || ''}`.toLowerCase().includes(filter);

      const panel = [];
      for (const [title, names] of groups) {
        const rows = names.map((n) => byName.get(n)).filter(Boolean).filter(hits);
        for (const c of rows) shown.add(c.name);
        if (!rows.length) continue;
        panel.push(title);
        for (const c of rows) panel.push(row(c));
        panel.push('');
      }
      // Anything the groups did not name still has to be reachable: a command missing from this list is a
      // command the user cannot discover, so the remainder is listed rather than dropped.
      const rest = localizedCommands().filter((c) => !shown.has(c.name)).filter(hits);
      if (rest.length) {
        panel.push(tr('tui.help.other', 'Other'));
        for (const c of rest) panel.push(row(c));
        panel.push('');
      }
      if (!panel.some((l) => l.startsWith('  /'))) {
        panel.push(tr('tui.help.noMatch', 'No command matches "{filter}".', { filter }), '');
      }
      const title = filter
        ? tr('tui.help.matching', 'hncode — commands matching "{filter}"', { filter })
        : tr('tui.help.commands', 'hncode — commands');
// SHORTCUTS PAIR UP WHEN THE WIDTH ALLOWS: a terminal wide enough for two columns
      const shortcutEntries = [
        ['Enter', tr('tui.key.send', 'send the message')],
        ['Shift+Enter', tr('tui.key.newline', 'insert a newline')],
        ['Ctrl+Shift+C', tr('tui.key.copy', 'copy the selection (or the last answer)')],
        ['Ctrl+Shift+V', tr('tui.key.paste', 'paste the clipboard (multi-line pastes collapse)')],
        ['↑ / ↓', tr('tui.key.history', 'input history (empty composer) · scroll the chat')],
        ['/', tr('tui.key.commands', 'open the command menu · Tab completes')],
        ['!', tr('tui.key.shell', 'on an empty prompt: switch to shell mode (Esc/Backspace to leave)')],
        ['Esc', tr('tui.key.esc', 'cancel the menu / dialog · interrupt the turn')],
        ['Ctrl+Y', tr('tui.key.viewOutput', 'open the full tool output or reply in a viewer')],
        ['Ctrl-B', tr('tui.key.background', 'move a running Bash command to the background')],
        ['Ctrl-S', tr('tui.key.steer', 'steer queued input into the running turn')],
        ['↑ (queued)', tr('tui.key.recall', 'recall the last queued message for editing')],
        ['Ctrl-O', tr('tui.key.expand', 'expand/collapse tool output and thinking')],
        ['Ctrl-T', tr('tui.key.todo', 'expand/collapse the todo panel')],
        ['Ctrl+C twice', tr('tui.key.quit', 'exit hncode')],
      ];
      const shortcuts = [];
      // The column count comes from the terminal; a non-terminal caller (the SDK, a test)
      // has none, and falls back to the single-column form rather than guessing.
      const termCols = Number(process.stdout && process.stdout.columns) || 0;
      const cell = (e) => `  ${e[0].padEnd(14)} ${e[1]}`;
      if (termCols >= 110) {
        const half = Math.max(40, Math.floor((termCols - 4) / 2));
        const split = Math.ceil(shortcutEntries.length / 2);
        for (let i = 0; i < split; i++) {
          const l = cell(shortcutEntries[i]);
          const r = shortcutEntries[i + split] ? cell(shortcutEntries[i + split]) : '';
          shortcuts.push(r ? fitAnsi(l, half) + r : l);
        }
      } else {
        for (const e of shortcutEntries) shortcuts.push(cell(e));
      }
      h.openPanel(title, [
        ...panel,
        tr('tui.help.skills', 'Skills'),
        // A fixed command column keeps the descriptions aligned even though one command
        // is much longer than the rest; hand-spaced strings drifted as commands changed.
        `  ${`/${SKILL_PREFIX}<name>`.padEnd(38)} ${tr('tui.help.skillRun', 'run an installed skill (Tab completes the name)')}`,
        `  ${'/import-skill <file.md | owner/repo>'.padEnd(38)} ${tr('tui.help.skillImport', 'add a skill from a file, or install a repository of them')}`,
        `  ${'/skills'.padEnd(38)} ${tr('tui.help.skillOpen', 'open the skill manager (Tab switches tabs)')}`,
        `  ${'/skills install <name>'.padEnd(38)} ${tr('tui.help.skillInstall', 'download one from the repo, without the panel')}`,
        `  ${'/skills remove <name>'.padEnd(38)} ${tr('tui.help.skillRemove', 'delete the local copy')}`,
        `  ${'/plugins'.padEnd(38)} ${tr('tui.help.pluginOpen', 'open the plugin manager')}`,
        `  ${'/plugins install <name>'.padEnd(38)} ${tr('tui.help.pluginInstall', 'download one from the repo')}`,
        '',
        tr('tui.help.shortcuts', 'Shortcuts'),
        ...shortcuts,
      ]);
      return;
    }

    case 'status': {
      const lines = [
        `hncode v${VERSION}`,
        `Model:       ${cfg.model || 'not set'}${state.effort && state.effort !== 'off' ? ` (thinking ${state.effort})` : ''}`,
        `Provider:    ${cfg.provider || 'not set'}${cfg.protocol ? ` (${cfg.protocol})` : ''}`,
        `Endpoint:    ${cfg.endpoint || 'not set'}`,
        `API key:     ${cfg.apiKey ? 'set' : 'NOT SET'}`,
        `Directory:   ${state.cwd}`,
        `Permissions: ${PERMISSION_LABEL[state.mode]}`,
        `Plan mode:   ${state.plan ? 'on' : 'off'}`,
        `Session:     ${session.id}`,
      ];
      if (session.title) lines.push(`Title:       ${session.title}`);
      if (state.objective) lines.push(`Goal:        ${state.objective}${state.goalPaused ? ' (paused)' : ''}`);
      lines.push(`Context:     ${state.ctxPercent}% (${fmtTokens(state.ctxTokens)}/${fmtTokens(state.ctxMax)})`);
      sayPanel(lines.join('\n'));
      return;
    }
    case 'usage': {
      const msgs = session.messages || [];
// THE SAME ESTIMATOR AS THE GAUGE. This was `JSON.stringify(msgs).length / 3.5`: a third formula,
      const approx = estimateMessagesTokens(msgs, cfg) + (cfg.toolDefTokens || 0);
      const g = C.gray, w = C.white, b = C.bold;
      const u = state.usage || {};
      const lines = [
        w + b + uiText('Session usage') + C.reset,
        '  ' + g + uiText('messages') + '      ' + C.reset + w + msgs.length + C.reset,
      ];
// Provider-reported totals when there are any: they are what the model
      if (u.calls) {
        const cr = u.input ? Math.round((u.cached || 0) / u.input * 100) : 0;
        lines.push('  ' + g + uiText('requests') + '      ' + C.reset + w + fmtCount(u.calls) + C.reset);
        lines.push('  ' + g + uiText('input tokens') + '  ' + C.reset + w + fmtCount(u.input || 0) + C.reset
          + (u.cached ? g + `  (${cr}% cached)` + C.reset : ''));
        lines.push('  ' + g + uiText('output tokens') + ' ' + C.reset + w + fmtCount(u.output || 0) + C.reset);
        if (u.reasoning) {
          lines.push('  ' + g + uiText('reasoning') + '     ' + C.reset + w + fmtCount(u.reasoning) + C.reset
            + g + '  included in output' + C.reset);
        }
        lines.push('  ' + g + uiText('total tokens') + '  ' + C.reset + w + fmtCount((u.input || 0) + (u.output || 0)) + C.reset);
        lines.push('  ' + g + uiText('est. cost') + '     ' + C.reset + formatCost(usageCost(u, modelCost(cfg))) + C.reset);
      } else {
        lines.push('  ' + g + uiText('approx tokens') + ' ' + C.reset + w + fmtCount(approx) + C.reset);
        lines.push('  ' + g + uiText('token totals') + '  ' + C.reset + C.gray
          + 'not reported by this endpoint yet' + C.reset);
      }
      lines.push('');
      lines.push(w + b + uiText('Context window') + C.reset);
      lines.push('  ' + g + uiText('used') + '          ' + C.reset + w + `${state.ctxPercent}% `
        + g + `(${fmtTokens(state.ctxTokens)} / ${fmtTokens(state.ctxMax)})` + C.reset);

// WHAT THE REQUEST IS MADE OF, itemised.
      {
        const sysTokens = msgs.filter((m) => m && m.role === 'system')
          .reduce((n, m) => n + messageTokens(m, cfg), 0);
        const convTokens = msgs.filter((m) => m && m.role !== 'system')
          .reduce((n, m) => n + messageTokens(m, cfg), 0);
        const toolTokens = cfg.toolDefTokens || 0;
        const rows = [
          [uiText('system prompt'), sysTokens],
          [uiText('conversation'), convTokens],
          [uiText('tool schemas'), toolTokens],
        ].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
        if (rows.length) {
          lines.push('');
          lines.push(w + b + uiText('Where it goes') + C.reset);
          for (const [label, v] of rows) {
            const share = state.ctxTokens ? Math.round((v / state.ctxTokens) * 100) : 0;
            lines.push('  ' + g + label.padEnd(14) + C.reset + w + fmtTokens(v).padStart(8) + C.reset
              + g + `  ${share}%` + C.reset);
          }
        }
      }
      // Trend of the request size across this session's steps: rises as history
      // accumulates and drops when a compaction trims it.
      const hist = Array.isArray(state.tokenHistory) ? state.tokenHistory : [];
      if (hist.length >= 2) {
        const chart = sparkChart(hist, 50, 6);
        if (chart.length) {
          const hi = Math.max(...hist);
          const lo = Math.min(...hist);
          lines.push('');
          lines.push(w + b + `Context over ${hist.length} steps` + C.reset
            + g + `  ${fmtTokens(lo)} → ${fmtTokens(hi)}` + C.reset);
          for (const row of chart) lines.push(g + '  ' + row + C.reset);
          lines.push(g + '  ' + '─'.repeat(Math.min(50, hist.length))
            + '  now: ' + fmtTokens(state.ctxTokens) + C.reset);
        }
      }
      sayRich(lines.join('\n'));
      return;
    }
    case 'stats': {
// WHAT THE SESSION HAS DONE, not what it has cost.
      const msgs = session.messages || [];
      const g = C.gray, w = C.white, b = C.bold;

      // USER PROMPTS, by the same test `/undo` uses: the harness injects `role: 'user'` notes that are not prompts.
      const prompts = msgs.filter((m) => isRealUserPrompt(m)).length;
      const assistants = msgs.filter((m) => m && m.role === 'assistant').length;

// TOOL CALLS BY NAME. Only file tools count towards "files touched": a Read path is not a file the session
      const byTool = new Map();
      const files = new Set();
      for (const m of msgs) {
        if (!m || !Array.isArray(m.toolCalls)) continue;
        for (const tc of m.toolCalls) {
          const name = tc && tc.name ? String(tc.name) : '(unknown)';
          byTool.set(name, (byTool.get(name) || 0) + 1);
          if (['Edit', 'Write', 'NotebookEdit'].includes(name)) {
            const p = tc && tc.args && (tc.args.path || tc.args.file_path || tc.args.notebook_path);
            if (typeof p === 'string' && p) files.add(p);
          }
        }
      }
      const toolTotal = [...byTool.values()].reduce((a, n) => a + n, 0);

      const lines = [w + b + 'Session summary' + C.reset];
      const row = (label, value, note) => {
        lines.push('  ' + g + label.padEnd(15) + C.reset + w + value + C.reset
          + (note ? g + '  ' + note + C.reset : ''));
      };
      row('title', String(session.title || '(untitled)'));
      row('started', session.createdAt ? new Date(session.createdAt).toLocaleString() : '(unknown)');
      row('prompts', fmtCount(prompts), `${fmtCount(assistants)} assistant repl${assistants === 1 ? 'y' : 'ies'}`);
      row('turns', fmtCount(state.rounds || 0), `${fmtCount(state.steps || 0)} step(s)`);
      row('tool calls', fmtCount(toolTotal), `${byTool.size} distinct tool(s)`);
      if (state.lastTurnMs) row('last turn', `${(state.lastTurnMs / 1000).toFixed(1)}s`);

      if (byTool.size) {
        lines.push('');
        lines.push(w + b + uiText('Tools used') + C.reset);
        // MOST-USED FIRST: a list in call order is a history of the session, which the transcript already is.
        for (const [name, n] of [...byTool.entries()].sort((a, c) => c[1] - a[1])) {
          row(name, fmtCount(n));
        }
      }

      if (files.size) {
        lines.push('');
        lines.push(w + b + uiText('Files touched') + C.reset + g + `  (${files.size})` + C.reset);
        // SORTED, because the set is built from calls that can repeat a path; the count is what matters, not order.
        for (const f of [...files].sort()) lines.push('  ' + w + f + C.reset);
      }

      const u = state.usage || {};
      if (u.calls) {
        lines.push('');
        lines.push(w + b + 'Spend' + C.reset);
        row(uiText('requests'), fmtCount(u.calls));
        row('tokens', fmtCount((u.input || 0) + (u.output || 0)),
          `${fmtCount(u.input || 0)} in · ${fmtCount(u.output || 0)} out`);
        row(uiText('est. cost'), formatCost(usageCost(u, modelCost(cfg))));
      }
      sayRich(lines.join('\n'));
      return;
    }

    case 'cost': {
// What this session has spent, at the CURRENT model's rates. The token totals
      const asked = normalizeCurrency(raw);
      if (raw && !asked) {
        appErr(`Unknown currency: ${raw} (expected ${SUPPORTED_CURRENCIES.join(' / ')})`);
        return;
      }
      const current = costCurrency(cfg);
      if (asked && asked !== current) {
        try { setConfigString('cost_currency', asked); }
        catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
        cfg.raw.cost_currency = asked;
      }
      const wantCurrency = asked || current;
// The row needs the rate SYNCHRONOUSLY, so warm the module's rate cache before
      let fx = syncRate(wantCurrency, { override: cfgCnyPerUsd(cfg) });
      if (!fx && wantCurrency !== 'USD') {
        fx = await usdRate(wantCurrency, { override: cfgCnyPerUsd(cfg) });
      }
      refreshCost(state, cfg);
      const switched = asked && asked !== current;

      const u = state.usage || {};
      const usdCost = usageCost(u, modelCost(cfg));
      const cost = modelCost(cfg);
      const g = C.gray, w = C.white, b = C.bold;
      const lines = [w + b + `Cost — ${state.modelLabel || cfg.model || '(no model)'}` + C.reset, ''];
      if (switched) {
        lines.push('  ' + g + `Currency → ${wantCurrency} (saved to config.toml)` + C.reset);
        lines.push('');
      }
      if (!u.calls) {
        lines.push('  ' + g + 'No token usage reported yet. Send a message — or the' + C.reset);
        lines.push('  ' + g + 'endpoint may not support streaming usage.' + C.reset);
        sayRich(lines.join('\n'));
        return;
      }
      lines.push('  ' + g + uiText('requests') + '      ' + C.reset + w + fmtCount(u.calls) + C.reset);
      lines.push('  ' + g + 'input  tokens ' + C.reset + w + fmtCount(u.input || 0) + C.reset);
      lines.push('  ' + g + uiText('output tokens') + ' ' + C.reset + w + fmtCount(u.output || 0) + C.reset);
      if (u.cached) lines.push('  ' + g + 'cache reads   ' + C.reset + w + fmtCount(u.cached) + C.reset);
      if (u.cacheWrite) lines.push('  ' + g + 'cache writes  ' + C.reset + w + fmtCount(u.cacheWrite) + C.reset);
      lines.push('');
      if (!cost) {
// A made-up $0.00 reads as "this was free", which is a lie in the one
        lines.push('  ' + C.red + uiText('No pricing for this model.') + C.reset);
        lines.push('  ' + g + 'A provider not added from the models.dev catalog has no' + C.reset);
        lines.push('  ' + g + 'price to read. Add one to config.toml:' + C.reset);
        lines.push('');
        lines.push('  ' + g + `[models.${JSON.stringify(cfg.model)}]` + C.reset);
        lines.push('  ' + g + 'cost_input = 0.15      # USD per 1M input tokens' + C.reset);
        lines.push('  ' + g + 'cost_output = 0.6      # USD per 1M output tokens' + C.reset);
        lines.push('  ' + g + 'cost_cache_read = 0.003' + C.reset);
        sayRich(lines.join('\n'));
        return;
      }
      const per = (v) => (v === undefined ? '—' : `$${v}`);
      lines.push('  ' + g + 'per 1M tokens ' + C.reset + w
        + `in ${per(cost.input)} · out ${per(cost.output)} · cache-read ${per(cost.cacheRead)}` + C.reset);
      if (wantCurrency === 'USD') {
        lines.push('  ' + w + b + 'estimated total ' + C.reset + formatCost(usdCost));
        lines.push('  ' + g + 'Switch with /cost cny for ￥ at the current rate.' + C.reset);
      } else if (!fx) {
        // Converting at a guessed 7.0 would be wrong in a way the user cannot see,
        // so show the true USD figure and say what is missing.
        lines.push('  ' + w + b + 'estimated total ' + C.reset + formatCost(usdCost));
        lines.push('  ' + C.red + `No ${wantCurrency} rate available (offline?).` + C.reset);
        lines.push('  ' + g + 'Set cny_per_usd in config.toml, or HNCODE_CNY_PER_USD.' + C.reset);
      } else {
        const local = convert(usdCost, wantCurrency, fx.rate);
        lines.push('  ' + w + b + 'estimated total ' + C.reset
          + formatCost(local, wantCurrency) + g + `  (${formatCost(usdCost)} @ ${fx.rate})` + C.reset);
        lines.push('  ' + g + `rate ${fx.rate} ${wantCurrency}/USD — ${fx.source}` + C.reset);
        lines.push('  ' + g + uiText('Switch back with /cost usd.') + C.reset);
      }
      sayRich(lines.join('\n'));
      return;
    }
    case 'raw': {
      // Verbatim rendering of assistant replies. Not persisted on purpose: it is a
      // debug view, and a session restored tomorrow should render normally.
      const a = raw.toLowerCase();
      let want;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      else if (a === '') want = !state.rawMode;
      else { appErr(uiText('Usage: /raw [on|off]')); return; }
      state.rawMode = want;
// The layout cache keys on rawMode (see metricsSignature), so invalidating the
      state._metrics = null;
      app(want
        ? uiText('Raw mode: ON — replies shown exactly as the model sent them.')
        : 'Raw mode: OFF — Markdown rendering restored.');
      return;
    }
    case 'reduced-motion': {
// Replaces every animation (spinner rotation, sweeps, pulse) with a dot that
      const a = raw.toLowerCase();
      let want;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      else if (a === '') want = !state.reducedMotion;
      else { appErr(uiText('Usage: /reduced-motion [on|off]')); return; }
      state.reducedMotion = want;
      try { setConfigString('reduced_motion', want ? 'true' : 'false'); } catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
      app(want
        ? uiText('Reduced motion: ON — animation is replaced by a slow-breathing dot.')
        : 'Reduced motion: OFF — animation restored.');
      return;
    }
    case 'shimmer-edge': {
// The sweep's band shape. Purely a matter of taste; persisted next to the other
      const a = raw.trim().toLowerCase();
      if (!a || a === 'show') {
        app(`Shimmer edge: ${state.shimmerEdge}. /shimmer-edge cosine | linear`);
        return;
      }
      if (a !== 'cosine' && a !== 'linear') { appErr(uiText('Usage: /shimmer-edge cosine|linear')); return; }
      state.shimmerEdge = a;
      try { setConfigString('shimmer_edge', a); } catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
      app(`Shimmer edge: ${a}.`);
      return;
    }
    case 'output-style': {
// Output styles, loaded from FILES (see output-styles.js). The style is
      const arg = raw.trim();
      const lower = arg.toLowerCase();
      if (lower === 'off' || lower === 'none' || lower === 'clear') {
        state.outputStyle = null;
        cfg.outputStyle = null;
        try { setConfigString('output_style', ''); } catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
        app(uiText('Output style cleared.'));
        return;
      }
      if (lower === 'edit') {
        const file = state.outputStyle && state.outputStyle.file;
        if (!file) { appErr(uiText('No style selected. Pick one with /output-style, or create one with /output-style new <name>.')); return; }
        openEditor({
          title: `Output style — ${file}`,
          text: (() => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } })(),
          caretRow: 0, caretCol: 0,
          onSave: (value) => {
            try { fs.writeFileSync(file, String(value)); }
            catch (e) { appErr(uiText('Could not write ') + file + ': ' + e.message); return; }
            // Re-read so an edit takes effect on the NEXT request.
            const again = findStyle(state.outputStyle.name, state.cwd);
            state.outputStyle = again;
            app(`Style saved: ${again ? again.name : file}`);
          },
        });
        return;
      }
      if (lower.startsWith('new')) {
        const name = arg.slice(3).trim();
        const dir = styleDirs(state.cwd)[0];
        const { file, created } = writeStyleTemplate(dir, name || 'my-style');
        app(created ? `Created ${file} — /output-style edit to fill it in.` : `Already exists: ${file}`);
        openEditor({
          title: `New output style — ${file}`,
          text: (() => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } })(),
          caretRow: 3, caretCol: 0,
          onSave: (value) => {
            try { fs.writeFileSync(file, String(value)); } catch (e) { appErr(uiText('Could not write: ') + e.message); return; }
            const s = findStyle(nameFromFile(file), state.cwd);
            if (s) { state.outputStyle = s; cfg.outputStyle = s.name; app(`Output style → ${s.name}`); }
            else app(`Saved ${file} (no body yet, so it is not selectable).`);
          },
        });
        return;
      }
      // A name selects it; a bare `/output-style` lists what is available.
      const styles = listStyles(state.cwd);
      if (!arg) {
        if (!styles.length) {
          h.openPanel('Output styles', [
            'No styles found.',
            '',
            `Directory: ${styleDirs(state.cwd)[0]}`,
            'Create one with: /output-style new <name>',
            '',
            'A style is a Markdown file. The first line may be a name, and the',
            'body is the instruction added to every request.',
          ]);
          return;
        }
        openPicker({
          title: 'Output styles',
          items: [
            { label: 'None', sub: 'use the default formatting rules', action: 'none' },
            ...styles.map((s) => ({
              label: s.name,
              sub: s.description || path.basename(s.file),
              current: !!(state.outputStyle && state.outputStyle.name === s.name),
              style: s,
            })),
          ],
          searchable: true,
          onPick: (it) => {
            if (it.action === 'none') {
              state.outputStyle = null; cfg.outputStyle = null;
              try { setConfigString('output_style', ''); } catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
              app(uiText('Output style cleared.'));
              return true;
            }
            state.outputStyle = it.style;
            cfg.outputStyle = it.style.name;
            try { setConfigString('output_style', it.style.name); } catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
            app(`Output style → ${it.style.name}`);
            return true;
          },
        });
        return;
      }
      const found = findStyle(arg, state.cwd);
      if (!found) { appErr(`No style matching "${arg}". /output-style to list them.`); return; }
      state.outputStyle = found;
      cfg.outputStyle = found.name;
      try { setConfigString('output_style', found.name); } catch (e) { appErr(`Could not save this setting: ${e.message} — it applies to this session only.`); }
      app(`Output style → ${found.name}`);
      return;
    }
    case 'experiments': {
// Feature flags (see experiments.js). Bare `/experiments` lists them with
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const stateNow = experimentState(cfg);
      if (!parts.length) {
        const rows = describeExperiments(stateNow);
        const lines = [
          'Unfinished features. Off unless enabled here or in config.toml.',
          '',
          ...rows.map((r) => `  ${r.on ? '[on] ' : '[off]'} ${r.name.padEnd(22)} ${r.desc}`),
          '',
          'Toggle:  /experiments <name> on|off',
          'Env:     HNCODE_EXPERIMENTS=name1,name2 turns them on for one run',
          `Config:  [experiments] in ${hncodeConfigFile()}`,
        ];
        h.openPanel('Experiments', lines);
        const on = rows.filter((r) => r.on);
        if (on.length) app(`${on.length} experiment(s) on: ${on.map((r) => r.name).join(', ')}`);
        return;
      }
      const name = parts[0];
      if (!isExperiment(name)) {
        appErr(`Unknown experiment: ${name}. /experiments lists them.`);
        return;
      }
      let want;
      if (parts[1] === 'on') want = true;
      else if (parts[1] === 'off') want = false;
      else if (!parts[1]) want = !stateNow[name];
      else { appErr(uiText('Usage: /experiments <name> [on|off]')); return; }
      const merged = mergeExperiments(cfg.raw.experiments, { [name]: want });
      try {
        setConfigString('experiments', JSON.stringify(merged));
      } catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
      cfg.raw.experiments = merged;
      app(`${uiText('Experiment')} ${name}: ${want ? uiText('ON') : uiText('OFF')}`);
// A flag can only affect code that reads it, and most of them are read when a
      app(uiText('Takes effect on the next request.'));
      return;
    }
    case 'btw':
    case 'aside': {
// A side question, shown in a BOX DOCKED ABOVE THE COMPOSER: kimi's placement.
      const question = raw.trim();

      if (!question) {
        // Bare `/btw`: open the box (asking nothing yet) or explain it.
        if (state.btwPanel) { app(uiText('The side-thread box is already open — type a question, or press Esc to close it.')); return; }
        state.btwPanel = { turns: [], model: '', reasoning: false };
        state.btwScroll = 0;
        app(uiText('Side thread box open — type a question and press Enter. Esc closes it.'));
        renderFrame();
        return;
      }
      if (question.toLowerCase() === 'clear') {
        state.sideThread = null;
        state.btwPanel = null;
        state.btwScroll = 0;
        app(uiText('Side thread closed.'));
        renderFrame();
        return;
      }

      if (!state.sideThread) {
        const modelCfg = secondaryModelCfg(cfg);
        state.sideThread = new SideThread({
        basePrompt: ((cfg.systemPrompt && String(cfg.systemPrompt).trim()) || SYSTEM_PROMPT)
            + (needsThinkingTags(cfg) ? `\n\n${THINKING_TAGS_INSTRUCTION}` : ''),
          // The fork: the conversation as it stands NOW. A copy, so nothing the side
          // thread appends can reach the session.
          history: forkMessages(session),
          tools: SIDE_RO_TOOLS,
          model: modelCfg.model || cfg.model,
        });
      }
      if (!state.btwPanel) state.btwPanel = { turns: [], model: '', reasoning: false };
      await askSideQuestion(state, cfg, question, renderFrame);
      return;
    }
    case 'jump': {
      const what = String(raw || '').trim().toLowerCase();
      const metrics = state._metrics;
      if (!metrics || !metrics.rowStart || !state.chat.length) {
        app(uiText('Nothing to jump to yet.'));
        return;
      }
      const totalRows = metrics.total || 0;
// The viewport height is not on `state`, so a jump puts the target NEAR the middle using a nominal 20-row
      const VIEW = 20;
      const goToRow = (row) => {
        const fromEnd = Math.max(0, totalRows - row - Math.floor(VIEW / 2));
        state.scroll = Math.min(Math.max(0, totalRows - VIEW), fromEnd);
        dropScrollPin(state);
      };
      const lastIndex = (pred) => {
        for (let i = state.chat.length - 1; i >= 0; i--) if (pred(state.chat[i])) return i;
        return -1;
      };
      // A row past the end would scroll nowhere useful, so the row is clamped to what exists.
      const rowOf = (i) => Math.min(metrics.rowStart[i] == null ? 0 : metrics.rowStart[i], (metrics.total || 1) - 1);
      if (what === 'top' || what === 'start') {
        state.scroll = Math.max(0, Math.max(0, totalRows - 20));
        dropScrollPin(state);
        renderFrame();
        app(uiText('Jumped to the top of the session.'));
        return;
      }
      if (what === 'error' || what === 'fail' || what === 'failure') {
        const i = lastIndex((m) => m && (m.failed === true || (m.role === 'tool_result' && /^\s*\[?error/i.test(String(m.text || '')))));
        if (i < 0) { app(uiText('No failure in this session.')); return; }
        goToRow(rowOf(i));
        renderFrame();
        app(uiText('Jumped to the last failure.'));
        return;
      }
      if (what === 'reply' || what === 'answer' || what === 'last') {
        const i = lastIndex((m) => m && m.role === 'assistant' && String(m.text || '').trim());
        if (i < 0) { app(uiText('No reply to jump to.')); return; }
        goToRow(rowOf(i));
        renderFrame();
        app(uiText('Jumped to the last reply.'));
        return;
      }
      app(uiText('Use /jump top, /jump error, or /jump reply.'));
      return;
    }

    case 'recap': {
      // Where the session got to. Read-only: it changes nothing, unlike /compact.
      const stats = digestStats(session.messages);
// A recap is ABOUT the conversation, so it gets the real history rather than a
      const history = forkMessages(session, { limit: 80 });
      if (!history.length) {
        app(uiText('Nothing to recap yet — this session has no conversation.'));
        return;
      }
      const modelCfg = secondaryModelCfg(cfg);
      const llm = new LLM({ ...modelCfg, maxOutputTokens: Math.max(512, modelCfg.maxOutputTokens || 0) });
      notice(`Recapping (${modelCfg.model || cfg.model})…`, 'info');
      try {
        const text = await llm.requestText(recapMessages(history), { noTools: true, noReasoning: true });
        if (text === null) { appErr(uiText('The recap request failed.')); return; }
        if (!text.trim()) { appErr(uiText('The recap came back empty.')); return; }
        h.openPanel('Recap', [
          `${stats.users} prompt(s), ${stats.assistants} repl(y|ies), ${stats.total} entries`,
          '',
          ...text.trim().split('\n'),
          '',
          '/replay walks the same session step by step.',
        ]);
      } catch (e) {
        appErr(`Recap failed: ${e.message}`);
      }
      return;
    }
    case 'secondary-model': {
// The model for side work. Stored by NAME in config.toml; empty means "use the
      const arg = raw.trim();
      if (!arg) {
        const models = Object.keys((cfg.raw && cfg.raw.models) || {});
        h.openPicker({
          title: 'Secondary model (side questions, recaps)',
          items: [
            { label: '(same as this session)', sub: cfg.model || '(none)', action: 'off' },
            ...models.map((m) => ({ label: m, current: cfg.secondaryModel === m, action: 'set', model: m })),
          ],
          searchable: true,
          onPick: (it) => {
            const value = it.action === 'off' ? '' : it.model;
            try { setConfigString('secondary_model', value); }
            catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return true; }
            cfg.secondaryModel = value;
            cfg.raw.secondary_model = value;
            app(value ? `Secondary model → ${value}` : 'Secondary model cleared — side work uses this session\'s model.');
            return true;
          },
        });
        return;
      }
      if (arg.toLowerCase() === 'off' || arg.toLowerCase() === 'none') {
        try { setConfigString('secondary_model', ''); } catch (e) { appErr(e.message); return; }
        cfg.secondaryModel = '';
        cfg.raw.secondary_model = '';
        app(uiText('Secondary model cleared.'));
        return;
      }
      // Accept a partial name, like /model does, so the user does not have to type the
      // whole provider-prefixed key.
      const keys = Object.keys((cfg.raw && cfg.raw.models) || {});
      const hit = keys.find((k) => k === arg)
        || keys.find((k) => k.toLowerCase() === arg.toLowerCase())
        || keys.find((k) => k.toLowerCase().includes(arg.toLowerCase()));
      if (!hit) { appErr(`No model matching "${arg}". /secondary-model lists them.`); return; }
      try { setConfigString('secondary_model', hit); } catch (e) { appErr(e.message); return; }
      cfg.secondaryModel = hit;
      cfg.raw.secondary_model = hit;
      app(`Secondary model → ${hit}`);
      return;
    }
    case 'replay':
    case 'rollout': {
      // Step through the session. A read-only VIEW: nothing is resumed or re-sent.
      const steps = buildSteps(session.messages);
      if (!steps.length) { app(uiText('This session has nothing to replay.')); return; }
      const arg = raw.trim().toLowerCase();
      const pos = (() => {
        const cur = Number.isFinite(state.replayStep) ? state.replayStep : steps.length - 1;
        if (arg === 'first') return 0;
        if (arg === 'last' || arg === '') return steps.length - 1;
        if (arg === 'next' || arg === 'n') return Math.min(steps.length - 1, cur + 1);
        if (arg === 'prev' || arg === 'p') return Math.max(0, cur - 1);
        const n = Number(arg);
        // A 1-based step number, because the frame shows `step 3/12`.
        return Number.isInteger(n) && n >= 1 ? Math.min(steps.length - 1, n - 1) : steps.length - 1;
      })();
      state.replayStep = pos;
      const summary = replaySummary(steps);
      h.openPanel('Replay', [
        ...renderStep(steps, pos, { width: 78 }),
        '',
        `${summary.total} step(s): ${Object.entries(summary.counts).map(([k, v]) => `${v} ${k}`).join(', ')}`,
        'Next: /replay next · prev: /replay prev · jump: /replay <n>',
      ]);
      return;
    }
    case 'schedule': {
      // Recurring prompts. `list` shows them; `run <id>` fires one now for testing
      // (which is the only way to check a schedule without waiting for the clock).
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (sub === 'run') {
        const id = parts[1];
        const rows = listSchedules(cfg.schedule);
        const entry = rows.find((e) => e.id === id);
        if (!entry) { appErr(`No schedule "${id || ''}". /schedule lists them.`); return; }
        if (!entry.valid) { appErr(`Schedule "${id}" is invalid: ${entry.error}`); return; }
        app(`Running schedule "${id}" now.`);
        sendPrompt(entry.prompt, { fromSchedule: id });
        return;
      }
      if (sub && sub !== 'list') { appErr(uiText('Usage: /schedule [list | run <id>]')); return; }
      const rows = listSchedules(cfg.schedule);
      const bad = rows.filter((e) => !e.valid);
      h.openPanel('Schedules', [
        'Prompts queued on this session while it is open.',
        '',
        describeSchedules(cfg.schedule),
        '',
        `Config file: ${hncodeConfigFile()}`,
        'A schedule fires ONCE per due minute; a session closed over the due time',
        'does not fire a catch-up burst when it starts again.',
        '',
        'Field order: minute hour day-of-month month day-of-week',
        'When BOTH day fields are set, cron fires on EITHER (that is the standard rule).',
      ]);
      if (bad.length) appErr(`${bad.length} schedule(s) are invalid — see /schedule.`);
      return;
    }
    case 'teleport': {
      // Export or import a session, rewriting the workspace path if it moved.
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (sub === 'import') {
        const file = parts.slice(1).join(' ');
        if (!file) { appErr(uiText('Usage: /teleport import <file>')); return; }
        let text = '';
        try { text = fs.readFileSync(file, 'utf8'); }
        catch (e) { appErr(`Could not read ${file}: ${e.message}`); return; }
        let pack;
        try { pack = parseTeleport(text); }
        catch (e) { appErr(`Not a usable teleport: ${e.message}`); return; }
        const { session: imported, warnings } = unpackInto(pack, {
          workspace: state.workspace || cfg.workspace,
          newId: () => sess.newId(),
        });
        for (const w of warnings) app(`Note: ${w}`);
        imported.id = imported.id || sess.newId();
        try { sess.saveSession(imported); } catch (e) { appErr(`Could not save: ${e.message}`); return; }
        app(`Imported "${imported.title || 'untitled'}" as ${imported.id} — resume it with /sessions.`);
        return;
      }
      if (sub && sub !== 'export') { appErr(uiText('Usage: /teleport [export [path] | import <file>]')); return; }
      const pack = packSession(session, {
        from: state.workspace || cfg.workspace,
        to: state.workspace || cfg.workspace,
      });
      const dir = path.join(path.dirname(hncodeConfigFile()), 'teleport');
      const out = parts.slice(1).join(' ') || path.join(dir, teleportFileName(session));
      try {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, serializeTeleport(pack), 'utf8');
      } catch (e) { appErr(`Could not write ${out}: ${e.message}`); return; }
      h.openPanel('Teleport exported', [
        out,
        '',
        describeTeleport(pack),
        '',
        uiText('What travels: the conversation, with paths rewritten.'),
        uiText('What does not: background jobs, token totals, and session approvals —'),
        'those describe THIS machine and would be wrong on another.',
        '',
        uiText('Move it with scp/ssh, then on the other side:'),
        `  /teleport import ${path.basename(out)}`,
      ]);
      return;
    }
    case 'context': {
// Break the context window down by what actually occupies it, so the user
      const { byRole, countByRole, toolDefTokens, toolCount } = contextBreakdown(session, cfg);
      const total = byRole.system + byRole.user + byRole.assistant + byRole.tool + byRole.other + toolDefTokens;
      const max = state.ctxMax || cfg.maxContextTokens || 1;
      const pct = (n) => `${(n / max * 100).toFixed(1)}%`;      // A simple bar so the biggest consumer is obvious at a glance.
      const bar = (n) => {
        const width = 24;
        const filled = Math.max(0, Math.min(width, Math.round(n / Math.max(1, total) * width)));
        return '█'.repeat(filled) + '░'.repeat(width - filled);
      };
      const rows = [
        ['system prompt', byRole.system, countByRole.system],
        ['tool definitions', toolDefTokens, toolCount],
        ['user messages', byRole.user, countByRole.user],
        ['assistant', byRole.assistant, countByRole.assistant],
        ['tool results', byRole.tool, countByRole.tool],
      ];
      if (byRole.other) rows.push(['other', byRole.other, countByRole.other]);
      rows.sort((a, b) => b[1] - a[1]);
      const g = C.gray, w = C.white, b = C.bold;
      const lines = [
        w + b + `Context breakdown` + C.reset
          + g + `  (${fmtTokens(total)} / ${fmtTokens(max)}  ${pct(total)})` + C.reset,
        '',
      ];
      for (const [name, tok, cnt] of rows) {
        if (!tok) continue;
        lines.push(
          '  ' + g + bar(tok) + C.reset
          + w + `  ${fmtTokens(tok).padStart(7)}` + C.reset
          + g + `  ${pct(tok).padStart(6)}  ` + C.reset
          + w + name + C.reset
          + (cnt ? g + ` (${cnt})` + C.reset : ''),
        );
      }
      // Advice, only when there is something worth saying.
      const tips = [];
      if (byRole.tool > total * 0.4) tips.push(uiText('Tool results dominate — /compact or a narrower search would free the most.'));
      if (byRole.system > total * 0.3) tips.push(uiText('The system prompt is large — trim AGENTS.md / personal prompt.'));
      if (total / max > 0.8) tips.push(uiText('Over 80% — auto-compaction is close. /compact now to keep control.'));
      if (tips.length) lines.push('', ...tips.map((t) => g + '  ' + t + C.reset));
      sayRich(lines.join('\n'));
      return;
    }
    case 'find':
    case 'find-in-chat': {
      openTranscriptFind(state, raw || '');
      h.render();
      return;
    }
    case 'search': {
      // Interactive project search: type to search, ripgrep via the Grep tool,
      // Enter inserts the hit as `path:line: text` into the composer.
      const picker = {
        title: 'Search project',
        hint: '↑↓ navigate · Enter insert · Esc cancel',
        items: [],
        sel: 0,
        searchable: true,
        _loading: false,
        onQueryChange: (q) => {
          const query = String(q || '').trim();
          const mine = ++searchSeq;
          if (!query) { picker.items = []; picker._loading = false; renderFrame(); return; }
          const tool = getTool('Grep');
          if (!tool) { picker.items = [{ label: 'Grep tool unavailable' }]; renderFrame(); return; }
          picker._loading = true;
          renderFrame();
          Promise.resolve(tool.execute({ pattern: query, path: '.' }, { cwd: state.cwd, workspace: state.workspace, signal: { aborted: false } }))
            .then((out) => {
              if (mine !== searchSeq) return;   // a newer query superseded this one
              picker._loading = false;
              const text = typeof out === 'string' ? out : '';
              const rows = text.split('\n').filter((l) => l && !/^\[?error/i.test(l)).slice(0, 200);
              picker.items = rows.map((line) => {
                // Path may contain a drive colon on Windows (`D:\a\b.js:12:code`),
                // so anchor on `:<digits>:` rather than the first colon.
                const m = /^(.*?):(\d+):(.*)$/.exec(line);
                if (m) return { label: `${m[1]}:${m[2]}`, sub: m[3].trim().slice(0, 100), hit: { path: m[1], line: Number(m[2]) } };
                return { label: line.slice(0, 120), sub: '', hit: null };
              });
              renderFrame();
            })
            .catch(() => { if (mine === searchSeq) { picker._loading = false; picker.items = []; renderFrame(); } });
        },
        onPick: (item) => {
          const insert = item && item.hit ? `${item.hit.path}:${item.hit.line}` : (item ? item.label : '');
          state.input = (state.input || '') + insert;
          state.caret = state.input.length;
          refreshMenu(state);
          return true;
        },
      };
      searchSeq += 1;
      state.picker = picker;
      state.pickerQuery = raw.trim();
      state.pickerCategory = null;
      if (state.pickerQuery) picker.onQueryChange(state.pickerQuery);
      renderFrame();
      return;
    }
    case 'auto-update': {
      // Toggle /auto-update. Persists to config.toml so it survives restarts.
      const a = raw.toLowerCase();
      let want;
      if (a === 'on') want = true;
      else if (a === 'off') want = false;
      else want = !cfg.autoUpdate;
      try { setConfigString('auto_update', want ? 'true' : 'false'); }
      catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
      cfg.autoUpdate = want;
      cfg.raw.auto_update = want;
      app(want
        ? uiText('Auto-update ON — checks npm at startup and every 30 min, installs in the background')
        : 'Auto-update OFF');
      return;
    }
    case 'auto-compact': {
// /auto-compact -> toggle on/off (persisted)
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      const valStr = parts.slice(1).join(' ').trim();
      const parseRatio = (s) => {
        const str = String(s || '').trim();
        if (!str) return null;
        const pct = str.endsWith('%');
        const n = parseFloat(str);
        if (!Number.isFinite(n)) return null;
        const v = pct ? n / 100 : (n > 1 ? n / 100 : n);   // "85" and "85%" both = 0.85
        if (!(v > 0 && v < 1)) return null;
        return v;
      };
      if (sub === 'threshold' || sub === 'keep') {
        const v = parseRatio(valStr);
        if (v === null) { appErr(`Usage: /auto-compact ${sub} <0-1 | n%>  (e.g. ${sub === 'threshold' ? '0.85 or 85%' : '0.2 or 20%'})`); return; }
        const key = sub === 'threshold' ? 'compact_threshold' : 'compact_keep_ratio';
        try { setConfigString(key, String(v)); }
        catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
        if (sub === 'threshold') { cfg.compactThreshold = v; cfg.raw.compact_threshold = v; }
        else { cfg.compactKeepRatio = v; cfg.raw.compact_keep_ratio = v; }
        app(sub === 'threshold'
          ? `Auto-compaction now fires at ${Math.round(v * 100)}% of the context window`
          : `Auto-compaction now keeps ~${Math.round(v * 100)}% of the current usage after trimming`);
        return;
      }
      // Toggle / set on/off. Persists to config.toml so it survives restarts.
      let want;
      if (sub === 'on') want = true;
      else if (sub === 'off') want = false;
      else want = cfg.autoCompact === false;   // flip from the current state
      try { setConfigString('auto_compact', want ? 'true' : 'false'); }
      catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
      cfg.autoCompact = want;
      cfg.raw.auto_compact = want;
      const pct = Math.round((cfg.compactThreshold == null ? 0.85 : cfg.compactThreshold) * 100);
      app(want
        ? `Auto-compaction ON — older history is summarized once a request reaches ${pct}% of the context window`
        : 'Auto-compaction OFF — history is no longer trimmed automatically (use /compact manually)');
      return;
    }
    case 'auto-trim': {
// /auto-trim -> toggle on/off (persisted)
      const parseRatioTrim = (s) => {
        const str = String(s || '').trim();
        if (!str) return null;
        const pct = str.endsWith('%');
        const n = parseFloat(str);
        if (!Number.isFinite(n)) return null;
        if (!pct && n >= 1 && !Number.isInteger(n)) return null;
        const v = pct ? n / 100 : (n >= 1 ? n / 100 : n);
        if (!(v > 0 && v < 1)) return null;
        return v;
      };
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      const valStr = parts.slice(1).join(' ').trim();
      if (sub === 'threshold' || sub === 'keep') {
        const v = parseRatioTrim(valStr);
        if (v === null) {
          appErr(`Usage: /auto-trim ${sub} <0-1 | n%>  (e.g. ${sub === 'threshold' ? '0.5 or 50%' : '0.3 or 30%'})`);
          return;
        }
        const key = sub === 'threshold' ? 'trim_threshold' : 'trim_keep_ratio';
        try { setConfigString(key, String(v)); }
        catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
        if (sub === 'threshold') { cfg.trimThreshold = v; cfg.raw.trim_threshold = v; }
        else { cfg.trimKeepRatio = v; cfg.raw.trim_keep_ratio = v; }
        app(sub === 'threshold'
          ? `Auto-trim now fires at ${Math.round(v * 100)}% of the context window`
// Both knobs are shares of the SAME thing: what the model is sent
          : `Auto-trim now keeps ~${Math.round(v * 100)}% of the tool-result text after trimming`);
        return;
      }
      let wantTrim;
      if (sub === 'on') wantTrim = true;
      else if (sub === 'off') wantTrim = false;
      else wantTrim = cfg.autoTrim === false;   // flip from the current state
      try { setConfigString('auto_trim', wantTrim ? 'true' : 'false'); }
      catch (e) { appErr(uiText('Could not write config.toml: ') + e.message); return; }
      cfg.autoTrim = wantTrim;
      cfg.raw.auto_trim = wantTrim;
      const thr = Math.round((cfg.trimThreshold == null ? 0.5 : cfg.trimThreshold) * 100);
      const keepPct = Math.round((cfg.trimKeepRatio == null ? 0.3 : cfg.trimKeepRatio) * 100);
      app(wantTrim
        ? `Auto-trim ON — old tool results are elided from the request once it reaches ${thr}% of the window, keeping ~${keepPct}% of them (use /trim to do it now)`
        : uiText('Auto-trim OFF — tool results are sent in full (use /trim to elide them once)'));
      return;
    }
    case 'trim': {
// Manual trim, the counterpart of /auto-trim. Runs the same pass on demand,
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      let keepRatio = Number.isFinite(cfg.trimKeepRatio) ? cfg.trimKeepRatio : 0.3;
// `[keep-ratio]`, not `[0.3]`: 0.3 is the DEFAULT, not the only accepted
      const USAGE = `Usage: /trim [keep-ratio]  (a fraction like 0.3, or a percent like 30%; default ${keepRatio})`;
      if (parts.length > 1) { appErr(USAGE); return; }
      if (parts.length === 1) {
        const spec = String(parts[0]).trim();
        const pct = spec.endsWith('%');
        const n = parseFloat(spec);
// Same convention as /auto-trim: a trailing `%` always means percent, and a
        if (Number.isFinite(n) && !pct && n >= 1 && !Number.isInteger(n)) { appErr(USAGE); return; }
        const v = Number.isFinite(n) ? (pct ? n / 100 : (n >= 1 ? n / 100 : n)) : NaN;
        if (!(v > 0 && v < 1)) { appErr(USAGE); return; }
        keepRatio = v;
      }
      const target = (state.agent && state.agent.messages) || (session && session.messages);
      if (!target || !target.length) { app(uiText('Nothing to trim.')); return; }
      const before = estimateMessagesTokens(target);
      const res = trimToolResults(target, { sessionId: session && session.id, keepRatio });
      if (!res || !res.elided) { app(uiText('Nothing to trim — no tool result is large enough to elide.')); return; }
// `trimToolResults` rewrote content IN PLACE, and the target may be the agent's
      if (state.agent && target === state.agent.messages && state.agent._ledger) state.agent._ledger.reset();
      const after = estimateMessagesTokens(target);
// Update the STATUS LINE, not just the transcript. The context gauge is fed
      h.noteCtxAfterShrink(after + (cfg.toolDefTokens || 0));
      state.ctxPercent = usagePercent(state.ctxTokens, state.ctxMax || cfg.maxContextTokens || 1);
      if (session) {
        try {
          session.tokenHistory = Array.isArray(session.tokenHistory) ? session.tokenHistory : [];
          if (session.tokenHistory[session.tokenHistory.length - 1] !== after) session.tokenHistory.push(after);
        } catch { /* history is best-effort */ }
      }
      app(`Trimmed ${res.elided} tool result(s): ~${fmtTokens(res.elidedBytes / 4)} tokens of output elided, keeping ~${Math.round(keepRatio * 100)}%.`);
      app(`Context now ~${fmtTokens(after)} (was ~${fmtTokens(before)}). The removed text is on disk — the model can Read it back.`);
      renderFrame();
      return;
    }
    case 'update': {
// Manual update check. The automatic background check is silent, so this is where a
      app(uiText('Checking for updates...'));
      // A previous install may have failed without anyone seeing it.
      const prev = upd.readUpdateStamp();
      if (prev && prev.status === 'error' && prev.error) {
        appErr(`A previous update to ${prev.version || 'a newer version'} failed: ${String(prev.error).split('\n').pop()}`);
        upd.clearUpdateStamp();
      }
      cfg.updateRunning = true;
      try {
        const r = await upd.checkAndUpdate();
        if (r.status === 'installing') app(r.message);
        else if (r.status === 'busy') app(r.message);
        else if (r.status === 'uptodate') app(r.message);
        else app(uiText('Update check: ') + (r.message || uiText('failed')));
      } catch (e) {
        appErr(uiText('Update check failed: ') + (e && e.message || e));
      } finally {
        cfg.updateRunning = false;
      }
      return;
    }
    case 'version': app(`hncode v${VERSION}`); return;

    case 'collab': {
// `/collab` starts sharing this live terminal session over TLS-PSK; `/collab off` stops it. The
      const arg = String(raw || '').trim();
      const sub = arg.toLowerCase();
      if (sub === 'off' || sub === 'stop') {
        const had = !!h.stopCollab && h.stopCollab();
        app(had ? uiText('Collaboration stopped.') : uiText('Not sharing.'));
        return;
      }
      if (sub.startsWith('join')) {
        appErr(uiText('Joining is not available in the terminal — use the desktop window to join a shared session.'));
        return;
      }
      if (!h.startCollab) { appErr(uiText('Collaboration is not available on this host.')); return; }
      const r = await h.startCollab({ port: Number(arg) > 0 ? Number(arg) : 0 });
      if (!r || r.error) { appErr(uiText('Could not start sharing: ') + ((r && r.error) || 'unknown error')); return; }
      sayPanel([
        uiText('Sharing this session'),
        '',
        `  port     ${r.port}`,
        `  token    ${r.token}`,
        `  host     ${r.host}`,
        ...(r.addresses || []).map((a) => `  address  ${a}`),
        ...(r.forward && r.forward.state === 'open'
          ? [`  public   ${r.forward.via}: ${r.forward.external || r.port}`]
          : []),
        '',
        uiText('Join from another hncode window with this port and token. /collab off stops sharing.'),
      ].join('\n'));
      return;
    }

    case 'mcp': {
      // Show REAL connection state (from startup) alongside the configured
      // servers, plus each server's discovered tools. `/mcp tools` lists them.
      const cfgMcp = loadMcpConfig(state.workspace || cfg.workspace);
      const conns = getLiveConnections();
      const lines = describeServers(cfgMcp, conns);
      if (cfgMcp.errors.length) lines.push('', uiText('Config problems:'), ...cfgMcp.errors.map((e) => `  ! ${e}`));
      const showTools = String(raw || '').toLowerCase() === 'tools';
      if (showTools) {
        const found = conns.filter((c) => c.ok).map((c) => `  ${c.name}: ${c.toolCount} tool(s)`);
        lines.push('', found.length ? uiText('Discovered tools:') : 'No servers connected — they connect at startup.');
        lines.push(...found);
      }
      h.openPanel('hncode — mcp', lines);
      return;
    }
    case 'doctor': {
// Diagnose the environment. Read-only: nothing here repairs or writes, so it is
      const cfgMcp = loadMcpConfig(state.workspace || cfg.workspace);
// Terminal size comes from the `stdout` PARAMETER, not from `dims()`. `dims` is a
      let termDims = { cols: 80, rows: 24 };
      try {
        const [c, r] = stdout.getWindowSize();
        termDims = { cols: c || 80, rows: r || 24 };
      } catch { /* not a TTY: the default stands */ }
      const args = {
        cfg,
        workspace: state.workspace || cfg.workspace || state.cwd,
        sessionsDir: sess.sessionsDir(),
        mcpServers: cfgMcp.servers,
        mcpConnections: getLiveConnections(),
        dims: termDims,
      };
      const flags = String(raw || '').trim().split(/\s+/).filter(Boolean);
      const showAll = flags.includes('--all') || flags.includes('-a');
// `--probe` makes a real request, so it is opt-in and announced: the user is about to
      const probe = flags.includes('--probe');
      if (probe) {
        args.probe = true;
        args.childProcess = cp;
        h.notice('Probing the provider with one real request…', 'info');
      }
// LOADED HERE, NOT AT STARTUP. The doctor reads git, disk, sessions, MCP and the terminal: several hundred
      import('./doctor.js')
        .then((m) => Promise.resolve(m.runDoctor(args))
          .then((results) => h.openPanel('hncode — doctor', m.formatDoctor(results, { showOk: showAll, version: VERSION }))))
        .catch((e) => appErr(`doctor failed: ${(e && e.message) || e}`));
      return;
    }
    case 'memory-profile': {
// Where this session's memory actually goes. A file size or a row count says nothing
      const verbose = /--verbose|-v\b/.test(String(raw || '').trim());
      const profile = profileMemory({ session, state, convRowFor: sess.convRowFor });
      h.openPanel('hncode — memory', renderMemoryProfile(profile, { verbose }));
      return;
    }
    case 'mcp-config': {
      const mcpFile = path.join(os.homedir(), '.hncode', 'mcp.json');
      const readDoc = () => {
        let doc = { mcpServers: {} };
        try { doc = JSON.parse(fs.readFileSync(mcpFile, 'utf8')); } catch { /* new/empty */ }
        doc.mcpServers = doc.mcpServers || {};
        return doc;
      };
      const writeDoc = (doc) => {
        fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
        fs.writeFileSync(mcpFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      };
      const [action, name, ...rest] = raw.split(/\s+/).filter(Boolean);

// Bare `/mcp-config` -> an interactive MANAGER, cline-style dialog, not a
      if (!action) {
        const doc = readDoc();
        const names = Object.keys(doc.mcpServers);
        const items = names.map((n) => {
          const s = doc.mcpServers[n] || {};
          return { label: n, sub: s.url ? s.url : `${s.command || ''} ${(s.args || []).join(' ')}`.trim(), _name: n };
        });
        items.push({ label: '＋ Add a server…', sub: 'register a new MCP server', _add: true });
        openPicker({
          title: `MCP servers (${names.length})`,
          items,
          searchable: true,
          hint: '↑↓ navigate · Enter manage · Esc close',
          onPick: (it) => {
            if (it && it._add) {
              openForm({
                title: 'Add MCP server',
                fields: [
                  { key: 'name', label: 'Name', value: '' },
                  { key: 'target', label: 'Command or URL', value: '' },
                  { key: 'args', label: 'Args (space-separated)', value: '' },
                ],
                type: null,
                hint: 'Tab next field · Enter save · Esc cancel',
                onSubmit: (values) => {
                  const n = (values.name || '').trim();
                  const target = (values.target || '').trim();
                  if (!n || !target) { appErr(uiText('Name and command/URL are required.')); return; }
                  const d = readDoc();
                  d.mcpServers[n] = /^https?:\/\//.test(target)
                    ? { url: target }
                    : { command: target, args: (values.args || '').split(/\s+/).filter(Boolean) };
                  writeDoc(d);
                  app(`MCP server added: ${n}. Start a new session to apply.`);
                },
              });
              return true;
            }
            if (!it || !it._name) return true;
            // Pick a server -> manage it: remove, with the file named so the action
            // is not a mystery. (Editing a server's target is rare; remove+re-add.)
            openPicker({
              title: `Manage "${it._name}"`,
              searchable: false,
              hint: '↑↓ choose · Enter confirm · Esc cancel',
              items: [
                { label: 'Back', sub: 'do nothing' },
                { label: 'Remove', sub: `delete this server from ${mcpFile} — start a new session to apply` },
              ],
              onPick: (sel) => {
                if (!sel || sel.label !== 'Remove') return true;
                const d = readDoc();
                delete d.mcpServers[it._name];
                writeDoc(d);
                app(`MCP server removed: ${it._name}. Start a new session to apply.`);
                return true;
              },
            });
            return true;
          },
        });
        return;
      }

      const doc = readDoc();
      if (action === 'list') {
        const names = Object.keys(doc.mcpServers);
        sayPanel(names.length ? `MCP servers (${mcpFile}):\n` + names.map((n) => `  ${n}`).join('\n') : `No MCP servers configured. File: ${mcpFile}`);
        return;
      }
      if (['remove', 'rm', 'delete'].includes(action)) {
        if (!name || !doc.mcpServers[name]) { appErr(`No such MCP server: ${name || '(none)'}`); return; }
        delete doc.mcpServers[name];
        writeDoc(doc);
        app(`MCP server removed: ${name}. Start a new session to apply.`);
        return;
      }
      if (action === 'add') {
        const target = rest[0] || '';
        if (!name || !target) { appErr(uiText('Usage: /mcp-config add <name> <command|url> [args...]')); return; }
        doc.mcpServers[name] = /^https?:\/\//.test(target) ? { url: target } : { command: target, args: rest.slice(1) };
        writeDoc(doc);
        app(`MCP server added: ${name} → ${mcpFile}. Start a new session to apply.`);
        return;
      }
      appErr(uiText('Usage: /mcp-config (manage) | list | add <name> <command|url> [args...] | remove <name>'));
      return;
    }

    case 'save-history': {
// What the DISPLAY-ONLY transcript keeps on disk: the notices, warnings, compaction
      const on = (v) => (v === false ? 'on' : 'off');
      const what = String(raw || '').toLowerCase();
      if (what === 'on' || what === 'off') {
        state.saveHistory = what === 'on';
        // A settings change must reach disk at once, or a restart silently reverts it.
        session.saveHistory = state.saveHistory;
        session.saveThinking = state.saveThinking;
// `persist`: the local wrapper defined near the top of this function: not the bare
        persist();
      } else if (what === 'thinking') {
        state.saveThinking = true;
        session.saveThinking = true;
        persist();
      } else if (what === 'nothinking') {
        state.saveThinking = false;
        session.saveThinking = false;
        persist();
      } else if (what) {
        appErr(uiText('Usage: /save-history [on|off|thinking|nothinking]'));
        return;
      }
      say(`Saved history — display rows: ${on(state.saveHistory)} · reasoning: ${on(state.saveThinking)}`);
      renderFrame();
      return;
    }

    case 'theme': {
      const arg = raw.trim().toLowerCase();
// ONE write path, shared with /settings and /set. Writing the config HERE by hand is
      const apply = (name) => {
        if (!hasTheme(name)) {
          appErr(`Unknown theme "${name}". Known: ${THEME_NAMES.join(', ')}`);
          return false;
        }
        // `applySetting` writes config.toml, updates `cfg` AND `cfg.raw`, applies the
        // palette, and requests the full repaint a colour change needs.
        applySetting('theme', name);
        state.theme = name;
        return true;
      };
      if (THEME_NAMES.includes(arg)) {
        if (!apply(arg)) return;
        app(`Theme: ${arg}`);
        return;
      }
      if (arg) { appErr(`Usage: /theme [name]  — known: ${THEME_NAMES.join(', ')}`); return; }
      openPicker({
        title: 'Theme',
        items: THEME_NAMES.map((n) => ({
          label: n,
          sub: THEME_LABELS[n] || '',
          // `current` is the picker's own marker: a green `← current` AFTER the
          // description. Folding it into `label` put a grey arrow beside the name.
          current: state.theme === n,
          value: n,
        })),
        onPick: (it) => {
          if (apply(it.value)) app(`Theme: ${it.value}`);
          return true;
        },
      });
      return;
    }

    case 'keybindings': {
// Bindings live in ~/.hncode/keybindings.json; this is the editing entry point.
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      const { file, doc } = readOrEmpty();
      if (!sub || sub === 'list') {
        h.openPanel('hncode — keybindings', describeKeybindings(loadKeybindings()));
        return;
      }
      if (sub === 'edit') {
        let text = '';
        try { text = fs.readFileSync(file, 'utf8'); } catch { text = '{\n  \n}\n'; }
        openEditor({
          title: `Keybindings — ${file}`,
          text, caretRow: 1, caretCol: 2,
          onSave: (value) => {
            try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, String(value), 'utf8'); }
            catch (e) { appErr(`Could not write ${file}: ${e.message}`); return; }
            const now = h.refreshKeybindings();
            app(now.errors.length ? `Saved with ${now.errors.length} problem(s) — /keybindings to see them.` : `Saved. ${now.bindings.size} binding(s) active.`);
          },
        });
        return;
      }
      if (sub === 'add') {
        const from = parts[1];
        const to = parts.slice(2).join(' ');
        if (!from || !to) { appErr(uiText('Usage: /keybindings add <key> <key|/command>   e.g. /keybindings add ctrl+e /theme')); return; }
        const src = normalizeKey(from);
        if (!src) { appErr(`"${from}" is not a usable key name.`); return; }
        // Validate BEFORE writing: a file the loader would reject is worse than a refusal,
        // because the user then has a broken config and no idea which line did it.
        if (to.startsWith('/')) doc[src] = to.trim();
        else {
          const dst = normalizeKey(to);
          if (!dst) { appErr(`"${to}" is not a usable key name or a /command.`); return; }
          if (dst === src) { appErr(uiText('A key cannot be bound to itself.')); return; }
          doc[src] = dst;
        }
        try { writeKeybindings(undefined, doc); } catch (e) { appErr(`Could not write: ${e.message}`); return; }
        const now = h.refreshKeybindings();
        app(now.errors.length
          ? `Added ${src} → ${to}, but the file now has ${now.errors.length} problem(s).`
          : `Bound ${src} → ${to}`);
        return;
      }
      if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
        const src = normalizeKey(parts[1] || '');
        if (!src) { appErr(uiText('Usage: /keybindings remove <key>')); return; }
        if (!(src in doc)) { appErr(`No binding for ${src}.`); return; }
        delete doc[src];
        try { writeKeybindings(undefined, doc); } catch (e) { appErr(`Could not write: ${e.message}`); return; }
        h.refreshKeybindings();
        app(`Unbound ${src}`);
        return;
      }
      // An unadorned key name sets that ONE binding, which is the shortest useful form.
      if (parts.length === 2) {
        const src = normalizeKey(parts[0]);
        if (src) {
          const to = parts[1];
          if (to.startsWith('/')) doc[src] = to.trim();
          else {
            const dst = normalizeKey(to);
            if (!dst || dst === src) { appErr(uiText('Target must be a different key or a /command.')); return; }
            doc[src] = dst;
          }
          try { writeKeybindings(undefined, doc); } catch (e) { appErr(`Could not write: ${e.message}`); return; }
          h.refreshKeybindings();
          app(`Bound ${src} → ${to}`);
          return;
        }
      }
      appErr(uiText('Usage: /keybindings [list | add <key> <key|/command> | remove <key> | edit]'));
      return;
    }
    case 'agents': {
// Control running subagents from the terminal, without spending a turn: the same
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const rows = describeRuns();
        h.openPanel('hncode — subagents', rows);
        return;
      }
      if (sub === 'message' || sub === 'msg') {
        const id = parts[1];
        const text = parts.slice(2).join(' ');
        if (!id || !text) { appErr(uiText('Usage: /agents message <agent-id> <text>')); return; }
        const r = sendToRun(id, text);
        if (r.ok) app(r.message); else appErr(r.message);
        return;
      }
      if (sub === 'interrupt' || sub === 'stop') {
        const id = parts[1];
        if (!id || id === 'all') {
          const all = interruptAll();
          app(all.ok ? `Interrupted ${all.count} subagent(s): ${all.agents.join(', ')}` : uiText('No subagent is running.'));
          return;
        }
        const r = interruptRun(id);
        if (r.ok) app(r.message); else appErr(r.message);
        return;
      }
      if (sub === 'close') {
        const id = parts[1];
        if (!id) { appErr(uiText('Usage: /agents close <agent-id>')); return; }
        const r = closeRun(id);
        if (r.ok) app(r.message); else appErr(r.message);
        return;
      }
      appErr(uiText('Usage: /agents [list | message <id> <text> | interrupt [id|all] | close <id>]'));
      return;
    }
    case 'team': {
// `create` / `add` / `list` / `delete`, or no argument for a menu.
      const sub = raw.trim();
      const parts = sub.split(/\s+/).filter(Boolean);
      const verb = (parts[0] || '').toLowerCase();
// Read LIVE at each use, not captured here. The menu creates a team inside this same
      const current = () => leadTeam();

      const doAdd = (name, model) => {
        if (!current()) { appErr(uiText('No team. Create one: /team create <name>')); return; }
        const r = teamMod.addMember(current(), { name, model: model || '' });
        if (!r.ok) { appErr(r.error); return; }
        const shown = model
          || (cfg.subagentModel ? `${cfg.subagentModel} (the subagent model)` : `this session's (${cfg.model || 'unset'})`);
        app(`Added ${name} to "${current()}" — model: ${shown}.`);

// Reached through the HOST: `dispatch` is module-level and `spawnTeammates` lives inside
        const spawn = h && h.spawnTeammates;

// START IT. A member with no agent is a line in a file: nobody reads its inbox, so it
        if (typeof spawn !== 'function') {
          app(`(${name} is on the roster but no agent is running — this build has no spawner.)`);
          return;
        }
        // Not awaited: a teammate works in the background and reports by message, which is the
        // whole reason a team is more than a batch of subagents.
        Promise.resolve(spawn(current(), [{ name, model: model || '', agentType: 'general' }]))
          .then((started) => {
            const ok = Array.isArray(started) ? started.find((s) => s.name === name) : null;
            if (ok) app(`${name} is running (${ok.taskId}). Message it: /team msg ${name} <text>`);
            // `renderFrame`, which is what `dispatch` has: `renderSoon` belongs to startTUI.
            renderFrame();
          })
          .catch((e) => appErr(`Could not start ${name}: ${(e && e.message) || e}`));
      };

// The model is the decision most worth making deliberately, so a member added without
      const askModel = (name) => {
        const models = (cfg.raw && cfg.raw.models) || {};
        const names = Object.keys(models);
        const items = [{
          label: 'default',
          sub: cfg.subagentModel
            ? `follow the subagent model (${cfg.subagentModel})`
            : `follow this session's model (${cfg.model || 'unset'})`,
          action: 'default',
        }, ...names.map((n) => ({
          label: n,
          sub: models[n].provider || cfg.provider || '',
          category: models[n].provider || '',
        }))];
        openPicker({
          title: `Model for ${name}`,
          items,
          categories: ['All', ...Object.keys(cfg.raw.providers || {})],
          category: null,
          hint: '↑↓ navigate · Tab category · Enter choose · Esc cancel',
          onPick: (it) => { doAdd(name, it.action === 'default' ? '' : it.label); return true; },
        });
      };

      if (verb === 'create') {
        const name = parts.slice(1).join(' ').trim();
        if (!name) { appErr(uiText('Usage: /team create <name>')); return; }
        const r = teamMod.createTeam({
          teamName: name,
          leadSessionId: (session && session.id) || '',
          cwd: state.cwd,
        });
        if (!r.ok) { appErr(r.error); return; }
        setLeadTeam(name);
        app(`Team "${name}" created — you are team-lead.`);
        app(uiText('Add members with /team add <name>; it asks which model each should run.'));
        return;
      }

      if (verb === 'add') {
        const name = parts[1];
        if (!name) { appErr(uiText('Usage: /team add <name> [model]')); return; }
        if (parts[2]) { doAdd(name, parts.slice(2).join(' ')); return; }
        askModel(name);
        return;
      }

      if (verb === 'msg' || verb === 'message' || verb === 'tell') {
        const who = parts[1];
        const body = parts.slice(2).join(' ').trim();
        if (!current()) { appErr(uiText('No team. Create one: /team create <name>')); return; }
        if (!who || !body) { appErr(uiText('Usage: /team msg <name> <text>   -- "*" reaches every member')); return; }

        const roster = teamMod.rosterOf(current());
        const name = who === '*' ? null : who;
        // Checked before sending: a message to a name nobody has is a typo, and queueing it
        // would leave the user waiting for an answer no member can give.
        if (name && !roster.some((m) => m.name === name)) {
          appErr(`No member "${name}". On this team: ${roster.map((m) => m.name).join(', ')}`);
          return;
        }

// `from: TEAM_LEAD_NAME` even though the USER typed it. From a member's side the lead
        const targets = name
          ? [name]
          : roster.filter((m) => m.name !== TEAM_LEAD_NAME).map((m) => m.name);
        if (!targets.length) { appErr(uiText('There is nobody else on the team.')); return; }
        for (const t of targets) {
          mailMod.writeToMailbox(current(), t, { from: TEAM_LEAD_NAME, text: body });
        }
        app(targets.length > 1 ? `Sent to ${targets.length} members.` : `Sent to ${targets[0]}.`);
        return;
      }

      if (verb === 'panel' || verb === 'ui') {
        if (!current()) { appErr(uiText('No team. Create one: /team create <name>')); return; }
        state.teamPanel = makeTeamPanel(current());
        renderFrame();
        return;
      }

      if (verb === 'list') {
        if (!current()) { appErr(uiText('No team. Create one: /team create <name>')); return; }
        sayPanel(teamMod.readRoster(current()));
        return;
      }

      if (verb === 'delete' || verb === 'disband') {
        if (!current()) { appErr(uiText('No team to delete.')); return; }
// The name is captured BEFORE clearing, which is what the message needs. Reading
        const gone = current();
        const r = teamMod.disbandTeam(gone, { reason: 'the user ended the team' });
        if (!r.ok) { appErr(r.error); return; }
        clearLeadTeam();
        app(`Team "${gone}" dissolved.${r.told ? ` ${r.told} member(s) were told.` : ''}`);
        return;
      }

// No argument: a menu that RUNS each flow rather than pointing at the command.
      const others = teamMod.knownTeams().filter((t) => t.name !== current());

// Ask for a name, create the team, then go straight on to the first member. A team of
      const askCreate = () => {
        openForm({
          title: 'Create a team',
          fields: [{ key: 'name', label: 'Name' }],
          type: null,
          hideType: true,
          labelW: 8,
          note: 'A short name, e.g. "auth-refactor". You become its team-lead.',
          hint: 'Enter create · Esc cancel',
          onSubmit: (values) => {
            const name = String((values && values.name) || '').trim();
            if (!name) { appErr(uiText('Cancelled: a team needs a name.')); return; }
            const r = teamMod.createTeam({
              teamName: name,
              leadSessionId: (session && session.id) || '',
              cwd: state.cwd,
            });
            if (!r.ok) { appErr(r.error); return; }
            setLeadTeam(name);
            app(`Team "${name}" created — you are team-lead.`);
            askAdd();
          },
        });
      };

      // Ask who, then which model: two questions, one flow. `askModel` is the same chooser
      // `/team add <name>` uses, so the two paths cannot offer different models.
      const askAdd = () => {
        if (!leadTeam()) { appErr(uiText('No team. Create one first.')); return; }
        openForm({
          title: 'Add a member',
          fields: [{ key: 'name', label: 'Name' }],
          type: null,
          hideType: true,
          labelW: 8,
          note: 'Then pick which model it should run.',
          hint: 'Enter next · Esc cancel',
          onSubmit: (values) => {
            const name = String((values && values.name) || '').trim();
            if (!name) { appErr(uiText('Cancelled: a member needs a name.')); return; }
            askModel(name);
          },
        });
      };

      openPicker({
        title: current() ? `Team — leading "${current()}"` : 'Team',
        items: [
          { label: 'Create a team…', sub: 'asks for a name, then adds the first member', action: 'create' },
          ...(current() ? [
            { label: 'Open the panel…', sub: 'the roster, their messages, and a box to write in', action: 'panel' },
            { label: 'Add a member…', sub: 'asks for a name, then which model it runs', action: 'add' },
            { label: 'Show the roster', sub: 'who is on it and what each is doing', action: 'list' },
            { label: 'Delete the team…', sub: 'dissolve it and tell the members', action: 'delete' },
          ] : []),
          ...others.map((t) => ({ label: t.name, sub: `${t.members} member(s) — from an earlier session; open it to lead it again`, action: 'open' })),
        ],
        hint: '↑↓ navigate · Enter choose · Esc cancel',
        onPick: (it) => {
          if (it.action === 'panel') { state.teamPanel = makeTeamPanel(current()); renderFrame(); }
          else if (it.action === 'create') askCreate();
          else if (it.action === 'add') askAdd();
          else if (it.action === 'list') sayPanel(teamMod.readRoster(current()));
          else if (it.action === 'open') {
// Attach to a team from an earlier session. Its roster, inboxes and task list are
            setLeadTeam(it.label);
            app(`Now leading "${it.label}".`);
            void dispatch('team', '', state, cfg, session, h, submit, stdout);
          }
          else if (it.action === 'delete') {
            // Confirmed: dissolving tells every member and drops the task list, which is more
            // than a stray Enter should be able to do.
            openForm({
              title: `Delete "${current()}"?`,
              fields: [],
              type: null,
              hideType: true,
              hideFields: true,
              note: 'Its members are told; the roster and the task list are removed.',
              hint: 'Enter confirm · Esc cancel',
              onSubmit: () => { void dispatch('team', 'delete', state, cfg, session, h, submit, stdout); },
            });
          }
          return true;
        },
      });
      return;
    }

    case 'files': {
// The walker is tools/ignore.js: the SAME one Grep and Glob use, so the browser can
      const filter = raw.trim();
      const cwd = state.cwd || cfg.workspace || process.cwd();
      let files = [];
      try {
        files = walkFiles(cwd, { includeIgnored: false });
      } catch (e) { appErr(`Could not read ${cwd}: ${e.message}`); return; }
      const root = buildTree(files, cwd);
      if (!root.children.length) { app(`No files found under ${cwd}.`); return; }
// Open the FIRST level by default: a fully collapsed tree makes the user press →
      const expanded = new Set();
      for (const c of root.children) if (c.dir) expanded.add(c.rel);
      state.fileTree = { root, expanded, sel: 0, scroll: 0, filter, cwd };
      // Close the other overlays so only one thing owns the screen.
      state.picker = null; state.form = null; state.panel = null; state.menuOpen = false;
      renderFrame();
      return;
    }
    case 'checkpoints': {
// Per-FILE checkpoints. /undo rewinds whole TURNS (transcript + every file those turns
      const sid = session && session.id;
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        h.openPanel('hncode — checkpoints', describeCheckpoints(sid, state.workspace || cfg.workspace));
        return;
      }
      const n = Number(parts[1]);
      if (!Number.isFinite(n) || n < 1) { appErr(uiText('Usage: /checkpoints [list | restore <n> | diff <n>]')); return; }
      const all = listCheckpoints(sid);
      const entry = all.find((c) => c.index === n);
      if (!entry) { appErr(`No checkpoint ${n}. /checkpoints lists them.`); return; }
      if (sub === 'diff') {
        const d = checkpointDelta(entry);
        if (!d) { appErr(uiText('No size comparison available for that checkpoint.')); return; }
        const rel = entry.path;
        sayPanel(`${rel}\nthen: ${d.before} line(s)\nnow:  ${d.after} line(s)\nchange: ${d.lines >= 0 ? '+' : ''}${d.lines}`);
        return;
      }
      if (sub === 'restore') {
        const r = restoreCheckpoint(sid, entry);
        if (!r.ok) { appErr(`Could not restore: ${r.error}`); return; }
        app(r.action === 'deleted'
          ? `Removed ${entry.path} (it did not exist at that checkpoint).`
          : `Restored ${entry.path} from checkpoint ${n}.`);
        return;
      }
      appErr(uiText('Usage: /checkpoints [list | restore <n> | diff <n>]'));
      return;
    }
    case 'statusline':
      openPicker({
        title: trTitle('Status line items'),
        items: (() => {
// `sub` must be set here, not only in onPick: the picker renders
          const toggles = [
            ['permission mode', 'slMode'],
            ['model name', 'slModel'],
            ['thinking effort', 'slEffort'],
            ['current directory', 'slCwd'],
            ['git branch & diff', 'slGit'],
            ['background tasks', 'slTasks'],
            ['rotating tips', 'slTips'],
          ];
          return toggles.map(([label, key]) => {
            const isOn = state[key] !== false;
            return { label, key, kind: 'toggle', isOn, sub: isOn ? 'on' : 'off' };
          });
        })(),
        hint: '↑↓ navigate · Enter toggle · Esc close',
        onPick: (it) => {
          it.isOn = !it.isOn;
          it.sub = it.isOn ? 'on' : 'off';
          state[it.key] = it.isOn;
          if (it.key === 'slGit') refreshGitInfo(state, { force: true });
          app(`Status line: ${it.label} → ${it.isOn ? 'shown' : 'hidden'}`);
          return false;
        },
      });
      return;
    case 'export-md': {
      const msgs = session.messages || [];
      if (!msgs.length) { appErr(uiText('Nothing to export (empty session).')); return; }
      const out = raw || path.join(state.cwd, `hncode-export-${session.id}.md`);
      try {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, buildMarkdown(session), 'utf8');
        say(`Exported ${msgs.length} messages → ${out}`);
      } catch (e) { appErr(`Export failed: ${e.message}`); }
      return;
    }
    case 'import-session': {
      // Force a Markdown file: the content is injected into the prompt, so a
      // binary/arbitrary file would waste tokens or corrupt the request.
      const pickMd = (list) => list.filter((f) => /\.(md|markdown)$/i.test(f));
      const doImport = (target) => {
        if (!target) return;
        let abs;
        try { abs = path.resolve(state.cwd, target); } catch { abs = target; }
        if (!/\.(md|markdown)$/i.test(abs)) { appErr(uiText('Only Markdown files are supported (.md / .markdown).')); return; }
        let text;
        try {
          const st = fs.statSync(abs);
          if (!st.isFile()) { appErr(uiText('Not a file: ') + target); return; }
          text = fs.readFileSync(abs, 'utf8');
        } catch (e) { appErr(uiText('Could not read ') + target + ': ' + e.message); return; }
        if (!text.trim()) { appErr(uiText('That Markdown file is empty: ') + target); return; }
        const rel = path.relative(state.cwd, abs).replace(/\\/g, '/') || target;
        say(`/import-session — attaching ${rel} (${text.length} chars) to the prompt…`);
        // The file content travels WITH the message, so the model does not need
        // a Read call to see it.
        sendPrompt(
          'The following is the contents of ' + rel + ', provided inline so you do not need to read it with a tool.\n\n'
          + '<file path="' + rel + '">\n' + text + '\n</file>\n\n'
          + 'Use it as context for whatever I ask next.',
        );
      };
      if (raw) { doImport(raw); return; }
      // No argument: offer the Markdown files in the workspace.
      let entries = [];
      try {
        entries = pickMd(fs.readdirSync(state.cwd)).sort();
      } catch { entries = []; }
      // Also look one level down: exports often land in a subdirectory.
      const found = [];
      for (const name of entries) found.push(name);
      try {
        for (const d of fs.readdirSync(state.cwd, { withFileTypes: true })) {
          if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
          let inner = [];
          try { inner = pickMd(fs.readdirSync(path.join(state.cwd, d.name))); } catch { continue; }
          for (const name of inner.slice(0, 20)) found.push(d.name + '/' + name);
        }
      } catch { /* ignore */ }
      if (!found.length) {
        appErr(uiText('No Markdown files found in ') + state.cwd + '. Pass a path: /import-session <file.md>');
        return;
      }
      openPicker({
        title: 'Import a Markdown file into the prompt',
        items: found.slice(0, 60).map((p) => ({
          label: p,
          sub: (() => { try { return Math.max(1, Math.round(fs.statSync(path.join(state.cwd, p)).size / 1024)) + ' KB'; } catch { return ''; } })(),
          id: p,
        })),
        searchable: true,
        hint: '↑↓ choose · Enter attach · Esc cancel — or /import-session <path>',
        onPick: (it) => { doImport(it.id); return true; },
      });
      return;
    }
    case 'copy': {
// `/copy [last|reply|turn]`: the last assistant reply (default), or the whole current
      const arg = String(raw || '').trim().toLowerCase();
      let text = '';
      let label = 'last answer';
      if (arg === 'turn' || arg === 'all') {
        text = turnPlainText(state.chat, state.workspace);
        label = 'current turn';
      } else {
        const last = findLastIn(state.chat, (m) => m.role === 'assistant' && (m.text || '').trim());
        if (!last) { appErr(uiText('No assistant message to copy.')); return; }
        text = last.text;
      }
      if (!text) { appErr(uiText('Nothing to copy.')); return; }
      try {
        if (process.platform === 'win32') cp.execSync('clip', { input: text });
        else cp.execSync('pbcopy', { input: text });
        app(`${uiText('Copied')} ${label} (${text.length} chars).`);
      } catch { appErr(uiText('Clipboard unavailable.')); }
      return;
    }
    case 'annotate': {
      const arg = raw.trim();
      const isReply = !arg || arg === 'last';
      let title = '';
      let bodyText = '';
      if (isReply) {
        const last = findLastIn(state.chat, (m) => m.role === 'assistant' && (m.text || '').trim());
        if (!last) { appErr(uiText('No assistant reply to annotate.')); return; }
        title = uiText('Annotate the last reply');
        bodyText = String(last.text).replace(/\r\n/g, '\n');
      } else {
        const file = arg.replace(/^~/, os.homedir());
        let p;
        try { p = resolvePath(file, { cwd: state.cwd, workspace: state.workspace }); } catch (e) { appErr(e.message); return; }
        try { bodyText = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); }
        catch (e) { appErr(`Could not read ${arg}: ${e.message}`); return; }
        title = `Annotate ${p.replace(/\\/g, '/')}`;
      }
      // NUMBERED, so a note can name its line: `3: this check is backwards`.
      const numbered = bodyText.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n');
      openEditor({
        title,
        hint: 'Add notes as `LINE: note` lines. Ctrl+S puts the result in the composer · Esc cancels.',
        text: numbered,
        onSave: (value) => {
          // NOTES ONLY, back in `source:line: note` form. Lines left untouched carry no note and are
          // dropped: the paste is the feedback, not a copy of the source.
          const src = isReply ? 'reply' : arg.replace(/\\/g, '/');
          const notes = [];
          for (const line of String(value || '').split('\n')) {
            const m = /^\s*(\d+)\s*:\s*(.+)$/.exec(line);
            if (m && m[2].trim()) notes.push(`${src}:${m[1]} — ${m[2].trim()}`);
          }
          if (!notes.length) { app(uiText('No notes — nothing added to the composer.')); return; }
          state.input = notes.map((n) => `- ${n}`).join('\n') + '\n\n';
          state.caret = state.input.length;
          refreshMenu(state);
          renderFrame();
          app(uiText('Notes are in the composer — add your own words and send.'));
        },
      });
      return;
    }
    case 'add-dir': {
      state.addDirs = state.addDirs || [];
      if (!raw || raw === 'list') {
        sayPanel(state.addDirs.length ? 'Additional directories:\n' + state.addDirs.map((d) => `  ${d}`).join('\n') : uiText('No additional directories.'));
        return;
      }
      const dir = path.resolve(state.cwd, raw.replace(/^~/, os.homedir()));
      if (!fs.existsSync(dir)) { appErr(`${uiText('Directory does not exist')}: ${dir}`); return; }
      openPicker({
        title: `${uiText('Add directory to workspace')}: ${dir}`,
        items: [
          { label: uiText('Yes, for this session'), value: 'session' },
          { label: uiText('Yes, and remember this directory'), value: 'persist' },
          { label: uiText('No'), value: 'no' },
        ],
        searchable: false,
        onPick: (it) => {
          if (it.value === 'no') { app(`Did not add ${dir} as a working directory.`); return true; }
          if (!state.addDirs.includes(dir)) state.addDirs.push(dir);
          if (it.value === 'persist') {
            const f = hncodeConfigFile();
            try { fs.appendFileSync(f, `\n[workspace]\nadditional_dirs = ["${dir.replace(/"/g, '\\"')}"]\n`, 'utf8'); } catch {}
            app(`Added workspace directory:\n  ${dir}\n  Saved to:\n  ${f}`);
          } else app(`Added workspace directory:\n  ${dir}\n  For this session only`);
          return true;
        },
      });
      return;
    }

    case 'move': {
      if (!raw) { appErr(uiText('Usage: /move <target-directory>')); return; }
      const target = path.resolve(state.cwd, raw.replace(/^~/, os.homedir()));
      if (!fs.existsSync(target)) { appErr(`Directory does not exist: ${target}`); return; }
      // Create a new session in the target directory with the same messages.
      const newSession = {
        id: sess.newId(),
        title: session.title || '(moved)',
        workspace: target,
        model: session.model,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: (session.messages || []).slice(),
        rounds: session.rounds,
        steps: session.steps,
        mode: session.mode,
        plan: session.plan,
        planPath: session.planPath,
        focus: session.focus,
        ptcMode: session.ptcMode,
        swarm: session.swarm,
        effort: session.effort,
        theme: session.theme,
        todos: (session.todos || []).slice(),
        lastTurnMs: session.lastTurnMs,
      };
      sess.saveSession(newSession);
// Hand the new session BACK to the caller. Assigning the local parameter used to be
      if (h.replaceSession) h.replaceSession(newSession);
      session = newSession;
// The directory changed, so the status line (path + git badge) must follow.
      const prevCwd = state.cwd || cfg.workspace;
      state.cwd = target;
      state.workspace = target;
      cfg.workspace = target;
      cfg.cwd = target;
      if (state.agent && state.agent.ctx) {
        state.agent.ctx.cwd = target;
        state.agent.ctx.workspace = target;
      }
      refreshGitInfo(state, { force: true });
      state.chat = reconstructChat(session);
      state.scroll = 0;
      dropScrollPin(state);   // fresh transcript: re-seed the anchor on paint
      state.rounds = session.rounds || 0;
      state.steps = session.steps || 0;
      saveSession(session);
      app(`Session moved to: ${target} (${newSession.id})`);
      fireHook('CwdChanged', { cwd: target, previous: prevCwd }, target);
      return;
    }

    case 'vim': {
      // An external editor needs the actual terminal, not the TUI's alternate screen. The host owns the TTY and
      // restores its mouse/keyboard modes afterwards; dispatch only transfers the composer text.
      if (!h.editComposerExternal) { appErr(uiText('External editor is unavailable in this session.')); return; }
      // The command itself is consumed by submit before dispatch; the editor starts from an empty buffer and
      // creates its file only when the user writes it.
      const result = h.editComposerExternal('');
      if (result.saved) {
        state.input = result.text;
        state.caret = state.input.length;
      }
      if (!result.ok) appErr(result.error);
      renderFrame();
      return;
    }

    case 'reload': {
      try {
        // Full reload: re-read config AND re-load plugins, without restarting the process.
        const fresh = h.reloadConfig ? h.reloadConfig() : null;
        if (fresh) {
          Object.assign(cfg, fresh);
          state.model = cfg.model;
          state.provider = cfg.provider;
          state.modelLabel = modelLabel(cfg) || cfg.model || '';
          state.reasoning = !!cfg.reasoning;
          cfg.effort = state.reasoning ? state.effort : '';
          // The level restored from config belongs to the model restored with it: if that
          // model does not offer it, drop it rather than sending it on the first request.
          dropUnsupportedEffort(state, cfg);
          if (cfg.raw && cfg.raw.theme) { state.theme = cfg.raw.theme; setTheme(state.theme); }
          const beforeMax = state.ctxMax;
          state.ctxMax = cfg.maxContextTokens || state.ctxMax;
          state.ctxPercent = usagePercent(state.ctxTokens || 0, state.ctxMax);
          const changed = beforeMax !== state.ctxMax;
          app(changed
            ? `Config reloaded. Context window: ${fmtTokens(beforeMax)} -> ${fmtTokens(state.ctxMax)} (now ${state.ctxPercent}% used)`
            : uiText('Config reloaded.'));
          app(uiText('Config and plugins reloaded.'));
        }
        // Re-load plugins so an added/edited plugin takes effect without a restart.
        if (h.reloadPlugins) {
          const notes = await h.reloadPlugins();
          for (const n of (notes || [])) app(`${n.level === 'error' ? '!' : '?'}[plugin] ${n.text}`);
        }
      } catch (e) { appErr(`Reload failed: ${e.message}`); }
      return;
    }
    case 'reload-config': {
      try {
        const fresh = h.reloadConfig ? h.reloadConfig() : null;
        if (fresh) {
          Object.assign(cfg, fresh);
          state.model = cfg.model;
          state.provider = cfg.provider;
          state.modelLabel = modelLabel(cfg) || cfg.model || '';
          state.reasoning = !!cfg.reasoning;
          cfg.effort = state.reasoning ? state.effort : '';
          // A reload can change the model, so the level needs the same check a switch gets.
          dropUnsupportedEffort(state, cfg);
          if (cfg.raw && cfg.raw.theme) { state.theme = cfg.raw.theme; setTheme(state.theme); }
          const beforeMax = state.ctxMax;
          state.ctxMax = cfg.maxContextTokens || state.ctxMax;
          state.ctxPercent = usagePercent(state.ctxTokens || 0, state.ctxMax);
          const changed = beforeMax !== state.ctxMax;
          app(changed
            ? `Config reloaded. Context window: ${fmtTokens(beforeMax)} -> ${fmtTokens(state.ctxMax)} (now ${state.ctxPercent}% used)`
            : uiText('Config reloaded.'));
        }
      } catch (e) { appErr(`Reload failed: ${e.message}`); }
      return;
    }    case 'plugins': {
      // Only the remove/install fast paths need these; `list` goes through the
      // browser, which loads what it needs itself.
      const remote = await import('./remote.js');
      const parts = raw.split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();

      if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
        const name = parts[1];
        if (!name) { appErr(uiText('Usage: /plugins remove <name>')); return; }
        const ok = remote.removeLocalPlugin(name);
        if (!ok) { appErr(`No such plugin: ${name}`); return; }
// Removing the files does not unload the code already registered in this
        app(`Plugin removed: ${name} (run /plugins reload, or restart hncode)`);
        return;
      }
      if (sub === 'install' || sub === 'add' || sub === 'i') {
        const name = parts[1];
        if (!name) { appErr(`Usage: /plugins install <name>  (see /plugins list)\nRepo: https://github.com/${remote.DEFAULT_REPO}/tree/${remote.DEFAULT_REF}/plugins`); return; }
        notice(`Downloading plugin ${name}…`, 'info');
        const res = await remote.installRemotePlugin(name);
        if (!res.ok) { appErr(`Install failed: ${res.error}`); return; }
        app(`Plugin ${res.replaced ? 'updated' : 'installed'}: ${res.name} (${res.files.join(', ')})`);
        app(uiText('Reload them with /plugins reload, or restart hncode.'));
        return;
      }
      if (sub === 'reload') {
// Hot reload: unload every plugin, running its dispose + collected teardown,
        if (!h.reloadPlugins) { appErr(uiText('Reload is unavailable in this host.')); return; }
        const notes = await h.reloadPlugins();
        const errs = (notes || []).filter((n) => n.level === 'error').length;
        if (errs) {
          for (const n of notes) if (n.level === 'error') appErr(`[plugin] ${n.text}`);
        }
        app(`Plugins reloaded${errs ? ` with ${errs} error${errs === 1 ? '' : 's'}` : ''} — /plugins list to inspect.`);
        return;
      }

// `list` (or bare) opens the interactive manager (tabs + descriptions, like
      if (sub !== 'list' && sub !== '') {
        appErr(uiText('Usage: /plugins [list] | install <name> | remove <name> | reload'));
        return;
      }
      await h.openRegistryBrowser('plugins');
      return;
    }
    case 'skills': {
      const parts = raw.split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      const remote = await import('./remote.js');
      if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
        const name = parts[1];
        if (!name) { appErr(uiText('Usage: /skills remove <name>')); return; }
        const ok = deleteSkill(name);
        app(ok ? `Skill removed: ${normalizeSkillName(name)}` : `No such skill: ${name}`);
        return;
      }
      if (sub === 'install' || sub === 'add' || sub === 'i') {
        const name = parts[1];
        if (!name) { appErr(`Usage: /skills install <name>  (see /skills list)\nRepo: https://github.com/${remote.DEFAULT_REPO}/tree/${remote.DEFAULT_REF}/skills`); return; }
        notice(`Downloading skill ${name}…`, 'info');
        const res = await remote.installRemoteSkill(name);
        if (!res.ok) { appErr(`Install failed: ${res.error}`); return; }
        app(`Skill ${res.replaced ? 'updated' : 'installed'}: ${res.name}${res.description ? ' — ' + res.description : ''}`);
        app(`Activate it with /${SKILL_PREFIX}${res.name}`);
        return;
      }
      if (sub === 'list' || sub === '') {
        // The interactive manager, tabs + descriptions. It fetches the remote list for
        // its Available tab itself, so nothing is fetched here.
        await h.openRegistryBrowser('skills');
        return;
      }
      appErr(uiText('Usage: /skills [list] | install <name> | remove <name>'));
      return;
    }
    case 'import-skill': {
      // Usage: /import-skill <file.md | owner/repo[/sub]> [name]
      const parts = raw.split(/\s+/).filter(Boolean);
      const source = parts[0];
      const nameArg = parts[1];
      if (!source) { appErr(uiText('Usage: /import-skill <file.md | owner/repo[/subdir]> [name]')); return; }
    
      // A repository spec has no extension and carries a slash: a local Markdown path always ends in .md, and a
      // path that does not is not something this command ever accepted.
      const looksLikeRepo = !/\.md$/i.test(source) && /^[\w.-]+\/[\w.-]+/.test(source);
      if (looksLikeRepo) {
        say(`Installing skills from ${source}…`);
        renderFrame();
        void installSkillFromGitHub(source).then((res) => {
          if (!res.ok) { appErr(`Install failed: ${res.error}`); renderFrame(); return; }
          const names = res.installed.map((s) => s.name);
          app(`Installed ${names.length} skill(s): ${names.join(', ')}`);
          if (res.skipped.length) notice(`Skipped: ${res.skipped.join(', ')}`, 'error');
          say(`Activate one with /skill:<name>, or type /skills to list them.`);
          renderFrame();
        }).catch((e) => { appErr(`Install failed: ${(e && e.message) || e}`); renderFrame(); });
        return;
      }
    
      const res = importSkill(source, nameArg);
      if (!res.ok) { appErr(res.error); return; }
      app(`${res.replaced ? uiText('Skill overwritten') : uiText('Skill imported')}: ${res.name} → ${res.path}`);
      say(`Activate it with /${SKILL_PREFIX}${res.name}`);
      return;
    }
    case 'hooks': {
      const workspace = state.workspace || cfg.workspace || process.cwd();
      const parts = raw.split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (sub === 'test') {
        const event = parts[1];
        if (!event || !HOOK_EVENTS.includes(event)) {
          appErr(`Usage: /hooks test <event>  (events: ${HOOK_EVENTS.join(', ')})`);
          return;
        }
        const { hooks } = loadHooks(workspace);
        const res = await runShellHooks({ hooks }, event, { toolName: 'Bash', toolArgs: { command: 'echo hi' }, prompt: 'test' }, workspace);
        if (!(hooks[event] || []).length) { app(`No ${event} hooks configured.`); return; }
        const lines = res.results.map((r) => {
          const head = r.ok ? `✔ ${r.entry.command}` : `✖ ${r.entry.command} (${r.message})`;
          const body = (r.stderr || r.stdout || '').trim();
          return body ? `${head}\n${body}` : head;
        });
        h.openPanel(`hncode — hooks: ${event} (test)`, [
          `Ran ${res.results.length} hook(s)${res.blocked ? ' — the tool WOULD be blocked' : ''}.`,
          '',
          ...lines,
        ]);
        return;
      }
      const { hooks, errors } = loadHooks(workspace);
      const lines = describeHooks({ hooks }, workspace);
      if (errors.length) lines.push('', uiText('Config problems:'), ...errors.map((e) => `  ! ${e}`));
      h.openPanel('hncode — hooks', lines);
      return;
    }
    case 'git': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      refreshGitInfo(state, { force: true });   // keep the badge in sync with this view
      const branch = gitmod.currentBranch(cwd);
      const s = gitmod.status(cwd);
      const info = gitmod.parseRemote(gitmod.remoteUrl(cwd));
      const lines = [
        `branch:  ${branch || '(unknown)'}`,
        `head:    ${gitmod.headSha(cwd)}`,
        info ? `remote:  ${info.owner}/${info.repo}  (${info.host})` : 'remote:  (none)',
        '',
        `changes (${s.ok ? s.entries.length : '?'}):`,
        ...gitmod.statusLines(cwd).map((l) => '  ' + l),
      ];
      h.openPanel('hncode — git', lines);
      return;
    }
    case 'add': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      // `/add` stages everything (`git add -A`); `/add <path> ...` stages just
      // those paths. This is the explicit staging step /commit does implicitly.
      const paths = raw.split(/\s+/).filter(Boolean);
      const r = gitmod.stage(paths, cwd);
      if (!r.ok) { appErr(`git add failed: ${r.error}`); return; }
      const staged = gitmod.stagedFiles(cwd);
      app(paths.length ? `Staged ${paths.length} path(s).` : uiText('Staged all changes.'));
      sayPanel(`Index now holds ${staged.length} file(s):\n` + staged.map((f) => '  ' + f).join('\n'));
      return;
    }
    case 'diff': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const staged = /--staged|--cached/.test(raw);
      const path = raw.replace(/--staged|--cached/g, '').trim();
      const r = gitmod.diffText(cwd, { staged, path: path || undefined });
      if (!r.ok) { appErr(`git diff failed: ${r.error}`); return; }
      if (r.empty) { say(staged ? uiText('No staged changes.') : uiText('No uncommitted changes.')); return; }
      sayPanel((staged ? uiText('Staged changes') : uiText('Uncommitted changes')) + (path ? ` in ${path}` : '') + ':\n' + r.text);
      return;
    }
    case 'log': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const parts = raw.split(/\s+/).filter(Boolean);
      const count = parts[0] && /^\d+$/.test(parts[0]) ? parts.shift() : undefined;
      const path = parts.join(' ') || undefined;
      const r = gitmod.logText(cwd, { count, path });
      if (!r.ok) { appErr(`git log failed: ${r.error}`); return; }
      if (r.empty) { say(uiText('No commits yet.')); return; }
      sayPanel(`Recent commits${path ? ` for ${path}` : ''}:\n` + r.text);
      return;
    }
    case 'push': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const parts = raw.split(/\s+/).filter(Boolean);
      const force = parts.includes('-f') || parts.includes('--force');
      const branchArg = parts.find((x) => !x.startsWith('-')) || '';
      const branch = branchArg || gitmod.currentBranch(cwd);
      const upstream = gitmod.hasUpstream(cwd, branch);
      const state2 = gitmod.aheadBehind(cwd, branch);
      const detail = `${branch}${upstream ? '' : ' (no upstream — will set one)'}${state2 ? ` — ${state2}` : ''}`;
      // Push is OUTBOUND: always confirm first, and say exactly what will happen.
      h.openPicker({
        title: `Push ${branch}?`,
        items: [
          { label: 'Push', sub: `git push ${force ? '--force-with-lease ' : ''}origin ${detail}` },
          { label: 'Cancel', sub: 'do not push' },
        ],
        searchable: false,
        hint: '↑↓ navigate · Enter select · Esc cancel',
        onPick: (it) => {
          if (it.label !== 'Push') { app(uiText('Push cancelled.')); return true; }
          const r = gitmod.push(cwd, { branch: branchArg || undefined, force, setUpstream: !upstream });
          if (!r.ok) appErr(`Push failed: ${r.error}`);
          else { app(`Pushed ${branch}.`); sayPanel(`git push output:\n${r.output}`); }
          return true;
        },
      });
      return;
    }
    case 'stash': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const parts = raw.split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const list = gitmod.stashList(cwd);
        sayPanel(list.length ? `Stashes (${list.length}):\n` + list.map((s) => '  ' + s).join('\n') : 'No stashes.');
        return;
      }
      if (sub === 'push' || sub === 'save') {
        const msg = parts.slice(1).join(' ') || undefined;
        const r = gitmod.stashPush(cwd, msg);
        if (!r.ok) { appErr(`git stash failed: ${r.error}`); return; }
        app(uiText('Stashed changes.')); sayPanel(r.output || uiText('Changes stashed.'));
        return;
      }
      if (sub === 'pop') {
        const r = gitmod.stashPop(cwd);
        if (!r.ok) { appErr(`git stash pop failed: ${r.error}`); return; }
        app(uiText('Restored from stash.')); sayPanel(r.output || uiText('Stash popped.'));
        return;
      }
      appErr(uiText('Usage: /stash [list] | push [message] | pop'));
      return;
    }
    case 'rebase': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const onto = String(raw || '').trim();
      if (!onto) { appErr(uiText('Usage: /rebase <branch>')); return; }
      const cur = gitmod.currentBranch(cwd);
      // Rewrites history on the current branch: confirm before running.
      h.openPicker({
        title: `Rebase ${cur} onto ${onto}?`,
        items: [
          { label: 'Rebase', sub: `git rebase ${onto}` },
          { label: 'Cancel', sub: 'leave the branch as is' },
        ],
        searchable: false,
        hint: '↑↓ navigate · Enter select · Esc cancel',
        onPick: (it) => {
          if (it.label !== 'Rebase') { app(uiText('Rebase cancelled.')); return true; }
          const r = gitmod.rebase(cwd, onto);
          if (!r.ok) appErr(`Rebase failed (resolve conflicts, then /rebase --continue or git rebase --abort): ${r.error}`);
          else { app(`Rebased ${cur} onto ${onto}.`); sayPanel(r.output || uiText('Rebase complete.')); }
          return true;
        },
      });
      return;
    }
    case 'review': {
      // Ask the model to inspect the repository rather than handing it a truncated snapshot: Git's patch omits
      // untracked files, and a fixed character limit can silently exclude the change that matters.
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const stagedOnly = /--staged|--cached/.test(raw);
      const target = String(raw || '').replace(/--staged|--cached/g, '').trim();
      const status = gitmod.status(cwd);
      if (!status.ok) { appErr(`git status failed: ${status.error}`); return; }
      const relevant = target ? status.entries.filter((e) => e.path === target || e.path.startsWith(target + '/')) : status.entries;
      if (!relevant.length) { app(uiText('No uncommitted changes to review.')); return; }
      if (stagedOnly && !relevant.some((e) => e.x !== ' ' && e.x !== '?')) {
        app(uiText('No staged changes to review.')); return;
      }
      const scope = stagedOnly ? 'staged changes' : 'working tree changes, including staged and untracked files';
      const pathHint = target ? `Limit the review to ${JSON.stringify(target)}. ` : '';
      const statusLines = relevant.map((e) => `${e.x}${e.y} ${e.path}`).join('\n');
      await submit(
        `Review the ${scope} in ${cwd}. ${pathHint}Run git status and inspect the complete relevant diffs, `
        + `then read surrounding code where needed. Inspect untracked files directly because git diff omits them. `
        + `Status:\n${statusLines}\n\n`
        + `Report only real bugs, broken edge cases and security issues, with file and line. Do not list style `
        + `preferences or restate the diff. If the changes are sound, say so in one line. Do not modify files.`,
      );
      return;
    }

    case 'commit': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
// `/commit <message>` commits what is already staged, staging everything
      const message = String(raw || '').trim();
      if (!message) {
        const s = gitmod.status(cwd);
        if (s.ok && !s.entries.length) { app(uiText('Nothing to commit — working tree is clean.')); return; }
        const branch = gitmod.currentBranch(cwd);
        const pending = gitmod.statusLines(cwd).slice(0, 40).join('\n');
        await submit(
          `Create a git commit for the current changes.\n\n`
          + `Repository state (branch: ${branch}):\n${pending}\n\n`
          + `Steps: run \`git diff\` (and \`git status\`) to review the changes, stage the relevant files, then commit with a concise message `
          + `that explains the intent. Match the repository's existing commit-message style. Do not push. `
          + `Finally, report the commit hash and a one-line summary of what was committed.`,
        );
        return;
      }
      if (!gitmod.hasStagedChanges(cwd)) {
        const st = gitmod.stage([], cwd);
        if (!st.ok) { appErr(`git add failed: ${st.error}`); return; }
      }
      const res = gitmod.commit(message, cwd);
      if (!res.ok) { appErr(`Commit failed: ${res.error}`); return; }
      app(`Committed ${res.sha}: ${message.split('\n')[0]}`);
      const files = res.stdout.split('\n').slice(0, 8).join('\n');
      sayPanel(`Committed ${res.sha}\n${files}`);
      return;
    }
    case 'branch': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const parts = raw.split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const cur = gitmod.currentBranch(cwd);
        const branches = gitmod.listBranches(cwd);
        if (!branches.length) { app(`No branches yet (current: ${cur}).`); return; }
        sayPanel(`Branches (current: ${cur}):\n` + branches.map((b) => `  ${b === cur ? '* ' : '  '}${b}`).join('\n'));
        return;
      }
      if (sub === '-c' || sub === 'create' || sub === 'new') {
        const name = parts[1];
        if (!name) { appErr(uiText('Usage: /branch -c <name> [from]')); return; }
        const r = gitmod.createBranch(name, cwd, parts[2]);
        if (!r.ok) { appErr(`Could not create branch: ${r.error}`); return; }
        app(`Switched to new branch: ${name}`);
        return;
      }
      const r = gitmod.switchBranch(parts[0], cwd);
      if (!r.ok) { appErr(`Could not switch branch: ${r.error}`); return; }
      app(`Switched to branch: ${parts[0]}`);
      return;
    }
    case 'pr': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const base = String(raw || '').trim() || 'main';
      const url = gitmod.prUrl(cwd, base);
      if (!url) { appErr(uiText('No git remote named "origin" — cannot build a PR URL.')); return; }
      const branch = gitmod.currentBranch(cwd);
      sayPanel(`Open a pull request for ${branch} → ${base}:\n  ${url}`);
// ACTUALLY COPY IT, and report what happened.
      let copied = false;
      try { copied = copyText(url); } catch { copied = false; }
      if (copied) app(uiText('PR link copied to your clipboard'));
      else app('Could not reach the clipboard \u2014 the link is on screen above.');
      return;
    }
    case 'cache': {
// PROMPT CACHING IS ALWAYS ON, so this command no longer switches it. It stays as
      app(`${uiText('Prompt caching')}: ${uiText('ON')}`);
      sayPanel('The stable prefix (tools + system + conversation head) is marked cacheable.\n'
        + 'Providers bill cached input at a fraction of the normal rate. Effective\n'
        + 'for: anthropic (cache_control), openai-compatible (prompt_cache_key).');
      return;
    }
    case 'time': {
      const a = String(raw || '').toLowerCase();
      const want = a === 'on' ? true : a === 'off' ? false : !(cfg.injectTime !== false);
      cfg.injectTime = want;
      try { setConfigString('inject_time', want ? 'true' : 'false'); } catch { /* best-effort persist */ }
      app(`${uiText('Time in prompt')}: ${want ? uiText('ON') : uiText('OFF')}`);
      sayPanel(want
        ? 'Each turn carries the machine\'s local time and zone, so the model can answer "what time is it" and "run it tomorrow".'
        : 'No clock is sent. The model cannot tell the date or the hour, and nothing in the request names a time zone.');
      return;
    }
    case 'worktree': {
      const cwd = state.cwd || cfg.workspace || process.cwd();
      if (!gitmod.isRepo(cwd)) { appErr(`Not a git repository: ${cwd}`); return; }
      const parts = raw.split(/\s+/).filter(Boolean);
      const sub = (parts[0] || '').toLowerCase();
      if (!sub || sub === 'list') {
        const list = gitmod.listWorktrees(cwd);
        sayPanel(`Worktrees (${list.length}):\n` + list.map((w) => `  ${w.path}  ${w.branch ? '[' + w.branch + ']' : w.detached ? '(detached)' : ''}`).join('\n'));
        return;
      }
      if (sub === 'add') {
        const dir = parts[1];
        if (!dir) { appErr(uiText('Usage: /worktree add <dir> [branch]')); return; }
        const r = gitmod.addWorktree(dir, parts[2], cwd);
        if (!r.ok) { appErr(`Could not add worktree: ${r.error}`); return; }
        app(r.reused ? `Worktree already exists: ${r.path}` : `Worktree created: ${r.path}${r.branch ? ` [${r.branch}]` : ''}`);
        return;
      }
// cline's `--worktree`: spin up an ISOLATED worktree and move the session into
      if (sub === 'new' || sub === 'create') {
        const slug = (parts.slice(1).join('-') || `${session.id || 'session'}`)
          .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'wt';
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const root = path.join(os.homedir(), '.hncode', 'worktrees', `${slug}-${stamp}`);
        const wantBranch = /--branch/.test(raw);   // opt in to a real branch
        const r = gitmod.addWorktree(root, wantBranch ? slug : null, cwd, { detach: !wantBranch });
        if (!r.ok) { appErr(`Could not create worktree: ${r.error}`); return; }
// Move the session into it, the same way /sessions switches a workspace:
        const target = r.path;
        state.cwd = target;
        state.workspace = target;
        cfg.workspace = target;
        cfg.cwd = target;
        if (state.agent && state.agent.ctx) {
          state.agent.ctx.cwd = target;
          state.agent.ctx.workspace = target;
        }
        refreshGitInfo(state, { force: true });
        app(`Worktree ready: ${target}${r.branch ? ` [${r.branch}]` : ' (detached)'} — this session now works there.`);
        return;
      }
      if (sub === 'remove' || sub === 'rm') {
        const dir = parts[1];
        if (!dir) { appErr(uiText('Usage: /worktree remove <dir>')); return; }
        const force = parts.includes('--force');
        const doRemove = () => {
          const r = gitmod.removeWorktree(dir, cwd, { force });
          app(r.ok ? `Worktree removed: ${dir}` : `Could not remove worktree: ${r.error}`);
          renderFrame();
        };
// `--force` discards uncommitted work in that worktree, and git will NOT
        if (force) {
          openPicker({
            title: `Force-remove worktree "${dir}"?`,
            searchable: false,
            hint: '↑↓ choose · Enter confirm · Esc cancel',
            items: [
              { label: 'Cancel', sub: 'keep the worktree' },
              { label: 'Force remove', sub: 'discards uncommitted changes in that worktree — cannot be undone' },
            ],
            onPick: (it) => {
              if (it && it.label === 'Force remove') doRemove();
              else app(uiText('Worktree removal cancelled.'));
              return true;
            },
          });
          renderFrame();
          return;
        }
        doRemove();
        return;
      }
      appErr(uiText('Usage: /worktree [list] | new [name] [--branch] | add <dir> [branch] | remove <dir>'));
      return;
    }
    case 'logout': {
      const pr = (cfg.raw && cfg.raw.providers) || {};
      const names = Object.keys(pr);
      if (!names.length) { app(uiText('Nothing to logout.')); return; }
      const doLogout = (name) => {
        const p = pr[name] || {};
        delete p.api_key;
        delete p.apiKey;
        addProvider(name, { base_url: p.base_url, api_key: '', protocol: p.protocol });
        if (cfg.provider === name) cfg.apiKey = '';
        app(`Logged out from ${name}.`);
      };
      if (raw && pr[raw]) { doLogout(raw); return; }
      openPicker({
        title: 'Select a provider to log out',
        items: names.map((n) => ({ label: n, sub: (pr[n].base_url || '').replace(/^https?:\/\//, '') })),
        searchable: false,
        onPick: (it) => { doLogout(it.label); return true; },
      });
      return;
    }
    case 'feedback': {
// Build a prefilled GitHub issue URL and show it in the transcript, the way
      const parts = String(raw || '').trim();
      if (!parts) { appErr(uiText('Usage: /feedback <title> | <body>')); return; }
      const bar = parts.indexOf('|');
      let title, body;
      if (bar !== -1) {
        title = parts.slice(0, bar).trim();
        body = parts.slice(bar + 1).trim();
      } else {
        const sp = parts.indexOf(' ');
        title = sp === -1 ? parts : parts.slice(0, sp);
        body = sp === -1 ? '' : parts.slice(sp + 1).trim();
      }
      if (!title) { appErr(uiText('Usage: /feedback <title> | <body>')); return; }
// The body is EXACTLY what the user typed. Nothing is appended: a report
      const url = 'https://github.com/NiceHello666/HNCode/issues/new'
        + `?title=${encodeURIComponent(title)}`
        + (body ? `&body=${encodeURIComponent(body)}` : '');
      sayPanel(`Open a GitHub issue:\n  ${url}`);
      app(uiText('Issue link copied to the transcript (Ctrl+Shift+C to copy).'));
      return;
    }
    case 'exit': quit(); return;

    default: {
// A skill activation: /skill:<name> [extra args]. The skill's body is sent
      const rawName = String(cmdRaw || '').replace(/^\/+/, '');
      if (rawName.toLowerCase().startsWith(SKILL_PREFIX)) {
        const name = normalizeSkillName(rawName);
        const sk = readSkill(name);
        if (!sk || !sk.body) {
          appErr(`No such skill: ${name}. Use /skills to list them, or /import-skill to add one.`);
          return;
        }
// `raw` is whatever was typed AFTER the skill name, and it is the user's own
        const extra = String(raw || '').trim();
        const prompt = skillPrompt(sk) + (extra ? `\n\n${extra}` : '');
// THE CARD says which skill ran; the USER MESSAGE is what the person typed, if anything.
        addChat({ role: 'skill', text: name, args: extra, _conv: true });
        // `submit` drops an empty prompt, so an activation with no args needs something to send. The body itself
        // is what does the work; this line is only what makes the turn happen.
        await sendPrompt(extra || `Run the ${name} skill.`, { skillBody: prompt });
        return;
      }
      // Check if this is a plugin-registered command.
      if (isPluginCommand(cmd)) {
        const pc = findCommand(cmd);
// NOTE: `pc` comes from the plugin registry, which does NOT carry the
        if (pc && typeof pc.run === 'function') {
// AWAIT the handler: plugins may register an async `run`, and without
          try { await pc.run(raw, { state, cfg, session, h, app, appErr }); }
          catch (e) { appErr(`Plugin command "/${cmd}" failed: ${e.message}`); }
          return;
        }
      }
// An unknown command is sent to the model AS TEXT rather than refused.
      const asTyped = `/${String(cmdRaw || '').replace(/^\/+/, '')}`.trim();
// NO NOTICE, AND NO `sendPrompt`.
      if (state.running && state.agent) {
        state.queued.push(asTyped);
        return;
      }
      await h.sendAsMessage(asTyped);
      return;
    }
  }
}

// Display names for the permission modes. One word each, matching the command
const PERMISSION_LABEL = { ask: 'Ask', yolo: 'Yolo', auto: 'Auto' };
function setPermission(state, mode) { state.mode = mode; }

// The shortcuts hncode dispatches itself, as tokens in the same vocabulary the keybindings


const BUILTIN_KEYS = new Set([
  'c-c',   // interrupt / quit
  'c-b',   // background a running Bash command
  'c-d',   // exit on an empty composer
  'c-l',   // expand the plugin log block
  'c-o',   // expand tool output and diffs
  'c-p',   // command palette
  'c-r',   // reload the current session from disk
  'c-s',   // steer the running turn
  'c-t',   // expand/collapse the todo panel
  'c-v',   // paste
  'c-y',   // the full, scrollable output/reply viewer (was Ctrl+E, see the key handler)
  'c-x',   // (reserved; Ctrl+Shift+X is paste-and-run)
  'c-s-c', // copy the selection or last answer
  'c-s-v', // paste as a bracketed paste
  'c-s-m', // hold to dictate into the composer
  'c-up', 'c-down',   // scroll the output area
  'escape',
  'tab', 's-tab',
  'enter', 'newline',
  'up', 'down', 'left', 'right',
  'home', 'end', 'pgup', 'pgdn',
]);


// Is `p` inside the workspace (or one of the extra directories added via
export function isInWorkspace(state, p) {
  if (!p) return false;
  let abs;
  try { abs = path.resolve(state.cwd || state.workspace || process.cwd(), p); } catch { return false; }
  try { abs = fs.realpathSync(abs); } catch { /* may not exist yet (a new file) */ }
  const roots = [state.cwd || state.workspace, ...(state.addDirs || [])].filter(Boolean);
  for (const root of roots) {
    let r;
    try { r = fs.realpathSync(root); } catch { r = path.resolve(root); }
    const rel = path.relative(r, abs);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
  }
  return false;
}

/** The config for SIDE work, /btw, /recap. Uses `secondaryModel` when it resolves, */
function secondaryModelCfg(cfg) {
  const name = cfg && cfg.secondaryModel;
  if (!name) return cfg;
  if (!(cfg.raw && cfg.raw.models && cfg.raw.models[name])) return cfg;
  try { return resolveModelArg(cfg, name) || cfg; }
  catch { return cfg; }
}

/** Ask one side question, streaming the reply into the docked box. */
export async function askSideQuestion(state, cfg, question, repaint) {
  // The repaint is INJECTED rather than imported: renderSoon lives inside startTUI
  // (it owns the frame timer), and this function is called from dispatch() too.
  const paint = typeof repaint === 'function' ? repaint : (() => {});
  const modelCfg = secondaryModelCfg(cfg);
  const panel = state.btwPanel || (state.btwPanel = { turns: [], model: '', reasoning: false });
  const turn = {
    prompt: String(question || '').trim(),
    answer: '',
    thinking: '',
    phase: 'running',
  };
  panel.turns.push(turn);
  panel.model = modelCfg.model || cfg.model;
  // A new question means the user wants to SEE it, so any scrollback is dropped.
  state.btwScroll = 0;
  paint();

// Only the reading tools are exposed; a call to anything else is refused at the
  const sideCfg = {
    ...modelCfg,
    toolFilter: SIDE_RO_TOOLS,
    sideThreadTools: SIDE_RO_TOOLS,
    noDelegation: true,
    maxOutputTokens: cfg.maxOutputTokens,
  };
  try {
    if (!state.sideThread) {
      state.sideThread = new SideThread({
        basePrompt: ((cfg.systemPrompt && String(cfg.systemPrompt).trim()) || SYSTEM_PROMPT)
          + (needsThinkingTags(cfg) ? `\n\n${THINKING_TAGS_INSTRUCTION}` : ''),
        tools: SIDE_RO_TOOLS,
        model: modelCfg.model || cfg.model,
      });
    }
    const payload = state.sideThread.payload(turn.prompt);
    // The Agent loop, not a bare request: a side question may READ a file to answer,
    // and only the loop can run a tool.
    const sideAgent = new Agent({
      cfg: sideCfg,
      messages: payload,
      onApproval: async (toolName) => sideToolAllowed(toolName),
      onEvent: (e) => {
        if (e.type === 'data' && e.text) { turn.answer += e.text; paint(); }
        if (e.type === 'think' && e.text) { turn.thinking += e.text; paint(); }
      },
    });
    await sideAgent.run();
    turn.answer = String(turn.answer).trim();
    if (!turn.answer) {
      turn.error = 'The side question came back empty.';
      turn.phase = 'failed';
    } else {
      turn.phase = 'done';
      state.sideThread.record(turn.prompt, turn.answer);
    }
  } catch (e) {
    turn.error = `Side question failed: ${e.message}`;
    turn.phase = 'failed';
  }
  paint();
  return turn;
}

// Record a Ctrl+A approval on the SESSION, not on config. Kept as a thin wrapper
function approveForSession(state, toolName, args) {
  if (!state) return;
  state.sessionApprovals = rememberApproval(state.sessionApprovals, toolName, args);
}

// Decide whether a tool call stays inside the workspace. Anything we cannot PROVE
// is inside asks the user: that is the safe default for YOLO.
function isInsideWorkspace(state, toolName, args) {
  if (!args || typeof args !== 'object') return false;
  switch (toolName) {
    // Path-taking tools: check the path argument.
    case 'Read': case 'Write': case 'Edit': case 'FileLines': case 'Glob': case 'Grep':
      return isInWorkspace(state, args.path || args.file_path || args.dir || state.cwd);
    case 'Bash': {
// A shell command can touch anything, so it is only auto-approved when every
      const cmd = String(args.command || '');
      const cwd = args.cwd || state.cwd;
      if (args.cwd && !isInWorkspace(state, args.cwd)) return false;
      if (isDestructiveCommand(cmd)) return false;
      return commandPathsAreInside(state, cmd, cwd);
    }
    default:
      // Unknown tool: ask, never widen the auto-approve surface by accident.
      return false;
  }
}

// The destructive / read-only verdicts live in shell-safety.js: they need a real

// The destructive / read-only verdicts live in shell-safety.js: they need a real
function isDestructiveCommand(cmd) {
  return shellIsDestructiveCommand(cmd);
}
export function isReadOnlyCommand(cmd) {
  return shellIsReadOnlyCommand(cmd);
}

/** The rows a reasoning block draws. Exported for the test that an EMPTY block draws */
export function makeThinkingLineForTest(state, msg) {
  return messageLines(msg, (state && state.termCols) || 80, (state && state.cwd) || process.cwd(), false, 0, 0, false,
    (state && state.shimmerEdge) || (state && state.cfg && state.cfg.shimmerEdge));
}

/** Add one display-only row to `session.transcript`, or extend the open reasoning block. */
export function appendTranscriptRow(list, anchor, row, pending) {
  const last = list[list.length - 1];
  if (last && last.anchor === anchor && row.role === 'thinking'
      && last.row && last.row.role === 'thinking' && last.row.pending) {
    last.row.text = row.text || '';
    last.row.pending = pending;
    return true;
  }
  list.push({ anchor, ts: Date.now(), row: { ...row, pending } });
  return false;
}


// True when every absolute / parent-relative path mentioned in the command lies
// inside the workspace. Relative paths are resolved against the command's cwd.
function commandPathsAreInside(state, cmd, cwd) {
  const s = String(cmd || '');
  // Absolute (Windows drive or POSIX) and explicit parent-relative paths.
  const tokens = s.match(/(?:[A-Za-z]:[\\/]|\/|\.\.?[\\/])[^\s"'|;&<>)]*/g) || [];
  for (const tok of tokens) {
    // Skip URL-ish and flag-ish tokens.
    if (/^(https?:)?\/\//.test(tok)) continue;
    const cleaned = tok.replace(/[\\/]+$/, '');
    if (!cleaned) continue;
    if (!isInWorkspace(state, path.resolve(cwd || state.cwd, cleaned))) return false;
  }
  // A `cd` that leaves the workspace is not routine either.
  const cds = s.match(/\bcd\s+([^\s;&|]+)/gi) || [];
  for (const c of cds) {
    const target = c.replace(/^\s*cd\s+/i, '').trim();
    if (target && !isInWorkspace(state, path.resolve(cwd || state.cwd, target))) return false;
  }
  return true;
}
/** Drop an effort level the CURRENT model does not offer. */
function dropUnsupportedEffort(state, cfg) {
  const keep = String(state.effort || '');
  if (!keep || keep === 'off') return;
  let levels = null;
  try { levels = effortOptions(cfg, cfg.model); } catch { return; }
// A MODEL WITH NO THINKING CONTROL TAKES NO LEVEL EITHER. An empty list means `effortOptions` knows this model
  if (!Array.isArray(levels) || !levels.length) {
    state.effort = 'off';
    state.reasoning = false;
    cfg.effort = '';
    return;
  }
  if (levels.includes(keep)) return;
  state.effort = 'off';
  state.reasoning = false;
  cfg.effort = '';
}

function applyModel(state, cfg, next) {
  cfg.model = next.model; cfg.innerModel = next.innerModel; cfg.provider = next.provider;
  cfg.baseUrl = next.baseUrl; cfg.endpoint = next.endpoint; cfg.apiKey = next.apiKey; cfg.protocol = next.protocol;
// Carry the resolved context window over too. resolveProvider/resolveModelArg
  if (next.maxContextTokens != null) cfg.maxContextTokens = next.maxContextTokens;
  state.model = cfg.model; state.provider = cfg.provider;
  state.modelLabel = modelLabel(cfg) || cfg.model || '';
  state.seenThinking = false;
// Switching models changes the WINDOW, so the percentage has to be recomputed
  state.ctxMax = cfg.maxContextTokens || state.ctxMax;
  state.ctxPercent = usagePercent(state.ctxTokens || 0, state.ctxMax);
// Prices belong to the MODEL, so the session's cost is re-priced on a switch.
  dropUnsupportedEffort(state, cfg);

  refreshCost(state, cfg);
  try { if (cfg.model) rememberModel(cfg.model); } catch {}
}

function setEffort(state, cfg, value) {
  state.effort = value;
  state.reasoning = !!value && value !== 'off';
  // `auto` is a GRADE, not a mode: it still asks the model to think, with a budget
  // resolved per request. Only `off` clears the grade.
  cfg.effort = state.reasoning ? value : '';
// WRITE IT DOWN, or the choice dies with the process.
  try { setConfigString('effort', cfg.effort || 'off'); } catch { /* read-only config: the in-memory value still applies */ }
}

function registerProvider(state, cfg, h, name, baseUrl, apiKey, protocol, typeLabel, known, catalogId) {
  addProvider(name, { base_url: baseUrl, api_key: apiKey, protocol, known, catalog: catalogId });
  cfg.raw.providers = cfg.raw.providers || {};
  cfg.raw.providers[name] = {
    base_url: baseUrl || undefined, api_key: apiKey || undefined, protocol,
    known: !!known, catalog: catalogId || undefined,
  };
  applyModel(state, cfg, resolveProvider(cfg, name));
  h.notice(`Provider added: ${name} (${typeLabel}) → ${hncodeConfigFile()}`, 'info');
  fetchAndRegisterModels(state, cfg, name, h);
}

async function fetchAndRegisterModels(state, cfg, providerName, h) {
  const p = (cfg.raw.providers || {})[providerName] || {};
  const baseUrl = p.base_url || p.baseUrl || '';
  if (!baseUrl) return;
  h.notice(`Discovering models for ${providerName}…`, 'info');
  const models = await fetchModels({ baseUrl, apiKey: p.api_key || p.apiKey || '', protocol: p.protocol || 'openai' });
  if (!models.length) { h.notice(`No models discovered for ${providerName} (endpoint unreachable or empty).`, 'error'); return; }

  cfg.raw.models = cfg.raw.models || {};
  // Snapshot what this provider had, so the merge below can keep fields the source does not report.
  const prevByKey = new Map();
  for (const key of Object.keys(cfg.raw.models)) {
    if (key.split('/')[0] !== providerName) continue;
    prevByKey.set(key, cfg.raw.models[key]);
    delete cfg.raw.models[key];
  }

  const kept = [];
  for (const m of models) {
    const key = modelKey(providerName, m.id);
    // Merge over the SNAPSHOT: the live entries were just deleted, so reading them yields undefined and
    // the merge folds nothing: every field the source omits (context_length, pricing) would be wiped.
    const entry = mergeRefreshedModelEntry(providerName, m, prevByKey.get(key));
    cfg.raw.models[key] = entry;
    kept.push({ ...entry, id: m.id });
  }
  // Rewrite the provider's TOML blocks from that list. `addModel` appends one block per model and returns
  // early when one already exists, so calling it here left the removed entries on disk.
  try { replaceProviderModels(providerName, kept); } catch { /* the in-memory list is still correct */ }
  h.notice(`Discovered ${models.length} models for ${providerName}. Use /model to pick one.`, 'info');
}

// Merge ONE refreshed model's data over its previous config entry.
export function mergeRefreshedModelEntry(providerName, m, prev) {
  const src = m || {};
  const lim = src.limit || {};
  const p = prev || {};
  const {
    contextLength: pCtx, context_window: pCtxW, max_context_size: pCtxMax,
    maxTokens: pMaxTok, maxOutputTokens: pMaxOut, displayName: pDisplay,
    ...rest
  } = p;
  const ctxLen = src.contextLength || lim.context
    || rest.context_length || pCtx || pCtxW || pCtxMax;
  const maxOut = src.maxOutputTokens || lim.output || rest.max_output_tokens || pMaxOut;
  const maxTok = src.maxTokens || rest.max_tokens || pMaxTok;
  const display = src.display || rest.display_name || pDisplay;
// Thinking levels: models.dev reasoning_options is the ONLY source of graded
  const efforts = src.efforts || effortsFromReasoning(src.reasoningOptions) || rest.efforts;
  // The source said true/false -> its value (an explicit `false` must win over an
  // old `true`). The source was silent -> keep what the entry had.
  const reasoning = src.reasoning === true ? true
    : (src.reasoning === false ? false : rest.reasoning);
  // Pricing: only DEFINED fields overwrite, so a partial (or absent) cost report
  // cannot blank out prices the entry already carries.
  const costFields = Object.fromEntries(
    Object.entries(costEntry(costFromCatalog(src.cost))).filter(([, v]) => v !== undefined),
  );
  return {
    ...rest, // everything else the entry carried (ownedBy, custom keys …)
    provider: providerName,
    model: src.id,
    display_name: display,
    context_length: ctxLen,
    max_tokens: maxTok,
    max_output_tokens: maxOut,
    reasoning,
    efforts: efforts || undefined,
    ownedBy: src.ownedBy || rest.ownedBy,
    ...costFields,
  };
}

// Ctrl+R in /provider: re-discover the selected provider's model list. Two cases:
async function refreshProviderModels(state, cfg, providerName, h) {
  if (!providerName || providerName.startsWith('＋')) return;
  const p = (cfg.raw.providers || {})[providerName] || {};
  const baseUrl = p.base_url || p.baseUrl || '';
  const protocol = p.protocol || 'openai';
  const apiKey = p.api_key || p.apiKey || '';
  h.notice(`Refreshing models for ${providerName}…`, 'info');

// SOURCE decides where models come from:
  const knownFlag = p.known === true ? true
    : (p.known === false ? false : null);
  const catalogId = p.catalog || providerName;
  let catModels = {};
  if (knownFlag !== false) {
    try {
      const catalog = await fetchCatalog();
      const catEntry = catalog ? catalog[catalogId] : null;
      if (catEntry && catEntry.models) catModels = catEntry.models;
    } catch { /* catalog is optional */ }
  }
  const catIds = Object.keys(catModels);
  const inCatalog = catIds.length > 0;

  let merged;
  if (inCatalog) {
// The provider IS in models.dev, and the catalog already carries the model
    merged = catIds.map((id) => {
      const m = catModels[id] || {};
      return {
        id,
        display: m.name || id,
        limit: m.limit || {},
        reasoning: m.reasoning,
        reasoningOptions: m.reasoning_options,
        // Pricing, so a refresh does not silently DROP the cost data the first
        // install wrote: the entries are replaced wholesale below.
        cost: m.cost,
      };
    });
  } else {
    // Custom / self-hosted provider not in the catalog: the only source is the
    // endpoint's own /v1/models.
    let list = [];
    if (baseUrl) {
      try { list = await fetchModels({ baseUrl, apiKey, protocol }); } catch { list = []; }
    }
    if (!list.length) {
      h.notice(`No models found for ${providerName} (not in the catalog and the endpoint reported none).`, 'error');
      return;
    }
    merged = list;
  }

  cfg.raw.models = cfg.raw.models || {};
// Replace this provider's entries: SNAPSHOT the current ones first (the merge
  const prevByKey = new Map();
  for (const key of Object.keys(cfg.raw.models)) {
    if (key.split('/')[0] !== providerName) continue;
    prevByKey.set(key, cfg.raw.models[key]);
    delete cfg.raw.models[key];
  }
  const persisted = [];
  for (const m of merged) {
    const key = modelKey(providerName, m.id);
    const entry = mergeRefreshedModelEntry(providerName, m, prevByKey.get(key));
    cfg.raw.models[key] = entry;
    // The file write gets the SAME merged values: persisting the raw fetch would
    // re-wipe on disk what the merge just preserved in memory.
    persisted.push({
      id: m.id,
      display_name: entry.display_name,
      contextLength: entry.context_length,
      maxTokens: entry.max_tokens,
      maxOutputTokens: entry.max_output_tokens,
      reasoning: entry.reasoning,
      efforts: entry.efforts,
      cost: {
        input: entry.cost_input,
        output: entry.cost_output,
        cacheRead: entry.cost_cache_read,
        cacheWrite: entry.cost_cache_write,
      },
    });
  }
// Persist the REPLACEMENT so the refresh survives a restart. Without this the
  try { replaceProviderModels(providerName, persisted); }
  catch (e) { h.notice(`Refreshed in memory, but writing config failed: ${e.message}`, 'error'); }
  // If the active model belonged to this provider, re-resolve so the status line
  // and the next turn see the refreshed values.
  if (cfg.provider === providerName) applyModel(state, cfg, resolveProvider(cfg, providerName));
  h.notice(`Refreshed ${merged.length} model(s) for ${providerName} (saved).`, 'info');
}

function buildMarkdown(session) {
  const parts = [`# ${session.title || session.id || 'hncode session'}`, ''];
  for (const m of (session.messages || [])) {
    const who = m.role === 'user' ? '**User**' : m.role === 'assistant' ? '**Assistant**' : `**${m.role}**`;
    parts.push(`${who}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '', null, 2)}`);
    if (m.toolCalls && m.toolCalls.length) {
      for (const tc of m.toolCalls) parts.push(`- tool: ${tc.name}(${JSON.stringify(tc.args || {})})`);
    }
  }
  return parts.join('\n');
}

// ---- key tokenizer (raw bytes -> tokens) ----
export function tokenize(str) {
  const out = [];
  let i = 0;
  while (i < str.length) {
    const c = str[i];
    if (c === ESC && str.startsWith('\x1b[200~', i)) {
      const end = str.indexOf('\x1b[201~', i + 6);
      if (end === -1) break;
      out.push({ paste: str.slice(i + 6, end) });
      i = end + 6;
      continue;
    }
    if (c === ESC) {
      // `CSI code;modifiers:event-type u`: the event type is 1 press, 2 repeat, 3 release. Terminals that do not
      // send it omit the `:n`, which is why it is optional.
      const ku = /^\x1b\[(\d+)(?:;(\d+))?(?::(\d+))?u/.exec(str.slice(i));
      if (ku) {
        const cp = parseInt(ku[1], 10);
        const mod = ku[2] ? parseInt(ku[2], 10) - 1 : 0;
        const shift = (mod & 1) !== 0, alt = (mod & 2) !== 0, ctrl = (mod & 4) !== 0;
        const eventType = ku[3] ? parseInt(ku[3], 10) : 1;
// THE ONE RELEASE THAT IS REPORTED. Dictation is a HOLD: the key going down opens the
        if (eventType === 3) {
          const ch = ctrlLetter(ku[1] ? parseInt(ku[1], 10) : 0);
          if (ctrl && shift && ch === 'm') out.push({ key: 'c-s-m-up' });
          i += ku[0].length;
          continue;
        }
        // `held` is true only for the terminal's auto-repeat. A caller that accelerates on a held key uses it; two
        // quick taps arrive as two presses and stay two steps.
        const held = eventType === 2;
// BOTH MODIFIERS MEAN "NEW LINE, NOT SEND". Shift+Enter is the habit from most editors and Ctrl+Enter the
        if ((cp === 13 || cp === 10) && (shift || ctrl)) {
          out.push(held ? { key: 'newline', held: true } : { key: 'newline' });
          i += ku[0].length; continue;
        }
        if (cp === 13 || cp === 10) {
          out.push(held ? { key: 'enter', held: true } : { key: 'enter' });
          i += ku[0].length; continue;
        }
        if (cp === 9) { out.push({ key: shift ? 'shift-tab' : 'tab' }); i += ku[0].length; continue; }
        if (cp === 27) { out.push({ key: 'escape' }); i += ku[0].length; continue; }
        if (cp >= 0xE05F && cp <= 0xE06D) { i += ku[0].length; continue; }
        if (!ctrl && !alt && cp >= 32) {
          out.push(held ? { ch: String.fromCodePoint(cp), held: true } : { ch: String.fromCodePoint(cp) });
          i += ku[0].length; continue;
        }
// Ctrl+Arrow comes as `CSI 1;5A|B|C|D` and is handled by `csiName` above, like the plain arrows.
        if (ctrl && shift && !alt) {
// Ctrl+Shift+<letter> needs its own token. Collapsing it into 'c-<x>'
          const ch = ctrlLetter(cp);
// `held` TRAVELS WITH THE TOKEN. A key held down arrives once as a press and then
          if (ch) { out.push(held ? { key: 'c-s-' + ch, held: true } : { key: 'c-s-' + ch }); i += ku[0].length; continue; }
        }
        if (ctrl && !alt) {
          const ch = ctrlLetter(cp);
          if (ch) { out.push({ key: 'c-' + ch }); i += ku[0].length; continue; }
        }
        i += ku[0].length; continue;
      }
// KITTY GRAPHICS REPLY. The terminal acknowledges an upload with its own APC:
      if (str[i + 1] === '_') {
        const end = str.indexOf('\x1b\\', i + 2);
        if (end === -1) break;          // incomplete: wait for the rest
        out.push({ kittyReply: str.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
      if (str[i + 1] === '[') {
        if (str[i + 2] === '<') {
          const mm = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(str.slice(i));
          if (!mm) break;
          const btn = parseInt(mm[1], 10);
          const mcol = parseInt(mm[2], 10);
          const mrow = parseInt(mm[3], 10);
          const press = mm[4] === 'M';
// SGR encodes the modifiers in the button parameter: 4 = Shift, 8 = Meta, 16 = Ctrl. Ctrl is
          const ctrl = (btn & 16) === 16;
          if ((btn & 64) === 64) {
            out.push({ key: (btn & 1) ? 'wheeldown' : 'wheelup', col: mcol, row: mrow, ctrl });
          } else if (press && (btn & 3) === 0 && (btn & 32) === 0) {
            out.push({ key: 'mousedown', button: 'left', col: mcol, row: mrow, ctrl });
          } else if (press && (btn & 32) === 32 && (btn & 3) === 3) {
            out.push({ key: 'mousehover', col: mcol, row: mrow, ctrl });
          } else if (press && (btn & 32) === 32) {
            out.push({ key: 'mousemove', button: 'left', col: mcol, row: mrow, ctrl });
          } else if (!press && (btn & 3) === 0) {
            out.push({ key: 'mouseup', button: 'left', col: mcol, row: mrow, ctrl });
          } else if (press && (btn & 3) === 2) {
            out.push({ key: 'rightclick', col: mcol, row: mrow, ctrl });
          }
          i += mm[0].length;
          continue;
        }
        let j = i + 2;
        while (j < str.length && (str[j] >= '0' && str[j] <= '9' || str[j] === ';' || str[j] === ':')) j++;
        if (str[j] === '?') { j++; while (j < str.length && (str[j] >= '0' && str[j] <= '9' || str[j] === ';' || str[j] === ':')) j++; }
        const fin = str[j];
        if (fin === undefined || !/[A-Za-z~]/.test(fin)) break;
        const rawParams = str.slice(i + 2, j);
        const params = (rawParams.match(/^\d+/) || [''])[0];
// Modifier: the 2nd `;`-separated parameter, 1-based (`;2` = Shift, `;5`
        const modStr = (rawParams.match(/;(\d+)/) || [])[1];
        const mod = modStr ? parseInt(modStr, 10) - 1 : 0;
        const shift = (mod & 1) !== 0, ctrl = (mod & 4) !== 0;
// ALT: xterm's modifier bit 2 (value 2). Alt+Arrow is a real chord: the fast
        const alt = (mod & 2) !== 0;
        const base = csiName(params, fin);
// THREE STATES, NOT A BOOLEAN. `undefined` means the terminal did not report an event type at all: a
        const evStr = (rawParams.match(/:(\d+)/) || [])[1];
        const eventType = evStr ? parseInt(evStr, 10) : undefined;
        const modTag = (key) => {
          if (eventType === 3) return null;
          if (eventType === undefined) return { key };
          return eventType === 2 ? { key, held: true } : { key };
        };
        // ALT+ARROW gets its own token before the shift/ctrl cases: a plain arrow would collide
        // with the composer's vertical move, and Alt is neither Shift nor Ctrl.
        if (alt && !shift && !ctrl && ['up', 'down', 'left', 'right'].includes(base)) {
          const tok = modTag('m-' + base);
          if (tok) out.push(tok);
          i = j + 1;
          continue;
        }
        if (shift && !ctrl && ['up', 'down', 'left', 'right', 'home', 'end'].includes(base)) {
          const tok = modTag('shift-' + base);
          if (tok) out.push(tok);
          i = j + 1;
          continue;
        }
// Ctrl+Arrow. Without this the modifier was dropped and Ctrl+Up arrived as
        if (ctrl && !shift && ['up', 'down', 'left', 'right', 'home', 'end'].includes(base)) {
          const tok = modTag('c-' + base);
          if (tok) out.push(tok);
          i = j + 1;
          continue;
        }
        const plain = modTag(base);
        if (plain) out.push(plain);
        i = j + 1;
      } else if (str[i + 1] === 'O') {
        // SS3: the application-cursor form of the arrows and function keys.
        const f = str[i + 2];
        if (f === undefined) break;
        const ss3 = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end',
          P: 'f1', Q: 'f2', R: 'f3', S: 'f4' }[f];
        out.push({ key: ss3 || 'escape' });
        i += 3;
      } else {
        // `ESC <printable>` is Alt+that key. A second ESC stays a plain Escape.
        const altNext = str[i + 1];
        if (altNext && altNext >= '!' && altNext <= '~') {
          out.push({ key: 'alt-' + altNext.toLowerCase() });
          i += 2;
          continue;
        }
        out.push({ key: 'escape' });
        i++;
      }
    } else if (c === '\r') {
      out.push({ key: 'enter' });
      i++;
      if (str[i] === '\n') i++;
    }
    else if (c === '\n') { out.push({ key: 'newline' }); i++; }
    else if (c === '\t') { out.push({ key: 'tab' }); i++; }
    else if (c === '\x03') { out.push({ key: 'c-c' }); i++; }
    else if (c === '\x02') { out.push({ key: 'c-b' }); i++; }
    else if (c === '\x04') { out.push({ key: 'c-d' }); i++; }
    else if (c === '\x0f') { out.push({ key: 'c-o' }); i++; }
    else if (c === '\x14') { out.push({ key: 'c-t' }); i++; }
    else if (c === '\x13') { out.push({ key: 'c-s' }); i++; }
// Ctrl+V arrives as the raw control byte 0x16 (terminals do not wrap it in a
    else if (c === '\x16') { out.push({ key: 'c-v' }); i++; }
    // Ctrl+X is the same story: raw 0x18. Ctrl+Shift+X comes through the CSI-u
    // path above as `c-s-x` on terminals that report modified keys.
    else if (c === '\x18') { out.push({ key: 'c-x' }); i++; }
    // Backspace must be matched BEFORE the general Ctrl rule below: 0x08 is also
    // the "Ctrl+H" code, and terminals send it for Backspace.
    else if (c === '\x7f' || c === '\x08') { out.push({ key: 'backspace' }); i++; }
// Every other Ctrl+<letter> arrives as the raw byte 0x01-0x1A (A-Z). Without
    else if (c >= '\x01' && c <= '\x1a') { out.push({ key: 'c-' + String.fromCharCode(c.charCodeAt(0) + 96) }); i++; }
    else { out.push({ ch: c }); i++; }
  }
  return { tokens: out, rest: str.slice(i) };
}
// Lower-case letter (or space) a control-key code point stands for, else null.
export function ctrlLetter(cp) {
  if (cp >= 97 && cp <= 122) return String.fromCharCode(cp);
  if (cp >= 65 && cp <= 90) return String.fromCharCode(cp + 32);
  if (cp === 32) return ' ';
  return null;
}
export function csiName(params, fin) {
  if (fin === 'A') return 'up';
  if (fin === 'B') return 'down';
  if (fin === 'C') return 'right';
  if (fin === 'D') return 'left';
  if (fin === 'F') return 'end';
  if (fin === 'H') return 'home';
  if (fin === 'Z') return 'shift-tab';
  if (fin === '~') {
    const n = parseInt(params || '0', 10);
    if (n === 1 || n === 7) return 'home';
    if (n === 3) return 'delete';
    if (n === 4 || n === 8) return 'end';
    if (n === 5) return 'pageup';
    if (n === 6) return 'pagedown';
    return 'escape';
  }
  return 'escape';
}

// One turn: from the caller's text to the settled transcript.
export async function runTurn(deps, text, opts = {}, viewArg) {
  const { state, cfg, session, host, spawn } = deps;
  const sessHost = host;
// `dispatch` needs the terminal-side surface (notice, openPanel, …); the headless caller
  const cmdHost = deps.cmdHost || host;
  const viewCur = viewArg || deps.view;
// THE SESSION'S FOLDER, not the process's. `Agent` resolves every tool path against
  if (session && session.workspace) {
    cfg.workspace = session.workspace;
    if (state) state.workspace = session.workspace;
  }
// Drop any compaction row left dangling by an interrupted turn so the next
    const asSystem = !!opts.asSystem;
// `bubbleText` overrides the row drawn in the transcript. A SKILL activation has
    const bubble = opts.bubbleText != null ? opts.bubbleText : text;
    if (!asSystem && String(bubble).trim()) viewCur.addChat({ role: 'user', text: bubble, _conv: true });
    // REMEMBER THE LAST REAL PROMPT, so `/retry` can replay it after a failed or interrupted turn
    // without the user typing it again. A `asSystem` turn (capture, goal continuation) is not one.
    if (!asSystem && String(bubble).trim() && !opts._replay) {
      state._lastPrompt = { text: String(bubble), at: Date.now() };
      state._promptFailed = false;
    }
    // Fresh buffer for this turn's plan-tag split (see appendAssistant).
    state._planBuf = '';
    // THE METER IS LIVE AGAIN. It is frozen when a turn ends, so that a figure the reader is still looking at does
    // not decay to nothing behind them; a new turn is what unfreezes it.
    state._tokFrozen = false;
// A message the user JUST SENT should always bring the newest content into
    state.scroll = 0;
    dropScrollPin(state);   // jump to the tail: reseed the anchor on paint
// Should THIS turn produce the session title? Decided BEFORE the user message
    const TITLE_ATTEMPT_LIMIT = 3;
    if (state.titleAttempts == null) state.titleAttempts = 0;
    const needsTitle = !!session && cfg.autoTitle !== false
      && !session.title && state.titleAttempts < TITLE_ATTEMPT_LIMIT;
    state.titleAttempts++;
// AUTOMATIC NAMING IS OFF, so nothing else will ever name this session. The user still
    if (session && cfg.autoTitle === false && !session.title) {
      const fallback = sess.titleFromPrompt(text);
      if (fallback) {
        session.title = fallback;
        try { sess.saveSession(session); } catch { /* cosmetic */ }
        writeWindowTitle(session, process.stdout);
      }
    }
    state.running = true;
    // Pick the Working… wording ONCE for this turn, so it does not change while
    // the gradient loops. The next turn picks a new one.
    state.workMsg = WORKING_MESSAGES[Math.floor(Math.random() * WORKING_MESSAGES.length)];
    state.rounds = (state.rounds || 0) + 1;
    state._stepsBase = state.steps || 0;
    state._turnSteps = 0;
    // AUTOLEARN counts this turn's tool calls; a fresh turn starts at zero so a below-threshold
    // turn cannot accumulate into a later one.
    state._turnToolCalls = 0;
// Re-base the start animation to THIS instant and paint immediately.
    state.startAnim = { start: Date.now() };
    state.pulseStart = null;
    viewCur.render();
    if (session) session.rounds = state.rounds;
// The system message is pinned to the front and is NOT persisted to the
    const basePrompt = (cfg.systemPrompt && String(cfg.systemPrompt).trim()) || SYSTEM_PROMPT;
    let sysText = basePrompt;

    if (needsThinkingTags(cfg)) {
      sysText += '\n\n' + THINKING_TAGS_INSTRUCTION;
    }

    // APPEND rather than replace: the safer of the two prompt knobs, and the one to reach
    // for when the built-in prompt already does most of what you want.
    if (cfg.appendSystemPrompt && String(cfg.appendSystemPrompt).trim()) {
      sysText += '\n\n' + String(cfg.appendSystemPrompt).trim();
    }

// THE AFFINITY IS NOT INJECTED HERE ANY MORE. It rides in the `<env>` block on the turn's last
    if (!asSystem && cfg.magicKeywords !== false) {
      const active = keywordTools(cfg);
      const hit = matchKeywords(String(text || ''), active);
      if (hit.length) {
        sysText += '\n\n' + keywordInstructions(hit);
        // SAID OUT LOUD, because a hidden instruction the reader cannot see is indistinguishable from the model
        // behaving oddly. A notice names what fired and can be turned off with `magic_keywords = false`.
        try { viewCur.note(`magic keyword: ${hit.join(', ')}`); } catch { /* a notice must not break a turn */ }
      }
    }
// PLAN MODE (/plan): tell the model what to PRODUCE. The tool filter alone
    if (state.plan) {
      sysText += '\n\n' + PLAN_MODE_INSTRUCTION;
      if (cfg.planInstructions && String(cfg.planInstructions).trim()) {
        sysText += '\n\n' + String(cfg.planInstructions).trim();
      }
    }
    // SWARM MODE (/swarm): push the model toward parallel decomposition.
    if (state.swarm) {
      sysText += '\n\n' + SWARM_MODE_INSTRUCTION;
      if (cfg.swarmInstructions && String(cfg.swarmInstructions).trim()) {
        sysText += '\n\n' + String(cfg.swarmInstructions).trim();
      }
    }
    // FOCUS MODE has no built-in instruction: the tool filter IS its behaviour: so this
    // is the only place to say anything about it.
    if (state.focus && cfg.focusInstructions && String(cfg.focusInstructions).trim()) {
      sysText += '\n\n' + String(cfg.focusInstructions).trim();
    }
// VIBE MODE (/vibe): the top-level session becomes a DIRECTOR over persistent workers instead of
    if (state.vibe) sysText += '\n\n' + VIBE_MODE_INSTRUCTION;
// AUTORESEARCH (/autoresearch): the experiment loop's protocol and current state, injected
    if (state.autoresearch && state.autoresearch.active) {
      sysText += '\n\n' + iterationPrompt(state.autoresearch);
    }
// AUTOLEARN: the standing guidance, present only while the mode is armed (config.toml
    if (cfg.autolearn && state.autolearn !== false) sysText += '\n\n' + autolearnGuidance();
    const personal = readPersonalPrompt(state.workspace || cfg.workspace);
    if (personal) {
      sysText += '\n\n' + personal;
    }
// Agent memory: notes the model wrote for itself in earlier sessions (the
    const memory = readMemory(state.workspace || cfg.workspace);
    if (memory) {
      sysText += '\n\n' + memory;
    }

    const availableSkills = listSkills().filter((s) => s.name);
    if (availableSkills.length) {
      const listed = availableSkills
        .map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`)
        .join('\n');
      sysText += '\n\n' + [
        '# Skills',
        '',
        'Reusable procedures installed for this machine. Each is invoked by name and then supplies its own',
        'instructions. Use the ActivateSkill tool when one fits the work in front of you; the user can also call',
        'them directly with /skill:<name>.',
        '',
        listed,
      ].join('\n');
    }
// OUTPUT STYLE (/output-style): a form-of-reply instruction read from a file,
    if (state.outputStyle && state.outputStyle.body) {
      sysText += '\n\n' + styleReminder(state.outputStyle);
    }
// THE TASK LIST: the model's own working state, re-stated each turn.
    const openTodos = (state.todos || []).filter((t) => t && t.status !== 'done');
    if (openTodos.length) {
      sysText += '\n\n' + '<todo-list>\nYour task list. Keep exactly one item in progress, and '
        + 'update it with the TodoList tool as you go.\n\n'
        + renderTodos(openTodos) + '\n</todo-list>';
    }
// AGENTS.md: the PROJECT's own instructions, read fresh each turn like the
const agents = readAgentsMd(state.cwd || state.workspace || cfg.workspace, state.workspace || cfg.workspace);
    if (agents) {
      sysText += '\n\n' + agents;
    }
    let messages = [{ role: 'system', content: sysText }];
    // Mixin seam: let plugins rewrite the assembled system prompt before the turn.
    try { sysText = await runPatch('systemPrompt', { text: sysText }, (c) => c.text); messages = [{ role: 'system', content: sysText }]; } catch (e) { console.error('[hncode-plugin] systemPrompt patch error:', e.message); }
// A skill body is injected as its OWN system message so it reaches the model
    if (opts.skillBody) messages.push({ role: 'system', content: opts.skillBody });
    if (session.messages && session.messages.length) {
      for (const m of session.messages) {
        if (m.role === 'system') continue;
        // Drop an assistant message carrying neither content nor toolCalls: the
        // residue of an old bug.
        if (m.role === 'assistant'
            && !(typeof m.content === 'string' && m.content.trim())
            && !(Array.isArray(m.toolCalls) && m.toolCalls.length)) {
          continue;
        }
        messages.push(m);
      }
    }
// The approved-plan handoff arrives as a SYSTEM message: it is an instruction
    const argsText = opts.bubbleText != null ? String(opts.bubbleText).trim() : '';
    const isSkill = opts.bubbleText != null;
    if (asSystem) messages.push({ role: 'system', content: text });
    else if (isSkill && !argsText) { /* body-only activation: nothing for the user turn */ }
    else messages.push({ role: 'user', content: opts.modelText != null ? opts.modelText : (argsText || text) });

    if (cfg.injectTime !== false || cfg.injectPlace !== false || cfg.affinity !== 'off') {
      cfg._affinityText = cfg.affinity === 'off' ? '' : (AFFINITY_INSTRUCTIONS[cfg.affinity] || AFFINITY_INSTRUCTIONS.friendly);
      const { timeEnvBlock } = await import('./agent.js');
      // The affinity part is stable for the whole session, so it goes ON the first user
      // message and stays byte-identical across turns: inside the prompt cache. The time
      // and place parts ride on the LAST user message, after the cache boundary.
      if (cfg.affinity && cfg.affinity !== 'off' && !messages.some((m) => m && m._stableEnv)) {
        const firstUser = messages.findIndex((m) => m && m.role === 'user');
        if (firstUser >= 0) {
          messages[firstUser] = {
            ...messages[firstUser],
            _stableEnv: true,
            content: `${messages[firstUser].content}\n\n<env>Affinity — ${AFFINITY_INSTRUCTIONS[cfg.affinity] || AFFINITY_INSTRUCTIONS.friendly}</env>`,
          };
        }
      }
      if (cfg.injectTime !== false || cfg.injectPlace !== false) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i] && messages[i].role === 'user' && !messages[i]._stableEnv) {
            messages[i] = {
              ...messages[i],
              content: `${messages[i].content}${timeEnvBlock({
                time: cfg.injectTime !== false,
                place: cfg.injectPlace !== false,
              })}`,
            };
            break;
          }
        }
      }
    }

// What the TEAM has said to the lead since the last turn.
    const teamName = leadTeam();
    if (teamName) {
      try {
        const inbox = teamMod.formatLeadInbox(teamName, { mark: true });
        if (inbox) messages.push({ role: 'user', content: `<team-inbox>\n${inbox}\n</team-inbox>` });
      } catch { /* a missing roster must not fail the turn */ }
    }

// Only the conversation is persisted; the system message does not go into the
    state.turnSystemPrompt = sysText;
// The user's message is on disk before the agent has done anything. A crash
    try { sess.saveSessionSoon(session); } catch { }

// Called at every step boundary. `messages` is the array the agent appends to,
    function persistTurnProgress(list) {
      if (!session || !Array.isArray(list)) return;
      session.messages = list.filter((m) => m.role !== 'system');
      session.rounds = state.rounds || session.rounds;
      session.steps = state.steps || session.steps;
      session.todos = state.todos || session.todos;
      session.mode = state.mode || session.mode;
// THE GOAL IS TURN-SPANNING STATE, saved at the same cadence: the agent (or the user) can
      session.objective = String(state.objective || '');
      session.goalPaused = !!state.goalPaused;
      session.goalOwner = String(state.goalOwner || 'agent');
// WHERE THE CONTEXT WENT TRAVELS WITH THE SESSION. `/context` computed the breakdown on
      try {
// THE SAME PRICING THE STATUS BAR USES, including the assembled system prompt: it is
        const sys = typeof state.turnSystemPrompt === 'string' ? state.turnSystemPrompt : '';
        const priced = sys ? [{ role: 'system', content: sys }, ...session.messages] : session.messages;
        const b = contextBreakdown({ messages: priced }, cfg);
        session.ctxBreakdown = {
          byRole: b.byRole, countByRole: b.countByRole,
          toolDefTokens: b.toolDefTokens, toolCount: b.toolCount,
        };
      } catch { /* a breakdown is a nicety; the save must land */ }
// `saveSessionSoon`: this runs at every STEP boundary, which makes it the hottest save in the program. The
      try { sess.saveSessionSoon(session); } catch { }
    }

// Focus is a ONE-TURN mode: it narrows the toolset for the turn the user set it
    const focusAtTurnStart = !!state.focus;
// PTC MODE WINS OVER EVERY OTHER FILTER. It exists to make a specific promise: "every tool call goes through
    if (state.ptcMode) {
      cfg.toolFilter = ['PTC'];
    } else if (state.vibe) {
      // VIBE MODE: the director reads and verifies but does not edit. Worker-control tools plus the
      // read set; Agent stays so a directory can start a persistent worker.
      cfg.toolFilter = ['Read', 'Grep', 'Glob', 'FileLines', 'TodoList', 'Agent', 'AgentList',
        'AgentMessage', 'AgentInterrupt', 'AgentClose', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskWait'];
    } else if (state.plan) {
      cfg.toolFilter = ['Read', 'Grep', 'Glob'];
    } else if (state.focus) {
      cfg.toolFilter = ['Read', 'Write', 'Edit', 'Bash'];
    } else {
      cfg.toolFilter = undefined;
    }

// Outside-the-workspace access is NO LONGER implied by the permission mode.
    const mode = state.mode || 'ask';
    cfg.allowExternal = sessHost.externalAllowed();
    // AskUserQuestion reads this to refuse in auto mode. Set here so the FIRST
    // tool call of the turn already sees it, onApproval re-syncs it live after.
    cfg.permissionMode = mode;


    // Approval callback: called before every tool execution
    const onApproval = async (toolName, args) => {
// A CALLER WITH ITS OWN FRONT END ANSWERS FIRST. `deps.onApproval` is how a resident server
      if (typeof deps.onApproval === 'function') return await deps.onApproval(toolName, args);
      // Read the mode LIVE: /permission, /yolo and /auto can change while the
      // turn runs, and the decision must follow the CURRENT setting.
      const cur = state.mode || 'ask';
// Keep the TOOL LAYER in step with the LIVE state. Agent snapshots cfg into
      if (state.agent && state.agent.ctx) {
        state.agent.ctx.allowExternal = sessHost.externalAllowed();
        state.agent.ctx.permissionMode = cur;
      }



      // Standing rules, session grants, the safe-tool list and the three modes are ONE decision, in
      // permission-gate.js: the headless run asks the same question and must get the same answer.
      const verdict = decideApproval({
        mode: cur, toolName, args, rules: cfg.permissions, sessionApprovals: session.sessionApprovals,
      });
      if (verdict === 'deny') {
        viewCur.err(`${toolName} is blocked by a permission rule (deny).`);
        return false;
      }
      if (verdict === 'allow') return true;
      return new Promise((resolve) => {
        let desc = '';
        if (args && typeof args === 'object') {
          const keyArgs = args.path || args.file_path || args.pattern || args.command || args.url || args.query || '';
          desc = String(keyArgs).split('\n')[0].slice(0, 120);
        }
        
        // Lines to display. A Bash command (or any long argument) is shown in
        // FULL: collapsing it hid exactly what the user must review.
        const detail = [];
        const rawArg = (args && typeof args === 'object')
          ? (args.command || args.cmd || args.pattern || args.path || args.file_path || args.url || args.query || null)
          : null;
        if (typeof rawArg === 'string' && rawArg.length) {
          for (const ln of rawArg.replace(/\r\n/g, '\n').split('\n')) detail.push(ln);
        }
        // The prompt must NOT touch the composer: the user may already be typing,
        // and only Enter/Esc belong to the prompt.
        state.approvalPending = { toolName, args, desc, resolve, detail };
        fireHook('PermissionRequest', { toolName, toolArgs: args, prompt: desc }, state.workspace || cfg.workspace);
        fireHook('Notification', { type: 'permission_prompt', toolName, prompt: desc }, state.workspace || cfg.workspace);
        viewCur.render();
      });
    };
    
    // Seed the agent with the persisted list: Agent() otherwise starts from an
    // empty todoState, which wiped the panel on every new turn.
    cfg.todoState = state.todos || [];
// AskUserQuestion bridge: the tool calls ctx.askQuestion(questions, ctx) and
    cfg.askQuestion = (questions, ctx) => {
      // A CALLER WITH ITS OWN FRONT END ANSWERS. Without this a question blocks on a keypress
      // that a headless caller can never deliver, and the turn waits out its timeout.
      if (typeof deps.askQuestion === 'function') return deps.askQuestion(questions, ctx);
      return new Promise((resolve) => {
      state.question = {
        items: questions,
        index: 0,
        sel: 0,
        picked: new Set(),
        answers: {},
// Free-text state. `editing` is null | 'other' | 'supplement' and says
        editing: null,
        editingText: '',
        // Caret position (character index) inside the free-text buffer. Lets
        // Left/Right move within the field instead of only appending at the end.
        editingCaret: 0,
        otherText: '',
        supplement: '',
      resolve: (answers) => resolve(answers),
    };
    // FOCUS THE FIRST QUESTION if it is free text: it has one row and that row is a field.
    {
      const q0 = questions && questions[0];
      if (q0 && q0.freeText) {
        state.question.editing = 'other';
        state.question.editingText = '';
        state.question.editingCaret = 0;
      }
    }
// THE READER IS ELSEWHERE. A question blocks the turn until a person answers, and in
    if (cfg.turnNotify !== false) {
      try {
        notifyDesktop({
          title: tr('tui.notify.question.title', 'hncode: waiting for your answer'),
          body: tr('tui.notify.question.body', 'A question needs your choice before the turn can continue.'),
        });
      } catch { /* a notification must never fail a turn */ }
    }
      // An aborted turn must not leave the dialog stranded on screen.
      const sig = ctx && ctx.signal;
      const onAbort = () => {
        if (state.question && state.question.resolve === resolve) {
          state.question = null;
          resolve({});
          viewCur.render();
        }
      };
      if (sig) {
        if (sig.aborted) { onAbort(); return; }
        sig.addEventListener('abort', onAbort, { once: true });
      }
      viewCur.render();
      });
    };
// Open a file-history turn BEFORE the agent can write anything (file-history.js):
    if (session) beginTurn(session.id);
    const agent = new Agent({
// maxSteps omitted: the agent loop is uncapped (see agent.js).
      cfg: {
        ...cfg,
        swarm: !!state.swarm,
        tasks: (state.tasks = state.tasks || {}),
// The team tools reach the rest of the world through `ctx` (see tools/team.js), and
        spawnTeammates: spawn,
// A FRESH EPOCH GIVES THE PROVIDER A DIFFERENT CACHE KEY, which is the whole of what /fresh does. Suffixed
        sessionId: cacheSessionKey(session, cfg),
        // THE EXPERIMENT RECORD rides into the tool ctx, which Agent builds by spreading cfg.
        // Without it the Autoresearch tool sees no experiment and every action answers "mode off".
        autoresearch: state.autoresearch || null,
        // STREAM RULES: the Agent checks every text/thinking/tool delta against these before it
        // reaches the transcript, so a reply that breaks a project rule is aborted mid-stream.
        ttsr: state.ttsr || null,
      },
      messages, onApproval,
      // Shell hooks are re-read per turn so an edit to hooks.json (or a /hooks
      // change) takes effect on the next message without restarting.
      hookConfig: loadHooks(cfg.workspace).hooks,
      onEvent: (e) => {
// TELL THE HOST FIRST. `sessHost.onEvent` is the seam a non-terminal front end
        try { sessHost.onEvent(e); } catch { /* a subscriber must not break the turn */ }
// Everything the MODEL streams counts toward the tok/s meter: reasoning
        const tokTimes = state._tokTimes || (state._tokTimes = []);
        if (e.text) {
          const now = Date.now();
          // The meter's unit is "tokens that arrived at this instant", so it wants the same
          // unrounded measure the counter uses: otherwise the rate and the total disagree.
          for (let k = 0, t = estimateTokens(e.text); k < t; k++) tokTimes.push(now);
        }
// Tool-call ARGUMENTS are model output too (a Write's content, a long
        if (e.type === 'tool_args' && e.chunk) {
          const now = Date.now();
          for (let k = 0, t = estimateTokens(e.chunk); k < t; k++) tokTimes.push(now);
// The same chunk already feeds the tok/s meter: a Write's content is model output,
          sessHost.countOutputTokens(estimateTokensFloat(e.chunk));
        }

        if (e.type === 'step_start') {
          state._turnSteps = (state._turnSteps || 0) + 1;
          state.steps = (state._stepsBase || 0) + state._turnSteps;
          if (session) session.steps = state.steps;
// THE GAUGE MOVES WITH EVERY STEP, not only when the provider answers.
          if (!state.ctxReportedOnce) {
            state.ctxTokens = estimateMessagesTokens(messages, cfg) + (cfg.toolDefTokens || 0);
            state.ctxPercent = usagePercent(state.ctxTokens, state.ctxMax || cfg.maxContextTokens || 1);
          }
// Persist at every step boundary, not only at turn end. `messages` is the
          persistTurnProgress(messages);
          viewCur.renderSoon();
          return;
        }
        if (e.type === 'compacting') {
// The compaction shows up on the WORKING ROW, not as a transcript block. It is a state of
          const stale = state.compactionMsg;
          if (stale && state.chat.indexOf(stale) >= 0 && stale.phase !== 'running') {
            const idx = state.chat.indexOf(stale); if (idx >= 0) state.chat.splice(idx, 1);
          }
          state.compacting = true;
          // Cleared so nothing tries to settle a block that was never added.
          state.compactionMsg = null;
          viewCur.renderSoon();
          return;
        }
        if (e.type === 'compacted') {
// THE FIGURE AFTER COMPACTION IS THE TRUTH, whoever computed it. This used to skip it
          sessHost.noteCtxAfterShrink(e.after);
// Compaction is over, so the Working row goes back to a rotating phrase.
          state.compacting = false;
          state.workMsg = WORKING_MESSAGES[Math.floor(Math.random() * WORKING_MESSAGES.length)];
          {
            const KEEP = 240;   // rows, not messages: a tool call expands into several
            if (state.chat.length > KEEP * 2) {
              const dropped = state.chat.length - KEEP;
              state.chat = state.chat.slice(-KEEP);
              // A scroll position counted from the bottom stays valid; a selection is in absolute rows and does not.
              state.selection = null;
              state._metrics = null;
              dropScrollPin(state);
              state._trimmedAt = dropped;
            }
          }
          // The transcript keeps a RECORD of what happened, with the token counts: that is
          // information, not state, and it is what Ctrl+O expands to show the summary.
          viewCur.addChat({
            role: 'compaction', phase: 'done',
            tokensBefore: e.before, tokensAfter: e.after, text: e.summary || '',
// HOW MUCH OF THE DISPLAYED TRANSCRIPT WENT WITH IT, so the row can say where the earlier conversation
            trimmed: state._trimmedAt || 0,
          });
          state.compactionMsg = null;
          viewCur.renderSoon();
          return;
        }
        if (e.type === 'compaction_cancelled') {
// Nothing was trimmed. TWO paths land here and they need different words:
          state.compacting = false;
          state.compactionMsg = null;
          viewCur.addChat({ role: 'compaction', phase: 'cancelled', reason: e.reason || '' });
          viewCur.renderSoon();
          return;
        }
        if (e.type === 'incomplete') {
          // Orange: this is a warning, not ordinary system output.
          viewCur.addChat({ role: 'warn', text: `Stopped: ${e.reason}. The task may be unfinished — send another message to continue.` });
          return;
        }
        if (e.type === 'data') {
          // A token arrived, so the turn is not stalled. Stamped here rather than in the paint path
          // because the paint path cannot tell "slow" from "quiet": only the events can.
          state.lastTokenAt = Date.now();
// Feed the answer text into the paced buffer instead of painting it. The
          sessHost.applyStreamOps(sessHost.streamBuf.pushText(e.text));
// Every stream of model output counts, through ONE helper so a fourth stream
          sessHost.countOutputTokens(estimateTokensFloat(e.text));
          viewCur.renderSoon(); return;
        }
        if (e.type === 'context') {
// Live context gauge: the agent reports the estimated request size once per step, so the

          sessHost.setCtxTokens(Number(e.tokens) || 0, null, { fromEstimate: true });
          viewCur.renderSoon(); return;
        }
        if (e.type === 'usage') {
// that /usage and /cost report, and persisted with the session so a
          if (!state.usage) state.usage = {};
          state.usage = addUsage(state.usage, e.usage);
          if (session) session.usage = state.usage;
          state.lastUsage = e.usage;
// The gauge is NOT updated here. `usage.input` is what the provider charged, and it has caused
          if (e.usage && Number.isFinite(e.usage.output)) {
            state.turnOutputSettled = (state.turnOutputSettled || 0) + e.usage.output;
            state.turnOutputEstimate = 0;
            state.turnOutputTokens = state.turnOutputSettled;
          }
          if (e.usage && Number.isFinite(e.usage.input) && e.usage.input > 0) {
// `input` is the whole prompt; `cached` breaks out how much of it was a cache hit. Measured:
            const reported = e.usage.input;
            sessHost.setCtxTokens(reported, null, { reported: true });
// ..AND ONTO DISK, so a restart starts from the real size rather than the estimate.
            try { sessHost.persistState(); } catch { /* a failed save must not disturb the turn */ }
          }
          refreshCost(state, cfg);
          viewCur.renderSoon(); return;
        }
        if (e.type === 'think') {
          state.seenThinking = true;
// Reasoning goes through the SAME buffer as the answer, so both are paced
          sessHost.applyStreamOps(sessHost.streamBuf.pushReasoning(e.text));
          // Reasoning is output the model paid for, and it arrives BEFORE the answer: 
          // leaving it out meant the row sat at zero through the longest part of a turn.
          sessHost.countOutputTokens(estimateTokensFloat(e.text));
          viewCur.renderSoon(); return;
        }
        if (e.type === 'ttsr') {
// A STREAM RULE FIRED: the partial reply is being discarded and retried with the rule
          sessHost.flushStream();
          viewCur.addChat({
            role: 'warn',
            text: `rule "${e.rule}" matched${e.matched ? `: ${String(e.matched).slice(0, 80)}` : ''} — response discarded, retrying`,
          });
          viewCur.renderSoon();
          return;
        }
        if (e.type === 'aborted' || e.type === 'stopped') {
          sessHost.flushStream();
          const t = findLastIn(state.chat, (m) => m.role === 'thinking' && m.pending);
          if (t) t.pending = false;
          let interruptedTool = false;
          for (const m of state.chat) {
            if (m.role === 'tool' && m.pending) { m.pending = false; m.failed = true; interruptedTool = true; }
          }
          // A user interrupt is not a finished turn: no desktop cue, and no advisor
          // ghost from a step the user chose to stop.
          state._userInterrupted = true;
          state._lastAdvisorNote = null;
          state.chat.push({ role: 'aborted', text: C.red + (interruptedTool ? 'interrupted (command stopped)' : 'interrupted') + C.reset });
          viewCur.render();
          return;
        }
        if (e.type === 'steer') {
          // The agent injected a steered message into the running turn.
          const qm = findLastIn(state.chat, (m) => m.role === 'queued' && m.text === e.text)
            || findLastIn(state.chat, (m) => m.role === 'queued');
          if (qm) qm.role = 'steer';
          const qi = state.queued.indexOf(e.text);
          if (qi >= 0) state.queued.splice(qi, 1);
          // The steered message just left the queue: push the new list to the web
          // queue pane immediately, or it lags until the next whole-status sync.
          try { viewCur.pubStatusField('queued', [...state.queued]); } catch { /* best-effort */ } 
          viewCur.renderSoon();
          return;
        }
        if (e.type === 'tool_start') {
// A RUNNING TOOL IS WORK, NOT A STALL. An `npm install` that takes a minute produces no tokens
          state.hasActiveTools = true;
          state.lastTokenAt = Date.now();
          sessHost.flushStream();
          sessHost.settleThinking();
          // PREWALK HANDOFF: the first implementation tool is where planning ends. One switch per arm.
          if (isImplementationTool(e.name) && prewalkArmed(state, cfg)) {
            const fromModel = cfg.model || '';
            const into = prewalkTarget(cfg);
            const switched = typeof agent.switchModel === 'function' ? agent.switchModel(into) : null;
            state.prewalkUsed = true;
            if (switched) {
              state.prewalkFrom = state.prewalkFrom || fromModel;
              state.prewalkInto = into;
              if (session) {
                session.prewalkUsed = true;
                session.prewalkFrom = state.prewalkFrom;
                session.prewalkInto = into;
                session.model = cfg.model;
              }
              state.model = cfg.model;
              state.provider = cfg.provider;
              state.modelLabel = modelLabel(cfg) || cfg.model || '';
              if (switched.maxContextTokens) state.ctxMax = switched.maxContextTokens;
              state.ctxPercent = usagePercent(state.ctxTokens, state.ctxMax || 1);
              try { sessHost.persistState(); } catch { /* best-effort */ }
              viewCur.addChat({
                role: 'system',
                text: `Prewalk — planning done on ${fromModel || 'this model'}; implementation continues on ${into}.`,
              });
            }
          }
// A tool call means the model finished this step's reasoning and is now
          const dup = state.chat.some((m) => m.role === 'tool' && m.pending && m.id === e.id);
          if (!dup) {
            state.chat.push({ role: 'tool', toolName: e.name, toolArgs: {}, pending: true, id: e.id, streamContent: '', startAt: Date.now(), _conv: true });
          }
          viewCur.renderSoon();
        } else if (e.type === 'tool_args') {
          const entry = findLastIn(state.chat, (m) => m.role === 'tool' && m.pending && m.id === e.id);
          if (entry) {
// Incremental scan: each chunk is parsed ONCE and the parse state
            if (!entry._argStream) entry._argStream = createArgStream();
            feedArgStream(entry._argStream, e.chunk);
            // Track the key argument as it streams so "Using Bash (cmd)" shows
            // the command DURING the run rather than only once it has finished.
            entry.toolArgs = { ...(entry.toolArgs || {}), ...entry._argStream.pairs };
            entry._cache = null;   // the argument is part of the rendered line
            if (entry.toolName === 'Write') {
              entry.streamContent = argStreamValue(entry._argStream, 'content');
              // Incremental line count so the preview's "… N more lines" note is
              // exact without re-scanning the whole content every frame.
              entry._streamLineCount = argStreamLineCount(entry._argStream, 'content');
            }
          }
          viewCur.renderSoon(); return;
        } else if (e.type === 'tool_output') {
          // Live output from a running tool (Bash): append it to the matching
          // "Using …" row so the command's output is visible before it finishes.
          const entry = findLastIn(state.chat, (m) => m.role === 'tool' && m.pending && m.id === e.id)
            || findLastIn(state.chat, (m) => m.role === 'tool' && m.pending);
          if (entry) {
            // shipped over SSE on every patch, so leaving it unbounded grew the
            // chunk. Only the tail is ever displayed.
            entry.liveOutput = tailChars(
              (entry.liveOutput || '') + e.chunk,
              LIVE_OUTPUT_MAX_CHARS,
            );
// A swarm streams per-agent lines as they land, each NAMING its agent:
            if (entry.toolName === 'AgentSwarm' && Array.isArray(entry.swarmMembers)) {
              const lines = String(entry.liveOutput).split('\n');
              for (const line of lines) {
                let m = /^\[#(\d+)\] started$/.exec(line);
                if (m) {
                  const mem = entry.swarmMembers[Number(m[1]) - 1];
                  if (mem && mem.phase === 'queued') { mem.phase = 'working'; mem.ratio = 0; }
                  continue;
                }
                m = /^\[#(\d+)\] progress (\d+)$/.exec(line);
                if (m) {
                  const mem = entry.swarmMembers[Number(m[1]) - 1];
                  const pct = Number(m[2]) / 100;
                  if (mem && mem.phase !== 'completed') {
                    mem.phase = 'working';
                    mem.ratio = Math.max(0, Math.min(1, pct));
                  }
                  continue;
                }
                m = /^\[#(\d+)\] finished(?: \[\d+\/\d+\])?$/.exec(line);
                if (m) {
                  const mem = entry.swarmMembers[Number(m[1]) - 1];
                  if (mem) { mem.phase = 'completed'; mem.ratio = 1; }
                }
              }
            }
            viewCur.renderSoon();
          }
          return;
        } else if (e.type === 'tool_use') {
          const entry = findLastIn(state.chat, (m) => m.role === 'tool' && m.pending && m.id === e.id)
            || findLastIn(state.chat, (m) => m.role === 'tool' && m.pending && m.toolName === e.name);
          if (entry) {
            entry.toolArgs = { ...(entry.toolArgs || {}), ...(e.args || {}) };
// AgentSwarm: turn the args into a live member list so the progress
            if (e.name === 'AgentSwarm') {
              fireHook('SubagentStart', { description: (e.args && e.args.description) || '', items: (e.args && e.args.items) || [] }, state.workspace || cfg.workspace);
              const a = entry.toolArgs || {};
              entry.swarmDescription = a.description || '';
              entry.swarmModel = a.subagent_type || '';
              if (!entry.swarmMembers && Array.isArray(a.items)) {
                entry.swarmMembers = a.items.map(() => ({ phase: 'queued', ratio: 0, latestText: '' }));
              }
            }
// Edit: build the +/- diff. The tool now reports the text it actually
            if (e.name === 'Edit' && e.args && typeof e.args.old_string === 'string') {
              let startLine = 1;
              try {
                const file = path.isAbsolute(e.args.path || '') ? e.args.path : path.resolve(state.cwd, e.args.path || '');
                const before = fs.readFileSync(file, 'utf8').split(/\r?\n/);
                const at = before.indexOf(String(e.args.old_string).split(/\r?\n/)[0]);
                if (at >= 0) startLine = at + 1;
              } catch { }
              entry.diff = lineDiff(e.args.old_string, e.args.new_string, startLine);
            }
          }
          // The args just changed: repaint so "Using <Tool> (<arg>)" appears
          // as soon as they arrive instead of waiting for the next event.
          viewCur.renderSoon();
        } else if (e.type === 'tool_result') {
// The tool is done, so the stall clock starts again from here. Stamping `lastTokenAt` stops the
          state.hasActiveTools = false;
          state.lastTokenAt = Date.now();
          // AUTOLEARN: count tool results in this turn: a substantial turn is what earns a capture
          // turn. `tool_result` is emitted exactly once per executed call.
          state._turnToolCalls = (state._turnToolCalls || 0) + 1;
          // The command stdin mode pointed at has finished. Staying in it would swallow the next typed line into a
          // dead pipe.
          if (state.stdinMode) {
            state.stdinMode = false;
            for (const m of state.chat || []) if (m._stdinMode) m._stdinMode = false;
            viewCur.note('Command finished — input goes to the model again');
          }
          const entry = findLastIn(state.chat, (m) => m.role === 'tool' && m.pending && m.id === e.id)
            || findLastIn(state.chat, (m) => m.role === 'tool' && m.pending && m.toolName === e.name);
          // A failed run must be visible on the TOOL line too: the status bullet
          // turns red (see messageLines).
          const failedRun = isFailureResult(e.content, e.name);
          if (entry) {
            entry.pending = false; entry.id = undefined; entry.failed = failedRun;
            // HOW LONG THE CALL TOOK, stamped where it becomes knowable. The pair `startAt`/`endedAt` is what the tool
            // line renders as `(10m 1s)` next to the name; a resumed session carries both back.
            entry.endedAt = Date.now();
// The AUTHORITATIVE diff comes from the tool itself (`editDiff`): it
            if (e.editDiff && typeof e.editDiff.old === 'string') {
// The tool reports the change AND the file's own lines around it, so the rows come
              entry.diff = editDiffRows(e.editDiff);
              fireHook('FileChanged', { path: e.editDiff.path || (entry.toolArgs && entry.toolArgs.path), change: 'edit' }, state.workspace || cfg.workspace);
            }
            // Hand the counts to the TOOL row (which keeps `+N -N` next to its
            // name) and the diff to the RESULT row (rendered beneath the `↳`).
            if (entry.diff) entry._diffCounts = entry.diff;
            // A finished swarm has no `↳` dump: the progress block IS the result.
            // Settle every member so the grid and the pip bar read as final.
            if (entry.toolName === 'AgentSwarm' && Array.isArray(entry.swarmMembers)) {
              entry.swarmFailed = failedRun;
              entry.swarmMembers.forEach((mem) => {
                if (mem.phase === 'queued' || mem.phase === 'working' || mem.phase === 'prompting') {
                  mem.phase = failedRun ? 'failed' : 'completed';
                }
                mem.ratio = mem.phase === 'completed' ? 1 : mem.ratio;
              });
            }
          }
// An AgentSwarm is the ONE exception: it has already rendered its own
          const isSwarm = e.name === 'AgentSwarm' && entry && Array.isArray(entry.swarmMembers);
// No diff for Write. A write REPLACES a file rather than editing a span of
          const editHasDiff = !!(entry && entry.diff) && !failedRun;
          const writeSucceeded = e.name === 'Write' && !failedRun;
          const resultMsg = sessHost.normalizeMsg({
            role: 'tool_result',
            text: editHasDiff || writeSucceeded ? '' : e.content,
            failed: failedRun,
            diff: e.name === 'Write' ? undefined : (entry && entry.diff),
// `bodyOnToolRow`: the TOOL row already drew this result's body (a Write
            bodyOnToolRow: e.name === 'Write' && !!(entry && entry.streamContent),
// The path a Read result came from, so the renderer can pick a syntax highlighter for its numbered
            readPath: e.name === 'Read' && entry && entry.toolArgs
              ? (entry.toolArgs.path || entry.toolArgs.file_path || '')
              : '',
            // The tool's NAME, so the renderer can tell a Read from a Bash without looking at the arguments. The
            // result message did not carry it, which is why the Read rows were drawn uncoloured.
            toolName: e.name,
            _conv: true,
});
          if (entry && !isSwarm) {
            const at = state.chat.indexOf(entry);
// Skip any rows already sitting between the call and the transcript
            let ins = at + 1;
            while (ins < state.chat.length && state.chat[ins].role === 'tool_result') ins++;
            state.chat.splice(ins, 0, resultMsg);
            viewCur.render();
          } else if (!isSwarm) {
            viewCur.addChat(resultMsg);
          } else {
            viewCur.render();
          }
// NOTE: queued input is deliberately NOT drained into the running turn
          persistTurnProgress(messages);
// The step just changed files, so refresh the status bar's diff.
          refreshGitInfo(state, { force: true });
        } else if (e.type === 'judge_fallback') {
          // The auxiliary classifier failed; the main request continues with the local auto grade.
          viewCur.addChat({ role: 'system', text: uiText('settings.judgeFallback', { model: e.model || 'unresolved' }) });
          viewCur.renderSoon();
        } else if (e.type === 'error') {
// REMEMBER THAT THIS TURN FAILED, so the goal loop below does not restart it.
          state._turnFailed = true;
          // MARK THE LAST PROMPT AS FAILED, so `/retry` can replay it without the user retyping.
          if (!asSystem) state._promptFailed = true;
          // A tool row left pending by the dead stream must not stay "Using …" forever:
          // settle it the way an abort does, so the transcript shows the call never finished.
          for (const m of state.chat) {
            if (m.role === 'tool' && m.pending) { m.pending = false; m.failed = true; }
          }
          viewCur.addChat({ role: 'tool_result', text: (e.error && e.error.message) || String(e.error) });
        }
        else if (e.type === 'truncation_recovery') {
// The answer hit the output cap mid-way and the agent asked the model to
          viewCur.addChat({ role: 'system', text: `Output limit reached — the answer continues (attempt ${e.attempt}/3).` });
        }
        else if (e.type === 'model_fallback') {
          // THE CHAIN SWITCHED MODELS. Said in the transcript, because the rest of the turn is answered by a
          // different provider at different rates and the reader must be able to see that happened.
          viewCur.addChat({
            role: 'system',
            text: `${e.from || 'the model'} hit a quota wall (HTTP ${e.status}) — continuing on ${e.to}.`,
          });
        }
        else if (e.type === 'advisor_note') {
          const noteText = String(e.text || '').replace(/^(note|concern|blocker):\s*/i, '').trim();
          if (noteText) state._lastAdvisorNote = { severity: e.severity, text: noteText };
        } else if (e.type === 'results_trimmed') {
// Old tool result bodies were replaced by a pointer to disk to shrink the
          viewCur.addChat({ role: 'system', text: `Trimmed ${e.elided} old tool result(s) to free context (${fmtTokens(e.before)} → ${fmtTokens(e.after)}); the removed text is saved on disk. You can modify or disable this feature by using "/auto-trim"` });
// THE GAUGE FOLLOWS THE TRIM. This event carries the size AFTER the pass, and the
          sessHost.noteCtxAfterShrink(e.after);
        }
        else if (e.type === 'todos') {
// A FINISHED list is dropped outright, not stored and hidden.
          const incoming = Array.isArray(e.todos) ? e.todos : [];
          const hadTodos = Array.isArray(state.todos) && state.todos.length > 0;
          state.todos = todosAllComplete(incoming) ? [] : incoming;
          // STAMPED WHEN THE PANEL OPENS so its rows unfold in over PANEL_OPEN_MS instead of
          // appearing at full height; an update to an already-open list does not restart it.
          if (!hadTodos && state.todos.length) state._todoOpenAt = Date.now();
          if (session) session.todos = state.todos;
          try { viewCur.pubStatusField('todos', [...state.todos]); } catch { /* best-effort */ }
        }
        viewCur.render();
      },
    });
    state.agent = agent;
    if (agent.ctx && agent.ctx.tasks) state.tasks = agent.ctx.tasks;
    try { viewCur.pubStatusField('tasks', Object.values(state.tasks || {}).map((t) => ({ id: t.id || t.taskId || '', kind: t.kind || 'bash', status: t.status || 'running', summary: t.summary || t.description || t.prompt || '', startedAt: t.startedAt || t.startAt || 0, agentId: t.agentId || '' }))); } catch { /* best-effort */ } 
    if (agent.ctx) {
      agent.ctx._onBackgroundTaskDone = (task) => {
        if (!task) return;
// kimi-style lifecycle card: bullet colour by phase, a headline naming the kind (agent / bash / question
        const card = backgroundTaskCard(task);
// THE HOST GETS IT WHEN IT CAN. A server-side session draws through `addBackgroundCard`, which carries the
        if (typeof sessHost.addBackgroundCard === 'function') sessHost.addBackgroundCard(card);
        else viewCur.addChat({ role: 'bg_task', card, text: '' });

        if (state.running) return;
        const label = task.status === 'completed' ? 'finished' : String(task.status || 'finished');
        const id = task.taskId || task.id || '';
        const lines = [
          `A background task you started has ${label}${id ? ': ' + id : ''}.`,
        ];
        const what = String(task.description || task.command || '').trim();
        if (what) lines.push(`What it was: ${what}`);
        if (task.exitCode != null) lines.push(`Exit code: ${task.exitCode}`);
        if (task.stopReason) lines.push(`Reason: ${String(task.stopReason).slice(0, 200)}`);
        const outBytes = Number(task._bytes) || 0;
        lines.push(
          outBytes
            ? `Its output is ${Math.round(outBytes / 1024)} KB and has NOT been included here.`
            : 'It produced no output.',
        );
        lines.push('');
        lines.push(
          'Do not guess at the result from the status alone. If the output matters, read it with '
          + `TaskOutput { task_id: "${id}" } — it takes a head_limit. Then decide what to do next: `
          + 'if it finished, summarise the result for the user; if it failed, say why and what you will change.',
        );
        void sessHost.submit(lines.join('\n'));
      };
    }
    await agent.run();
    messages = agent.messages;
    if (agent.ctx && agent.ctx.tasks) state.tasks = agent.ctx.tasks;
    state.agent = null;
    try { viewCur.pubStatusField('tasks', Object.values(state.tasks || {}).map((t) => ({ id: t.id || t.taskId || '', kind: t.kind || 'bash', status: t.status || 'running', summary: t.summary || t.description || t.prompt || '', startedAt: t.startedAt || t.startAt || 0, agentId: t.agentId || '' }))); } catch { /* best-effort */ } 
    const liveThink = findLastIn(state.chat, (m) => m.role === 'thinking' && m.pending);
    if (liveThink) liveThink.pending = false;
    // A run that ends for any reason can leave a tool row pending: the stream died,
    // a fallback lost the call, or the loop broke. Settle them all so no row keeps
    // saying "Using …" after the turn is over.
    for (const m of state.chat) {
      if (m.role === 'tool' && m.pending) { m.pending = false; m.failed = true; }
    }
// The first turn also names the session. It runs HERE: after the answer is
    if (needsTitle) {
      try {
        await sessHost.generateTitle(text, { makeTitle: sessHost.makeTitle });
      } catch (e) {
        // Best effort: the session stays unnamed and a later turn retries, because the guard
        // above is `!session.title`.
        try { viewCur.note && viewCur.note(`could not name the session: ${(e && e.message) || e}`); } catch { /* the UI itself */ }
      }
    }


// ---- PLAN MODE: finalize the plan and ask to proceed --------------------
    let approvedPlan = null;
    if (state.plan) {
// Clearing the buffer is what makes the rest of this block correct, and it was
      sessHost.flushStream();
      const lastAssistant = findLastIn(state.chat, (m) => m.role === 'assistant' && (m.text || '').trim());
      // Prefer what arrived on the wire; fall back to scanning the prose for the
      // case where the tags were split across bubbles.
      const streamedPlan = findLastIn(state.chat, (m) => m.role === 'plan');
      const planText = (streamedPlan && String(streamedPlan.text).trim())
        || extractPlan(lastAssistant ? lastAssistant.text : '');
      if (planText) {
        // Make sure the bubble holds the final, complete text, and drop any
        // leftover tag remnants from the prose.
        if (streamedPlan) streamedPlan.text = planText;
        else viewCur.addChat({ role: 'plan', text: planText });
        if (lastAssistant) {
          lastAssistant.text = String(lastAssistant.text).replace(/<\/?plan>/gi, '').trim();
// This is a REPLACEMENT, not an append, so the length-based render-cache
          lastAssistant._cache = null;
          if (!lastAssistant.text.trim()) {
            const i = state.chat.indexOf(lastAssistant);
            if (i >= 0) state.chat.splice(i, 1);
          }
        }
// ask / yolo -> the user decides; auto -> approved without asking, which
        const cur = state.mode || 'ask';
        let outcome = cur === 'auto' ? 'approve' : await new Promise((resolve) => {
          state.planPending = { plan: planText, resolve };
          viewCur.render();
        });
        state.planPending = null;
        if (outcome === 'edit') {
// Let the user revise the plan before it is executed. The editor is
          const edited = await new Promise((resolve) => {
            sessHost.openEditor({
              title: 'Review plan — edit before executing',
              text: planText,
              caretRow: 0,
              caretCol: 0,
              onSave: (value) => resolve(String(value || '').trim()),
              onCancel: () => resolve(null),
            });
            viewCur.render();
          });
          if (edited) {
            // Keep the on-screen bubble in sync with the edited text.
            const bubble = findLastIn(state.chat, (m) => m.role === 'plan');
            if (bubble) { bubble.text = edited; bubble._cache = null; }
            approvedPlan = edited;
            outcome = 'approve';
          } else {
            outcome = 'keep';
          }
        }
        if (outcome === 'approve') {
          approvedPlan = planText;
          // Persist the approved plan next to the project so it survives the
          // session and can be reviewed with the change, or handed to an issue.
          try {
            const saved = savePlan(planText, state.workspace || cfg.workspace);
            if (saved.ok) viewCur.addChat({ role: 'system', text: `Plan saved: ${saved.path}` });
          } catch { /* persistence is best-effort */ }
        }
      }
    }

    // Same formula as everywhere else: messages PLUS the tool schemas.
    const approx = estimateMessagesTokens(messages, cfg) + (cfg.toolDefTokens || 0);
    if (!state.ctxReportedOnce) state.ctxTokens = approx;
    state.ctxMax = cfg.maxContextTokens || state.ctxMax;
    // Same rule as the resume path: once a provider has reported a size, the percentage comes from that
    // number, not from the estimate. Computing it from `approx` here made the row show `874k/1M` beside 73%.
    state.ctxPercent = usagePercent(state.ctxTokens, state.ctxMax);
    // `session.messages` now holds the full request, system prompt included, so the bar
    // reads the real text from here on and the turn-scoped copy must not be counted too.
    state.turnSystemPrompt = null;
// THE CLOCK IS NOT PART OF THE CONVERSATION. It is appended to the user's message on the
    {
      const { stripEnvBlock } = await import('./agent.js');
      session.messages = messages
        // THE PROMPT IS REBUILT EVERY TURN, so storing it would keep a stale copy of the
        // instructions: and a tool definition: in the middle of the transcript.
        .filter((m) => m && m.role !== 'system' && !m._timestamp)
        .map((m) => (m && m.role === 'user' && typeof m.content === 'string'
          ? { ...m, content: stripEnvBlock(m.content) }
          : m));
    }
    session.rounds = state.rounds;
    session.steps = state.steps;
    if (Number.isFinite(state.ctxTokens) && state.ctxTokens > 0) {
      session.ctxTokens = state.ctxTokens;
      session.ctxMax = state.ctxMax;
      session.ctxReportedOnce = !!state.ctxReportedOnce;
    }
    session.rounds = state.rounds;
    session.steps = state.steps;
    // The todo list is part of the session's visible state: persist it here
    // too, so resuming (or `hncode -c`) brings the panel back.
    session.todos = state.todos || [];
    session.objective = String(state.objective || '');
    session.goalPaused = !!state.goalPaused;
    session.goalOwner = String(state.goalOwner || 'agent');
// Focus is one turn: the turn it was set for has now ended, so it goes off. Done
    if (focusAtTurnStart) state.focus = false;
    session.focus = !!state.focus;
    // PTC mode PERSISTS, unlike focus: it is not a one-turn narrowing, it is a decision about how this session
    // works, and the user set it deliberately.
    session.ptcMode = !!state.ptcMode;
    session.swarm = !!state.swarm;
    // Advisor ghost frequency counters (codex turn_tips rules): track turns and
    // schedule the next allowed showing, so the suggestion stays a scarce resource.
    state._turnsCompleted = (state._turnsCompleted || 0) + 1;
    if (state._advisorGhostShown && state._advisorGhostShownFor !== state._turnsCompleted) {
      state._advisorGhostNextTurn = state._turnsCompleted + 3;   // at least every third turn
      state._advisorGhostShown = 0;                               // window consumed
    }
    if (state._advisorGhostShown) state._advisorGhostShownFor = state._turnsCompleted;
// The turn's token totals, so a resumed session keeps the running cost rather
    session.usage = state.usage || {};
    sess.saveSessionSoon(session);
    const turnMs = state.turnStart ? Date.now() - state.turnStart : 0;
// The live row is `<phrase> <gray>[<time> | <tokens>]`. At the end we keep the same row
    const wordFrom = String(state.workMsg || WORKING_MESSAGES[0]);
    state.finishAnim = {
      start: Date.now(),
      wordFrom,
      wordTo: 'turn took',
      // The morph renders `[` + word + tail, so the tail is the space after the word, the
      // time, the token count and the closing bracket: nothing else.
      tail: ` ${elapsedTail(turnMs, state.turnOutputTokens)}]`,
    };
    const animStart = Date.now();
    while (Date.now() - animStart < 520) {
      viewCur.render();
      await new Promise((r) => setTimeout(r, 20));
    }
    state.finishAnim = null;
    // Also clear startAnim if it's still active, should be cleared already by composeFrame
    state.startAnim = null;
// The turn is over: everything the model said must be on screen NOW. Draining here
    sessHost.flushStream();
    state.running = false;
    try {
      const times = state._tokTimes || [];
      const cutoff = Date.now() - 1000;
      let n = 0;
      for (let i = times.length - 1; i >= 0 && times[i] >= cutoff; i--) n++;
      if (n > 0) state.tokRate = n;
      state._lastTokRate = state.tokRate || 0;
      state._tokFrozen = true;
    } catch { /* a meter that cannot settle is not worth failing a turn for */ }
// Release the per-message markdown render caches. Each assistant message's
    {
      const KEEP_RECENT = 8;
      const chat = state.chat || [];
      for (let i = 0; i < chat.length - KEEP_RECENT; i++) {
        if (chat[i] && chat[i]._mdCache) chat[i]._mdCache = null;
      }
    }
// The agent may have written or edited files this turn: refresh the git badge
    refreshGitInfo(state, { force: true });

    if (turnMs > 0) {
      state.lastTurnMs = turnMs;
      session.lastTurnMs = turnMs;
      sess.saveSessionSoon(session);
// The turn is on screen but may NOT be on disk. A save failure was silent apart
      const saveErr = sess.lastSaveFailure();
      if (saveErr && saveErr.id === session.id) {
        viewCur.addChat({ role: 'warn', text: `This turn could NOT be saved: ${saveErr.detail}. The conversation is on screen only — see ~/.hncode/session-errors.log.` });
      }
// Same shape the sweep animated into, token count and all.
      viewCur.addChat({ role: 'system', text: `[turn took ${elapsedTail(turnMs, state.turnOutputTokens)}]` });
    }
// THE DESKTOP CUE. A long turn runs while the reader is in another window, so the
    // The desktop cue fires only when the turn is REALLY over: nothing queued, no goal
    // continuing, no capture turn pending: otherwise the next turn starts immediately
    // and the notification lies about the agent being done.
    const goalActive = String(state.objective || '').trim() && !state.goalPaused;
    if (cfg.turnNotify !== false && !state._userInterrupted && !state._turnFailed
      && !state.queued.length && !goalActive) {
      try {
        const name = (session && session.title) || '';
        notifyDesktop({
          title: tr('tui.notify.title', 'hncode: turn finished'),
          body: name
            ? tr('tui.notify.body', '{title} — {time}', { title: name, time: elapsedTail(turnMs, state.turnOutputTokens) })
            : tr('tui.notify.bodyPlain', 'Finished in {time}', { time: elapsedTail(turnMs, state.turnOutputTokens) }),
        });
      } catch { /* a notification must never fail a turn */ }
    }
    viewCur.render();
    if (state.queued.length) {
// Anything still queued was never injected, the turn ended first, so it
      const next = state.queued.shift();
      if (next) { void sessHost.submit(next); }
      // Queue shrank: push the updated list to the web queue pane immediately.
      try { viewCur.pubStatusField('queued', [...state.queued]); } catch { /* best-effort */ }
    }
    const goalNow = String(state.objective || '').trim();
// A FAILED TURN IS NOT A FINISHED ONE, and it must not be restarted.
    const goalApplies = goalNow && !state.goalPaused && !state._turnFailed && !state._userInterrupted
      && !approvedPlan && !state.queued.length
      && !state._goalTurns;                 // set below, so one restart per goal per turn
// A FAILED TURN IS NOT RESTARTED, but the goal STAYS ACTIVE.
    if (goalNow && !state.goalPaused && state._turnFailed) {
      viewCur.addChat({
        role: 'system',
        text: '[goal] not restarted: the turn failed. Fix the cause and send a message — the goal is still active.',
      });
    }
    if (goalApplies) {
      if (state._goalSeen !== goalNow) { state._goalRounds = 0; state._goalSeen = goalNow; }
      state._goalRounds = (state._goalRounds || 0) + 1;
      state._goalTurns = 1;
// ONE LINE IN THE TRANSCRIPT, not the whole instruction. The prompt below is long: it names the goal, says
      viewCur.addChat({
        role: 'system',
        text: `[goal] continuing (${state._goalRounds})`,
      });
      viewCur.render();
      // The prompt names the goal the agent itself wrote, and says what to do when it is done. Without the
      // second half the loop restarts forever: a model with no instruction to clear has no reason to.
      const continueText = [
        'You have an active goal and the turn ended before it was reached.',
        `Goal: ${goalNow}`,
        '',
        'Continue working on it. When the goal is fully met, call the Goal tool with action "clear" so the loop',
        'stops; if it is still not met, keep going.',
      ].join('\n');
// AS A SYSTEM MESSAGE, for the reason above: it is an instruction from the loop, not something the user
      state._goalTurns = 0;
      state._turnFailed = false;
      state._userInterrupted = false;
      void sessHost.runAgent(continueText, { asSystem: true });
    }
// AUTORESEARCH RESTARTS THE TURN THE SAME WAY A GOAL DOES, with one extra condition:
    {
      const ar = state.autoresearch;
      if (ar && ar.active && ar._armResume && !state._turnFailed && !state._userInterrupted
          && !approvedPlan && !state.queued.length) {
        ar._armResume = false;
        ar._iterations = (ar._iterations || 0) + 1;
        viewCur.addChat({ role: 'system', text: `[autoresearch] continuing (iteration ${ar._iterations})` });
        viewCur.render();
        state._goalTurns = 0;
        state._turnFailed = false;
        state._userInterrupted = false;
        try { sessHost.persistState(); } catch { /* best-effort */ }
        void sessHost.runAgent(
          'Continue the autoresearch loop. One iteration per turn: decide a change, run the benchmark with the Autoresearch tool (action run), then log the result honestly (action log). Keep the primary metric as the decision maker.',
          { asSystem: true },
        );
      }
    }
// AUTOLEARN: after a substantial turn, run ONE hidden capture turn so the model can save a
    const goalContinuing = !!(goalNow && !state.goalPaused
      && !state._turnFailed && !state._userInterrupted && !approvedPlan && !state.queued.length);
    const autoresearchContinuing = !!(state.autoresearch && state.autoresearch.active);
    const captureTurn = shouldCapture({
      enabled: !!cfg.autolearn && state.autolearn !== false,
      autoContinue: !!cfg.autolearnAutoContinue,
      toolCalls: state._turnToolCalls || 0,
      minToolCalls: cfg.autolearnMinToolCalls,
      turnFailed: !!state._turnFailed,
      interrupted: !!state._userInterrupted,
      planMode: !!state.plan,
      goalActive: goalContinuing,
      autoresearchActive: autoresearchContinuing,
    });
    if (captureTurn && !state._captureInFlight) {
      state._captureInFlight = true;
      // A HIDDEN TURN: the nudge rides as a system message, not a user bubble, and nothing about it
      // is added to the transcript as something the person said.
      state._goalTurns = 0;
      state._turnFailed = false;
      state._userInterrupted = false;
      state._capturePending = false;
      Promise.resolve(sessHost.runAgent(AUTOLEARN_NUDGE, { asSystem: true }))
        .catch(() => { /* a capture failure must not break the session */ })
        .finally(() => {
          state._captureInFlight = false;
          if (state._capturePending && cfg.autolearn && state.autolearn !== false) {
            state._capturePending = false;
            try { void sessHost.runAgent(AUTOLEARN_NUDGE, { asSystem: true }); } catch { /* best effort */ }
          }
        });
    } else if (captureTurn && state._captureInFlight) {
      state._capturePending = true;
    }
// Approved plan: Plan mode OFF, write tools come back, then re-enter the agent
    if (approvedPlan) {
      state.plan = false;
      session.plan = false;
      sessHost.persistState();
      viewCur.addChat({ role: 'system', text: 'Plan approved — Plan mode is off, executing.' });
      viewCur.render();
// Through the host, for the same reason as `submit` above: `runAgent` is a nested function
      void sessHost.runAgent(PLAN_EXECUTE_PREFIX, { asSystem: true });
    }
}

/** Put a session's name on the terminal window (OSC 0). */
/** Strip what an OSC title must never carry. */
const BIDI_AND_INVISIBLE = /[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]/g;

export function sanitizeTitle(text) {
  let s = String(text == null ? '' : text);
  // Controls first: anything below 0x20 except nothing: a tab reads as noise in a title too: 
  // plus DEL and the C1 range a terminal may act on.
  s = s.replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
  s = s.replace(BIDI_AND_INVISIBLE, '');
  s = s.replace(/\s+/g, ' ').trim();
  // A TITLE THAT STRIPPED TO NOTHING IS NOT A TITLE. Returning a stable placeholder keeps the
  // window bar honest instead of leaving whatever the terminal had before us.
  return s || '';
}

function osc0(stdout, title) {
  try { stdout.write(`\x1b]0;${title}\x07`); } catch { /* cosmetic */ }
}

export function writeWindowTitle(session, stdout) {
  const title = sanitizeTitle((session && session.title) || '');
  osc0(stdout, title || 'Untitled');
}

/** Clear the terminal title on exit, so the window falls back to its own default. */
export function clearWindowTitle(stdout) {
  osc0(stdout, '');
}

// ---- TUI entry point ----
export async function startTUI(opts) {
  const { cfg } = opts;
  // THE UI LANGUAGE, BEFORE ANYTHING IS DRAWN. The first frame already carries command
  // descriptions and hints, so this cannot wait until after the session is restored.
  setUiLang(cfg.lang);
// `let`, and mirrored on `state.session`, because /move REPLACES the session: the command
  let session = opts.session;
// A session whose history could not be read back (see session-recover.js) arrives marked
  if (session && session._unrecoverable) {
    process.stderr.write(
      `hncode: session ${session.id} has no readable history (its file is damaged).\n`
      + 'hncode: starting a new session; the old file is untouched.\n',
    );
    session = null;
  }
  if (!session) {
    session = {
      id: sess.newId(),
      title: '',
      workspace: path.resolve(process.cwd()),
      model: cfg.model,
      createdAt: Date.now(),
      messages: [],
    };
  }

// HOUSEKEEPING: drop prompt-history files whose session no longer exists. One file is written per
  setTimeout(() => {
    try { pruneHistory(sess.listSessionIds()); } catch { /* pruning is housekeeping */ }
  }, 0);

/** The one place the context gauge is set. */
  function setCtxTokens(tokens, max, opts = {}) {
    if (opts.fromEstimate && state.ctxReportedOnce) return;   // a report outranks every estimate
    const n = Math.max(0, Number(tokens) || 0);
    state.ctxTokens = n;
    if (opts.reported) {
      state.ctxReportedOnce = true;
      state.ctxSource = 'provider';
      if (session) { session.ctxTokens = n; session.ctxReportedOnce = true; }
    } else if (opts.fromEstimate) {
      state.ctxSource = 'estimate';
    }
    if (Number.isFinite(max) && max > 0) state.ctxMax = max;
    state.ctxPercent = usagePercent(n, state.ctxMax || 1);
    if (!Array.isArray(state.tokenHistory)) state.tokenHistory = [];
    const h = state.tokenHistory;
    if (h[h.length - 1] !== n) {
      h.push(n);
      if (h.length > 240) h.splice(0, h.length - 240);
    }
  }
/** The history just got SHORTER, so any provider report describes a request that no longer */
  function noteCtxAfterShrink(tokens) {
    state.ctxReportedOnce = false;
    state.ctxSource = 'estimate';
    if (session) {
      session.ctxReportedOnce = false;
// THE SHRUNK FIGURE GOES TO DISK WITH THE SESSION. Only `ctxReportedOnce` was reset
      session.ctxTokens = Math.max(0, Number(tokens) || 0);
      session.ctxMax = state.ctxMax;
    }
    setCtxTokens(Number(tokens) || 0, null, { fromEstimate: true });
    try { sessHost.persistState(); } catch { /* best-effort */ }
  }

  // Set when the config has no model, so the interface can say so without blocking startup.
  let modelMissing = false;

  // FIRST: Ensure model is initialized before restoring session
  if (!cfg.model || !cfg.innerModel) {
    // Model not set yet - use default or prompt user
    if (!cfg.model) {
    // NOT a return: a fresh install has no model yet, and the advice is `/model`: which needs the
    // prompt this function is about to build. Flagged instead, and reported once the TUI is up.
    modelMissing = true;
    }
  }

  const state = makeState({ cfg, session, opts: { ...opts, modelMissing } });
  // Mirror the session on the state so `/move` can rebind ONE binding and have every
  // consumer follow (see `replaceSession`).
  state.session = session;
  // TTSR: load the stream rules once at startup. `/ttsr reload` re-reads them.
  state.ttsr = createTtsr(cfg.workspace || session.workspace || process.cwd());

// SPEECH INPUT, BUILT ON FIRST USE. `Dictation` owns the microphone and the recogniser, so
  let voice = null;
  const ensureVoice = () => {
    if (voice) return voice;
    // The recogniser is told the language the interface is already in: it is far more
    // accurate when it expects the right one, and the user has expressed a preference.
    voice = new Dictation({ lang: cfg.lang === 'zh' ? 'zh-CN' : 'en-US' });
    return voice;
  };
  // The key handler is module-level and cannot see this closure, so it reaches the object
  // through the host it already has.
  state._ensureVoice = ensureVoice;

  cfg.effort = state.reasoning ? state.effort : '';
          // A reload can change the model, so the level needs the same check a switch gets.
          dropUnsupportedEffort(state, cfg);
  // Price the session's restored tokens against the model it is about to use, so
  // /cost and the status badge are right before the first new request.
  refreshCost(state, cfg);
// Restore the selected OUTPUT STYLE by NAME, re-reading its file: the body may
  if (cfg.outputStyle) {
    const s = findStyle(cfg.outputStyle, state.cwd);
    if (s) state.outputStyle = s;
    else notice(`Output style "${cfg.outputStyle}" no longer exists — /output-style to pick another.`);
  }
// FEATURE FLAGS: resolved once here so the whole session reads a stable set, and
  state.experiments = experimentState(cfg);
  {
    const fromEnv = enabledExperiments({ raw: {} }, process.env);
    if (fromEnv.length) notice(`Experiments from environment: ${fromEnv.join(', ')}`);
  }
// The startup palette: what config says, else `auto`: the brand palette, and the theme
  setTheme(cfg.raw && hasTheme(cfg.raw.theme) ? cfg.raw.theme : 'auto');

// Live argument completions for the composer menu. /effort completes from the
  setArgCompletionProvider((name) => {
    if (name === 'effort' || name === 'thinking') {
      return effortOptions(cfg, state.model);
    }
    return null;
  });
  
// Calculate initial context usage from loaded session.
  if (session && session.messages && session.messages.length) {
    setCtxTokens(estimateMessagesTokens(session.messages, cfg) + (cfg.toolDefTokens || 0), state.ctxMax);
  }

// Warm the models.dev catalogue in the background. It is what supplies PRICES
  void (async () => {
    try {
      const cur = costCurrency(cfg);
      await fetchCatalog();
      if (cur !== 'USD') await usdRate(cur, { override: cfgCnyPerUsd(cfg) });
      refreshCost(state, cfg);
    } catch { /* offline: the readout says the price is unknown */ }
  })();
  
// NOW: Restore session with the correct model context.
  if (session && ((session.messages && session.messages.length) || (session.shellHistory || []).length)) {
    state.chat = reconstructChat(session);
    state._bootSkipComposer = true;
  } else {
    // THE STARTUP MARK goes FIRST: see `startupChat`.
    state.chat = startupChat(undefined, { cfg, workspace: cfg.workspace });
    state._bootSkipComposer = false;
  }


  const stdin = process.stdin;
  const stdout = process.stdout;


  /** True when two arrays hold the same content, compared one level deep. */
  function shallowEqualArray(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      // Elements are usually small objects (a todo, a task); compare their own
      // fields rather than their identity.
      if (!shallowEqualObject(a[i], b[i])) return false;
    }
    return true;
  }

  function shallowEqualObject(a, b) {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      const va = a[k];
      const vb = b[k];
      if (va === vb) continue;
// A stringified compare covers the one nested level these shapes have (an
      if (va && vb && typeof va === 'object' && typeof vb === 'object') {
        if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
        continue;
      }
      return false;
    }
    return true;
  }

// The settings the browser can change, each with its current value and the
  function optionsForWeb() {
    const models = (cfg.raw && cfg.raw.models) || {};
    const modelItems = Object.keys(models).map((key) => {
// Each model carries its OWN thinking levels. The browser draws them next
      const efforts = effortOptions(cfg, key);
      return {
        value: key,
        label: models[key].display_name || key,
        sub: models[key].provider || '',
        current: key === cfg.model,
        efforts: efforts.map((v) => ({ value: v, label: v, current: v === (state.effort || 'off') })),
      };
    });
    const efforts = effortOptions(cfg);
    return {
      model: { value: cfg.model || '', items: modelItems },
      effort: {
        value: state.effort || 'off',
        items: efforts.map((v) => ({ value: v, label: v, current: v === (state.effort || 'off') })),
      },
      mode: {
        value: state.mode || 'ask',
        items: ['ask', 'yolo', 'auto'].map((v) => ({
          value: v, label: PERMISSION_LABEL[v] || v, current: v === (state.mode || 'ask'),
        })),
      },
      plan: {
        value: state.plan ? 'on' : 'off',
        items: [
          { value: 'on', label: 'on', current: !!state.plan },
          { value: 'off', label: 'off', current: !state.plan },
        ],
      },
      focus: {
        value: state.focus ? 'on' : 'off',
        items: [
          { value: 'on', label: 'on', current: !!state.focus },
          { value: 'off', label: 'off', current: !state.focus },
        ],
      },
      affinity: {
        value: String(cfg.affinity || 'friendly'),
// THE VALUE STAYS ENGLISH, the label does not. `/affinity blunt` and config.toml both hold the stored
        items: AFFINITY_LEVELS.map((l) => ({
          value: l,
          label: t(getUiLang(), `affinity.${l}`),
          current: (cfg.affinity || 'friendly') === l,
        })),
      },
    };
  }

// `@` completion needs the file list, and re-walking the tree on every status
  let wsFilesCache = { root: '', at: 0, files: null };
  function workspaceFilesForWeb() {
    const root = state.cwd || state.workspace || process.cwd();
    const now = Date.now();
    if (wsFilesCache.files && wsFilesCache.root === root && now - wsFilesCache.at < 5000) {
      return wsFilesCache.files;
    }
    let files = [];
    try { files = collectWorkspaceFiles(root, { limit: 2000, maxDepth: 6 }); } catch { files = []; }
    wsFilesCache = { root, at: now, files };
    return files;
  }
// Built ONCE per session and reused by reference.
  let toolsCache = null;
  let commandsCache = null;

  function toolsForWeb() {
    if (toolsCache) return toolsCache;
    try {
      toolsCache = toolNames().map((n) => {
        const t = getTool(n);
        return { name: n, description: (t && t.description) || '' };
      });
    } catch { toolsCache = []; }
    return toolsCache;
  }

  function commandsForWeb() {
    if (commandsCache) return commandsCache;
    try {
      const cmds = allCommands().map((c) => ({
        name: c.name,
        aliases: c.aliases || [],
        desc: c.desc || c.description || '',
        argumentHint: c.argumentHint || '',
      }));
      // Merge installed skills into the `/` completion list so the web composer
      // offers them the moment `/` is typed, mirroring the TUI menu.
      for (const s of listSkills()) {
        cmds.push({
          name: SKILL_PREFIX + s.name,
          aliases: [],
          desc: s.description || 'skill',
          argumentHint: '',
        });
      }
      commandsCache = cmds;
    } catch { commandsCache = []; }
    return commandsCache;
  }

  // The approval / question currently waiting on the user, in a shape the browser
  // can render. Only ONE of these can be open at a time, the agent blocks on it.
  function pendingForWeb() {
    if (state.approvalPending) {
      const ap = state.approvalPending;
      return {
        kind: 'approval',
        id: 'approval',
        detail: [String(ap.toolName || ''), ...(ap.detail || [ap.desc || ''])].join('\n'),
      };
    }
    if (state.question) {
      const q = state.question;
      const cur = (q.items && q.items[q.index]) || { question: '', options: [] };
      const total = (q.items || []).length;
      const isLast = q.index === total - 1;
      return {
        kind: 'question',
        id: 'question',
        question: cur.question || '',
        header: cur.header || '',
        options: (cur.options || []).map((o) => ({ label: o.label, description: o.description || '' })),
        // Progress + mode, so the browser can render "n/total", multi-select
        // checkboxes, and the per-question "Other" row.
        index: q.index || 0,
        total,
        multiSelect: !!cur.multiSelect,
        // The whole-request free-text note is offered after the LAST question
        // (same as the terminal's SUPPLEMENT row).
        hasSupplement: isLast,
        placeholder: '',
      };
    }
// The PLAN under review in Plan mode. Same channel as the other two modals, so the
    if (state.planPending) {
      return {
        kind: 'plan',
        id: 'plan',
        // The plan text as the model wrote it. `detail` is what the browser's modal body
        // already renders, so it is filled here too rather than only in `plan`.
        detail: String(state.planPending.plan || ''),
        plan: String(state.planPending.plan || ''),
// The four outcomes the terminal's key handler can produce (see the planPending
        outcomes: ['approve', 'edit', 'keep'],
      };
    }
// The full-screen EDITOR (`openEditor`), reached by /memory, /personal, /permissions,
    if (state.editor) {
      const ed = state.editor;
      return {
        kind: 'editor',
        id: 'editor',
        title: String(ed.title || 'Edit'),
        hint: String(ed.hint || ''),
        text: String(ed.text == null ? '' : ed.text),
// Whether saving writes anything back. `onSave` is what the TUI calls; an editor
        savable: typeof ed.onSave === 'function',
      };
    }
    return null;

  }

// Roles that exist only on screen, so `session.messages` cannot carry them: that array
  const PERSISTED_ROLES = new Set(['system', 'warn', 'plan', 'compaction', 'bg_task', 'skill', 'steer', 'thinking']);

  function recordTranscriptRow(msg) { return sessHost.recordTranscriptRow(msg); }


  const addChat = (msg) => {
    state.chat.push(normalizeMsg(msg));
    recordTranscriptRow(msg);
// Auto-follow / re-anchor is delegated to anchorScroll() so exactly ONE place
    anchorScroll();
    renderFrame();
  };
  let noticeTimer = null;
  function notice(text, kind = 'info') {
// THE ONE PLACE A NOTICE REACHES THE USER, so it is also the one place the UI's
    state.notice = noticeText(uiLang, String(text == null ? '' : text));
    state.noticeKind = kind;
    // The paint path fades the notice in and out from this stamp; without it the text
    // pops in and disappears abruptly.
    state._noticeAt = Date.now();
    renderFrame();
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { state.notice = ''; state._noticeAt = 0; renderFrame(); }, 4000);
  }

/** Take the notice row down early, by FADING it, not by erasing it. */
  function clearNotice() {
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
    if (!state.notice) return;
    const exitStart = Date.now() - (NOTICE_LIFE_MS - NOTICE_OUT_MS);
    if (!state._noticeAt || state._noticeAt > exitStart) state._noticeAt = exitStart;
    renderFrame();
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { state.notice = ''; state._noticeAt = 0; renderFrame(); }, NOTICE_OUT_MS);
  }

  function dims() {
    try {
      const [cols, rows] = stdout.getWindowSize();
      return { cols: cols || 80, rows: rows || 24 };
    } catch { return { cols: 80, rows: 24 }; }
  }
  let lastFrame = null;
  let lastAnchor = null;   // previous frame's row hashes, for HNCODE_TRACE_PAINT stability
  let paintScheduled = false;
  let lastPaintAt = 0;   // when the last frame actually went to the terminal
// Deadline for the next FULL repaint. A differential painter compares against the frame
  const FULL_REPAINT_MS = 3000;
  let lastFullPaint = 0;
  function paintNow() {
    paintScheduled = false;
    const { cols, rows } = dims();
    const frame = composeFrame(state, cols, rows);
    const now = Date.now();
// `state._forceRepaint` is set by anything that changed what EVERY cell should say
    const forcePaint = state._forceRepaint === true;
    if (forcePaint) state._forceRepaint = false;
    const forceFull = forcePaint || (now - lastFullPaint) >= FULL_REPAINT_MS;
    const firstPaint = lastFrame === null;
    const resendImages = firstPaint || forcePaint;
    const out = paintCellFrame(frame, resendImages);
    if (forceFull) lastFullPaint = now;
    lastFrame = frame;
    state._hitboxes = frame.hitboxes || [];
    state._composerMeta = frame.composerMeta || [];
    if (out) {
      if (process.env.HNCODE_TRACE_PAINT) {
        try {
          // Row-hash stability between consecutive frames: logged only because the trace is
          // how a jump is diagnosed, never used by the painter itself.
          const curRows = frame.lines || [];
          const curAnch = {
            hashes: curRows.map((l) => rowHash(l)),
            width: frame.width || 0,
            scroll: frame.scroll || 0,
            following: (state.scroll || 0) === 0,
          };
          const cmp = anchorStability(lastAnchor, curAnch);
          if (cmp && (cmp.pop || cmp.reflow || cmp.displaced > 0)) {
            appendLog(path.join(process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode'), 'anchor.log'),
              JSON.stringify({ at: Date.now(), ...cmp }) + '\n');
          }
          lastAnchor = curAnch;
          const sixels = (out.match(/\x1bPq/g) || []).length;
          const rows = [...out.matchAll(/\x1b\[(\d+);1H/g)].map((m) => Number(m[1]));
          const dir = process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode');
          appendLog(path.join(dir, 'paint.log'), JSON.stringify({
            at: Date.now(),
            forceFull,
            bytes: out.length,
            sixels,
            rows: rows.length ? rows.join(',') : '',
            placements: [...out.matchAll(/\x1b\[\?80l\x1b\[(\d+);1H[\s\S]*?"1;1;(\d+);(\d+)/g)]
              .map((m) => ({ row: Number(m[1]), w: Number(m[2]), h: Number(m[3]) })),
            head: JSON.stringify(out.slice(0, 160)),
            tail: JSON.stringify(out.slice(-80)),
            newlines: (out.match(/\n/g) || []).length,
            height: dims().rows,
            rowText: (frame.lines || []).map((l, y) => {
              const plain = String(l).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
              return `${y}:${plain.length ? plain[plain.length - 1] : ' '}:${plain}`;
            }),
          }) + '\n');
        } catch { /* tracing must never break a paint */ }
      }
      stdout.write(out);
    }
    lastPaintAt = now;
// "Painted" becomes observable here: everything that reaches the screen goes
    noteTerminalFlush();
// Mirror the transcript to the web UI, if one is attached. Done HERE because
    state._frameTickAt = getTerminalFlushTick();
  }
// The session's name, mirrored onto `state` for the frame composer.
  function renderFrame() {
    state.sessionTitle = (session && session.title) || '';
    // `title_display` is read here for the same reason: the composer is module-level, and the band is drawn from
    // `state` alone. Off means the two rows go back to the transcript rather than being drawn as an empty strip.
    state.titleDisplay = cfg.titleDisplay !== false;
    paintNow();
  }
  function editComposerExternal(text) {
// Vim creates the file only when the buffer is written. Opening a path that does NOT exist gives the user a
    const editor = String(process.env.VISUAL || process.env.EDITOR || '').trim();
    const candidates = editor ? [editor] : ['vim', 'nvim', 'vi'];
    const chosen = candidates.find((name) => {
      if (/\s/.test(name)) return true;
      return cp.spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore' }).status === 0;
    });
    if (!chosen) return { ok: false, error: 'No editor found. Set $EDITOR or install vim.' };
    const dir = os.tmpdir();
    const base = `hncode-compose-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.md`;
    const tmp = path.join(dir, base);
    const swp = path.join(dir, `.${base}.swp`);

    let result;
    try {
      // Vim inherits a cooked terminal. Leaving stdin raw makes its own line discipline and escape handling fail.
      try { if (wasRaw) stdin.setRawMode(false); } catch { /* best effort */ }
      stdout.write('\x1b[<u\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l');
      stdout.write(alternateScreen(false) + showCursor());
      const child = cp.spawnSync(chosen, [tmp], { stdio: 'inherit', shell: /\s/.test(chosen) });
      if (child.error || child.status !== 0) {
        result = { ok: false, error: child.error?.message || `Editor exited with status ${child.status}.` };
      } else if (fs.existsSync(tmp)) {
        // The path did not exist when Vim started, so its existence means the buffer was written.
        const edited = fs.readFileSync(tmp, 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
        result = { ok: true, saved: true, text: edited };
      } else {
        // :q with no write: keep the composer exactly as it was.
        result = { ok: true, saved: false, text: String(text || '') };
      }
    } catch (e) {
      result = { ok: false, error: `Editor failed: ${e.message}` };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* temporary file */ }
      try { fs.unlinkSync(swp); } catch { /* Vim removes its own swap file on a clean exit */ }
      try { if (wasRaw) stdin.setRawMode(true); } catch { /* best effort */ }
      stdout.write('\x1b[?1049h');
      stdout.write(clearScreen());
      stdout.write('\x1b[?2004h');
      if (wants('click', caps.mouseClick) || wants('drag', caps.mouseDrag)) {
        stdout.write('\x1b[?1006h');
        if (wants('click', caps.mouseClick)) stdout.write('\x1b[?1000h');
        if (wants('drag', caps.mouseDrag)) stdout.write('\x1b[?1002h');
      }
      if (wants('hover', caps.mouseHover)) stdout.write('\x1b[?1003h');
      if (process.env.HNCODE_NO_KITTY_KEYS !== '1' && kittyKeysUsable()) stdout.write('\x1b[>3u');
      stdout.write(hideCursor());
      resetCellFrame();
      resetShownImages();
      state._forceRepaint = true;
    }
    return result;
  }
// Paint the pending frame NOW, if there is one.
  function flushFrame() {
    if (paintScheduled) paintNow();
  }
  // Let module-level helpers (refreshGitInfo) ask for a repaint once their async
  // data lands, without holding a reference to this closure.
  state._requestRender = renderFrame;
// No frame-rate cap: paint on the next event-loop turn. Calls made within the
/** Add `n` to the turn's output-token estimate and refresh the number the row shows. */
  function countOutputTokens(n) { return sessHost.countOutputTokens(n); }

/** The render rate this session is capped at, from `/settings` → Render FPS. */
  function renderFps() {
    const v = Number(cfg && cfg.render_fps);
    // A terminal cannot render at 0Hz; the lowest meaningful rate is one frame a second.
    return Number.isFinite(v) ? Math.max(1, Math.round(v)) : 30;
  }

  function renderSoon() {
    if (paintScheduled) return;
    const budget = Math.max(1, Math.round(1000 / renderFps()));
    const wait = Math.max(0, (lastPaintAt || 0) + budget - Date.now());
    paintScheduled = true;
    if (wait === 0) { setImmediate(paintNow); return; }
    setTimeout(paintNow, wait);
  }

  /** Kept as a named hook because the streaming path calls it in several places. */
  function anchorScroll() {
    renderSoon();
  }
  onMermaidReady(() => renderSoon());

  function openPicker(p) {
    let footer = p.footer ? { focused: false, ...p.footer } : null;
    if (p.footerFor) {
      const item = (p.items || [])[Math.max(0, Math.min((p.items || []).length - 1, p.sel || 0))];
      footer = p.footerFor(item, footer) || footer;
    }
    state.picker = {
      title: trTitle(p.title || ''),
      items: p.items || [],
      sel: Math.max(0, Math.min((p.items || []).length - 1, p.sel || 0)),
      searchable: p.searchable !== false,
      hint: p.hint ? noticeText(uiLang, p.hint) : null,
      keepInput: !!p.keepInput,
      onPick: p.onPick || (() => true),
      onDelete: p.onDelete || null,
      onCancel: p.onCancel || null,
      onCtrlE: p.onCtrlE || null,     // Ctrl+E "edit selected" hook (e.g. /model)
      onCtrlR: p.onCtrlR || null,     // Ctrl+R "refresh selected" hook (e.g. /provider)
      onFooterPick: p.onFooterPick || null,  // a CLICK on a footer option (see below)
// A picker with a second decision on its footer row (/model: the list picks the
      clickKeepsOpen: !!p.clickKeepsOpen,
      footerFor: p.footerFor || null,
      footer,
      categories: p.categories || null,   // list of category labels (first is "All")
      category: p.category || null,        // active category (null = "All")
// Screen position the box should open AT, instead of centred. Used by the
      anchor: p.anchor || null,
    };
    state.pickerQuery = '';
    state.pickerCategory = (state.picker.categories && state.picker.categories.length)
      ? (p.category || state.picker.categories[0]) : null;
// THE CARD MOVES ON ONE RETAINED TWEEN (`_pickerTween`), shared by the open rise and
    {
      const now = Date.now();
      const cur = state._pickerTween;
      const at = cur ? Math.max(0, Math.min(1, tweenValue(cur, now))) : null;
      state._pickerTween = {
        from: at == null ? null : at,   // null = resolve at draw time (opacity 0)
        to: 1,
        at: now,
        dur: PICKER_RISE_MS,
        kind: 'linear',
      };
    }
    // A NEW PICKER CANCELS ANY GHOST STILL FALLING FROM THE LAST ONE, so the two cards never
    // draw over each other and the exit of the old one cannot swallow the open of the new.
    state._pickerGhost = null;
    state.form = null;
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
// The previous frame's hover described a DIFFERENT layout (the row the pointer
    state.hoverHit = null;
// A dialog usually replaces the composer, so the half-typed prompt is
    if (!p.keepInput) { state.input = ''; state.caret = 0; }
    renderFrame();
  }

/** Recompute a picker's footer row for the row now selected. */
  function refreshPickerFooter() {
    const p = state.picker;
    if (!p) return;
    if (!p.footerFor) return;
    const item = pickerFiltered(state)[p.sel || 0];
    p.footer = p.footerFor(item, p.footer) || p.footer;
  }

  // ---- @ file completion ----------------------------------------------------


  // Everything after the last `@` that has no whitespace in it is the query.
  function atQueryAt(input) {
    const s = String(input || '');
    const at = s.lastIndexOf('@');
    if (at < 0) return null;
    const after = s.slice(at + 1);
    if (/\s/.test(after)) return null;      // an email-ish "@foo bar" is not a path
    // Only treat it as a mention when `@` starts a word, start of input or after space.
    if (at > 0 && !/\s/.test(s[at - 1])) return null;
    return { at, query: after };
  }

// The file index is CACHED per workspace root. Walking a real project on every
  let mentionCache = null;   // { root, at, files }
  const MENTION_CACHE_MS = 5000;

  function mentionFiles(root) {
    const now = Date.now();
    if (mentionCache && mentionCache.root === root && now - mentionCache.at < MENTION_CACHE_MS) {
      return mentionCache.files;
    }
    const files = collectWorkspaceFiles(root);
    mentionCache = { root, at: now, files };
    return files;
  }

// Refresh the inline @ list from the current input. Called on every keystroke
  function refreshMention() {
    const hit = atQueryAt(state.input || '');
    if (!hit) {
      state.mentionOpen = false;
      state.mentionList = [];
      state.mentionSel = 0;
      state.mentionOffset = 0;
      return;
    }
    const root = state.cwd || state.workspace || process.cwd();
    const q = hit.query.toLowerCase();
    const all = mentionFiles(root);
    // Precompute the lowercase label + basename once per entry instead of inside
    // the comparator: they were recomputed on every comparison of every sort.
    const ranked = [];
    for (const f of all) {
      const label = f.label.toLowerCase();
      if (q && !label.includes(q)) continue;
      const base = label.slice(label.lastIndexOf('/') + 1);
      ranked.push({ f, nameHit: q && base.startsWith(q) ? 0 : 1 });
    }
    ranked.sort((a, b) => {
      if (a.nameHit !== b.nameHit) return a.nameHit - b.nameHit;
      if (a.f.isDir !== b.f.isDir) return a.f.isDir ? -1 : 1;
      return a.f.label.length - b.f.label.length || (a.f.label < b.f.label ? -1 : a.f.label > b.f.label ? 1 : 0);
    });
    state.mentionList = ranked.slice(0, 200).map((r) => r.f);
    state.mentionSel = Math.min(state.mentionSel || 0, Math.max(0, state.mentionList.length - 1));
// Keep the window on the selected row. This used to reset the offset to 0,
    state.mentionOffset = windowOffset(state.mentionSel, state.mentionOffset, state.mentionList.length);
// TASKS JOIN THE LIST. `@task:…` references a background task, and a reader who has one running
    try {
      const tasks = sortedTasks(state.agent && state.agent.ctx ? state.agent.ctx : { tasks: state.tasks || {} });
      for (const tk of tasks.slice(0, 12)) {
        const label = `task:${tk.taskId}`;
        if (q && !label.toLowerCase().includes(q)) continue;
        state.mentionList.push({ rel: label, isDir: false, isTask: true });
      }
    } catch { /* no task store: files only, as before */ }
    const wasOpen = state.mentionOpen === true;
    state.mentionOpen = state.mentionList.length > 0;
    if (!wasOpen && state.mentionOpen) state._mentionOpenAt = Date.now();
  }

  // Accept the highlighted candidate: replace the whole `@query` token.
  function acceptMention() {
    const it = (state.mentionList || [])[state.mentionSel || 0];
    if (!it) return false;
    const hit = atQueryAt(state.input || '');
    if (!hit) return false;
    state.input = String(state.input || '').slice(0, hit.at) + '@' + it.rel;
    state.caret = state.input.length;
    state.mentionOpen = false;
    state.mentionList = [];
    state.mentionSel = 0;
    renderFrame();
    return true;
  }

/** Rename the session from the title band. */
  function openTitleEditor() {
    if (!session) return;
    openForm({
      title: 'Session title',
      fields: [{ key: 'title', label: 'Title', value: session.title || '' }],
      type: null,
      hideType: true,
      labelW: 8,
      hint: 'Enter save · Esc cancel · empty clears the name',
      onSubmit: (values) => {
        session.title = String((values && values.title) || '').slice(0, 200);
        state.sessionTitle = session.title;
        try { saveSessionSoon(session); } catch { /* the next save carries it */ }
        // The terminal's title belongs to the session, so renaming here has to reach it too: otherwise the tab
        // keeps the old name until something else happens to write it.
        try { writeWindowTitle(session, stdout); } catch { /* the title is decoration */ }
        renderFrame();
      },
    });
    renderFrame();
  }

  function openForm(spec) {
    const fields = (spec.fields || []).map((f) => ({
      key: f.key, label: f.label || f.key || '', value: f.value || '',
      kind: f.kind || 'text', caret: (f.value || '').length,
    }));
    const labelW = spec.labelW || Math.max(0, ...fields.map((f) => f.label.length + 1));
    state.form = {
      title: trTitle(spec.title || ''),
      fields,
      fieldIdx: 0,
// The first option of THIS form's list, not a hardcoded protocol name. A form that
      type: spec.type ?? (Array.isArray(spec.types) && spec.types.length ? spec.types[0] : PROTOCOL_TYPES[0]),

// The selectable Type values. Kept on the form so the keyboard cycle uses the
      types: Array.isArray(spec.types) && spec.types.length ? spec.types : PROTOCOL_TYPES,
      hideType: !!spec.hideType,
      // The chooser's own word. 'Type' is the provider dialog's; a bool form says 'Value'.
      typeLabel: spec.typeLabel || 'Type',
      // A form whose ONLY question is the chooser draws no field. Two controls for one value
      // is ambiguous rather than flexible: the reader cannot tell which one wins.
      hideFields: !!spec.hideFields,
      labelW,
      note: spec.note || '',
      hint: spec.hint || 'Tab next field · ←/→ type · Enter submit · Esc cancel',
// Opt-in: a CLICK on a Type option submits the form, the same as Enter. Off by
      typeClickSubmits: !!spec.typeClickSubmits,
      onSubmit: spec.onSubmit || (() => {}),
      onCancel: spec.onCancel || null,
    };
    state.picker = null;
    state.pickerQuery = '';
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
    renderFrame();
  }

  // Open the modal multiline editor (see the `state.editor` branch in
  // composeFrame for the rendering and in handleKey for the editing keys).
  function openEditor(spec) {
    const text = String(spec.text || '');
    const ls = text.split('\n');
    const row = Math.max(0, Math.min(ls.length - 1, spec.caretRow || 0));
    state.editor = {
      title: trTitle(spec.title || 'Edit'),
      hint: spec.hint || 'Ctrl+S save · Esc cancel · Enter newline · arrows move',
      text,
      caretRow: row,
      caretCol: Math.max(0, Math.min((ls[row] || '').length, spec.caretCol || 0)),
      top: 0,
      notice: '',
      noticeKind: 'info',
      onSave: spec.onSave || null,
// A SELECTION, for the mouse. `anchor` is where a drag started and `head` is where it is now; they are
      sel: null,
      // True while the button is down and the pointer is moving: the drag that defines the selection.
      dragging: false,
    };
    state.panel = null; state.picker = null; state.pickerQuery = ''; state.pickerCategory = null; state.form = null;
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
    renderFrame();
  }

// ---- editor selection -------------------------------------------------------

  /** The editor selection as a flat character range, or null when nothing is selected. */
  function editorSelectionRange() {
    const ed = state.editor;
    if (!ed || !ed.sel) return null;
    const ls = ed.text.split('\n');
    const toOffset = (p) => {
      let n = 0;
      for (let i = 0; i < p.row && i < ls.length; i++) n += (ls[i] || '').length + 1;
      return n + Math.max(0, Math.min((ls[p.row] || '').length, p.col));
    };
    const a = toOffset(ed.sel.anchor);
    const b = toOffset(ed.sel.head);
    if (a === b) return null;
    return { from: Math.min(a, b), to: Math.max(a, b) };
  }

  /** The selected text, or ''. */
  function editorSelectedText() {
    const r = editorSelectionRange();
    if (!r) return '';
    return state.editor.text.slice(r.from, r.to);
  }

  /** Drop the selection. */
  function editorClearSelection() {
    if (state.editor) state.editor.sel = null;
  }

  /** Replace the selection (or the caret) with `text`, and put the caret after it. */
  function editorReplace(text) {
    const ed = state.editor;
    if (!ed) return;
    const r = editorSelectionRange();
    const from = r ? r.from : null;
    if (r) {
      ed.text = ed.text.slice(0, r.from) + text + ed.text.slice(r.to);
      ed.sel = null;
    } else {
      // No selection: insert at the caret. `caretRow`/`caretCol` are the single source of truth when there is
      // no selection, so convert them once rather than keeping a second offset in sync.
      const ls = ed.text.split('\n');
      let n = 0;
      for (let i = 0; i < ed.caretRow && i < ls.length; i++) n += (ls[i] || '').length + 1;
      const at = n + Math.max(0, Math.min((ls[ed.caretRow] || '').length, ed.caretCol));
      ed.text = ed.text.slice(0, at) + text + ed.text.slice(at);
      const before = ed.text.slice(0, at + text.length);
      const parts = before.split('\n');
      ed.caretRow = parts.length - 1;
      ed.caretCol = parts[parts.length - 1].length;
      void from;
      renderFrame();
      return;
    }
    const before = ed.text.slice(0, r.from + text.length);
    const parts = before.split('\n');
    ed.caretRow = parts.length - 1;
    ed.caretCol = parts[parts.length - 1].length;
    renderFrame();
  }

/** Move the selection head to a SCREEN position during a drag. */
  function editorDragTo(row, col) {

    const ed = state.editor;
    if (!ed || !ed.sel) return;
    const ls = ed.text.split('\n');
    // The body starts four rows down (title, rule, hint, blank) and is scrolled by `ed.top`.
    const bodyRow = Math.max(0, (row || 1) - 1 - 4);
    const textRow = Math.max(0, Math.min(ls.length - 1, (ed.top || 0) + bodyRow));
    const textCol = charIndexForVisualCol(ls[textRow] || '', Math.max(0, (col || 1) - 1));
    const changed = ed.sel.head.row !== textRow || ed.sel.head.col !== textCol;
    if (!changed) return;
    ed.sel.head = { row: textRow, col: textCol };
    // The caret follows the drag, so the view scrolls to keep it visible on a long selection.
    ed.caretRow = textRow;
    ed.caretCol = textCol;
    renderFrame();
  }

  /** End a drag. The selection stays; only the `dragging` flag clears. */
  function editorEndDrag() {
    if (state.editor) state.editor.dragging = false;
  }

  /** Select the whole buffer and put the caret at its end. */
/** The selected COLUMN RANGE on text line `idx`, or null when that line has none. */
  function editorSelectAll() {
    const ed = state.editor;
    if (!ed) return;
    const ls = ed.text.split('\n');
    ed.sel = { anchor: { row: 0, col: 0 }, head: { row: ls.length - 1, col: (ls[ls.length - 1] || '').length } };
    ed.caretRow = ls.length - 1;
    ed.caretCol = (ls[ls.length - 1] || '').length;
    renderFrame();
  }

// The full text of what a tool is about to do, for the Ctrl+V panel.
  function approvalDetailLines(ap) {
    if (!ap) return [];
    const out = [];
    const tool = String(ap.toolName || 'a tool');
    out.push(uiText('The agent is waiting for permission to run ') + tool + '.');
    out.push('');
    if (ap.desc) { out.push(uiText('Summary: ') + ap.desc); out.push(''); }

    // EVERY ARGUMENT, ITS OWN NAME, IN FULL.
    const args = ap.args && typeof ap.args === 'object' ? ap.args : null;
    if (args && Object.keys(args).length) {
      out.push('Arguments');
      out.push('---------');
      for (const [k, v] of Object.entries(args)) {
        const text = typeof v === 'string' ? v : (() => { try { return JSON.stringify(v, null, 2); } catch { return String(v); } })();
        const lines = String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n');
        // A short scalar rides the same line as its name; anything with structure goes underneath, indented.
        if (lines.length === 1 && lines[0].length <= 60) {
          out.push('  ' + k + ': ' + lines[0]);
        } else {
          out.push('  ' + k + ':');
          for (const ln of lines) out.push('    ' + ln);
        }
      }
      out.push('');
    } else if (Array.isArray(ap.detail) && ap.detail.length) {
      // No structured arguments (a tool that passed its payload some other way): fall back to the raw lines the prompt
      // already holds.
      out.push(...ap.detail);
      out.push('');
    }

    out.push('---------');
    out.push('Enter  approve once      Ctrl+A  approve for this session      Esc  reject');
    // The panel takes the keyboard while it is open, so how to leave it matters: and that a DECISION can still be made
    // from here is the part a person would not otherwise guess. The body is read-only: this is a review, not an edit.
    out.push('↑/↓ scroll · PgUp/PgDn page · Esc closes the panel, then Esc again rejects');
    return out;
  }

  function openPanel(title, lines) {

    state.panel = { title: trTitle(title || ''), lines: lines || [], top: 0 };
    state.picker = null; state.pickerQuery = ''; state.pickerCategory = null; state.form = null;
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
    renderFrame();
  }
  // The display, as the session sees it. `runAgent` and everything it calls take this

  // instead of reaching for `state` and `renderFrame` directly, which is what lets the same
  // code run in the web daemon where there is no terminal to draw on.
  const view = tuiView({
    // The view object the turn loop draws through.
    renderFrame,
    renderSoon,
    addChat,
    notice,
    openEditor,
    openPicker,
    openForm,
    stdout,
  });

// The session, as an object rather than a pile of closure variables. It HOLDS `state`: not
/** Start teammates. */
/** Record a teammate's live action on the panel, if one is open. */
  function teamPanelNoteActivity(stream) {
    if (!state.teamPanel) return;
    try {
      noteActivity(state.teamPanel, stream);
    } catch { /* a display hook must never fail a member's turn */ }
  }

  async function spawnTeammates(teamName, members) {
    const { spawnMany } = await import('./team/spawn.js');
    const started = spawnMany(teamName, members, {
      cfg,
      cwd: state.cwd || cfg.workspace,
      onEvent: (ev) => {
        // Mirrored into the transcript so the lead sees a teammate come up without opening a
        // panel, and so a failure is not silent.
        if (ev.type === 'start') notice(`Teammate ${ev.name} started (${ev.taskId}).`);
        if (ev.type === 'error') notice(`Teammate ${ev.name} failed: ${ev.error}`, 'error');
// LIVE OUTPUT. Without this a teammate was a black box: the roster said idle→working→idle and
        if (ev.type === 'stream') {
          teamPanelNoteActivity(ev.stream);
          renderSoon();
        }
        if (ev.type === 'tool') {
          teamPanelNoteActivity({ kind: 'tool', name: ev.name, tool: ev.tool });
          renderSoon();
        }
        renderSoon();
      },
// A member's message to the lead is the CONVERSATION, not a status line
      onLeadMail: (mail) => {
// A PERMISSION REQUEST IS NOT CHAT. It becomes a prompt the person must answer; showing it as
        const ask = asPermissionRequest(mail.text);
        if (ask) {
          if (state.teamPanel) {
            // The panel owns it while open: `y`/`n` there answer it.
            state.teamPanel.pendingPermission = ask;
          } else {
            // With no panel there is nowhere to press `y`, so it is said out loud. Silently accepting
            // would run the tool the person was never shown.
            notice(`${ask.agentId} needs permission for ${ask.toolName}: ${ask.description}`, 'error');
            try {
              answerPermission({
                teamName, memberName: ask.agentId, requestId: ask.requestId,
                approved: false, error: 'no team panel open to approve it',
              });
            } catch { /* best-effort */ }
          }
          renderSoon();
          return;
        }
        // Structured messages carry JSON, which is not worth showing a person: the tool that sent it has
        // already reported its own outcome.
        if (String(mail.text || '').trim().startsWith('{')) return;
        addChat({
          role: 'system',
          text: `[${mail.from} → team-lead] ${mail.text}`,
        });
        // Also announced, because the transcript may be scrolled away and a teammate answering is the
        // one event worth interrupting for.
        notice(`${mail.from}: ${String(mail.text).split('\n')[0].slice(0, 100)}`);
        renderSoon();
      },
    });
    for (const f of started.failed) notice(`Teammate ${f.name} did not start: ${f.error}`, 'error');
    return started.started;
  }

  const sessHost = new SessionHost({ state, cfg, session, view, onEvent: (e) => core.emit(e) });
// WHAT `dispatch` RECEIVES.
  const cmdHost = Object.assign(Object.create(sessHost), {
// The dispatch surface. Every name here is one `dispatch` destructures or reads off `h`;
    addChat,
    notice,
    renderFrame,
    openPanel,
    openTasksPanel,
    openPicker,
    openEditor,
    openForm,
    refreshKeybindings,
    spawnTeammates,
    editComposerExternal,
    openRegistryBrowser,
    quit,
// `saveSession` and `sendPrompt` are names dispatch uses that startTUI never defined: the
    saveSession: (s) => sess.saveSession(s || session),
    sendPrompt: (text) => submit(typeof text === 'string' ? text : undefined),
    sendAsMessage: (text) => runAgent(String(text || '')),
// The three reload paths. Each is guarded by `if (h.xxx)` in dispatch, so a missing one made
    reloadConfig: () => resolveConfig(),
    reloadPlugins: async () => {
      try {
        await unloadPlugins();
        await loadPlugins();
        return takePluginNotices();
      } catch (e) { return [{ level: 'error', text: (e && e.message) || String(e) }]; }
    },
    // `/move` rebinds the closure's session, so every later save writes the new one: and the title bar follows.
    replaceSession: (next) => { session = next; state.session = next; sessHost.session = next; writeWindowTitle(next, stdout); try { sessHost.persistState(); } catch { /* the move already succeeded */ } },
    persistState: () => sessHost.persistState(),
    noteCtxAfterShrink: (tokens) => noteCtxAfterShrink(tokens),
// THE QUEUE'S LIVE VIEW. `/team msg` and the steer path push the new queue list to a watching
    pubStatusField: (field, value) => { try { sessHost.pubStatusField(field, value); } catch { /* best effort */ } },
    // /model's footer recompute, reached from module-level dispatch through the host (see the note
    // on the call site: sessHost here is a ReferenceError).
    refreshPickerFooter: () => refreshPickerFooter(),
    startCollab: (opts) => startCollab(opts),
    stopCollab: () => stopCollab(),
  });
// The session-naming implementation, reached by `runTurn` THROUGH the host.
  sessHost.makeTitle = generateTitle;
// THE CONTEXT GAUGE, reachable from `runTurn`.
  sessHost.setCtxTokens = setCtxTokens;
// AND THE SHRINK NOTICE, for the same reason: `dispatch` and `runTurn` are module-level and
  sessHost.noteCtxAfterShrink = noteCtxAfterShrink;

// ---- capabilities a plugin can drive ----
  setPluginSurface('tui');
  const host = {
    openFileTree(filter) {
      // The same guard `/files` uses: a workspace with nothing in it says so rather than opening an
      // empty panel the user has to dismiss.
      try {
        const cwd = state.cwd || cfg.workspace || process.cwd();
        const files = walkFiles(cwd, { includeIgnored: false });
        const root = buildTree(files, cwd);
        if (!root.children.length) return false;
        // ONE OVERLAY AT A TIME. Opening the tree on top of a picker leaves two things owning the
        // keys, and the one underneath never gets a chance to close.
        const expanded = new Set();
        for (const c of root.children) if (c.dir) expanded.add(c.rel);
        state.fileTree = { root, expanded, sel: 0, scroll: 0, filter: String(filter || ''), cwd };
        state.picker = null; state.form = null; state.panel = null; state.menuOpen = false;
        renderFrame();
        return true;
      } catch { return false; }
    },
    closeFileTree() {
      if (!state.fileTree) return;
      state.fileTree = null;
      renderFrame();
    },
    openPanel: (content) => openPanel(content),
    openEditor: (opts) => openEditor(opts),
    openPicker: (opts) => openPicker(opts),
    openForm: (opts) => openForm(opts),
    openTasksPanel: () => openTasksPanel(),
    openRegistryBrowser: (kind) => openRegistryBrowser(kind),
    notice: (text, kind) => notice(text, kind),
    addChat: (role, text) => addChat({ role, text }),
    getMessages: () => state.chat || [],
    sendPrompt: (text) => submit(typeof text === 'string' ? text : undefined),
    saveSession: (s) => sess.saveSession(s || session),
    quit: () => quit(0),
    getTheme() { return currentTheme(); },
    setTheme(name) {
      if (!hasTheme(name)) return false;
      setTheme(name);
      state.theme = name;
// THE DIFFERENTIAL PAINTER COMPARES AGAINST THE FRAME IT BELIEVES IT PAINTED. `setTheme`
      lastFrame = null;
      renderFrame();
      return true;
    },
    // A PLUGIN GETS A READING, NOT THE LIVE HANDLE. The steer and interrupt functions belong to the
    // TUI's task registry and would let a plugin drive an agent around the runtime's back.
    subagents() {
      return listRuns().map((r) => ({ id: r.agentId, name: r.name, type: r.type, status: r.status }));
    },
    messageSubagent(ref, text) { return sendToRun(ref, text); },
    interruptSubagent(ref) { return interruptRun(ref); },
    closeSubagent(ref) { return closeRun(ref); },
// THREE SOURCES, ALL CHECKED. "Is this key already taken?" needs the built-ins and the user's
    isKeyBound(key) {
      const k = normalizeKey(key);
      if (keybindings.bindings.has(k)) return true;
      if (pluginKeybinds().includes(k)) return true;
      return BUILTIN_KEYS.has(k);
    },
    boundKeys() {
      return [...new Set([...keybindings.bindings.keys(), ...pluginKeybinds(), ...BUILTIN_KEYS])];
    },
  };
  setPluginHost(host);

// The Goal tool writes the SAME objective field /goal does, so the status panel and the turn loop cannot
  installGoalStore({
    get: () => state.objective || '',
    // WHO SET IT MATTERS. `/goal set` writes with owner 'user'; this tool writes with 'agent'. The tool reads the owner
    // back to refuse replacing or clearing a goal the person set: see src/tools/goal.js.
    set: (goal, owner) => {
      state.objective = String(goal || '');
      state.goalOwner = owner === 'user' ? 'user' : 'agent';
      state.goalPaused = false;
      try { sessHost.persistState(); } catch { /* a failed save must not lose the goal for this turn */ }
      renderFrame();
    },
    owner: () => state.goalOwner || 'agent',
    // STANDING DOWN IS NOT ERASING. The tool's `clear` against a user-set goal pauses the loop and leaves the
    // objective exactly as written: the user decides whether the work is finished.
    pause: () => {
      state.goalPaused = true;
      try { sessHost.persistState(); } catch { /* the flag still holds for this turn */ }
      renderFrame();
    },
  });
// The same indirection, for the same reason: `runTurn` drains the queue by re-entering
  sessHost.submit = (text) => submit(text);
// And the two `runTurn` reaches on the plan paths: the plan editor (12545) and the
  sessHost.openEditor = (spec) => openEditor(spec);
  sessHost.runAgent = (text, opts, viewArg) => runAgent(text, opts, viewArg);
  // And the picker footer: `dispatch` picks a model from the `/model` case and must recompute the footer before
  // reading the thinking level out of it, but `dispatch` is module-level and this function is not in its scope.
  sessHost.refreshPickerFooter = () => refreshPickerFooter();
// The three appenders the stream buffer releases into. They are the real implementation of
  sessHost.appenders = {
    assistant: (text) => appendAssistant(text),
    reasoning: (text) => appendThinking(text),
    settleReasoning: () => settleThinking(),
  };

  const core = new SessionCore({ state, cfg, session, view, host: sessHost });
// Filled in once `host` is declared, the literal is further down this closure. A command
  let commandHost = null;
// Bound here rather than in the constructor because these are declarations further down this
  core.bind({
    runAgent: (text, opts, viewArg) => runAgent(text, opts, viewArg),
    dispatch: (c, a, st, cf, se, host2) => dispatch(c, a, st, cf, se, host2 || commandHost, submit, stdout),
    quit: () => quit(),
  });

// ---- /collab: share THIS session with a peer ------------------------------
  let collabHost = null;
  let collabChat = [];
  let collabPeople = [];
  const collabEventFields = ['text', 'id', 'name', 'args', 'chunk', 'tokens', 'max', 'breakdown', 'usage',
    'total', 'todos', 'error', 'reason', 'before', 'keep', 'dropped', 'elided', 'elidedBytes',
    'attempt', 'goal', 'owner', 'round', 'waiting', 'editDiff'];
  function collabPublishAgentEvent(e) {
    if (!collabHost || !e || typeof e !== 'object') return;
    const payload = {};
    for (const f of collabEventFields) if (e[f] !== undefined) payload[f] = e[f];
    if (e.type === 'tool_result') {
      if (e.editDiff && payload.editDiff) { payload.diff = payload.editDiff; delete payload.editDiff; }
      const text = e.content != null ? e.content : e.text;
      payload.content = text;
      payload.failed = isFailureResult(text, e.name);
    }
    if (e.type === 'done') return;
    try { collabHost.publish(e.type, payload); } catch { /* an event the protocol does not know */ }
  }
  function collabInfo() {
    const msgs = Array.isArray(session && session.messages) ? session.messages : [];
    const page = transcriptRows(msgs, { limit: 400 });
    return {
      sessionId: (session && session.id) || '',
      title: (session && session.title) || '',
      workspace: (session && session.workspace) || cfg.workspace || '',
      model: cfg.model || '',
      effort: (state && state.effort) || '',
      mode: (state && state.mode) || 'ask',
      running: !!(state && state.running),
      messages: page.rows,
      totalMessages: page.total,
      chat: collabChat.slice(-50),
      people: collabPeople,
    };
  }
  function collabOpenResult() {
    const info = collabInfo();
    return {
      id: info.sessionId, title: info.title, workspace: info.workspace, model: info.model,
      mode: info.mode, running: info.running, rounds: (state && state.rounds) || 0,
      messages: info.messages, chat: info.chat, people: info.people,
    };
  }
  async function startCollab(opts = {}) {
    if (collabHost) return collabHost.info();
    collabHost = new CollabHost({
      initialInfo: () => collabInfo(),
      onRequest: (msg, ctx) => {
        switch (msg.op) {
          case 'ping': ctx.reply(msg.id, true, 'pong'); return;
          case 'open': ctx.reply(msg.id, true, collabOpenResult()); return;
          case 'share_info': ctx.reply(msg.id, true, { ...collabInfo(), ...collabHost.info() }); return;
          case 'set_name': {
            if (ctx.peer) ctx.peer.name = String(msg.name || '').slice(0, 40);
            collabPeople = [...collabHost.peers].map((p) => ({ name: p.name || '', at: Date.now() }));
            ctx.reply(msg.id, true, true);
            try { collabHost.publish('people', { people: collabPeople }); } catch { /* gone */ }
            return;
          }
          case 'submit': {
            ctx.reply(msg.id, true, null);
            void submit(String(msg.text || ''));
            return;
          }
          case 'chat': {
            const text = String(msg.text || '').slice(0, 2000);
            if (!text.trim()) { ctx.reply(msg.id, false, null, 'chat needs a text'); return; }
            const line = {
              id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
              from: String(msg.from || '').slice(0, 40) || 'someone', text, at: Date.now(), mentions: [],
            };
            collabChat.push(line);
            if (collabChat.length > 50) collabChat.splice(0, collabChat.length - 50);
            try { collabHost.publish('chat', line); } catch { /* gone */ }
            ctx.reply(msg.id, true, line);
            return;
          }
          case 'interrupt': {
            let ok = false;
            try { if (state.agent && typeof state.agent.interrupt === 'function') { state.agent.interrupt(); ok = true; } } catch { /* gone */ }
            ctx.reply(msg.id, true, ok);
            return;
          }
          case 'enqueue': {
            const text = String(msg.text || '').trim();
            if (text) (state.queued = state.queued || []).push(text);
            ctx.reply(msg.id, true, !!text);
            return;
          }
          case '_peer_left': {
            collabPeople = [...collabHost.peers].map((p) => ({ name: p.name || '', at: Date.now() }));
            try { collabHost.publish('people', { people: collabPeople }); } catch { /* gone */ }
            return;
          }
          default:
            ctx.reply(msg.id, false, null, `unsupported operation: ${msg.op}`);
        }
      },
    });
    try {
      const info = await collabHost.listen({ port: Number(opts.port) || 0 });
      return info;
    } catch (e) {
      try { collabHost.close(); } catch { /* gone */ }
      collabHost = null;
      return { error: (e && e.message) || String(e) };
    }
  }
  function stopCollab() {
    if (!collabHost) return false;
    try { collabHost.close(); } catch { /* gone */ }
    collabHost = null;
    collabChat = [];
    collabPeople = [];
    return true;
  }
  core.onEvent((e) => collabPublishAgentEvent(e));

  // ---- /tasks panel (kimi's TASK BROWSER) ----------------------------------
  function refreshTasksPanel() {
    const p = state.tasksPanel;
    if (!p) return;
    p.tasks = sortedTasks(state.agent ? state.agent.ctx : { tasks: state.tasks });
    const vis = visibleTasks(p.tasks, p.filter);
    if (p.selectedIndex >= vis.length) p.selectedIndex = Math.max(0, vis.length - 1);
  }

  function openTasksPanel() {
    const tasks = sortedTasks(state.tasks ? { tasks: state.tasks } : {});
    state.tasksPanel = {
      tasks,
      filter: 'all',
      selectedIndex: 0,
      listScroll: 0,
      pendingStop: null,
      flash: '',
      flashTimer: null,
    };
    const vis = visibleTasks(tasks, 'all');
    const runningIdx = vis.findIndex((x) => x.status === 'running');
    state.tasksPanel.selectedIndex = runningIdx >= 0 ? runningIdx : 0;
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
    state.picker = null; state.form = null; state.panel = null;
    renderFrame();
  }

  function closeTasksPanel() {
    const p = state.tasksPanel;
    if (!p) return;
    if (p.flashTimer) clearTimeout(p.flashTimer);
    if (p.pollTimer) clearInterval(p.pollTimer);
    state.tasksPanel = null;
    // Full-screen takeover: its hitbox rows say nothing about the frame that is
    // about to be restored, so the hover highlight goes with it.
    state.hoverHit = null;
    renderFrame();
  }

  function tasksFlash(msg) {
    const p = state.tasksPanel;
    if (!p) return;
    p.flash = msg;
    if (p.flashTimer) clearTimeout(p.flashTimer);
    p.flashTimer = setTimeout(() => { p.flash = ''; renderFrame(); }, 2500);
  }

// ---- /skills and /plugins manager (kimi's registry panel) ------------------

/** Load what the browser shows. */
  async function loadRegistryData(kind) {
    const remote = await import('./remote.js');
    const b = state.registryBrowser;
    if (!b) return;

    // 1. Local data: no network, no await. Available immediately.
    if (kind === 'skills') {
      b.data = {
        installed: listSkills().map((s) => ({ name: s.name, description: s.description })),
        remote: b.data?.remote || [],
        remoteError: '',
      };
    } else {
      const { pluginLoaded } = await import('./plugin.js');
      b.data = {
        loaded: pluginLoaded.map((p) => ({ name: p.name, version: p.version, id: p.id })),
        onDisk: remote.listLocalPlugins(),
        remote: b.data?.remote || [],
        remoteError: '',
      };
    }
    b.busy = 'Fetching the repo list…';
    renderFrame();

    // 2. Remote data, best-effort. A failure is recorded per-half so each tab can say
    //    something true about itself.
    try {
      const listed = kind === 'skills'
        ? await remote.listRemoteSkillsDetailed()
        // THE PLUGIN LIST CARRIES DESCRIPTIONS TOO. A remote catalogue of bare directory names told the
        // reader nothing about what any of them did.
        : await remote.listRemotePluginsDetailed();
      b.data.remote = listed.ok ? listed.items : [];
      b.data.remoteError = listed.ok ? '' : listed.error;
    } catch (e) {
      b.data.remote = [];
      b.data.remoteError = String((e && e.message) || e);
    }
    b.busy = null;
    renderFrame();
  }

  async function openRegistryBrowser(kind) {
    state.registryBrowser = {
      kind,
      tab: kind === 'skills' ? 'installed' : 'loaded',
      selectedIndex: 0,
      data: null,
      busy: null,
      flash: '',
    };
    // Close the other overlays so only one thing owns the screen.
    state.picker = null; state.form = null; state.panel = null;
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
    renderFrame();
    await loadRegistryData(kind);
  }

  function closeRegistryBrowser() {
    state.registryBrowser = null;
    state.hoverHit = null;
    renderFrame();
  }

  /** Run the selected row's action, then reload so the list reflects reality. */
  async function registryAct() {
    const b = state.registryBrowser;
    if (!b || !b.data) return;
    const { visibleRowsForTab } = await import('./registry-browser.js');
    const remote = await import('./remote.js');
    const rows = visibleRowsForTab(b, b.tab);
    const row = rows[Math.min(b.selectedIndex || 0, Math.max(0, rows.length - 1))];
    if (!row || row.disabled || row.action === 'none') return;
    const name = row.name;
    b.busy = row.action.startsWith('install') ? `Installing ${name}…` : `Removing ${name}…`;
    renderFrame();
    try {
      if (row.action === 'install-skill' || row.action === 'reinstall-skill') {
        const r = await remote.installRemoteSkill(name);
        b.flash = r.ok ? `Skill ${r.replaced ? 'updated' : 'installed'}: ${r.name}` : `Install failed: ${r.error}`;
      } else if (row.action === 'remove-skill') {
        const ok = remote.removeLocalSkill(name);
        b.flash = ok ? `Skill removed: ${name}` : `Could not remove ${name}`;
      } else if (row.action === 'install-plugin' || row.action === 'reinstall-plugin') {
        const r = await remote.installRemotePlugin(name);
        b.flash = r.ok ? `Plugin ${r.replaced ? 'updated' : 'installed'}: ${r.name} — restart hncode to load it` : `Install failed: ${r.error}`;
      } else if (row.action === 'remove-plugin') {
        const ok = remote.removeLocalPlugin(name);
        b.flash = ok ? `Plugin removed: ${name} — restart hncode to unload it` : `Could not remove ${name}`;
      }
    } catch (e) {
      b.flash = `Failed: ${String((e && e.message) || e)}`;
    }
    b.busy = null;
    await loadRegistryData(b.kind);
  }

  // Keys for the team panel. The panel module decides WHAT a key means; this does it, which is
  // what keeps the decision testable without a terminal.
  function handleTeamPanelKeyPress(t) {
    const p = state.teamPanel;
    if (!p) return;
    const res = handleTeamPanelKey(p, t);
    if (!res.handled) return;

    if (res.action === 'close') { state.teamPanel = null; renderFrame(); return; }
    if (res.action === 'send') {
      // The panel writes to a member's inbox exactly as `/team msg` does. A teammate cannot
      // tell the two apart, which is the point: the channel is one channel.
      try {
        sendFromPanel(p.teamName, res.to, res.text);
        p.flash = `sent to ${res.to}`;
        setTimeout(() => { if (state.teamPanel === p) { p.flash = ''; renderFrame(); } }, 2500);
      } catch (e) { p.flash = `could not send: ${(e && e.message) || e}`; }
      renderFrame();
      return;
    }
    if (res.action === 'markRead') {
      try { markAllRead(p.teamName, res.name); } catch { /* nothing to mark */ }
      renderFrame();
      return;
    }
    if (res.action === 'permission') {
// The answer goes to the member that asked, and the request is cleared only after the write
      const req = p.pendingPermission;
      if (req) {
        try {
          answerPermission({
            teamName: p.teamName,
            memberName: req.agentId,
            requestId: req.requestId,
            approved: res.approved,
            error: res.approved ? undefined : 'denied by the user',
          });
          p.pendingPermission = null;
          p.flash = res.approved ? `allowed for ${req.agentId}` : `denied for ${req.agentId}`;
          setTimeout(() => { if (state.teamPanel === p) { p.flash = ''; renderFrame(); } }, 2500);
        } catch (e) {
          p.flash = `could not answer: ${(e && e.message) || e}`;
        }
      }
      renderFrame();
      return;
    }

// `k`: kill the selected member. The abort controller fires and the run unwinds.
    if (res.action === 'kill') {
      try {
        const stopped = stopTeammate(p.teamName, res.name);
        p.flash = stopped ? `killed ${res.name}` : `${res.name} was not running`;
      } catch (e) {
        p.flash = `could not kill: ${(e && e.message) || e}`;
      }
      setTimeout(() => { if (state.teamPanel === p) { p.flash = ''; renderFrame(); } }, 2500);
      renderFrame();
      return;
    }

    // `s`: ask it to stop GRACEFULLY. It may refuse if it is mid-task, which is the reason this exists
    // beside `k`: killing a member halfway through a write leaves the file half-written.
    if (res.action === 'shutdown') {
      try {
        mailMod.writeToMailbox(p.teamName, res.name, {
          from: TEAM_LEAD_NAME,
          text: JSON.stringify(protocolMod.shutdownRequest({
            requestId: protocolMod.newRequestId('sd'),
            from: TEAM_LEAD_NAME,
            reason: 'shutdown requested from the team panel',
          })),
        });
        p.flash = `asked ${res.name} to stop`;
      } catch (e) {
        p.flash = `could not ask: ${(e && e.message) || e}`;
      }
      setTimeout(() => { if (state.teamPanel === p) { p.flash = ''; renderFrame(); } }, 2500);
      renderFrame();
      return;
    }

    // `p`: prune every idle member. With five idle teammates the roster is mostly noise.
    if (res.action === 'prune') {
      const names = Array.isArray(res.names) ? res.names : [];
      if (!names.length) {
        p.flash = 'no idle members to prune';
      } else {
        try {
          let killed = 0;
          for (const n of names) if (stopTeammate(p.teamName, n)) killed++;
          p.flash = `pruned ${killed} idle member(s)`;
        } catch (e) {
          p.flash = `could not prune: ${(e && e.message) || e}`;
        }
      }
      setTimeout(() => { if (state.teamPanel === p) { p.flash = ''; renderFrame(); } }, 2500);
      renderFrame();
      return;
    }

// `m`: cycle the selected member's permission mode: ask → auto → yolo → ask.
    if (res.action === 'cycleMode') {
      try {
        const order = ['ask', 'auto', 'yolo'];
        const cur = (teamMod.findMember(p.teamName, res.name) || {}).permissionMode || 'ask';
        const next = order[(order.indexOf(cur) + 1) % order.length];
        teamMod.setMemberMode(p.teamName, res.name, next);
        p.flash = `${res.name}: ${next}${next === 'ask' ? '' : ' (takes effect on restart)'}`;
      } catch (e) {
        p.flash = `could not set mode: ${(e && e.message) || e}`;
      }
      setTimeout(() => { if (state.teamPanel === p) { p.flash = ''; renderFrame(); } }, 3000);
      renderFrame();
      return;
    }
    renderFrame();
  }

// Key handling for the /files tree. A full-screen takeover: it owns every key while open.
  function handleFileTreeKey(t) {
    const ctx = state.fileTree;
    if (!ctx) return false;
    const rows = ctx._rows || visibleRows(ctx.root, ctx.expanded);
    const count = rows.length;

    if (t.key === 'escape' || t.key === 'c-c') {
      state.fileTree = null;
      state.hoverHit = null;
      renderFrame();
      return true;
    }
    if (t.key === 'up' || t.key === 'c-p') { ctx.sel = moveSel(ctx.sel, -1, count); renderFrame(); return true; }
    if (t.key === 'down' || t.key === 'c-n') { ctx.sel = moveSel(ctx.sel, 1, count); renderFrame(); return true; }
    if (t.key === 'home') { ctx.sel = 0; renderFrame(); return true; }
    if (t.key === 'end') { ctx.sel = Math.max(0, count - 1); renderFrame(); return true; }
    if (t.key === 'pgup') { ctx.sel = moveSel(ctx.sel, -10, count); renderFrame(); return true; }
    if (t.key === 'pgdn') { ctx.sel = moveSel(ctx.sel, 10, count); renderFrame(); return true; }

    const cur = rows[ctx.sel];
    if (t.key === 'right' || t.key === 'l') {
      // Open the selected directory. A FILE is left alone: there is nothing under it, and
      // silently doing nothing is better than a message the user did not ask for.
      if (cur && cur.node.dir && !ctx.expanded.has(cur.node.rel)) {
        ctx.expanded.add(cur.node.rel);
        renderFrame();
      }
      return true;
    }
    if (t.key === 'left' || t.key === 'h') {
      if (cur && cur.node.dir && ctx.expanded.has(cur.node.rel)) {
        ctx.expanded.delete(cur.node.rel);
        renderFrame();
        return true;
      }
      // On a closed directory (or a file), go UP to the parent: the usual tree behaviour,
      // and the only way to reach a sibling of a deep node without many keypresses.
      if (cur && cur.node.rel.includes('/')) {
        const parentRel = cur.node.rel.slice(0, cur.node.rel.lastIndexOf('/'));
        const at = rows.findIndex((r) => r.node.rel === parentRel);
        if (at >= 0) { ctx.sel = at; renderFrame(); return true; }
      }
      return true;
    }
    if (t.key === 'c-o') {
      // Expand/collapse the whole tree, so a big repo can be surveyed at once.
      const dirs = allDirs(ctx.root);
      const allOpen = dirs.length > 0 && dirs.every((d) => ctx.expanded.has(d));
      ctx.expanded = allOpen ? new Set() : new Set(dirs);
      renderFrame();
      return true;
    }
    if (t.key === 'enter') {
      if (!cur) return true;
      const rel = cur.node.rel;
// The INSERTED form is relative with forward slashes: that is what the tools accept
      state.input = (state.input || '') + rel;
      state.caret = state.input.length;
      state.fileTree = null;
      refreshMenu(state);
      renderFrame();
      notice(`Inserted ${rel}`, 'info');
      return true;
    }
    if (t.key === 'tab') return true;   // swallow: a tree has no tabs to switch
// Anything else that is a printable character is ignored rather than typed into a
    if (t && t.ch) return true;
    return false;
  }

  function handleRegistryRowKey(t) {
    const b = state.registryBrowser;
    if (!b) return false;

// MOUSE first: the browser is a full-screen takeover, so it gets the same
    if (t.key === 'mousedown' || t.key === 'mousehover') {
// Record the pointer BEFORE anything else, exactly like handleMouse does.
      state._lastMouse = t;
      const hits = b._regHits || [];
      const row = (t.row || 1) - 1;
      const col = (t.col || 1) - 1;
      let hit = null;
      for (let i = hits.length - 1; i >= 0; i--) {
        const hb = hits[i];
        if (hb.row === row && col >= hb.col0 && col <= hb.col1) { hit = hb; break; }
      }
      if (t.key === 'mousehover') {
        // The tint itself is applied by takeoverFrame from `_lastMouse`; here we
        // only keep the row marker in sync and repaint.
        b.hoverIndex = hit && hit.kind === 'regRow' ? hit.index : null;
        renderFrame();
        return true;
      }
      if (!hit) return true;                       // click on empty space: consume it
      if (hit.kind === 'regTab') {
        b.tab = hit.tab;
        b.selectedIndex = 0;
        renderFrame();
        return true;
      }
      if (hit.kind === 'regRow') {
// First click selects; clicking the ALREADY-selected row performs its
        if (b.selectedIndex === hit.index) {
          const action = handleRegistryBrowserKey(b, { key: 'enter' });
          if (action === 'install' || action === 'remove') { void registryAct(); return true; }
        }
        b.selectedIndex = hit.index;   // the index came from the rendered row list
        renderFrame();
        return true;
      }
      return true;
    }

    const action = handleRegistryBrowserKey(b, t);
    if (action === 'close') { closeRegistryBrowser(); return true; }
    if (action === 'install' || action === 'remove') { void registryAct(); return true; }
    if (action === 'reload') { void loadRegistryData(b.kind); return true; }
    renderFrame();
    return true;
  }

  function openTaskOutputViewer(taskId) {
    const ctxLike = state.agent && state.agent.ctx ? state.agent.ctx : { tasks: state.tasks };
    const task = getTask(ctxLike, taskId) || (state.tasks || {})[taskId];
    if (!task) { tasksFlash('No such task: ' + taskId); return; }
    state.tasksViewer = makeViewerState(task);
    renderFrame();
  }

  function closeTaskOutputViewer() {
    state.tasksViewer = null;
    state.hoverHit = null;
    renderFrame();
  }

// Map a mouse token onto the tasks browser's own hitboxes. The browser works in
  function taskPanelHit(p, t) {
    const hits = p._taskHits || [];
    const row = (t.row || 1) - 1;
    const col = (t.col || 1) - 1;
    for (let i = hits.length - 1; i >= 0; i--) {
      const hb = hits[i];
      if (hb.row === row && col >= hb.col0 && col <= hb.col1) return hb;
    }
    return null;
  }

  // Returns true when the key was consumed by the panel / viewer.
  function handleTasksPanelKey(t) {
    const p = state.tasksPanel;
    if (!p) return false;
    const ctxLike = state.agent && state.agent.ctx ? state.agent.ctx : { tasks: state.tasks };
// MOUSE first: the browser is a full-screen takeover, so a click on a row selects
    if (t.key === 'mousehover' || t.key === 'mousedown') {
      const hit = taskPanelHit(p, t);
      if (t.key === 'mousehover') {
        const next = hit ? { row: hit.row, col0: hit.col0, col1: hit.col1 } : null;
        const prev = state.hoverHit;
        const changed = (!!next !== !!prev)
          || (next && prev && (next.row !== prev.row || next.col0 !== prev.col0 || next.col1 !== prev.col1));
        if (changed) { state.hoverHit = next; renderFrame(); }
        // Keep the list row under the pointer highlighted too, so the tint and the
        // per-row marker agree.
        p.hoverIndex = hit && hit.kind === 'taskRow' ? hit.index : null;
        return true;
      }
      if (!hit) return true;                       // a click on empty space: consume it
      if (hit.kind === 'taskRow') {
        p.selectedIndex = hit.index;
        renderFrame();
        return true;
      }
      if (hit.kind === 'taskFooter') {
        // Re-dispatch the click as the KEY that word advertises, so a click and a
        // keypress go through exactly the same path.
        const asKey = { select: null, output: 'enter', stop: 's', refresh: 'r', filter: 'tab', close: 'escape' }[hit.action];
        if (hit.action === 'confirmStop') return handleTasksPanelKey({ ch: 'y' });
        if (hit.action === 'cancelStop') return handleTasksPanelKey({ key: 'escape' });
        if (hit.action === null || asKey == null) return true;
        if (asKey === 'enter') return handleTasksPanelKey({ key: 'enter' });
        if (asKey === 'tab') return handleTasksPanelKey({ key: 'tab' });
        if (asKey === 'escape') return handleTasksPanelKey({ key: 'escape' });
        return handleTasksPanelKey({ ch: asKey });
      }
      return true;
    }
    // Snapshot the STOP target BEFORE the key handler clears pendingStop on 'y'.
    const stopTarget = p.pendingStop;
    const action = handleTasksBrowserKey(p, t);
    p.tasks = sortedTasks(ctxLike);
    const vis = visibleTasks(p.tasks, p.filter);
    const sel = vis[p.selectedIndex];

    switch (action) {
      case 'close': closeTasksPanel(); return true;
      case 'toggleFilter':
        p.filter = p.filter === 'all' ? 'active' : 'all';
        p.selectedIndex = 0;
        break;
      case 'refresh':
        p.tasks = sortedTasks(ctxLike);
        tasksFlash('Refreshed');
        break;
      case 'stopIgnored':
        tasksFlash((sel ? sel.taskId : '') + ' is already terminal - nothing to stop.');
        break;
      case 'requestStop':
        // Nothing to do yet: the footer now asks for Y to confirm.
        break;
      case 'cancelStop':
        tasksFlash('Stop cancelled');
        break;
      case 'confirmStop': {
        // 'y' was pressed: stop the task that was pending.
        stopTask(ctxLike, stopTarget);
        p.tasks = sortedTasks(ctxLike);
        break;
      }
      case 'openOutput':
        if (sel) openTaskOutputViewer(sel.taskId);
        return true;
      default:
        break;
    }
    renderFrame();
    return true;
  }

  // Kill / abort one task by id. An agent OR teammate task aborts through its
  // controller (`_abort`); a process is killed as a tree (Windows) or by signal.
  function stopTask(ctxLike, id) {
    if (!id) return;
    const tk = getTask(ctxLike, id) || (state.tasks || {})[id];
    if (!tk || tk.status !== 'running') return;
    try {
      if (typeof tk._abort === 'function') {
        tk._abort();
      } else if (tk.pid) {
        if (process.platform === 'win32') {
          try { cp.spawnSync('taskkill', ['/pid', String(tk.pid), '/t', '/f'], { stdio: 'ignore' }); } catch {}
        } else {
          try { process.kill(tk.pid, 'SIGTERM'); } catch {}
        }
      }
    } catch {}
    settleTask(tk, 'killed', { stopReason: 'User initiated stop' });
    tasksFlash('Stopped ' + id);
  }

  function handleTasksViewerKey(t) {
    const v = state.tasksViewer;
    if (!v) return false;
    // Refresh from the live store so a running task's tail keeps moving.
    const ctxLike = state.agent && state.agent.ctx ? state.agent.ctx : { tasks: state.tasks };
    const fresh = getTask(ctxLike, v.task.taskId);
    if (fresh) v.task = fresh;
    const action = handleViewerKey(v, t, dims().rows);
    if (action === 'close') closeTaskOutputViewer();
    else renderFrame();
    return true;
  }

  if (!stdin.isTTY) {
    return 1;
  }
  let wasRaw = false;
  try { stdin.setRawMode(true); wasRaw = true; } catch { wasRaw = false; }
  stdin.resume();
  stdin.setEncoding('utf8');

// ASK THE TERMINAL before writing anything it might not understand. Three things
  const probe = await probeTerminal({ stdin, stdout });
  const caps = terminalCaps();
  if (caps.bg) state.termBg = caps.bg;
// Tell the palette resolver which way the terminal goes. `auto` needs this and nothing
  const lightBg = isLightBg(caps.bg);
  setLightBackground(lightBg);
  state.lightBg = lightBg;
// An EXPLICIT theme wins over the probe: a user who named one has told us. `auto` is the
  const configuredTheme = (cfg.raw && cfg.raw.theme) || 'auto';
  state.theme = hasTheme(configuredTheme) ? configuredTheme : 'auto';
  setTheme(state.theme);



// ONLY NOW may the alternate screen be entered. Everything above is a query whose reply
  stdout.write(alternateScreen(true));
  stdout.write(clearScreen());
// From here the TUI owns stdout: every frame is painted as a whole screen, so a stray console.log from
  try { setPluginLoggerTui(true); } catch { /* the logger is best-effort */ }
// Adopt the session's title immediately. A RESUMED session already has one, and without
  writeWindowTitle(session, stdout);
// `>3u` = DISAMBIGUATE (1) + REPORT EVENT TYPES (2).
  if (process.env.HNCODE_NO_KITTY_KEYS !== '1' && kittyKeysUsable()) stdout.write('\x1b[>3u');
// Mouse modes, enabled per mode and only when the terminal said it KNOWS that mode.
  const mouseOff = process.env.HNCODE_NO_MOUSE === '1';
  const wants = (name, cap) => !mouseOff && cap !== false
    && !(name === 'hover' && process.env.HNCODE_NO_MOUSE_HOVER === '1');
  stdout.write('\x1b[?2004h');
  if (wants('click', caps.mouseClick) || wants('drag', caps.mouseDrag)) {
    // SGR (`?1006`) is the coordinate encoding for everything above; it goes with them.
    stdout.write('\x1b[?1006h');
    if (wants('click', caps.mouseClick)) stdout.write('\x1b[?1000h');
    if (wants('drag', caps.mouseDrag)) stdout.write('\x1b[?1002h');
  }
  if (wants('hover', caps.mouseHover)) stdout.write('\x1b[?1003h');
// Start the PowerShell clipboard helper now: its cold start is seconds long,
  setTimeout(warmClipboard, 0);
  setTip(state);
// Fill the git badge: asynchronously, AFTER the first paint. It used to run
  refreshGitInfo(state, { force: true });
// THE BOOT FADE STARTS AT THE FIRST FRAME THAT CAN SHOW IT. `_bootAt` used to be
  state._bootArm = true;
  renderFrame();

// MCP: connect in the BACKGROUND, now that the UI is on screen. Each server
  if (typeof opts.mcpConnect === 'function') {
    Promise.resolve()
      .then(() => opts.mcpConnect({
// Project-scope servers (the workspace's OWN .hncode/mcp.json) spawn
        approveProjectServer: (name, def) => new Promise((resolve) => {
          const target = def && def.url
            ? def.url
            : `${(def && def.command) || ''} ${((def && def.args) || []).join(' ')}`.trim();
          state.approvalPending = {
            toolName: 'MCP server',
            args: {},
            desc: `Start project MCP server "${name}" (${target})?`,
            detail: [
              'This server is defined by THIS WORKSPACE (.hncode/mcp.json), not by you.',
              'Approving runs its command on this machine. Esc refuses for this launch.',
            ],
            resolve,
          };
          renderSoon();
        }),
      }))
      .then((res) => {
        const servers = (res && res.servers) || [];
        if (!servers.length) return;
// The notice line is a SINGLE status-line row, so report all servers in
        const okServers = servers.filter((s) => s.ok);
        const skipped = servers.filter((s) => s.skipped);
        const bad = servers.filter((s) => !s.ok && !s.skipped);
        const parts = [];
        if (okServers.length) {
          const tools = okServers.reduce((n, s) => n + (s.toolCount || 0), 0);
          const names = okServers.map((s) => s.name).join(', ');
          parts.push(`MCP connected: ${names} (${tools} tool${tools === 1 ? '' : 's'})`);
        }
        if (skipped.length) {
          parts.push(`MCP not started (needs approval): ${skipped.map((s) => s.name).join(', ')}`);
        }
        if (bad.length) {
          parts.push(`MCP failed: ${bad.map((s) => s.name).join(', ')}`);
        }
        notice(parts.join(' · '), bad.length ? 'error' : 'info');
        // A connecting server may have changed the tool list; repaint so any
        // tool-count readout is current.
        renderFrame();
      })
      .catch(() => { /* MCP must never break the session */ });
  }

  const tipTimer = setInterval(() => { setTip(state); renderFrame(); }, TIP_INTERVAL);
// Git badge: a fixed 15s cadence. Deliberately NOT tied to the frame loop (that
  const gitTimer = setInterval(() => {
    if (state.running) return;
    const before = state._gitInfo && `${state._gitInfo.branch}|${state._gitInfo.insertions}|${state._gitInfo.deletions}`;
    refreshGitInfo(state, { force: true });
    const after = state._gitInfo && `${state._gitInfo.branch}|${state._gitInfo.insertions}|${state._gitInfo.deletions}`;
    if (before !== after) renderFrame();
  }, GIT_REFRESH_MS);
// SCHEDULES (/schedule): checked every 30s, because a cron expression has minute
  let lastScheduleCheck = '';
  const scheduleTimer = setInterval(() => {
    if (state.running) return;
    const configFile = hncodeConfigFile();
    let history;
    try { history = readScheduleHistory(configFile); } catch { return; }
    let due;
    try { due = dueWithHistory(cfg.schedule, history); } catch { return; }
    if (!due.length) return;
    lastScheduleCheck = due[0].minuteKey;
    history = { ...history };
    for (const d of due) history[d.id] = d.minuteKey;
    writeScheduleHistory(configFile, history);
    for (const d of due) {
      notice(`Schedule "${d.id}" is due — queuing its prompt.`, 'info');
      try { sendPrompt(d.prompt, { fromSchedule: d.id }); }
      catch (e) { notice(`Schedule "${d.id}" could not queue its prompt: ${e.message}`); }
    }
  }, 30 * 1000);
  void lastScheduleCheck;
  const spinTimer = setInterval(() => {
    if (!state.running) return;
// Monotonic tick counter: do NOT wrap it at SPINNER.length, or the
    state.spin = (state.spin || 0) + 1;
// Coalesced like every other repaint trigger: a direct paintNow here ran a
    renderSoon();
  }, 80);

// Paced reveal tick. The 80ms spinner tick above is too coarse for this: at 12.5
  const STREAM_TICK_MS = 16;
  const streamTimer = setInterval(() => {
    if (streamBuf.isEmpty) return;
    if (drainStream()) renderSoon();
  }, STREAM_TICK_MS);
  if (streamTimer.unref) streamTimer.unref();

// Pasted-burst flush tick: a silent burst flushes into one paste, during a turn too.
  const burstTimer = setInterval(() => {
    const r = state.pasteBurst && state.pasteBurst.flushIfDue(Date.now());
    if (!r) return;
    if (r.pasted !== undefined) {
      if (r.pasted) insertComposerPaste(r.pasted);
    } else if (r.typed) {
      state.input = state.input.slice(0, state.caret) + r.typed + state.input.slice(state.caret);
      state.caret++;
      refreshMenu(state);
    }
    renderSoon();
  }, 16);
  if (burstTimer.unref) burstTimer.unref();

// Animation tick: every animated row redraws at FRAME_MS.
  const animTimer = setInterval(() => {
    if (!state.running) return;
    renderSoon();
  }, FRAME_MS);
  if (animTimer.unref) animTimer.unref();

// NOTICE MOTION ticker: animTimer only runs during a turn, so a notice raised while idle got its
  const noticeAnimTimer = setInterval(() => {
    if (!state.notice || !state._noticeAt) return;
    const elapsed = Date.now() - state._noticeAt;
    const fadeOutFrom = NOTICE_LIFE_MS - NOTICE_OUT_MS;
    if (elapsed < TYPEWRITER_MS || elapsed >= fadeOutFrom) renderSoon();
  }, FRAME_MS);
  if (noticeAnimTimer.unref) noticeAnimTimer.unref();

// CHROME MOTION ticker: the panels, the `/` menu, the `@` list and the picker card each
  const chromeAnimTimer = setInterval(() => {
    const now = Date.now();
    const live = (stamp, ms) => { const at = Number(stamp) || 0; return at > 0 && now - at < ms; };
    if (live(state._menuOpenAt, 250) || live(state._mentionOpenAt, 250)
        || live(state._todoOpenAt, 250)
        || live(state._queueOpenAt, 250)
        || live(state._bootAt, BOOT_TYPEWRITER_MS)
        || live(state._bootExitAt, BOOT_EXIT_MS)
        || tweensLive(state, now)
// THE GHOST COUNTS, NOT ONLY THE TWEEN. `tweenLive` goes false the instant the
        || (state._pickerGhost && !state.picker)
        || tweenLive(state._pickerTween, now)) renderSoon();
  }, FRAME_MS);
  if (chromeAnimTimer.unref) chromeAnimTimer.unref();

  const TOK_WINDOW_MS = 1000;
  const tokTimer = setInterval(() => {
// FROZEN MEANS FROZEN: AND ONLY AFTER THE TURN ENDS. A turn's last window count is
    if (state._tokFrozen) return;
    const times = state._tokTimes;
    if (!times || !times.length) {
      if (state.tokRate !== 0) { state.tokRate = 0; renderSoon(); }
      return;
    }
    const cutoff = Date.now() - TOK_WINDOW_MS;
    let drop = 0;
    while (drop < times.length && times[drop] < cutoff) drop++;
    if (drop) times.splice(0, drop);
    const rate = times.length;
    if (rate > 0) state._lastTokRate = rate;
    if (rate !== state.tokRate) { state.tokRate = rate; renderSoon(); }
  }, 50);

// ---- auto-update (background + SILENT, never blocks the TUI) --------------
  let autoCheckTimer = null;
  let autoCheckInflight = false;
// Report what the LAST background install did, once. An install cannot change the
  {
    const stamp = upd.readUpdateStamp();
    if (stamp && stamp.status === 'installed') {
      notice(uiText(`Updated to ${stamp.version || 'a newer version'} — restart hncode to use it`));
      upd.clearUpdateStamp();
    } else if (stamp && stamp.status === 'error') {
      // Left in place: /update reports it with the full npm output on demand, and the
      // one-line summary here would be lost in the startup scroll.
      notice(uiText('The last background update failed. Run /update to see why.'));
    }
  }
  const runAutoCheck = async () => {
    if (!cfg.autoUpdate || autoCheckInflight) return;
    autoCheckInflight = true;
    try {
// SAY SO WHEN AN INSTALL STARTS. The check itself stays quiet (up to date, or the
      const r = await upd.checkAndUpdate({
        onSettled: ({ ok, version }) => {
          if (ok) notice(uiText(`Updated to ${version || 'a newer version'} — restart hncode to use it`), 'info');
          else notice(uiText('The last background update failed. Run /update to see why.'), 'error');
        },
      });
      if (r && r.status === 'installing') {
        notice(uiText(`New version ${r.latest} — installing in background; restart when it finishes`), 'info');
      }
    } catch { /* silent */ }
    finally { autoCheckInflight = false; }
  };
  if (cfg.autoUpdate) {
    setTimeout(() => { void runAutoCheck(); }, 800);
    autoCheckTimer = setInterval(() => { void runAutoCheck(); }, upd.AUTO_UPDATE_INTERVAL_MS);
    if (autoCheckTimer.unref) autoCheckTimer.unref();
  }


  // Keys typed while the capability probe owned stdin were handed back rather than
  // dropped, so the composer starts with them instead of losing them.
  let keyBuf = probe.rest || '';
  try { fs.appendFileSync(path.join(os.tmpdir(), "kbuf.txt"), "probe.rest=" + JSON.stringify(probe.rest) + "\n"); } catch {} // __KEYBUF_PROBE__
  let escTimer = null;
  let escRetries = 0;
  let confirmTimer = null;
  const flushEsc = () => {
    escTimer = null;
    escRetries++;
    const { tokens, rest } = tokenize(keyBuf);
    keyBuf = rest;
    for (const t of tokens) handleKey(t);
    if (keyBuf) {
      if (escRetries > 4) {
        handleKey({ key: 'escape' });
        keyBuf = '';
        escRetries = 0;
      } else {
        escTimer = setTimeout(flushEsc, 40);
      }
    } else {
      escRetries = 0;
    }
  };

// A terminal that did not answer the capability probe in time may still answer
  const replyFilterUntil = probe.complete ? 0 : Date.now() + 2000;

  stdin.on('data', (chunk) => {
// `HNCODE_TRACE_KEYS` makes every inbound chunk and every key it produced visible in
    const traceKeys = process.env.HNCODE_TRACE_KEYS === '1';
    if (traceKeys) traceKey('chunk', chunk);
    if (Date.now() < replyFilterUntil) {
      chunk = stripProbeReplies(chunk);
      if (traceKeys) traceKey('after-probe-filter', chunk);
      if (!chunk) return;
    }
    keyBuf += chunk;
    escRetries = 0;
    if (escTimer) clearTimeout(escTimer);
    const { tokens, rest } = tokenize(keyBuf);
    keyBuf = rest;
    for (const t of tokens) {
      if (traceKeys) traceKey('key', t);
      handleKey(t);
    }
    if (keyBuf) {
      escTimer = setTimeout(flushEsc, 40);
    }
  });

// Keys the probe handed back are dispatched HERE. The handler above only runs on a
  if (keyBuf) {
    setImmediate(() => {
      if (!keyBuf) return;
      const { tokens, rest } = tokenize(keyBuf);
      keyBuf = rest;
      for (const t of tokens) handleKey(t);
    });
  }

  function mouseToCell(t) {
    const { cols } = dims();
    const col = Math.max(0, Math.min(cols - 1, (t.col || 1) - 1));
    const screenRow = (t.row || 1) - 1;
// Translate the SCREEN row into a row WITHIN the body, using the body's own
    if (state._bodyScreenTop == null) {
      return { col, screenRow, rowInBody: -1, lineIdx: -1, row: -1 };
    }
    const screenTop = state._bodyScreenTop;
    const rowInBody = screenRow - screenTop;
    const lineIdx = (state._bodyTop != null ? state._bodyTop : 0) + rowInBody;
// A row outside the body (the padding above it, or the chrome below) maps to
    const idx = (rowInBody < 0 || lineIdx < 0) ? -1 : lineIdx;
// `row` is the canonical field the selection model uses (the same name the
    return { col, screenRow, rowInBody, lineIdx: idx, row: idx };
  }
  function isOnScrollbar(t) {
    if (!state._sb) return false;
    const { cols } = dims();
    return (t.col || 1) === cols;
  }
// Drag the thumb. `rowF` may be fractional (the pointer reports sub-cell
  function scrollFromThumb(rowF) {
    const sb = state._sb;
    if (!sb) return;
// `sb` is the scrollbar geometry of the frame currently on screen, so it is only
    state.scroll = scrollFromThumbPos(sb, rowF, state.sbDragOffset || 0);
    dropScrollPin(state);   // deliberate move: reseed the anchor on the next paint
    renderFrame();
  }
// Advance the AskUserQuestion dialog after a question is answered: next question,
  function advanceQuestion(qs) {
    const total = qs.items.length;
    if (qs.index < total) {
      if (!qs.remember) qs.remember = new Map();
          qs.remember.set(qs.index, { sel: qs.sel, picked: new Set(qs.picked), otherText: qs.otherText || '' });
    }
    if (qs.index < total - 1) {
      qs.index++;
      const back = qs.remember && qs.remember.get(qs.index);
      qs.sel = back ? back.sel : 0;
      qs.picked = back ? new Set(back.picked) : new Set();
      // A FREE-TEXT QUESTION ARRIVES FOCUSED: the field is its only row, so leaving it un-focused would show
      // a question the user cannot answer.
      const q = qs.items[qs.index];
      if (q && q.freeText) {
        qs.editing = 'other';
        // THE RECORDED TEXT for THIS question: `otherText` is shared by every question, so it holds whichever
        // answer was edited most recently: or nothing, once submitting cleared it.
        qs.editingText = (back && back.otherText) || '';
        qs.otherText = qs.editingText;
        qs.editingCaret = qs.editingText.length;
      }
      return;
    }
    qs.index = total;   // the Other tab
    qs.editing = 'supplement';
    qs.editingText = qs.supplement || '';
    qs.editingCaret = qs.editingText.length;
  }
  function hitAt(t) {
    const hbs = state._hitboxes || [];
    const row = (t.row || 1) - 1;
    const col = (t.col || 1) - 1;
    for (let i = hbs.length - 1; i >= 0; i--) {
      const hb = hbs[i];
      if (hb.row === row && col >= hb.col0 && col <= hb.col1) return hb;
    }
    return null;
  }

// Close whatever OVERLAY is up, honouring its cancel callback. Shared by the
  function capturePickerGhost() {
    const p = state.picker;
    if (!p) return null;
    return {
      ...p,
      _items: Array.isArray(p.items) ? p.items.slice() : [],
      _query: state.pickerQuery || '',
      _category: state.pickerCategory || null,
    };
  }
// Close the current picker, whether from a pick, a click-outside or Esc. ONE place does
  function closePicker() {
    const cb = state.picker && state.picker.onCancel;
    state._pickerGhost = capturePickerGhost();
    // THE FADE-OUT RETARGETS THE SAME TWEEN: from wherever the opacity is now (mid-rise
    // or fully shown) down to 0. `to: null` resolves to 0 at draw time.
    {
      const now = Date.now();
      const cur = state._pickerTween;
      const at = cur ? Math.max(0, Math.min(1, tweenValue(cur, now))) : 1;
      state._pickerTween = { from: at, to: null, at: now, dur: PICKER_FALL_MS, kind: 'linear' };
    }
    state.picker = null;
    state.pickerQuery = '';
    state.pickerCategory = null;
    if (cb) cb();
  }
  function dismissOverlay() {
    state.hoverHit = null;
    if (state.picker) {
      closePicker();
      return true;
    }
    if (state.form) { state.form = null; return true; }
    if (state.panel) { state.panel = null; return true; }
    if (state.editor) { state.editor = null; return true; }
    return false;
  }
// Run a command from a STATUS-LINE CLICK. The command opens a picker, and
  function dispatchFromStatusBar(cmd) {
    const savedInput = state.input || '';
    const savedCaret = state.caret || 0;
    Promise.resolve(dispatch(cmd, '', state, cfg, session, cmdHost, submit, stdout))
      .catch((err) => { appErr('status dispatch failed: ' + ((err && err.message) || err)); })
      .then(() => {
        // Only restore when the picker is the thing now open and it did not itself
        // seed the composer, a command may legitimately write to state.input.
        if (state.picker && !(state.input || '')) {
          state.input = savedInput;
          state.caret = Math.min(savedCaret, savedInput.length);
        }
        renderFrame();
      });
    renderFrame();
  }
  function dispatchHit(hb) {
    if (!hb) return false;
// A hitbox is a row RANGE, so its geometry is only meaningful once the frame that
    if (hb.row !== undefined) flushFrame();
    switch (hb.kind) {
      case 'mentionItem': {
// Mirror menuItem: clicking an @candidate selects AND accepts it. The
        state.mentionSel = hb.index;
        acceptMention();
        return true;
      }
      case 'menuItem': {
        state.menuSel = hb.index;
        const cmd = state.menuList[hb.index];
        if (cmd) {
// A second-level ARGUMENT word is not a command: clicking it completes it
          if (cmd._argWord) {
            acceptMenuSelection(state);
            refreshMenu(state);
            renderFrame();
            return true;
          }
          state.menuOpen = false; state.menuList = []; state.menuSel = 0; state.menuOffset = 0;
          state.input = ''; state.caret = 0;
          dispatch(cmd.name, '', state, cfg, session, cmdHost, submit, stdout);
          if (state._quit) { quit(); return true; }
          renderFrame();
        }
        return true;
      }
      case 'statusMode': {
// Click the permission-mode group in the status line -> /permission (the
        dispatchFromStatusBar('permission');
        return true;
      }
      case 'statusModel': {
        // Click the model name in the status line -> /model (see statusMode).
        dispatchFromStatusBar('model');
        return true;
      }
      case 'statusTasks': {
// Click the running-task badge -> the task panel, where the tasks are listed and
        dispatchFromStatusBar('tasks');
        return true;
      }
      case 'composerRow': {
        const { cols } = dims();
        const insideW = Math.max(0, cols - 2);
        const layout = composerLayout(state, insideW);
        const t = state._lastMouse;
        const clickCol = t ? (t.col || 1) - 1 : 1;
// The row is ` > text`: 0-based 0 is the leading pad, 1-2 the `> ` prefix, and
        const colInContent = Math.max(0, clickCol - 1);
        const idx = composerTextIndexAt(layout, hb.rowIdx, colInContent);

// CTRL+CLICK on a collapsed paste expands it in place.
        if (t && t.ctrl) {
          // `idx` is already the input index, so the helper does not convert again: see its comment.
          const expanded = expandPasteMarkerAt(state, idx, () => refreshMenu(state));
          if (expanded) { renderFrame(); return true; }
        }

        state.caret = idx;
        // Store mousedown position for potential drag selection in the composer.
        state._composerMouseDown = { row: hb.rowIdx, col: idx, caret: idx };
        state.composerSel = null;
        renderFrame();
        return true;
      }
      case 'editor': {
        if (!state.editor) return false;
        const ed = state.editor;
        const ls = ed.text.split('\n');
        // `line` is the text-line index (see the addHit above); `row` would have
        // been mangled by the frame's topPad/topTrim correction.
        ed.caretRow = Math.max(0, Math.min(ls.length - 1, hb.line));
// Put the caret at the clicked COLUMN, converting the terminal's VISUAL
        const t = state._lastMouse;
        const col = t ? Math.max(0, (t.col || 1) - 1) : 0;
        ed.caretCol = charIndexForVisualCol(ls[ed.caretRow] || '', col);
// A PRESS BEGINS A DRAG. The anchor is where the selection starts; `head` follows the pointer. That
        ed.sel = { anchor: { row: ed.caretRow, col: ed.caretCol }, head: { row: ed.caretRow, col: ed.caretCol } };
        ed.dragging = true;
        renderFrame();
        return true;
      }
      case 'pickerItem': {
        if (!state.picker) return false;
        state.picker.sel = hb.index;
        if (state.picker.footerFor) {
          const it2 = pickerFiltered(state)[hb.index];
          state.picker.footer = state.picker.footerFor(it2, state.picker.footer);
        }
        const it = pickerFiltered(state)[hb.index];
        if (it) {
          const before = state.picker;
          const done = state.picker.onPick ? state.picker.onPick(it) : true;
// A picker whose footer holds the second half of the decision (/model) stays
          if (state.picker === before && state.picker.clickKeepsOpen && state.picker.footer) { renderFrame(); return true; }
          if (done && state.picker === before) closePicker();
          renderFrame();
        }
        return true;
      }
      case 'pickerCategory': {
// Click a category tab ("All" / a provider). Mirrors Tab: switch the active
        if (!state.picker) return false;
        state.pickerCategory = hb.label;
        state.picker.sel = 0;
        state.pickerQuery = '';
        renderFrame();
        return true;
      }
      case 'pickerFooterOpt': {
        if (!state.picker || !state.picker.footer) return false;
        state.picker.footer.focused = true;
        state.picker.footer.value = hb.option;
// Only a picker that declares onFooterPick treats a click on an option as the
        if (state.picker.onFooterPick) {
          const before = state.picker;
          if (state.picker.onFooterPick(hb.option) && state.picker === before) {
            closePicker();
          }
        }
        renderFrame();
        return true;
      }
      case 'formField': {
        if (!state.form) return false;
        state.form.fieldIdx = hb.index;
        renderFrame();
        return true;
      }
      case 'formType': {
        if (!state.form) return false;
        const f = state.form;
        f.fieldIdx = (f.fields || []).length;
        f.type = hb.option;
// A click on the Type is the LAST decision in this form, so it submits: the
        if (f.typeClickSubmits) {
          const values = {};
          for (const fl of f.fields || []) values[fl.key] = String(fl.value || '').trim();
          state.form = null;
          f.onSubmit(values, f.type);
          renderFrame();
          return true;
        }
        renderFrame();
        return true;
      }
      case 'pickerBody': {
// A click inside the picker popup (title, hint, border, margins of an
        return true;
      }
      case 'panelBody': {
// A click inside the info panel (h.openPanel): consume it so the mousedown
        return true;
      }
      case 'questionTab': {
// Clicking a tab label switches to that question. `hb.index` is the tab's position; the trailing one is
        if (!state.question) return false;
        const qs = state.question;
        if (qs.editing === 'other') qs.otherText = qs.editingText || '';
        else if (qs.editing === 'supplement') qs.supplement = qs.editingText || '';
        qs.editing = null;
        const totalTabs = qs.items.length;
        if (qs.index < totalTabs) {
          if (!qs.remember) qs.remember = new Map();
          qs.remember.set(qs.index, { sel: qs.sel, picked: new Set(qs.picked) });
        }
        qs.index = Math.max(0, Math.min(totalTabs, hb.index));
        const backTab = qs.index < totalTabs && qs.remember ? qs.remember.get(qs.index) : null;
        qs.sel = backTab ? backTab.sel : 0;
        qs.picked = backTab ? new Set(backTab.picked) : new Set();
        if (qs.index === totalTabs) {
          qs.editing = 'supplement';
          qs.editingText = qs.supplement || '';
          qs.editingCaret = qs.editingText.length;
        }
        renderFrame();
        return true;
      }
      case 'questionItem': {
// Click an option in the AskUserQuestion dialog. `hb.index` is the position
        if (!state.question) return false;
        const qs = state.question;
        const total = qs.items.length;
        if (qs.index >= total) return true;            // on the "Other" tab: nothing to pick
        if (qs.editing) return true;                    // a text field owns the keys
        const cur = qs.items[qs.index] || { options: [] };
        const options = cur.options || [];
        const isOther = hb.index >= options.length;     // the trailing "Other" row
        qs.sel = hb.index;
        if (isOther) {
          // Mirror Enter/Space on the Other row: open its free-text editor.
          qs.editing = 'other';
          qs.editingText = qs.otherText || '';
          qs.editingCaret = qs.editingText.length;
          renderFrame();
          return true;
        }
        if (cur.multiSelect) {
          // Toggle, exactly like Space: do NOT advance; multi-select needs an
          // explicit Enter to confirm.
          if (qs.picked.has(hb.index)) qs.picked.delete(hb.index); else qs.picked.add(hb.index);
          renderFrame();
          return true;
        }
        // Single-select: choose and advance to the next question, like Enter.
        qs.answers[cur.question] = options[hb.index] && options[hb.index].label;
        advanceQuestion(qs);
        renderFrame();
        return true;
      }
      case 'backToBottom': {
// The tip-row control that appears once the reader has scrolled up. Jump to the
        state.scroll = 0;
        dropScrollPin(state);
        renderFrame();
        return true;
      }
      default:
        return false;
    }
  }
  function handleMouse(t) {

    state._lastMouse = t;
// Every branch below maps the pointer through geometry `composeFrame` produced: 
    flushFrame();
    if (t.key === 'mousedown') {
      const hb = hitAt(t);
      if (hb && dispatchHit(hb)) return;
    }
    if (state.picker || state.form || state.panel || state.editor) {
// RIGHT-CLICK REACHES THE MENU even though an overlay owns the screen.
      if (t.key === 'rightclick') {
        openContextMenu(t);
        return;
      }
      if (t.key === 'wheelup' || t.key === 'wheeldown') handleKey(t);
// Hover must still update, or a picker row never lights up: the early
      if (t.key === 'mousehover') {
        const hb = hitAt(t);
// Same exclusion as the normal path: the composer rows are click targets
        const next = (hb && hb.kind !== 'composerRow') ? { row: hb.row, col0: hb.col0, col1: hb.col1 } : null;
        const prev = state.hoverHit;
        const changed = (!!next !== !!prev)
          || (next && prev && (next.row !== prev.row || next.col0 !== prev.col0 || next.col1 !== prev.col1));
        if (changed) { state.hoverHit = next; renderFrame(); }
        return;
      }
// Clicking OUTSIDE the overlay dismisses it, the way every menu behaves.
      if (t.key === 'rightclick' && state.picker && state.picker.anchor) {
        openContextMenu(t);
        return;
      }
      if (state.editor && state.editor.dragging && t.key === 'mousemove') {
        editorDragTo(t.row, t.col);
        return;
      }
      if (t.key === 'mousedown' && !hitAt(t)) {
        dismissOverlay();
        renderFrame();
        return;
      }
      return;
    }
    if (t.key === 'mousedown') {
      if (isOnScrollbar(t)) {
        const sb = state._sb;
        const { rowInBody } = mouseToCell(t);
        state.sbDrag = true;
// Grab INSIDE the thumb, so it does not jump under the pointer; off the
        const len = sb.thumbLenF != null ? sb.thumbLenF : sb.thumbLen;
        state.sbDragOffset = (rowInBody >= sb.thumbStart && rowInBody < sb.thumbStart + sb.thumbLen)
          ? rowInBody - sb.thumbStart : len / 2;
        scrollFromThumb(rowInBody);
        return;
      }
// THE TITLE BAND HAS TWO CONTROLS, and they must not share a hitbox.
      const hitTitle = hitAt(t);
      if (hitTitle && hitTitle.kind === 'titleBar') {
        openTitleEditor();
        return;
      }
      if (hitTitle && hitTitle.kind === 'titleResize') {
        state.titleResizeDrag = true;
        state.titleResizeStart = { row: t.row, rows: titleRowCount(state) };
        renderFrame();
        return;
      }
      // The todo panel's top rule is a resize handle: pressing it starts a drag, and the panel height follows the
      // pointer. This has to come before the transcript-selection arming below, or the press starts a selection.
      const hitTodo = hitAt(t);
      if (hitTodo && hitTodo.kind === 'todoResize') {
        state.todoResizeDrag = true;
        state.todoResizeStart = { row: t.row, rows: todoRowCount(state) };
        renderFrame();
        return;
      }
      // The queue panel's top rule is also a resize handle.
      const hitQueue = hitAt(t);
      if (hitQueue && hitQueue.kind === 'queueResize') {
        state.queueResizeDrag = true;
        state.queueResizeStart = { row: t.row, rows: queueRowCount(state) };
        renderFrame();
        return;
      }
      // Don't start selection on single click, wait for drag.
      const cell = mouseToCell(t);
// Pressing the padding above the transcript must NOT arm a selection:
      state._mouseDownPos = (cell.lineIdx < 0) ? null : { row: cell.lineIdx, col: cell.col };
// NOTE: the existing selection is deliberately NOT cleared here. It used to
      state._selDragged = false;
      renderFrame();
      return;
    }
    if (t.key === 'mousehover') {
      const onBar = state._sb ? isOnScrollbar(t) : false;
      if (onBar !== state.sbHover) { state.sbHover = onBar; renderFrame(); }
      const hb = hitAt(t);
      // The todo resize handle gets its own hover flag so its rule lights up.
      const onTodoRule = !!(hb && hb.kind === 'todoResize');
      if (onTodoRule !== state.todoResizeHover) { state.todoResizeHover = onTodoRule; renderFrame(); }
      // THE BAND LIGHTS UP FOR EITHER OF ITS ROWS. The name and the rule are two controls, but they are one piece
      // of chrome: highlighting only half of it would read as a rendering fault.
      const onTitle = !!(hb && (hb.kind === 'titleBar' || hb.kind === 'titleResize'));
      if (onTitle !== state.titleHover) { state.titleHover = onTitle; renderFrame(); }
      // The queue resize handle also gets a hover flag.
      const onQueueRule = !!(hb && hb.kind === 'queueResize');
      if (onQueueRule !== state.queueResizeHover) { state.queueResizeHover = onQueueRule; renderFrame(); }

// A COLLAPSED PASTE UNDER THE POINTER is highlighted and explained. This is the only hover cue in
      let pasteHover = null;
      if (hb && hb.kind === 'composerRow') {
        const { cols } = dims();
        const insideW = Math.max(0, cols - 2);
        const layout = composerLayout(state, insideW);
// The SAME offset the click path uses (see `composerRow` above): the old -3
        const clickCol = Math.max(0, (t.col || 1) - 1 - 1);
        pasteHover = pasteMarkerIdAt(state.input || '', composerTextIndexAt(layout, hb.rowIdx, clickCol));
      }
      if (pasteHover !== state.pasteHover) {
        state.pasteHover = pasteHover;
// The notice line is the second half of the cue: the highlight says WHICH, the hint says WHAT a
        if (pasteHover != null) notice(uiText('Ctrl+Click to expand it'), 'info');
        else clearNotice();
        renderFrame();
      }

// The composer rows stay click targets, mousedown places the caret, but
      const next = (hb && hb.kind !== 'composerRow') ? { row: hb.row, col0: hb.col0, col1: hb.col1 } : null;
      const prev = state.hoverHit;
      const changed = (!!next !== !!prev)
        || (next && prev && (next.row !== prev.row || next.col0 !== prev.col0 || next.col1 !== prev.col1));
      if (changed) { state.hoverHit = next; renderFrame(); }
      return;
    }
    if (t.key === 'mousemove') {
      if (state.editor && state.editor.dragging) {
        editorDragTo(t.row, t.col);
        return;
      }
      if (state.sbDrag) { scrollFromThumb(mouseToCell(t).rowInBody); return; }
      // Dragging the title rule resizes how many rows of NAME are shown: moving DOWN reveals more of a wrapped
      // name. The band sits at the top, so this is the opposite direction to the panels below the transcript.
      if (state.titleResizeDrag) {
        const start = state.titleResizeStart || { row: t.row, rows: titleRowCount(state) };
        const delta = (t.row || 1) - start.row;          // down = positive = more rows
        const need = titleRowsNeeded(state, state.cols || process.stdout.columns || 80);
        const clamped = Math.max(1, Math.min(need, start.rows + delta));
        if (clamped !== state.titleRows) { state.titleRows = clamped; renderFrame(); }
        return;
      }
      // Dragging the todo rule resizes the panel: moving UP shows more rows.
      if (state.todoResizeDrag) {
        const start = state.todoResizeStart || { row: t.row, rows: todoRowCount(state) };
        const delta = start.row - (t.row || 1);          // up = positive = more rows
        const want = start.rows + delta;
        const total = (state.todos || []).length;
        const clamped = Math.max(1, Math.min(total || 1, want));
        if (clamped !== state.todoRows) { state.todoRows = clamped; renderFrame(); }
        return;
      }
      // Dragging the queue rule resizes the panel: moving UP shows more rows.
      if (state.queueResizeDrag) {
        const start = state.queueResizeStart || { row: t.row, rows: queueRowCount(state) };
        const delta = start.row - (t.row || 1);          // up = positive = more rows
        const want = start.rows + delta;
        const total = (state.queued || []).length;
        const clamped = Math.max(1, Math.min(total || 1, want));
        if (clamped !== state.queueRows) { state.queueRows = clamped; renderFrame(); }
        return;
      }
      // Composer text selection: drag from a composer mousedown.
      if (state._composerMouseDown) {
        const hb = hitAt(t);
        if (hb && hb.kind === 'composerRow') {
          const { cols } = dims();
          const insideW = Math.max(0, cols - 2);
          const layout = composerLayout(state, insideW);
          const clickCol = (t.col || 1) - 1;
          const colInContent = Math.max(0, clickCol - 1);
          const idx = composerTextIndexAt(layout, hb.rowIdx, colInContent);
          state.caret = idx;
          state.composerSel = { anchor: state._composerMouseDown.caret, head: idx };
          renderFrame();
        }
        return;
      }
      // Start selection on drag from mousedown position
      if (state._mouseDownPos) {
        const { col, lineIdx } = mouseToCell(t);
        if (lineIdx < 0) return;   // above the first line: nothing to anchor to
// The FIRST move of a drag starts a NEW selection anchored at the press
        if (!state._selDragged) {
          state._selDragged = true;
          state.selection = { anchor: state._mouseDownPos, head: { row: lineIdx, col } };
        } else {
          state.selection = { anchor: state.selection.anchor, head: { row: lineIdx, col } };
        }
        renderFrame();
        return;
      }
      return;
    }
    if (t.key === 'mouseup') {
      // THE RELEASE ENDS ANY EDITOR DRAG. The selection stays on screen: only `dragging` clears, so the next
      // press starts a new anchor rather than extending the old one.
      if (state.editor && state.editor.dragging) { editorEndDrag(); return; }
      state._mouseDownPos = null;
      state._composerMouseDown = null;
      if (state.titleResizeDrag) {
        // Finish the resize. Keep the hover flag in sync with where the pointer ended up.
        state.titleResizeDrag = false;
        state.titleResizeStart = null;
        const hit = hitAt(t);
        state.titleHover = !!(hit && (hit.kind === 'titleBar' || hit.kind === 'titleResize'));
        renderFrame();
        return;
      }
      if (state.todoResizeDrag) {
        // Finish the resize. Keep the hover flag in sync with where the pointer is.
        state.todoResizeDrag = false;
        state.todoResizeStart = null;
        state.todoResizeHover = !!(hitAt(t) && hitAt(t).kind === 'todoResize');
        renderFrame();
        return;
      }
      if (state.queueResizeDrag) {
        // Finish the resize. Keep the hover flag in sync with where the pointer is.
        state.queueResizeDrag = false;
        state.queueResizeStart = null;
        state.queueResizeHover = !!(hitAt(t) && hitAt(t).kind === 'queueResize');
        renderFrame();
        return;
      }
      if (state.sbDrag) {
        state.sbDrag = false;
        state.sbHover = isOnScrollbar(t);
        renderFrame();
        return;
      }
// A press that never turned into a drag is a CLICK, and a click cancels the
      if (!state._selDragged) {
        state.selection = null;
      }
      renderFrame();
      return;
    }
    if (t.key === 'rightclick') {
      openContextMenu(t);
      return;
    }
  }
// `allowHidden` is for an EXPLICIT action the user just asked for: the
  function selectionText(allowHidden = false) {
    const sel = state.selection;
    if (!sel || !sel.anchor || !sel.head) return '';
// A selection only means something while the TRANSCRIPT is the thing on screen.
    if (!allowHidden && state._bodyScreenTop == null) return '';
    const { cols } = dims();
    const bodyH = state._bodyH || 0;
    const rawChat = state._forceFullRender || !bodyH
      ? renderChatLines(state, cols)
      : renderChatLines(state, cols, { bodyH, scroll: state.scroll || 0 });
    const a = sel.anchor, h = sel.head;
    const start = (h.row < a.row || (h.row === a.row && h.col < a.col)) ? h : a;
    const end = start === a ? h : a;

    const out = [];
    for (let r = Math.max(0, start.row); r <= Math.min(rawChat.length - 1, end.row); r++) {
// renderChatLines() returns ANSI STRINGS (rowToLine), not {spans}
      const plain = stripAnsi(String(rawChat[r] || ''));
      let c0, c1;

      // +1: the end column is the cell UNDER the pointer, so it is included.
      if (start.row === end.row) { c0 = start.col; c1 = end.col + 1; }
      else if (r === start.row) { c0 = start.col; c1 = Infinity; }
      else if (r === end.row) { c0 = 0; c1 = end.col + 1; }
      else { c0 = 0; c1 = Infinity; }

// COLUMN 0 IS NEVER PART OF THE SELECTION, exactly as in the highlight: see `highlightAnsiRange`.
      const sliced = slicePlainByCol(plain, Math.max(c0, 1), c1);
      const clean = sliced
        .replace(/<\/?thinking\b[^>]*>/gi, '')
        .replace(/<\/?think\b[^>]*>/gi, '');
      out.push(clean);
    }
    return out.join('\n');
  }
  function slicePlainByCol(text, c0, c1) {
// A slice that runs TO THE END OF THE ROW loses the right padding. The row is padded to
    const toEnd = c1 === Infinity;
    if (c0 === 0 && toEnd) return text.replace(/\s+$/, '');
    let out = '';
    let col = 0;
    const s = String(text || '');
    for (let i = 0; i < s.length; /* manual */) {
      const cp = s.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      const cw = visualWidth(ch);
      if (col >= c0 && (toEnd || col < c1)) out += ch;
      col += cw;
      i += cp > 0xffff ? 2 : 1;
      if (!toEnd && col >= c1) break;
    }
    return toEnd ? out.replace(/\s+$/, '') : out;
  }
  function copyToClipboard(text) {
// Empty text is NOT a success. `copyText` returns false without touching the
    if (!text) { notice(uiText('Nothing to copy'), 'error'); return; }
    try {
      let ok = copyText(text); // src/clipboard.js: clip.exe on Windows
      if (ok === false) {
        // THE REMOTE FALLBACK. Native copying fails exactly when this process sits on a box the
        // reader is not at; the terminal is the one channel that still reaches their side.
        ok = copyViaOsc52(text, stdout);
      }
      if (ok === false) { notice(uiText('Clipboard unavailable'), 'error'); return; }
      const n = text.split('\n').length;
      notice(`Copied ${text.length} chars (${n} line${n === 1 ? '' : 's'})`, 'info');
    } catch (e) {
      notice(uiText('Clipboard unavailable: ') + (e && e.message ? e.message : e), 'error');
    }
  }
// Insert pasted text into the composer, collapsing a multi-line paste into a
/** Where a paste should land: the composer, or whichever modal field currently has the caret. */
  function pasteTarget() {
    // FORM (provider, model, settings): a list of single-line fields, one of them focused.
    if (state.form) {
      const f = state.form.fields && state.form.fields[state.form.fieldIdx];
      if (!f) return null;
      return {
        text: String(f.value || ''),
        caret: Number.isFinite(f.caret) ? f.caret : String(f.value || '').length,
        // A one-line field: newlines become spaces rather than being dropped, so a pasted list stays readable.
        singleLine: true,
        apply: (next, caret) => { f.value = next; f.caret = caret; },
      };
    }
    // MULTILINE EDITOR: a text buffer with its own caret.
    if (state.editor) {
      const ed = state.editor;
      return {
        text: String(ed.text || ''),
        caret: Number.isFinite(ed.caret) ? ed.caret : String(ed.text || '').length,
        singleLine: false,
        apply: (next, caret) => { ed.text = next; ed.caret = caret; },
      };
    }
    // The QUESTION dialog's free-text box.
    if (state.question && state.question.editing) {
      const q = state.question;
      return {
        text: String(q.editingText || ''),
        caret: Number.isFinite(q.editingCaret) ? q.editingCaret : String(q.editingText || '').length,
        singleLine: true,
        apply: (next, caret) => { q.editingText = next; q.editingCaret = caret; },
      };
    }
// A PICKER's search box. The list itself has nothing to paste into, but every picker that is not explicitly
    if (state.picker && state.picker.searchable !== false) {
      return {
        text: String(state.pickerQuery || ''),
        caret: String(state.pickerQuery || '').length,
        singleLine: true,
        apply: (next) => {
          state.pickerQuery = next;
          state.picker.sel = 0;
          const cb = state.picker.onQueryChange;
          if (cb) cb(state.pickerQuery);
          refreshPickerFooter();
        },
      };
    }
    return null;
  }

  function insertComposerPaste(raw, kind = 'paste') {
    const text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
    if (!text) return false;

    // A MODAL FIELD OWNS THE PASTE WHEN IT HAS THE CARET.
    const target = pasteTarget();
    if (target) {
      const body = target.singleLine ? text.replace(/\n+/g, ' ') : text;
      const at = Math.max(0, Math.min(target.text.length, target.caret));
      target.apply(target.text.slice(0, at) + body + target.text.slice(at), at + body.length);
      return true;
    }

// A paste starting with `!` into an EMPTY prompt means "run this in the
    let body = text;
    if (kind === 'paste' && state.inputMode !== 'bash' && (state.input || '').length === 0 && /^!+[A-Za-z0-9_\/.~-]/.test(body)) {
      state.inputMode = 'bash';
      body = body.replace(/^!+/, '');
    }
    const lineCount = body.split('\n').length;
    // dsh-TUI fold rule: a LARGE paste folds even on one line, a single-line
    // wall of 600+ chars is exactly as unreadable as a multi-line one, and it
    // was invisible to the old line-count-only rule. Below that size a small
    // multi-line paste stays literal: folding a short typed burst into a chip
    // hid the actual prompt the user was entering, a paste-burst flush.
    let insert = body;
    if (kind === 'image' || body.length >= 600 || (lineCount > 1 && body.length >= 200)) {
      const id = ++state.pasteCounter;
      state.pastes.set(id, { text: body, lines: lineCount, kind });
      insert = pasteMarker(id, lineCount, kind, lineCount > 1 ? 0 : body.length);
    }
    state.input = (state.input || '').slice(0, state.caret) + insert + (state.input || '').slice(state.caret);
    state.caret += insert.length;
    // Shell mode offers no `/` commands or `@` files.
    if (state.inputMode !== 'bash') refreshMenu(state);
    return true;
  }

// Async so the notice can be painted BEFORE the clipboard read: a cold
  async function pasteFromClipboard(fastPathOnly = false) {
// NO "Pasting…" FLASH. It was there to reassure during a cold PowerShell read (~3s), but the read is
    const read = await readClipboardContentAsync();
    let { text, via } = read;
    if (via === 'image') {
      const direct = await readClipboardTextOnly();
      const url = direct ? imageUrlFromClipboardText(direct) : null;
      if (url) { text = url; via = 'text'; }
    }
    if (text) {
// An image collapses to a `[paste #N image]` chip, the same way a multi-line
      insertComposerPaste(text, via === 'image' ? 'image' : 'paste');
      notice(via === 'image' ? uiText('Pasted image') : (via === 'text' ? 'Pasted' : `Pasted ${via} as path`), 'info');
      renderFrame();
      return;
    }
    // Fast path failed: only fall back to the slow warm-helper reader when this
    // is a full paste (Ctrl+Shift+V), not a right-click quick paste.
    if (fastPathOnly) {
      notice(uiText('Clipboard empty or unavailable'), 'error');
      renderFrame();
      return;
    }
    const result = await readText();
    if (!result.text) { notice(uiText('Clipboard empty or unavailable'), 'error'); renderFrame(); return; }
    insertComposerPaste(result.text);
    notice(`Pasted via ${result.via}`, 'info');
    renderFrame();
  }
// Ctrl-S: inject the queued messages (plus the current draft) into the RUNNING
  function steerAll() {
    if (!state.running || !state.agent) {
      notice(uiText('Nothing to steer into (the agent is idle)'), 'error');
      renderFrame();
      return;
    }
    const items = (state.queued || []).slice();
    const rawDraft = String(state.input || '');
    const draft = rawDraft.trim() ? comp.stripDamagedMarkers(expandPastes(rawDraft, state.pastes).trim()) : '';
    if (draft) items.push(draft);
    if (!items.length) {
      notice(uiText('Nothing queued to steer'), 'error');
      renderFrame();
      return;
    }
    for (const text of items) {
      state.agent.steer(text);
      // Show steered messages as `steer` role (no box, yellow) in the output area.
      addChat({ role: 'steer', text });
    }
    // The queue is consumed. The draft was steered too, so clear it (kimi clears
    // the editor for a steered draft).
    if (draft) { state.input = ''; state.caret = 0; state.pastes.clear(); state.pasteCounter = 0; }
    state.queued = [];
    renderFrame();
  }

  // ↑ with an empty composer recalls the LAST queued message for editing instead
  // of walking the history (kimi's "↑ to edit" in the queue pane).
  function recallQueued() {
    if (!state.queued || !state.queued.length) return false;
    const text = state.queued[state.queued.length - 1];
    state.queued = state.queued.slice(0, -1);
    state.input = text;
    state.caret = text.length;
    // Drop the matching transcript entry: the item is back in the composer.
    for (let i = state.chat.length - 1; i >= 0; i--) {
      if (state.chat[i].role === 'queued' && state.chat[i].text === text) { state.chat.splice(i, 1); break; }
    }
    refreshMenu(state);
    renderFrame();
    return true;
  }

  function openContextMenu(t) {
    if (state.editor) {
      const ed = state.editor;
      const hasEditorSel = !!(ed.sel && editorSelectionRange());
      const items = [
        { label: uiText('Copy'), sub: uiText(hasEditorSel ? 'copy the selected text' : 'nothing selected'), action: 'editor-copy', primary: hasEditorSel },
        { label: uiText('Cut'), sub: uiText(hasEditorSel ? 'cut the selected text' : 'nothing selected'), action: 'editor-cut' },
        { label: uiText('Paste'), sub: uiText('paste at the caret, replacing any selection'), action: 'editor-paste', primary: !hasEditorSel },
        { label: uiText('Select all'), sub: uiText('select the whole text'), action: 'editor-select-all' },
      ];
      openPicker({
        title: 'Edit',
        items,
        searchable: false,
        anchor: { row: t.row, col: t.col },
        hint: '↑↓ navigate · Enter run · Esc cancel',
        onPick: (it) => {
          if (it.action === 'editor-copy') {
            const text = editorSelectedText();
            if (text) copyToClipboard(text); else notice(uiText('Nothing selected'), 'error');
          }
          else if (it.action === 'editor-cut') {
            const text = editorSelectedText();
            if (!text) { notice(uiText('Nothing selected'), 'error'); return true; }
            copyToClipboard(text);
            editorReplace('');
          }
          else if (it.action === 'editor-paste') {
            const clip = readClipboardContentAsync();
            void clip.then((r) => {
              const text = r && r.text ? String(r.text) : '';
              if (!text) { notice(uiText('Clipboard is empty'), 'error'); return; }
              editorReplace(text);
            });
          }
          else if (it.action === 'editor-select-all') {
            editorSelectAll();
          }
          return true;
        },
      });
      return;
    }
    const hasSel = !!(state.selection && state.selection.anchor && state.selection.head);
    const hasComposerSel = !!(state.composerSel && state.composerSel.anchor !== state.composerSel.head);
    const items = [];
    if (hasSel) items.push({ label: uiText('Copy'), sub: uiText('copy the selected text'), action: 'copy', primary: true });
    if (hasComposerSel) items.push({ label: uiText('Copy'), sub: uiText('copy the selected composer text'), action: 'copy-composer', primary: true });
    if (hasComposerSel) items.push({ label: uiText('Cut'), sub: uiText('cut the selected composer text to the clipboard'), action: 'cut-composer' });
    items.push({ label: uiText('Copy last answer'), sub: uiText('copy the last assistant message'), action: 'copy-last' });
    items.push({ label: uiText('Copy whole turn'), sub: uiText('prompt, tool notes and answer as plain text'), action: 'copy-turn' });
    items.push({ label: uiText('Clear selection'), sub: uiText('drop the current selection'), action: 'clear' });
    if (hasComposerSel) items.push({ label: uiText('Clear composer selection'), sub: uiText('drop the composer selection'), action: 'clear-composer' });
    items.push({ label: uiText('Paste'), sub: uiText('paste the clipboard into the composer'), action: 'paste' });
    openPicker({
      title: 'Actions',
      items,
      searchable: false,
// A context menu belongs AT THE POINTER. It opened centred before, which threw
      anchor: { row: t.row, col: t.col },
      keepInput: true, // the composer's text and caret must survive this menu
      hint: '↑↓ navigate · Enter run · Esc cancel',
      onPick: (it) => {
        if (it.action === 'copy') {
// allowHidden: the menu itself is an overlay, so the transcript is not
          const text = selectionText(true);
          if (text) copyToClipboard(text);
          else notice(uiText('Nothing to copy — select text first'), 'error');
        }
        else if (it.action === 'copy-composer') {
          const sel = state.composerSel;
          const a = Math.min(sel.anchor, sel.head);
          const h = Math.max(sel.anchor, sel.head);
          copyToClipboard((state.input || '').slice(a, h));
        }
        else if (it.action === 'cut-composer') {
          // Same operation as Ctrl+X: to the clipboard, then out of the composer.
          const sel = state.composerSel;
          const a = Math.min(sel.anchor, sel.head);
          const h = Math.max(sel.anchor, sel.head);
          copyToClipboard((state.input || '').slice(a, h));
          state.input = (state.input || '').slice(0, a) + (state.input || '').slice(h);
          state.caret = a;
          state.composerSel = null;
          refreshMenu(state);
        }
        else if (it.action === 'copy-last') {
          const last = findLastIn(state.chat, (m) => m.role === 'assistant' && (m.text || '').trim());
          if (last) copyToClipboard(last.text); else notice(uiText('No assistant message to copy'), 'error');
        }
        else if (it.action === 'copy-turn') {
          const text = turnPlainText(state.chat, state.workspace);
          if (text) copyToClipboard(text); else notice(uiText('Nothing to copy.'), 'error');
        } else if (it.action === 'clear') { state.selection = null; }
        else if (it.action === 'clear-composer') { state.composerSel = null; }
        else if (it.action === 'paste') {
// Same path as a bracketed paste / Ctrl+Shift+V: multi-line content
          void pasteFromClipboard();
        }
        renderFrame();
        return true;
      },
    });
    renderFrame();
  }

// User keybindings, re-read on every keypress rather than cached: the file is tiny, the
  let keybindings = loadKeybindings();
  let keybindingsErrored = '';
  function refreshKeybindings() {
    keybindings = loadKeybindings();
    const errs = keybindings.errors.join('|');
    if (errs && errs !== keybindingsErrored) {
      keybindingsErrored = errs;
      for (const e of keybindings.errors) notice(`!keybindings: ${e}`);
    } else if (!errs) {
      keybindingsErrored = '';
    }
    return keybindings;
  }

// WHICH KEYS ACCELERATE WHEN HELD. Anything that MOVES: the caret, the selection, the cursor: and
  const REPEATABLE_KEYS = new Set([
    'backspace', 'delete', 'left', 'right', 'up', 'down',
    'home', 'end', 'pageup', 'pagedown', 'c-left', 'c-right', 'c-up', 'c-down',
  ]);
  /** A gap longer than this starts a fresh run, so two separate presses are never merged. */
  const REPEAT_WINDOW_MS = 140;   // the same deliberate/burst boundary `wheelStep` uses
  /** The most one event may stand for. */
  const REPEAT_MAX = 8;           // same ceiling as `wheelStep`
  const repeatState = { key: null, at: 0, run: 0 };

  function handleKey(t) {
// A KITTY GRAPHICS REPLY IS NOT A KEYSTROKE. It is the terminal acknowledging an upload (`G i=31;OK`) or
    if (t && t.kittyReply !== undefined) return;
// THE BOOT TYPEWRITER ENDS AT THE FIRST KEYSTROKE, WITH AN OUT. The stamp moves to a
    if (state._bootAt || state._bootArm) {
      if (state._bootAt) {
        const left = BOOT_TYPEWRITER_MS - (Date.now() - state._bootAt);
        if (left > 0) { state._bootExitAt = Date.now() - (BOOT_EXIT_MS - left); }
      }
      state._bootAt = 0;
      state._bootArm = false;
    }
    if (t && typeof t.key === 'string' && REPEATABLE_KEYS.has(t.key)) {
      const now = Date.now();
      const gap = now - (repeatState.at || 0);
      repeatState.at = now;
      repeatState.key = t.key;
      const hasEventType = typeof t.held === 'boolean';
      if (hasEventType && !t.held) {
        // A genuine press: one step, however fast it followed the last one.
        t._repeat = 1;
      } else {
        t._repeat = gap >= REPEAT_WINDOW_MS ? 1
          : gap >= REPEAT_WINDOW_MS / 2 ? 2
            : gap >= REPEAT_WINDOW_MS / 4 ? 3
              : 4;
      }
    } else {
      repeatState.key = null;
      repeatState.at = 0;
    }
// USER KEYBINDINGS, their own layer. A binding either REPLACES a key with another key
    if (t && t.key && !String(t.key).startsWith('mouse') && t.key !== 'wheelup' && t.key !== 'wheeldown') {
      const bound = resolveKey(t.key, refreshKeybindings().bindings);
      if (bound.command) {
// The command runs INSTEAD of the key: doing both would fire two unrelated
        const text = bound.command;
        const sp = text.indexOf(' ');
        const c = sp === -1 ? text : text.slice(0, sp);
        const arg = sp === -1 ? '' : text.slice(sp + 1).trim();
        Promise.resolve(dispatch(c, arg, state, cfg, session, cmdHost, submit, stdout))
          .catch((err) => {
            try { cmdHost.notice(`keybinding ${t.key} → ${text} failed: ${(err && err.message) || err}`, 'error'); }
            catch { /* the UI itself is broken */ }
          });
        renderFrame();
        return;
      }
      if (bound.key !== t.key) { t = { ...t, key: bound.key }; }
    }
    // Plugin global keybinds: a plugin claims e.g. 'ctrl+k'. Keyboard events only
    // (never mouse/hover), and never while a full-screen surface owns every key.
    const kbEvents = t && t.key && !t.ch && !String(t.key).startsWith('mouse') && t.key !== 'wheelup' && t.key !== 'wheeldown';
    const kbFree = !state.editor && !state.panel && !state.form && !state.picker && !state.registryBrowser && !state.tasksViewer && !state.tasksPanel && !state.hoverHit;
    if (kbEvents && kbFree) {
      try { if (runKeybindsSync(t.key)) { renderFrame(); return; } } catch (e) {}
    }
    // Full-screen takeovers own EVERY key while open.
    if (state.tasksViewer) { handleTasksViewerKey(t); return; }
    if (state.tasksPanel) { handleTasksPanelKey(t); return; }
    if (state.registryBrowser) { handleRegistryRowKey(t); return; }
    if (state.fileTree) { handleFileTreeKey(t); return; }
    if (state.teamPanel) { handleTeamPanelKeyPress(t); return; }
    if (t.key === 'mousedown' || t.key === 'mousemove' || t.key === 'mouseup' || t.key === 'rightclick' || t.key === 'mousehover') {
      handleMouse(t);
      return;
    }
    // Handle approval prompt - must be before all other input
    if (state.approvalPending) {
// THE PENDING PROMPT, READ ONCE. Ctrl+A used to declare it inside its own branch, and Ctrl+V
      const ap = state.approvalPending;
      if (t.key === 'enter' || t.key === ' ') {
        const resolve = state.approvalPending.resolve;
        state.approvalPending = null;
        resolve(true);
        renderFrame();
        return;
      }
// Ctrl+A approves this AND remembers the decision for the rest of the
      if (t.key === 'c-a') {
        const resolve = ap.resolve;
        state.approvalPending = null;
        approveForSession(state, ap.toolName, ap.args);
        notice(`Approved for this session: ${sessionApprovalLabel(ap.toolName, ap.args)}`, 'info');
        resolve(true);
        renderFrame();
        return;
      }
      if (t.key === 'escape') {
        const resolve = state.approvalPending.resolve;
        state.approvalPending = null;
        resolve(false);
        renderFrame();
        return;
      }
// CTRL+V OPENS THE FULL TEXT, because the box above can only show a slice of it.
      if (t.key === 'c-v') {
        openPanel('What will run - ' + ap.toolName, approvalDetailLines(ap));
        return;
      }
      if (t.key === 'c-c') return;
    }
    // Plan review: the model produced a <|plan|> and Plan mode is waiting.
    // Enter/Space = approve & execute, e = edit first, Esc = keep planning.
    if (state.planPending) {
      const settle = (outcome) => {
        const resolve = state.planPending.resolve;
        state.planPending = null;
        resolve(outcome);
        renderFrame();
      };
      if (t.key === 'enter' || t.key === ' ') { settle('approve'); return; }
      if (t.key === 'escape') { settle('keep'); return; }
      if (t.ch === 'e' || t.ch === 'E') { settle('edit'); return; }
      if (t.key === 'c-c') return;   // do not exit while a plan is under review
// The wheel and the page keys SCROLL. They do not change the review's state, so
      if (t.key === 'wheelup' || t.key === 'wheeldown') {
        const dir = t.key === 'wheelup' ? 1 : -1;
        scrollChat(state, dir * wheelStep(state, 'wheel', dir));
        renderFrame();
        return;
      }
      if (t.key === 'pageup' || t.key === 'pagedown') {
        scrollChat(state, t.key === 'pageup' ? 10 : -10);   // a page is a big step already, so no _repeat scaling
        renderFrame();
        return;
      }
      return;                        // swallow other keys while reviewing
    }

    if (t.key === 'escape' && state._compactLlm && !state.menuOpen && !state.picker && !state.form
      && !state.panel && !state.question && !state.editor) {
      state._compactAborted = true;
      try { state._compactLlm.abort(); } catch { /* already finished */ }
      // THE GOAL MUST NOT RESTART THIS TURN. See `_userInterrupted` at the goal decision below.
      state._userInterrupted = true;
      notice(uiText('Interrupted'), 'info');
      renderFrame();
      return;
    }
    if (t.key === 'escape' && state.running && state.agent
      && !state.menuOpen && !state.picker && !state.form && !state.panel
      && !state.question && !state.editor && !state.approvalPending) {
      try { state.agent.interrupt(); } catch { /* an already-finished turn */ }
      // THE GOAL MUST NOT RESTART THIS TURN. See `_userInterrupted` at the goal decision below.
      state._userInterrupted = true;
      notice(uiText('Interrupted'), 'info');
      renderFrame();
      return;
    }

    if (t.key === 'c-c') {
// An open overlay consumes Ctrl+C: close it instead of interrupting the
      if (state.menuOpen || state.picker || state.form || state.panel || state.question || state.editor) {
// One shared dismissal so Ctrl+C and a click outside cannot drift apart:
        dismissOverlay();
        // Ctrl+C on the question dialog = dismiss, the same as Esc.
        if (state.question) { const r = state.question.resolve; state.question = null; r({}); }
        state.menuOpen = false; state.menuList = []; state.menuSel = 0; state.menuOffset = 0;
        renderFrame();
        return;
      }
      if (state.running) {
        if (state.agent) state.agent.interrupt();
        // THE GOAL MUST NOT RESTART THIS TURN. See `_userInterrupted` at the goal decision below.
        state._userInterrupted = true;
      }
      if (state.confirmExit) { quit(); return; }
      state.confirmExit = true;
      renderFrame();
      if (confirmTimer) clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => { state.confirmExit = false; renderFrame(); }, 3000);
      return;
    }
    if (t.key === 'escape' && state.running && !state.menuOpen && !state.picker && !state.form
      && !state.panel && !state.question && !state.editor) {
      if (state.agent) state.agent.interrupt();
// MANUAL /compact RUNS WITHOUT AN AGENT, so `interrupt()` above does nothing and
      if (state._compactLlm) {
        state._compactAborted = true;
        try { state._compactLlm.abort(); } catch { /* already finished */ }
      }
      // THE GOAL MUST NOT RESTART THIS TURN. See `_userInterrupted` at the goal decision below.
      state._userInterrupted = true;
      return;
    }
    if (state.question) {
// AskUserQuestion dialog. Owns ALL input while open.
      const qs = state.question;
      const total = qs.items.length;
      const onOtherTab = qs.index >= total;
      const cur = onOtherTab ? { options: [] } : (qs.items[qs.index] || { options: [] });
      const otherIdx = (cur.options || []).length;   // the per-question Other option
      const optCount = otherIdx + 1;                 // options + Other
      // Resolve the call. `dismissed` distinguishes "Esc out" (empty answers) from
      // "answered, maybe with a note".
      const finish = (dismissed) => {
        const r = qs.resolve; state.question = null;
        r(dismissed ? {} : { answers: qs.answers, additional: (qs.supplement || '').trim() });
        renderFrame();
      };
// After a question is answered, move to the NEXT question; if it was the last
      const advance = () => { advanceQuestion(qs); renderFrame(); };
      const switchTab = (dir) => {
        // Fold any half-typed free text into its slot before switching.
        if (qs.editing === 'other') qs.otherText = qs.editingText || '';
        else if (qs.editing === 'supplement') qs.supplement = qs.editingText || '';
        qs.editing = null;
        // Tab is the OTHER way to leave a question, so it has to remember too: otherwise switching back with
        // Shift+Tab showed the first option again even though the previous answer was still recorded.
        const total0 = qs.items.length;
        if (qs.index < total0) {
          if (!qs.remember) qs.remember = new Map();
          qs.remember.set(qs.index, { sel: qs.sel, picked: new Set(qs.picked) });
        }
        const n = total + 1;   // questions + the Other tab
        qs.index = (qs.index + dir + n) % n;
        const back = qs.index < total0 && qs.remember ? qs.remember.get(qs.index) : null;
        qs.sel = back ? back.sel : 0;
        qs.picked = back ? new Set(back.picked) : new Set();
        // A FREE-TEXT QUESTION REOPENS ITS FIELD, with this question's text: `editing` is what makes the row
        // exist at all, so without this the question came back with nothing to type into.
        const qBack = qs.items[qs.index];
        if (qBack && qBack.freeText) {
          qs.editing = 'other';
          qs.editingText = (back && back.otherText) || '';
          qs.otherText = qs.editingText;
          qs.editingCaret = qs.editingText.length;
        }
        if (qs.index === total) {
          // Landing on the Other tab opens its text field directly.
          qs.editing = 'supplement';
          qs.editingText = qs.supplement || '';
          qs.editingCaret = qs.editingText.length;
        }
        renderFrame();
      };

      if (qs.editing) {
        const buf = () => String(qs.editingText || '');
        const ec = Math.max(0, Math.min(buf().length, qs.editingCaret == null ? buf().length : qs.editingCaret));
        if (t.key === 'escape') { qs.editing = null; renderFrame(); return; }
        // Leaving the field without committing: Tab / Shift+Tab return to the tab
        // bar, arrows stay inside the text field.
        if (t.key === 'tab' || t.key === 's-tab') {
          if (qs.editing === 'other') qs.otherText = qs.editingText || '';
          else if (qs.editing === 'supplement') qs.supplement = qs.editingText || '';
          qs.editing = null; switchTab(t.key === 's-tab' ? -1 : 1); return;
        }
        if (t.key === 'left') { qs.editingCaret = Math.max(0, ec - 1); renderFrame(); return; }
        if (t.key === 'right') { qs.editingCaret = Math.min(buf().length, ec + 1); renderFrame(); return; }
        if (t.key === 'home') { qs.editingCaret = 0; renderFrame(); return; }
        if (t.key === 'end') { qs.editingCaret = buf().length; renderFrame(); return; }
        if (t.key === 'backspace') {
          if (ec > 0) { qs.editingText = buf().slice(0, ec - 1) + buf().slice(ec); qs.editingCaret = ec - 1; }
          renderFrame(); return;
        }
        if (t.key === 'delete') {
          if (ec < buf().length) qs.editingText = buf().slice(0, ec) + buf().slice(ec + 1);
          renderFrame(); return;
        }
        if (t.paste !== undefined) {
          const ins = String(t.paste).replace(/[\r\n]+/g, ' ');
          qs.editingText = buf().slice(0, ec) + ins + buf().slice(ec);
          qs.editingCaret = ec + ins.length;
          renderFrame(); return;
        }
        // Ctrl+V / Ctrl+Shift+V, as in the composer, the editor and a form field.
        if (t.key === 'c-v' || t.key === 'c-s-v') { void pasteFromClipboard(); return; }
        if (t.key === 'enter') {
          const answer = (qs.editingText || '').trim();
          if (qs.editing === 'supplement') {
            // The whole-request note is optional: Enter commits it, empty is fine
            // and ends the call.
            qs.supplement = answer;
            qs.editing = null;
            finish(false);
            return;
          }
          if (!answer) { renderFrame(); return; }          // nothing typed: stay
// A MULTI-SELECT KEEPS ITS OTHER PICKS. This overwrote `answers[cur.question]` with the typed text
          if (cur.multiSelect) {
            const labels = [...qs.picked].sort((a, b) => a - b)
              .map((i) => (cur.options[i] ? cur.options[i].label : null))
              .filter(Boolean);
            labels.push(answer);
            qs.answers[cur.question] = labels.join(', ');
          } else {
            qs.answers[cur.question] = answer;
          }
          qs.otherText = '';
          qs.editing = null;
          advance();
          return;
        }
        if (t.ch) {
          qs.editingText = buf().slice(0, ec) + t.ch + buf().slice(ec);
          qs.editingCaret = ec + t.ch.length;
          renderFrame(); return;
        }
        return;
      }

      if (t.key === 'escape') { finish(true); return; }    // dismiss: empty answers
      // Tab / Shift+Tab / Left / Right switch between TABS, questions + Other.
      if ((t.key === 'tab' || t.key === 's-tab' || t.key === 'left' || t.key === 'right')
          && total > 0) {
        const dir = (t.key === 'left' || t.key === 's-tab') ? -1 : 1;
        switchTab(dir);
        return;
      }
      if (onOtherTab) {
        // The Other field opens on arrival; if closed, any text/Enter reopens it.
        if (t.ch || t.key === 'enter') {
          qs.editing = 'supplement';
          qs.editingText = qs.supplement || '';
          qs.editingCaret = qs.editingText.length;
          renderFrame(); return;
        }
        return;
      }
      if (t.key === 'up') { qs.sel = (qs.sel - 1 + optCount) % optCount; renderFrame(); return; }
      if (t.key === 'down') { qs.sel = (qs.sel + 1) % optCount; renderFrame(); return; }

      // Open a free-text editor, seeding it with whatever was typed before.
      const openEditor = (which) => {
        qs.editing = which;
        qs.editingText = which === 'supplement' ? (qs.supplement || '') : (qs.otherText || '');
        qs.editingCaret = qs.editingText.length;
        renderFrame();
      };
      if (cur.multiSelect && (t.key === ' ' || t.ch === ' ')) {
        if (qs.sel >= otherIdx) { openEditor('other'); return; }
        if (qs.picked.has(qs.sel)) qs.picked.delete(qs.sel); else qs.picked.add(qs.sel);
        renderFrame(); return;
      }
      if (t.key === 'enter') {
        if (qs.sel >= otherIdx) { openEditor('other'); return; }
        if (cur.multiSelect) {
          // An option index past `cur.options` is the trailing "Other" row, whose text lives in `otherText`.
          // Dereferencing it blindly threw on a question where Other was among the checked rows.
          const labels = [...qs.picked].sort((a, b) => a - b)
            .map((i) => (cur.options[i] ? cur.options[i].label : null))
            .filter(Boolean);
          const typed = (qs.otherText || '').trim();
          if (typed) labels.push(typed);
// NOTHING PICKED IS NOT AN ANSWER: say so instead of advancing.
          if (!labels.length) {
            appErr(uiText('Pick at least one option with Space, or type an answer under Other.'));
            renderFrame();
            return;
          }
          qs.answers[cur.question] = labels.join(', ');
          advance();
          return;
        }
        qs.answers[cur.question] = cur.options[qs.sel].label;
        advance();
        return;
      }
// The wheel and the page keys SCROLL the transcript behind the dialog. They carry no
      if (t.key === 'wheelup' || t.key === 'wheeldown') {
        const dir = t.key === 'wheelup' ? 1 : -1;
        scrollChat(state, dir * wheelStep(state, 'wheel', dir));
        renderFrame();
        return;
      }
      if (t.key === 'pageup' || t.key === 'pagedown') {
        scrollChat(state, t.key === 'pageup' ? 10 : -10);   // a page is a big step already, so no _repeat scaling
        renderFrame();
        return;
      }
      return;
    }

    if (state.confirmExit) { state.confirmExit = false; if (confirmTimer) clearTimeout(confirmTimer); }


// Ctrl+Up / Ctrl+Down: scroll the AI output area, ALWAYS (independent of the
    if (t.key === 'c-up' || t.key === 'c-down') {
      if (!(state.picker || state.form || state.panel || state.editor || state.question || state.menuOpen)) {
        const dir = t.key === 'c-up' ? 1 : -1;
        scrollChat(state, dir * wheelStep(state, 'c', dir));
        renderFrame();
        return;
      }
    }

// Esc returns to the tail ONLY when the reader is scrolled up. At the tail, Esc keeps
    if (t.key === 'escape' && (state.scroll || 0) > 0
      && !state.picker && !state.form && !state.panel && !state.editor
      && !state.question && !state.menuOpen && !state.mentionOpen && !state.approvalPending) {
      state.scroll = 0;
      dropScrollPin(state);
      renderFrame();
      return;
    }

// Ctrl+L: expand / collapse the plugin log block(s). The last one is the
    if (t.key === 'alt-r') {
      // Only when nothing owns the keyboard: a picker or a dialog has its own meaning for R.
      if (!(state.picker || state.form || state.panel || state.editor || state.question || state.menuOpen)) {
        const current = (cfg && cfg.provider) || '';
        if (!current) {
          notice(uiText('No provider selected — use /model to pick one.'), 'error');
        } else {
          // Fire and forget: the notice reports the outcome, and blocking the key handler on a network
          // round-trip would freeze input for as long as the endpoint takes.
          void fetchAndRegisterModels(state, cfg, current, { notice: (m, k) => notice(m, k) });
        }
        renderFrame();
        return;
      }
    }
    if (t.key === 'c-l') {
      if (!(state.picker || state.form || state.panel || state.editor || state.question || state.menuOpen)) {
        const logs = (state.chat || []).filter((m) => m && m.pluginLog);
        if (logs.length) {
          const want = !logs[logs.length - 1].expanded;
          for (const m of logs) m.expanded = want;
          renderFrame();
          return;
        }
      }
    }

// Ctrl+P
    if (t.key === 'c-p') {
      if (!(state.picker || state.form || state.panel || state.editor || state.question || state.menuOpen)) {
        const cmds = allCommands();
        if (!cmds.length) { renderFrame(); return; }
        openPicker({
          title: 'Commands',
          searchable: true,
          hint: '↑↓ navigate · type to filter · Enter insert · Esc cancel',
          // The palette must not wipe a half-typed prompt, so it opts out of the
          // composer-clear that openPicker does by default.
          keepInput: true,
          items: cmds.map((c) => ({
            label: '/' + c.name,
            sub: c.description || c.desc || '',
            _name: c.name,
          })),
          onPick: (it) => {
            if (!it || !it._name) return true;
            // Insert rather than execute: arguments almost always follow, and a
            // command that opens a dialog would otherwise swallow the keystroke.
            state.input = '/' + it._name + ' ';
            state.caret = state.input.length;
            refreshMenu(state);
            renderFrame();
            return true;
          },
        });
        renderFrame();
        return;
      }
    }
// Ctrl+R: REVERSE SEARCH through the prompt history. ↑↓ walks the list one entry at a time; this
    if (t.key === 'c-r' && !state.picker && !state.form && !state.panel && !state.editor && !state.question && !state.menuOpen) {
      const hist = Array.isArray(state.history) ? state.history.filter((x) => x && x.trim()) : [];
      if (!hist.length) {
        app(uiText('No prompt history yet — send a message first.'));
        renderFrame();
        return;
      }
// NEWEST FIRST, so the entry the reader just sent is the first thing they see.
      const items = hist.slice().reverse().map((h, i) => ({
        label: h.length > 80 ? h.slice(0, 79) + '…' : h,
        sub: h.split('\n').length > 1 ? `(${h.split('\n').length} lines)` : '',
        _search: h,
        _text: h,
      }));
      openPicker({
        title: 'Search prompts',
        searchable: true,
        hint: 'type to filter · Enter paste into composer · Esc cancel',
        keepInput: true,
        items,
        onPick: (it) => {
          if (!it || !it._text) return true;
// REPLACES the composer. The reader picked a whole entry from a search; the half-typed draft
          state.input = it._text;
          state.caret = state.input.length;
          state.draftInput = '';
          state.historyIdx = -1;
          refreshMenu(state);
          renderFrame();
          return true;
        },
      });
      renderFrame();
      return;
    }
    // Ctrl+A: SELECT ALL of the composer. An ordinary editor key, and its absence was conspicuous:

// Ctrl+A: SELECT ALL of the composer. An ordinary editor key, and its absence was conspicuous:
    if (t.key === 'c-a' && !state.approvalPending && !state.editor) {
      const cur = state.input || '';
      if (!cur) {
        // Nothing to select: say so rather than silently doing nothing, which reads as a dead key.
        notice(uiText('Nothing to select'), 'error');
        renderFrame();
        return;
      }
      state.composerSel = { anchor: 0, head: cur.length };
      // The caret goes to the END, which is where an editor leaves it: the next typed character then
      // REPLACES the selection rather than being inserted at the start of it.
      state.caret = cur.length;
      refreshMenu(state);
      renderFrame();
      return;
    }

// Ctrl+X / Ctrl+Shift+X: CUT. Removes the composer's selected text (or the
    if (t.key === 'c-x' || t.key === 'c-s-x') {
      const cur = state.input || '';
      const sel = state.composerSel;
      if (sel && sel.anchor !== sel.head) {
        const a = Math.min(sel.anchor, sel.head);
        const h = Math.max(sel.anchor, sel.head);
        const removed = cur.slice(a, h);
        state.input = cur.slice(0, a) + cur.slice(h);
        state.caret = a;
        state.composerSel = null;
        copyToClipboard(removed);
        refreshMenu(state);
      } else {
        notice(uiText('Nothing selected to cut'), 'error');
      }
      renderFrame();
      return;
    }

    if (t.key === 'c-s-c') {
// Ctrl+Shift+C copies the MOUSE SELECTION. It used to fall back to the last
      if (state.selection && state.selection.anchor && state.selection.head) {
        const sel = selectionText();
        if (sel) copyToClipboard(sel);
        else notice(uiText('Nothing to copy — the selection is empty'), 'error');
      } else {
        const composerSel = state.composerSel;
        if (composerSel && composerSel.anchor !== composerSel.head) {
          const a = Math.min(composerSel.anchor, composerSel.head);
          const h = Math.max(composerSel.anchor, composerSel.head);
          copyToClipboard((state.input || '').slice(a, h));
        } else {
          notice(uiText('Nothing to copy — select text first (or use the right-click menu)'), 'error');
        }
      }
      renderFrame();
      return;
    }

    if (t.key === 'c-s-v') {
// Ctrl+Shift+V: paste the clipboard like a bracketed paste. A terminal
      void pasteFromClipboard();
      return;
    }

    if (t.key === 'c-s-m' && t.held) return;   // the terminal's auto-repeat, not a new press
    if (t.key === 'c-s-m') {
// Ctrl+Shift+M, HELD: the key going down opens the microphone and letting it up
      const voice = state._ensureVoice ? state._ensureVoice() : null;
      if (!voice || !voice.available) {
        notice(uiText('Speech input is unavailable'), 'warn');
        const hint = (voice && voice.hint) || uiText('No speech engine was found.');
        for (const line of String(hint).split('\n')) notice(line, 'info');
        return;
      }
      // Remember where the caret was when the key went down: the user may move it while
      // speaking, and the words belong where they started.
      state._voiceCaret = Math.max(0, Math.min(state.input.length, state.caret || 0));
      state._voiceBusy = true;
      notice(uiText('Listening… release to insert'), 'info');
      renderFrame();
      void (async () => {
        const started = await voice.start();
        if (!started.ok) {
          state._voiceBusy = false;
          notice(started.error || tr('voice.failed', 'Speech input failed'), 'warn');
          if (started.hint) for (const line of String(started.hint).split('\n')) notice(line, 'info');
          renderFrame();
        }
      })();
      return;
    }

    if (t.key === 'c-s-m-up') {
      // The key came up: stop the microphone and insert what it heard.
      if (!state._voiceBusy) return;
      const voice = state._ensureVoice ? state._ensureVoice() : null;
      if (!voice) return;
      void (async () => {
        try {
          const r = await voice.stop();
          if (r.ok && r.text) {
            const at = Math.max(0, Math.min(state.input.length, state._voiceCaret || 0));
            // A space only when the insertion point is not already at one, so a dictated
            // word joins the sentence instead of starting a new one.
            const glue = at > 0 && !/\s$/.test(state.input.slice(0, at)) ? ' ' : '';
            const add = glue + r.text;
            state.input = state.input.slice(0, at) + add + state.input.slice(at);
            state.caret = at + add.length;
            notice(tr('voice.inserted', 'Inserted {n} characters', { n: r.text.length }), 'info');
          } else {
            // The HINT is the point: "speech failed" leaves the user with nowhere to go.
            notice(r.error || tr('voice.failed', 'Speech input failed'), 'warn');
            if (r.hint) for (const line of String(r.hint).split('\n')) notice(line, 'info');
          }
        } catch (e) {
          notice(tr('voice.failed', 'Speech input failed') + ': ' + ((e && e.message) || e), 'warn');
        } finally {
          state._voiceBusy = false;
          state._voiceCaret = 0;
          renderFrame();
        }
      })();
      return;
    }

    if (t.key === 'c-v') {
// Ctrl+V: paste. Many terminals translate Ctrl+V in raw mode to the raw
      void pasteFromClipboard();
      return;
    }

    if (t.key === 'c-b') {
      const fg = state.agent && state.agent.ctx && state.agent.ctx._foreground;
      if (fg && typeof fg.detach === 'function') {
        const id = fg.detach();
        if (id) {
          // The hook is gone once the command has been handed to the background: leaving it set made a SECOND
          // Ctrl+B call `detach` again, get null, and do nothing at all: which read as the shortcut being broken.
          try { state.agent.ctx._foreground = null; } catch { /* the agent may already be gone */ }
          notice(`Moved to background: ${id}`, 'info');
          renderFrame();
          return;
        }
      }
      // SAY SO. Ctrl+B with no foreground command used to fall through silently, so there was no way to tell "the
      // shortcut is broken" from "nothing was running": and a steer arriving mid-turn made that confusion easy.
      notice(state.running
        ? uiText('Nothing to background — no command is running in the foreground')
        : uiText('Nothing to background — the agent is idle'), 'error');
      renderFrame();
      return;
    }

    if (t.key === 'c-g') {
      // ANSWER A PROMPT. A foreground command reads from a pipe now; this points the composer at it. A TOGGLE,
      // because the composer has to go back to the model when the answer is done.
      const fg = state.agent && state.agent.ctx && state.agent.ctx._foreground;
      if (!fg || typeof fg.write !== 'function') {
        notice(uiText('Nothing is waiting for input — no command is running in the foreground'), 'error');
        renderFrame();
        return;
      }
      state.stdinMode = state.stdinMode ? false : true;
      // The renderer is module-level and cannot read `state`, so the mode rides on the RUNNING Bash message.
      for (const m of state.chat || []) if (m.role === 'tool' && m.toolName === 'Bash' && m.pending) m._stdinMode = state.stdinMode;
      notice(state.stdinMode
        ? uiText('Input goes to the running command (Ctrl+G to stop)')
        : uiText('Input goes back to the model'), 'info');
      renderFrame();
      return;
    }

    if (t.key === 'c-s' && !state.editor) {
      steerAll();
      return;
    }

    if (t.key === 'c-t' && !state.editor) {
// An explicit expand/collapse REPLACES any manual drag height, otherwise the
      state.todoRows = undefined;
      const total = (state.todos || []).length;
      const before = todoRowCount(state);
// When the list already fits (<= TODO_MAX_VISIBLE) the automatic view shows
      state.todosExpanded = !state.todosExpanded;
      const after = todoRowCount(state);
      if (before === after) {
        state.todosExpanded = !state.todosExpanded;   // undo: nothing to toggle
        notice(total ? `Todo panel already shows all ${total}` : uiText('No todos yet'), 'info');
        renderFrame();
        return;
      }
      notice(state.todosExpanded
        ? `Todo panel expanded (${after} of ${total})`
        : `Todo panel collapsed (${after} of ${total})`, 'info');
      renderFrame();
      return;
    }

    const overlayForKey = state.picker || state.form || state.panel || state.menuOpen || state.editor;
    if (t.key === 'c-f' && !state.editor && !overlayForKey) {
      openTranscriptFind(state, '');
      return;
    }
    if (t.key === 'c-r' && !state.editor && !state.historySearch && !overlayForKey) {
      openHistorySearch(state);
      renderFrame();
      return;
    }
    if (state.historySearch) {
      const hs = state.historySearch;
      if (t.key === 'escape') { closeHistorySearch(state, false); renderFrame(); return; }
      if (t.key === 'enter') { closeHistorySearch(state, true); renderFrame(); return; }
      if (t.key === 'c-r' || t.key === 'up') { stepHistorySearch(state, 1); renderFrame(); return; }
      if (t.key === 's-tab' || t.key === 'down') { stepHistorySearch(state, -1); renderFrame(); return; }
      // Typing refines the query and restarts from the newest entry.
      if (t.key === 'backspace') { hs.query = hs.query.slice(0, -1); hs.cursor = (state.history || []).length; hs.tried.clear(); stepHistorySearch(state, 0); renderFrame(); return; }
      if (t.ch) { hs.query += t.ch; hs.cursor = (state.history || []).length; hs.tried.clear(); stepHistorySearch(state, 0); renderFrame(); return; }
      return;
    }
    if (state.transcriptFind) {
      const tf = state.transcriptFind;
      if (t.key === 'escape') { closeTranscriptFind(state, false); renderFrame(); return; }
      if (t.key === 'enter' || t.key === 'down') { stepTranscriptFind(state, 1); renderFrame(); return; }
      if (t.key === 's-enter' || t.key === 'up') { stepTranscriptFind(state, -1); renderFrame(); return; }
      if (t.key === 'backspace') { tf.query = tf.query.slice(0, -1); runTranscriptFind(state); renderFrame(); return; }
      if (t.ch) { tf.query += t.ch; runTranscriptFind(state); renderFrame(); return; }
      return;
    }

    if (t.key === 'c-o' && !state.editor) {
      state.expanded = !state.expanded;
      notice(state.expanded ? uiText('Expanded tool output') : uiText('Collapsed tool output'), 'info');
      renderFrame();
      return;
    }

// ALT+LEFT / ALT+RIGHT: the codex fast agent switch. Cycles through the RUNNING subagents,
    if ((t.key === 'm-left' || t.key === 'm-right') && !state.editor && !overlayForKey) {
      const runs = listRuns();
      if (!runs.length) {
        notice(uiText('No subagent is running.'), 'info');
        renderFrame();
        return;
      }
      const dir = t.key === 'm-right' ? 1 : -1;
      const last = state._agentCycle;
      let at = last ? (runs.findIndex((r) => r.runId === last.runId) + dir + runs.length) % runs.length : (dir > 0 ? 0 : runs.length - 1);
      const run = runs[at];
      state._agentCycle = run;
      const rows = [`Subagent ${at + 1} of ${runs.length}`, '', `${run.runId}  ${run.type}  ${run.agentId}`];
      if (run.description) rows.push('', run.description);
      const lastMsg = (run.messages && run.messages.length) ? run.messages[run.messages.length - 1] : null;
      rows.push('', lastMsg ? `last message (${new Date(lastMsg.at).toLocaleTimeString().slice(0, 8)}):` : 'no messages yet');
      if (lastMsg) for (const ln of String(lastMsg.text).replace(/\r\n/g, '\n').split('\n').slice(0, 12)) rows.push('  ' + ln);
      rows.push('', 'Alt+←/→ next · /agents message <id> <text> to reply');
      openPanel('Subagent', rows);
      renderFrame();
      return;
    }
    if (t.key === 'c-k') {
      // Kill to end of line (composer only): killed text joins the kill ring,
      // consecutive kills accumulate into one entry.
      if (!state.editor && !state.form && !state.panel) {
        const tail = (state.input || '').slice(state.caret || 0);
        if (tail) {
          state.killRing.push(tail, { accumulate: state.lastAction === 'kill' });
          state.input = (state.input || '').slice(0, state.caret || 0);
          state.lastAction = 'kill';
          refreshMenu(state); renderFrame(); return;
        }
      }
    }
    if (t.key === 'c-w') {
      // Kill the word before the caret: same ring, same accumulation rule.
      if (!state.editor && !state.form && !state.panel) {
        const before = (state.input || '').slice(0, state.caret || 0);
        const cut = before.replace(/\S+\s*$|\s+$/, '').length;
        const killed = before.slice(cut);
        if (killed) {
          state.killRing.push(killed, { accumulate: state.lastAction === 'kill' });
          state.input = before.slice(0, cut) + (state.input || '').slice(state.caret || 0);
          state.caret = cut;
          state.lastAction = 'kill';
          refreshMenu(state); renderFrame(); return;
        }
      }
    }
    if (t.key === 'c-y') {
      // Yank replaces a previous yank of the same gesture: cycle the ring.
      if (!state.editor && !state.form && !state.panel) {
        const entry = state.lastAction === 'yank' ? state.killRing.yankPop() : state.killRing.yank();
        if (entry != null) {
          state.input = (state.input || '').slice(0, state.caret || 0) + entry + (state.input || '').slice(state.caret || 0);
          state.caret = (state.caret || 0) + entry.length;
          state.lastAction = 'yank';
          refreshMenu(state); renderFrame(); return;
        }
      }
    }
    if (t.key === 'c-z') {
      // Undo the last composer edit: restore the snapshot taken before it.
      if (!state.editor && !state.form && !state.panel) {
        const snap = state.undoStack.pop();
        if (snap) {
          state.input = snap.input;
          state.caret = snap.caret;
          state.composerSel = snap.sel || null;
          refreshMenu(state); renderFrame(); return;
        }
      }
    }
    if (t.key === 'c-y' && !state.editor && !overlayForKey) {
      const target = findLastIn(state.chat, (m) => m
        && (m.role === 'tool_result' || m.role === 'assistant')
        && String(m.text || '').trim());
      if (!target) { notice(uiText('Nothing to show yet'), 'info'); renderFrame(); return; }
      const title = target.role === 'tool_result'
        ? `Output — ${target.toolName || 'tool'}`
        : 'Reply';
      openPanel(title, String(target.text || '').replace(/\r\n/g, '\n').split('\n'));
      return;
    }

// ↑ with an empty composer recalls the newest QUEUED message for editing
    {
      const overlay = state.picker || state.form || state.panel || state.menuOpen || state.editor;
      const cur = state.input || '';
      if (!overlay && cur === '' && t.key === 'up' && (state.queued || []).length) {
        recallQueued();
        return;
      }
    }

// A dialog (/settings, /model, /provider, /sessions, an approval panel, …)
    const overlayOpen = !!(state.picker || state.form || state.panel || state.menuOpen
      || state.mentionOpen || state.editor);
    if (state.running && !overlayOpen) {
      if (t.key === 'escape') {
        if (state.agent) state.agent.interrupt();
        // THE GOAL MUST NOT RESTART THIS TURN. See `_userInterrupted` at the goal decision below.
        state._userInterrupted = true;
// Manual /compact runs its own summarizer (no agent). Abort it and flag it,
        if (state._compactLlm) { state._compactAborted = true; try { state._compactLlm.abort(); } catch { /* ignore */ } }
        return;
      }
      if (t.key === 'pageup' || t.key === 'pagedown') {
        scrollChat(state, t.key === 'pageup' ? 10 : -10);   // a page is a big step already, so no _repeat scaling
        renderFrame(); return;
      }
      if (t.key === 'wheelup' || t.key === 'wheeldown') {
        const dir = t.key === 'wheelup' ? 1 : -1;
        scrollChat(state, dir * wheelStep(state, 'wheel', dir));
        renderFrame(); return;
      }
      if (t.key === 'up' || t.key === 'down') {
        const cur = state.input || '';
        const hist = Array.isArray(state.history) ? state.history : [];
        const single = cur.indexOf('\n') === -1;
        if (hist.length) {
          // ↑ ENTERS HISTORY from anywhere in a ONE-LINE draft, and from the very start of a
          // multi-line one, where the caret has somewhere else to go.
          if (t.key === 'up' && state.historyIdx === -1 && (single || (state.caret || 0) === 0)) {
            // Keep what is in the composer so ↓ can bring it back.
            state.draftInput = cur;
            state.historyIdx = hist.length - 1;
            state.input = hist[state.historyIdx] || '';
            state.caret = state.input.length;
            refreshMenu(state); renderFrame();
            return;
          }
          if (state.historyIdx >= 0) {
            if (t.key === 'up') {
              if (state.historyIdx === 0) return;   // oldest entry: the caret keys below take over
              state.historyIdx -= 1;
              state.input = hist[state.historyIdx] || '';
            } else {
              const next = state.historyIdx + 1;
              // Past the newest entry the DRAFT returns, not an empty line.
              state.input = next >= hist.length ? (state.draftInput || '') : (hist[next] || '');
              state.historyIdx = next >= hist.length ? -1 : next;
            }
            state.caret = state.input.length;
            refreshMenu(state); renderFrame();
            return;
          }
        }
        const insideW = Math.max(0, dims().cols - 2);
        const layout = composerLayout(state, insideW);
        const dir = t.key === 'down' ? 1 : -1;
        const targetRow = layout.caretRow + dir;
        if (targetRow >= 0 && targetRow < layout.rows.length) {
          const starts = rowStartOffsets(state.input || '', layout.rows.length, insideW);
          const colInRow = Math.max(0, layout.caretCol - 1);
          const targetStart = starts[targetRow] != null ? starts[targetRow] : 0;
          state.caret = Math.min((state.input || '').length, targetStart + colInRow);
          state.composerSel = null;
          renderFrame(); return;
        }
// Draft is on its last/first row: the key is free. Scroll the transcript
        scrollChat(state, (t.key === 'up' ? 3 : -3) * Math.max(1, Math.min(REPEAT_MAX, t._repeat || 1)));
        renderFrame(); return;
      }
    }
    else {
      if (t.key === 'up' || t.key === 'down') {
        const overlay = state.picker || state.form || state.panel || state.menuOpen
          || state.mentionOpen || state.editor;
        if (!overlay) {
          const cur = state.input || '';
          const insideW = Math.max(0, dims().cols - 2);
          const layout = composerLayout(state, insideW);
          const dir = t.key === 'down' ? 1 : -1;
          const targetRow = layout.caretRow + dir;
// The composer is MULTI-LINE: ↑/↓ move the caret between its rows
          if (cur !== '' && targetRow >= 0 && targetRow < layout.rows.length) {
            state.caret = verticalCaretIndex(state, cur, layout, targetRow);
            state.composerSel = null;
            renderFrame();
            return;
          }
// First/last row (or an empty composer): this is history's turn.
          if (state.history.length) {
            if (t.key === 'up' && state.historyIdx === -1) {
              // Entering history: keep the composer so ↓ can bring it back.
              state.draftInput = cur;
              state.historyIdx = state.history.length - 1;
              state.input = state.history[state.historyIdx] || '';
            } else if (state.historyIdx >= 0) {
              if (t.key === 'up') {
                if (state.historyIdx === 0) return;   // oldest entry: the caret keys take over
                state.historyIdx -= 1;
                state.input = state.history[state.historyIdx] || '';
              } else {
                const next = state.historyIdx + 1;
                // Past the newest entry the DRAFT returns, and the index goes to -1 so the next ↓ rests.
                state.input = next >= state.history.length ? (state.draftInput || '') : (state.history[next] || '');
                state.historyIdx = next >= state.history.length ? -1 : next;
              }
            } else {
              return;   // not browsing and not ↑: the key is not ours
            }
            state.caret = state.input.length;
            refreshMenu(state); renderFrame();
            return;
          }
        }
      }
    }

    if (state.editor) {
      // Modal multiline editor. Ctrl+S saves, Esc cancels, Enter inserts a
      // newline; the arrows/Home/End move the caret and the view follows it.
      const ed = state.editor;
      const setText = (text, row, col) => {
        ed.text = text;
        const ls = text.split('\n');
        ed.caretRow = Math.max(0, Math.min(ls.length - 1, row));
        ed.caretCol = Math.max(0, Math.min((ls[ed.caretRow] || '').length, col));
        renderFrame();
      };
      const curLines = () => ed.text.split('\n');
      if (t.key === 'escape') { state.editor = null; state.hoverHit = null; renderFrame(); return; }
      // Ctrl+S: save.
      if (t.key === 'c-s') {
        const cb = ed.onSave;
        state.editor = null;
        try { if (cb) cb(ed.text); } catch (e) { notice(uiText('Save failed: ') + e.message, 'error'); }
        renderFrame();
        return;
      }
      if (t.key === 'up' || t.key === 'down') {
        const ls = curLines();
        const r = Math.max(0, Math.min(ls.length - 1, ed.caretRow + (t.key === 'up' ? -1 : 1)));
        setText(ed.text, r, ed.caretCol);
        return;
      }
      if (t.key === 'left') { setText(ed.text, ed.caretRow, ed.caretCol - 1); return; }
      if (t.key === 'right') { setText(ed.text, ed.caretRow, ed.caretCol + 1); return; }
    if (t.key === 'tab') {
      // Accept the advisor-note ghost: it becomes an editable draft. Only when the
      // composer is empty and the note is showing; otherwise tab keeps its no-op.
      if (!(state.input || '') && state._lastAdvisorNote && !state.menuOpen && !state.mentionOpen
        && !state.running && !(state.queued || []).length
        && !(String(state.objective || '').trim() && !state.goalPaused)) {
        state.input = state._lastAdvisorNote.text;
        state.caret = state.input.length;
        state._lastAdvisorNote = null;
        refreshMenu(state); renderFrame(); return;
      }
    }
      if (t.key === 'home') { setText(ed.text, ed.caretRow, 0); return; }
      if (t.key === 'end') { setText(ed.text, ed.caretRow, (curLines()[ed.caretRow] || '').length); return; }
      if (t.key === 'pageup') { setText(ed.text, ed.caretRow - 10, ed.caretCol); return; }
      if (t.key === 'pagedown') { setText(ed.text, ed.caretRow + 10, ed.caretCol); return; }
      if (t.key === 'enter' || t.key === 'newline') {
        const ls = curLines();
        const line = ls[ed.caretRow] || '';
        ls[ed.caretRow] = line.slice(0, ed.caretCol);
        ls.splice(ed.caretRow + 1, 0, line.slice(ed.caretCol));
        setText(ls.join('\n'), ed.caretRow + 1, 0);
        return;
      }
      if (t.key === 'backspace') {
        const ls = curLines();
        const line = ls[ed.caretRow] || '';
        if (ed.caretCol > 0) {
          ls[ed.caretRow] = line.slice(0, ed.caretCol - 1) + line.slice(ed.caretCol);
          setText(ls.join('\n'), ed.caretRow, ed.caretCol - 1);
        } else if (ed.caretRow > 0) {
          const prev = ls[ed.caretRow - 1] || '';
          ls.splice(ed.caretRow, 1);
          ls[ed.caretRow - 1] = prev + line;
          setText(ls.join('\n'), ed.caretRow - 1, prev.length);
        }
        return;
      }
      if (t.key === 'delete') {
        const ls = curLines();
        const line = ls[ed.caretRow] || '';
        if (ed.caretCol < line.length) {
          ls[ed.caretRow] = line.slice(0, ed.caretCol) + line.slice(ed.caretCol + 1);
          setText(ls.join('\n'), ed.caretRow, ed.caretCol);
        } else if (ed.caretRow < ls.length - 1) {
          ls[ed.caretRow] = line + (ls[ed.caretRow + 1] || '');
          ls.splice(ed.caretRow + 1, 1);
          setText(ls.join('\n'), ed.caretRow, ed.caretCol);
        }
        return;
      }
      if (t.ch) {
        const ls = curLines();
        const line = ls[ed.caretRow] || '';
        ls[ed.caretRow] = line.slice(0, ed.caretCol) + t.ch + line.slice(ed.caretCol);
        setText(ls.join('\n'), ed.caretRow, ed.caretCol + t.ch.length);
        return;
      }
      if (t.paste !== undefined) {
        const ls = curLines();
        const line = ls[ed.caretRow] || '';
        const ins = String(t.paste).replace(/\r\n/g, '\n');
        const parts = (line.slice(0, ed.caretCol) + ins + line.slice(ed.caretCol)).split('\n');
        ls.splice(ed.caretRow, 1, ...parts);
        setText(ls.join('\n'), ed.caretRow + parts.length - 1, parts[parts.length - 1].length);
        return;
      }
      // Ctrl+V / Ctrl+Shift+V, same as the form and the composer. Without them the bare `return` below swallowed the
      // key and a paste in the editor did nothing at all.
      if (t.key === 'c-v' || t.key === 'c-s-v') { void pasteFromClipboard(); return; }
      return;
    }

    if (state.panel) {
      const p = state.panel;
      if (t.key === 'escape') { state.panel = null; state.hoverHit = null; renderFrame(); return; }
      // A held key moves the panel by `_repeat` rows, the same acceleration the transcript scroll uses.
      const rep = Math.max(1, Math.min(REPEAT_MAX, t._repeat || 1));
      if (t.key === 'up') { p.top = Math.max(0, (p.top || 0) - rep); renderFrame(); return; }
      if (t.key === 'down') { p.top = (p.top || 0) + rep; renderFrame(); return; }
      if (t.key === 'pageup') { p.top = Math.max(0, (p.top || 0) - 10 * rep); renderFrame(); return; }
      if (t.key === 'pagedown') { p.top = (p.top || 0) + 10 * rep; renderFrame(); return; }
      if (t.key === 'home') { p.top = 0; renderFrame(); return; }
      return;
    }


    if (state.form) {
      const f = state.form;
      const nRows = f.fields.length + (f.hideType ? 0 : 1);
      const onType = !f.hideType && f.fieldIdx >= f.fields.length;
      const field = f.fields[f.fieldIdx];
      if (t.key === 'escape') { const cb = f.onCancel; state.form = null; state.hoverHit = null; if (cb) cb(); renderFrame(); return; }
      if (t.key === 'up') { f.fieldIdx = (f.fieldIdx - 1 + nRows) % nRows; renderFrame(); return; }
      if (t.key === 'down') { f.fieldIdx = (f.fieldIdx + 1) % nRows; renderFrame(); return; }
      if (t.key === 'tab') { f.fieldIdx = (f.fieldIdx + 1) % nRows; renderFrame(); return; }
      if (onType) {
        if (t.key === 'left' || t.key === 'right' || t.ch === ' ') {
          const list = (f.types && f.types.length) ? f.types : PROTOCOL_TYPES;
          const i = Math.max(0, list.indexOf(f.type));
          const d = t.key === 'left' ? -1 : 1;
          f.type = list[(i + d + list.length) % list.length];
          renderFrame(); return;
        }
        if (t.key === 'enter') {
          const values = {};
          for (const fl of f.fields) values[fl.key] = fl.value.trim();
          const submit = f.onSubmit; state.form = null; submit(values, f.type); renderFrame(); return;
        }
        return;
      }
      if (t.key === 'left') { field.caret = Math.max(0, field.caret - 1); renderFrame(); return; }
      if (t.key === 'right') { field.caret = Math.min(field.value.length, field.caret + 1); renderFrame(); return; }
      if (t.key === 'home') { field.caret = 0; renderFrame(); return; }
      if (t.key === 'end') { field.caret = field.value.length; renderFrame(); return; }
      if (t.key === 'backspace') {
        if (field.caret > 0) { field.value = field.value.slice(0, field.caret - 1) + field.value.slice(field.caret); field.caret--; }
        renderFrame(); return;
      }
      if (t.key === 'delete') {
        if (field.caret < field.value.length) { field.value = field.value.slice(0, field.caret) + field.value.slice(field.caret + 1); }
        renderFrame(); return;
      }
      if (t.paste !== undefined) {
        const text = String(t.paste).replace(/[\r\n]+/g, '');
        field.value = field.value.slice(0, field.caret) + text + field.value.slice(field.caret);
        field.caret += text.length;
        renderFrame(); return;
      }
// Ctrl+V / Ctrl+Shift+V ARE ORDINARY HERE TOO. Without these the two shortcuts fell through to the bare `return`
      if (t.key === 'c-v' || t.key === 'c-s-v') { void pasteFromClipboard(); return; }
      if (t.key === 'enter') {
        const values = {};
        for (const fl of f.fields) values[fl.key] = fl.value.trim();
        const submit = f.onSubmit; state.form = null; submit(values, f.type); renderFrame(); return;
      }
      if (t.ch) { field.value = field.value.slice(0, field.caret) + t.ch + field.value.slice(field.caret); field.caret++; renderFrame(); return; }
      return;
    }

    if (state.picker) {
      const list = pickerFiltered(state);
      const foot = state.picker.footer;
      if (foot) {
        if (t.key === 'left' || t.key === 'right') {
          const i = Math.max(0, foot.options.indexOf(foot.value));
          const d = (t.key === 'right') ? 1 : -1;
          foot.value = foot.options[(i + d + foot.options.length) % foot.options.length];
          renderFrame(); return;
        }
        if (t.key === 'tab') { 
          // If there are multiple categories, Tab cycles them first
          if (state.picker.categories && state.picker.categories.length > 1) {
            const cats = state.picker.categories;
            const active = state.pickerCategory || cats[0];
            const idx = Math.max(0, cats.indexOf(active));
            const next = (idx + 1) % cats.length;
            state.pickerCategory = cats[next];
            state.picker.sel = 0;
            state.pickerQuery = '';
            renderFrame(); return;
          }
          // Otherwise toggle footer focus
          foot.focused = !foot.focused; 
          renderFrame(); 
          return; 
        }
        if (foot.focused) {
          if (t.key === 'enter') {
// THE FOOTER IS A SECOND DECISION, NOT JUST A PREVIEW. In /model the list picks the
            const done = state.picker.onFooterPick
              ? state.picker.onFooterPick(foot.value)
              : true;
            foot.focused = false;
            // `onFooterPick` may persist and close the picker; only render the one still open.
            if (state.picker) renderFrame();
            else if (done !== false) renderFrame();
            return;
          }
          if (t.key === 'escape') { foot.focused = false; renderFrame(); return; }
          return;
        }
      }
      if (t.key === 'wheelup' || t.key === 'wheeldown') {
        const n = list.length;
        if (!n) return;
        const cur = Math.min(state.picker.sel, n - 1);
        state.picker.sel = (cur + (t.key === 'wheeldown' ? 1 : n - 1)) % n;
        if (state.picker.footerFor) {
          const item = list[state.picker.sel];
          state.picker.footer = state.picker.footerFor(item, state.picker.footer);
        }
        renderFrame();
        return;
      }
      if (t.key === 'up' || t.key === 'down') {
        const n = list.length;
        if (foot && foot.options && foot.options.length) {
// THE FOOTER IS NOT ON THE VERTICAL PATH. In /model the thinking grade sits on the
          if (foot.focused && t.key === 'up') { foot.focused = false; renderFrame(); return; }
          if (foot.focused) return;   // Left/Right already changed the grade above.
        }
        if (!n) return;
        const cur = Math.min(state.picker.sel, n - 1);
        state.picker.sel = (cur + (t.key === 'down' ? 1 : n - 1)) % n;
        if (state.picker.footerFor) {
          const item = list[state.picker.sel];
          state.picker.footer = state.picker.footerFor(item, state.picker.footer);
        }
        renderFrame();
        return;
      }
      if (t.key === 'enter') {
        const item = list[state.picker.sel];
        if (!item) return;
        const pickerBefore = state.picker;
// APPLY THE FOOTER VALUE TOO. Left/Right changes the Thinking grade in /model,
        if (state.picker.onFooterPick && foot && foot.options && foot.options.length) {
          state.picker.onFooterPick(foot.value);
        }
        const done = state.picker.onPick(item);
        if (done && state.picker === pickerBefore) closePicker();
        renderFrame();
        return;
      }
      if (t.key === 'delete') {
        const item = list[state.picker.sel];
        if (state.picker.onDelete && item) {
          state.picker.onDelete(item);
          renderFrame();
        }
        return;
      }
      // Tab cycles categories, if the picker has them; resets selection & search.
      if (t.key === 'tab' && state.picker.categories && state.picker.categories.length > 1) {
        const cats = state.picker.categories;
        const active = state.pickerCategory || cats[0];
        const idx = Math.max(0, cats.indexOf(active));
        const next = (idx + 1) % cats.length;
        state.pickerCategory = cats[next];
        state.picker.sel = 0;
        state.pickerQuery = '';
        renderFrame(); return;
      }
// Ctrl+E: a picker may expose an "edit the selected item" action (used by
      if (t.key === 'c-e' && typeof state.picker.onCtrlE === 'function') {
        const item = list[state.picker.sel];
        if (item) state.picker.onCtrlE(item);
        renderFrame();
        return;
      }
      // Ctrl+R: a picker may expose a "refresh the selected item" action (used by
      // /provider to re-discover the selected provider's models).
      if (t.key === 'c-r' && typeof state.picker.onCtrlR === 'function') {
        const item = list[state.picker.sel];
        if (item) state.picker.onCtrlR(item);
        renderFrame();
        return;
      }
      if (t.key === 'escape') {
// Drop the hover highlight: its row numbering described the MENU, and the
        state.hoverHit = null;
        closePicker();
        renderFrame();
        return;
      }
      if (state.picker.searchable !== false) {
        if (t.key === 'backspace') {
          state.pickerQuery = (state.pickerQuery || '').slice(0, -1);
          state.picker.sel = 0;
          const qcb = state.picker.onQueryChange;
          if (qcb) qcb(state.pickerQuery);
          refreshPickerFooter();
          renderFrame(); return;
        }
        if (t.ch) {
          state.pickerQuery = (state.pickerQuery || '') + t.ch;
          state.picker.sel = 0;
          const qcb = state.picker.onQueryChange;
          if (qcb) qcb(state.pickerQuery);
          refreshPickerFooter();
          renderFrame(); return;
        }
// CTRL+V GOES INTO THE SEARCH BOX, not the composer behind the dialog.
        if (t.key === 'c-v' || t.key === 'c-s-v') { void pasteFromClipboard(); return; }
      }
      return;
    }


// The side-thread box owns Esc and ↑/↓ while it is open, the same way the
    if (state.btwPanel && state.btwPanel.turns && state.btwPanel.turns.length) {
      if (t.key === 'escape') {
        state.btwPanel = null;
        state.btwScroll = 0;
        state.sideThread = null;
        notice(uiText('Side thread closed.'), 'info');
        renderFrame();
        return;
      }
      // ↑/↓ scroll the box's history, in ROWS. Held on the state as an offset from
      // the tail, matching the transcript's convention.
      if (t.key === 'up' || t.key === 'down') {
        const step = (t.key === 'up' ? 4 : -4) * Math.max(1, Math.min(REPEAT_MAX, t._repeat || 1));
        state.btwScroll = Math.max(0, (state.btwScroll || 0) + step);
        renderFrame();
        return;
      }
    }

    if (t.key === 'escape') {
      // In shell mode a bare Esc on an empty buffer exits the mode (nothing to
      // clear); with text present it falls through and clears as usual.
      if (state.inputMode === 'bash' && state.input.length === 0) {
        state.inputMode = 'prompt';
        renderFrame();
        return;
      }
      state.menuOpen = false; state.menuList = []; state.menuSel = 0;
      state.menuOffset = 0;
      state.mentionOpen = false; state.mentionList = []; state.mentionSel = 0;
      state.mentionOffset = 0;
      state.input = ''; state.caret = 0;
      state.pastes.clear(); state.pasteCounter = 0;
      state.composerSel = null;
      state.inputMode = 'prompt';
      refreshMenu(state);
      renderFrame();
      return;
    }
    if (state.menuOpen) {
      if (t.key === 'up') { state.menuSel = (state.menuSel - 1 + state.menuList.length) % state.menuList.length; ensureMenuVisible(state); renderFrame(); return; }
      if (t.key === 'down') { state.menuSel = (state.menuSel + 1) % state.menuList.length; ensureMenuVisible(state); renderFrame(); return; }
      if (t.key === 'tab') { acceptMenuSelection(state); refreshMenu(state); renderFrame(); return; }
    }
    // The inline `@file` list owns ↑↓/Tab/Enter/Esc while it is open, exactly like
    // the `/` menu above. Enter would otherwise SUBMIT the half-typed prompt.
    if (state.mentionOpen) {
      const n = state.mentionList.length;
      if (t.key === 'up' || t.key === 'down') {
        if (n) {
          state.mentionSel = (state.mentionSel + (t.key === 'down' ? 1 : n - 1)) % n;
          // Keep the selection inside the visible window.
          state.mentionOffset = windowOffset(state.mentionSel, state.mentionOffset, n);
          renderFrame();
        }
        return;
      }
      if (t.key === 'tab' || t.key === 'enter') { acceptMention(); return; }
      if (t.key === 'escape') {
        state.mentionOpen = false;
        state.mentionList = [];
        state.mentionSel = 0;
        state.mentionOffset = 0;
        renderFrame();
        return;
      }
    }
    if (t.key === 'up' || t.key === 'down') {
      const cur = state.input || '';
      if (cur === '') {
        // Empty composer: history owns the key. With no history it does nothing, rather than silently
        // scrolling the transcript.
        if (state.history.length) {
          if (state.historyIdx === -1) {
            if (t.key === 'down') return;          // already at the draft: nothing older to reach
            state.draftInput = cur;
            state.historyIdx = state.history.length - 1;
            state.input = state.history[state.historyIdx] || '';
          } else if (t.key === 'up') {
            if (state.historyIdx === 0) return;   // oldest entry
            state.historyIdx -= 1;
            state.input = state.history[state.historyIdx] || '';
          } else {
            const next = state.historyIdx + 1;
            state.input = next >= state.history.length ? (state.draftInput || '') : (state.history[next] || '');
            state.historyIdx = next >= state.history.length ? -1 : next;
          }
          state.caret = state.input.length;
          state.composerSel = null;
          refreshMenu(state); renderFrame();
        }
        return;
      }
      const insideW = Math.max(0, dims().cols - 2);
      const layout = composerLayout(state, insideW);
      const dir = t.key === 'down' ? 1 : -1;
      const targetRow = layout.caretRow + dir;
      if (targetRow >= 0 && targetRow < layout.rows.length) {
// Keep the caret's DISPLAY column, then map it back to a character index
        const colInside = Math.max(0, layout.caretCol - 1);
        state.caret = composerTextIndexAt(layout, targetRow, colInside);
        state.composerSel = null;
        renderFrame(); return;
      }
// Caret is already on the first/last row: the composer has no further use
      if (state.history.length) {
        if (state.historyIdx === -1) {
          if (t.key === 'down') return;          // already at the draft
          state.draftInput = cur;
          state.historyIdx = state.history.length - 1;
          state.input = state.history[state.historyIdx] || '';
        } else if (t.key === 'up') {
          if (state.historyIdx === 0) return;   // oldest entry
          state.historyIdx -= 1;
          state.input = state.history[state.historyIdx] || '';
        } else {
          const next = state.historyIdx + 1;
          state.input = next >= state.history.length ? (state.draftInput || '') : (state.history[next] || '');
          state.historyIdx = next >= state.history.length ? -1 : next;
        }
        state.caret = state.input.length;
        state.composerSel = null;
        refreshMenu(state); renderFrame(); return;
      }
      return;
    }
    if (t.key === 'wheelup' || t.key === 'wheeldown') {
      const dir = t.key === 'wheelup' ? 1 : -1;
      const step = wheelStep(state, 'wheel', dir);
      const d = dir * step;
      if (state.panel) {
        const p = state.panel;
        p.top = Math.max(0, (p.top || 0) + (t.key === 'wheelup' ? -3 : 3));
        renderFrame(); return;
      }
      if (state.picker) {
        const n = pickerFiltered(state).length;
        if (n) {
          const cur = Math.min(state.picker.sel, n - 1);
          state.picker.sel = (cur + (t.key === 'wheeldown' ? 1 : n - 1)) % n;
          renderFrame();
        }
        return;
      }
      if (state.menuOpen && state.menuList.length) {
        const n = state.menuList.length;
        const cur = Math.min(state.menuSel, n - 1);
        state.menuSel = (cur + (t.key === 'wheeldown' ? 1 : n - 1)) % n;
        ensureMenuVisible(state);
        renderFrame();
        return;
      }
      // The @ candidate list scrolls its own selection, exactly like /menu: 
      // otherwise a wheel notch scrolled the transcript behind an open list.
      if (state.mentionOpen && state.mentionList.length) {
        const n = state.mentionList.length;
        const cur = Math.min(state.mentionSel, n - 1);
        state.mentionSel = (cur + (t.key === 'wheeldown' ? 1 : n - 1)) % n;
        state.mentionOffset = windowOffset(state.mentionSel, state.mentionOffset, n);
        renderFrame();
        return;
      }
      scrollChat(state, d);
      renderFrame(); return;
    }
    if (t.key === 'pageup' || t.key === 'pagedown') {
      if (state.panel) {
        const p = state.panel;
        p.top = Math.max(0, (p.top || 0) + (t.key === 'pageup' ? -10 : 10));
        renderFrame(); return;
      }
      if (state.picker) {
        const n = pickerFiltered(state).length;
        if (n) {
          const cur = Math.min(state.picker.sel, n - 1);
          state.picker.sel = (cur + (t.key === 'pagedown' ? 1 : n - 1)) % n;
          renderFrame();
        }
        return;
      }
      scrollChat(state, t.key === 'pageup' ? 10 : -10);   // a page is a big step already, so no _repeat scaling
      renderFrame(); return;
    }
    // Shift+arrows EXTEND a composer selection instead of moving the caret. The
    // anchor is remembered on the first shift-move so moving back shrinks it.
    if (t.key && t.key.startsWith('shift-') && !state.editor && !state.picker && !state.form && !state.panel) {
      const dirName = t.key.slice(6);   // left | right | up | down | home | end
      const cur = state.input || '';
      const caret = state.caret || 0;
      const anchor = state.composerSel ? state.composerSel.anchor : caret;
      let next = caret;
      if (dirName === 'left') {
        const mk = adjacentPasteMarker(cur, caret, -1);
        next = mk ? mk.start : Math.max(0, caret - 1);
        state._caretPrefCol = null;
      } else if (dirName === 'right') {
        const mk = adjacentPasteMarker(cur, caret, 1);
        next = mk ? mk.end : Math.min(cur.length, caret + 1);
        state._caretPrefCol = null;
      } else if (dirName === 'home') {
        next = 0;
        state._caretPrefCol = null;
      } else if (dirName === 'end') {
        next = cur.length;
        state._caretPrefCol = null;
      } else {
// up/down: move a visual row keeping the column, like the plain arrows, so
        const insideW = Math.max(0, dims().cols - 2);
        const layout = composerLayout(state, insideW);
        const targetRow = layout.caretRow + (dirName === 'down' ? 1 : -1);
        if (targetRow < 0 || targetRow >= layout.rows.length) { renderFrame(); return; }
        next = verticalCaretIndex(state, cur, layout, targetRow);
      }
      state.caret = next;
      state.composerSel = (anchor === next) ? null : { anchor, head: next };
      renderFrame(); return;
    }




    if (t.key === 'left' || t.key === 'right') {
      const dir = t.key === 'left' ? -1 : 1;
      // A held arrow moves `_repeat` cells per event; a paste marker is skipped whole, so it consumes one
      // step of the run rather than being walked into character by character.
      const times = Math.max(1, Math.min(REPEAT_MAX, t._repeat || 1));
      for (let nth = 0; nth < times; nth++) {
        const mk = adjacentPasteMarker(state.input, state.caret || 0, dir);
        if (mk) {
          state.caret = dir < 0 ? mk.start : mk.end;
        } else if (dir < 0) {
          const next = Math.max(0, (state.caret || 0) - 1);
          const moved = next !== (state.caret || 0);
          state.caret = next;
          if (!moved) break;
        } else {
          const next = Math.min(state.input.length, (state.caret || 0) + 1);
          const moved = next !== (state.caret || 0);
          state.caret = next;
          if (!moved) break;
        }
      }
      // A horizontal move abandons the sticky column (kimi's setCursorCol).
      state._caretPrefCol = null;
      state.composerSel = null;
      renderFrame(); return;
    }
    if (t.key === 'home') {
      const insideW = Math.max(0, dims().cols - 2);
      const layout = composerLayout(state, insideW);
      const starts = rowStartOffsets(state.input || '', layout.rows.length, insideW);
      state.caret = starts[layout.caretRow] != null ? starts[layout.caretRow] : 0;
      state._caretPrefCol = null;
      state.composerSel = null;
      renderFrame(); return;
    }
    if (t.key === 'end') {
      const insideW = Math.max(0, dims().cols - 2);
      const layout = composerLayout(state, insideW);
      const starts = rowStartOffsets(state.input || '', layout.rows.length, insideW);
      const next = starts[layout.caretRow + 1];
      state.caret = (next != null ? next - 1 : (state.input || '').length);
      state.caret = Math.max(0, Math.min((state.input || '').length, state.caret));
      state._caretPrefCol = null;
      state.composerSel = null;
      renderFrame(); return;
    }

    if (t.key === 'enter') {
      // A burst-suppressed Enter is a newline INSIDE a pasted text, not a submit
      // but only for a genuinely multi-line buffer. A single-line buffer (or one
      // trailing newline only) is a typed prompt whose Enter must submit.
      if (state.pasteBurst.newlineIsPaste(Date.now()) && (state.pasteBurst.buffer.includes('\n') || state.input.includes('\n'))) {
        state.pasteBurst.appendControl('\n', Date.now());
        renderFrame(); return;
      }
      // A pending burst flushes before submit so buffered chars are not lost.
      // A single-line flush (or leading `/`) is typed text, not paste: insert it
      // literally and FALL THROUGH to the normal Enter path, submit, menu pick
      // and all. Only a real multi-line paste folds into a chip here.
      const flushed = state.pasteBurst.flush();
      if (flushed && flushed.pasted) {
        const single = !flushed.pasted.slice(0, -1).includes('\n');
        if (flushed.pasted.startsWith('/') || single) {
          state.input = (state.input || '').slice(0, state.caret) + flushed.pasted.replace(/\n$/, '') + (state.input || '').slice(state.caret);
          state.caret = state.input.length;
        } else {
          insertComposerPaste(flushed.pasted);
          renderFrame(); return;
        }
      }
      // Enter on a visible advisor ghost accepts it into the composer instead of
      // sending an empty message; the next Enter sends. Clears the note so the
      // ghost does not resurface after the draft is sent.
      if (!(state.input || '') && state._lastAdvisorNote && !state.menuOpen && !state.mentionOpen
        && !state.running && !(state.queued || []).length
        && !(String(state.objective || '').trim() && !state.goalPaused)) {
        state.input = state._lastAdvisorNote.text;
        state.caret = state.input.length;
        state._lastAdvisorNote = null;
        refreshMenu(state); renderFrame(); return;
      }
// Enter commits whatever is in the composer. When the `/` MENU is open it
      const fromMenu = state.menuOpen && state.menuList.length;
      const selItem = fromMenu ? state.menuList[state.menuSel] : null;
// An entry from the SECOND level (arguments) is not a command name: it must
      const argLevel = !!(selItem && selItem._cmdName);
      if (argLevel && selItem._argWord && selItem.name) {
        // A real completion: insert the word and keep the composer, so the user
        // can go on filling the arguments.
        acceptMenuSelection(state);
        refreshMenu(state);
        renderFrame();
      } else if (argLevel) {
// The hint-only row (nothing left to complete): submit exactly what the
        submit();
        state.input = ''; state.caret = 0;
        state.pastes.clear(); state.pasteCounter = 0;
        state.composerSel = null;
        renderFrame();
      } else if (fromMenu) {
        const commandText = '/' + state.menuList[state.menuSel].name;
        // Clear before dispatch. submit(forceText) deliberately leaves the composer alone, and clearing after
        // the call erased whatever an external editor wrote back into it.
        state.input = ''; state.caret = 0;
        state.pastes.clear(); state.pasteCounter = 0;
        state.composerSel = null;
        submit(commandText);
        renderFrame();
      } else {
        submit();
        state.composerSel = null;
      }
      return;
    }
    if (t.key === 'newline') {
      state.input = (state.input || '').slice(0, state.caret) + '\n' + (state.input || '').slice(state.caret);
      state.caret++;
      state.composerSel = null;
      refreshMenu(state); renderFrame(); return;
    }
    if (t.key === 'c-d') {
      if ((state.input || '') === '') { quit(); return; }
      return;
    }
    // Snapshot before any mutating composer edit, so Ctrl+Z can restore it.
    if (t.ch || t.key === 'backspace' || t.key === 'delete' || t.key === 'newline' || t.paste !== undefined) {
      state.undoStack.push({ input: state.input || '', caret: state.caret || 0, sel: state.composerSel });
    }
    if (t.key === 'backspace') {
// In shell mode with an empty buffer there is nothing to delete, so the
      if (state.inputMode === 'bash' && state.input.length === 0 && !(state.composerSel && state.composerSel.anchor !== state.composerSel.head)) {
        state.inputMode = 'prompt';
        renderFrame();
        return;
      }
// `_repeat` is how many times the held key stands for: see the note in `handleKey`. A held backspace
      const times = Math.max(1, Math.min(REPEAT_MAX, t._repeat || 1));
      for (let nth = 0; nth < times; nth++) {
        const sel = state.composerSel;
        if (sel && sel.anchor !== sel.head) {
          const a = Math.min(sel.anchor, sel.head);
          const h = Math.max(sel.anchor, sel.head);
          state.input = state.input.slice(0, a) + state.input.slice(h);
          state.caret = a;
        } else if (state.caret > 0) {
          const mk = adjacentPasteMarker(state.input, state.caret, -1);
          if (mk) {
            state.input = state.input.slice(0, mk.start) + state.input.slice(mk.end);
            state.caret = mk.start;
            // `id` is null for a DAMAGED fragment: there is no paste behind it.
            if (mk.id != null) state.pastes.delete(mk.id);
          } else {
            state.input = state.input.slice(0, state.caret - 1) + state.input.slice(state.caret);
            state.caret--;
          }
        } else {
          break;   // nothing left to delete; the remaining repeats would be no-ops
        }
      }
      // Deleting can also change the mention (or delete the `@` itself), so the
      // inline list is refreshed the same way as on a printable key.
      refreshMention();
      if (!state.mentionOpen) refreshMenu(state);
// AN EMPTY COMPOSER RESETS THE COUNTER. The numbers exist to distinguish chips
      if (!(state.input || '').includes('[paste #')) { state.pasteCounter = 0; state.pastes.clear(); }
      renderFrame(); state.composerSel = null; return;
    }
    if (t.key === 'delete') {
      // `_repeat` batches a held key, the same way backspace does.
      const times = Math.max(1, Math.min(REPEAT_MAX, t._repeat || 1));
      for (let nth = 0; nth < times; nth++) {
        const sel = state.composerSel;
        if (sel && sel.anchor !== sel.head) {
          const a = Math.min(sel.anchor, sel.head);
          const h = Math.max(sel.anchor, sel.head);
          state.input = state.input.slice(0, a) + state.input.slice(h);
          state.caret = a;
        } else {
          const mk = adjacentPasteMarker(state.input, state.caret, 1);
          if (mk) {
            state.input = state.input.slice(0, mk.start) + state.input.slice(mk.end);
            // `id` is null for a DAMAGED fragment: there is no paste behind it.
            if (mk.id != null) state.pastes.delete(mk.id);
          } else if (state.caret < state.input.length) {
            state.input = state.input.slice(0, state.caret) + state.input.slice(state.caret + 1);
          } else {
            break;   // at the end of the line: the remaining repeats would be no-ops
          }
        }
      }
      // Same counter reset as backspace: no chips left means numbering starts over.
      if (!(state.input || '').includes('[paste #')) { state.pasteCounter = 0; state.pastes.clear(); }
      refreshMenu(state); renderFrame(); state.composerSel = null; return;
    }
    if (t.paste !== undefined) {
// A bracketed paste (Ctrl+Shift+V in most terminals): shared with the
      if (t.paste === '') {
        void pasteFromClipboard();
        renderFrame(); return;
      }
      insertComposerPaste(t.paste);
      renderFrame(); return;
    }
    if (t.ch) {
// `!` on an EMPTY prompt toggles shell mode instead of being inserted: the
      if (t.ch === '!' && state.inputMode !== 'bash' && state.input.length === 0) {
        state.inputMode = 'bash';
        state.composerSel = null;
        renderFrame();
        return;
      }
      // PASTE-BURST DETECTION: a burst of fast chars is a paste arriving without
      // bracketed-paste markers (Windows). Chars always COMMIT immediately (a held
      // char that waits for a synchronous repaint stretches its own interval past
      // the burst threshold and the whole stream dribbles in as loose typing);
      // a burst BEGIN then retro-grabs the committed chars into one paste buffer.
      // Slash commands bypass the burst entirely: a fast-typed command name must
      // reach the dispatch, not vanish into a paste buffer.
      if (!((state.input || '') === '' && t.ch === '/') && !(state.input || '').startsWith('/')) {
        const nowMs = Date.now();
        const decision = state.pasteBurst.onChar(nowMs);
        if (decision === 'append') {
          state.pasteBurst.buffer += t.ch;
          renderFrame();
          return;
        }
        if (decision === 'begin') {
          // Retro-grab the chars already committed during the burst.
          const grab = Math.min(state.pasteBurst.burstCount - 1, state.caret);
          const grabbed = state.input.slice(state.caret - grab, state.caret);
          state.input = state.input.slice(0, state.caret - grab) + state.input.slice(state.caret);
          state.caret -= grab;
          state.pasteBurst.beginWithRetro(grabbed + t.ch, nowMs);
          renderFrame();
          return;
        }
      }
      state.input = state.input.slice(0, state.caret) + t.ch + state.input.slice(state.caret);
      state.caret++;
      state.composerSel = null;
// Any printable character can extend or start an `@mention`, so refresh the
      if (state.inputMode !== 'bash') {
        refreshMention();
        if (!state.mentionOpen) refreshMenu(state);
      }
      renderFrame();
    }
  }


  function rowStartOffsets(text, rowCount, insideW) {
    const starts = [];
    const prefix = ' > ';
    const cont = '   ';
    let base = 0;
    const paras = String(text).split('\n');
    for (let pi = 0; pi < paras.length; pi++) {
      const p = paras[pi];
      const pre = pi === 0 ? prefix : cont;
      const bodyW = Math.max(1, insideW - visualCol(pre));
      const segs = wrapWithOffsets(p, bodyW);
      for (let si = 0; si < segs.length; si++) starts.push(base + segs[si].start);
      base += p.length + 1;
    }
    return starts;
  }

// Where the caret lands after a VERTICAL move (↑/↓, plain or Shift+).
  function verticalCaretIndex(state, text, layout, targetRow) {
    const curMeta = layout.meta[layout.caretRow];
    const targetMeta = layout.meta[targetRow];
    if (!curMeta || !targetMeta) return state.caret;

    const rowLen = (m) => Math.max(0, m.end - m.start);
// Only the LAST wrap segment of a logical line may put the caret at the line's
    const isLastSeg = (m) => (m.segIdx || 0) >= (m.segCount || 1) - 1;
    const maxColOf = (m) => (isLastSeg(m) ? rowLen(m) : Math.max(0, rowLen(m) - 1));

    const currentVisualCol = state.caret - curMeta.start;
    const sourceMaxVisualCol = maxColOf(curMeta);
    const targetMaxVisualCol = maxColOf(targetMeta);

    const hasPref = state._caretPrefCol != null;                          // P
    const cursorInMiddle = currentVisualCol < sourceMaxVisualCol;         // S
    const targetTooShort = targetMaxVisualCol < currentVisualCol;         // T
    const targetCantFitPref = hasPref && targetMaxVisualCol < state._caretPrefCol; // U

    let moveTo;
    if (!hasPref || cursorInMiddle) {
      if (targetTooShort) { state._caretPrefCol = currentVisualCol; moveTo = targetMaxVisualCol; }
      else { state._caretPrefCol = null; moveTo = currentVisualCol; }
    } else if (targetTooShort || targetCantFitPref) {
      moveTo = targetMaxVisualCol;
    } else {
      moveTo = state._caretPrefCol;
      state._caretPrefCol = null;
    }

    // kimi clamps against the end of the LOGICAL line, so a caret pushed past the
    // target segment still lands inside the line rather than mid-buffer.
    const paraMeta = layout.meta.filter((m) => m.line === targetMeta.line);
    const paraEnd = (paraMeta[paraMeta.length - 1] || targetMeta).end;
    return Math.min(targetMeta.start + Math.max(0, moveTo), Math.max(targetMeta.start, paraEnd));
  }

  function statusExtra(state) {
// Neither the notice nor the confirm prompt appears here: both are drawn ON the
    return (state.running ? 1 : 0)
      + ((state.menuOpen && state.menuList.length) ? Math.min(state.menuList.length, MAX_MENU) + 1 : 0);
  }

// Whether tools may touch paths OUTSIDE the workspace. Its own switch (/external)
  function externalAllowed() { return sessHost.externalAllowed(); }

/** How many rows one notch or keypress moves: 1 for a deliberate press, ramping to 8
 *  while notches repeat in the same direction. A direction change starts fresh at 1. */
function wheelStep(state, family, dir = 0) {
  const now = Date.now();
  const at = state._stepAt || (state._stepAt = {});
  const prevDir = state._stepDir || (state._stepDir = '');
  const key = dir < 0 ? '-' : dir > 0 ? '+' : '';
  const since = at[family] && (!key || prevDir === key) ? now - at[family] : Infinity;
  at[family] = now;
  if (key) state._stepDir = key;
  return since > 140 ? 1 : since > 90 ? 2 : since > 55 ? 4 : 8;
}

  function scrollChat(state, delta) {
    const cols = dims().cols, rows = dims().rows;
// Only the TOTAL row count is needed to clamp the scroll position. This used to
    const total = chatRowTotal(state, cols);
    const ch = Math.max(1, rows - (composerHeight(state, cols) + statusExtra(state) + STATUS_H + CTX_H));
    const maxScroll = Math.max(0, total - ch);
    state.scroll = Math.min(maxScroll, Math.max(0, (state.scroll || 0) + delta));
    // A deliberate move: the previous frame's anchor no longer describes where the
    // user is looking, so the next paint must seed a fresh one from this value.
    dropScrollPin(state);
  }

/** `@task:<id>` -> a quoted block carrying that task's output. */
  const TASK_MENTION_CAP = 4000;

  function expandTaskMentions(text) {
    const s = String(text || '');
    if (!/@task:[\w-]+/.test(s)) return s;
    const tasks = (state.agent && state.agent.ctx && state.agent.ctx.tasks) || state.tasks || {};
    return s.replace(/@task:([\w-]+)/g, (whole, id) => {
      const t = tasks[id];
      if (!t) return whole;   // unknown id: leave it, the model will ask
      const output = String(t.output || '');
      const status = STATUS_LABEL[t.status] || t.status || 'unknown';
      const body = output.length > TASK_MENTION_CAP
        ? `…[truncated, showing the last ${TASK_MENTION_CAP} of ${output.length} characters]\n` + output.slice(-TASK_MENTION_CAP)
        : (output || '(no output yet)');
      return `<task-output id="${id}" status="${status}">\n${body}\n</task-output>`;
    });
  }

/** `$server__tool` -> the tool's schema, quoted for the model. */
  const TOOL_MENTION_CAP = 4000;

  function expandToolMentions(text) {
    const s = String(text || '');
    if (!/\$[A-Za-z][\w]*(?:__[\w]+)+/.test(s)) return s;
    return s.replace(/\$([A-Za-z][\w]*(?:__[\w]+)+)/g, (whole, name) => {
      const t = getTool(name);
      if (!t) return whole;
      let schema = '{}';
      try { schema = JSON.stringify(t.parameters || {}); } catch { /* leave the default */ }
      const desc = String(t.description || '').slice(0, 300);
      let body = `name: ${t.name}\ndescription: ${desc}\nschema: ${schema}`;
      if (body.length > TOOL_MENTION_CAP) {
        body = body.slice(0, TOOL_MENTION_CAP) + '\n…[schema truncated]';
      }
      return `<tool-reference name="${t.name}">\n${body}\n</tool-reference>`;
    });
  }

  async function submit(forceText) {
// `forceText` means the text came from somewhere other than the composer
    const fromComposer = forceText === undefined;
    const raw = fromComposer ? state.input : forceText;
    let text = expandPastes(raw, state.pastes).trim();
    // A mid-chip edit leaves a `[paste #…` FRAGMENT `expandPastes` cannot match. Strip it
    // (and orphaned whole markers) rather than sending the placeholder literally.
    text = comp.stripDamagedMarkers(text);
// TASK MENTIONS EXPAND INTO THE MODEL'S COPY ONLY. `@task:<id>` becomes a quoted block carrying
    text = expandTaskMentions(text);
// TOOL MENTIONS, the codex `$` sigil. `$server__tool` cites a REGISTERED MCP tool by name: the
    text = expandToolMentions(text);
    if (fromComposer) {
      state.input = ''; state.caret = 0;
      state.pastes.clear(); state.pasteCounter = 0;
    }
    state.menuOpen = false; state.menuList = []; state.menuSel = 0;
    state.mentionOpen = false; state.mentionList = []; state.mentionSel = 0;
    state.mentionOffset = 0;
    // A NEW TURN means a new chance for the goal to restart it. The counter exists so one turn restarts the
    // goal at most once; without resetting it here, the second turn of a goal would never continue.
    state._goalTurns = 0;
    state._turnFailed = false;   // a fresh turn has not failed yet
    // A NEW TURN CLEARS THE INTERRUPT FLAG. It exists to stop the goal restarting the turn the user just stopped, so
    // leaving it set would block every later restart: one Esc would silently retire the goal for good.
    state._userInterrupted = false;
    state.historyIdx = -1;
    // The draft belongs to the history walk that just ended; the next ↑ starts fresh.
    state.draftInput = '';
    if (!text) { renderFrame(); return; }
// `@` belongs to FILE REFERENCES here, so it must not also route to a teammate. The two collided:


    if (!state.running) {
      state.turnStart = Date.now();
      // The turn's own output tokens, summed across its requests. Reset HERE so the
      // count belongs to this turn rather than to the session.
      state.turnOutputTokens = 0;                 // shown on the row
      state.turnOutputSettled = 0;                // exact, from the usage events
      state.turnOutputEstimate = 0;               // running estimate for the live request
      // Start animation: 0.5s type out + 0.5s fill with orange = 1s total
      state.startAnim = { start: Date.now() };
// Marks the tick the steady pulse begins on, so the pulse can start its
      state.pulseStart = null;
    }

    if (state.history[state.history.length - 1] !== text) {
      state.history.push(text);
      // Persisted under THIS session's id, so ↑ in another conversation cannot offer it.
      saveHistory(state.history, session && session.id);
    }
// Shell passthrough. The MODE is authoritative (the `!` never entered the
    if (state.stdinMode) {
      const fg = state.agent && state.agent.ctx && state.agent.ctx._foreground;
      if (fg && typeof fg.write === 'function' && fg.write(text + '\n')) {
        // Not echoed: the command's own output is the record of what it received.
        state.input = '';
        state.caret = 0;
        renderFrame();
        return;
      }
      // The command is gone; the write reported failure, so the line was NOT delivered.
      state.stdinMode = false;
      for (const m of state.chat || []) if (m._stdinMode) m._stdinMode = false;
      notice(uiText('That command has finished — input goes to the model again'), 'error');
      renderFrame();
      return;
    }
    if (state.inputMode === 'bash' || text.startsWith('!')) {
      const cmd = text.replace(/^!+/, '').trim();
      state.inputMode = 'prompt';   // one command per activation, like kimi
      if (!cmd) { renderFrame(); return; }
      await runShellCommand(cmd);
      return;
    }
// Commands are handled immediately, never queued: queuing them delayed a
    if (text.startsWith('/')) {
      const sp = text.indexOf(' ');
      const c = sp === -1 ? text : text.slice(0, sp);
      const arg = sp === -1 ? '' : text.slice(sp + 1).trim();
// A command that rejects must NOT take the process down. `dispatch` is async
      Promise.resolve(dispatch(c, arg, state, cfg, session, cmdHost, submit, stdout))
        .catch((err) => {
          try { notice(`/${String(c).replace(/^\//, '')} failed: ${(err && err.message) || err}`, 'error'); }
          catch { /* the UI itself is broken; the process handler will log it */ }
          try { renderFrame(); } catch { /* ignore */ }
        });
      if (state._quit) { quit(); return; }
      renderFrame();
      return;
    }
// A RUNNING TURN OR A RUNNING COMPACTION. `/compact` sets `state.running` without creating an agent, so the
    if (state.running) {
      const hadQueued = Array.isArray(state.queued) && state.queued.length > 0;
      state.queued.push(text);
      // A QUEUE PANEL THAT JUST APPEARED UNFOLDS IN: stamped only on the transition from
      // empty to non-empty, so queueing a second message does not restart the animation.
      if (!hadQueued) state._queueOpenAt = Date.now();
// QUEUED, not steered: the message waits and becomes its own turn once
      renderFrame();
// The queue pane is a status field; make sure the web UI sees it NOW rather
      return;
    }

    await runAgent(text);
  }

// `!command`: run a shell command directly, without the model.
  async function runShellCommand(cmd) {
    const started = Date.now();
// Echo the command as a dedicated `bash` role so the transcript renders it
    addChat({ role: 'bash', text: cmd });
// Record the command for the NEXT session's display. It lives in its own
    if (session) {
      session.shellHistory = session.shellHistory || [];
      session.shellHistory.push({ cmd, ts: Date.now(), ok: null, anchor: (session.messages || []).length });
    }
    state.scroll = 0;
    dropScrollPin(state);   // jump to the tail: reseed the anchor on paint
// A SHELL COMMAND IS NOT THE TURN. `state.running` drives the Working row, the stall timer and the "is the
    const tookRunning = state.running !== true;
    if (tookRunning) {
      state.running = true;
      state.startAnim = { start: Date.now() };
    }
    renderFrame();

    let out = '';
    let failed = false;
    try {
      const bash = getTool('Bash');
      if (!bash) {
        out = 'Error: the Bash tool is unavailable.';
        failed = true;
      } else {
        const result = await bash.execute(
          { command: cmd, description: 'shell passthrough' },
// `allowExternal` follows the /external SETTING, not a hardcoded true.
          { ...cfg, cwd: state.cwd || state.workspace, workspace: state.workspace || state.cwd, allowExternal: externalAllowed() },
        );
        out = String(result == null ? '' : result);
        failed = isFailureResult(out, 'Bash');
      }
    } catch (e) {
      out = `Error running command: ${e.message}`;
      failed = true;
    } finally {
      // Only clear the flag this call SET. A turn that was already running keeps it, so its spinner, its stall
      // timer and its stream all continue as if the shell command had not happened.
      if (tookRunning) state.running = false;
    }

    addChat({ role: 'tool_result', text: out, failed });
    const ms = Date.now() - started;
    addChat({ role: 'system', text: `[${cmd.split('\n')[0]} — ${failed ? 'failed' : 'done'} in ${fmtDuration(ms)}]` });
// Close the tail of the shellHistory entry pushed at the start: mark it
    if (session && Array.isArray(session.shellHistory) && session.shellHistory.length) {
      const last = session.shellHistory[session.shellHistory.length - 1];
      last.ok = !failed;
      last.doneAt = Date.now();
      last.result = String(out || '').slice(0, 500);   // keep a peek, bound it
      try { sess.saveSession(session); } catch { /* best-effort */ }
    }
    // A shell command can change the working tree, so refresh the git badge now
    // rather than waiting for the next TTL tick.
    refreshGitInfo(state, { force: true });
    renderFrame();
  }

// `asSystem` injects the text as a SYSTEM message instead of a user message and
  async function runAgent(text, opts, viewArg) {
    return runTurn({ state, cfg, session, host: sessHost, cmdHost, view, spawn: spawnTeammates }, text, opts, viewArg);
  }

// Remember the session's working mode, permission / plan / focus / effort
  function persistState() { return sessHost.persistState(); }

// ---- paced streaming ------------------------------------------------------
  const streamBuf = sessHost.streamBuf;

// Apply revealed ops to the transcript. EVERY producer of ops goes through here.
  function applyStreamOps(ops) { return sessHost.applyStreamOps(ops); }

  // Apply whatever the buffer has ready. Called from the paced tick (so a lone burst
  // still drains); the delta handlers reveal through the push return value instead.
  function drainStream() {
    return applyStreamOps(streamBuf.flushSmoothFrame());
  }

// Stop the still-pending reasoning block: the provider moved on to the answer, so the
  function settleThinking() { return sessHost.settleThinking(); }

// Reveal everything still buffered, RIGHT NOW. Every path that ends the turn (a tool
/** The turn's flush. Besides draining the paced buffer, it RELEASES the table holdback: whatever */
  function flushStream() {
    const out = sessHost.flushStream();
    releaseHoldback();
    return out;
  }

  /** Release every held-back table tail. Called only from flushStream. */
  function releaseHoldback() {
    // Only the newest assistant bubble can carry a hold: walking all of `state.chat` measured
    // 290ms over 50 flushes on a 200k-row session for the same tail-only check as session-host.
    for (let i = state.chat.length - 1; i >= 0; i--) {
      const row = state.chat[i];
      if (!row || row.role !== 'assistant') continue;
      if (row._heldFrom > 0) {
        row._heldFrom = 0;
        row._cache = null;   // the visible text grew: the row cache must re-render
      }
      break;
    }
  }

// Live split of the streamed reply into prose vs. plan block.
  function appendAssistant(text) {
    if (state.plan && typeof text === 'string' && text) {
      state._planBuf = (state._planBuf || '') + text;
      const buf = state._planBuf;
      const open = buf.toLowerCase().indexOf(PLAN_OPEN_TAG);
      if (open === -1) {
        // Still in the prose part, or the tag has not finished arriving.
        const last = state.chat[state.chat.length - 1];
        if (last && last.role === 'assistant') last.text += text;
        else state.chat.push({ role: 'assistant', text });
        anchorScroll();
        return;
      }
      // Everything before the tag is prose; everything after it is the plan body.
      const prose = buf.slice(0, open);
      const body = buf.slice(open + PLAN_OPEN_TAG.length);
      const close = body.toLowerCase().indexOf(PLAN_CLOSE_TAG);
      const planSoFar = close === -1 ? body : body.slice(0, close);
      setStreamedProse(prose);
      setStreamedPlan(planSoFar);
      anchorScroll();
      return;
    }
    appendAssistantRaw(text);
  }

// Replace the trailing assistant bubble with exactly `prose`.
  function setStreamedProse(prose) {
    const trimmed = String(prose).replace(/^\s*\n/, '');
    // Find the FIRST plan bubble; prose must be updated BEFORE it, never after.
    let planIdx = -1;
    for (let i = 0; i < state.chat.length; i++) {
      if (state.chat[i].role === 'plan') { planIdx = i; break; }
    }
// Look for the assistant bubble right BEFORE the plan; with no plan, take the
    const bound = planIdx >= 0 ? planIdx : state.chat.length;
    let proseIdx = -1;
    for (let i = bound - 1; i >= 0; i--) {
      if (state.chat[i].role === 'assistant') { proseIdx = i; break; }
    }
    if (proseIdx >= 0) {
      state.chat[proseIdx].text = trimmed;
      state.chat[proseIdx]._cache = null;   // replacement, not append: see fp()
      if (!trimmed.trim()) state.chat.splice(proseIdx, 1);   // nothing left: drop it
    } else if (trimmed.trim()) {
      state.chat.unshift({ role: 'assistant', text: trimmed, _conv: true });
    }
  }

  // Create/update the live plan bubble, always at the END of the transcript.
  function setStreamedPlan(planSoFar) {
    let last = state.chat[state.chat.length - 1];
    if (last && last.role === 'plan') {
      last.text = planSoFar;
      last._cache = null;   // replacement, not append: see fp()
    } else {
      state.chat.push({ role: 'plan', text: planSoFar });
    }
  }

/** TABLE HOLDBACK, the codex streaming rule. */
  function appendAssistantRaw(text) {
    const t = String(text || '');
    const last = state.chat[state.chat.length - 1];
// THE HOLD IS AN OFFSET INTO THE TEXT. This passed `last` as it was read BEFORE the
    let row;
    if (last && last.role === 'assistant') {
      last.text += t;
      row = last;
    } else {
      row = { role: 'assistant', text: t, _conv: true };
      state.chat.push(row);
    }
    holdbackTail(row);

    anchorScroll();
  }

/** Pull the trailing unterminated table out of a streaming bubble's text, holding it on the row. */
  function holdbackTail(row) {
    if (!row || typeof row.text !== 'string') return;
    const text = row.text;
// A TAIL SCAN WITHOUT SPLITTING THE WHOLE TEXT. `text.split('\n')` allocated an array of
    let lineEnd = text.length;
    let start = -1;
    for (;;) {
      const nl = text.lastIndexOf('\n', lineEnd - 1);
      const from = nl + 1;
      const l = text.slice(from, lineEnd);
      if (!l.trim()) break;                    // a blank line ends any run
      if (!l.includes('|')) break;             // non-table prose ends the run
      start = from;
      if (nl < 0) break;
      lineEnd = nl;
    }
    if (start < 0) { row._heldFrom = 0; return; }
    const tailText = text.slice(start);
    const tail = tailText.split('\n');
// A CONFIRMED table renders live: its delimiter row is present, so the renderer knows it is
    const isTableSep = (l) => /^\s*\|?\s*:?-{2,}.*\|/.test(l) || /^\s*\|[-: ]+\|/.test(l);
    const confirmed = tail.some(isTableSep);
    if (confirmed) { row._heldFrom = 0; return; }
// THE HOLD IS AN OFFSET, NOT A MOVED STRING. The old implementation cut the tail off
    row._heldFrom = start;
  }


// Name the session from the user's FIRST message, with a dedicated one-shot
/** The shared naming rule lives in session.js, see `titleFromPrompt` there. */
function titleFromPrompt(text) {
  // One implementation, in session.js: the headless CLI names its sessions by the same rule,
  // so a row in the terminal and a row in the window read the same for the same conversation.
  return sess.titleFromPrompt(text);
}

  async function generateTitle(userText) {
    const asked = String(userText || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!asked) return;
    let raw = '';
    // 64 tokens is enough once thinking is off, but a model that answers in prose
    // can still be cut off: so escalate once rather than give up.
    for (const budget of [64, 256]) {
      try {
        const titleCfg = { ...cfg, temperature: 0.2, maxOutputTokens: budget };
        const llm = new LLM(titleCfg);
        // NOT wired to Esc: abort() belongs to the turn's own request, and a
        // title request shares this LLM instance.
        const got = await llm.requestText([
          { role: 'system', content: TITLE_PROMPT },
          { role: 'user', content: `The entry message is:\n${asked}` },
        ], { noReasoning: true, noTools: true });
        if (got) { raw = got; break; }
        // '' means "hit the output cap": a bigger budget may still land it.
        // null means the request itself failed; retrying the same way is pointless.
        if (got === null) break;
      } catch { raw = ''; break; }
    }
    const title = cleanTitle(raw);
    if (!title) return;
// THE NAME MUST STILL BE FREE. The naming request takes seconds, and the title band is clickable: a name
    if (session.title) return;
    session.title = title;
    try { saveSession(session); } catch { /* the title is cosmetic; never fail a turn over it */ }
    writeWindowTitle(session, stdout);
    notice(`Auto-generated title: "${title}"`);
  }

// The one-shot namer. Sentence-case, 3-7 words, with worked examples: a bare
  const TITLE_PROMPT = 'You name coding-agent sessions. Reply with ONLY the title: one line, 3 to 7 words, sentence case (capitalize only the first word and proper nouns), at most 50 characters. No quotes, no trailing punctuation, no "Title:" label, no explanation.\n'
    + '\n'
    + 'Capture the main topic or goal so the user recognises the session in a list.\n'
    + 'Good: "Fix login button on mobile", "Add OAuth authentication", "Debug failing CI tests", "Refactor API client error handling"\n'
    + 'Bad (too vague): "Code changes", "Greeting", "你好"\n'
    + 'Bad (too long): "Investigate and fix the issue where the login button does not respond on mobile devices"';

// Model output -> a single short title, or '' when there is nothing usable.
  function cleanTitle(s) {
    let t = String(s == null ? '' : s).trim();
    if (!t) return '';
    // A model that answers with a heading or a label instead of a bare title.
    t = t.replace(/^\s*(?:title|标题)\s*[:：]\s*/i, '');
    t = t.replace(/^#+\s*/, '').replace(/^["'“”‘’*_`]+|["'“”‘’*_`]+$/g, '');
    t = t.split('\n')[0];                 // keep the first non-empty line only
    t = t.replace(/\s+/g, ' ').trim();
    t = t.replace(/[.。;；,，:：!?！？]+$/, '').trim();   // trailing punctuation
    // A model that wraps its answer in JSON despite being told not to.
    const json = t.match(/^\{.*"title"\s*:\s*"([^"]*)"/);
    if (json) t = json[1].trim();
    if (!t || t.length < 3) return '';
    return t.length > 60 ? t.slice(0, 60).trim() : t;
  }


  function appendThinking(text) {
    const last = state.chat[state.chat.length - 1];
    let live;
    if (last && last.role === 'thinking' && last.pending) {
      last.text += text;
      last.spin = state.spin || 0;
      live = last;
    } else {
      live = { role: 'thinking', text: text || '', pending: true, spin: state.spin || 0 };
      state.chat.push(live);
    }
// Reasoning does not go through addChat, so it is recorded here. `live` is the same
    recordTranscriptRow(live);
    anchorScroll();
  }

  function normalizeMsg(m) { return sessHost.normalizeMsg(m); }

  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    try { if (wasRaw) stdin.setRawMode(false); } catch {}
    try { stdin.pause(); } catch {}
    if (tipTimer) clearInterval(tipTimer);
    if (spinTimer) clearInterval(spinTimer);
    if (streamTimer) clearInterval(streamTimer);
    if (tokTimer) clearInterval(tokTimer);
// The rest of the intervals created by startTUI. Leaving any of them armed
    if (gitTimer) clearInterval(gitTimer);
    if (scheduleTimer) clearInterval(scheduleTimer);
    if (animTimer) clearInterval(animTimer);
    if (noticeAnimTimer) clearInterval(noticeAnimTimer);
    if (chromeAnimTimer) clearInterval(chromeAnimTimer);
    if (autoCheckTimer) clearInterval(autoCheckTimer);
    if (noticeTimer) clearTimeout(noticeTimer);
    if (escTimer) clearTimeout(escTimer);
    if (confirmTimer) clearTimeout(confirmTimer);
    // The /tasks panel owns a flash timer; leaving it armed keeps the process
    // alive until it fires after exit.
    if (state.tasksPanel && state.tasksPanel.flashTimer) clearTimeout(state.tasksPanel.flashTimer);
    try { sess.saveSession(session); } catch {}
    // The Kitty keyboard disable (\x1b[<u) is NOT written here. The exit transition still
    // runs after this function, and a key pressed during it must keep arriving under the
    // protocol we enabled; the pop goes out as the LAST teardown step, in quit().
    stdout.write('\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l');
    stdout.write(alternateScreen(false));
    stdout.write(showCursor());
// THE WINDOW TITLE COMES BACK DOWN. We wrote `HNCode: <session>` over whatever the shell had,
    try { clearWindowTitle(stdout); } catch { /* cosmetic */ }
    // The TUI no longer owns stdout, so plugin logging goes back to the console. Without this a later
    // load: a second /reload, or a command run after the screen is released: would be swallowed.
    try { setPluginLoggerTui(false); } catch { /* the logger is best-effort */ }
    const id = session && session.id;
    const work = session && session.workspace;
    if (id) {
      let hint = '';
      hint += `\r\n  Session saved as ${id}\r\n`;
      hint += `  Continue here:  hncode --continue\r\n`;
      if (work) hint += `  Or resume the exact session:  hncode --resume ${id}\r\n`;
      hint += '\r\n';
      stdout.write(hint);
    }
  }
// Run the SessionEnd hook, then exit. Bounded: a hung hook must not stop the
// process from quitting, so the whole thing races a short timer.
function quit() {
  try { sess.flushSaves(); } catch { /* a failed flush must not block the exit */ }
  // Let plugins clean up (close files, flush logs, cancel timers) before we exit.
  try { runHooks('onShutdown'); } catch (e) {}
  let done = false;
  // THE LAST TEARDOWN STEP. The Kitty keyboard pop goes out HERE, after stop(), the
  // SessionEnd hook and the exit transition have all run, so a key pressed during any of
  // them still arrives under the protocol we enabled at startup.
  const bye = () => {
    if (done) return;
    done = true;
    try { stdout.write(kittyKeysOff()); } catch {}
    process.exit(0);
  };
  const finish = () => {
    stop();
    try {
      const workspace = process.cwd();
      const { hooks } = loadHooks(workspace);
      if (hooks && hooks.SessionEnd && hooks.SessionEnd.length) {
        setTimeout(bye, 5000).unref?.();
        Promise.resolve(runShellHooks({ hooks }, 'SessionEnd', {}, workspace)).then(bye, bye);
        return;
      }
    } catch { /* fall through to a plain exit */ }
    bye();
  };
// THE EXIT FADES THE WHOLE SCREEN OUT over BOOT_EXIT_MS before the alternate screen is
  if (!state._quitting && !reducedMotionOn(state) && process.stdout.isTTY) {
    state._quitting = true;
    state._bootArm = false;
    state._bootExitAt = Date.now();
    renderFrame();
    setTimeout(finish, BOOT_EXIT_MS + 30);
    return;
  }
  finish();
}
  process.on('SIGWINCH', () => renderFrame());
// Windows never delivers SIGWINCH: Node reports tty resizes there (and on
  if (process.stdout.isTTY) process.stdout.on('resize', () => renderFrame());
  process.on('SIGINT', () => quit());

/** Append one line to ~/.hncode/keys.log. Used only when HNCODE_TRACE_KEYS=1. */
  function traceKey(kind, value) {
    try {
      const dir = process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode');
      fs.mkdirSync(dir, { recursive: true });
      const shown = typeof value === 'string'
        ? [...value].map((c) => {
          const n = c.charCodeAt(0);
          return n < 0x20 ? `\\x${n.toString(16).padStart(2, '0')}` : c;
        }).join('')
        : JSON.stringify(value);
      appendLog(path.join(dir, 'keys.log'),
        `${new Date().toISOString()} ${kind} ${shown}\n`);
    } catch { /* diagnostics must never break the keyboard */ }
  }
/** Record WHY the process ended, before it does. */
  function noteExit(reason) {
    try {
      const dir = process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode');
      fs.mkdirSync(dir, { recursive: true });
      const line = JSON.stringify({
        at: new Date().toISOString(),
        reason,
        running: !!state.running,
        busy: !!state.agent,
        raw: wasRaw,
        // A stop() running means the TUI already tore down its terminal state, i.e.
        // a deliberate exit; without it this was a shutdown nobody asked for.
        tornDown: stopped,
        // The handles still keeping the loop alive (empty => nothing left to do,
        // which is what lets Node exit on its own).
        handles: process._getActiveHandles ? process._getActiveHandles().map((h) => h && h.constructor && h.constructor.name).filter(Boolean) : [],
        session: session && session.id,
      }) + '\n';
      appendLog(path.join(dir, 'exit.log'), line);
    } catch { /* diagnostics must never be the reason an exit fails */ }
  }
  process.on('exit', (code) => {
// Save on every exit, not just the graceful path. stop() (a normal quit) saves,
    try { sess.saveSession(session); } catch {}
// Pasted screenshots are temp files with no further use once we are leaving;
    try { cleanupPastedImages(); } catch { /* never block the exit */ }
    // The clipboard helper is a PowerShell child. Without this it would outlive the TUI, and worse, a
    // helper that exits during shutdown would be respawned by the keep-alive in dropHelper.
    try { stopClipboardHelper(); } catch { /* never block the exit */ }
// Language servers and MCP stdio children outlive the process unless they are
    try { killLspClientsSync(); } catch { /* never block the exit */ }
    try {
      for (const c of getLiveConnections()) {
        if (c && c.transport && c.transport.child) { try { c.transport.child.kill(); } catch { /* gone */ } }
      }
    } catch { /* never block the exit */ }
    noteExit(`exit code=${code}`);
    if (stopped) return;
    try { stdout.write(kittyKeysOff() + '\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l' + alternateScreen(false) + showCursor()); } catch {}
  });
// stdin reaching EOF is the one exit that is COMPLETELY silent: Node has no more
  try {
    stdin.on('end', () => noteExit('stdin end (EOF)'));
    stdin.on('close', () => noteExit('stdin close'));
    stdin.on('error', (e) => noteExit(`stdin error: ${e && e.message}`));
  } catch { /* a non-TTY stdin has no such events */ }
  process.on('SIGHUP', () => noteExit('SIGHUP'));
  process.on('beforeExit', () => noteExit('beforeExit'));
// A crash between messages used to lose the whole current turn: the only save
  process.on('uncaughtException', (err) => {
    try { sess.saveSession(session); } catch {}
    noteExit(`uncaughtException: ${(err && err.message) || err}\n${(err && err.stack) || ''}`);
    console.error('\nhncode crashed:', (err && err.stack) || err);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
// REPORT AND CARRY ON. A rejected background task (a failed update check, a refused model refresh,
    try { sess.saveSession(session); } catch {}
    const msg = (reason && reason.message) || String(reason);
    const stack = (reason && reason.stack) || '';
    // The log is the only place the trace survives: stderr writes into the alternate screen, which the
    // exit handler wipes.
    noteExit(`unhandledRejection: ${msg}\n${stack}`);
    // Visible in the transcript rather than on a screen that is about to be cleared.
    try { notice(`background task failed: ${msg}`, 'error'); } catch {}
  });

// REMOTE CONTROL (--control): expose a local socket so a script can queue a
  let control = null;
  if (opts.control != null) {
    try {
        control = await startControlServer({
        prompt: async (text) => { await submit(text); },
        status: async () => ({
          busy: !!(state.running),
          session: (session && session.id) || '',
          model: cfg.model || '',
          cwd: state.cwd || cfg.workspace || '',
          queued: (state.queued || []).length,
        }),
        interrupt: async () => { if (state.agent && typeof state.agent.interrupt === 'function') state.agent.interrupt(); },
      }, { path: opts.control || undefined });
      if (control.error) {
        try { stdout.write(`\r\n  control socket unavailable: ${control.error}\r\n`); } catch {}
      } else {
        addChat({ role: 'system', text: `Remote control listening on ${control.path}` });
        renderFrame();
      }
    } catch (e) {
      try { stdout.write(`\r\n  control socket failed: ${e.message}\r\n`); } catch {}
    }
  }
  if (control && control.server) process.on('exit', () => { try { control.close(); } catch {} });





// Keep the process alive for the whole session. startTUI is async and returns
  return new Promise(() => {});
}
