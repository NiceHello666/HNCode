#!/usr/bin/env node
/**
 * The whole release, in the order the pieces depend on each other.
 *
 *   1. the CLI's version is the source of truth; the GUI copies it
 *   2. the GUI is BUILT first — a broken build must not leave a published npm package behind
 *   3. the installer and its update manifest are uploaded to the release the updater points at
 *   4. only then is the CLI published to npm
 *
 * Publishing to npm first is the wrong way round: npm has no un-publish that leaves a version number
 * usable again, so a failed build afterwards leaves the CLI ahead of the GUI it was meant to ship with.
 *
 * A Node script rather than a shell one: this runs on the three platforms the project targets, and the
 * `.bat` next to it only ever ran on one of them.
 *
 *   node tools/release.mjs "commit message"
 *   node tools/release.mjs "commit message" --dry-run
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const gui = path.join(root, 'hncode-gui');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const message = args.find((a) => !a.startsWith('--')) || '';

if (!message) {
  console.error('Usage: node tools/release.mjs "commit message" [--dry-run]');
  process.exit(1);
}

const run = (cmd, cwd = root) => {
  process.stdout.write(`\n$ ${cmd}\n`);
  if (dryRun) return '';
  return execSync(cmd, { cwd, stdio: 'inherit', encoding: 'utf8' });
};

const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
console.log(`\n== version ${version}${dryRun ? '  (dry run)' : ''}`);

// 1. The GUI follows the CLI's version.
run('npm run sync-version', gui);

// 2. Build. A failure here stops everything, which is the point of doing it before any publish.
run('npm run dist', gui);

// 3. Upload the installer and the manifest the updater reads.
const tag = `gui-v${version}`;
const dist = path.join(gui, 'dist');
const artifacts = fs.existsSync(dist)
  ? fs.readdirSync(dist).filter((f) => /\.exe$|^latest.*\.yml$/.test(f))
  : [];

if (!artifacts.length) {
  console.error('\nNo installer or update manifest in hncode-gui/dist — nothing to upload.');
  process.exit(1);
}
console.log('\nArtifacts: ' + artifacts.join(', '));

const hasGh = (() => {
  try { execSync('gh --version', { stdio: 'ignore' }); return true; } catch { return false; }
})();

if (!hasGh) {
  console.log('\ngh is not installed. Upload these by hand, then run the npm steps:');
  for (const a of artifacts) console.log(`  gh release upload ${tag} "hncode-gui/dist/${a}" --clobber`);
  process.exit(1);
}

const exists = (() => {
  try { execSync(`gh release view ${tag}`, { stdio: 'ignore' }); return true; } catch { return false; }
})();

const files = artifacts.map((a) => `"${path.join('hncode-gui', 'dist', a)}"`).join(' ');

// THE RELEASE BODY COMES FROM A FILE, not from the commit message. A release note says what changed for
// the person downloading it; a commit message says what changed for the person reading the log. They are
// different documents, and passing the message through produced a title that was also the body.
const notesFile = path.join(root, `.release-notes-${version}.md`);
const haveNotes = fs.existsSync(notesFile);

if (exists) {
  run(`gh release upload ${tag} ${files} --clobber`);
  if (haveNotes) run(`gh release edit ${tag} --notes-file "${notesFile}"`);
} else {
  const notes = haveNotes ? ` --notes-file "${notesFile}"` : ` --notes "${message}"`;
  run(`gh release create ${tag} ${files} --title "HNCode ${version}"${notes}`);
}

// 4. The CLI goes to npm last.
run('npm publish --access public', path.join(root, 'hncode-sdk'));
run('npm publish --access public', root);

// 5. Commit.
run(`git add -A && git commit -m "${message.replace(/"/g, '\\"')}" && git push origin dev`);

console.log(`\nDone: ${version}`);
