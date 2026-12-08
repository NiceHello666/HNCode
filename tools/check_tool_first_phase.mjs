// Drives the REAL TUI headlessly and checks that a tool call is on screen WHILE its arguments stream.
//   node tools/check_tool_first_phase.mjs
//
// WHY THIS EXISTS
// ---------------
// A tool call has three moments: the name arrives, the arguments stream, and the result comes back. The reader
// reported that the first two are invisible — nothing appears until the arguments are complete, and then the
// tok/s meter jumps at once, which is what a payload delivered in one lump looks like.
//
// Two different faults produce that, and they need different fixes:
//   1. The row is never painted while `pending` — a rendering fault.
//   2. The provider sends the whole call in one frame — not ours to fix, and the meter jump is honest.
// This harness separates them: it sends `tool_start` and then TWO argument frames with a gap, and reads the
// screen in the gap. If a row is there, the rendering is fine and the cause is upstream.
//
// Dependency-free: a fake TTY, a fake provider, a temp home and workspace, both removed afterwards.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COLS = 100;
const ROWS = 30;
const ESC = '\x1b';

const origWrite = process.stdout.write.bind(process.stdout);
const say = (s) => origWrite(s + '\n');

class Screen {
  constructor() {
    this.cells = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => ' '));
    this.r = 0;
    this.c = 0;
  }

  write(s) {
    let i = 0;
    while (i < s.length) {
      if (s[i] === ESC) {
        let m = /^\x1b\[([0-9;?]*)([a-zA-Z])/.exec(s.slice(i));
        if (m) {
          const p = m[1];
          const f = m[2];
          if (f === 'H' || f === 'f') {
            const a = p.split(';');
            this.r = Math.max(0, Math.min(ROWS - 1, Number(a[0] || 1) - 1));
            this.c = Math.max(0, Math.min(COLS - 1, Number(a[1] || 1) - 1));
          } else if (f === 'K') {
            for (let c = (p === '' || Number(p) === 0 ? this.c : 0); c < COLS; c++) this.cells[this.r][c] = ' ';
          } else if (f === 'J' && Number(p) === 2) {
            for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) this.cells[r][c] = ' ';
          }
          i += m[0].length;
          continue;
        }
        m = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(s.slice(i));
        if (m) { i += m[0].length; continue; }
        i += 1;
        continue;
      }
      if (s[i] === '\n') { this.r = Math.min(ROWS - 1, this.r + 1); this.c = 0; i++; continue; }
      if (s[i] === '\r') { this.c = 0; i++; continue; }
      const cp = s.codePointAt(i);
      if (this.c < COLS) this.cells[this.r][this.c] = String.fromCodePoint(cp);
      this.c = Math.min(COLS - 1, this.c + 1);
      i += cp > 0xffff ? 2 : 1;
    }
  }

  text() {
    return this.cells
      .map((row) => row.join('').replace(/[^\x20-\x7e]/g, '.').replace(/\s+$/, ''))
      .join('\n');
  }
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-tool-home-'));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-tool-ws-'));
fs.mkdirSync(path.join(home, '.hncode'), { recursive: true });
fs.writeFileSync(path.join(home, '.hncode', 'config.toml'), '');
process.env.HNCODE_HOME = home;
process.env.HNCODE_NO_MOUSE_HOVER = '1';
process.env.HNCODE_NO_KITTY_KEYS = '1';

const screen = new Screen();
process.stdout.write = (s) => { screen.write(String(s)); return true; };
process.stdout.getWindowSize = () => [COLS, ROWS];
process.stdout.columns = COLS;
process.stdout.rows = ROWS;
Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });

// WHEN THE ARGUMENT FRAMES LEFT THE PROVIDER, so the harness can read the screen between them.
const stamps = { start: 0, arg1: 0, arg2: 0, end: 0 };
// A gate the harness opens once it has read the screen between the frames.
let release = null;
const gate = new Promise((r) => { release = r; });

const frame = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

const handler = async (url, init) => {
  if (!String(url).includes('127.0.0.1:9')) {
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (!init || !init.body) {
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const body = JSON.parse(init.body);
  if (!body.stream) {
    return new Response(JSON.stringify({ choices: [{ message: { content: 'run it' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(c) {
      // The name arrives on its own, exactly as an OpenAI-compatible provider sends it.
      stamps.start = Date.now();
      c.enqueue(enc.encode(frame({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'Bash', arguments: '' } }] } }],
      })));
      await new Promise((r) => setTimeout(r, 150));
      stamps.arg1 = Date.now();
      c.enqueue(enc.encode(frame({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"command":"echo ' } }] } }],
      })));
      // HELD UNTIL THE HARNESS HAS READ THE SCREEN. This is the whole measurement: the arguments are
      // demonstrably still arriving, so whatever is on screen now is what the reader sees mid-stream.
      await gate;
      stamps.arg2 = Date.now();
      c.enqueue(enc.encode(frame({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'first"}' } }] } }],
      })));
      await new Promise((r) => setTimeout(r, 120));
      stamps.end = Date.now();
      c.enqueue(enc.encode(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })));
      c.enqueue(enc.encode('data: [DONE]\n\n'));
      c.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
globalThis.fetch = handler;

const cfg = {
  model: 'p/m', innerModel: 'm', provider: 'p', providerName: 'p',
  baseUrl: 'http://127.0.0.1:9', endpoint: 'http://127.0.0.1:9/v1/chat/completions',
  protocol: 'openai', apiKey: 'k', stream: true,
  maxContextTokens: 100000, maxOutputTokens: 8192, reasoning: false,
  workspace, autoUpdate: false, raw: { providers: {}, models: { 'p/m': {} } },
};
const session = {
  id: 'toolcheck', title: 'toolcheck', workspace, model: 'p/m', createdAt: Date.now(),
  messages: [], plan: false, mode: 'ask', shellHistory: [], todos: [],
};

let failures = 0;
const ok = (name, cond, extra = '') => {
  say(`${cond ? '  PASS' : '  FAIL'}  ${name}${extra ? `  ${extra}` : ''}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { startTUI } = await import('../src/tui.js');
startTUI({ cfg, session, opts: {} }).catch(() => { /* the harness reports on the screen */ });

// The first paint, signalled by the status bar.
const readyBy = Date.now() + 10000;
while (Date.now() < readyBy) {
  if (screen.text().includes('Ask')) break;
  await sleep(50);
}
process.stdin.emit('data', 'run a command\r');

// Wait until the first argument frame has left the provider, then read the screen.
const waitArg = Date.now() + 15000;
while (Date.now() < waitArg && !stamps.arg1) await sleep(25);
await sleep(250);   // let a repaint land

const mid = screen.text();
ok('the provider really is mid-stream', !!stamps.arg1 && !stamps.arg2,
  `(arg1 at ${stamps.arg1 - stamps.start}ms, arg2 not sent yet)`);
ok('a tool row is on screen while the arguments stream', /Using/.test(mid) || /Bash/.test(mid),
  mid.includes('Using') ? '' : 'no Using row');
ok('the tool name is on screen before the arguments finish', /Bash/.test(mid));

if (process.env.HNCODE_CHECK_DUMP) say('\n--- screen mid-stream ---\n' + mid + '\n---');

release();
await sleep(1200);

say('');
say(failures ? `${failures} check(s) failed` : 'all checks passed');

try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* leave it */ }
try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* leave it */ }
process.exit(failures ? 1 : 0);
