// Reproduce with the EXACT path the GUI's hncodePath() returns.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const bin = 'D:/hncode/hncode-gui/node_modules/@hncode/hncode/bin/hncode';
console.log('exists:', fs.existsSync(bin));
console.log('realpath:', fs.realpathSync(bin));

const child = spawn(process.execPath, [
  bin,
  '-p', 'say OK',
  '--output-format', 'stream-json',
  '--approval',
], { cwd: 'D:/hncode', stdio: ['pipe', 'pipe', 'pipe'] });

let count = 0;
const rl = readline.createInterface({ input: child.stdout, terminal: false });
rl.on('line', (l) => { count++; console.log('OUT:', l.slice(0, 120)); });
const er = readline.createInterface({ input: child.stderr, terminal: false });
er.on('line', (l) => { if (l.trim()) console.log('ERR:', l.slice(0, 160)); });
child.on('exit', (c) => console.log('EXIT', c, '| lines:', count));
setTimeout(() => { try { child.kill(); } catch {} }, 30_000).unref();
