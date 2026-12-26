// hncode configuration: fully independent of kimi-code-cli.

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import cp from 'node:child_process';
import { parse } from './toml.js';
import { pluginConfigDefaults } from './plugin.js';

// Where the per-user .hncode directory lives. HNCODE_HOME overrides it, mirroring
function homeDir() {
  return process.env.HNCODE_HOME || os.homedir();
}

// ---- screen-reader detection (the codex screen_reader bargain) --------------

// MEMOISED ONCE PER PROCESS. The answer cannot change meaningfully during a
let narratorMemo = undefined;

/** Is Windows Narrator running in this session? */
export function narratorRunning() {
  if (narratorMemo !== undefined) return narratorMemo;
  narratorMemo = false;
  if (process.platform !== 'win32') return false;
  setTimeout(() => {
    try {
      const child = cp.spawn('tasklist', ['/FI', 'IMAGENAME eq Narrator.exe', '/FO', 'CSV', '/NH'],
        { timeout: 3000, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', () => {
        narratorMemo = /Narrator\.exe/i.test(out);
        if (narratorMemo) onNarratorDetected();
      });
      child.on('error', () => { narratorMemo = false; });
    } catch { narratorMemo = false; }
  }, 0).unref?.();
  return narratorMemo;
}

/** Fired once, when the async probe finds Narrator. */
let onNarratorDetected = () => {};
export function setNarratorDetectedHook(fn) { onNarratorDetected = typeof fn === 'function' ? fn : () => {}; }

export const DEFAULTS = {
  model: '',
  provider: '',
  baseUrl: '',
  apiKey: '',
  protocol: 'openai',
  // Fallback context window when neither config nor /v1/models provides one.
  maxContextTokens: 512000,
// Fallback output-token limit when neither config nor the model itself provides
  maxOutputTokens: 10000,
  reasoning: false,
  workspace: process.cwd(),
  allowExternal: false,
};

// Provider/model catalog upstream: the same source kimi-code uses. Fetched by
export const MODELS_DEV_URL = 'https://models.dev/api.json';
let catalogCache = null;
let catalogInFlight = null;

// ---- user affinity -------------------------------------------------------------------------
export const AFFINITY_LEVELS = ['eager', 'friendly', 'focused', 'calm', 'blunt'];
export const AFFINITY_ALIASES = { off: 'calm', low: 'focused', normal: 'friendly', high: 'eager' };

/** Sizes of the five levels, biggest first — the same order as AFFINITY_LEVELS. */
export const AFFINITY_RANK = { eager: 5, friendly: 4, focused: 3, calm: 2, blunt: 1 };

/** Validate a stored affinity value: a level, an old alias, or the default. */
export function resolveAffinity(raw) {
  const v = String(raw || '').toLowerCase().trim();
  if (AFFINITY_LEVELS.includes(v)) return v;
  if (AFFINITY_ALIASES[v]) return AFFINITY_ALIASES[v];
  return 'friendly';
}
const CATALOG_TTL_MS = 10 * 60 * 1000;
let catalogFetchedAt = 0;

// Fetch (and memoize) the models.dev catalog. Returns null on failure.
export async function fetchCatalog() {
  const now = Date.now();
  if (catalogCache && now - catalogFetchedAt < CATALOG_TTL_MS) return catalogCache;
  if (catalogInFlight) return catalogInFlight;
  catalogInFlight = (async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(MODELS_DEV_URL, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const json = await res.json();
      if (json && typeof json === 'object') {
        catalogCache = json;
        catalogFetchedAt = Date.now();
        return json;
      }
      return null;
    } catch { return null; }
    finally { catalogInFlight = null; }
  })();
  return catalogInFlight;
}

export function hncodeConfigFile() {
  return process.env.HNCODE_CONFIG || path.join(homeDir(), '.hncode', 'config.toml');
}

// ---- personal preferences (/personal) ----
export function personalPromptFile(scope, workspace) {
  if (scope === 'global') return path.join(homeDir(), '.hncode', 'PERSONAL.md');
  return path.join(workspace || process.cwd(), '.hncode', 'PERSONAL.md');
}

// ---- agent memory (/memory) --------------------------------------------------
export function memoryFile(scope, workspace) {
  if (scope === 'global') return path.join(homeDir(), '.hncode', 'MEMORY.md');
  return path.join(workspace || process.cwd(), '.hncode', 'MEMORY.md');
}

// Header for injected memory. Deliberately hedged ("notes, verify before relying")
// so a stale entry written several sessions ago cannot masquerade as fact.
export const MEMORY_PROMPT_HEADER =
  'AGENT MEMORY (notes you wrote in earlier sessions; treat as context, not as\n'
  + 'verified fact — re-check anything a current task depends on):';

export function readMemoryRaw(scope, workspace) {
  try { return fs.readFileSync(memoryFile(scope, workspace), 'utf8'); } catch { return ''; }
}

export function writeMemoryRaw(scope, workspace, text) {
  const file = memoryFile(scope, workspace);
  const value = String(text == null ? '' : text);
  if (!value.trim()) {
    try { fs.unlinkSync(file); } catch { /* already gone */ }
    return file;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeConfigFile(file, value.replace(/\s+$/, '') + '\n', 'utf8');
  return file;
}

/** Drop every note whose text contains `needle`, case-insensitively. */
export function removeMemory(scope, workspace, needle) {
  const text = String(needle == null ? '' : needle).trim().toLowerCase();
  if (!text) return { removed: 0, kept: 0 };
  const lines = readMemoryRaw(scope, workspace).split('\n');
  const keptLines = [];
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith('- ') && line.toLowerCase().includes(text)) { removed++; continue; }
    keptLines.push(line);
  }
  if (!removed) return { removed: 0, kept: 0 };
  const kept = keptLines.filter((l) => l.trim()).length;
  writeMemoryRaw(scope, workspace, keptLines.join('\n'));
  return { removed, kept };
}

// Append one note to a scope's memory, creating the file if needed. Appending
export function appendMemory(scope, workspace, note) {
  const text = String(note == null ? '' : note).trim();
  if (!text) return memoryFile(scope, workspace);
  const existing = readMemoryRaw(scope, workspace).trim();
  const stamp = new Date().toISOString().slice(0, 10);
  const line = `- ${text.replace(/\s+/g, ' ')}  _(${stamp})_`;
  const body = existing ? `${existing}\n${line}` : line;
  return writeMemoryRaw(scope, workspace, body);
}

export function readMemory(workspace) {
  const parts = [];
  for (const scope of ['global', 'project']) {
    const t = readMemoryRaw(scope, workspace).trim();
    if (t) parts.push(t);
  }
  if (!parts.length) return '';
  return MEMORY_PROMPT_HEADER + '\n' + parts.join('\n\n');
}


// Header placed before the injected preferences, so the model knows where the
// text came from and how much authority it has.
export const PERSONAL_PROMPT_HEADER =
  'USER PERSONAL PREFERENCES (persistent notes from the user; follow them unless\n'
  + 'the current request says otherwise):';

// Raw file content for one scope (no header): used by /personal's editor.
export function readPersonalPromptRaw(scope, workspace) {
  try { return fs.readFileSync(personalPromptFile(scope, workspace), 'utf8'); } catch { return ''; }
}

// Save one scope. Empty text REMOVES the file (so nothing is injected).
export function writePersonalPrompt(scope, workspace, text) {
  const file = personalPromptFile(scope, workspace);
  const value = String(text == null ? '' : text);
  if (!value.trim()) {
    try { fs.unlinkSync(file); } catch { /* already gone */ }
    return file;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeConfigFile(file, value.replace(/\s+$/, '') + '\n', 'utf8');
  return file;
}

export function readPersonalPrompt(workspace) {
  const parts = [];
  for (const scope of ['global', 'project']) {
    try {
      const t = fs.readFileSync(personalPromptFile(scope, workspace), 'utf8').trim();
      if (t) parts.push(t);
    } catch { /* no file for this scope: nothing to inject */ }
  }
  if (!parts.length) return '';
  return PERSONAL_PROMPT_HEADER + '\n' + parts.join('\n\n');
}

// ---- AGENTS.md --------------------------------------------------------------
const AGENTS_MAX_BYTES = 32 * 1024;
const AGENTS_FILENAMES = ['AGENTS.md', 'agents.md', 'AGENTS.override.md'];

export const AGENTS_PROMPT_HEADER =
  'PROJECT INSTRUCTIONS (AGENTS.md). The scope of each file is the directory it sits in,\n'
  + 'so a deeper file is more specific and takes precedence over a shallower one. They apply\n'
  + 'to every file you touch under that directory. The current request and the user\'s direct\n'
  + 'instructions still outrank anything here.'

// Every applicable AGENTS.md, outermost first. `dir` keeps the scope visible.
export function agentsFilesFor(cwd, workspaceRoot) {
  const start = path.resolve(cwd || process.cwd());
  const root = path.resolve(workspaceRoot || start);
  const dirs = [];
  let dir = start;
  for (;;) {
    dirs.push(dir);
    const parent = path.dirname(dir);
    // Stop at the filesystem root, or once we have walked past the workspace.
    if (parent === dir || dir === root) break;
    dir = parent;
  }
  dirs.reverse();                     // outermost first
  const found = [];
  for (const d of dirs) {
    for (const name of AGENTS_FILENAMES) {
      const p = path.join(d, name);
      try {
        if (!fs.statSync(p).isFile()) continue;
        found.push({ path: p, dir: d });
        break;                        // one instruction file per directory
      } catch { /* not present here */ }
    }
  }
  return found;
}

// The block injected into the system prompt, or '' when the project has none.
export function readAgentsMd(cwd, workspaceRoot) {
  const files = agentsFilesFor(cwd, workspaceRoot);
  if (!files.length) return '';
  const parts = [];
  for (const f of files) {
    try {
      let text = fs.readFileSync(f.path, 'utf8').trim();
      if (!text) continue;
      if (Buffer.byteLength(text, 'utf8') > AGENTS_MAX_BYTES) {
        text = Buffer.from(text, 'utf8').subarray(0, AGENTS_MAX_BYTES).toString('utf8') + '\n[truncated]';
      }
      parts.push(`--- ${f.path} ---\n${text}`);
    } catch { /* unreadable: skip rather than fail the turn */ }
  }
  if (!parts.length) return '';
  return AGENTS_PROMPT_HEADER + '\n\n' + parts.join('\n\n');
}

function loadBaseToml() {
  // Only hncode's own config file participates.
  const f = hncodeConfigFile();
  let base = {};
  try {
    if (fs.statSync(f).isFile()) base = parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`hncode: failed to parse ${f}: ${e.message}`);
  }
  return base;
}


// A TCP port from config.toml, or `fallback` when it is absent or nonsense. TOML
export function tomlPort(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 65535) return fallback;
  return Math.floor(n);
}

// A 0-1 ratio from config.toml / env. Accepts a number (0.85), a whole number
// (85 = 85%), or a percent string ("85%"). Anything outside (0,1) falls back.
export function clampRatio(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const s = String(value).trim();
  const pct = s.endsWith('%');
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return fallback;
  const v = pct ? n / 100 : (n > 1 ? n / 100 : n);
  return (v > 0 && v < 1) ? v : fallback;
}

// ---- the runtime's own language -------------------------------------------

/** The language the SYSTEM is set to, as `zh` or `en`. */
export function systemLanguage(locale) {
  let tag = locale;
  if (tag === undefined) {
    try { tag = new Intl.DateTimeFormat().resolvedOptions().locale; } catch { tag = ''; }
  }
  const norm = String(tag || '').trim().toLowerCase().replace('_', '-');
  return (norm === 'zh' || norm.startsWith('zh-')) ? 'zh' : 'en';
}

export function resolveConfig() {
  // THE KEY POOL DRAWN FROM A PROVIDER TABLE. `let` at the top because only one provider is active per
  // process; the pool travels on the cfg for a session to draw from (see pickApiKey in this module).
  let apiKeyPool = null;
  const root = loadBaseToml() || {};
// Merge plugin-provided defaults UNDER the user's config: an explicitly set
  for (const [k, v] of Object.entries(pluginConfigDefaults || {})) {
    if (!(k in root)) root[k] = v;
  }

  const providers = root.providers || {};
  const models = root.models || {};
  let model = process.env.HNCODE_MODEL || root.model || root.default_model || DEFAULTS.model;
// PATH-SCOPED MODEL OVERRIDE. A `[model_paths."D:\\repos\\x"]` table pins `model` (and optionally
  let modelPathOverride = null;
  if (!process.env.HNCODE_MODEL) {
    const overrides = root.model_paths && typeof root.model_paths === 'object' ? root.model_paths : {};
    const norm = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    const here = norm(process.cwd() || '');
    let bestPrefix = -1;
    for (const [prefix, o] of Object.entries(overrides)) {
      if (!o || typeof o !== 'object') continue;
      const p = norm(prefix);
      // A PREFIX MATCH ON PATH BOUNDARIES: `D:\repos\x` must not match `D:\repos\xyz`, so the next
      // character of the cwd after the prefix has to be a separator or the string's end.
      const matched = here === p || here.startsWith(p + '\\');
      if (matched && p.length > bestPrefix) { bestPrefix = p.length; modelPathOverride = o; }
    }
    if (modelPathOverride && modelPathOverride.model) model = String(modelPathOverride.model);
  }
  // No hard-coded provider: fall back to the first one the user configured.
  let providerName = process.env.HNCODE_PROVIDER || root.provider || Object.keys(providers)[0] || DEFAULTS.provider;
  // THE PATH OVERRIDE CAN PIN A PROVIDER TOO: a repo on another vendor's model entirely.
  if (!process.env.HNCODE_PROVIDER && modelPathOverride && modelPathOverride.provider) {
    providerName = String(modelPathOverride.provider);
  }
  // If no model was named but models exist, adopt the first one under the
  // active provider (so the status line always has a model to show).
  if (!model) {
    const first = Object.keys(models).find((k) => (models[k].provider || '') === providerName)
      || Object.keys(models)[0];
    if (first) model = first;
  }

  let baseUrl = process.env.HNCODE_BASE_URL || root.base_url || root.baseUrl || '';
  let apiKey = process.env.HNCODE_API_KEY || root.api_key || root.apiKey || '';
  let protocol = process.env.HNCODE_PROTOCOL || root.protocol || '';
  // The model actually sent to the API: the [models.*] entry's `model` field
  // when the key names a pool entry, otherwise the literal name.
  const modelEntry = models[model] || {};
  let innerModel = bareModelId(modelEntry.provider || providerName, model, modelEntry);
  
  // A [models.*] entry names its own provider; honour it.
  if (modelEntry.provider) providerName = modelEntry.provider;

  // Optional provider sub-tables: [providers.NAME] base_url / api_key / protocol.
  const prov = providers[providerName];
  if (prov) {
    // Provider sub-table supplements env/root; an explicit HNCODE_* env var
    // always wins, otherwise the provider table fills in the gaps it declares.
    baseUrl = process.env.HNCODE_BASE_URL || (prov.base_url || prov.baseUrl) || baseUrl;
// CREDENTIAL ROTATION. The provider table accepts `api_keys = ["a", "b"]` (a TOML array) as well as the
    const pool = Array.isArray(prov.api_keys) ? prov.api_keys.map(String).filter(Boolean) : [];
    apiKey = process.env.HNCODE_API_KEY || (prov.api_key || prov.apiKey) || apiKey;
    if (!process.env.HNCODE_API_KEY && pool.length > 1) apiKeyPool = pool;
    protocol = process.env.HNCODE_PROTOCOL || (prov.protocol) || protocol;
    innerModel = prov.model || innerModel;
  }
  protocol = protocol || DEFAULTS.protocol;

// The base URL is used EXACTLY as configured: we only append the API path.
const b = baseUrl.replace(/\/+$/, '');
// An empty base URL produces a relative endpoint like "/chat/completions",
  const versioned = protocol === 'anthropic' && !/\/v\d+$/.test(b) ? `${b}/v1` : b;
  const endpoint = !b ? '' : (protocol === 'anthropic' ? `${versioned}/messages`
    : protocol === 'responses' ? `${b}/responses`
    : `${b}/chat/completions`);

// Context window: an explicit env/root override wins, then the model's own
  const overrideContext = process.env.HNCODE_MAX_CONTEXT || root.max_context_size || root.max_context_tokens;
  const modelContext = Number(modelEntry.contextLength || modelEntry.context_length || modelEntry.context_window || modelEntry.max_context_size || 0);
  const maxContext = Number(overrideContext || modelContext || DEFAULTS.maxContextTokens);
// Output limit, resolved like the context window: an explicit override wins, then
  const modelMaxOutput = Number(
    modelEntry.maxOutputTokens
    || modelEntry.max_output_tokens   // models.dev `limit.output`, persisted on the entry
    || modelEntry.max_tokens
    || 0,
  );
  const maxOutput = Number(
    process.env.HNCODE_MAX_OUTPUT
    || root.max_output_size
    || (modelMaxOutput > 0 ? modelMaxOutput : DEFAULTS.maxOutputTokens),
  );
  // A NUMBER OR NOTHING: an unparseable value falls back to "not set", which means the provider decides.
  const numOrNull = (v, min, max) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(min, Math.min(max, n));
  };
  // `sampling` gates the whole group. A provider that rejects `temperature` outright: several refuse it for
  // reasoning models: needs a switch, not a magic value nobody can find.
  const samplingOn = process.env.HNCODE_SAMPLING
    ? !/^(0|false|no|off)$/i.test(process.env.HNCODE_SAMPLING)
    : root.sampling !== false;
  const temperature = samplingOn
    ? numOrNull(process.env.HNCODE_TEMPERATURE ?? root.temperature, 0, 2)
    : null;
  const topP = samplingOn
    ? numOrNull(process.env.HNCODE_TOP_P ?? root.top_p, 0, 1)
    : null;
  const presencePenalty = samplingOn
    ? numOrNull(process.env.HNCODE_PRESENCE_PENALTY ?? root.presence_penalty, -2, 2)
    : null;
// THE THINKING GRADE, read back from config.toml.
  const effortRaw = process.env.HNCODE_EFFORT != null ? String(process.env.HNCODE_EFFORT) : root.effort;
  const effort = effortRaw == null || String(effortRaw).toLowerCase() === 'off' ? '' : String(effortRaw);
// A GRADE IS A REASONING SETTING. `effort = "high"` in the file says the model should think, whether or not
  const reasoning = process.env.HNCODE_REASONING
    ? /^(1|true|yes)$/i.test(process.env.HNCODE_REASONING)
    : (!!root.reasoning || !!effort);
  const allowExternal = process.env.HNCODE_ALLOW_EXTERNAL === '1' || !!root.tool_allow_external_paths;

  return {
    model, provider: providerName, innerModel,
    baseUrl: b, endpoint, apiKey, protocol,
    // THE KEY POOL, for a session that rotates credentials. Absent when the provider declared one key
    // or an env var won: the field is only set when there is something to draw from.
    ...(apiKeyPool ? { apiKeyPool } : {}),
    maxContextTokens: maxContext, maxOutputTokens: maxOutput, reasoning, effort,
    // Sampling. `undefined`/null means "do not send it", which is what lets a provider apply its own
    // default: and what keeps a rejection from becoming a hard failure.
    temperature: temperature == null ? undefined : temperature,
    topP: topP == null ? undefined : topP,
    presencePenalty: presencePenalty == null ? undefined : presencePenalty,
    workspace: process.env.HNCODE_WORKSPACE || root.workspace || DEFAULTS.workspace,
    allowExternal,
// Standing permission rules (see permissions.js). `[permissions]` in config.toml:
    permissions: {
      allow: Array.isArray(root.permissions && root.permissions.allow) ? root.permissions.allow.map(String) : [],
      ask: Array.isArray(root.permissions && root.permissions.ask) ? root.permissions.ask.map(String) : [],
      deny: Array.isArray(root.permissions && root.permissions.deny) ? root.permissions.deny.map(String) : [],
    },
// A user-supplied system prompt (set via /set-system-prompt). Empty means
    systemPrompt: process.env.HNCODE_SYSTEM_PROMPT || root.system_prompt || '',
// The prompt knobs added alongside it, all editable from /settings › Prompt. Separate
    appendSystemPrompt: process.env.HNCODE_APPEND_SYSTEM_PROMPT || root.append_system_prompt || '',
    planInstructions: root.plan_instructions || '',
    focusInstructions: root.focus_instructions || '',
    swarmInstructions: root.swarm_instructions || '',
// ---- Web UI daemon -------------------------------------------------------
    webHost: process.env.HNCODE_WEB_HOST || root.web_host || '127.0.0.1',
    webPort: tomlPort(process.env.HNCODE_WEB_PORT || root.web_port, 8765),
    webToken: process.env.HNCODE_WEB_TOKEN || root.web_token || '',
// AFFINITY (/affinity): how much the agent volunteers beyond the task. A PERSONA, not an intensity: 
    affinity: resolveAffinity(root.affinity),
    lang: (() => {
      const explicit = String(process.env.HNCODE_LANG || root.lang || '').trim().toLowerCase().replace('_', '-');
      if (explicit === 'zh' || explicit.startsWith('zh-')) return 'zh';
      if (explicit === 'en' || explicit.startsWith('en-')) return 'en';
      return systemLanguage();
    })(),
// THINKING TAGS: whether the model is told to wrap its reasoning in
    thinkingTags: (() => {
      const raw = String(process.env.HNCODE_THINKING_TAGS || root.thinking_tags || 'auto').trim().toLowerCase();
      if (raw === 'on' || raw === 'true' || raw === 'yes' || raw === '1') return 'on';
      if (raw === 'off' || raw === 'false' || raw === 'no' || raw === '0') return 'off';
      return 'auto';
    })(),
    subagentModel: process.env.HNCODE_SUBAGENT_MODEL || root.subagent_model || '',
// SECONDARY MODEL (/secondary-model): the cheap model for side work: /btw,
    secondaryModel: process.env.HNCODE_SECONDARY_MODEL || root.secondary_model || '',
    // The advisor falls back to the CURRENT model when no secondary is set: the review
    // then runs on the model doing the work, which is free but reviews its own output.
    secondaryFallback: '',
    // JUDGE MODEL (/settings → Judge model): resolve its own provider and protocol so `effort = "auto"`
    // can classify a request without changing the session model. Empty means use the active model.
    judgeModel: process.env.HNCODE_JUDGE_MODEL || root.judge_model || '',
    judgeCfg: (() => {
      const selector = String(process.env.HNCODE_JUDGE_MODEL || root.judge_model || '').trim();
      if (!selector) return null;
      try {
        const current = {
          raw: { providers, models }, provider: providerName, model, innerModel, baseUrl: b, endpoint, apiKey, protocol,
          maxContextTokens: maxContext, maxOutputTokens: maxOutput, workspace: process.cwd(), allowExternal: false,
        };
        const resolved = resolveModelArg(current, selector);
        return { ...resolved, reasoning: false, effort: '', temperature: undefined, topP: undefined, presencePenalty: undefined, maxOutputTokens: 64, maxRetries: 1, promptCache: false };
      } catch (e) {
        console.error(`hncode: judge_model "${selector}" could not be resolved: ${e.message}`);
        return null;
      }
    })(),
// PREWALK (/prewalk): plan on the current model, then hand the implementation phase to a cheaper
    prewalk: root.prewalk === true || root.prewalk === 'true',
    prewalkInto: process.env.HNCODE_PREWALK_INTO || root.prewalk_into || '',
// AUTOLEARN: after a substantive turn, run one hidden capture turn so the model can save a
    autolearn: root.autolearn === true || root.autolearn === 'true',
    autolearnAutoContinue: root.autolearn_auto_continue === true || root.autolearn_auto_continue === 'true',
    autolearnMinToolCalls: Number(root.autolearn_min_tool_calls) > 0 ? Number(root.autolearn_min_tool_calls) : 5,
    advisorOn: root.advisor_on === true || root.advisor_on === 'true',
// FALLBACK CHAIN (`fallback_models`): the models to try when the primary hits a quota wall
    fallbackModels: Array.isArray(root.fallback_models)
      ? root.fallback_models.map((m) => String(m)).filter(Boolean)
      : [],
// OUTPUT STYLE (/output-style): the NAME of a style file under
    outputStyle: process.env.HNCODE_OUTPUT_STYLE || root.output_style || '',
    // FEATURE FLAGS (/experiments): a table of name -> boolean. Read by
    // experiments.js, which owns the registry and the defaults.
    experiments: (root.experiments && typeof root.experiments === 'object') ? root.experiments : {},
    // SCHEDULED PROMPTS (/schedule): cron-like entries that queue a prompt on a
    // running session. Stored as TOML inline tables under [schedule.<id>].
    schedule: (root.schedule && typeof root.schedule === 'object') ? root.schedule : {},
// Plugin directory (default: ~/.hncode/plugins). Loaded on every launch so
    pluginDir: (() => {
      const v = process.env.HNCODE_PLUGINS || root.plugins_dir;
      if (v === 'false' || v === false || v === '' || v === null || v === undefined) return v === 'false' || v === false || v === '' ? '' : path.join(homeDir(), '.hncode', 'plugins');
      return v;
    })(),
// AUTO-UPDATE (/auto-update): when true, hncode checks npm for a newer
    autoUpdate: process.env.HNCODE_AUTO_UPDATE
      ? /^(1|true|yes|on)$/i.test(process.env.HNCODE_AUTO_UPDATE)
      : (root.auto_update === true || root.auto_update === 'true'),
// AUTO-COMPACTION (/auto-compact): when true, the agent summarizes older
    autoCompact: process.env.HNCODE_AUTO_COMPACT
      ? /^(1|true|yes|on)$/i.test(process.env.HNCODE_AUTO_COMPACT)
      : !(root.auto_compact === false || root.auto_compact === 'false'),
// COMPACTION TUNING (config.toml):
    compactThreshold: clampRatio(
      process.env.HNCODE_COMPACT_THRESHOLD || root.compact_threshold, 0.85,
    ),
    compactKeepRatio: clampRatio(
      process.env.HNCODE_COMPACT_KEEP_RATIO || root.compact_keep_ratio, 0.2,
    ),
// TOOL-RESULT TRIMMING (config.toml), the cheaper cousin of compaction: old
    autoTrim: process.env.HNCODE_AUTO_TRIM
      ? /^(1|true|yes|on)$/i.test(process.env.HNCODE_AUTO_TRIM)
      : !(root.auto_trim === false || root.auto_trim === 'false'),
    trimThreshold: clampRatio(
      process.env.HNCODE_TRIM_THRESHOLD || root.trim_threshold, 0.5,
    ),
    trimKeepRatio: clampRatio(
      process.env.HNCODE_TRIM_KEEP_RATIO || root.trim_keep_ratio, 0.3,
    ),
// PROMPT CACHING IS ALWAYS ON. It only ever adds provider-recognised markers, and an
    promptCache: true,
    injectTime: process.env.HNCODE_INJECT_TIME
      ? /^(1|true|yes|on)$/i.test(process.env.HNCODE_INJECT_TIME)
      : (root.inject_time === false || root.inject_time === 'false' ? false : true),
// WHERE THIS MACHINE IS, and the language to answer in. Its own switch: the country is a stronger
    injectPlace: process.env.HNCODE_INJECT_PLACE
      ? /^(1|true|yes|on)$/i.test(process.env.HNCODE_INJECT_PLACE)
      : (root.inject_place === false || root.inject_place === 'false' ? false : true),
// WHICH SHELL THE BASH TOOL RUNS, on Windows only.
    shell: /^(pwsh|powershell|cmd|auto)$/.test(String(root.shell || '')) ? String(root.shell) : 'auto',
// REDUCED MOTION (/reduced-motion, config.toml or the environment). When on,
    reducedMotion: process.env.HNCODE_REDUCED_MOTION
      ? /^(1|true|yes|on)$/i.test(process.env.HNCODE_REDUCED_MOTION)
      : (root.reduced_motion === true || root.reduced_motion === 'true')
        ? true
        : narratorRunning(),
// SHIMMER EDGE (`shimmer_edge`): `cosine` gives the sweep a soft LEADING edge
    shimmerEdge: String(root.shimmer_edge || process.env.HNCODE_SHIMMER_EDGE || 'cosine').toLowerCase() === 'linear'
      ? 'linear' : 'cosine',
    // TITLE DISPLAY (`title_display`): the band at the top of the screen. On by default: a session's name is
    // how it is recognised in a list and on the window: so this is an opt-out for a terminal with very few rows.
    titleDisplay: !(root.title_display === false || root.title_display === 'false'),
    // AUTO TITLE (`auto_title`): whether the model names the session from its first message. Off means the name
    // is only ever what `/title` (or the title band) sets.
    autoTitle: !(root.auto_title === false || root.auto_title === 'false'),
// MAGIC KEYWORDS (`magic_keywords`): a standalone word in a message changes how that turn runs. ON by default
    magicKeywords: !(root.magic_keywords === false || root.magic_keywords === 'false'),
// DESKTOP NOTIFICATIONS (`turn_notify`): a toast when a turn finishes. ON by default: 
    turnNotify: !(root.turn_notify === false || root.turn_notify === 'false'),
// WEB SEARCH KEYS (`web_search_api_key`).
    webSearchApiKey: String(root.web_search_api_key || process.env.HNCODE_WEB_SEARCH_API_KEY || '').trim(),
    raw: root,
  };
}


export function saveConfig(overlay) {
  const dir = hncodeConfigFile();
  const entries = Object.entries(overlay || {});
  if (entries.length === 0) return dir;
  // Render the overlay to TOML lines, preserving key order.
  let out = '';
  for (const [k, v] of entries) out += toTomlLine(k, v) + '\n';
  fs.mkdirSync(path.dirname(dir), { recursive: true });

  // Check if file exists and has content
  try {
    if (fs.statSync(dir).isFile()) {
      const existing = fs.readFileSync(dir, 'utf8');
      if (existing.trim().length > 0) {
// Append to existing config instead of overwriting: but only for keys
        const keys = new Set(entries.map(([k]) => k));
        const lines = existing.split(/\r?\n/);
        const seen = new Set();       // top-level keys already in the file
        let inTable = false;
        for (const ln of lines) {
          if (/^\s*\[/.test(ln)) inTable = true;
          if (!inTable) {
            const km = /^\s*([A-Za-z0-9_]+)\s*=\s*/.exec(ln);
            if (km) seen.add(km[1]);
          }
        }
        // Nothing to add: every overlay key is already present top-level.
        let add = '';
        for (const [k, v] of entries) {
          if (!seen.has(k)) add += toTomlLine(k, v) + '\n';
        }
        if (add) {
          const sep = existing.endsWith('\n') ? '' : '\n';
          fs.writeFileSync(dir, existing + sep + '\n' + add.trimEnd() + '\n', 'utf8');
        }
        return dir;
      }
    }
  } catch {}

  // New file or empty file
  fs.writeFileSync(dir, out, 'utf8');
  return dir;
}

// Persist a top-level string key in config.toml, replacing any previous value.
/** Write config.toml atomically. */
function writeConfigFile(file, text) {
  const tmp = file + '.tmp' + process.pid;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    return file;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* never created */ }
    throw e;
  }
}

export function setConfigString(key, value) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const lines = text.split(/\r?\n/);
  const out = [];
  let skipping = false;          // inside a multi-line value we are dropping
  let replaced = false;
  const keyRe = new RegExp('^\\s*' + escapeRe(key) + '\\s*=');
  // Track the index of the first table header: new root-level keys must be
  // inserted BEFORE any [table] section, or TOML assigns them to the last table.
  let firstTableIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (skipping) {
      // A multi-line basic string ends at an unescaped """.
      if (/"""\s*$/.test(ln) || /'''\s*$/.test(ln)) skipping = false;
      continue;
    }
    // Detect a TOML table header line like [foo] or [foo.bar] at column 0.
    if (/^\[/.test(ln) && firstTableIdx < 0) firstTableIdx = out.length;
    if (keyRe.test(ln)) {
      // Drop this key's line, and its body if it opens a multi-line string.
      const rest = ln.slice(ln.indexOf('=') + 1).trim();
      const opensMultiline = /^"""|^'''/.test(rest) && !/^"""[\s\S]*"""\s*$/.test(rest);
      if (opensMultiline) skipping = true;
      if (!replaced && value !== '' && value != null) {
        out.push(...renderTomlString(key, String(value)).split('\n'));
        replaced = true;
      }
      continue;
    }
    out.push(ln);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  if (!replaced && value !== '' && value != null) {
    // Insert new root-level keys BEFORE the first [table] section so they are
    // parsed as root keys, not assigned to a table.
    const rendered = renderTomlString(key, String(value)).split('\n');
    if (firstTableIdx >= 0) {
      out.splice(firstTableIdx, 0, '', ...rendered);
    } else {
      out.push('');
      out.push(...rendered);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeConfigFile(file, out.join('\n') + (out.length ? '\n' : ''), 'utf8');
  return file;
  return file;
}

// The Web UI's access token, generated ONCE and persisted to config.toml.
export function ensureWebToken() {
  const fromEnv = (process.env.HNCODE_WEB_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  const cfg = resolveConfig();
  if (cfg.webToken) return cfg.webToken;
  // 32 random bytes, base64url: 43 chars, URL- and cookie-safe, ~256 bits.
  const token = crypto.randomBytes(32).toString('base64url');
  try { setConfigString('web_token', token); }
  catch { /* read-only config: the token lives for this run only */ }
  return token;
}

// Write a boolean root-level key as a TOML LITERAL (`key = true`), not a string.

// Write a boolean root-level key as a TOML LITERAL (`key = true`), not a string.
export function setConfigBool(key, value) {
  const file = setConfigString(key, String(!!value));
  let text = fs.readFileSync(file, 'utf8');
  const wanted = `${key} = ${value ? 'true' : 'false'}`;
  const re = new RegExp('^\\s*' + escapeRe(key) + '\\s*=\\s*.*$', 'm');
  if (re.test(text)) text = text.replace(re, wanted);
  else text = wanted + '\n' + text;
  writeConfigFile(file, text, 'utf8');
  return file;
}


// Render `key = <value>` as TOML. Uses a multi-line basic string when the value
function renderTomlString(key, value) {
  if (value.includes('\n')) {
    // Inside """…""" a backslash must be escaped; quotes are fine unless tripled.
    const body = value.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
    // `"""` then a newline (discarded by the parser), then the value, then the
    // closing delimiter on the same line as the value's last line.
    return [`${key} = """`, ...body.split('\n')].join('\n') + '"""';
  }
  return `${key} = "${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// Append (or replace) a [providers.<name>] table in config.toml without
// clobbering unrelated content. Used by /provider's "Add provider…" flow.
export function addProvider(name, { base_url, api_key, protocol, known, catalog } = {}) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const lines = text.split(/\r?\n/);
  if (!api_key) {
    const provRe = /^\s*\[providers\.\s*(?:"((?:[^"\\]|\\.)*)"|([^\]]+))\s*\]\s*$/;
    let inside = false;
    for (const ln of lines) {
      const m = provRe.exec(ln);
      if (m) {
        const found = String(m[1] !== undefined ? m[1] : m[2]).replace(/\\(.)/g, '$1');
        inside = found === name;
        continue;
      }
      if (/^\s*\[/.test(ln)) { inside = false; continue; }
      if (!inside) continue;
      const k = /^\s*(?:api_key|apiKey)\s*=\s*(.*)$/.exec(ln);
      if (!k) continue;
      const raw = k[1].trim();
      const q = /^"((?:[^"\\]|\\.)*)"$/.exec(raw);
      // A bare value is legal TOML too; only the quoted form needs unescaping.
      api_key = q ? q[1].replace(/\\(.)/g, '$1') : raw;
      break;
    }
  }
// Drop any existing [providers.<name>] block (and its key lines) so it is
  const unq = (s) => String(s).replace(/\\(.)/g, '$1');
  const provRe = /^\s*\[providers\.\s*(?:"((?:[^"\\]|\\.)*)"|([^\]]+))\s*\]\s*$/;
  const out = [];
  let skipping = false;
  for (const ln of lines) {
    const m = provRe.exec(ln);
    if (m) { skipping = unq(m[1] !== undefined ? m[1] : m[2]) === name; if (skipping) continue; }
    else if (/^\s*\[/.test(ln)) skipping = false;
    if (!skipping) out.push(ln);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  out.push('');
// Escape backslashes BEFORE quotes (the other order double-escapes), and quote
  const q = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  out.push(`[providers.${q(name)}]`);
  if (base_url) out.push(`base_url = ${q(base_url)}`);
  if (api_key) out.push(`api_key = ${q(api_key)}`);
  if (protocol) out.push(`protocol = ${q(protocol)}`);
// `known` records the SOURCE: true = added from the models.dev catalog, false =
  if (known !== undefined) out.push(`known = ${known ? 'true' : 'false'}`);
// `catalog` records WHICH models.dev entry this provider maps to, so a renamed
  if (catalog) out.push(`catalog = ${q(catalog)}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeConfigFile(file, out.join('\n') + '\n', 'utf8');
  return file;
}

// Remove a [providers.<name>] table (and its key lines) from config.toml, plus
export function removeProvider(name) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return file; }
  const lines = text.split(/\r?\n/);
  const out = [];
  let skipping = false;
// Table headers may be BARE (`[providers.p]`) or QUOTED (`[providers."p"]`): 
  const unq = (s) => String(s).replace(/\\(.)/g, '$1');
  const provRe = /^\s*\[providers\.\s*(?:"((?:[^"\\]|\\.)*)"|([^\]]+))\s*\]\s*$/;
  // A models key is `[models."provider/modelId"]`; match the provider prefix.
  const modelRe = /^\s*\[models\.\s*"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
  for (const ln of lines) {
    const pm = provRe.exec(ln);
    if (pm) {
      skipping = unq(pm[1] !== undefined ? pm[1] : pm[2]) === name;
      if (skipping) continue;
    }
    const mm = modelRe.exec(ln);
    if (mm) {
      // The model key starts with `<provider>/`; skip it if it is this provider's.
      const keyProvider = unq(mm[1]).split('/')[0];
      skipping = keyProvider === name;
      if (skipping) continue;
    } else if (/^\s*\[/.test(ln)) {
      skipping = false;
    }
    if (!skipping) out.push(ln);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  writeConfigFile(file, out.join('\n') + (out.length ? '\n' : ''), 'utf8');
  return file;
}

/** Remove one provider's stored API key, and nothing else. */
export function clearProviderKey(name) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return file; }
  const lines = text.split(/\r?\n/);
  const out = [];
  const unq = (v) => String(v).replace(/\\(.)/g, '$1');
  const provRe = /^\s*\[providers\.\s*(?:"((?:[^"\\]|\\.)*)"|([^\]]+))\s*\]\s*$/;
  let inside = false;
  let droppingKey = false;
  for (const ln of lines) {
    const pm = provRe.exec(ln);
    if (pm) {
      inside = unq(pm[1] !== undefined ? pm[1] : pm[2]) === name;
      droppingKey = false;
      out.push(ln);
      continue;
    }
    // Any other table header ends this provider's block.
    if (/^\s*\[/.test(ln)) { inside = false; droppingKey = false; out.push(ln); continue; }
    if (!inside) { out.push(ln); continue; }
    if (droppingKey) {
      // A multi-line value ends at its closing delimiter.
      if (/"""\s*$|'''\s*$/.test(ln)) droppingKey = false;
      continue;
    }
    const k = /^\s*(?:api_key|apiKey)\s*=\s*(.*)$/.exec(ln);
    if (k) {
      const rest = k[1].trim();
      const opensMultiline = /^"""|^'''/.test(rest) && !/^"""[\s\S]*"""\s*$/.test(rest);
      if (opensMultiline) droppingKey = true;
      continue;
    }
    out.push(ln);
  }
  writeConfigFile(file, out.join('\n'), 'utf8');
  return file;
}

// ---- models: fetch + per-provider pools ----
export function modelKey(provider, modelId) { return `${provider}/${modelId}`; }

// Append a model under a provider (used by the "add model" flow and by the
// auto-fetch after adding a provider). Idempotent per key.
export function addModel(provider, modelId, opts = {}) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch {}
  const key = modelKey(provider, modelId);
  if (new RegExp(`^\\s*\\[models\\."${escapeRe(key)}"\\]`, 'm').test(text)) return file; // already there
// EVERY interpolated string is escaped. These were written raw, so a model id
  const q = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const lines = [`[models.${q(key)}]`, `provider = ${q(provider)}`, `model = ${q(modelId)}`];
  if (opts.display_name) lines.push(`display_name = ${q(opts.display_name)}`);
  // Persist the context window discovered from /v1/models so resolveConfig can
  // size the context bar per model (not a global 128k).
  if (opts.contextLength) lines.push(`context_length = ${Number(opts.contextLength)}`);
  if (opts.maxTokens) lines.push(`max_tokens = ${Number(opts.maxTokens)}`);
// Per-model output limit (from models.dev `limit.output`, or a provider's
  if (opts.maxOutputTokens) lines.push(`max_output_tokens = ${Number(opts.maxOutputTokens)}`);
  if (opts.reasoning !== undefined && opts.reasoning !== null) lines.push(`reasoning = ${opts.reasoning ? 'true' : 'false'}`);
  // Thinking levels, from models.dev `reasoning_options` (or a user's own list).
  if (Array.isArray(opts.efforts) && opts.efforts.length) {
    lines.push(`efforts = [ ${opts.efforts.map((e) => `"${String(e).replace(/"/g, '\\"')}"`).join(', ')} ]`);
  }
  lines.push(...costLines(opts.cost));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, '\n' + lines.join('\n') + '\n', 'utf8');
  return file;
}

// ---- pricing ----------------------------------------------------------------
const COST_KEYS = {
  input: 'cost_input',
  output: 'cost_output',
  cacheRead: 'cost_cache_read',
  cacheWrite: 'cost_cache_write',
};

/** `{ input, output, cacheRead, cacheWrite }` USD-per-1M -> TOML lines. */
function costLines(cost) {
  if (!cost || typeof cost !== 'object') return [];
  const out = [];
  for (const [field, key] of Object.entries(COST_KEYS)) {
    const n = Number(cost[field]);
    if (Number.isFinite(n) && n > 0) out.push(`${key} = ${n}`);
  }
  return out;
}

/** Convert a models.dev catalog `cost` object into our shape, USD per 1M tokens. */
export function costFromCatalog(cost) {
  if (!cost || typeof cost !== 'object') return undefined;
  const pick = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : undefined; };
  const out = {
    input: pick(cost.input),
    output: pick(cost.output ?? cost.reasoning),
    cacheRead: pick(cost.cache_read ?? cost.cacheRead),
    cacheWrite: pick(cost.cache_write ?? cost.cacheWrite),
  };
  return Object.values(out).some((v) => v !== undefined) ? out : undefined;
}

/** A stored model entry's pricing, or null when the model has none. */
export function modelCost(cfg, modelKeyName) {
  const models = (cfg && cfg.raw && cfg.raw.models) || {};
  const key = modelKeyName || (cfg && cfg.model);
  const entry = models[key] || {};
// `>= 0`, like costFromCatalog: a model the user priced at ZERO is priced, and must
  const pick = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : undefined; };
  const stored = {
    input: pick(entry.cost_input ?? entry.costInput),
    output: pick(entry.cost_output ?? entry.costOutput),
    cacheRead: pick(entry.cost_cache_read ?? entry.costCacheRead),
    cacheWrite: pick(entry.cost_cache_write ?? entry.costCacheWrite),
  };
  if (Object.values(stored).some((v) => v !== undefined)) return stored;
  return catalogCostFor(cfg, entry, key);
}

// ---- catalog price lookup ----------------------------------------------------
function catalogCostFor(cfg, entry, key) {
  if (!catalogCache) return null;
  const providerName = entry.provider || String(key || '').split('/')[0];
  const prov = ((cfg && cfg.raw && cfg.raw.providers) || {})[providerName] || {};
// `catalog` records which models.dev entry a renamed provider maps to, so a gateway
  const catalogId = prov.catalog || providerName;
  const modelId = entry.model || String(key || '').split('/').slice(1).join('/');
  const bucket = catalogCache[catalogId];
  if (!bucket || !bucket.models) return null;
  const hit = bucket.models[modelId] || bucket.models[String(modelId).split('/').pop()];
  if (!hit) return null;
  return costFromCatalog(hit.cost) || null;
}


/** USD spent for a token total, given pricing. `usage` is the normalised */
export function usageCost(usage, cost) {
  if (!usage || !cost) return null;
  const per = (tokens, price) => (Number(tokens) || 0) / 1e6 * (Number(price) || 0);
  const cached = Number(usage.cached) || 0;
  const input = Number(usage.input) || 0;
  // Cache READS are a subset of the reported input; bill the difference at the
  // plain input rate. Without this the input side was billed twice.
  const freshInput = Math.max(0, input - cached);
  let total = per(freshInput, cost.input) + per(Number(usage.output) || 0, cost.output);
  if (cached) total += per(cached, cost.cacheRead !== undefined ? cost.cacheRead : cost.input);
  if (usage.cacheWrite) total += per(usage.cacheWrite, cost.cacheWrite !== undefined ? cost.cacheWrite : cost.input);
  return total;
}


// Replace (or create) a single `[models."<key>"]` block. Unlike addModel, which is
export function upsertModel(provider, modelId, opts = {}) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const key = modelKey(provider, modelId);

// WHAT THE ENTRY ALREADY SAYS, read before it is replaced.
  let previous = {};
  try {
    const doc = parse(text);
    const e = doc && doc.models && doc.models[key];
    if (e && typeof e === 'object') previous = e;
  } catch { /* unreadable file: nothing to preserve */ }

  const unq = (s) => String(s).replace(/\\(.)/g, '$1');
  const modelRe = /^\s*\[models\.\s*"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
  const lines = text.split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const ln of lines) {
    const mm = modelRe.exec(ln);
    if (mm) { skipping = unq(mm[1]) === key; if (skipping) continue; }
    else if (/^\s*\[/.test(ln)) skipping = false;
    if (!skipping) out.push(ln);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  out.push('');
  const q = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  out.push(`[models.${q(key)}]`);
  out.push(`provider = ${q(provider)}`);
  out.push(`model = ${q(modelId)}`);

  const display = opts.display_name || previous.display_name || previous.displayName || "";
  if (display) out.push(`display_name = ${q(display)}`);
  const ctx = opts.contextLength || previous.context_length || previous.contextLength;
  if (ctx) out.push(`context_length = ${Number(ctx)}`);
  const maxTok = opts.maxTokens || previous.max_tokens || previous.maxTokens;
  if (maxTok) out.push(`max_tokens = ${Number(maxTok)}`);
  const maxOut = opts.maxOutputTokens || previous.max_output_tokens || previous.maxOutputTokens;
  if (maxOut) out.push(`max_output_tokens = ${Number(maxOut)}`);

  // CARRIED OVER unless the caller says otherwise: these describe the MODEL, not the edit.
  const reasoning = opts.reasoning !== undefined ? opts.reasoning : previous.reasoning;
  if (reasoning !== undefined && reasoning !== null) {
    out.push(`reasoning = ${reasoning ? 'true' : 'false'}`);
  }
  const efforts = Array.isArray(opts.efforts) ? opts.efforts
    : (Array.isArray(previous.efforts) ? previous.efforts : null);
  if (efforts && efforts.length) {
    const list = efforts.map((e) => q(e)).join(', ');
    out.push(`efforts = [ ${list} ]`);
  }

  // Pricing: the caller's value wins, else what the entry already had.
  const cost = opts.cost || (previous.cost_input !== undefined ? {
    input: previous.cost_input, output: previous.cost_output,
    cacheRead: previous.cost_cache_read, cacheWrite: previous.cost_cache_write,
  } : undefined);
  out.push(...costLines(cost));

  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeConfigFile(file, out.join('\n') + '\n', 'utf8');
  return file;
}

// Replace EVERY `[models."<provider>/*"]` block with the given list, persisting a
/** Fill one provider's model table, using the CATALOG as the source of truth. */
export async function importProviderModels(provider, { baseUrl, apiKey, protocol, catalogModels } = {}) {
  if (!apiKey) {
    try {
      const providers = (resolveConfig().raw || {}).providers || {};
      const own = providers[provider] || {};
      apiKey = own.api_key || own.apiKey || '';
    } catch { /* no config to read: the request is anonymous either way */ }
  }
  const cat = catalogModels && typeof catalogModels === 'object' ? catalogModels : {};
  let live = [];
  try {
    live = await fetchModels({ baseUrl, apiKey: apiKey || '', protocol: protocol || 'openai' });
  } catch { live = []; }
  // One row per model, with the catalog's metadata layered under whatever the endpoint
  // itself reported.
  const enrich = (id, base = {}) => {
    const c = cat[id] || {};
    const lim = c.limit || {};
    return {
      id,
      display_name: base.display || c.name || id,
      contextLength: base.contextLength || lim.context || undefined,
      maxOutputTokens: base.maxOutputTokens || lim.output || undefined,
      reasoning: base.reasoning !== undefined ? base.reasoning : c.reasoning,
      reasoningOptions: base.reasoningOptions || c.reasoning_options,
      cost: base.cost || c.cost,
    };
  };
  const merged = live.length
    ? live.map((m) => enrich(m.id, m))
    : Object.entries(cat).map(([id, m]) => enrich(id, { id, display: (m && m.name) || id }));
// Thinking levels come ONLY from the catalog's reasoning_options. `effortsFromReasoning`
  const entries = [];
  for (const m of merged) {
    entries.push({
      id: m.id,
      display_name: m.display_name,
      contextLength: m.contextLength,
      maxOutputTokens: m.maxOutputTokens,
      reasoning: m.reasoning === true,
      efforts: m.efforts || effortsFromReasoning(m.reasoningOptions) || [],
      cost: costFromCatalog(m.cost),
    });
  }
// REPLACED, not appended. `addModel` skips an id that is already present, which made a
  if (!entries.length) {
    return { count: 0, fromCatalog: '', empty: true };
  }
  try {
    replaceProviderModels(provider, entries);
    return { count: entries.length, fromCatalog: live.length ? 'merged' : 'catalog' };
  } catch (e) {
    return { count: 0, error: (e && e.message) || String(e) };
  }
}

export function replaceProviderModels(provider, entries) {
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const unq = (s) => String(s).replace(/\\(.)/g, '$1');
  const modelRe = /^\s*\[models\.\s*"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
  const lines = text.split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const ln of lines) {
    const mm = modelRe.exec(ln);
    if (mm) { skipping = unq(mm[1]).split('/')[0] === provider; if (skipping) continue; }
    else if (/^\s*\[/.test(ln)) skipping = false;
    if (!skipping) out.push(ln);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  const q = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  for (const e of (entries || [])) {
    const id = String(e.id || '').trim();
    if (!id) continue;
    out.push('');
    out.push(`[models.${q(modelKey(provider, id))}]`);
    out.push(`provider = ${q(provider)}`);
    out.push(`model = ${q(id)}`);
    if (e.display_name) out.push(`display_name = ${q(e.display_name)}`);
    if (e.contextLength) out.push(`context_length = ${Number(e.contextLength)}`);
    if (e.maxTokens) out.push(`max_tokens = ${Number(e.maxTokens)}`);
    if (e.maxOutputTokens) out.push(`max_output_tokens = ${Number(e.maxOutputTokens)}`);
    if (e.reasoning !== undefined && e.reasoning !== null) out.push(`reasoning = ${e.reasoning ? 'true' : 'false'}`);
    if (Array.isArray(e.efforts) && e.efforts.length) {
      out.push(`efforts = [ ${e.efforts.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(', ')} ]`);
    }
    out.push(...costLines(e.cost));
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeConfigFile(file, out.join('\n') + (out.length ? '\n' : ''), 'utf8');
  return file;
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }



// Fetch the model list from a provider's API. The base URL is used as given and
export async function fetchModels({ baseUrl, apiKey, protocol, throwOnError = false }) {
  const b = String(baseUrl || '').replace(/\/+$/, '');
  if (!b) {
// `throwOnError` makes a failure LOUD instead of an empty list. The model
    if (throwOnError) throw new Error('no base URL');
    return [];
  }
// ANTHROPIC LISTS ITS MODELS UNDER /v1, like everything else it serves.
  const versioned = protocol === 'anthropic' && !/\/v\d+$/.test(b) ? `${b}/v1` : b;
  const url = `${versioned}/models`;
  const headers = { 'content-type': 'application/json' };
  if (protocol === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (apiKey) {
    headers['authorization'] = `Bearer ${apiKey}`;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok) {
      if (throwOnError) throw new Error(`${res.status} ${res.statusText || ''}`.trim());
      return [];
    }
    const json = await res.json();
    // OpenAI: { data: [{ id }] }  |  Anthropic: { data: [{ id, display_name }] }
    const arr = Array.isArray(json.data) ? json.data : (Array.isArray(json.models) ? json.models : []);
    return arr.map((m) => ({
      id: String(m.id || m.name || ''),
      display: m.display_name || m.displayName || '',
      // Capability hints (servers vary in what they expose).
      contextLength: m.context_length || m.contextLength || m.context_window || undefined,
      maxTokens: m.max_tokens || undefined,          // NEW: per-model token limit from /v1/models
      maxOutputTokens: m.max_output_tokens || m.maxOutputTokens || undefined,
      ownedBy: m.owned_by || undefined,
      // Reasoning support flags, when the server declares them.
      reasoning: m.reasoning === true || m.supports_reasoning === true
        || Array.isArray(m.reasoning_efforts) || Array.isArray(m.supported_efforts)
        || undefined,
      efforts: m.reasoning_efforts || m.supported_efforts || undefined,
    })).filter((m) => m.id);
  } catch (e) {
    if (throwOnError) throw e;
    return [];
  } finally { clearTimeout(timer); }
}

/** Turn models.dev `reasoning_options` into a level list, or null when there is */
export function effortsFromReasoning(reasoningOptions) {
  const opts = Array.isArray(reasoningOptions) ? reasoningOptions : [];
  let graded = null;
  let toggle = false;
// Read every entry before deciding. DeepSeek is what made this necessary: its
  for (const o of opts) {
    if (!o || typeof o !== 'object') continue;
    if (!graded && o.type === 'effort' && Array.isArray(o.values) && o.values.length) {
      const vals = o.values.map((v) => (String(v).toLowerCase() === 'none' ? 'off' : String(v).toLowerCase()));
      // De-dup and make sure 'off' is first when present.
      const uniq = [...new Set(vals)];
      uniq.sort((a, b) => (a === 'off' ? -1 : b === 'off' ? 1 : 0));
      graded = uniq;
    }
    if (o.type === 'budget_tokens' || o.type === 'toggle') toggle = true;
  }
  if (graded) {
    // A `toggle` beside the grades means thinking can also be switched off, which
    // the effort list does not always spell out itself.
    return toggle && !graded.includes('off') ? ['off', ...graded] : graded;
  }
  return toggle ? ['off', 'on'] : null;
}

// ---- thinking effort capability ----
export function effortOptions(cfg, modelKeyName) {
  const models = (cfg.raw && cfg.raw.models) || {};
  const entry = models[modelKeyName || cfg.model] || {};
// 1. A user-declared list wins outright (config.toml `efforts = [..]`), so a
  const declared = Array.isArray(entry.efforts) ? entry.efforts.filter(Boolean).slice() : [];
  const alwaysOn = entry.always_thinking === true || entry.alwaysThinking === true;
  if (declared.length) {
    // Prepend 'off' unless the list already has it or thinking cannot be turned off.
    const base = alwaysOn || declared[0] === 'off' ? declared : ['off', ...declared];
    return withAuto(base, cfg, modelKeyName);
  }
  // 2. An explicit `reasoning = false` / `thinking = false` means no control.
  if (entry.reasoning === false || entry.thinking === false) return [];
  if (alwaysOn) return ['on'];
// 3. No declared levels. `reasoning = true` (supported) AND a missing field
  return withAuto(['off', 'on'], cfg, modelKeyName);
}

/** Put `auto` right after `off` — the position it occupies in omp's ladder. */
function withAuto(list, cfg, modelKeyName) {
  if (list.includes('auto')) return list;
  if (!autoEffortGrades(cfg, modelKeyName).length) return list;
  const at = list.indexOf('off');
  if (at < 0) return ['auto', ...list];
  return [...list.slice(0, at + 1), 'auto', ...list.slice(at + 1)];
}

// THE GRADES A MODEL DECLARES, without the `auto` bookkeeping.
function declaredGrades(cfg, modelKeyName) {
  const models = (cfg.raw && cfg.raw.models) || {};
  const entry = models[modelKeyName || cfg.model] || {};
  const declared = Array.isArray(entry.efforts) ? entry.efforts.filter(Boolean).slice() : [];
  const alwaysOn = entry.always_thinking === true || entry.alwaysThinking === true;
  if (declared.length) return alwaysOn || declared[0] === 'off' ? declared : ['off', ...declared];
  if (entry.reasoning === false || entry.thinking === false) return [];
  if (alwaysOn) return ['on'];
  return ['off', 'on'];
}

// THE `auto` GRADE, RIGHT AFTER `off`.
const AUTO_EFFORT_LOW = 'low';
const AUTO_EFFORT_MEDIUM = 'medium';
const AUTO_EFFORT_HIGH = 'high';
// A prompt longer than this is not a one-liner: something has to be worked out.
const AUTO_LONG_PROMPT = 400;
// A prompt longer than this is a real task; the tail of the ladder is warranted.
const AUTO_HARD_PROMPT = 1500;
// The words that mark an open-ended task. Matched case-insensitively against the prompt.
const AUTO_HARD_WORDS = [
  'refactor', 'rewrite', 'redesign', 'architect', 'optimize', 'optimise', 'debug',
  'investigate', 'diagnose', 'why', 'explain', 'design', 'migrate', 'port',
  '重构', '重写', '设计', '排查', '诊断', '优化', '迁移', '为什么', '原理', '分析', '调研',
];
const AUTO_EASY_WORDS = [
  'typo', 'rename', 'fix', 'show', 'print', 'list', 'read', 'find', 'grep',
  '改个名', '打印', '列出', '查看', '读取', '查找',
];

/** The grade `auto` resolves to for this prompt. */
export function autoEffort(promptText, opts = {}) {
  const text = String(promptText || '');
  const n = text.trim().length;
  const lower = text.toLowerCase();
  const has = (words) => words.some((w) => lower.includes(w.toLowerCase()));
  const grades = Array.isArray(opts.grades) ? opts.grades : [];
  // The ladder the model offers, cheapest first. `auto` can only pick from it.
  const pick = (want) => {
    if (!grades.length) return '';
    if (grades.includes(want)) return want;
// The model does not have that grade: take the nearest one it does have, and
    const order = ['low', 'medium', 'high'];
    const at = order.indexOf(want);
    for (let i = at - 1; i >= 0; i--) if (grades.includes(order[i])) return order[i];
    for (let i = at + 1; i < order.length; i++) if (grades.includes(order[i])) return order[i];
    return grades[0];
  };
  if (!n) return pick('low');
  // AN EASY MARKER WINS. "fix the typo" is simple however many words it carries.
  if (has(AUTO_EASY_WORDS)) return pick('low');
  // A HARD MARKER WINS OVER THE LENGTH. The word says what the task is; the length only
  // says how much was typed. "why?" is four characters and a real question.
  if (has(AUTO_HARD_WORDS)) return pick('high');
  if (n >= AUTO_HARD_PROMPT) return pick('high');
  if (n >= AUTO_LONG_PROMPT) return pick('medium');
  // A short prompt with no marker is an ordinary question.
  return pick('medium');
}

/** The grades the `auto` ladder may resolve to, for a model that declares them. */
export function autoEffortGrades(cfg, modelKeyName) {
  const allowed = new Set(['low', 'medium', 'high']);
  const grades = declaredGrades(cfg, modelKeyName).filter((o) => allowed.has(o));
  // A model that declares no grades at all cannot take one: `auto` then means "no
  // grade", which is what the plain `on` toggle already does.
  return grades.length ? grades : [];
}

// Token budget for a NAMED grade, on a protocol that wants a number rather than a word.
const EFFORT_BUDGETS = { low: 2000, medium: 8000, high: 16000, max: 32000 };

// Map a chosen effort to the wire value for the active protocol.
export function effortWire(cfg, effort) {
  if (!effort || effort === 'off') return null;
  const named = Object.prototype.hasOwnProperty.call(EFFORT_BUDGETS, effort);

  if (cfg.protocol === 'anthropic') {
// A BUDGET IS REQUIRED whenever thinking is enabled on this protocol, the plain "on"
    return named
      ? { thinking: { type: 'enabled', budget_tokens: EFFORT_BUDGETS[effort] } }
      : { thinking: { type: 'enabled', budget_tokens: EFFORT_BUDGETS.medium } };
  }

// Responses API and the OpenAI-compatible shape both take a GRADE word, and neither has
  if (!named) return {};
  if (cfg.protocol === 'responses') return { reasoning: { effort } };
  return { reasoning_effort: effort };
}


function toTomlLine(k, v) {
  if (typeof v === 'string') return `${k} = "${v.replace(/"/g, '\\"')}"`;
  if (typeof v === 'boolean') return `${k} = ${v}`;
  if (typeof v === 'number') return `${k} = ${v}`;
  if (Array.isArray(v)) return `${k} = [ ${v.map((x) => `"${x}"`).join(', ')} ]`;
  return `${k} = "${v}"`;
}

// The bare model id sent to the API. The config KEY is authoritative: it is
export function bareModelId(provider, key, entry) {
  const e = entry || {};
  const providerName = e.provider || provider || '';
  const k = String(key || '');
// The API wants the model id on its own (it may carry a sub-prefix like
  if (providerName && k.startsWith(providerName + '/')) return k.slice(providerName.length + 1);
  // When the key has no provider prefix, an explicit `model` field wins;
  // otherwise the key itself is the id.
  const fromField = typeof e.model === 'string' ? e.model : '';
  return fromField || k;
}

// Human-friendly model label for the status line.
export function modelLabel(cfg) {
  const models = (cfg.raw && cfg.raw.models) || {};
  const entry = models[cfg.model] || {};
  if (entry.display_name) return entry.display_name;
  return bareModelId(cfg.provider, cfg.model, entry) || cfg.innerModel || cfg.model || '';
}

// Remember the model the user last switched to, so a new hncode session starts
// on it. Stored as a top-level `model = "..."` in config.toml.
export function rememberModel(model) {
  if (!model) return;
  const file = hncodeConfigFile();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch {}
  const lines = text.split(/\r?\n/);
  const out = [];
  let replaced = false;
  let seenTableHeader = false;
  for (const ln of lines) {
    const isModelLine = /^\s*model\s*=/.test(ln);
// A top-level `model = ".."` line lives before any `[table]` header.
    if (isModelLine && !seenTableHeader && !replaced) {
// SAME ESCAPING AS `q()` ELSEWHERE IN THIS FILE. This escaped only quotes, so a model id
      out.push(`model = "${String(model).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
      replaced = true;
      continue;
    }
    out.push(ln);
    if (/^\s*\[/.test(ln)) seenTableHeader = true;
  }
  if (!replaced) {
    // No top-level model line: insert it before the first table header.
    let at = out.findIndex((l) => /^\s*\[/.test(l));
    if (at < 0) at = out.length;
    out.splice(at, 0, `model = "${String(model).replace(/"/g, '\\"')}"`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const joined = out.join('\n').replace(/^\n+/, '');
  writeConfigFile(file, joined + (joined.endsWith('\n') ? '' : '\n'), 'utf8');
  return file;
}

// Non-secret snapshot for /settings display.
export function effectiveSnapshot(cfg) {
  return {
    model: cfg.model,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    protocol: cfg.protocol,
    endpoint: cfg.endpoint,
    apiKeySet: !!cfg.apiKey,
    reasoning: cfg.reasoning,
    maxContextTokens: cfg.maxContextTokens,
    maxOutputTokens: cfg.maxOutputTokens,
    workspace: cfg.workspace,
    allowExternal: cfg.allowExternal,
  };
}

// Re-resolve a provider's base URL / protocol / API key when the user switches
function contextForModel(cfg, modelName) {
  const root = (cfg && cfg.raw) || {};
  const models = (root.models) || {};
  const overrideContext = process.env.HNCODE_MAX_CONTEXT || root.max_context_size || root.max_context_tokens;
  const entry = models[modelName] || {};
  const modelContext = Number(entry.contextLength || entry.context_length || entry.context_window || entry.max_context_size || 0);
  return Number(overrideContext || modelContext || DEFAULTS.maxContextTokens);
}

export function resolveProvider(cfg, providerName, innerModel) {
  const pr = (cfg.raw && cfg.raw.providers) || {};
  const prov = pr[providerName] || {};
  const baseUrl = (prov.base_url || prov.baseUrl || '') || cfg.baseUrl;
  const apiKey = (prov.api_key || prov.apiKey || '') || cfg.apiKey;
  const protocol = (prov.protocol) || cfg.protocol;
  const inner = prov.model || (innerModel != null ? innerModel : cfg.innerModel);
  const b = String(baseUrl || '').replace(/\/+$/, '');
  const endpoint = !b ? '' : (protocol === 'anthropic' ? `${b}/messages`
    : protocol === 'responses' ? `${b}/responses`
    : `${b}/chat/completions`);
  // Provider switch may move the active model too; refresh the context window
  // so the gauge reflects the newly active model, not the old one.
  const maxContextTokens = contextForModel(cfg, cfg.model);
  return { ...cfg, provider: providerName, innerModel: inner, baseUrl: b, endpoint, apiKey, protocol, maxContextTokens };
}

// Switch model, optionally moving to a provider declared via [models.NAME].
export function resolveModelArg(cfg, modelName) {
  if (!modelName) return cfg;
  const models = (cfg.raw && cfg.raw.models) || {};
  const entry = models[modelName] || {};
  const provider = entry.provider || cfg.provider;
  const inner = bareModelId(provider, modelName, entry);
  // Refresh the context window for the newly selected model.
  const maxContextTokens = contextForModel(cfg, modelName);
  return { ...resolveProvider(cfg, provider, inner), model: modelName, maxContextTokens };
}

/** Draw ONE key from a provider's key pool, by session id. */
export function pickApiKey(cfg, sessionId) {
  const pool = cfg && Array.isArray(cfg.apiKeyPool) ? cfg.apiKeyPool : null;
  if (!pool || !pool.length) return (cfg && cfg.apiKey) || '';
  const id = String(sessionId || '');
  let sum = 0;
  for (let i = 0; i < id.length; i++) sum = (sum + id.charCodeAt(i)) >>> 0;
  return pool[sum % pool.length];
}

export default { resolveConfig, saveConfig, effectiveSnapshot, resolveProvider, resolveModelArg, pickApiKey, addProvider, removeProvider, addModel, upsertModel, replaceProviderModels, fetchModels, fetchCatalog, modelKey, modelLabel, bareModelId, rememberModel, hncodeConfigFile, effortsFromReasoning, effortOptions, costFromCatalog, modelCost, usageCost };