// Assistant directives — structured annotations embedded in model Markdown.
//
// WHY THIS EXISTS. The model can already say "run git push" in prose; what it cannot do is make a
// claim the HARNESS can act on mechanically. A directive is that claim in a parseable shape:
//
//   ::git-commit{cwd="D:/repos/x" message="fix the parse"}
//
// The name says WHAT the author meant; the attributes carry the parameters. A renderer that
// recognises the name can offer the action as a button instead of prose the reader must retype.
//
// THE SHAPE FOLLOWS codex's assistant_directives: a name, an attribute map, and the EXACT source
// span — because a consumer that rewrites the text (a button replacing the directive line) needs
// to know what to remove, and a scanner that fails to parse must not eat the neighbouring text.

/**
 * Parse one `::name{attrs}` directive from `s` at `at`.
 *
 * Returns null when there is no valid directive here. The quote rules are the shell ones, because
 * they are what a model already writes: a value is bare until whitespace or `}`, or quoted, and a
 * quoted value escapes `\"` and `\\`. An unterminated anything is a failed parse — half a
 * directive is worse than none, because a renderer would offer an action the author did not mean.
 */
export function parseDirectiveAt(s, at) {
  const str = String(s || '');
  if (at < 0 || at + 2 > str.length || str[at] !== ':' || str[at + 1] !== ':') return null;
  let i = at + 2;
  // THE NAME: letters, digits, dash, underscore. Anything else ends it.
  let name = '';
  while (i < str.length && /[\w-]/.test(str[i])) name += str[i++];
  if (!name) return null;
  // Attributes are optional: `::name` alone is a valid directive.
  const attributes = {};
  if (i < str.length && str[i] === '{') {
    i++;
    while (i < str.length) {
      // Skip whitespace between attributes.
      while (i < str.length && /\s/.test(str[i])) i++;
      if (i >= str.length) return null;              // unterminated: the whole parse fails
      if (str[i] === '}') { i++; break; }
      let key = '';
      while (i < str.length && /[\w-]/.test(str[i])) key += str[i++];
      if (!key) return null;                          // a bare punctuation is not an attribute
      while (i < str.length && /\s/.test(str[i])) i++;
      let value = '';
      if (str[i] === '=') {
        i++;
        while (i < str.length && /\s/.test(str[i])) i++;
        if (str[i] === '"') {
          i++;
          let escaped = false;
          let closed = false;
          const buf = [];
          while (i < str.length) {
            const ch = str[i];
            if (escaped) { buf.push(ch === 'n' ? '\n' : ch); escaped = false; i++; continue; }
            if (ch === '\\') { escaped = true; i++; continue; }
            if (ch === '"') { closed = true; i++; break; }
            buf.push(ch); i++;
          }
          if (!closed) return null;                   // an unterminated quote fails the parse
          value = buf.join('');
        } else {
          // BARE VALUE: up to whitespace or the closing brace. An empty bare value before the
          // closing brace is legitimate (`k=}`), but hitting end-of-string without one is not.
          while (i < str.length && !/[\s}]/.test(str[i])) value += str[i++];
          if (i >= str.length) return null;
        }
      }
      attributes[key] = value;
    }
  }
  return { name, attributes, start: at, end: i, raw: str.slice(at, i) };
}

/**
 * Every directive in the text, left to right.
 *
 * BOUNDED, like codex's byte budget: a pathological document cannot make this quadratic, because
 * the scan advances past whatever it found and the directive parse itself is linear in its own
 * length. `max` caps the count so a model that floods the reply with directives cannot flood the
 * consumer.
 */
export function findDirectives(s, max = 64) {
  const str = String(s || '');
  const out = [];
  let at = str.indexOf('::');
  while (at >= 0 && out.length < max) {
    const d = parseDirectiveAt(str, at);
    if (d) out.push(d);
    at = str.indexOf('::', d ? d.end : at + 2);
  }
  return out;
}
