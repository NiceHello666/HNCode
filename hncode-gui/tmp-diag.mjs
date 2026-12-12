const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
function send(method, params) {
  return new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
}
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
};
await new Promise((r) => ws.onopen = r);
await new Promise((r) => setTimeout(r, 1500));

// 切到长会话，然后看 state.messages 的构成
await send('Runtime.evaluate', { expression: `(() => { const r=[...document.querySelectorAll('#sessionList .session')]; if(r[1]) r[1].click(); })()` });
await new Promise((r) => setTimeout(r, 80000));

const r = await send('Runtime.evaluate', { expression: `(() => {
  const b = document.querySelector('#chatBody');
  const kids = [...b.children];
  const byClass = {};
  for (const k of kids) { const c = k.className.split(' ')[0] || k.tagName; byClass[c] = (byClass[c]||0)+1; }
  const md = b.querySelectorAll('.md-p, .md-h, .md-table, pre').length;
  return JSON.stringify({ rows: kids.length, byClass, mdBlocks: md, nodes: b.querySelectorAll('*').length, h: b.scrollHeight });
})()`, returnByValue: true });
console.log(r.result && r.result.value);
process.exit(0);