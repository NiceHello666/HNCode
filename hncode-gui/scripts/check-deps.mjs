#!/usr/bin/env node
/**
 * Fail the build if the GUI would ship a dependency it cannot install.
 *
 * `"@hncode/hncode": "file:.."` is how the two are developed together: the GUI resolves the CLI from the
 * checkout next door, so a change on one side is visible in the other without publishing anything. That
 * spec is also unshippable — `file:..` points at whatever directory the build machine happened to be in, so
 * a packaged app built from it carries a copy of the whole repository (231MB of `hncode-gui`, `hncode-sdk`,
 * `plugins`, `.hncode`) and no way for anyone else to install the same thing.
 *
 * Run before `electron-builder`, and by the release script.
 *
 *   node scripts/check-deps.mjs           report, exit 1 if a path dependency is present
 *   node scripts/check-deps.mjs --fix     rewrite it to the version the CLI publishes
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const guiRoot = path.resolve(here, '..');
const repoRoot = path.resolve(guiRoot, '..');

const guiPkgPath = path.join(guiRoot, 'package.json');
const cliPkgPath = path.join(repoRoot, 'package.json');

const gui = JSON.parse(fs.readFileSync(guiPkgPath, 'utf8'));
const cli = JSON.parse(fs.readFileSync(cliPkgPath, 'utf8'));

const deps = gui.dependencies || {};
const spec = deps['@hncode/hncode'];
const isPath = typeof spec === 'string' && /^(file:|\.\.?\/|link:)/.test(spec);

if (!spec) {
  console.error('@hncode/hncode is not a dependency of the GUI.');
  process.exit(1);
}

if (!isPath) {
  console.log(`ok: @hncode/hncode is pinned to ${spec}`);
  process.exit(0);
}

if (process.argv.includes('--fix')) {
  // THE VERSION THE CLI CURRENTLY DECLARES. Not `latest`: the pair has to match, and `sync-version` keeps
  // the two numbers equal, so this is the one that will be on npm when the release runs.
  deps['@hncode/hncode'] = `^${cli.version}`;
  gui.dependencies = deps;
  fs.writeFileSync(guiPkgPath, JSON.stringify(gui, null, 2) + '\n', 'utf8');
  console.log(`fixed: @hncode/hncode -> ^${cli.version}`);
  console.log('Run `npm install` to pick it up, and `git checkout hncode-gui/package.json` to go back to a');
  console.log('local link after the release.');
  process.exit(0);
}

console.error('');
console.error(`@hncode/hncode is a PATH dependency (${spec}).`);
console.error('');
console.error('A packaged app built from this would carry a copy of the whole repository and could not');
console.error('be installed anywhere else. Before a release:');
console.error('');
console.error('  node scripts/check-deps.mjs --fix');
console.error('  npm install');
console.error('');
process.exit(1);
