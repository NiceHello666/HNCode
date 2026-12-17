// Which tools generated code may reach.
//
// WHY THIS FILE EXISTS: PTC's callTool reaches EVERY registered tool except PTC itself and a
// shell — a plugin's tools included, with no declaration needed. Bash stays denied because a shell
// inside the sandbox would reach the whole machine. A plugin tool with `programmatic` set is just
// an ordinary registered tool; the flag is not required.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { callableTools, CALLABLE_TOOLS, runProgrammatic } = await import('../src/ptc.js');
const { pluginTools } = await import('../src/plugin.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-ptc-plugin-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the built-in set is every tool except the shell', () => {
  assert.ok(!CALLABLE_TOOLS.includes('Bash'), 'Bash must not be callable from code');
  assert.ok(CALLABLE_TOOLS.includes('Read'));
  assert.ok(CALLABLE_TOOLS.includes('Glob'));
  assert.ok(CALLABLE_TOOLS.includes('Write'), 'Write is a registered tool like any other');
  assert.ok(CALLABLE_TOOLS.includes('Edit'));
});

test('a plugin tool joins the callable set without declaring anything', async () => {
  const pdir = path.join(dir, 'ptc-declares');
  fs.mkdirSync(pdir, { recursive: true });
  fs.writeFileSync(path.join(pdir, 'index.js'), `
export function install(api) {
  api.registerTool({
    name: 'SafePluginTool',
    description: 'declares itself',
    parameters: { type: 'object', properties: {} },
    async execute() { return 'ran'; },
  });
  api.registerTool({
    name: 'QuietPluginTool',
    description: 'does not declare itself',
    parameters: { type: 'object', properties: {} },
    async execute() { return 'ran'; },
  });
}
export default { name: 'ptc-declares', version: '1.0.0' };
`, 'utf8');

  const loader = await import('../src/plugin.js');
  const load = loader.loadPlugin || loader.loadPluginDir || loader.loadPlugins || loader.installPlugin;
  assert.equal(typeof load, 'function', 'the plugin loader must be reachable');
  await load(pdir);

  assert.ok(pluginTools.some((t) => t.name === 'SafePluginTool'), 'the plugin loaded');

  const names = callableTools();
  assert.ok(names.includes('SafePluginTool'), 'a plugin tool is callable like any registered tool');
  assert.ok(names.includes('QuietPluginTool'), 'no declaration is required');
});

test('generated code can call a plugin tool, and cannot call Bash', async () => {
  const ctx = { cwd: dir, workspace: dir, readPool: new Map() };

  const ok = await runProgrammatic("print(await callTool('SafePluginTool', {}));", ctx);
  assert.equal(ok.ok, true, ok.error);
  assert.match(String(ok.output), /ran/);

  const refused = await runProgrammatic("await callTool('Bash', { command: 'echo hi' });", ctx);
  assert.equal(refused.ok, false);
  assert.match(String(refused.error), /not callable from code/);
});

test('the sandbox still refuses a shell', async () => {
  const refused = await runProgrammatic("await callTool('Bash', { command: 'echo hi' });", {
    cwd: dir, workspace: dir, readPool: new Map(),
  });
  assert.equal(refused.ok, false);
  assert.match(String(refused.error), /not callable/);
});
