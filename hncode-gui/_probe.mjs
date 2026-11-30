// Ask the running renderer a question over CDP, reading the expression from a file so that
// backticks and newlines in the JavaScript survive the shell.
import fs from 'node:fs';

const expr = fs.readFileSync(process.argv[2], 'utf8');
const target = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = target.find((t) => t.type === 'page');
if (!page) { console.error('no page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
const send = (m, q) => { const i = ++id; ws.send(JSON.stringify({ id: i, method: m, params: q })); return new Promise((r) => pend.set(i, r)); };
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); const q = pend.get(m.id); if (q) { pend.delete(m.id); q(m.result); } });
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
console.log(JSON.stringify(r && r.result && r.result.value, null, 1));
ws.close();
