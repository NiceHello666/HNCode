// The plugin surface, split three ways: `both`, `tui`, `gui`, plus `api.surface`.
//
// WHY THIS FILE EXISTS
// --------------------
// `api` grew one method at a time and every method landed on the same flat object, so a plugin
// author had no way to know which ones applied to the surface it was running on. `openEditor`
// opens a terminal editor; `registerTuiWidget` paints into a status row a window does not have.
// Offering both beside `registerTool` meant every plugin had to remember, from outside the code,
// which calls were dead where.
//
// Two failure modes are worth pinning, and neither throws on its own:
//
//   * a namespace that VANISHES on the wrong surface turns a mistake into `undefined is not a
//     function` — the plugin author cannot tell a typo from a surface mismatch;
//   * a namespace that SILENTLY DOES NOTHING on the wrong surface is worse: the plugin appears
//     to install, and the rail row it registered never appears.
//
// So the contract is: `both` always works, the other two are always PRESENT, and calling across
// surfaces throws with the reason.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const plugin = await import('../src/plugin.js');

/** Run a throwaway plugin under a given surface and return what it saw. */
async function observe(surface) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-surface-'));
  const seen = path.join(dir, 'seen.json');
  const pdir = path.join(dir, 'probe');
  fs.mkdirSync(pdir, { recursive: true });
  fs.writeFileSync(path.join(pdir, 'index.js'), `
import fs from 'node:fs';
export function install(api) {
  const attempt = (fn) => { try { fn(); return 'ok'; } catch (e) { return e.message; } };
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
    surface: api.surface,
    bothNotice: attempt(() => api.both.notice('x')),
    bothTool: typeof api.both.registerTool,
    tuiPresent: typeof api.tui.openEditor,
    guiPresent: typeof api.gui.registerRailAction,
    tuiOpenEditor: attempt(() => api.tui.openEditor({})),
    guiNotify: attempt(() => api.gui.notify('x')),
    // The flat API is untouched: existing plugins call it directly.
    flatOpenEditor: typeof api.openEditor,
    flatRegisterTool: typeof api.registerTool,
  }, null, 2));
}
export default { name: 'probe', version: '1.0.0' };
`, 'utf8');
  plugin.setPluginSurface(surface);
  await plugin.loadPlugins(dir);
  const out = JSON.parse(fs.readFileSync(seen, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

test('api.surface reports the surface that is running', async () => {
  assert.equal((await observe('gui')).surface, 'gui');
  assert.equal((await observe('tui')).surface, 'tui');
});

test('api.both works on either surface', async () => {
  for (const s of ['gui', 'tui']) {
    const seen = await observe(s);
    assert.equal(seen.bothNotice, 'ok', `${s}: a notice has a meaning on both`);
    assert.equal(seen.bothTool, 'function', `${s}: tools are registered on both`);
  }
});

test('the wrong surface THROWS with the reason, rather than vanishing', async () => {
  const gui = await observe('gui');
  assert.equal(gui.tuiPresent, 'function', 'the tui namespace is still reachable to read');
  assert.match(gui.tuiOpenEditor, /not available on the gui surface/);
  assert.match(gui.tuiOpenEditor, /check api\.surface/, 'and it says how to guard the call');

  const tui = await observe('tui');
  assert.equal(tui.guiPresent, 'function', 'the gui namespace is still reachable to read');
  assert.match(tui.guiNotify, /not available on the tui surface/);
});

test('the right surface is passed straight through', async () => {
  const gui = await observe('gui');
  // `notify` with no host is a no-op, not a throw: the surface is right, the host is absent.
  assert.equal(gui.guiNotify, 'ok');
  const tui = await observe('tui');
  assert.equal(tui.tuiOpenEditor, 'ok');
});

test('the flat API is untouched, so existing plugins keep working', async () => {
  const seen = await observe('gui');
  assert.equal(seen.flatOpenEditor, 'function', 'api.openEditor still exists');
  assert.equal(seen.flatRegisterTool, 'function', 'api.registerTool still exists');
});

test('a GUI registration with no host says so instead of doing nothing', async () => {
  // The host is what takes the rail row; without one the plugin installs into nothing, and a
  // silent no-op is the failure this assertion exists to prevent.
  plugin.setPluginSurface('gui');
  // Reach the API the way the loader does, through a plugin.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hncode-surface-'));
  const seen = path.join(dir, 'seen.json');
  const pdir = path.join(dir, 'probe');
  fs.mkdirSync(pdir, { recursive: true });
  fs.writeFileSync(path.join(pdir, 'index.js'), `
import fs from 'node:fs';
export function install(api) {
  let msg = 'ok';
  try { api.gui.registerRailAction({ id: 'x' }); } catch (e) { msg = e.message; }
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ msg }));
}
export default { name: 'probe', version: '1.0.0' };
`, 'utf8');
  await plugin.loadPlugins(dir);
  const out = JSON.parse(fs.readFileSync(seen, 'utf8'));
  assert.match(out.msg, /does not take GUI registrations/);
  fs.rmSync(dir, { recursive: true, force: true });
});
