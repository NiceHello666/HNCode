import fs from 'node:fs';
// 默认键位可能写在一键位表 assets 或 defaults 函数里 — 搜 'g' 键 + agents
const files = [
  'D:/codex-rust-v0.177.3/codex-rs/tui/src/keymap.rs',
];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  // 找 KeyBinding::new / chord 的 agents 分组默认
  const i = s.indexOf('fn agents_default_bindings');
  console.log('fn agents_default_bindings at', i);
  const j = s.indexOf('KeyBinding::chord');
  console.log(s.slice(j, j + 200));
}
