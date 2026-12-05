// Copy the CLI's version into the GUI package.
//
// The two are shipped as a pair: a GUI at 0.8.7 drives a CLI at 0.8.7. Keeping the numbers
// equal is what makes "which pair am I running" answerable from one number, and doing it from
// a script is what stops the two drifting on a release where someone forgets.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const mainPkg = path.join(root, 'package.json');
const guiPkg = path.resolve(here, '..', 'package.json');

const main = JSON.parse(fs.readFileSync(mainPkg, 'utf8'));
const gui = JSON.parse(fs.readFileSync(guiPkg, 'utf8'));

if (gui.version === main.version) {
  console.log(`already at ${main.version}`);
} else {
  gui.version = main.version;
  gui.description = `Desktop GUI for hncode ${main.version}`;
  fs.writeFileSync(guiPkg, JSON.stringify(gui, null, 2) + '\n', 'utf8');
  console.log(`gui version -> ${main.version}`);
}
