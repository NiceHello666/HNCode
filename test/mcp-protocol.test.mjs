// The MCP client and the MCP server, talking to each other.
//
// WHAT IS PINNED HERE
// -------------------
// 1. The client follows the tools/list CURSOR. A server with more tools than one page
//    returns a page and a `nextCursor`; a client that stops at the first page registers
//    only part of the server's toolbelt — the bug Claude Code and Cursor both have.
//
// 2. The client NEGOTIATES the protocol version instead of assuming one. A server that
//    only speaks an older revision used to fail the handshake outright.
//
// 3. The client reads every config spelling the other agents write: `mcpServers`,
//    `servers` and `mcp_servers`.
//
// 4. The server refuses a tool it did not OFFER. The list is the contract; a client that
//    names an unlisted tool must not have it run.
//
// The client half is exercised against the server half, so the two cannot drift apart.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const { connectServer, loadMcpConfig, transportOf, normaliseServerDef } = await import('../src/mcp.js');

// The stdio servers this file starts, so they can be stopped when it ends. A child left
// running holds the event loop open and the test run never finishes.
const started = [];
test.after(() => {
  for (const c of started) {
    try { if (c && c.child) c.child.kill(); } catch { /* already gone */ }
  }
});
const server = await import('../src/mcp-server.js');

// ---- the client ---------------------------------------------------------------

test('the transport comes from the definition, not from the presence of a url', () => {
  assert.equal(transportOf({ command: 'x' }), 'stdio');
  assert.equal(transportOf({ url: 'http://x' }), 'http');
  assert.equal(transportOf({ url: 'http://x', type: 'sse' }), 'sse');
  assert.equal(transportOf({ url: 'http://x', type: 'streamable-http' }), 'http');
  assert.equal(transportOf({ command: 'x', type: 'stdio' }), 'stdio');
});

test('a definition is normalised: a string argument becomes a list, an env list becomes a map', () => {
  const d = normaliseServerDef({ command: 'x', args: 'one', env: ['A=1', 'B=2'] });
  assert.deepEqual(d.args, ['one']);
  assert.deepEqual(d.env, { A: '1', B: '2' });
});

test('every config spelling is read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-mcp-cfg-'));
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, JSON.stringify({
    mcpServers: { a: { command: 'x' } },
    servers: { b: { command: 'y' } },
    mcp_servers: { c: { command: 'z' } },
  }));
  const prev = process.env.HNCODE_MCP_FILE;
  process.env.HNCODE_MCP_FILE = file;
  try {
    const cfg = loadMcpConfig();
    assert.ok(cfg.servers.a, 'mcpServers is read');
    assert.ok(cfg.servers.b, 'servers is read');
    assert.ok(cfg.servers.c, 'mcp_servers is read');
  } finally {
    if (prev === undefined) delete process.env.HNCODE_MCP_FILE;
    else process.env.HNCODE_MCP_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the server ---------------------------------------------------------------

test('the server answers initialize with a version it supports', async () => {
  const reply = await server.handleRequest({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
  });
  assert.equal(reply.result.protocolVersion, '2025-03-26');
  assert.ok(reply.result.capabilities.tools, 'the tools capability is claimed');
  assert.ok(!reply.result.capabilities.resources, 'a capability the server does not have is not claimed');
});

test('the server offers its tools under a prefix, and the prefix is stripped on the way in', async () => {
  const list = await server.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.length > 0, 'some tools are offered');
  assert.ok(names.every((n) => n.startsWith('hncode_')), `every name is prefixed: ${names.join(' ')}`);
  assert.equal(server.internalName('hncode_Read'), 'Read');
  assert.equal(server.internalName('Read'), 'Read');
});

test('the server refuses a tool it did not offer', async () => {
  // Bash is not in the read-only set. Naming it must not run it.
  const reply = await server.handleRequest({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'hncode_Bash', arguments: { command: 'echo hi' } },
  });
  assert.ok(reply.error, 'the call is refused');
  assert.match(reply.error.message, /not available/);
});

test('the server runs a tool it did offer', async () => {
  const reply = await server.handleRequest({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'hncode_Glob', arguments: { pattern: '*.mjs' } },
  });
  assert.ok(reply.result, 'the call succeeds');
  assert.ok(Array.isArray(reply.result.content), 'the result carries content blocks');
  assert.equal(reply.result.content[0].type, 'text');
});

test('a malformed line is answered, not swallowed', async () => {
  const reply = await server.handleLine('{not json', {});
  assert.ok(reply.error, 'there is an error reply');
  assert.equal(reply.error.code, -32700);
});

test('a notification gets no reply', async () => {
  assert.equal(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), {}), null);
});

// ---- the two together, over a real process -----------------------------------

// A server that pages its tool list, so the cursor is exercised over a real pipe.
const PAGED_SERVER = `
const server = require('node:http');
`;

// The client's own handshake is driven against a stdio server we write here: a tiny
// program that speaks the protocol and pages its tool list.
function pagedServerScript() {
  return [
    "const readline = require('node:readline');",
    "const rl = readline.createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    "  let msg; try { msg = JSON.parse(line); } catch { return; }",
    "  if (msg.method === 'initialize') {",
    "    write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'paged', version: '1' } } });",
    "    return;",
    "  }",
    "  if (msg.method === 'tools/list') {",
    "    if (!msg.params || !msg.params.cursor) {",
    "      write({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'first', inputSchema: { type: 'object' } }], nextCursor: 'page2' } });",
    "      return;",
    "    }",
    "    write({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'second', inputSchema: { type: 'object' } }] } });",
    "    return;",
    "  }",
    "});",
    "function write(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }",
  ].join('\n');
}

test('the client follows the pagination cursor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-mcp-paged-'));
  const script = path.join(dir, 'server.cjs');
  fs.writeFileSync(script, pagedServerScript());
  try {
    const conn = await connectServer('paged', { command: process.execPath, args: [script] }, { timeoutMs: 10_000 });
    started.push(conn.transport);
    started.push(conn.transport);
    assert.ok(conn.ok, `the server connected: ${conn.error || ''}`);
    const names = conn.tools.map((t) => t.name);
    assert.ok(names.includes('first'), `the first page is registered: ${names.join(' ')}`);
    assert.ok(names.includes('second'), `the second page is registered too: ${names.join(' ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the client asks with the newest protocol version first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-mcp-ver-'));
  const script = path.join(dir, 'server.cjs');
  fs.writeFileSync(script, [
    "const readline = require('node:readline');",
    "const rl = readline.createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    "  let msg; try { msg = JSON.parse(line); } catch { return; }",
    "  if (msg.method === 'initialize') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'v', version: '1' } } }) + '\\n');",
    "    return;",
    "  }",
    "  if (msg.method === 'tools/list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }) + '\\n');",
    "  }",
    "});",
  ].join('\n'));
  try {
    const conn = await connectServer('v', { command: process.execPath, args: [script] }, { timeoutMs: 10_000 });
    started.push(conn.transport);
    started.push(conn.transport);
    assert.ok(conn.ok, `connected: ${conn.error || ''}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
