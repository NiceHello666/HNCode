// The Autoresearch tool: run the fixed benchmark, log the result, and read the loop's state.
//
// One tool with actions instead of four tools: the whole protocol is three steps (init, run,
// log) around a session record that lives on `state.autoresearch`, and a single tool with an
// action enum keeps the schema small next to the toolset's twelve-thousand-token budget.
//
// IT IS NOT ACTIVE UNLESS THE MODE IS ON. With `state.autoresearch` absent every action answers
// with the mode being off, so the tool is harmless in a session that never ran `/autoresearch`.

import {
  parseHarnessOutput, isBetter, confidenceOf, segmentRuns, runHarness, hasHarness,
} from '../autoresearch.js';

function expOf(ctx) {
  return (ctx && ctx.autoresearch) || null;
}

export const spec = {
  name: 'Autoresearch',
  description: `Drive the autonomous optimization loop when /autoresearch is on: run the fixed benchmark, log the result, and read the loop's state.

The benchmark is ALWAYS autoresearch.sh in the workspace — it cannot be swapped between runs, or the numbers would not be comparable. Its output prints \`METRIC <name>=<value>\` lines (the primary metric decides keep/discard) and optional \`ASI <key>=<value>\` metadata.

Actions:
- init: open or reconfigure the experiment (goal, metric, direction lower|higher, max_iterations).
- run: execute autoresearch.sh and report the parsed metrics.
- log: record the run as keep | discard | crash | baseline with a description.
- notes: append a note to the loop's playbook (append_idea).
- status: show the experiment's current state.`,
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['init', 'run', 'log', 'notes', 'status'],
        description: 'Which step of the loop.',
      },
      goal: { type: 'string', description: 'For init: what is being optimized.' },
      metric: { type: 'string', description: 'For init: the primary metric name.' },
      direction: { type: 'string', enum: ['lower', 'higher'], description: 'For init: whether lower or higher is better.' },
      max_iterations: { type: 'integer', minimum: 0, description: 'For init: stop after this many runs in the segment; 0 = no cap.' },
      status: { type: 'string', enum: ['keep', 'discard', 'crash', 'baseline'], description: 'For log.' },
      description: { type: 'string', description: 'For log: what changed in this run.' },
      note: { type: 'string', description: 'For notes: the line to append.' },
    },
    required: ['action'],
  },

  async execute(args, ctx) {
    const exp = expOf(ctx);
    const action = String((args && args.action) || '').toLowerCase();
    if (action === 'status') {
      if (!exp) return 'Autoresearch is off. Start it with /autoresearch <goal>.';
      return [
        `Autoresearch: on${exp.goal ? ` — goal: ${exp.goal}` : ''}`,
        `Metric: ${exp.metric} (${exp.direction} is better); segment ${exp.segment}; runs ${segmentRuns(exp)}${exp.maxIterations ? `/${exp.maxIterations}` : ''}`,
        `Baseline: ${exp.baseline == null ? 'none' : exp.baseline}; best: ${exp.best == null ? 'none' : exp.best}${exp.bestRun ? ` (run #${exp.bestRun})` : ''}`,
        exp.pendingRun ? `Pending run: #${exp.pendingRun.id}${exp.pendingRun.metric != null ? ` metric ${exp.pendingRun.metric}` : ''}` : 'No pending run.',
        exp.notes.length ? `Notes:\n${exp.notes.map((n) => `- ${n}`).join('\n')}` : 'No notes yet.',
      ].join('\n');
    }
    if (action === 'init') {
      if (!exp) return 'Autoresearch is off. Start it with /autoresearch <goal>.';
      if (typeof args.goal === 'string') exp.goal = args.goal.trim();
      if (typeof args.metric === 'string' && args.metric.trim()) exp.metric = args.metric.trim();
      if (args.direction === 'higher' || args.direction === 'lower') exp.direction = args.direction;
      if (Number.isInteger(args.max_iterations) && args.max_iterations >= 0) exp.maxIterations = args.max_iterations;
      // ARMED: the turn loop restarts the model after a turn that called a tool, so the
      // experiment keeps iterating until the cap, an explicit off, or a turn that arms nothing.
      exp._armResume = true;
      return `Experiment configured: goal ${exp.goal || '(none)'}, metric ${exp.metric} (${exp.direction} better), segment ${exp.segment}, ${exp.maxIterations ? `cap ${exp.maxIterations} runs` : 'no cap'}.`;
    }
    if (action === 'run') {
      if (!exp) return 'Autoresearch is off. Start it with /autoresearch <goal>.';
      const cwd = (ctx && (ctx.cwd || ctx.workspace)) || process.cwd();
      if (!hasHarness(cwd)) return 'No autoresearch.sh in the workspace. Write one that prints METRIC <name>=<value> first.';
      const res = await runHarness(cwd, 600_000);
      const { metrics, asi } = parseHarnessOutput(res.output);
      const primary = metrics[exp.metric];
      const parsed = { id: (exp.runs.length ? exp.runs[exp.runs.length - 1].id + 1 : 1), metric: primary, metrics, asi, code: res.code, durationMs: res.durationMs, timedOut: res.timedOut };
      exp.pendingRun = parsed;
      exp._armResume = true;
      const lines = [
        `Benchmark ${res.ok ? 'passed' : `failed (exit ${res.code})`}${res.timedOut ? ' — timed out' : ''} in ${res.durationMs} ms (run #${parsed.id}).`,
        primary != null ? `Primary metric ${exp.metric}: ${primary}${exp.best != null ? ` (best ${exp.best})` : ''}` : `Primary metric ${exp.metric} was not printed.`,
      ];
      const others = Object.entries(metrics).filter(([k]) => k !== exp.metric);
      if (others.length) lines.push('Other metrics: ' + others.map(([k, v]) => `${k}=${v}`).join(', '));
      const asiKeys = Object.keys(asi);
      if (asiKeys.length) lines.push('ASI: ' + asiKeys.map((k) => `${k}=${JSON.stringify(asi[k])}`).join(', '));
      if (!res.ok && res.output) lines.push('Output tail:\n' + res.output.trim().split('\n').slice(-6).join('\n'));
      lines.push('', `Next: log the run with Autoresearch action log — keep, discard, crash or baseline.`);
      return lines.join('\n');
    }
    if (action === 'log') {
      if (!exp) return 'Autoresearch is off. Start it with /autoresearch <goal>.';
      const status = String(args.status || '').toLowerCase();
      if (!['keep', 'discard', 'crash', 'baseline'].includes(status)) {
        return 'Error: `status` must be keep, discard, crash or baseline.';
      }
      const pending = exp.pendingRun;
      if (!pending) return 'No pending run to log — call Autoresearch action run first.';
      const metric = pending.metric;
      if (status === 'keep' && metric == null) return `Error: the run printed no ${exp.metric} — log it as crash or discard.`;
      if ((status === 'keep' || status === 'baseline') && pending.code !== 0) return `Error: run #${pending.id} exited ${pending.code}; a failed run cannot be kept.`;
      const run = {
        id: pending.id, segment: exp.segment, status, metric,
        description: String(args.description || '').slice(0, 300),
        metrics: pending.metrics || {}, asi: pending.asi || {}, at: Date.now(),
      };
      exp.runs.push(run);
      if (exp.runs.length > 200) exp.runs.splice(0, exp.runs.length - 200);
      exp.pendingRun = null;
      let verdict = '';
      if (status === 'baseline') {
        exp.baseline = metric; exp.best = metric; exp.bestRun = run.id;
        verdict = `baseline ${exp.metric} = ${metric}`;
      } else if (status === 'keep') {
        if (isBetter(metric, exp.best, exp.direction)) {
          const prevBest = exp.best;
          exp.best = metric; exp.bestRun = run.id;
          verdict = `new best ${metric} (previous best ${prevBest == null ? 'none' : prevBest}, ${exp.direction} is better)`;
        } else {
          verdict = `logged as keep, but ${metric} does not beat the best ${exp.best}`;
        }
      } else {
        verdict = `${run.metric != null ? `metric ${run.metric}; ` : ''}best stays ${exp.best == null ? '(none)' : exp.best}`;
      }
      const conf = confidenceOf(exp.runs, exp.metric, exp.direction);
      exp._armResume = true;
      const lines = [`Logged run #${run.id} as ${status}${run.metric != null ? ` (${exp.metric}=${run.metric})` : ''} — ${verdict}.`];
      if (conf != null) lines.push(`Confidence: ${Number.isFinite(conf) ? conf.toFixed(2) + ' noise-floor steps from baseline' : 'infinite (no observed noise)'}.`);
      if (exp.maxIterations && segmentRuns(exp) >= exp.maxIterations) {
        exp.active = false;
        exp._armResume = false;
        exp.endedReason = `iteration cap reached (${exp.maxIterations} runs)`;
        lines.push(`Iteration cap reached (${exp.maxIterations} runs in this segment) — autoresearch mode turned off.`);
      }
      return lines.join('\n');
    }
    if (action === 'notes') {
      if (!exp) return 'Autoresearch is off.';
      const note = String(args.note || '').trim();
      if (!note) return 'Error: `note` is required.';
      exp.notes.push(note.slice(0, 500));
      if (exp.notes.length > 50) exp.notes.splice(0, exp.notes.length - 50);
      return `Note added (${exp.notes.length} total).`;
    }
    return `Error: unknown action "${action}". Use init, run, log, notes or status.`;
  },
};
