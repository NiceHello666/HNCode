// Magic keywords: standalone words in a prompt that change how THIS turn runs.
//
// WHY WORDS AND NOT A MODE. `/swarm` is a session switch, and it is the right shape for "for the next
// hour I want this". But the common case is one message: "ultrathink about the failure modes before you
// change this API" asks for care on that question and nothing else. A mode would leave the next turn
// careful too, which is the wrong default and a state the reader has to remember to undo.
//
// WHAT A KEYWORD DOES. It contributes a block of instructions to the system prompt for the turn that
// contains it, and nothing else. The word stays in the user message exactly as typed — it is not a
// command, and stripping it would make the transcript disagree with what the model received.
//
// MATCHING IS DELIBERATE. A keyword only counts as prose: not inside a code span, a fenced block, an
// HTML/XML tag or comment, not part of a longer word, a path, an identifier or a call. `orchestrate,`
// matches; `orchestrated`, `orchestrate.ts`, `foo::orchestrate` and `orchestrate()` do not. This is the
// difference between a feature and a surprise: the word appears in real code, and a harness that fires
// on it would change the turn because a file happened to be mentioned.

/**
 * The keywords, in the order they are documented.
 *
 * `requires` names the capability the instruction talks about. A keyword whose tool is not in this
 * session would inject an instruction to use something that does not exist, which reads to the model as
 * a contradiction. `tools` is checked against the caller's active tool names.
 */
export const MAGIC_KEYWORDS = {
  ultrathink: {
    desc: 'Ask for careful multi-step reasoning on this turn.',
    instruction:
      'The user asked for extra care on this turn.\n'
      + '- Think the problem through before acting: what the code does now, what the change has to\n'
      + '  preserve, and which failure modes are plausible.\n'
      + '- Prefer several small verified steps over one large change. Run the check after each.\n'
      + '- Do not narrate the deliberation in the answer; the care shows in the result.',
  },
  chillax: {
    desc: 'Ask for a brief, low-effort answer on this turn.',
    instruction:
      'The user asked for a short answer on this turn.\n'
      + '- Do the task with the least work that is correct, and keep the reply to a few lines.\n'
      + '- Do not explore beyond what the request needs, and do not offer alternatives.',
  },
  orchestrate: {
    desc: 'Split substantial independent work across subagents.',
    requires: ['Agent', 'AgentSwarm'],
    instruction:
      'The user asked for orchestration on this turn.\n'
      + '- Scope the whole request first, then identify the parts that are genuinely independent.\n'
      + '- Run those parts in parallel with AgentSwarm, giving each subagent a distinct, non-overlapping\n'
      + '  scope. Do not delegate work that depends on another part.\n'
      + '- Verify each phase\'s result before building on it, and continue until the request is done.',
  },
};

/** Names only, for a picker or a help line. */
export function keywordNames() {
  return Object.keys(MAGIC_KEYWORDS);
}

/**
 * Blank out the regions a keyword must not match in, keeping every offset in place.
 *
 * REPLACING WITH SPACES RATHER THAN DELETING keeps the result the same length, so an index found in the
 * blanked copy is the same index in the original. Deleting would shift everything after the first fence
 * and every later match would land in the wrong place.
 */
function blankNonProse(text) {
  const s = String(text || '');
  const out = s.split('');
  const blank = (from, to) => {
    for (let i = from; i < to && i < out.length; i++) {
      if (out[i] !== '\n') out[i] = ' ';
    }
  };
  // Fenced blocks: ``` or ~~~ at the start of a line, through the closing fence of the same kind.
  const fence = /^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1?\2[^\n]*|$)/gm;
  let m;
  while ((m = fence.exec(s)) !== null) blank(m.index, m.index + m[0].length);
  // Inline code: a run of backticks, its content, and a matching run of the same length.
  const span = /(`+)[^\n]*?\1/g;
  while ((m = span.exec(s)) !== null) blank(m.index, m.index + m[0].length);
  // HTML/XML comments and tags, with their contents.
  const comment = /<!--[\s\S]*?-->/g;
  while ((m = comment.exec(s)) !== null) blank(m.index, m.index + m[0].length);
  const tag = /<[/!]?[A-Za-z][^>\n]*>/g;
  while ((m = tag.exec(s)) !== null) blank(m.index, m.index + m[0].length);
  // A WHOLE ELEMENT, contents included. `<kbd>orchestrate</kbd>` is markup, not prose, and the word between
  // two tags is as much a label as the tag itself — a reader pasting an HTML snippet must not change the turn
  // because a tag happened to sit next to a word.
  const element = /<([A-Za-z][\w-]*)\b[^>\n]*>[\s\S]*?<\/\1\s*>/g;
  while ((m = element.exec(s)) !== null) blank(m.index, m.index + m[0].length);
  return out.join('');
}

/**
 * The keywords a prompt actually asks for.
 *
 * `tools` is the set of tool names active for this turn; a keyword whose requirement is missing is
 * skipped rather than injected. A session without AgentSwarm told to orchestrate would be told to use a
 * tool it does not have.
 *
 * Returns the matched names in the order they first appear, so a notice lists them the way the reader
 * wrote them.
 */
export function matchKeywords(text, tools) {
  const prose = blankNonProse(text);
  const have = tools instanceof Set ? tools : new Set(Array.isArray(tools) ? tools : []);
  const found = [];
  for (const [name, spec] of Object.entries(MAGIC_KEYWORDS)) {
    if (spec.requires && !spec.requires.every((t) => have.has(t))) continue;
    // A STANDALONE WORD: not preceded or followed by a letter, digit, underscore, slash, backslash,
    // hyphen, dot or a call parenthesis. `\b` alone would accept `orchestrate()` and `orchestrate.ts`.
    //
    // THE PATH OPERATOR COUNTS TOO. `foo::orchestrate` is a qualified name in Rust and a namespaced
    // symbol elsewhere; a word behind `::` is part of an identifier, not a word the reader typed.
    const re = new RegExp(`(?<![\\w/\\\\.:-])${name}(?![\\w/\\\\.:-])(?!\\s*\\()`, 'i');
    const hit = re.exec(prose);
    if (hit) found.push({ name, at: hit.index, instruction: spec.instruction });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.name);
}

/** The instruction block for a set of matched keywords, or '' when none matched. */
export function keywordInstructions(names) {
  const list = (Array.isArray(names) ? names : []).filter((n) => MAGIC_KEYWORDS[n]);
  if (!list.length) return '';
  return list.map((n) => MAGIC_KEYWORDS[n].instruction).join('\n\n');
}
