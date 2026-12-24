// Autoresearch: an autonomous optimization loop.
//
// WHY THIS EXISTS
// ---------------
// A benchmark-then-edit loop is the one kind of work a single conversation usually cannot
// finish: measure a baseline, try a change, keep it only when the metric improves, revert
// otherwise, and repeat until it stops improving or a cap is reached. The model does the
// editing; this module keeps the experiment record, parses the harness output and decides
// whether a run beat the best one.
//
// THE HARNESS CONTRACT
// --------------------
// `autoresearch.sh` in the working directory. It prints lines of the form
//   METRIC <name>=<value>      (a finite number; the primary metric decides keep/discard)
//   ASI <key>=<value>          (free-form metadata)
// The command is fixed: a run always executes `autoresearch.sh`, so the measurement cannot
// drift between iterations.
//
// STATE LIVES ON THE SESSION (`state.autoresearch`), persisted with the rest of the session
// record. No database: the run history is a bounded array, and the session file is the store.

import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import { shellSpawnArgs, getShell } from './tools/shell.js';

const METRIC_RE = /^\s*METRIC\s+([A-Za-z_][\w.\-]*)\s*=\s*(.+?)\s*$/;
const ASI_RE = /^\s*ASI\s+([A-Za-z_][\w.\-]*)\s*=\s*(.*?)\s*$/;
const BANNED = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RUNS = 200;

/** Parse `METRIC name=value` and `ASI key=value` lines out of harness output. */
export function parseHarnessOutput(output) {
  const metrics = {};
  const asi = {};
  for (const raw of String(output || '').split(/\r?\n/)) {
    const mm = METRIC_RE.exec(raw);
    if (mm && !BANNED.has(mm[1])) {
      const v = Number(mm[2]);
      if (Number.isFinite(v)) metrics[mm[1]] = v;
      continue;
    }
    const am = ASI_RE.exec(raw);
    if (am && !BANNED.has(am[1])) {
      let v = am[2];
      try { v = JSON.parse(am[2]); } catch { /* plain text stays text */ }
      asi[am[1]] = v;
    }
  }
  return { metrics, asi };
}

/** True when `value` is strictly better than `best` for the direction. */
export function isBetter(value, best, direction = 'lower') {
  if (!Number.isFinite(value)) return false;
  if (best == null || !Number.isFinite(best)) return true;
  return direction === 'higher' ? value > best : value < best;
}

/** Median absolute deviation of an array of numbers (0 for fewer than 2). */
export function mad(values) {
  const xs = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (xs.length < 2) return 0;
  const med = xs[Math.floor(xs.length / 2)];
  const devs = xs.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
  return devs[Math.floor(devs.length / 2)];
}

/**
 * How far a kept metric sits from the baseline, in noise-floor steps.
 *
 * Null when fewer than three usable runs exist, because a noise estimate from fewer than
 * three samples is not a signal. A zero floor (identical repeats) reports Infinity when
 * the metric moved and 0 when it did not.
 */
export function confidenceOf(runs, metricName, direction) {
  const usable = (runs || []).filter((r) => r && r.metric != null && Number.isFinite(r.metric)
    && (r.status === 'keep' || r.status === 'baseline'));
  if (usable.length < 3) return null;
  const vals = usable.map((r) => r.metric);
  const floor = mad(vals);
  const baseline = usable[0].metric;
  const best = usable[usable.length - 1].metric;
  const delta = Math.abs(best - baseline);
  if (floor === 0) return delta === 0 ? 0 : Infinity;
  return delta / floor;
}

/** The experiment object a session starts with. Null means the mode is off. */
export function makeExperiment({ goal = '', metric = 'metric', direction = 'lower', maxIterations = 0 } = {}) {
  return {
    active: true,
    goal: String(goal || '').trim(),
    metric: String(metric || 'metric').trim() || 'metric',
    direction: direction === 'higher' ? 'higher' : 'lower',
    maxIterations: Number(maxIterations) > 0 ? Math.floor(Number(maxIterations)) : 0,
    baseline: null,
    best: null,
    bestRun: null,
    segment: 1,
    runs: [],
    notes: [],
    pendingRun: null,
    pendingResume: false,
  };
}

/** Record a parsed run. Mutates `exp`; returns the run record. */
export function recordRun(exp, { status, metric, description = '', asi = {}, metrics = {} } = {}) {
  const run = {
    id: (exp.runs.length ? exp.runs[exp.runs.length - 1].id + 1 : 1),
    segment: exp.segment,
    status: String(status || 'discard'),
    metric: Number.isFinite(metric) ? metric : null,
    description: String(description || '').slice(0, 300),
    asi,
    metrics,
    at: Date.now(),
  };
  if (run.status === 'baseline') {
    exp.baseline = run.metric;
    exp.best = run.metric;
    exp.bestRun = run.id;
    run.status = 'baseline';
  } else if (run.status === 'keep' && run.metric != null) {
    if (isBetter(run.metric, exp.best, exp.direction)) {
      exp.best = run.metric;
      exp.bestRun = run.id;
    }
  }
  exp.runs.push(run);
  if (exp.runs.length > MAX_RUNS) exp.runs.splice(0, exp.runs.length - MAX_RUNS);
  exp.pendingRun = null;
  return run;
}

/** Number of runs logged in the current segment. */
export function segmentRuns(exp) {
  return (exp.runs || []).filter((r) => r && r.segment === exp.segment).length;
}

/** The iteration prompt injected after each turn while the mode is on. */
export function iterationPrompt(exp) {
  const lines = [
    'Autoresearch mode is active.',
    exp.goal ? `Goal: ${exp.goal}` : 'Goal: infer it from the conversation and keep it in notes.',
    `Primary metric: ${exp.metric} (${exp.direction} is better).`,
    `Segment: ${exp.segment}; runs in segment: ${segmentRuns(exp)}${exp.maxIterations ? ` of ${exp.maxIterations}` : ''}.`,
    `Baseline: ${exp.baseline == null ? 'not set yet' : exp.baseline}; best kept: ${exp.best == null ? 'none' : exp.best}.`,
    '',
    'Protocol: change code, run the benchmark with the Autoresearch tool (action run), then log the result (action log).',
    'Keep a run only when the primary metric improves; discard when it regresses or stays flat.',
    '',
    'Notes:',
    ...(exp.notes && exp.notes.length ? exp.notes.map((n) => `- ${n}`) : ['- (none yet)']),
  ];
  return lines.join('\n');
}

/**
 * Run the fixed harness (`autoresearch.sh`) in `cwd`, capturing output.
 *
 * The command is NOT a parameter — a benchmark that can be swapped between iterations
 * measures nothing comparable. On POSIX `sh autoresearch.sh` runs it. On Windows there is
 * usually no `sh`, so PowerShell runs the FILE directly (`-File`), which executes both a
 * PowerShell script and a bash-style `echo "METRIC x=1"` script; a bash-only script fails
 * there with the shell's own error in the output, which the model can fix.
 */
export function runHarness(cwd, timeoutMs = 600_000) {
  return new Promise((resolve) => {
    let spawnBin;
    let spawnArgs;
    try {
      const shell = getShell('auto');
      if (shell && shell.edition === 'posix') {
        spawnBin = shell.path;
        spawnArgs = ['-c', 'sh autoresearch.sh'];
      } else if (shell && (shell.edition === 'core' || shell.edition === 'desktop')) {
        spawnBin = shell.path;
        // PowerShell -File insists on a .ps1 extension; run the script text via -Command instead.
        spawnArgs = ['-NoProfile', '-NonInteractive', '-Command', fs.readFileSync(path.join(cwd, 'autoresearch.sh'), 'utf8')];
      } else {
        const sp = shellSpawnArgs('autoresearch.sh', { interactive: false, shell: 'auto' });
        spawnBin = sp.bin;
        spawnArgs = sp.args;
      }
    } catch (e) {
      resolve({ ok: false, code: null, output: '', error: (e && e.message) || String(e), timedOut: false, durationMs: 0 });
      return;
    }
    const started = Date.now();
    let child;
    try {
      child = cp.spawn(spawnBin, spawnArgs, {
        cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env }, windowsHide: true,
      });
    } catch (e) {
      resolve({ ok: false, code: null, output: '', error: (e && e.message) || String(e), timedOut: false, durationMs: 0 });
      return;
    }
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    if (timer.unref) timer.unref();
    child.stdout.on('data', (d) => { out += d.toString(); if (out.length > 200_000) out = out.slice(-200_000); });
    child.stderr.on('data', (d) => { out += d.toString(); if (out.length > 200_000) out = out.slice(-200_000); });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, code: null, output: out, error: (e && e.message) || String(e), timedOut, durationMs: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, code, output: out, error: timedOut ? `timed out after ${timeoutMs}ms` : '', timedOut, durationMs: Date.now() - started });
    });
  });
}

/** Does `autoresearch.sh` exist in the working directory? */
export function harnessPath(cwd) {
  return path.join(cwd || process.cwd(), 'autoresearch.sh');
}

export function hasHarness(cwd) {
  try { return fs.existsSync(harnessPath(cwd)); } catch { return false; }
}
