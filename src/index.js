// hncode entry: CLI arg parsing, subcommands, headless -p mode, and TUI dispatch.

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { resolveConfig, effectiveSnapshot, saveConfig, resolveModelArg, readPersonalPrompt, readMemory } from './config.js';
import * as sess from './session.js';
import { Agent, SYSTEM_PROMPT, THINKING_TAGS_INSTRUCTION, PLAN_MODE_INSTRUCTION, needsThinkingTags } from './agent.js';
import { installGoalStore } from './tools/goal.js';
import { isFailureResult } from './tool-status.js';
import { editDiffRows } from './diff.js';
import { localVersion } from './version.js';
import { decideApproval } from './permission-gate.js';
// The terminal's own status-line wording, so a window prints the same sentence in the same
// language instead of a second translation that can drift from it.
import { statusTallyText, setStatusLang } from './status-line.js';

import readline from 'node:readline';

// ---- the front-end protocol over stdio --------------------------------------
//
// A GUI has no terminal to draw a prompt on, so the three things that need an answer from a
// person travel as JSON lines: a request on stdout carrying an id, and one line back on stdin
// with the same id.
//
//   approval-request  {"id":"ap-…","name":"Bash","args":{…}}  ->  {"id":"ap-…","approved":true}
//   question-request  {"id":"q-…","questions":[…]}            ->  {"id":"q-…","answers":{…}}
//   steer             no request: {"type":"steer","text":"…"} injects a line mid-turn, so a
//                     person can correct a run heading the wrong way without stopping it.
//
// Every waiter is keyed by id, so a reply always reaches the request that asked for it.
const frontEndWaiters = new Map();
let frontEndReader = null;

/** Text injected by the front end, drained by the agent on its next model call. */
export const steerInbox = [];
// Set while a headless turn runs, so stdin can interrupt it gracefully.
let activeAgent = null;

function ensureFrontEndReader() {
  if (frontEndReader) return frontEndReader;
  frontEndReader = readline.createInterface({ input: process.stdin, terminal: false });
  frontEndReader.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(String(line).trim()); } catch { return; }

    // A steer answers nothing, so it carries no id.
    if (msg && msg.type === 'interrupt') {
      try { if (activeAgent) activeAgent.interrupt(); } catch { /* already gone */ }
      return;
    }
    if (msg && msg.type === 'steer' && typeof msg.text === 'string' && msg.text.trim()) {
      steerInbox.push(msg.text.trim());
      return;
    }
    // STDIN TO A FOREGROUND COMMAND. The terminal points its composer at the running process with Ctrl+G; the window sends
    // this message for the same toggle. The process lives on the agent's ctx, placed there by
    // the Bash tool.
    if (msg && msg.type === 'stdin' && typeof msg.text === 'string') {
      const fg = activeAgent && activeAgent.ctx && activeAgent.ctx._foreground;
      // The Bash tool's own writer: it checks the child is still writable and swallows a
      // write to a dead pipe, which a direct stdin write would throw on.
      try { if (fg && typeof fg.write === 'function') fg.write(msg.text + '\n'); } catch { /* gone */ }
      return;
    }
    // BACKGROUND A FOREGROUND COMMAND: the terminal's Ctrl+B. The Bash tool hangs a `detach`
    // hook on the foreground holder when a detach is possible; invoking it moves the child to
    // the task list and the turn continues without it.
    // THE GOAL OF A RUNNING TURN. The window writes the session record, but the child holds its
    // own copy and would overwrite the file at its next save: so a /goal typed mid-turn would
    // survive the window and vanish from the run. This reaches the live copy instead.
  const isGoalMsg = msg && msg.type === 'goal' && (typeof msg.goal === 'string' || typeof msg.paused === 'boolean');
  if (isGoalMsg) {
    try {
      if (saved) {
        if (typeof msg.goal === 'string') saved.objective = msg.goal;
        if (typeof msg.owner === 'string') saved.goalOwner = msg.owner === 'user' ? 'user' : 'agent';
        if (typeof msg.paused === 'boolean') saved.goalPaused = msg.paused;
      }
    } catch { /* a goal that cannot be stored must not stop the turn */ }
    return;
  }
    if (msg && msg.type === 'background') {
      const fg = activeAgent && activeAgent.ctx && activeAgent.ctx._foreground;
      try { if (fg && typeof fg.detach === 'function') fg.detach(); } catch { /* already gone */ }
      return;
    }


    if (!msg || typeof msg.id !== 'string') return;
    const wait = frontEndWaiters.get(msg.id);
    if (!wait) return;
    frontEndWaiters.delete(msg.id);
    clearTimeout(wait.timer);
    // The payload depends on what was asked: an approval is a boolean, a question a map.
    wait.resolve(wait.kind === 'question' ? (msg.answers || {}) : msg.approved === true);
  });
  return frontEndReader;
}

function waitForFrontEnd(id, kind, timeoutMs) {
  ensureFrontEndReader();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { frontEndWaiters.delete(id); resolve(null); }, timeoutMs);
    if (timer.unref) timer.unref();
    frontEndWaiters.set(id, { resolve, timer, kind });
  });
}

const readApproval = (id, ms = 5 * 60_000) => waitForFrontEnd(id, "approval", ms);
const readAnswers = (id, ms = 30 * 60_000) => waitForFrontEnd(id, "question", ms);

import { EXIT, FORMATS, isValidFormat, buildResult, exitCodeFor, resultLine, createRunTracker, trackEvent, finalReply } from './ci.js';

// The version shown by `hncode -V` and the help banner. Read from package.json
// (via version.js) so it can never drift from the published version again.
export const VERSION = localVersion();

const HELP = `hncode ${VERSION} — a Kimi Code-style coding agent.

Usage: hncode [options] [command]

Cyan-blue TUI for long agent sessions. OpenAI + Anthropic streaming,
MCP-style toolbelt (Edit, Read, Write, Bash, Glob, Grep, TodoList, ...).

Options:
  -V, --version                 output the version number
  -S, --session [id]            Resume a session (with id) or pick interactively.
  -c, --continue                Continue the previous session for this directory.
  -y, --yolo                    Yolo mode: routine edits/commands run; risky actions still ask.
  --auto                        Auto mode: never ask; everything runs automatically.
  -m, --model <model>           Model alias to use for this invocation.
  -p, --prompt <prompt>         Run one prompt non-interactively and print the reply.
  --prompt-file <path>          Read the prompt from a file (no command-line length limit).
  --image <path>                Attach an image to the prompt; repeatable.
  --output-format <format>      Prompt mode output: text (default), json, or stream-json.
                                json prints one result object; stream-json streams events then a result.
                                Exit code reflects the outcome: 0 ok, 1 failure, 2 config, 3 no answer, 4 interrupted.
  --control                     Expose a local control socket (prompt/status/interrupt) while the TUI runs.
  --timeout <seconds>           Prompt mode: abort the run after this many seconds (default: no limit).
  --retries <n>                 Prompt mode: HTTP retries per request before failing (default: 3).
  --control <path>              Same, at an explicit socket path.
  --plan                        Start in plan mode (research only, no writes).
  --add-dir <dir>               Add an additional workspace directory. Repeatable.
  -h, --help                    Show help.

Commands:
  session list                  List sessions, most recent first.
  provider list                 Show configured providers.
  doctor [config] [path]        Environment self-check (default), or validate a config.toml.
  init                          Create ~/.hncode/config.toml with defaults.
  export [id]                   Export a session to ~/.hncode/export/<id>.json.
  backup [path]                 Archive ALL state (sessions, settings, skills, plugins, memory) for another machine.
  restore <path>                Read a backup. Sessions are placed by the index.yml inside it.
                                --index <file> use an edited copy; --no-index keep recorded paths;
                                --workspace <dir> repoint every session; --overwrite; --dry-run.
  control status                Ask a running session (started with --control) for its status.
  control prompt <text>         Queue a prompt on a running session.
  control interrupt             Interrupt the running turn.
  hooks list                    Show configured shell hooks.
  skills list                   List installed skills.
  mcp list                      Show configured MCP servers.
`;

function printHelp() { process.stdout.write(HELP); }

// ---- minimal argv parsing ----
export function parseArgs(argv) {
  const out = { positional: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      let key, val;
      if (eq >= 0) { key = a.slice(2, eq); val = a.slice(eq + 1); }
      else { key = a.slice(2); val = null; }
      if (key === 'resume') key = 'session'; // `--resume <id>` is an alias for `--session <id>`
      if (['session', 'control'].includes(key) && val === null) { const nx = argv[i + 1]; out[key] = nx !== undefined && !nx.startsWith('-') ? (i++, nx) : true; }
      // FLAGS THAT TAKE A VALUE. `--workspace` and `--index` are here for `hncode restore`: without them the path was
      // left in `positional` and the flag itself became `true`, so the restore would have repointed every session at the
      // string "true".
else if (key === 'model' || key === 'prompt' || key === 'image' || key === 'prompt-file' || key === 'output-format' || key === 'add-dir' || key === 'timeout' || key === 'retries' || key === 'workspace' || key === 'index') {
        if (val === null) {
          const nx = argv[i + 1];
          // Only consume the next token if it is a real value, not another flag
          // or the end of argv. Previously `--model -y` and a trailing `--model`
          // swallowed or mangled the value, breaking the real flag.
          val = (nx !== undefined && !nx.startsWith('-')) ? argv[++i] : undefined;
        }
        out[key] = ((key === 'add-dir' || key === 'image') && val !== undefined)
        ? (out[key] || []).concat([val])
        : val;
      } else if (val !== null) { out[key] = val === 'true' ? true : val === 'false' ? false : val; }
      else out[key] = true;
    } else if (a.startsWith('-') && a.length > 1) {
      const key = a.slice(1);
      const short = { V: 'version', S: 'session', c: 'continue', y: 'yolo', auto: 'auto', m: 'model', p: 'prompt', h: 'help' };
if (key === 'S' || key === 'm' || key === 'p') {
        const nx = argv[i + 1];
        // Take the next token as the value only if it exists and is not another
        // flag. Previously `-S -y` swallowed `-y` as the session id and a bare
        // trailing `-m` became undefined; both silently broke the real flag.
        const hasVal = nx !== undefined && !nx.startsWith('-');
        if (hasVal) { out[short[key]] = argv[i + 1]; i++; }
        else if (key === 'S') { out.session = true; }  // "-S" with no id => pick interactively
        // '-m' / '-p' with no usable value: leave unset (same as a missing arg).
      } else out[short[key]] = true;
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

// ---- subcommands ----
function cmdSessionList(_rest, args) {
  const items = sess.listSessions();
  // A front end gets the whole list in one structured call, using the same cheap meta
  // scan the text list already uses. Thirty printed rows forced a desktop to either
  // truncate the rail or reimplement the scan over thousands of transcript files.
  if (args && args.json) {
    process.stdout.write(JSON.stringify(items) + '\n');
    return 0;
  }
  if (items.length === 0) { console.log('No sessions yet.'); return 0; }
  for (const s of items.slice(0, 30)) {
    const when = new Date(s.updatedAt || 0).toISOString().slice(0, 19).replace('T', ' ');
    const title = (s.title || '(untitled)').replace(/\n/g, ' ');
    console.log(`${s.id.padEnd(20)} ${when}  ${title}`);
  }
  return 0;
}
function cmdProviderList() {
  const cfg = resolveConfig();
  const provs = (cfg.raw.providers) || {};
  const models = (cfg.raw.models) || {};
  const counts = {};
  for (const m of Object.values(models)) if (m.provider) counts[m.provider] = (counts[m.provider] || 0) + 1;
  const names = Object.keys(provs).length ? Object.keys(provs) : [cfg.provider];
  for (const name of names) {
    const p = provs[name];
    const url = p ? (p.base_url || p.baseUrl || '') : cfg.baseUrl;
    console.log(`${name}  (${counts[name] || 0} models)  ${url}`);
  }
  console.log(`active: ${cfg.provider} / ${cfg.model}`);
  return 0;
}
async function cmdDoctorConfig(p) {
  let file = p;
  if (!file) {
    const home = os.homedir();
    for (const f of [process.env.HNCODE_CONFIG, path.join(home, '.hncode', 'config.toml')]) {
      if (f && fs.existsSync(f)) { file = f; break; }
    }
    file = file || path.join(home, '.hncode', 'config.toml');
    console.log(`No path given; validated: ${file}`);
  }
  try {
    const txt = fs.readFileSync(file, 'utf8');
    const { parse } = await import('./toml.js');
    parse(txt);
    console.log(`OK: ${file} is valid TOML.`);
    return 0;
  } catch (e) {
    console.error(`INVALID: ${file}: ${e.message}`);
    return 1;
  }
}

// `hncode doctor`: environment self-check. Answers "will hncode actually work in
// THIS terminal?" for the things that silently break it: too-old Node, a non-TTY
// or odd terminal, Windows consoles that do not forward mouse sequences, a missing
// git, an unreadable config. Every line is OK / WARN / FAIL so one paste answers a
// support question.
async function cmdDoctorEnv() {
  const rows = [];
  const add = (level, label, detail) => rows.push({ level, label, detail });

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 22) add('OK', 'node', process.version);
  else if (major >= 20) add('WARN', 'node', process.version + ' — 20/21 work, but 22+ has TTY fixes');
  else add('FAIL', 'node', process.version + ' — hncode needs Node >= 20');

  add('OK', 'platform', process.platform + ' ' + os.release());
  const isWin = process.platform === 'win32';
  const term = process.env.TERM || '';
  const wt = process.env.WT_SESSION ? 'windows-terminal' : (process.env.TERM_PROGRAM || (isWin ? 'conhost/other' : 'unknown'));
  add(process.stdout.isTTY ? 'OK' : 'WARN', 'stdout isatty', process.stdout.isTTY ? 'yes' : 'no — colors/mouse assume a real terminal');
  add('OK', 'terminal', wt + (term ? ' (TERM=' + term + ')' : ''));
  if (isWin && !process.env.WT_SESSION) {
    add('WARN', 'mouse', 'not inside Windows Terminal (WT_SESSION unset); some consoles do not forward mouse input');
  }
  add('OK', 'truecolor', (process.env.COLORTERM === 'truecolor' || /256color|truecolor/.test(term)) ? 'yes' : 'no — 256-color fallback in use');

  try {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync('git', ['--version'], { encoding: 'utf8' });
    add(r.status === 0 ? 'OK' : 'WARN', 'git', r.status === 0 ? String(r.stdout).trim() : 'not found — git tools limited');
  } catch { add('WARN', 'git', 'not found on PATH'); }

  const cfgFile = process.env.HNCODE_CONFIG || path.join(os.homedir(), '.hncode', 'config.toml');
  if (!fs.existsSync(cfgFile)) {
    add('WARN', 'config', 'no file at ' + cfgFile + ' (run hncode init)');
  } else {
    try {
      const { parse } = await import('./toml.js');
      parse(fs.readFileSync(cfgFile, 'utf8'));
      add('OK', 'config', cfgFile);
    } catch (e) {
      add('FAIL', 'config', cfgFile + ': ' + e.message);
    }
  }

  try {
    const cfg = resolveConfig();
    const model = cfg.innerModel || cfg.model;
    add(model ? 'OK' : 'WARN', 'model', model || 'none configured (run /model or set default_model)');
    add(cfg.apiKey ? 'OK' : 'WARN', 'api key', cfg.apiKey ? 'set' : 'missing — requests will 401');
  } catch (e) {
    add('WARN', 'config resolve', e.message);
  }

  try {
    const dir = path.join(os.homedir(), '.hncode', 'plugins');
    const n = fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => fs.statSync(path.join(dir, x)).isDirectory()).length : 0;
    add('OK', 'plugins', n + ' installed (' + dir + ')');
  } catch { /* ignore */ }

  const order = { FAIL: 0, WARN: 1, OK: 2 };
  rows.sort((a, b) => order[a.level] - order[b.level]);
  console.log('hncode doctor — environment check\n');
  for (const r of rows) console.log('  [' + r.level.padEnd(4) + '] ' + r.label.padEnd(16) + ' ' + r.detail);
  const fails = rows.filter((r) => r.level === 'FAIL').length;
  console.log('\n' + (fails ? fails + ' problem(s) found' : 'No blocking problems found.'));
  return fails ? 1 : 0;
}


function cmdInit() {
  const cfg = resolveConfig();
  const target = path.join(os.homedir(), '.hncode', 'config.toml');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const lines = [
    `# hncode configuration`,
    `default_model = "${cfg.raw.default_model || 'gpt-4o-mini'}"`,
    ``,
    `# Or set these directly:`,
    `# base_url = "${cfg.baseUrl}"`,
    `# protocol = "openai"   # or "anthropic"`,
    `# max_context_size = 128000`,
    `# max_output_size = 4096`,
  ];
  if (!fs.existsSync(target)) {
    fs.writeFileSync(target, lines.join('\n') + '\n', 'utf8');
    console.log(`Created ${target}`);
  } else {
    console.log(`Already exists: ${target}`);
  }
  return 0;
}

function cmdExport(id) {
  const s = id ? sess.loadSession(id) : sess.latestSession(process.cwd());
  if (!s) { console.error('No session found.'); return 1; }
  const exportDir = path.join(os.homedir(), '.hncode', 'export');
  fs.mkdirSync(exportDir, { recursive: true });
  const out = path.join(exportDir, `${s.id}.json`);
  fs.writeFileSync(out, JSON.stringify(s, null, 2), 'utf8');
  console.log(`Exported ${s.id} -> ${out}`);
  return 0;
}

// ---- migration: every piece of state, to another machine -------------------
//
// `hncode backup [path]`  writes one archive of everything a person made: sessions, settings, skills, plugins, memory.
// `hncode restore <path>` reads it back, with `--workspace <dir>` to repoint the imported sessions, `--overwrite` to
// replace what is already here, and `--dry-run` to see what would happen first.
//
// Debug logs and the plugin browser's Chromium profile are deliberately excluded: see EXCLUDED in src/migrate.js.
async function cmdBackup(dest) {
  const mig = await import('./migrate.js');
  const home = mig.hncodeHome();
  const items = mig.planExport(home);
  if (!items.length) {
    console.error(`nothing to migrate: ${home} holds none of the portable entries`);
    return 1;
  }
  const total = items.reduce((n, i) => n + i.size, 0);
  const out = dest ? path.resolve(String(dest))
    : path.join(process.cwd(), `hncode-backup-${new Date().toISOString().slice(0, 10)}.hnb`);
  console.log(`exporting ${items.length} item(s), ${mig.fmtBytes(total)}, from ${home}`);
  for (const i of items) console.log(`  ${mig.fmtBytes(i.size).padStart(9)}  ${i.name}${i.kind === 'dir' ? '/' : ''}  — ${i.what}`);
  console.log(`  (left behind: ${mig.EXCLUDED.map((e) => e.name).join(', ')})`);
  let last = 0;
  const res = mig.writeArchive(out, {
    home,
    items,
    onProgress: (done, all) => {
      // A line every 10% keeps a 190 MB export from looking frozen without flooding the terminal.
      const pct = Math.floor((done / all) * 10) * 10;
      if (pct > last) { last = pct; process.stderr.write(`  ${pct}%\r`); }
    },
  });
  console.log(``);
  console.log(`wrote ${res.path}`);
  console.log(`  ${res.files} files, ${mig.fmtBytes(res.bytes)}`);
  console.log(`On the other machine: hncode restore ${path.basename(res.path)}`);
  return 0;
}

async function cmdRestore(from, args = {}) {
  const mig = await import('./migrate.js');
  if (!from) { console.error('restore needs an archive: hncode restore <file.hnb> [--workspace <dir>] [--overwrite] [--dry-run]'); return 1; }
  const src = path.resolve(String(from));
  let head;
  try { head = mig.readArchiveManifest(src); } catch (e) { console.error(`cannot read ${src}: ${e.message}`); return 1; }
  const { manifest } = head;
  const home = mig.hncodeHome();
  const bytes = manifest.files.reduce((n, f) => n + f.size, 0);
  console.log(`archive: ${src}`);
  console.log(`  created ${new Date(manifest.createdAt).toISOString()}, ${manifest.files.length} files, ${mig.fmtBytes(bytes)}`);
  console.log(`  from   ${manifest.home || '(unknown)'}`);
  console.log(`  into   ${home}`);
  // THE INDEX IS THE POINT OF THIS FLAG. Without it the archive's own `index.yml` is used when present, which is what
  // makes an exported-then-edited file worth having. `--index <file>` points at a copy edited OUTSIDE the archive, and
  // `--no-index` ignores it so the recorded paths are kept verbatim.
  const opts = {
    home,
    overwrite: !!args.overwrite,
    workspace: args.workspace,
    dryRun: !!args['dry-run'],
    // DEFAULT IS ON: an archive's own index.yml is used unless `--no-index` says otherwise. `--index <file>` replaces it
    // with an edited copy.
    index: args['no-index'] ? false : true,
    indexFile: typeof args.index === 'string' ? args.index : undefined,
  };
  if (opts.workspace) console.log(`  sessions repointed at ${path.resolve(String(opts.workspace))}  (--workspace overrides the index)`);
  else if (!opts.index) console.log('  --no-index: paths stay exactly as recorded');
  else if (opts.indexFile) console.log(`  mapping read from ${path.resolve(String(opts.indexFile))}`);
  else console.log('  sessions are placed by the index.yml inside the archive, if it has one');
  if (opts.dryRun) console.log('  (dry run — nothing is written)');
  let res;
  try { res = mig.readArchive(src, opts); } catch (e) { console.error(`restore failed: ${e.message}`); return 1; }
  console.log(`  ${opts.dryRun ? 'would write' : 'wrote'} ${res.written} file(s), ${mig.fmtBytes(res.bytes)}`);
  if (res.skipped) console.log(`  kept ${res.skipped} existing file(s) — pass --overwrite to replace them`);
  if (res.mapped) console.log(`  ${res.mapped} session(s) moved by the mapping`);
  else if (res.sessionsRewritten) console.log(`  ${res.sessionsRewritten} session(s) repointed`);
  if (opts.index !== false && !res.indexFound) console.log('  no index.yml in the archive (an older backup) — paths left as recorded');
  for (const e of res.errors.slice(0, 5)) console.error(`  ! ${e}`);
  if (res.errors.length > 5) console.error(`  ! … and ${res.errors.length - 5} more`);
  return res.errors.length ? 1 : 0;
}

// ---- MCP server mode ---------------------------------------------------------

// The workspace the exposed tools operate on. A client starts this process from
// wherever the user happens to be, so the project has to be named explicitly or the
// tools would work in the wrong directory.
function mcpWorkspace(args) {
  const fromEnv = process.env.HNCODE_WORKSPACE;
  const fromFlag = args && args.workspace;
  const dir = fromFlag || fromEnv || process.cwd();
  return path.resolve(dir);
}

/**
 * The tool context the exposed tools receive.
 *
 * It is the same shape the agent hands its own tools, so a tool behaves the same
 * whoever called it. `cwd` is what the path helpers resolve against.
 */
async function mcpToolContext(workspace, args) {
  const cfg = resolveConfig();
  return {
    ...cfg,
    cwd: workspace,
    workspace,
    tasks: {},
    todoState: [],
    allowExternal: cfg.allowExternal !== false,
    signal: undefined,
  };
}

/**
 * `hncode mcp serve`: run hncode as an MCP server.
 *
 * `--stdio` (the default) speaks the protocol over stdin/stdout, which is what every
 * `mcp add` uses. `--http` serves streamable-HTTP on a port instead, for a client that
 * connects to a running server.
 *
 * The toolbelt is the READ-ONE set unless `--full` is given: handing another program
 * the ability to run commands or rewrite files is not something to do by default.
 */
async function cmdMcpServe(rest, args) {
  const server = await import('./mcp-server.js');
  const mode = args && args.full ? 'full' : 'read';
  const prefix = args && args['no-prefix'] ? '' : 'hncode_';
  const workspace = mcpWorkspace(args);
  const ctx = await mcpToolContext(workspace, args);

  if (args && args.http) {
    const port = Number(args.port) || 0;
    const host = String(args.host || '127.0.0.1');
    const http = server.createHttpServer({ mode, prefix, ctx });
    const addr = await server.listen(http, port, host);
    // stderr, not stdout: on the HTTP transport stdout is free, but a client reading the
    // process's output expects diagnostics there and the TUI prints its own on stdout.
    console.error(`hncode MCP server on http://${addr.host}:${addr.port}/  workspace=${workspace}  tools=${mode}`);
    return new Promise(() => {});   // serve until the process is killed
  }

  // stdio: stdout carries the protocol and NOTHING else.
  console.error(`hncode MCP server ready  workspace=${workspace}  tools=${mode}`);
  server.serveStdio({ mode, prefix, ctx });
  return new Promise(() => {});
}

/**
 * `hncode mcp config`: print the JSON another agent's config file needs.
 *
 * The shape is the one every client reads (`mcpServers` with `command`/`args`/`env`),
 * so the output can be pasted into Claude Code's, Cursor's or anyone else's config.
 */
async function cmdMcpConfig(rest, args) {
  const server = await import('./mcp-server.js');
  const workspace = mcpWorkspace(args);
  const config = server.clientConfig({
    command: process.execPath,
    args: [path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), 'index.js')],
    workspace,
  });
  console.log(JSON.stringify(config, null, 2));
  return 0;
}
const SUBCOMMANDS = {
  'session': { 'list': cmdSessionList },
  'doctor': { 'config': cmdDoctorConfig },
  // MCP server mode: hncode exposes its own tools to another agent. `serve` runs the
  // server; `config` prints the JSON that other clients' config files need.
  'mcp': {
    'serve': (rest, args) => cmdMcpServe(rest, args),
    'config': (rest, args) => cmdMcpConfig(rest, args),
  },
  'init': cmdInit,
  'export': cmdExport,
  // MIGRATION. `export` above writes ONE session as Markdown; these move the whole hncode state: every session,
  // the settings, skills, plugins, memory: to another machine. Different jobs, so different names.
  //
  // BOTH ARE `{ run }` ENTRIES, NOT BARE FUNCTIONS. The dispatcher treats a second positional word as the SUBCOMMAND of
  // the first (`session list`), and for these it is just the path: `backup /tmp/x.hnb` was being read as the subcommand
  // `/tmp/x.hnb` of `backup`, which does not exist, so it printed the help and did nothing.
  'backup': { run: cmdBackup },
  'restore': { run: cmdRestore },
  control: {
    // Subcommands pass only positional[2] to their handler, so bind the op.
    'status': (rest) => cmdControl('status', rest),
    'prompt': (rest) => cmdControl('prompt', rest),
    'interrupt': (rest) => cmdControl('interrupt', rest),
  },
  // THE RESIDENT SERVER A FRONT END TALKS TO.
  //
  // Not a subcommand table: `serve` takes no verb, it either runs or it does not. A front end
  // connects to the socket and stays connected; see src/serve.js and src/protocol.js.
  'serve': { run: cmdServe },
};

/**
 * Run the resident server until the process is stopped.
 *
 * It stays in the foreground on purpose: a server that daemonised would need a pid file, a
 * readiness handshake and an orphan sweeper, and the only thing it would buy is that a terminal
 * could be closed. The desktop starts it as a child and keeps it for the window's lifetime.
 */
async function cmdServe() {
  const { serve } = await import('./serve.js');
  await serve();
  // `serve` resolves once listening; the process stays up because the server holds the loop.
  return new Promise(() => {});
}

// ---- control (talk to a running --control session) --------------------------
// `hncode control status|prompt|interrupt`: the client half of the control
// socket the TUI opens with --control. Prints the JSON reply so a script can
// parse it; exits non-zero when the running session could not be reached.
async function cmdControl(sub, arg) {
  const { sendControl } = await import('./ci.js');
  const op = sub || 'status';
  if (!['status', 'prompt', 'interrupt'].includes(op)) {
    console.error(`unknown control op: ${op}. Use status | prompt <text> | interrupt.`);
    return 1;
  }
  const req = { op };
  if (op === 'prompt') {
    const text = String(arg || '').trim();
    if (!text) { console.error('control prompt requires text.'); return 1; }
    req.text = text;
  }
  const res = await sendControl(req, { path: process.env.HNCODE_CONTROL_SOCKET || undefined });
  console.log(JSON.stringify(res));
  return res && res.ok ? 0 : 1;
}

// ---- headless prompt mode ----
async function runPrompt({ cfg, prompt, format, session, modelArg, timeoutSeconds, maxRetries, images, frontEnd = false, permissionMode = 'ask' }) {
  cfg = resolveModelArg(cfg, modelArg);
  // THE STATUS LINE SPEAKS THE SESSION'S LANGUAGE. `statusTallyText` builds the words a window
  // prints, and it reads the same `lang` the terminal does: otherwise an English window beside a
  // Chinese terminal would be showing two languages for one conversation.
  try { setStatusLang(cfg.lang); } catch { /* an unknown language falls back to English */ }
  if (maxRetries !== undefined) cfg.maxRetries = maxRetries;
  if (!cfg.apiKey) {
    console.error('hncode: no api_key configured. Set HNCODE_API_KEY or configure a provider first. Run `hncode doctor config` to check.');
    return EXIT.CONFIG;
  }
  const messages = [];
  // Same layering as the TUI: built-in prompt first, then the user's own
  // system_prompt override if any, then the /personal notes, then calm mode.
  let sysText = (cfg.systemPrompt && String(cfg.systemPrompt).trim()) || SYSTEM_PROMPT;
  // The inline-reasoning instruction, only for a model with no reasoning channel of its
  // own: the same rule the TUI applies (see needsThinkingTags).
  if (needsThinkingTags(cfg)) sysText += '\n\n' + THINKING_TAGS_INSTRUCTION;
  // PLAN MODE: the SAME two halves the terminal applies: the instruction that asks for a plan
  // block, and the tool filter that removes the ability to make the changes first. The filter
  // alone leaves the model writing prose about a plan nobody can approve; the instruction alone
  // leaves it free to edit.
  if (cfg.plan) {
    sysText += '\n\n' + PLAN_MODE_INSTRUCTION;
    if (cfg.planInstructions && String(cfg.planInstructions).trim()) {
      sysText += '\n\n' + String(cfg.planInstructions).trim();
    }
    // Read-only tools only. `undefined` would mean "every tool", so an empty filter is not
    // an option here.
    cfg.toolFilter = ['Read', 'Grep', 'Glob'];
  }
  const personal = readPersonalPrompt(cfg.workspace);
  if (personal) sysText += '\n\n' + personal;
  const memory = readMemory(cfg.workspace);
  if (memory) sysText += '\n\n' + memory;
  messages.push({ role: 'system', content: sysText });
  if (session && session.messages) {
    // THE WHOLE HISTORY, the same one the terminal hands its Agent.
    //
    // This used to take only the last 30 messages. That number came from nowhere and it was
    // WRONG in both directions: it silently dropped 700 messages of context the window was
    // nowhere near full of, and it could not help a session that was actually too big, because
    // the one oversized result that made it too big was still inside the 30. Deciding how much
    // history fits is the agent's job: it measures the window and compacts at a threshold: 
    // and a second, smaller cap here only made the two disagree.
    //
    // System messages are dropped: the fresh one above is authoritative.
    const hist = session.messages.filter((m) => m && m.role !== 'system');
    // A session persisted mid-step can end with an assistant message whose tool results were
    // never appended; sending it before the user message is a 400.
    while (hist.length && hist[hist.length - 1].role === 'assistant'
      && Array.isArray(hist[hist.length - 1].toolCalls) && hist[hist.length - 1].toolCalls.length) hist.pop();
    for (const m of hist) messages.push(m);
  }
  // THE PROMPT ITSELF. This used to never be pushed: -p sent only the resumed
  // history and the system message, so a fresh session answered nothing the
  // user asked and a resumed one answered nothing new.
  // IMAGES TRAVEL AS STRUCTURED PARTS, not as paths in the text. A pasted screenshot has no path
  // the model can open, and a path to a PNG only helps if the model thinks to call ReadMediaFile;
  // an attachment is what the provider expects and what the window means by pasting one.
  const imageParts = Array.isArray(images) ? images : [];
  if (imageParts.length) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        ...imageParts.map((m) => ({ type: 'image', mimeType: m.mimeType || 'image/png', data: m.data })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: prompt });
  }
  // THE CLOCK, AS PART OF THE REQUEST AND NOT OF THE CONVERSATION.
  //
  // A model has no clock of its own, so the current local time rides along with the turn:
  // "yesterday", "this morning" and "run it at nine" are unanswerable without it. It is a SYSTEM
  // message, which is the difference between a note about the turn and something the person said: 
  // as a user message it was drawn in the transcript as the person's words and the model quoted
  // it back. It can be turned off: the stamp carries the machine's zone, which is a fingerprint
  // as well as a convenience.
  // ONE SWITCH EACH: the clock and the place are separate facts, and a reader may want the date without sending
  // the machine's whereabouts on every request.
  // THE BLOCK IS ALWAYS SENT. The clock and the place have their own switches, but the affinity
  // does not: every level is an instruction, so there is no state in which it contributes nothing.
  // Gating the whole block on the two switches would have dropped the affinity whenever a reader
  // turned off the clock: a setting about privacy silently changing how the agent writes.
  {
    const { envBlock } = await import('./agent.js');
    const { AFFINITY_INSTRUCTIONS } = await import('./tui.js');
    // APPENDED TO THE USER'S OWN MESSAGE, in the tagged form harnesses use for environment
    // facts. A system message between the user's line and the request reads as a fresh
    // instruction, and the model answers it instead of the question.
    const env = envBlock({
      time: cfg.injectTime !== false,
      place: cfg.injectPlace !== false,
      affinity: AFFINITY_INSTRUCTIONS[cfg.affinity] || AFFINITY_INSTRUCTIONS.friendly,
    });
    const last = messages.length - 1;
    if (env && last >= 0 && messages[last] && messages[last].role === 'user') {
      const m = messages[last];
      if (typeof m.content === 'string') {
        messages[last] = { ...m, content: `${m.content}${env}` };
      } else if (Array.isArray(m.content)) {
        // An image message carries structured parts; the block becomes one more text part.
        messages[last] = { ...m, content: [...m.content, { type: 'text', text: env.trim() }] };
      }
    }
  }
  if (session && session._unrecoverable) {
    process.stderr.write(
      `hncode: session ${session.id} has no readable history (its file is damaged). `
      + 'Starting a new session; the old file is untouched.\n',
    );
    session = null;
  }
  const saved = session || { id: sess.newId(), title: sess.titleFromPrompt(prompt), workspace: path.resolve(process.cwd()), model: cfg.model, createdAt: Date.now(), messages: [] };
  // THE ARRAY THE SESSION SAVES IS THE ONE THE AGENT APPENDS TO.
  //
  // `saved.messages` used to keep whatever the session file held, because nothing ever pointed
  // it at the array this run builds. Every headless turn therefore wrote the OLD transcript back
  // over the file at the end: the reply was printed and then lost, and the next `--continue`
  // resumed a conversation that never contained it.
  // THE CLOCK IS NOT PART OF THE CONVERSATION. It was pushed into the request as a system
  // message, and saving the array as it stood kept it: every later turn would replay a time
  // that had already passed, and the transcript would show a clock nobody typed.
  // TWO THINGS TO REMOVE, and they are removed for the same reason: neither is part of the
  // conversation. `_timestamp` was a message of its own; the env block is text appended to the
  // user's line on the way out. Saving either replays a passed moment on every later turn.
  const { stripEnvBlock } = await import('./agent.js');
  saved.messages = messages
    .filter((m) => !m || !m._timestamp)
    .map((m) => (m && m.role === 'user' && typeof m.content === 'string'
      ? { ...m, content: stripEnvBlock(m.content) }
      : m));
  const tracker = createRunTracker();
  const startedAt = Date.now();
  let fatal = null;

  // ASKUSERQUESTION OVER STDIO. The tool calls `cfg.askQuestion(questions, ctx)` and blocks
  // until it resolves; without this callback it fails with a message telling the model to ask in
  // plain text, which a GUI could not render as choices either. Same request/reply shape as an
  // approval, carrying the questions rather than a tool name.
  if (frontEnd) {
    cfg.askQuestion = async (questions) => {
      const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      process.stdout.write(JSON.stringify({ type: 'question-request', id, questions }) + '\n');
      const answers = await readAnswers(id);
      // The tool reads `result.answers`, so the map has to be wrapped: returning the bare map
      // made every answer look like a dismissal. A dismissed question stays an empty map, never
      // a vote for the first option.
      return { answers: answers || {} };
    };
  }

  // THE TWO NUMBERS THE STATUS LINE NEEDS, counted here because only this event stream sees them.
  // `stepCount` is model rounds in THIS run. `tokTimes` holds one arrival timestamp per output
  // token: the same measure the terminal's meter uses: a rate over the last couple of seconds,
  // not an average since the run began, because an average says what the run did rather than
  // whether it is moving now.
  let stepCount = 0;
  const tokTimes = [];
  // The last rate MEASURED, kept so it survives the turn that produced it.
  let lastTokRate = 0;
  const RECENT_MS = 2000;
  const recentTokRate = (times) => {
    if (!times.length) return 0;
    const now = Date.now();
    while (times.length && now - times[0] > RECENT_MS) times.shift();
    if (times.length < 2) return 0;
    return times.length / (Math.max(1, now - times[0]) / 1000);
  };

  const agent = new Agent({
    cfg,
    messages,
    // THE THREE THINGS THAT NEED A PERSON. Without a front end asking for them, headless runs
    // keep their old behaviour: tools run approved, and AskUserQuestion fails with a message
    // telling the model to ask in plain text instead of silently getting an empty answer.
    onApproval: frontEnd ? async (toolName, args) => {
      // THE MODE IS A DECISION, NOT A PROMPT. `ask` vs `yolo` vs `auto` is answered by the same
      // module the terminal uses, so the two front ends cannot disagree about what runs unattended.
      const verdict = decideApproval({ mode: permissionMode, toolName, args, rules: cfg.permissions });
      if (verdict === 'allow') return true;
      if (verdict === 'deny') return false;
      const id = `ap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      process.stdout.write(JSON.stringify({ type: 'approval-request', id, name: toolName, args }) + '\n');
      const approved = await readApproval(id);
      if (approved === null) return false;
      return approved;
    } : undefined,
    // Uncapped: run until the model finishes (see agent.js).
    onEvent: (e) => {
      trackEvent(tracker, e);
      if (e.type === 'error') fatal = (e.error && e.error.message) || String(e.error);
      // THE METER FOLLOWS WHAT STREAMS. `step_start` opens a round; `data` and `think` chunks are
      // output tokens (reasoning is output too, and counting only prose made a thinking model
      // report zero while it was working). The timestamps are pruned by `recentTokRate`.
      if (e.type === 'step_start') stepCount += 1;
      if ((e.type === 'data' || e.type === 'think') && e.text) {
        const n = Math.max(1, Math.min(64, Math.ceil(String(e.text).length / 4)));
        for (let i = 0; i < n; i++) tokTimes.push(Date.now());
      }
      if (format === 'stream-json' || format === 'json') {
        // `json` mode keeps stdout clean for the final envelope, so events go to
        // stderr there. `stream-json` is the streaming contract: one event/line.
        if (format === 'stream-json') {
          const line = { type: e.type };
          // THE CONTEXT GAUGE IS PART OF THE STREAM NOW.
          //
          // It used to be dropped as a TUI-only display detail, which meant a GUI had no way to
          // show how full the window was: the one number a long session most needs. It carries
          // two integers and goes out at most once per model call.
          if (e.type === 'context') { line.tokens = e.tokens; line.max = e.max; line.breakdown = e.breakdown; }
          if (e.text) line.text = e.text;
          if (e.name) line.name = e.name;
          if (e.args) line.args = e.args;
          if (e.id) line.id = e.id;
          if (e.content != null) line.content = e.content;
          // The edit diff is what a window renders; without it the tool card shows only a summary.
          // The LINE COUNTS come from the same differ that draws them, so the card's +N/-M is the
          // real change rather than a count of every old line against every new one.
          if (e.editDiff) {
            line.editDiff = e.editDiff;
            try {
              const rows = editDiffRows(e.editDiff);
              let add = 0;
              let del = 0;
              for (const row of rows) { if (row.type === 'add') add++; else if (row.type === 'del') del++; }
              line.editDiff.counts = { add, del };
            } catch { /* a malformed diff still renders its raw text */ }
          }
          // Whether this call FAILED, decided once here by the same predicate the terminal uses.
          // A window that re-guesses from the text gets the list subtly wrong (a refused edit
          // rendered as a success), so the answer travels with the event instead.
          if (e.type === 'tool_result') {
            const text = e.content != null ? e.content : e.text;
            line.failed = isFailureResult(text, e.name);
          }
          if (e.spilled) line.spilled = e.spilled;
          if (e.media) line.media = e.media;
          // THE STATUS LINE IS WRITTEN ONCE, IN THE TERMINAL'S OWN WORDS.
          //
          // A window has no tok/s meter and no step counter of its own, and re-deriving them here
          // would mean a second translation of "3 turns | 12 steps | 41 tok/s" that could disagree
          // with the terminal's. `statusTallyText` builds the sentence through the i18n table, so
          // it arrives already in the user's language and both front ends print the same thing.
          // Two events carry it because they are the two moments the numbers change: a new step
          // and a new usage report.
          if (e.type === 'step_start' || e.type === 'usage') {
            // THE LAST MEASUREMENT SURVIVES THE TURN, the same as the terminal. The window is
            // pruned as it goes, so the final events of a turn reported nothing and the figure
            // vanished exactly when the turn finished.
            try {
              const rate = recentTokRate(tokTimes);
              if (rate > 0) lastTokRate = rate;
              line.status = statusTallyText({ rounds: saved.rounds || 0, steps: stepCount, tokRate: lastTokRate });
            }
            catch { /* a missing figure must not drop the event */ }
          }
          // Status events carry their data in event-specific fields. Forwarding only the
          // type made the desktop's todo list, usage panel and compaction notices empty.
          for (const key of [
            'todos', 'usage', 'total', 'before', 'after', 'kept', 'dropped', 'keep', 'elided',
            'elidedBytes', 'keptBytes', 'attempt', 'reason', 'round', 'waiting',
            // THE CONTEXT EVENT CARRIES THREE FIELDS, and all three are needed: `tokens` and
            // `max` drive the desktop's gauge (which HIDES ITSELF when max is unknown, so a
            // stripped `max` meant the ring never appeared at all), and `breakdown` is the
            // per-category split its panel shows. The same omission left the stats panel
            // printing a bare ": / ?" for the context row.
            'tokens', 'max', 'breakdown',
            'sessionId', 'error', 'chunk',
          ]) {
            if (e[key] !== undefined) line[key] = e[key];
          }
          process.stdout.write(JSON.stringify(line) + '\n');
        }
      } else if (e.type === 'data') {
        process.stdout.write(e.text);
      }
    },
  });
  activeAgent = agent;
  // THE GOAL TOOL HAS TO WORK HEADLESS. Its store lives in the TUI, so without an install here
  // the desktop's Goal calls read and wrote an empty default: `status` always answered "No goal
  // is set", `set` looked like it worked and nothing was stored, and the desktop could never see
  // an objective the agent gave itself. The session record owns the field: it is what a resume
  // reads back: and a set or clear is saved immediately so the value outlives this process.
  installGoalStore({
    get: () => String(saved.objective || ''),
    set: (goal, owner) => {
      saved.objective = String(goal || '');
      saved.goalOwner = owner === 'user' ? 'user' : 'agent';
      try { sess.saveSession(saved); } catch { /* best-effort */ }
      // THE DESKTOP CANNOT SEE THE SESSION RECORD DIRECTLY, so the change is announced: the
      // window shows the objective the agent is working towards the same way it shows todos.
      process.stdout.write(JSON.stringify({ type: 'goal', goal: saved.objective, owner: saved.goalOwner }) + '\n');
    },
    owner: () => saved.goalOwner || 'agent',
  });
  // STEERING. A line typed while the turn runs lands here instead of stopping the run, and is
  // handed to the agent before its next model call. The poll is what makes it work at all in a
  // headless run: nothing else is reading stdin once a tool is executing.
  const steerTimer = setInterval(() => {
    while (steerInbox.length) {
      const text = steerInbox.shift();
      try { agent.steer(text); } catch { /* an agent that cannot steer simply ignores it */ }
    }
  }, 120);
  if (steerTimer.unref) steerTimer.unref();
  // `--timeout <seconds>`: a wall-clock cap on each turn, so an unattended scripted prompt
  // cannot hang forever on a stuck model or a wedged tool. The timer calls the SAME
  // interrupt() the TUI's Esc uses: it aborts the in-flight request and kills the tool's
  // AbortSignal: rather than process.exit, so the session is still saved and the output is
  // emitted.
  let timedOut = false;
  let timer = null;
  // ARMED PER ROUND, not once for the run. The timer was cleared in the per-turn finally, so after
  // the first round nothing could stop the run: and a goal that keeps restarting would then spend
  // quota with no ceiling at all.
  const armTimeout = () => {
    if (!(timeoutSeconds > 0)) return;
    timer = setTimeout(() => {
      timedOut = true;
      try { agent.interrupt(); } catch { /* best-effort */ }
    }, timeoutSeconds * 1000);
    if (timer.unref) timer.unref();
  };
  // THE GOAL LOOP, headless too.
  //
  // The terminal restarts a turn while an objective is set and unmet; this run did not, so a
  // goal set from the desktop never continued past the first reply. The rules match the
  // terminal's, for the same reasons: never after a failure (that re-spends quota on a request
  // the endpoint refused), never after the user stopped it, never when a message is already
  // queued (that IS the next turn).
  // A CAP, because nobody is watching a headless run. The terminal's loop is bounded only by
  // the user clearing the goal; here a model that never clears would spend quota unattended,
  // so the run stops after this many restarts and leaves the objective set for inspection.
  const GOAL_RESTART_CAP = 25;
  let goalTurns = 0;
  for (;;) {
    armTimeout();
    try {
      await agent.run();
    } finally {
      if (timer) clearTimeout(timer);
    }
    const goalNow = String(saved.objective || '').trim();
    const goalApplies = !!goalNow && !saved.goalPaused && !fatal
      && !agent.stopRequested && !timedOut && !steerInbox.length && goalTurns < GOAL_RESTART_CAP;
    // A FAILED TURN IS NOT RESTARTED, but the goal STAYS ACTIVE: the same rule the terminal applies. Pausing
    // here made the reader run /goal resume after fixing the cause; the goal itself is what they asked for, and
    // a failed round does not take it away.
    if (goalNow && !saved.goalPaused && fatal) {
      process.stderr.write('hncode: goal not restarted — the turn failed. Fix the cause and run again; the goal is still active.\n');
    }
    if (!goalApplies) break;
    goalTurns++;
    // Said out loud: a turn that restarts looks like one that never ended.
    if (format === 'stream-json') {
      process.stdout.write(JSON.stringify({ type: 'goal', goal: goalNow, owner: saved.goalOwner || 'agent', round: goalTurns }) + '\n');
    }
    // `agent.messages` IS this array, so the next model call sees the new message.
    messages.push({
      role: 'user',
      content: [
        'You have an active goal and the turn ended before it was reached.',
        `Goal: ${goalNow}`,
        '',
        'Continue working on it. When the goal is fully met, call the Goal tool with action "clear" so the loop stops; if it is still not met, keep going.',
      ].join('\n'),
    });
  }
  // THE STEER POLL OUTLIVES A TURN, NOT THE RUN. It stopped with the first turn, so every
  // later round of the goal loop accepted a steer into an inbox nothing was reading.
  clearInterval(steerTimer);
  // MCP stdio children were spawned for this run; kill them now it is over.
  try {
    const mcp = await import('./mcp.js');
    mcp.disconnectAll(mcp.getLiveConnections());
  } catch { /* best-effort */ }
  // THE COST AND USAGE TRAVEL WITH THE SESSION.
  //
  // The agent accumulates them for the run and nothing wrote them down, so the window's stats
  // panel and cost row read zeros for every headless session: the numbers existed and were
  // discarded. This is written once, after the loop, so a goal that continued counts as ONE
  // round of the conversation: which is what the user started.
  //
  // THE TODO LIST IS SESSION STATE TOO. The terminal keeps it on `session.todos` and restores its
  // panel from there; a headless run kept it only in memory, so the window's panel was filled by
  // the live `todos` event during a turn and then read as empty the moment the conversation was
  // reopened: the plan vanished exactly when someone came back to look at it.
  if (Array.isArray(agent.ctx && agent.ctx.todoState)) saved.todos = agent.ctx.todoState.slice();
  if (agent.usage && typeof agent.usage === 'object') saved.usage = agent.usage;
  // THE LIMIT TOO, not just the count. `ctxTokens` alone is a numerator with no denominator: the
  // window's ring hides itself when the cap is 0, so every session opened from the rail had no
  // gauge at all: the one figure that makes the count mean anything was never stored.
  const storedMax = Number(cfg.maxContextTokens) || Number(saved.ctxMax) || 0;
  if (storedMax > 0) saved.ctxMax = storedMax;
  if (Number.isFinite(agent.ctxReportedTokens) && agent.ctxReportedTokens > 0) {
    saved.ctxTokens = agent.ctxReportedTokens;
    saved.ctxReportedOnce = true;
  }
  // THE BREAKDOWN TRAVELS WITH THE SESSION TOO. Without it the window's context panel had nothing
  // to draw for any conversation that was not mid-turn: the numbers were computed at every step
  // and dropped when the process exited.
  if (agent.ctxBreakdown && typeof agent.ctxBreakdown === 'object') saved.ctxBreakdown = agent.ctxBreakdown;
  saved.rounds = (Number(saved.rounds) || 0) + 1;
  saved.lastTurnMs = Date.now() - startedAt;
  // THE RATE SURVIVES THE TURN. It was computed only while tokens were arriving, so the status
  // row lost `N tok/s` the moment a turn ended and the reader could never see how fast it had
  // gone. Recording it with the session is what lets both front ends print it afterwards.
  //
  // THE WHOLE TURN, NOT THE LAST FEW SECONDS. `recentTokRate` prunes its window as it goes, so by
  // the time a turn ends the window can be empty: it would report nothing for the turn that just
  // finished. The average over the turn is also the figure a reader means by "how fast did that
  // go".
  try {
    if (tokTimes.length > 1) {
      const span = Math.max(1, (Date.now() - tokTimes[0]) / 1000);
      const rate = tokTimes.length / span;
      if (rate > 0) saved.tokRate = Math.round(rate);
    }
  } catch { /* a missing figure is not a failed save */ }
  // WRITE THE SESSION BEFORE THE TITLE. The title is a decoration and the conversation is the
  // work: a naming request that hangs, or a process killed while it was in flight, must not cost
  // the reader the turn they just watched. Saving twice: once now, once after the title: is
  // cheap, and the second write only adds the name.
  sess.saveSession(saved);
  // AUTOMATIC NAMING, headless too. The terminal asks the model for a 3-7 word title after the
  // first turn; the desktop never did, so every session it drove stayed on the 20-character cut
  // of the first prompt. Same prompt, same budget escalation, same guard: the user's own rename
  // always wins, and a naming failure is cosmetic.
  //
  // BUT NOT AFTER AN INTERRUPT. A naming request is a real round trip, and a stopped turn was
  // stopped because the reader did not want to wait: the window kills the process a moment after
  // the interrupt, so the request never came back. An interrupted turn keeps the name it already
  // had, and the next turn names it.
  if (cfg.autoTitle !== false && !saved.title && !agent.stopRequested) {
    try {
      const asked = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 400);
      if (asked) {
        const { LLM } = await import('./llm.js');
        const TITLE_PROMPT = 'You name coding-agent sessions. Reply with ONLY the title: one line, 3 to 7 words, sentence case (capitalize only the first word and proper nouns), at most 50 characters. No quotes, no trailing punctuation, no "Title:" label, no explanation.';
        for (const budget of [64, 256]) {
          const llm = new LLM({ ...cfg, temperature: 0.2, maxOutputTokens: budget });
          const got = await llm.requestText([
            { role: 'system', content: TITLE_PROMPT },
            { role: 'user', content: 'The entry message is:\n' + asked },
          ], { noReasoning: true, noTools: true });
          const title = String(got || '').replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '').slice(0, 50);
          if (title) { saved.title = title; break; }
          if (got === null) break;
        }
      }
    } catch { /* a failed naming request is cosmetic */ }
  }
  sess.saveSession(saved);

  const reply = finalReply(messages, tracker.text);
  const result = buildResult({
    reply,
    toolCalls: tracker.toolCalls,
    files: tracker.files,
    error: fatal || (tracker.errors.length ? tracker.errors[tracker.errors.length - 1] : null),
    stopped: !!agent.stopRequested,
    durationMs: Date.now() - startedAt,
    model: cfg.model,
    sessionId: saved.id,
    timedOut,
  });

  if (format === 'json') {
    // Exactly one JSON object on stdout, so `| jq` / `tail -1` works.
    process.stdout.write(resultLine(result) + '\n');
  } else if (format === 'stream-json') {
    // A terminating event tells a streaming reader the run is over and carries
    // the same envelope, so both formats end with a `result` record.
    process.stdout.write(resultLine(result) + '\n');
  } else {
    process.stdout.write('\n');
  }
  return exitCodeFor(result, false);
}

// ---- TUI dispatch ----
async function startTui(opts) {
  const { startTUI } = await import('./tui.js');
  await startTUI(opts);
}

function loadOrCreateSession(opts, cfg) {
  let session = null;
  // NOTE: these keys must match what parseArgs actually produces: `--continue`
  // yields `args.continue` (not `args.cont`), and `--resume <id>` is normalised
  // to `args.session`. Reading the wrong key silently fell through to "create a
  // new session", which is why --continue looked like it started a fresh one.
  const sessionArg = opts.session;
  const wantsSession = typeof sessionArg === 'string' || sessionArg === true || !!opts.sessionId;
  const wantsContinue = !!(opts.continue || opts.cont);
  if (wantsSession) {
    const id = typeof sessionArg === 'string' ? sessionArg : opts.sessionId;
    if (id) session = sess.loadSession(id) || null;
  } else if (wantsContinue) {
    // --continue: get the most recent session for THIS directory that has messages.
    // Empty shells are created on every launch, so we skip them to find real conversations.
    session = sess.latestSession(process.cwd(), undefined, { skipEmpty: true });
  }
  // A session whose file could not be parsed OR recovered comes back marked, with no
  // messages. Resuming it would present an empty conversation that still looks like the
  // old one, and the first save would write that emptiness over the file. Start fresh and
  // say why, rather than letting the user type into a session that has already lost its
  // history. The damaged file stays on disk, so nothing is destroyed by refusing.
  if (session && session._unrecoverable) {
    process.stderr.write(
      `hncode: session ${session.id} has no readable history (its file is damaged). `
      + 'Starting a new session; the old file is untouched.\n',
    );
    session = null;
  }
  if (!session) {
    session = { id: sess.newId(), title: '', workspace: path.resolve(process.cwd()), model: cfg.model, createdAt: Date.now(), messages: [] };
  } else {
    // CRITICAL: Update session model to match current config!
    // This prevents using stale model ID from old sessions.
    session.model = cfg.model;
  }
  return session;
}



export async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { printHelp(); return 0; }
  if (args.version) { console.log(VERSION); return 0; }

  // subcommands
  const [cmd, sub] = args.positional;
  if (cmd) {
    if (cmd === 'doctor' && !sub) { return await cmdDoctorEnv(); }
    const handler = SUBCOMMANDS[cmd];
    if (handler) {
      // A `{ needsArgs, run }` entry wants the parsed flags as well as the positional path: the one thing a
      // module-level table cannot close over, because `args` lives in this function.
      if (typeof handler === 'object' && typeof handler.run === 'function') {
        return await handler.run(args.positional[1], args);
      }
      // A NESTED table (`mcp serve`) needs the flags too, for `--stdio`, `--http` and the
      // workspace: the sub-handler is called with the rest of the positional path AND the
      // parsed flags.
      if (sub !== undefined) {
        const h2 = handler[sub];
        if (h2) return await h2(args.positional[2], args);
        printHelp(); return 1;
      }
      if (typeof handler === 'function') return await handler(args.positional[1]);
      printHelp(); return 0;
    }
    console.error(`unknown command: ${cmd}`);
    return 1;
  }

  const baseCfg = resolveConfig();
  const cfg = resolveModelArg(baseCfg, args.model);

  // Plugins are normally loaded by bootstrap (bin/hncode) BEFORE this module is
  // imported, because symbol patching has to register targets before the patched
  // modules load. Only load them here when bootstrap did NOT already do it (e.g.
  // index.js imported directly, or a test), so tools/commands still appear in
  // both modes without a second load tripping "tool already registered".
  try {
    const { pluginsAlreadyLoaded } = await import('./bootstrap.js');
    if (cfg.pluginDir && !pluginsAlreadyLoaded() && !globalThis.__hncodePluginsLoaded) {
      const { loadPlugins } = await import('./plugin.js');
      await loadPlugins(cfg.pluginDir);
      globalThis.__hncodePluginsLoaded = true;
    }
  } catch (e) {
    console.error('[hncode] plugin load step failed, continuing without plugins:', e && e.message);
  }

  // Connect configured MCP servers and register their tools.
  //
  // This is a FUNCTION rather than an inline block because the two modes want
  // different timing:
  //   * headless (`-p`) MUST wait: the prompt runs immediately and its model
  //     request has to see the MCP tools in the tool list.
  //   * the TUI must NOT wait: connecting can take seconds (8s per wedged
  //     server), and blocking the first paint for that is unacceptable. The TUI
  //     starts this in the background and reports the result as a notice.
  // Failures are reported but never fatal: an unreachable server must not stop
  // the session from starting.
  const connectMcp = async (mcpOpts = {}) => {
    if (cfg.mcp === false) return { servers: [], toolCount: 0 };
    try {
      const mcp = await import('./mcp.js');
      const { API } = await import('./plugin.js');
      const mcpCfg = mcp.loadMcpConfig(cfg.workspace);
      if (!Object.keys(mcpCfg.servers).length) return { servers: [], toolCount: 0 };
      const res = await mcp.connectAll(mcpCfg, (spec) => API.registerTool(spec), mcpOpts);
      mcp.setLiveConnections(res.servers);
      if (process.env.HNCODE_MCP_VERBOSE === '1') {
        for (const s of res.servers) {
          console.error(s.ok ? `[hncode-mcp] ${s.name}: ${s.toolCount} tool(s)` : `[hncode-mcp] ${s.name}: ${s.error}`);
        }
      }
      return res;
    } catch (e) {
      console.error(`hncode: MCP setup failed: ${e.message}`);
      return { servers: [], toolCount: 0 };
    }
  };

  // A PROMPT FROM A FILE, for a caller that cannot pass one on the command line.
  //
  // Windows caps a command line at about 32k characters, and the desktop passes the message as
  // an argv entry: a long paste was refused by the shell or silently truncated. Reading a file
  // sidesteps the limit and every quoting rule with it.
  if (!args.prompt && typeof args['prompt-file'] === 'string' && args['prompt-file']) {
    try {
      args.prompt = fs.readFileSync(args['prompt-file'], 'utf8');
    } catch (e) {
      process.stderr.write(`hncode: cannot read --prompt-file: ${e.message}\n`);
      return EXIT.CONFIG;
    }
  }
  // --image <path>, repeatable. Read here so a bad path fails with its name, before a turn is
  // spent on a request that would have gone out without the picture.
  const promptImages = [];
  for (const p of (Array.isArray(args.image) ? args.image : (args.image ? [args.image] : []))) {
    try {
      const buf = fs.readFileSync(p);
      const ext = path.extname(p).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
        : ext === '.gif' ? 'image/gif'
        : ext === '.webp' ? 'image/webp'
        : 'image/png';
      promptImages.push({ mimeType: mime, data: buf.toString('base64') });
    } catch (e) {
      process.stderr.write(`hncode: cannot read --image ${p}: ${e.message}\n`);
      return EXIT.CONFIG;
    }
  }
  if (args.prompt) {
    // headless prompt: MCP must be live BEFORE the request goes out.
    const format = args['output-format'];
    if (!isValidFormat(format)) {
      console.error(`hncode: unknown --output-format "${format}". Use one of: ${FORMATS.join(', ')}.`);
      return EXIT.CONFIG;
    }
    await connectMcp();
    let session = null;
    if (args.session) session = typeof args.session === 'string' ? sess.loadSession(args.session) : sess.latestSession(undefined, undefined, { skipEmpty: true });
    else if (args.continue) session = sess.latestSession(undefined, undefined, { skipEmpty: true });
    // PLAN MODE COMES FROM THE SESSION RECORD, and --plan can turn it on. A window that set it
    // on the session and then sent a turn must get a read-only run; the record keeps the answer
    // for the next turn without the flag being repeated.
    cfg.plan = !!(args.plan || (session && session.plan));
    // --timeout / --retries are validated here so a typo fails loudly instead of
    // being parsed as NaN and silently ignored.
    const timeoutSeconds = args.timeout !== undefined ? Number.parseInt(String(args.timeout), 10) : 0;
    if (args.timeout !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1)) {
      console.error(`hncode: --timeout needs a positive integer (seconds), got "${args.timeout}".`);
      return EXIT.CONFIG;
    }
    const maxRetries = args.retries !== undefined ? Number.parseInt(String(args.retries), 10) : undefined;
    if (args.retries !== undefined && (!Number.isInteger(maxRetries) || maxRetries < 0)) {
      console.error(`hncode: --retries needs a non-negative integer, got "${args.retries}".`);
      return EXIT.CONFIG;
    }
    // THE MODE COMES FROM THE FLAGS. `--auto` and `-y` were parsed and then dropped: `runPrompt`
    // never received them, and the approval callback tested `cfg.auto`: a key `config.js` does not
    // define, so it was always undefined. A window that passed `--auto` still got an approval request
    // for every tool call, which is the opposite of what the mode promises.
    return runPrompt({
      cfg, prompt: args.prompt, format, session, modelArg: args.model, timeoutSeconds, maxRetries, images: promptImages,
      permissionMode: args.auto ? 'auto' : args.yolo ? 'yolo' : 'ask',
      // `--approval` is the switch a front end passes when it can answer: it turns on the
      // approval dialog, the AskUserQuestion dialog and the steer channel together, because a
      // program that can answer one of them can answer all three.
      frontEnd: !!args.approval,
    });
  }

  if (!process.stdout.isTTY) {
    console.error('hncode: interactive mode requires a TTY. Use `hncode -p "prompt"` for non-interactive use.');
    return EXIT.FAILURE;
  }

  const opts = {
    cfg,
    sessionFlag: args.session,
    sessionId: typeof args.session === 'string' ? args.session : null,
    cont: !!args.continue,
    yolo: !!args.yolo,
    auto: !!args.auto,
    plan: !!args.plan,
    addDirs: args['add-dir'] || [],
    // Remote control: expose a local socket so a script can queue a prompt or
    // query status on the running session (see ci.js).
    control: args.control === true ? '' : (typeof args.control === 'string' ? args.control : null),
    // MCP runs in the BACKGROUND once the TUI is up (see startTUI): connecting
    // can take seconds and must not delay the first paint.
    mcpConnect: connectMcp,
    session: loadOrCreateSession(args, cfg),
  };
  await startTui(opts);
  return EXIT.OK;
}

// main() is invoked by bin/hncode (the CLI entry point), which imports this module
// and calls main(process.argv.slice(2)) explicitly.