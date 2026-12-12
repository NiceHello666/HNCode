// THE PARSER IS THE CLI's OWN. `toml.cjs` was a hand copy that never received the fix for the
// triple-quote lookahead, so `model = ""` followed by a [table] made the whole config unreadable
// here while the CLI read it fine — settings wrote what the terminal could not load.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let cliToml = null;

/**
 * Hand the CLI's TOML parser to this module.
 *
 * The window runs Electron 22, whose Node is 16 — `require()` of an ES module does not exist
 * there, and a hand-written copy of the parser is what drifted from the CLI in the first place.
 * So the one module is loaded once at startup with `import()` and injected here; every helper
 * below stays synchronous.
 *
 * Throws when called before the preload: silently parsing an empty document is how the model
 * list went missing while every caller looked fine.
 */
function setTomlModule(mod) {
  if (!mod || typeof mod.parse !== "function") throw new Error("toml module has no parse()");
  cliToml = mod;
}

function tomlMod() {
  if (!cliToml) throw new Error("toml module not preloaded (see setTomlModule)");
  return cliToml;
}

/** Swallow only "the file is not there"; rethrow everything else. */
function readConfigDocCatch(e) {
  const code = e && e.code;
  // ENOENT/EACCES: no config, or one this process cannot read — an empty document is the right
  // answer and the caller decides what to do about it.
  if (code === 'ENOENT' || code === 'EACCES' || code === 'EISDIR') return;
  if (e && /toml module not preloaded/.test(String(e.message))) throw e;
  // A syntax error in a hand-edited config is also not fatal here: the CLI reports it, and
  // settings still needs to open so the file can be fixed.
}

function parseToml(text) {
  return tomlMod().parse(String(text || "")) || {};
}

// Models come from the SAME config the CLI reads, not a GUI-local copy. The main process
// has Node, so it can parse hncode's config.toml directly; a second, GUI-invented model list
// is how the two ends up disagreeing about what can actually be run.
function readModels() {
  const cfgPath = process.env.HNCODE_CONFIG || path.join(process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode'), 'config.toml');
  let doc = {};
  // A MISSING FILE IS AN EMPTY CONFIG; A MISSING PARSER IS NOT. `readConfigDoc` rethrows
  // anything that is not the file, so a broken preload cannot masquerade as 'no settings'.
  try { doc = parseToml(fs.readFileSync(cfgPath, 'utf8')) || {}; } catch (e) { readConfigDocCatch(e); }

  const providers = doc.providers || {};
  const models = doc.models || {};
  const current = doc.model || '';
  const out = [];
  const seen = new Set();

  for (const [key, entry] of Object.entries(models)) {
    const e = entry && typeof entry === 'object' ? entry : {};
    const efforts = Array.isArray(e.efforts) ? e.efforts.filter(Boolean).slice() : [];
    const alwaysOn = e.always_thinking === true || e.alwaysThinking === true;
    let levels = [];
    if (efforts.length) {
      levels = alwaysOn || efforts[0] === 'off' ? efforts : ['off', ...efforts];
    } else if (e.reasoning !== false && e.thinking !== false) {
      levels = alwaysOn ? ['on'] : ['off', 'on'];
    }
    seen.add(key);
    out.push({ id: key, label: key, effortLevels: levels, provider: e.provider || key.split('/')[0] });
  }

  if (current && !seen.has(current)) {
    seen.add(current);
    out.unshift({ id: current, label: current, effortLevels: ['off', 'on'], provider: current.split('/')[0] });
  }

  for (const [name, p] of Object.entries(providers)) {
    const mn = p && typeof p === 'object' ? (p.model || p.default_model) : '';
    if (mn && !seen.has(mn)) {
      seen.add(mn);
      out.push({ id: mn, label: mn, effortLevels: ['off', 'on'], provider: name });
    }
  }

  return {
    models: out,
    current,
    effort: doc.effort || doc.thinking || (doc.calm_mode ? 'off' : ''),
  };
}

function configPath() {
  // Match the CLI: HNCODE_CONFIG wins, then HNCODE_HOME, then the default home.
  if (process.env.HNCODE_CONFIG) return process.env.HNCODE_CONFIG;
  const home = process.env.HNCODE_HOME || path.join(os.homedir(), '.hncode');
  return path.join(home, 'config.toml');
}

/**
 * Persist one root-level key. Root keys only — a provider's settings live under a [table]
 * and a bare `key =` appended at the end would be attached to that table by TOML.
 */
function setRootKey(text, key, value) {
  const lines = text.split(/\r?\n/);
  // ROOT KEYS START AT COLUMN 0.
  //
  // `^\s*model\s*=` matched the `model = "…"` INSIDE a `[models."…"]` table as well, so writing the chosen
  // model rewrote that provider's entry and left the file with no root `model` at all — the picker looked
  // saved, and the next launch had no model. A root key is the one that is not indented, and a table header
  // ends the root section.
  const atRoot = (l) => !/^\s/.test(l);
  const re = new RegExp('^' + key + '\\s*=');
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) break;    // the root section is over
    if (re.test(lines[i])) { at = i; break; }
  }
  if (at >= 0) {
    // The value may span lines (a prompt, a list of keys): drop the whole block, up to the next
    // key at column 0 or a table header, or the leftovers become bare lines and break the file.
    let last = at;
    for (let k = at + 1; k < lines.length; k++) {
      const l = lines[k];
      if ((atRoot(l) && /^[A-Za-z_][\w-]*\s*=/.test(l)) || /^\s*\[/.test(l)) break;
      last = k;
    }
    lines.splice(at, last - at + 1, `${key} = ${JSON.stringify(value)}`);
    return lines.join('\n');
  }
  // Insert before the first table header, so the key stays at the root.
  const table = lines.findIndex((l) => /^\s*\[/.test(l));
  const line = `${key} = ${JSON.stringify(value)}`;
  if (table < 0) { lines.push(line); return lines.join('\n'); }
  lines.splice(table, 0, line);
  return lines.join('\n');
}

/**
 * Write config.toml atomically.
 *
 * The CLI writes this file too, and a process that dies between open and close leaves a
 * truncated file — which the next start reads as "no config" and silently loses every
 * provider. A temp file plus a rename is the standard answer: rename is atomic on both
 * platforms this ships on, so a reader sees either the old file or the new one.
 */
function writeConfigAtomic(file, text) {
  const tmp = file + '.tmp' + process.pid;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* never created */ }
    return false;
  }
}

function saveModelChoice({ model, effort }) {
  const file = configPath();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  if (model) text = setRootKey(text, 'model', model);
  if (effort) text = setRootKey(text, 'effort', effort);
  // AN EFFORT THE NEW MODEL DOES NOT OFFER IS NOT A PREFERENCE, IT IS NOISE. Switching to a
  // model whose levels are off/on while `effort = "high"` was left behind sends a level the
  // endpoint rejects, or silently no-ops. A selected effort travels with its model; an unset
  // one clears the key.
  else text = text.replace(/^\s*effort\s*=.*\r?\n?/m, '');
  return writeConfigAtomic(file, text);
}

function listProviders() {
  const file = configPath();
  let doc = {};
  // A MISSING FILE IS AN EMPTY CONFIG; A MISSING PARSER IS NOT. `readConfigDoc` rethrows
  // anything that is not the file, so a broken preload cannot masquerade as 'no settings'.
  try { doc = parseToml(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { readConfigDocCatch(e); }
  return Object.keys(doc.providers || {});
}

/** The theme hncode is configured with: 'auto' | 'light' | 'dark'. */
function readTheme() {
  const file = configPath();
  let doc = {};
  // A MISSING FILE IS AN EMPTY CONFIG; A MISSING PARSER IS NOT. `readConfigDoc` rethrows
  // anything that is not the file, so a broken preload cannot masquerade as 'no settings'.
  try { doc = parseToml(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { readConfigDocCatch(e); }
  const v = String(doc.theme || 'auto').toLowerCase();
  return v === 'light' || v === 'dark' ? v : 'auto';
}

/** Write it back, so the TUI and the GUI never disagree about the theme. */
function saveTheme(theme) {
  const v = theme === 'light' || theme === 'dark' ? theme : 'auto';
  const file = configPath();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  text = setRootKey(text, 'theme', v);
  return writeConfigAtomic(file, text);
}


/** Every configured provider, with the fields a person can edit. */
function readProviders() {
  const file = configPath();
  let doc = {};
  // A MISSING FILE IS AN EMPTY CONFIG; A MISSING PARSER IS NOT. `readConfigDoc` rethrows
  // anything that is not the file, so a broken preload cannot masquerade as 'no settings'.
  try { doc = parseToml(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { readConfigDocCatch(e); }
  const providers = doc.providers || {};
  const out = [];
  for (const [name, p] of Object.entries(providers)) {
    const v = p && typeof p === 'object' ? p : {};
    out.push({
      name,
      baseUrl: v.base_url || v.baseUrl || '',
      // The key is shown masked: it is on screen, and a shoulder-surfer is a real reader.
      hasKey: !!(v.api_key || v.apiKey),
      keyHint: maskKey(v.api_key || v.apiKey || ''),
      // THE REAL VALUE, so the input that edits it opens with it filled in. Every provider pane is inside the
      // window the reader already trusts with the key on every turn; a second reveal step was three controls
      // for one value.
      key: String(v.api_key || v.apiKey || ''),
      protocol: v.protocol || 'openai',
      // The source travels with the entry, so the refresh button can tell a catalog provider
      // (re-pull its whole model table from models.dev) from a hand-entered one.
      known: v.known || '',
      catalog: v.catalog || '',
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

function maskKey(k) {
  const s2 = String(k || '');
  if (!s2) return '';
  if (s2.length <= 8) return '•'.repeat(s2.length);
  return s2.slice(0, 4) + '•'.repeat(Math.min(20, s2.length - 8)) + s2.slice(-4);
}

/**
 * Write one provider's fields back into config.toml.
 *
 * The file is edited in place by table: rewriting the whole document from a parsed object
 * would drop comments and key order, and this file is something people hand-edit.
 */
// PROVIDER WRITES GO THROUGH HNCODE ITSELF.
//
// This module used to rewrite [providers.<name>] by hand, which duplicated a function that
// already exists and got its two hard parts wrong: the table key needs TOML quoting (a name
// containing a quote wrote a config.toml that failed to parse), and a rename has to remove the
// old block or the CLI keeps listing a provider whose key belongs to another name.
//
// `addProvider` and `removeProvider` in config.js already do all of that, including dropping the
// [models."<name>/…"] entries that belonged to a removed provider. They are ESM and this file is
// CommonJS, so they are loaded with a dynamic import the first time a write is requested.
let hcodeConfig = null;
/**
 * Load the CLI's own config module. `root` is the hncode package directory, handed in by the
 * main process, which is the only place that knows where the CLI was found.
 */
async function loadConfigModule(root) {
  if (hcodeConfig) return hcodeConfig;
  const url = require("node:url").pathToFileURL(path.join(root, "src", "config.js")).href;
  hcodeConfig = await import(url);
  return hcodeConfig;
}

async function saveProvider(root, { name, baseUrl, apiKey, protocol, renameFrom, known, catalog, clearKey }) {
  if (!name) return false;
  try {
    const cfg = await loadConfigModule(root);
    // Remove first: on a rename the old table has to go, and on a plain edit addProvider
    // replaces the block in place anyway.
    if (renameFrom && renameFrom !== name) cfg.removeProvider(renameFrom);
    // AN ERASE IS ITS OWN OPERATION. `addProvider` reads the EXISTING key back whenever it is not given one —
    // deliberately, because the window only ever sees a masked hint and an untouched field must not wipe a working
    // credential. So `api_key: ''` is treated as "not given". `removeProvider` would erase it and ALSO drop every
    // model entry the provider had, which is a much larger loss than the one asked for; `clearProviderKey` deletes
    // the one line and leaves the table intact.
    if (clearKey) {
      cfg.clearProviderKey(name);
      if (baseUrl || protocol || known || catalog) {
        // The rest of the edit still has to land, so the block is written back without a key.
        cfg.addProvider(name, {
          base_url: baseUrl || undefined,
          protocol: protocol || undefined,
          known: known || undefined,
          catalog: catalog || undefined,
        });
      }
      return true;
    }
    cfg.addProvider(name, {
      base_url: baseUrl || undefined,
      api_key: apiKey || undefined,
      protocol: protocol || undefined,
      // THE SOURCE IS PART OF THE ENTRY. `known` marks a provider that came from models.dev and
      // `catalog` keeps the catalog id, so a renamed provider still maps back to its row — which
      // is what lets a later refresh re-pull that provider's models, limits and prices.
      known: known || undefined,
      catalog: catalog || undefined,
    });
    return true;
  } catch { return false; }
}


/** The root-level settings the settings screen shows, grouped by what they change. */
const SETTING_KEYS = [
  // behaviour
  'auto_title', 'lang',
  // prompt and model settings edited from the desktop
  'system_prompt', 'append_system_prompt', 'plan_instructions', 'focus_instructions',
  'swarm_instructions', 'subagent_model', 'secondary_model', 'web_search_api_key',
  'prompt_cache', 'reasoning',
  // appearance
  'reduced_motion', 'title_display', 'affinity', 'show_tool_details', 'inject_time', 'inject_place', 'shell',
  // tools and limits
  'tool_allow_external_paths', 'auto_compact', 'auto_trim', 'compact_threshold',
  'compact_keep_ratio', 'auto_update', 'render_fps', 'cost_currency',
  'trim_threshold', 'trim_keep_ratio',
  'save_history', 'save_thinking', 'cny_per_usd',
  'magic_keywords',
  'telemetry',
];

function readSettings() {
  const file = configPath();
  let doc = {};
  // A MISSING FILE IS AN EMPTY CONFIG; A MISSING PARSER IS NOT. `readConfigDoc` rethrows
  // anything that is not the file, so a broken preload cannot masquerade as 'no settings'.
  try { doc = parseToml(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { readConfigDocCatch(e); }
  const out = {};
  for (const k of SETTING_KEYS) if (doc[k] !== undefined) out[k] = doc[k];
  return out;
}

function saveSetting(key, value) {
  if (!SETTING_KEYS.includes(key)) return false;
  const file = configPath();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  text = setRootKey(text, key, value);
  return writeConfigAtomic(file, text);
}

module.exports = {
  setTomlModule, readModels, saveModelChoice, listProviders, readTheme, saveTheme, readProviders, saveProvider, readSettings, saveSetting, SETTING_KEYS };


