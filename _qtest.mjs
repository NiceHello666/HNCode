// Drive the CLI the way the GUI does and answer its question over stdin.
//
// This is the protocol test, independent of the renderer: if a question-request arrives and the
// run continues after an answer, the transport is correct and any remaining problem is in the
// DOM.
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const child = spawn(process.execPath, [
  'bin/hncode',
  '-p', 'Call the AskUserQuestion tool. Ask one question: colour, with options Red and Blue. Do not answer it yourself.',
  '--output-format', 'stream-json',
  '--approval',
], { cwd: 'D:/hncode', stdio: ['pipe', 'pipe', 'pipe'] });

let asked = false;
let answered = false;

const rl = readline.createInterface({ input: child.stdout, terminal: false });
rl.on('line', (line) => {
  let ev;
  try { ev = JSON.parse(line.trim()); } catch { return; }
  if (ev.type === 'question-request') {
    asked = true;
    const q = (ev.questions || [])[0] || {};
    const label = (q.options && q.options[0] && q.options[0].label) || 'Red';
    console.log('ASKED:', q.question, '| options:', (q.options || []).map((o) => o.label).join(','));
    child.stdin.write(JSON.stringify({ id: ev.id, answers: { [q.question]: label } }) + '\n');
    answered = true;
  }
  if (ev.type === 'approval-request') {
    child.stdin.write(JSON.stringify({ id: ev.id, approved: true }) + '\n');
  }
  if (ev.type === 'result') console.log('REPLY:', String(ev.reply || '').slice(0, 120));
});

const err = readline.createInterface({ input: child.stderr, terminal: false });
err.on('line', (l) => { if (l.trim()) console.log('ERR:', l.trim().slice(0, 140)); });

const timer = setTimeout(() => { try { child.kill(); } catch {} }, 90_000);
timer.unref();

child.on('exit', (code) => {
  clearTimeout(timer);
  console.log('exit', code, '| asked:', asked, '| answered:', answered);
});
