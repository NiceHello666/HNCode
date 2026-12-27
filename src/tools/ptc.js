/**
 * PTC (ProgrammaticToolCall): let the model orchestrate tools with code instead of one round trip each.
 *
 * THE PROBLEM IT SOLVES: a task like "which of these forty files reference the removed symbol" is forty calls,
 * each with its own inference pass, and every one of those results then sits in the context whether or not it
 * mattered. The reading is mechanical; only the conclusion is worth the tokens.
 *
 * With this tool the model writes the LOOP, and only what it prints comes back. The sandbox holds the forty
 * results, the filtering and the joining; the conversation holds the six files that matched.
 *
 * Calls return through the tool layer with the same workspace checks. The generated code runs in an isolated
 * worker and can only reach registered tools through callTool. See src/ptc.js and ptc-worker.js.
 */
import { runProgrammatic, callableTools } from '../ptc.js';

const DESCRIPTION = [
  'Orchestrate tools with JavaScript instead of calling them one at a time.',
  '',
  'WHEN: work that is a LOOP over tool results, or needs intermediate data the model should not',
  'read. Twenty files to find the three that mention a symbol; every changed file checked for a',
  'pattern. Intermediate results stay in the sandbox and never enter the conversation.',
  '',
  'WHEN NOT: one or two calls, or when you need to READ a result and decide the next step.',
  '',
  'HOW: the body of an async function. `await callTool(name, args)` runs a tool and resolves to',
  'its text. `print(...)` writes a line; `console.log` is the same. Whatever you `return` is',
  'appended. Only what you print or return reaches the conversation.',
  '',
  'Example:',
  '```',
  "const hits = [];",
  "for (const f of (await callTool('Glob', { pattern: 'src/**/*.js' })).split('\\n').filter(Boolean)) {",
  "  const text = await callTool('Grep', { pattern: 'oldSymbol', path: f });",
  "  if (text && !/No matches/.test(text)) hits.push(f);",
  '}',
  'print(`${hits.length} files still reference it`);',
  'print(hits.join(\'\\n\'));',
  '```',
];
const BASE_DESCRIPTION = DESCRIPTION.join('\n');

export const spec = {
  name: 'PTC',
  get description() {
    return BASE_DESCRIPTION + '\n\nCALLABLE TOOLS: ' + callableTools().join(', ') + '.'
      + '\nCalls use the same tool layer and workspace rules as direct calls.';
  },
  parameters: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description: 'Body of an async function: `await callTool(name, args)`, `print(x)`.',
      },
      purpose: {
        type: 'string',
        description: 'One line naming what the code is for, shown in the transcript.',
      },
    },
    required: ['code'],
  },
  async execute(args, ctx) {
    const code = String((args && args.code) || '');
    if (!code.trim()) return 'Error: `code` is empty.';

    const r = await runProgrammatic(code, ctx);
    const parts = [];

    if (r.output) parts.push(r.output);
    if (r.returned != null && String(r.returned).trim()) parts.push(String(r.returned));
    if (r.truncated) parts.push('[output truncated]');

    if (!r.ok) {
      // The error goes LAST, after whatever the code managed to print: a partial result plus the reason it
      // stopped is more useful than the reason alone.
      parts.push(`Error: ${r.error}`);
    }

    // How many tools ran is worth stating: it is the saving this feature exists for, and a model that sees 0 is
    // being told its code never reached a tool.
    if (r.calls.length) parts.push(`(${r.calls.length} tool call${r.calls.length === 1 ? '' : 's'})`);

    return parts.join('\n') || '(no output)';
  },
};
