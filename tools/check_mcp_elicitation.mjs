// Smoke: a real stdio round-trip for MCP elicitation.
// node tools/check_mcp_elicitation.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mcp from '../src/mcp.js';

const out = process.stdout.write.bind(process.stdout);
const say = (s) => out(s + '\n');
let failures = 0;
const ok = (name, cond) => { say(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failures++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elic-'));
// ARRAY-JOINED, not a template literal: the fake server's own string escapes must reach it as
// source text, and a backtick block evaluates them here instead.
const serverJs = [
  'let buf = "";',
  'process.stdin.on("data", (d) => { buf += d.toString(); });',
  'setInterval(() => {',
  '  let i;',
  '  while ((i = buf.indexOf("\\n")) >= 0) {',
  '    const line = buf.slice(0, i); buf = buf.slice(i + 1);',
  '    if (!line.trim()) continue;',
  '    let msg; try { msg = JSON.parse(line); } catch { continue; }',
  '    if (msg.method === "initialize") {',
  '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: {} } }) + "\\n");',
  '    } else if (msg.method === "notifications/initialized") {',
  '      // Nothing yet: the elicitation waits for tools/list, so the order is deterministic.',
  '    } else if (msg.method === "tools/list") {',
  '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } }) + "\\n");',
  '      // ASK AFTER the list answer, so the client is idle and the hook is reachable.',
  '      setTimeout(() => {',
  '        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "elicitation/create", params: { message: "Pick one", requestedSchema: { type: "object", properties: { x: { type: "string", enum: ["a","b"] } } } } }) + "\\n");',
  '      }, 100);',
  '    } else if (msg.id === 99) {',
  '      process.stderr.write("SERVER-GOT:" + JSON.stringify(msg.result) + "\\n");',
  '      process.exit(0);',
  '    }',
  '  }',
  '}, 20);',
].join('\n');
fs.writeFileSync(path.join(dir, 'fake-mcp.cjs'), serverJs);

let hookReq = null;
let serverGot = null;
mcp.setElicitationHook(async (req) => {
  hookReq = req;
  return { action: 'accept', content: { x: 'b' } };
});
// The server's stderr line is how we learn what it received.
const origErr = process.stderr.write.bind(process.stderr);
process.stderr.write = (s) => {
  const m = /SERVER-GOT:(.*)/.exec(String(s));
  if (m) { try { serverGot = JSON.parse(m[1]); } catch { serverGot = m[1]; } return true; }
  return origErr(s);
};

const conn = await mcp.connectServer('fake', { command: process.execPath, args: [path.join(dir, 'fake-mcp.cjs')] }, { timeoutMs: 10_000 });
ok('the connection came up', conn.ok === true, conn.error || '');
// The server's answer reaches US through the transport's captured stderr: mcp.js swallows child
// stderr into `state.stderr` rather than forwarding it, so the intercept above never fires.
const deadline = Date.now() + 5000;
while (Date.now() < deadline && !serverGot) {
  const m = /SERVER-GOT:(.*)/.exec(String((conn.transport && conn.transport.stderr) || ''));
  if (m) { try { serverGot = JSON.parse(m[1]); } catch { serverGot = m[1]; } break; }
  await new Promise((r) => setTimeout(r, 50));
}

ok('the hook saw the question', !!(hookReq && hookReq.message === 'Pick one' && hookReq.requestedSchema.properties.x.enum));
ok('the server got accept + content', !!(serverGot && serverGot.action === 'accept' && serverGot.content && serverGot.content.x === 'b'));

try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
say(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
