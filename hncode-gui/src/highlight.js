// Syntax highlighting for fenced code, with no dependency.
//
// THE POINT IS RESTRAINT, not completeness. A code card in a chat reply is read for its shape —
// where the strings are, where the comments are, what the keywords are — and a small tokeniser
// over that set does more for readability than a full grammar would, without shipping a
// highlighter and its language definitions. Anything this does not recognise is left as plain
// text, which is always readable.
//
// The languages covered are the ones a coding agent actually writes here: JavaScript and its
// dialects, Python, Rust, Go, shell, JSON, TOML/YAML, CSS, HTML/Markdown, and SQL. A fence with
// any other language renders as plain text.

/** Keywords per language family. Deliberately short: the ones that carry structure. */
const KEYWORDS = {
  js: 'const let var function return if else for while do switch case break continue class extends new this super import export from default async await try catch finally throw typeof instanceof in of delete void yield static get set null undefined true false',
  ts: 'const let var function return if else for while do switch case break continue class extends implements interface type enum new this super import export from default async await try catch finally throw typeof instanceof in of delete void yield static readonly public private protected abstract as satisfies null undefined true false',
  py: 'def class return if elif else for while break continue import from as pass raise try except finally with lambda global nonlocal yield assert del in is not and or None True False self async await',
  rs: 'fn let mut const struct enum impl trait pub use mod match if else for while loop return break continue where self Self async await move ref dyn box unsafe extern crate type static true false',
  go: 'func var const type struct interface map chan go defer return if else for range switch case break continue package import select nil true false',
  sh: 'if then else elif fi for while do done case esac function return local export readonly declare in',
  css: '',
  html: '',
  sql: 'select from where insert into values update set delete create table drop alter join left right inner outer on group by order having limit offset as and or not null distinct',
};

/** Map a fence label to a keyword family. */
function family(lang) {
  const l = String(lang || '').toLowerCase();
  if (['js', 'javascript', 'jsx', 'mjs', 'cjs'].includes(l)) return 'js';
  if (['ts', 'typescript', 'tsx'].includes(l)) return 'ts';
  if (['py', 'python'].includes(l)) return 'py';
  if (['rs', 'rust'].includes(l)) return 'rs';
  if (['go', 'golang'].includes(l)) return 'go';
  if (['sh', 'bash', 'shell', 'zsh', 'pwsh', 'powershell', 'console'].includes(l)) return 'sh';
  if (['json', 'jsonc'].includes(l)) return 'json';
  if (['toml', 'yaml', 'yml', 'ini'].includes(l)) return 'toml';
  if (['css', 'scss', 'less'].includes(l)) return 'css';
  if (['html', 'xml', 'svg', 'vue'].includes(l)) return 'html';
  if (['sql'].includes(l)) return 'sql';
  return '';
}

/**
 * Split one line into tokens.
 *
 * A hand-written scanner rather than a regex alternation, because the interesting cases are
 * ORDERED: a `//` inside a string is not a comment, an escaped quote does not end a string, and a
 * backtick in JavaScript can span lines. The last of those is why this returns state (`inBlock`)
 * for the caller to carry to the next line.
 */
function scanLine(line, lang, inBlock) {
  const out = [];
  const push = (text, cls) => { if (text) out.push({ text, cls }); };
  const kw = (KEYWORDS[family(lang)] || '').split(' ').filter(Boolean);
  const isKw = (w) => kw.includes(w);

  let i = 0;

  // Inside a /* … */ or """ … """ comment from a previous line.
  if (inBlock) {
    const endTok = inBlock === '"""' ? '"""' : '*/';
    const at = line.indexOf(endTok);
    if (at < 0) { push(line, 'tok-comment'); return { out, inBlock }; }
    push(line.slice(0, at + endTok.length), 'tok-comment');
    i = at + endTok.length;
    inBlock = '';
  }

  while (i < line.length) {
    const c = line[i];
    const rest = line.slice(i);

    // Line comments.
    if ((lang && /^(js|ts|go|rs|css|sql)$/.test(family(lang)) && rest.startsWith('//'))
      || (family(lang) === 'sh' && c === '#' && (i === 0 || /\s/.test(line[i - 1])))
      || (family(lang) === 'py' && c === '#')) {
      push(rest, 'tok-comment');
      return { out, inBlock };
    }
    // Block comment openers.
    if (rest.startsWith('/*')) {
      const at = rest.indexOf('*/', 2);
      if (at < 0) { push(rest, 'tok-comment'); return { out, inBlock: '/*' }; }
      push(rest.slice(0, at + 2), 'tok-comment');
      i += at + 2;
      continue;
    }
    if (family(lang) === 'py' && rest.startsWith('"""')) {
      const at = rest.indexOf('"""', 3);
      if (at < 0) { push(rest, 'tok-comment'); return { out, inBlock: '"""' }; }
      push(rest.slice(0, at + 3), 'tok-comment');
      i += at + 3;
      continue;
    }

    // Strings. A template literal in JS can span lines; the other quotes are closed on this one.
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') { j += 2; continue; }
        if (line[j] === c) { j++; break; }
        j++;
      }
      push(line.slice(i, j), 'tok-str');
      i = j;
      continue;
    }

    // Numbers, including 0x / 1e5 / 1_000.
    const num = /^(0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest);
    if (num) {
      push(num[0], 'tok-num');
      i += num[0].length;
      continue;
    }

    // Identifiers: a keyword or a plain name.
    const id = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (id) {
      push(id[0], isKw(id[0]) ? 'tok-kw' : '');
      i += id[0].length;
      continue;
    }

    // A run of punctuation and spaces, kept together so the DOM stays small.
    const plain = /^[^A-Za-z0-9_$"'`/]+/.exec(rest);
    if (plain) { push(plain[0], ''); i += plain[0].length; continue; }

    push(c, '');
    i++;
  }
  return { out, inBlock };
}

/**
 * Highlight `source` as `lang` into a DocumentFragment.
 *
 * Each line becomes its own span block, so line breaks survive without a <pre> needing to guess
 * at white-space handling.
 */
export function highlight(source, lang) {
  const frag = document.createDocumentFragment();
  const lines = String(source == null ? '' : source).split('\n');
  let inBlock = '';

  for (let n = 0; n < lines.length; n++) {
    const { out, inBlock: next } = scanLine(lines[n], lang, inBlock);
    inBlock = next;

    const row = document.createElement('span');
    row.className = 'hl-line';
    for (const tok of out) {
      if (tok.cls) {
        const s = document.createElement('span');
        s.className = tok.cls;
        s.textContent = tok.text;
        row.appendChild(s);
      } else {
        row.appendChild(document.createTextNode(tok.text));
      }
    }
    frag.appendChild(row);
    if (n < lines.length - 1) frag.appendChild(document.createTextNode('\n'));
  }
  return frag;
}
