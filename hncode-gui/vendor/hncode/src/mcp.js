// MCP client — connect to Model Context Protocol servers and expose their tools.
//
// The Model Context Protocol is an open JSON-RPC 2.0 standard. A server speaks it
// over stdio (a child process) or HTTP. This module implements the CLIENT side so
// an hncode session can use tools from servers the user configures.
//
// Config (`~/.hncode/mcp.json`, or a per-project `<workspace>/.hncode/mcp.json`):
//
//   {
//     "mcpServers": {
//       "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
//       "remote":     { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } }
//     }
//   }
//
// Lifecycle, per the spec:
//   1. start the transport
//   2. `initialize`                 (protocolVersion + clientInfo) -> capabilities
//   3. `notifications/initialized`
//   4. `tools/list`                 -> tool definitions
//   5. `tools/call`                 -> per invocation
//
// Discovered tools are registered through plugin.registerTool() so they reach the
// model with no changes to the toolbelt, the agent loop, or the LLM adapters.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';

// The protocol revisions this client speaks, newest first.
//
// The version used to be pinned to '2024-11-05'. That is still understood by most
// servers, but a server that only speaks a newer revision rejects the handshake outright,
// and the client had no way to try the next one. The handshake now OFFERS this list and
// the server picks — or names the one it wants, which is then used for the rest of the
// session.
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

// The revision sent in `initialize` when the server has not told us otherwise. The
// newest is tried first, because a server that supports only the old one will say so in
// its reply and the client then falls back.
export const PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const CLIENT_INFO = { name: 'hncode', version: '0.8.2' };


// How long a server gets to complete the initialize + tools/list handshake. This
// runs BEFORE the TUI opens, so it is deliberately short: a wedged server should
// cost a few seconds, not the 30s a tool call is allowed.
export const CONNECT_TIMEOUT_MS = 8_000;

// Live connections made at startup, shared by every consumer of the MCP client
// (the CLI startup and the TUI's /mcp). Kept in this module rather than passed
// around so the status view can always see the real state.
let liveConnections = [];

// ---- elicitation ------------------------------------------------------------
//
// A server may ask the READER a question — one form: text, boolean, or a pick from an enum.
// The MCP spec calls this elicitation. The form is handed to the front end through a hook, and
// the answer comes back the same way; the hook is a property, not an import, because the TUI,
// the resident server and a headless run each have a different thing to show a form with.

/**
 * The active elicitation hook: `async (req) => result`.
 *
 * `req` is `{ server, message, requestedSchema }` exactly as the spec frames it. The hook returns
 * `{ action: 'accept', content } | { action: 'decline' } | { action: 'cancel' }` — or null, which
 * answers the server with `cancel` too. A hook that throws is a cancelled form, never a crash.
 */
export let elicitationHook = null;

export function setElicitationHook(fn) { elicitationHook = typeof fn === 'function' ? fn : null; }

/**
 * How long a server's question stays open.
 *
 * A READER question, so it is long by design: a form the reader is reading at their own pace must
 * not time out under them. Fifteen minutes covers reading a schema, thinking, and answering; past
 * that the server is told `cancel` rather than being left hanging forever.
 */
export const ELICITATION_TIMEOUT_MS = 15 * 60_000;

/** Answer a server's `elicitation/create` with whatever the front end's hook returns. */
async function handleElicitation(state, msg) {
  const params = (msg.params && typeof msg.params === 'object') ? msg.params : {};
  const req = {
    server: state.name || '',
    message: String(params.message || ''),
    requestedSchema: params.requestedSchema || {},
  };
  let result;
  try {
    result = elicitationHook
      ? await Promise.race([
          elicitationHook(req),
          new Promise((r) => setTimeout(() => r({ action: 'cancel' }), ELICITATION_TIMEOUT_MS)),
        ])
      : { action: 'cancel' };
  } catch { result = { action: 'cancel' }; }
  // NORMALISED: the hook may omit content on accept, or return an unknown action. The spec's three
  // actions are the only ones a server can read; anything else is a cancel so the server never
  // waits on a malformed answer.
  const action = (result && ['accept', 'decline', 'cancel'].includes(result.action)) ? result.action : 'cancel';
  const reply = { jsonrpc: '2.0', id: msg.id, result: { action, ...(action === 'accept' ? { content: result.content || {} } : {}) } };
  try { writeMessage(state, reply); } catch { /* transport closed: the server is gone, nothing to answer */ }
}

export function setLiveConnections(conns) { liveConnections = conns || []; }
export function getLiveConnections() { return liveConnections; }

export function globalMcpFile() {
  return process.env.HNCODE_MCP_FILE || path.join(os.homedir(), '.hncode', 'mcp.json');
}
export function projectMcpFile(workspace) {
  return path.join(workspace || process.cwd(), '.hncode', 'mcp.json');
}

// Merge global + project server definitions (project wins on a name clash).
// Returns { servers: {name: def}, errors: [string] }. Never throws.
//
// Project-scope defs are tagged `_project: true`. They spawn whatever command the
// REPO's .hncode/mcp.json names, so a cloned repository would otherwise get
// arbitrary code execution the moment hncode opens the workspace; connectAll
// refuses them without an explicit approval (see the gate there).
//
// THE KEY NAMES DIFFER BETWEEN CLIENTS, so all of them are read:
//   mcpServers   Claude Desktop, Cursor, Claude Code, most of the ecosystem
//   servers      VS Code and a few others
//   mcp_servers  the snake_case spelling some tools write
// A file may hold more than one of them; they are merged, first spelling wins on a
// name clash.
const SERVER_KEYS = ['mcpServers', 'servers', 'mcp_servers'];

export function loadMcpConfig(workspace) {
  const out = { servers: {}, errors: [] };
  const projectFile = workspace ? path.resolve(projectMcpFile(workspace)) : null;
  const files = workspace ? [globalMcpFile(), projectMcpFile(workspace)] : [globalMcpFile()];
  const seen = new Set();
  for (const f of files) {
    const abs = path.resolve(f);
    const isProject = projectFile != null && abs === projectFile;
    if (seen.has(abs)) continue;
    seen.add(abs);
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    let doc;
    try { doc = JSON.parse(text); } catch (e) { out.errors.push(`${abs}: invalid JSON (${e.message})`); continue; }
    const servers = {};
    for (const key of SERVER_KEYS) {
      const group = doc && doc[key];
      if (!group || typeof group !== 'object') continue;
      for (const [name, def] of Object.entries(group)) {
        if (!servers[name]) servers[name] = def;
      }
    }
    for (const [name, def] of Object.entries(servers)) {
      if (!def || typeof def !== 'object') { out.errors.push(`${abs}: server "${name}" must be an object`); continue; }
      // The transport may be named explicitly: `type: "http"`, `"sse"`,
      // `"streamable-http"` or `"stdio"`. A `url` with no type is a streamable-HTTP
      // server unless it says otherwise.
      const normalised = normaliseServerDef(def);
      if (!normalised.command && !normalised.url) {
        out.errors.push(`${abs}: server "${name}" needs "command" or "url"`);
        continue;
      }
      out.servers[name] = { ...normalised, _source: abs, ...(isProject ? { _project: true } : {}) };
    }
  }
  return out;
}

// The transport a server definition names, normalised to one of three words.
//
// "http" and "streamable-http" are the same thing (the newer transport). "sse" is the
// older one: the client opens a GET stream and POSTs its messages to a separate
// endpoint the server hands back. A definition with a `url` and no `type` is
// streamable-HTTP, which is what every current client writes.
export function transportOf(def) {
  const t = String((def && (def.type || def.transport)) || '').toLowerCase();
  if (t === 'sse' || t === 'sse-server') return 'sse';
  if (t === 'stdio' || t === 'command') return 'stdio';
  if (t === 'http' || t === 'streamable-http' || t === 'streamablehttp') return 'http';
  return def && def.url ? 'http' : 'stdio';
}

// A server definition with its transport and its arguments in the shape the code uses.
export function normaliseServerDef(def) {
  const out = { ...def };
  out._transport = transportOf(def);
  // An `args` that is a STRING is what some clients write for a single argument;
  // the spawn needs an array.
  if (typeof out.args === 'string') out.args = [out.args];
  if (!Array.isArray(out.args)) out.args = out.args ? [out.args] : [];
  // `env` may be a list of "KEY=value" strings in some tools' configs.
  if (Array.isArray(out.env)) {
    const env = {};
    for (const entry of out.env) {
      const i = String(entry).indexOf('=');
      if (i > 0) env[String(entry).slice(0, i)] = String(entry).slice(i + 1);
    }
    out.env = env;
  }
  return out;
}

// ---- JSON-RPC framing -------------------------------------------------------

// A stdio connection: newline-delimited JSON-RPC over the child's stdin/stdout.
// MCP's stdio transport is line-delimited (NOT Content-Length framed — that is
// the LSP convention, and mixing them up is the usual way this breaks).
// Quote one argument for cmd.exe. With `shell: true` the words are re-parsed by
// cmd, so an argument holding `&`/`|`/`<`/`>`/`^` would run a SECOND command of
// its own. Wrapping in quotes neutralizes the metacharacters; embedded quotes
// double, which is cmd's own convention.
function cmdQuoteArg(a) {
  const s = String(a);
  if (s === '') return '""';
  if (!/[\s&|<>()^"%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function createStdioTransport(command, args, opts = {}) {
  const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
  const child = cp.spawn(command, needsShell ? (args || []).map(cmdQuoteArg) : (args || []), {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...(opts.env || {}) },
    cwd: opts.cwd || process.cwd(),
    windowsHide: true,
    // npm-installed shims are `.cmd` on Windows and need a shell to run.
    shell: needsShell,
  });
  const state = {
    child,
    buffer: '',
    nextId: 1,
    pending: new Map(),   // id -> { resolve, reject, timer }
    closed: false,
    stderr: '',
    handlers: [],
  };
  child.stdout.on('data', (d) => {
    state.buffer += d.toString('utf8');
    let i;
    while ((i = state.buffer.indexOf('\n')) >= 0) {
      const line = state.buffer.slice(0, i).trim();
      state.buffer = state.buffer.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }   // ignore non-JSON noise
      handleMessage(state, msg);
    }
  });
  child.stderr.on('data', (d) => { state.stderr = (state.stderr + d.toString('utf8')).slice(-4000); });
  child.on('error', (e) => failAll(state, `server process error: ${e.message}`));
  child.on('close', (code) => { state.closed = true; failAll(state, `server exited (code ${code})`); });
  return state;
}

function handleMessage(state, msg) {
  if (msg.id != null && state.pending.has(msg.id)) {
    const p = state.pending.get(msg.id);
    state.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else p.resolve(msg.result);
    return;
  }
  // A server-initiated REQUEST. Two of them are answered, one is refused:
  //
  //   elicitation/create — the MCP server asking the READER a question (a form: text, boolean,
  //   enum pick). codex renders it as a real form; refusing it made a server that wanted one
  //   piece of information hang or degrade for nothing. The form travels to the front end,
  //   which answers through the same pending slot it already drives for pickers and approvals.
  //
  //   everything else (sampling/createMessage, roots/list) — refused as before. Sampling asks
  //   THIS program to run a model call on the server's behalf, which is a capability we have
  //   deliberately not exposed; a polite "not supported" lets the server fall back.
  if (msg.method && msg.id != null) {
    if (msg.method === 'elicitation/create') {
      handleElicitation(state, msg);
      return;
    }
    try {
      writeMessage(state, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not supported: ${msg.method}` } });
    } catch { /* transport closed */ }
    return;
  }
  for (const h of state.handlers) { try { h(msg); } catch { /* a notification handler must not throw */ } }
}

function failAll(state, reason) {
  for (const [, p] of state.pending) { clearTimeout(p.timer); p.reject(new Error(reason)); }
  state.pending.clear();
}

function writeMessage(state, msg) {
  if (state.closed || !state.child.stdin || state.child.stdin.destroyed) throw new Error('transport closed');
  state.child.stdin.write(JSON.stringify(msg) + '\n');
}

// Send a request and await its reply. `timeoutMs` guards a wedged server.
export function request(state, method, params, timeoutMs = 30_000) {
  const id = state.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error(`${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    state.pending.set(id, { resolve, reject, timer });
    try { writeMessage(state, { jsonrpc: '2.0', id, method, params: params || {} }); }
    catch (e) { state.pending.delete(id); clearTimeout(timer); reject(e); }
  });
}

function notify(state, method, params) {
  try { writeMessage(state, { jsonrpc: '2.0', method, params: params || {} }); } catch { /* best-effort */ }
}

// ---- HTTP transport ---------------------------------------------------------

// Streamable-HTTP transport: one POST per JSON-RPC message. The server may reply
// with JSON or an SSE stream; both are parsed here.
export function createHttpTransport(url, headers) {
  return {
    kind: 'http',
    url,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(headers || {}) },
    sessionId: null,
    nextId: 1,
  };
}

// The OLD SSE transport, still in use by tools that predate streamable-HTTP.
//
// The shape is different and the difference is the whole point of supporting it:
// the client opens a GET and the server keeps THAT connection open, streaming
// server-initiated messages down it. The first event carries the endpoint the client
// must POST its own messages to — a separate URL, usually ending in /messages/.
//
// So a request here is: POST to the endpoint, and WAIT for the reply to come back
// down the open stream. The reply is matched by its JSON-RPC id, which is why the
// stream keeps a map of pending requests instead of answering the POST directly.
export function createSseTransport(url, headers) {
  return {
    kind: 'sse',
    url,
    headers: { accept: 'text/event-stream', ...(headers || {}) },
    endpoint: null,
    pending: new Map(),
    nextId: 1,
    controller: null,
  };
}

// Open the event stream and learn the endpoint the messages go to.
//
// The endpoint event is the first thing on the wire, and everything else waits for
// it. A server that never sends one leaves the transport unable to send anything,
// which is why the open has a timeout: without it a broken server hangs the
// handshake for the whole connect budget.
export async function openSseStream(state, timeoutMs = 10_000) {
  const ctrl = new AbortController();
  state.controller = ctrl;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let settled = false;
  const endpointReady = new Promise((resolve, reject) => {
    state._resolveEndpoint = resolve;
    state._rejectEndpoint = reject;
  });
  try {
    const res = await fetch(state.url, {
      method: 'GET',
      headers: state.headers,
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            handleSseFrame(state, frame);
          }
        }
      } catch { /* the stream ended */ }
    })();
    await endpointReady;
    settled = true;
    return state.endpoint;
  } finally {
    clearTimeout(timer);
    if (!settled) {
      try { ctrl.abort(); } catch { /* already gone */ }
      throw new Error('the SSE server did not announce an endpoint');
    }
  }
}

// One SSE frame: either the endpoint announcement or a JSON-RPC reply.
function handleSseFrame(state, frame) {
  let event = 'message';
  let data = '';
  for (const line of String(frame).split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  if (event === 'endpoint') {
    // The endpoint is often a RELATIVE path; the server's own URL is the base.
    const ep = String(data || '');
    state.endpoint = /^https?:\/\//i.test(ep) ? ep : new URL(ep, state.url).toString();
    if (state._resolveEndpoint) { state._resolveEndpoint(state.endpoint); state._resolveEndpoint = null; }
    return;
  }
  if (!data) return;
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (msg && msg.id != null && state.pending.has(msg.id)) {
    const p = state.pending.get(msg.id);
    state.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  }
}

// Send one message on the SSE transport and wait for its reply on the open stream.
export async function sseRequest(state, method, params, timeoutMs = 30_000) {
  if (!state.endpoint) await openSseStream(state);
  const id = state.nextId++;
  const body = JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} });
  const post = fetch(state.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...state.headers },
    body,
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  });
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error(`the SSE server did not answer "${method}" within ${timeoutMs}ms`));
    }, timeoutMs);
    state.pending.set(id, { resolve, reject, timer });
  });
  await post;
  return reply;
}

export async function httpRequest(state, method, params, timeoutMs = 30_000) {
  const id = state.nextId++;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(state.url, {
      method: 'POST',
      headers: state.sessionId ? { ...state.headers, 'mcp-session-id': state.sessionId } : state.headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }),
      signal: ctrl.signal,
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) state.sessionId = sid;
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/event-stream')) {
      const msg = parseSseForId(await res.text(), id);
      if (!msg) throw new Error('no response message in SSE stream');
      if (msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
      return msg.result;
    }
    const json = await res.json();
    if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

// Pull the JSON-RPC reply for `id` out of an SSE body.
export function parseSseForId(body, id) {
  for (const line of String(body || '').split('\n')) {
    const l = line.trim();
    if (!l.startsWith('data:')) continue;
    const payload = l.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const msg = JSON.parse(payload);
      if (msg && msg.id === id) return msg;
    } catch { /* not JSON: skip */ }
  }
  return null;
}

// ---- connection + tool discovery -------------------------------------------

// Connect to one server, handshake, and list its tools.
// Returns { ok, tools, error, serverInfo, transport, isHttp } — never throws.
export async function connectServer(name, def, opts = {}) {
  // CONNECT_TIMEOUT (not the 30s tool-call timeout): this runs during startup, so
  // a wedged server must not hold the session hostage. 8s is generous for a
  // handshake while keeping a dead server's cost to single-digit seconds.
  const timeoutMs = opts.timeoutMs || CONNECT_TIMEOUT_MS;
  let transport;
  // The transport comes from the definition, not from "does it have a url".
  //
  // A definition may say `type: "sse"`, and an SSE server is reached by a URL just
  // like a streamable-HTTP one — so the presence of a url says nothing about which
  // protocol is spoken. `transportOf` reads the type, defaulting to streamable-HTTP
  // for a url and stdio for a command, which is what every current client writes.
  const kind = transportOf(def);
  const isHttp = kind === 'http';
  const isSse = kind === 'sse';
  try {
    transport = isSse
      ? createSseTransport(def.url, def.headers)
      : isHttp
        ? createHttpTransport(def.url, def.headers)
        : createStdioTransport(def.command, def.args, { env: def.env, cwd: def.cwd });
  } catch (e) {
    return { ok: false, tools: [], error: `could not start "${name}": ${e.message}` };
  }

  const send = (method, params) => (isSse
    ? sseRequest(transport, method, params, timeoutMs)
    : isHttp
      ? httpRequest(transport, method, params, timeoutMs)
      : request(transport, method, params, timeoutMs));

  try {
    // THE VERSION IS NEGOTIATED, NOT ASSUMED.
    //
    // A server that speaks only a revision this client did not offer rejects the
    // handshake, and the client used to have no way to try the next one — one version
    // was hard-coded. Each attempt is a fresh handshake, because a server that has
    // already answered `initialize` will not answer it again on the same connection.
    let init = null;
    let lastError = null;
    for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
      try {
        init = await send('initialize', {
          protocolVersion: version,
          capabilities: { tools: {} },
          clientInfo: CLIENT_INFO,
        });
        break;
      } catch (e) {
        lastError = e;
        // A transport that has died cannot be retried on; only a REJECTED VERSION
        // is worth another attempt, and that needs a fresh connection.
        if (!/protocol|version|unsupported/i.test(String((e && e.message) || e))) break;
      }
      }
    if (!init) throw lastError || new Error('the server did not answer initialize');
    if (!isHttp) notify(transport, 'notifications/initialized', {});
    // THE TOOL LIST IS PAGINATED, AND THE CURSOR IS FOLLOWED.
    //
    // A server with more tools than it wants to send at once returns a page and a
    // `nextCursor`; the client is expected to ask for the rest. Not following it meant
    // that only the first page was ever registered — the bug Claude Code and Cursor both
    // have. The loop stops on a missing cursor, an empty page, or a cursor that
    // repeats, so a server that always returns one cannot spin forever.
    const tools = [];
    const seenCursors = new Set();
    let cursor = undefined;
    for (let page = 0; page < 50; page++) {
      const list = await send('tools/list', cursor ? { cursor } : {});
      const batch = Array.isArray(list && list.tools) ? list.tools : [];
      tools.push(...batch);
      const next = list && list.nextCursor;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return { ok: true, tools, error: null, serverInfo: (init && init.serverInfo) || {}, transport, isHttp };
  } catch (e) {
    try { if (!isHttp) transport.child.kill(); } catch { /* already gone */ }
    return { ok: false, tools: [], error: `"${name}": ${e.message}` };
  }
}

// Call one tool on a connected server. Returns { ok, text, error, raw }.
export async function callTool(transport, toolName, args, timeoutMs = 60_000) {
  const kind = (transport && transport.kind) || 'stdio';
  try {
    const params = { name: toolName, arguments: args || {} };
    const result = kind === 'sse'
      ? await sseRequest(transport, 'tools/call', params, timeoutMs)
      : kind === 'http'
        ? await httpRequest(transport, 'tools/call', params, timeoutMs)
        : await request(transport, 'tools/call', params, timeoutMs);
    return { ok: true, text: flattenContent(result), error: null, raw: result };
  } catch (e) {
    return { ok: false, text: '', error: e.message, raw: null };
  }
}

// MCP tool results carry a `content` array of typed blocks. Flatten to text for
// the model; non-text blocks are described rather than dropped silently.
export function flattenContent(result) {
  if (!result) return '';
  if (typeof result === 'string') return result;
  const blocks = Array.isArray(result.content) ? result.content : [];
  const parts = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b.type === 'resource' && b.resource) parts.push(`[resource ${b.resource.uri || ''}]`);
    else if (b.type === 'image') parts.push(`[image ${b.mimeType || ''}]`);
    else parts.push(`[${b.type || 'unknown'} block]`);
  }
  if (!parts.length && typeof result.text === 'string') parts.push(result.text);
  return parts.join('\n');
}

// A tool name safe for every provider's function-name rules and for matching
// back to its server + original name. Providers want [A-Za-z0-9_-], so
// "server.tool" becomes "mcp__server__tool".
export function mcpToolName(server, tool) {
  const clean = (s) => String(s || '').replace(/[^A-Za-z0-9_-]/g, '_');
  return `mcp__${clean(server)}__${clean(tool)}`;
}

// Convert an MCP tool definition into an hncode tool spec whose execute() calls
// back into the server.
export function toHncodeSpec(server, tool, transport) {
  return {
    name: mcpToolName(server, tool.name),
    description: (tool.description || `MCP tool ${tool.name} from ${server}.`).slice(0, 4000),
    parameters: tool.inputSchema && typeof tool.inputSchema === 'object'
      ? tool.inputSchema
      : { type: 'object', properties: {} },
    _mcp: { server, tool: tool.name },
    async execute(args) {
      const r = await callTool(transport, tool.name, args);
      if (!r.ok) return `Error calling ${server}/${tool.name}: ${r.error}`;
      // MCP signals tool-level failure with isError, not a JSON-RPC error.
      if (r.raw && r.raw.isError) return `Error from ${server}/${tool.name}: ${r.text}`;
      return r.text || '(no output)';
    },
  };
}

// Connect every configured server and register its tools through the plugin API.
// Returns { servers: [...], toolCount }.
export async function connectAll(config, registerTool, opts = {}) {
  const only = opts.only;
  const entries = Object.entries((config && config.servers) || {}).filter(([name]) => !only || only.includes(name));
  // Connect in PARALLEL. This runs on the startup path, before the TUI opens, so
  // a serial loop meant one slow/wedged server delayed every later one — N dead
  // servers cost N × timeout before the user saw anything. Runs concurrently, the
  // whole set costs the SLOWEST single server instead of their sum.
  const results = await Promise.all(entries.map(async ([name, def]) => {
    // PROJECT-SCOPE GATE. A def from the repo's own .hncode/mcp.json spawns an
    // arbitrary command on open, so it never connects silently: it needs the
    // HNCODE_ALLOW_PROJECT_MCP=1 escape hatch, or an async approver (the TUI
    // wires one to its approval prompt). Everything else still connects.
    if (def && def._project && process.env.HNCODE_ALLOW_PROJECT_MCP !== '1') {
      if (typeof opts.approveProjectServer !== 'function') {
        return { name, ok: false, toolCount: 0, skipped: true,
          error: 'project-scope server needs approval — set HNCODE_ALLOW_PROJECT_MCP=1 to allow it' };
      }
      let approved = false;
      try { approved = await opts.approveProjectServer(name, def); } catch { approved = false; }
      if (!approved) {
        return { name, ok: false, toolCount: 0, skipped: true,
          error: 'not approved — the project-scope server was not started' };
    }
      }
    const conn = await connectServer(name, def, opts);
    if (!conn.ok) return { name, ok: false, toolCount: 0, error: conn.error, serverInfo: {} };
    let registered = 0;
    let err = null;
    for (const tool of conn.tools) {
      if (!tool || !tool.name) continue;
      try {
        registerTool(toHncodeSpec(name, tool, conn.transport));
        registered++;
      } catch (e) {
        // A name clash with a built-in is reported, not fatal: keep the rest.
        err = err || `tool "${tool.name}": ${e.message}`;
    }
      }
    return { name, ok: true, toolCount: registered, error: err, serverInfo: conn.serverInfo, transport: conn.transport, isHttp: conn.isHttp };
  }));
  const toolCount = results.reduce((n, r) => n + (r.toolCount || 0), 0);
  return { servers: results, toolCount };
}
// Disconnect every connected server (kills stdio children). HTTP needs nothing.

// Disconnect every connected server (kills stdio children). HTTP needs nothing.
export function disconnectAll(connections) {
  for (const c of connections || []) {
    if (c && c.transport && c.transport.child) {
      try { c.transport.child.kill(); } catch { /* already gone */ }
    }
  }
}

// Human-readable status for /mcp.
export function describeServers(config, connections) {
  const names = Object.keys((config && config.servers) || {});
  if (!names.length) {
    return ['No MCP servers configured.', '', `Config file: ${globalMcpFile()}`,
      'Add one with /mcp-config add <name> <command|url> [args...]'];
  }
  const byName = new Map((connections || []).map((c) => [c.name, c]));
  const lines = [`MCP servers (${names.length}) — config: ${globalMcpFile()}`, ''];
  for (const n of names) {
    const def = config.servers[n];
    const conn = byName.get(n);
    const target = def.url ? def.url : `${def.command || ''} ${(def.args || []).join(' ')}`.trim();
    let status;
    if (!conn) status = 'not connected';
    else if (!conn.ok) status = `FAILED: ${conn.error}`;
    else status = `connected — ${conn.toolCount} tool(s)${conn.serverInfo && conn.serverInfo.name ? ` (${conn.serverInfo.name})` : ''}`;
    lines.push(`  ${n}: ${status}`);
    lines.push(`      ${target}`);
    if (conn && conn.error) lines.push(`      ! ${conn.error}`);
  }
  return lines;
}
