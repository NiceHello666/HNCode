// The PTC executor's MAIN side.
//
// Owns a worker, forwards the tool calls it makes to the real tool layer, and enforces the limits the sandbox
// cannot enforce about itself: output size, tool count, and a wall-clock deadline that survives a wedged await.
//
// WHY THE TOOL CALLS COME BACK HERE AT ALL: the tools need `ctx`: the workspace, the approval hook, the session
//: none of which may exist inside the sandbox. The worker sends `{type:'tool', name, args}`, this side runs the
// real tool through `getTool`, and the result crosses back as data. The model's code never holds a function that
// can reach the filesystem; it holds a promise that the host fulfils.
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { combinedTools } from './tools/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));


/**
 * Tools that code may call: EVERY registered tool except PTC itself: and except a SHELL.
 *
 * `Bash` IS DELIBERATELY ABSENT. PTC exists so the model can orchestrate tools inside one turn
 * instead of paying a round trip per call; a shell inside the same handler removes the reason the
 * allowlist exists at all, because everything else on it can be reached through `Bash`. The
 * sandbox is a `vm` context, not a process boundary, so its guarantees hold only for the tools
 * that are handed to it.
 *
 * Resolved fresh so tools loaded by plugins are available too.
 */
const DENIED = new Set(['PTC', 'Bash', 'Shell']);
export function callableTools() {
  return [...new Set(combinedTools().map((tool) => tool.name))].filter((name) => !DENIED.has(name));
}

/**
 * The names PTC may call, for a caller that wants the list without loading the registry.
 *
 * KEPT IN STEP WITH `callableTools()` BY TEST: this literal is what a document or a picker reads,
 * and a second list that drifts from the enforced one is how a tool gets advertised and then
 * refused. `Bash` is not here for the reason stated above.
 */
export const CALLABLE_TOOLS = [
  'Read', 'Write', 'Edit', 'Glob', 'Grep', 'TodoList', 'FetchURL', 'WebSearch',
  'ReadMediaFile', 'GenerateImage', 'FileLines', 'Git', 'AskUserQuestion', 'Agent', 'AgentSwarm',
  'TaskList', 'TaskOutput', 'TaskStop', 'TaskWait', 'TaskInput', 'AgentList', 'AgentMessage',
  'AgentInterrupt', 'AgentClose', 'NotebookEdit', 'Diagnostics', 'Memory', 'Goal',
  'ActivateSkill', 'ListSkill',
];

export const DEFAULT_LIMITS = {
  // A code body that orchestrates twenty calls is already unusual; five hundred is a loop that has gone wrong.
  maxToolCalls: 500,
  // What comes back is the whole point of PTC: a cap keeps a runaway `print` from eating the context it saved.
  maxOutputBytes: 32000,
  timeoutMs: 120000,
};

/**
 * Run `code` in a sandbox, letting it call the tools in `CALLABLE`.
 *
 * @param {string} code An async function BODY. `await callTool(name, args)` is available.
 * @param {object} ctx The tool context, passed straight through to each tool.
 * @param {object} [limits] Overrides for `DEFAULT_LIMITS`.
 * @returns {Promise<{ok: boolean, output: string, returned?: string, error?: string, calls: string[], truncated?: boolean}>}
 */
export function runProgrammatic(code, ctx, limits = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  return new Promise((resolve) => {
    let settled = false;
    const calls = [];
    const lines = [];
    let bytes = 0;
    let truncated = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(wall);
      try { worker.terminate(); } catch { /* already gone */ }
      resolve(result);
    };

    // Resolved ONCE per run, so the list the model is told about and the list the guard enforces are the same one
    // even if a plugin loads while the code is running.
    const callable = new Set(callableTools());
    const worker = new Worker(path.join(here, 'ptc-worker.js'), {
      workerData: { toolNames: [...callable], timeoutMs: lim.timeoutMs },
      // The sandbox needs no stdio and no shared memory.
      stdout: true,
      stderr: true,
    });

    // The wall clock is the OUTER guarantee: if the worker is stuck in a `while(true)` the inner vm timeout can
    // still fire, but if the main thread is waiting on a tool that never answers, only this one saves us.
    const wall = setTimeout(() => {
      finish({ ok: false, error: `timed out after ${lim.timeoutMs}ms`, output: lines.join('\n'), calls });
    }, lim.timeoutMs + 5000);

    worker.on('message', async (m) => {
      if (!m) return;

      if (m.type === 'tool') {
        if (calls.length >= lim.maxToolCalls) {
          worker.postMessage({ type: 'tool_result', id: m.id, ok: false, error: `tool-call limit reached (${lim.maxToolCalls})` });
          return;
        }
        const name = String(m.name || '');
        if (!callable.has(name)) {
          worker.postMessage({ type: 'tool_result', id: m.id, ok: false, error: `${name} is not callable from code` });
          return;
        }
        // Imported here, not at the top: tools/index.js imports the PTC TOOL, which imports this module: a static
        // import would close that cycle and read `spec` before it exists.
        const { getTool } = await import('./tools/index.js');
        const tool = getTool(name);
        if (!tool || typeof tool.execute !== 'function') {
          worker.postMessage({ type: 'tool_result', id: m.id, ok: false, error: `no such tool: ${name}` });
          return;
        }
        calls.push(name);
        try {
          const raw = await tool.execute(m.args || {}, ctx);
          // A media result is structured blocks, not text; code cannot do anything useful with it.
          const value = (raw && typeof raw === 'object' && Array.isArray(raw.media))
            ? '[media result omitted]'
            : (typeof raw === 'string' ? raw : JSON.stringify(raw));
          worker.postMessage({ type: 'tool_result', id: m.id, ok: true, result: value });
        } catch (e) {
          worker.postMessage({ type: 'tool_result', id: m.id, ok: false, error: String((e && e.message) || e) });
        }
        return;
      }

      if (m.type === 'timeout') {
        finish({ ok: false, error: `timed out after ${lim.timeoutMs}ms`, output: lines.join('\n'), calls });
        return;
      }

      if (m.type === 'done') {
        const r = m.result || {};
        let output = String(r.output == null ? '' : r.output);
        // Cap by BYTES, not characters: the model pays for tokens, and a megabyte of ASCII is the worst case.
        if (Buffer.byteLength(output, 'utf8') > lim.maxOutputBytes) {
          output = output.slice(0, lim.maxOutputBytes);
          truncated = true;
        }
        finish({
          ok: !!r.ok,
          output,
          returned: r.returned,
          error: r.error,
          calls,
          truncated: truncated || undefined,
        });
      }
    });

    worker.on('error', (e) => {
      finish({ ok: false, error: String((e && e.message) || e), output: lines.join('\n'), calls });
    });
    worker.on('exit', (code) => {
      // An exit without a `done` is the worker dying: report it rather than hanging the caller for ever.
      if (!settled) finish({ ok: false, error: `sandbox exited with code ${code}`, output: lines.join('\n'), calls });
    });

    worker.postMessage({ type: 'run', code: String(code || '') });
    void bytes;
  });
}
