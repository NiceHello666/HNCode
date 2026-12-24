// LSP query — where a symbol is defined, where it is used, and what its type is.
//
// WHY THIS EXISTS BESIDE `Diagnostics`
// ------------------------------------
// `Diagnostics` answers "does this compile". The other half of what a language server knows is
// navigation: go to definition, find references, hover. Reading a file and guessing which `foo`
// the call refers to is how an edit lands on the wrong one; the server already indexed the
// project and will answer exactly which.
//
// SAME SERVER, ONE PROCESS. `clientFor` is exported from diagnostics.js so both tools share the
// client per (server, root). Starting rust-analyzer takes seconds of indexing, and a second
// tool that spawned its own copy would pay that twice.
//
// NO SERVER IS NOT A FAILURE — same rule as Diagnostics: report which one was wanted, the turn
// carries on.

import fs from 'node:fs';
import path from 'node:path';
import {
  availableServers, findServer, openDocument, changeDocument, languageFor, uriToPath, fileUri,
} from '../lsp.js';
import { clientFor } from './diagnostics.js';
import { resolvePath } from './utils.js';

const METHODS = {
  definition: 'textDocument/definition',
  references: 'textDocument/references',
  hover: 'textDocument/hover',
  symbols: 'textDocument/documentSymbol',
  implementation: 'textDocument/implementation',
};

/** Position params for LSP: zero-based line and character. */
function positionAt(line, col) {
  return { line: Math.max(0, line), character: Math.max(0, col) };
}

function locToText(loc, root) {
  if (!loc) return '';
  // `Location` | `LocationLink` | `Location[]` are all legal replies.
  const l = Array.isArray(loc) ? loc[0] : loc;
  if (!l) return '';
  const uri = l.uri || l.targetUri || '';
  const range = l.range || l.targetRange || l.targetSelectionRange;
  const file = uri ? uriToPath(uri) : '';
  const rel = root && file ? path.relative(root, file).split(path.sep).join('/') : file;
  const line = range && range.start ? range.start.line + 1 : 1;
  const ch = range && range.start ? range.start.character + 1 : 1;
  return `${rel}:${line}:${ch}`;
}

export const spec = {
  name: 'LSP',
  description: `Ask the project's language server about a symbol: where it is DEFINED, where it is USED, or what its type is.

Use it instead of grepping when a name is ambiguous — the server knows which declaration a reference resolves to, and grepping cannot. Position is 1-based line and column in the file (the same numbers ls/diff show).

Modes: definition (default), references, hover, symbols (the file's outline; no line needed).

Supported when the matching server is installed: rust-analyzer (.rs), typescript-language-server (.ts/.js), pyright-langserver (.py), gopls (.go), clangd (.c/.cpp). If none is installed the tool says which one it wanted.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File to query.' },
      line: { type: 'integer', minimum: 1, description: '1-based line of the symbol.' },
      column: { type: 'integer', minimum: 1, description: '1-based column of the symbol.' },
      mode: {
        type: 'string',
        enum: ['definition', 'references', 'hover', 'symbols', 'implementation'],
        description: 'What to ask the server. Default definition.',
      },
    },
    required: ['path'],
  },

  async execute(args, ctx) {
    if (typeof args.path !== 'string' || !args.path.trim()) return 'Error: `path` is required.';
    let abs;
    try { abs = resolvePath(args.path, ctx); } catch (e) { return e.message; }
    if (!fs.existsSync(abs)) return `Error: ${args.path} does not exist.`;

    const mode = String(args.mode || 'definition').toLowerCase();
    const method = METHODS[mode];
    if (!method) return `Unknown mode "${mode}". Use one of: ${Object.keys(METHODS).join(', ')}.`;
    const needsPos = mode !== 'symbols';
    if (needsPos && (!Number.isFinite(Number(args.line)) || Number(args.line) < 1)) {
      return 'Error: `line` (1-based) is required for this mode.';
    }

    const server = findServer(abs);
    if (!server) {
      const installed = availableServers();
      const ext = path.extname(abs) || '(no extension)';
      return `No language server for ${ext}. `
        + (installed.length
          ? `Installed here: ${installed.map((s) => `${s.id} (${s.command})`).join(', ')}.`
          : 'None of rust-analyzer, typescript-language-server, pyright-langserver, gopls or clangd is installed.');
    }

    const root = ctx.workspace || ctx.cwd || process.cwd();
    const client = await clientFor(server, root);
    if (client.error) return `Error: could not start ${server.command}: ${client.error}`;

    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch (e) { return `Error reading ${args.path}: ${e.message}`; }

    // Open (or re-open) the document so the server's copy matches the disk — the model just
    // edited it. `openDocument` is idempotent enough: a server treats a second didOpen for the
    // same URI as the current content only if the version advances, so use didChange when an
    // earlier tool already opened this file.
    const alreadyOpen = client.notifications.some((n) => n.method === 'textDocument/publishDiagnostics'
      && n.params && n.params.uri === fileUri(abs));
    if (alreadyOpen) changeDocument(client, abs, text, Date.now() & 0x7fffffff);
    else openDocument(client, abs, text, languageFor(abs));

    const params = {
      textDocument: { uri: fileUri(abs) },
      ...(needsPos ? { position: positionAt(Number(args.line) - 1, (Number(args.column) || 1) - 1) } : {}),
      ...(mode === 'references' ? { context: { includeDeclaration: true } } : {}),
    };

    let result;
    try {
      result = await client.request(method, params, mode === 'hover' ? 8000 : 15000);
    } catch (e) {
      return `The ${server.id} server did not answer ${method}: ${e.message}`
        + (client.stderrTail() ? `\n\nServer output:\n${client.stderrTail().slice(-400)}` : '');
    }

    if (mode === 'hover') {
      if (!result) return `${args.path}:${args.line} — no hover information.`;
      let contents = result.contents;
      if (contents && typeof contents === 'object' && !Array.isArray(contents)) {
        contents = contents.value || contents.language ? contents.value || '' : JSON.stringify(contents);
      }
      if (Array.isArray(contents)) {
        contents = contents.map((c) => (typeof c === 'string' ? c : c.value || '')).filter(Boolean).join('\n\n');
      }
      return String(contents || '').trim() || `${args.path}:${args.line} — empty hover.`;
    }

    if (mode === 'symbols') {
      if (!Array.isArray(result) || !result.length) return `${args.path}: no symbols reported by ${server.id}.`;
      // DocumentSymbol[] (hierarchical) or SymbolInformation[] (flat) are both legal.
      const out = [];
      const walk = (nodes, depth) => {
        for (const n of nodes || []) {
          const line = (n.selectionRange && n.selectionRange.start ? n.selectionRange.start.line
            : n.location && n.location.range && n.location.range.start ? n.location.range.start.line : 0) + 1;
          out.push(`${'  '.repeat(depth)}${n.name || '?'}  line ${line}`);
          if (Array.isArray(n.children)) walk(n.children, depth + 1);
        }
      };
      walk(result, 0);
      return out.slice(0, 120).join('\n') + (out.length > 120 ? `\n… and ${out.length - 120} more` : '');
    }

    if (mode === 'references') {
      const locs = Array.isArray(result) ? result : [];
      if (!locs.length) return `${args.path}:${args.line} — no references reported by ${server.id}.`;
      const lines = locs.slice(0, 80).map((l) => locToText(l, root)).filter(Boolean);
      return `${locs.length} reference(s) to ${args.path}:${args.line} (from ${server.id}):\n`
        + lines.join('\n') + (locs.length > 80 ? `\n… and ${locs.length - 80} more` : '');
    }

    // definition / implementation: Location | LocationLink | Location[] | null
    if (!result || (Array.isArray(result) && !result.length)) {
      return `${args.path}:${args.line}:${args.column || 1} — no ${mode} reported by ${server.id}.`;
    }
    const one = (l) => {
      const t = locToText(l, root);
      if (!t) return '';
      // The declaration's name is usually on the target line; include a trimmed excerpt.
      try {
        // `rel:line:col` — the relative path may itself contain a colon only on Windows drive
        // letters, and `path.relative` strips the drive, so splitting from the RIGHT is safe.
        const i2 = t.lastIndexOf(':');
        const i1 = t.lastIndexOf(':', i2 - 1);
        if (i1 < 0 || i2 < 0) return t;
        const file = path.resolve(root, t.slice(0, i1));
        const ln = Number(t.slice(i1 + 1, i2));
        const src = fs.readFileSync(file, 'utf8');
        const lineText = src.split(/\r?\n/)[ln - 1];
        return lineText ? `${t}  ${lineText.trim().slice(0, 120)}` : t;
      } catch { return t; }
    };
    if (Array.isArray(result)) {
      return result.slice(0, 20).map(one).filter(Boolean).join('\n');
    }
    return one(result) || `${args.path}:${args.line} — no ${mode} reported by ${server.id}.`;
  },
};
