const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TOML = require('./toml.cjs');

// Models come from the SAME config the CLI reads, not a GUI-local copy. The main process
// has Node, so it can parse hncode's config.toml directly; a second, GUI-invented model list
// is how the two ends up disagreeing about what can actually be run.
function readModels() {
  const cfgPath = process.env.HNCODE_CONFIG || path.join(os.homedir(), '.hncode', 'config.toml');
  let doc = {};
  try { doc = TOML.parse(fs.readFileSync(cfgPath, 'utf8')) || {}; } catch { /* no config yet */ }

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
  return process.env.HNCODE_CONFIG || path.join(os.homedir(), '.hncode', 'config.toml');
}

/**
 * Persist one root-level key. Root keys only — a provider's settings live under a [table]
 * and a bare `key =` appended at the end would be attached to that table by TOML.
 */
function setRootKey(text, key, value) {
  const lines = text.split(/\r?\n/);
  const re = new RegExp('^\\s*' + key + '\\s*=');
  const at = lines.findIndex((l) => re.test(l));
  if (at >= 0) {
    lines[at] = `${key} = ${JSON.stringify(value)}`;
    return lines.join('\n');
  }
  // Insert before the first table header, so the key stays at the root.
  const table = lines.findIndex((l) => /^\s*\[/.test(l));
  const line = `${key} = ${JSON.stringify(value)}`;
  if (table < 0) { lines.push(line); return lines.join('\n'); }
  lines.splice(table, 0, line);
  return lines.join('\n');
}

function saveModelChoice({ model, effort }) {
  const file = configPath();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  if (model) text = setRootKey(text, 'model', model);
  if (effort) text = setRootKey(text, 'effort', effort);
  try { fs.writeFileSync(file, text); return true; } catch { return false; }
}

function listProviders() {
  const file = configPath();
  let doc = {};
  try { doc = TOML.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none */ }
  return Object.keys(doc.providers || {});
}

/** The theme hncode is configured with: 'auto' | 'light' | 'dark'. */
function readTheme() {
  const file = configPath();
  let doc = {};
  try { doc = TOML.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none */ }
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
  try { fs.writeFileSync(file, text); return true; } catch { return false; }
}


/** Every configured provider, with the fields a person can edit. */
function readProviders() {
  const file = configPath();
  let doc = {};
  try { doc = TOML.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none */ }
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
      protocol: v.protocol || 'openai',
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
function saveProvider({ name, baseUrl, apiKey, protocol }) {
  if (!name) return false;
  const file = configPath();
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const lines = text.split(/\r?\n/);
  const header = '[providers.' + name + ']';
  let at = lines.findIndex((l) => l.trim() === header);
  if (at < 0) {
    lines.push('', header);
    at = lines.length - 1;
  }
  // The table ends at the next header.
  let end = at + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;

  const setIn = (key, value) => {
    if (value == null) return;
    const re = new RegExp('^\\s*' + key + '\\s*=');
    for (let i = at + 1; i < end; i++) {
      if (re.test(lines[i])) { lines[i] = key + ' = ' + JSON.stringify(value); return; }
    }
    lines.splice(end, 0, key + ' = ' + JSON.stringify(value));
    end++;
  };
  setIn('base_url', baseUrl || undefined);
  setIn('api_key', apiKey || undefined);
  setIn('protocol', protocol || undefined);

  try { fs.writeFileSync(file, lines.join('\n')); return true; } catch { return false; }
}


/** The root-level settings the settings screen shows, grouped by what they change. */
const SETTING_KEYS = [
  // behaviour
  'permission_mode', 'plan_mode', 'swarm_mode', 'ptc_mode', 'focus_mode',
  'auto_title', 'raw_mode', 'vim_mode',
  // appearance
  'reduced_motion', 'title_display',
  // tools and limits
  'tool_allow_external_paths', 'auto_compact', 'auto_trim', 'compact_threshold',
  'compact_keep_ratio', 'auto_update', 'render_fps', 'cost_currency',
];

function readSettings() {
  const file = configPath();
  let doc = {};
  try { doc = TOML.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none */ }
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
  try { fs.writeFileSync(file, text); return true; } catch { return false; }
}

module.exports = { readModels, saveModelChoice, listProviders, readTheme, saveTheme, readProviders, saveProvider, readSettings, saveSetting, SETTING_KEYS };


