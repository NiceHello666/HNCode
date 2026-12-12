// MCP SERVER MODE — hncode as an MCP server, so another agent can drive it.
//
// WHY THIS EXISTS
// ---------------
// The client half (src/mcp.js) connects hncode to OTHER people's MCP servers and uses
// their tools. This is the other direction: hncode exposes ITS tools — Read, Edit, Bash,
// Grep, Glob and the rest — to another agent, over the same protocol.
//
// The point is not novelty. A user who already has their editor open in Claude Code or
// Cursor can point it at the project they are working on and let it use hncode's tools
// without installing a second copy of the code agent, and without the two agents editing
// the same files through different rules.
//
// WHAT IS SERVED
// -------------
//   initialize            -> capabilities and the protocol version we speak
//   notifications/initialized
//   tools/list            -> the toolbelt, with hncode's schemas
//   tools/call            -> run one tool
//   ping                  -> liveness, which some clients use as a health check
//
// TRANSPORTS
// ----------
//   stdio                 the one every `mcp add` uses: the client starts this process
//                          and speaks newline-delimited JSON-RPC over its stdin/stdout
//   http                  streamable-HTTP: one POST per message, JSON or SSE back
//
// NAMES ARE PREFIXED
// ------------------
// The other agent already has tools of its own, and a bare `Read` would collide with
// theirs — or with a tool they expose under a name hncode also uses. Every tool is
// offered as `hncode_<name>`, and the prefix is stripped on the way in. A client that
// wants the bare names can ask for them (`--no-prefix`).
//
// SAFETY
// ------
// The exposed toolbelt is filtered. A tool that can run arbitrary commands or write
// anywhere is not something to hand to another program by default, so the default set is
// the read-only one, and the full set needs an explicit flag.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';

import { combinedTools, getTool } from './tools/index.js';

// The protocol revisions this server speaks, newest first. A client asks for one in
// `initialize`; the server answers with the same version when it knows it, and with its
// own latest when it does not — which is what the spec allows and what every client
// handles.
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

export const SERVER_INFO = { name: 'hncode', version: '0.8.2' };

// The tools that only READ. This is the default set: an outside agent can look at the
// project without being able to change it.
const READ_ONLY_TOOLS = new Set([
  'Read', 'Grep', 'Glob', 'FileLines', 'WebSearch', 'FetchUrl',
  'ListMcpServers', 'GetAppState', 'ListWindows', 'ListApps', 'GetScreenSize',
  'ListDisplays', 'GetUITree', 'FindElement', 'GetElementInfo', 'GetFocusedElement',
  'ReadScreenText', 'ReadPixel', 'GetCursorPos', 'ClipboardRead', 'TaskList',
  'TaskOutput', 'Memory', 'Goal', 'ListSkills', 'Skills',
]);

/**
 * The toolbelt this server offers.
 *
 * `mode` is 'read' (the default), 'full' (everything) or 'write' (everything that
 * changes a file, but not the ones that run commands).
 */
export function selectableTools(mode = 'read') {
  const all = combinedTools();
  if (mode === 'full') return all;
  if (mode === 'write') {
    return all.filter((t) => !/^Bash$|Shell|Execute|Run/i.test(t.name));
  }
  return all.filter((t) => READ_ONLY_TOOLS.has(t.name));
}

/** The MCP name for a tool: `hncode_Read`, or `Read` without the prefix. */
export function externalName(name, prefix = 'hncode_') {
  return prefix ? prefix + name : name;
}

/** The internal name for an exposed tool: strips the prefix. */
export function internalName(name, prefix = 'hncode_') {
  return prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/**
 * Build the `tools/list` payload.
 *
 * The schema is the tool's own JSON Schema, with the hncode-only extras removed: a
 * client renders the schema as a tool definition and has no idea what `_` fields mean.
 */
export function toolListPayload(mode = 'read', prefix = 'hncode_') {
  return {
    tools: selectableTools(mode).map((t) => ({
      name: externalName(t.name, prefix),
      description: String(t.description || t.name),
      inputSchema: normaliseSchema(t.parameters),
    })),
  };
}

// Strip the properties the model never sees and the clients cannot type: the internal
// flags hncode adds to its own schemas.
function normaliseSchema(parameters) {
  const p = parameters && typeof parameters === 'object' ? parameters : {};
  const schema = JSON.parse(JSON.stringify(p));
  if (schema.properties) {
    for (const key of Object.keys(schema.properties)) {
      if (key.startsWith('_')) delete schema.properties[key];
    }
  }
  if (!schema.type) schema.type = 'object';
  return schema;
}

/**
 * The result of one tool call, in the shape MCP defines.
 *
 * A tool that returns a plain string becomes one text block. A tool that returns a
 * structured result — `{ text, media }`, which is how an image travels — keeps both:
 * the text block and the image blocks, so the calling agent SEES the picture.
 */
export function contentBlocks(result) {
  if (result == null) return [{ type: 'text', text: '' }];
  if (typeof result === 'string') return [{ type: 'text', text: result }];
  if (Array.isArray(result)) {
    return result.map((r) => (typeof r === 'string' ? { type: 'text', text: r } : r));
  }
  const blocks = [];
  const text = typeof result.text === 'string' ? result.text : JSON.stringify(result);
  if (text) blocks.push({ type: 'text', text });
  if (Array.isArray(result.media)) {
    for (const m of result.media) {
      if (!m || !m.data) continue;
      blocks.push({ type: 'image', data: m.data, mimeType: m.mimeType || 'image/png' });
    }
  }
  return blocks.length ? blocks : [{ type: 'text', text: '' }];
}

/** The JSON-RPC envelope for a successful reply. */
function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

/** The JSON-RPC envelope for a failed call. */
function fail(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

// JSON-RPC error codes used here.
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/**
 * Handle one JSON-RPC request. Returns the reply, or null for a notification.
 *
 * `ctx` is what the tools receive: the same shape the agent hands them, so a tool
 * behaves identically whether hncode's own model or an outside agent called it.
 */
export async function handleRequest(req, opts = {}) {
  const mode = opts.mode || 'read';
  const prefix = opts.prefix === undefined ? 'hncode_' : opts.prefix;
  const ctx = opts.ctx || {};

  if (!req || typeof req !== 'object') {
    return fail(null, INVALID_REQUEST, 'the request is not a JSON-RPC object');
  }
  const { id, method, params } = req;
  // A notification has no id and expects no answer.
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      const version = SUPPORTED_PROTOCOL_VERSIONS.includes(asked)
        ? asked
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return ok(id, {
        protocolVersion: version,
        capabilities: {
          // The tools capability is all this server has. `resources` and `prompts` are
          // NOT claimed: claiming a capability a server does not implement makes a
          // client call it and wait for an answer that never comes.
          tools: { listChanged: false },
          logging: {},
        },
        serverInfo: SERVER_INFO,
        instructions: 'hncode tools operate on the workspace of the hncode session that started this server. '
          + 'Paths are resolved inside that workspace.',
      });
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return ok(id, {});
    case 'tools/list': {
      const payload = toolListPayload(mode, prefix);
      // Pagination: the spec allows a server to page, and a client that follows
      // `nextCursor` must be answered with one. hncode's toolbelt is small enough to
      // send in one page, so there is never a cursor — but a client that sends a cursor
      // gets an empty list rather than an error, which is what the spec asks for.
      const cursor = params && params.cursor;
      if (cursor) return ok(id, { tools: [] });
      return ok(id, payload);
    }
    case 'tools/call': {
      const name = internalName((params && params.name) || '', prefix);
      const args = (params && params.arguments) || {};
      const tool = getTool(name);
      if (!tool) {
        return fail(id, INVALID_PARAMS, `unknown tool "${name}"`);
      }
      // A TOOL THAT WAS NOT OFFERED CANNOT BE CALLED.
      //
      // The list is the contract: a client is told what exists and calls that. Without
      // this check a client could name a tool that was never listed — `hncode_Bash` in the
      // read-only set, for instance — and the server would run it. The set that was
      // offered is what decides, not what the tool table happens to contain.
      if (!selectableTools(mode).some((t) => t.name === name)) {
        return fail(id, INVALID_PARAMS,
          `"${name}" is not available in this session's tool set`);
      }
      try {
        const result = await tool.execute(args, ctx);
        return ok(id, { content: contentBlocks(result), isError: false });
      } catch (e) {
        // A tool that throws is a tool that failed, not a broken protocol: the failure
        // is reported IN the result so the calling agent can read it and act.
        return ok(id, {
          content: [{ type: 'text', text: `Error: ${(e && e.message) || e}` }],
          isError: true,
        });
      }
    }
    default:
      if (isNotification) return null;
      return fail(id, METHOD_NOT_FOUND, `unknown method "${method}"`);
  }
}

/**
 * Parse a line of JSON-RPC and answer it.
 *
 * Returns null when the line is not a request (a notification, or noise), and the reply
 * otherwise. Malformed JSON gets an error reply rather than silence, so a client that sent
 * something broken learns about it.
 */
export async function handleLine(line, opts = {}) {
  const text = String(line || '').trim();
  if (!text) return null;
  let req;
  try {
    req = JSON.parse(text);
  } catch (e) {
    return { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: `invalid JSON: ${e.message}` } };
  }
  return handleRequest(req, opts);
}

// ---- stdio transport ---------------------------------------------------------

/**
 * Serve MCP over stdin/stdout.
 *
 * The framing is newline-delimited JSON — NOT the Content-Length headers of LSP. Mixing
 * the two is the classic way this breaks, and the comment belongs where somebody will
 * look when it does.
 *
 * stdout carries the protocol and NOTHING else: a stray `console.log` in this process
 * would corrupt the stream. Diagnostics go to stderr.
 */
export function serveStdio(opts = {}) {
  const write = opts.write || ((line) => process.stdout.write(line + '\n'));
  let buffer = '';
  let chain = Promise.resolve();

  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      chain = chain.then(async () => {
        const reply = await handleLine(line, opts);
        if (reply) write(JSON.stringify(reply));
      }).catch((e) => {
        try { write(JSON.stringify(fail(null, INTERNAL_ERROR, String((e && e.message) || e)))); } catch { /* stdout is gone */ }
      });
    }
  };

  process.stdin.on('data', onData);
  process.stdin.on('end', () => { /* the client closed the connection */ });
  // RESUME, or the process exits.
  //
  // A `data` listener alone does not keep the event loop alive when stdin is a pipe: Node
  // treats an un-resumed, un-ended stdin as nothing to wait for, finds no other work, and
  // exits — the server printed its banner and died before the client said anything. The
  // resume is what holds the loop open until the client closes the connection.
  try { process.stdin.resume(); } catch { /* already flowing */ }
  return {
    close() { try { process.stdin.off('data', onData); } catch { /* already off */ } },
  };
}

// ---- HTTP transport ----------------------------------------------------------

/**
 * Serve MCP over streamable-HTTP.
 *
 * One POST per JSON-RPC message. The reply is JSON, unless the client asked for an SSE
 * stream, in which case it is the same message wrapped in a `data:` frame — which is
 * what the spec's streamable transport allows.
 *
 * A GET opens an SSE stream for server-initiated messages; this server has none, so the
 * stream is opened and left empty, which is a legal no-op.
 */
export function createHttpServer(opts = {}) {
  const sessions = new Map();

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    // A browser page on another origin must not be able to drive this endpoint.
    if (origin && opts.allowedOrigins && !opts.allowedOrigins.includes(origin)) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      return;   // no server-initiated messages: an empty stream
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST' }).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = await handleLine(body, opts);
    if (!reply) {
      // A notification: the client does not expect a body.
      res.writeHead(202).end();
      return;
    }
    const sid = req.headers['mcp-session-id'];
    if (sid) sessions.set(sid, true);
    const headers = { 'content-type': 'application/json' };
    if (sid) headers['mcp-session-id'] = sid;
    const wantsSse = String(req.headers.accept || '').includes('text/event-stream');
    if (wantsSse) {
      res.writeHead(200, { ...headers, 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(reply)}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify(reply));
  });

  return server;
}

/** Listen on `port` (0 picks a free one). Resolves with the address. */
export function listen(server, port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const a = server.address();
      resolve({ port: a && typeof a === 'object' ? a.port : port, host });
    });
  });
}

// ---- the config a client needs -----------------------------------------------

/**
 * The JSON another agent's config file needs.
 *
 * The shape is the one every client reads: `mcpServers`, then `command`/`args` for a
 * stdio server. `env` carries the workspace, because the server has to know WHICH project
 * to work in and the client starts it from wherever the user happens to be.
 */
export function clientConfig({ command = process.execPath, args = [], workspace = process.cwd(), name = 'hncode' } = {}) {
  const entry = {
    command,
    args: [...args, 'mcp', 'serve', '--stdio'],
    env: { HNCODE_WORKSPACE: workspace },
  };
  return { mcpServers: { [name]: entry } };
}
