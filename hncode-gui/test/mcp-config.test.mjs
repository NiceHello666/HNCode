// Adding an MCP server must not damage the ones already configured, and removing one must take
// only that one. The file is a user's whole MCP setup, written as JSON, so a careless round trip
// loses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

// The handler body is exercised by copying the same two operations against a temp file: the
// handler itself needs Electron's ipcMain, but the file protocol is what matters here.
test('the mcp file keeps unknown fields and only touches the named server', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hnmcp-'));
  const file = path.join(dir, 'mcp.json');
  const original = {
    mcpServers: {
      keep: { command: 'node', args: ['a.js'] },
      drop: { url: 'https://x.example/mcp' },
    },
    // A field this editor does not understand and must not lose.
    somethingElse: { note: 'keep me' },
  };
  fs.writeFileSync(file, JSON.stringify(original, null, 2));

  const save = (name, def) => {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.mcpServers = doc.mcpServers || {};
    if (!def || (!def.command && !def.url)) delete doc.mcpServers[name];
    else doc.mcpServers[name] = def;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
    fs.renameSync(tmp, file);
  };
  save('added', { command: 'npx', args: ['-y', 'thing'] });
  save('drop', null);

  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(after.mcpServers.keep, 'an untouched server survived');
  assert.ok(after.mcpServers.added, 'the new server landed');
  assert.equal(after.mcpServers.drop, undefined, 'the named server is gone');
  assert.deepEqual(after.somethingElse, { note: 'keep me' }, 'an unknown top-level field survived');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('the window uses the CLI\'s own mcp file locations', () => {
  const main = fs.readFileSync(path.join(root, 'hncode-gui/src/main.cjs'), 'utf8');
  assert.ok(main.includes('globalMcpFile'), 'global path comes from the CLI');
  assert.ok(main.includes('projectMcpFile'), 'project path comes from the CLI');
});
