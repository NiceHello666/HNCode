#!/usr/bin/env node
/**
 * Verify the CLI the GUI ships is present and current.
 *
 * THE GUI IS SELF-CONTAINED. The CLI no longer comes from npm (`@hncode/hncode` was removed from
 * dependencies); a full copy lives in `vendor/hncode/`, packed into the installer as-is. That copy
 * must EXIST and must MATCH the checkout's version — a vendor directory left behind when the CLI
 * bumped is exactly the stale-snapshot bug the npm dependency used to cause, now in a folder
 * nobody's install step refreshes.
 *
 * Run before `electron-builder`, and by the release script.
 *
 *   node scripts/check-deps.mjs            report, exit 1 if vendor is missing or stale
 *   node scripts/check-deps.mjs --fix      re-sync vendor/ from the checkout
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const guiRoot = path.resolve(here, '..');
const repoRoot = path.resolve(guiRoot, '..');

const cliPkgPath = path.join(repoRoot, 'package.json');
const vendorPkgPath = path.join(guiRoot, 'vendor', 'hncode', 'package.json');

const cli = JSON.parse(fs.readFileSync(cliPkgPath, 'utf8'));
const vendorExists = fs.existsSync(vendorPkgPath);
const vendor = vendorExists ? JSON.parse(fs.readFileSync(vendorPkgPath, 'utf8')) : null;

if (!vendorExists) {
  console.error('vendor/hncode/package.json is missing — the GUI ships without a CLI.');
  process.exit(1);
}

if (vendor.version !== cli.version) {
  if (process.argv.includes('--fix')) {
    syncVendor();
    console.log(`synced: vendor/hncode -> ${cli.version}`);
    process.exit(0);
  }
  console.error(`vendor/hncode is at ${vendor.version}, the checkout's CLI is ${cli.version}.`);
  console.error('A stale vendor copy is the same bug the npm dependency used to cause: the window');
  console.error('loads last release\'s CLI regardless of what src/ now says. Before a release:');
  console.error('');
  console.error('  node scripts/check-deps.mjs --fix');
  console.error('');
  process.exit(1);
}

console.log(`ok: vendor/hncode matches the checkout at ${cli.version}`);
process.exit(0);

/** Copy the CLI's shipped surface (what its own `files` declares) into vendor/hncode/. */
function syncVendor() {
  const target = path.join(guiRoot, 'vendor', 'hncode');
  for (const dir of ['src', 'bin', 'imgs']) {
    fs.rmSync(path.join(target, dir), { recursive: true, force: true });
    fs.cpSync(path.join(repoRoot, dir), path.join(target, dir), { recursive: true });
  }
  for (const file of ['package.json', 'LICENSE', 'README.md', 'README_CN.md']) {
    const from = path.join(repoRoot, file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(target, file));
  }
}
