// Markdown for assistant replies in the GUI.
//
// THE SUBSET IS HNCODE'S OWN, not a guess. `src/markdown.js` in the CLI renders to ANSI rows, so
// it cannot be reused in a DOM, but what it RECOGNISES is the contract: fenced code (labelled
// with the language), tables, headings, blockquotes, lists including task checkboxes, and the
// inline set bold / italic / strike / code / link. A reply therefore renders the same structures
// in both front ends; only the medium differs.
//
// Math fences and mermaid blocks are the two exceptions: the CLI typesets them into a bitmap
// through a TeX/Mermaid pipeline, and this renderer shows the fence's source in a labelled block
// until an equivalent browser-side renderer is wired in. That is honest — the content is there —
// where silently drawing nothing would not be.
//
// NOTHING FROM THE MODEL IS INSERTED AS HTML. Every branch builds DOM nodes and sets textContent,
// so a reply containing `<img onerror=…>` is displayed, not executed.


function el2(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// THE MARKDOWN RENDERER HAS ITS OWN COPY, and it is the only translated text in this file.
//
// `renderMarkdown` is called from the transcript before `app.js` has a language in hand, so the
// lookup is INJECTED rather than imported — that keeps this module free of the i18n table and of
// the module cycle it would create (i18n → app → markdown). English is the fallback, which is
// what a caller that never injects gets.
let tr = (key, fallback) => fallback;

/** Point the code block's copy button at the current UI language. */
export function setMarkdownLang(fn) { tr = typeof fn === 'function' ? fn : tr; }

// MERMAID, LOADED ONCE AND CONFIGURED FOR THE THEME.
//
// The import is dynamic and happens on the first diagram: the bundle is ~3MB and a conversation with no
// diagrams should not pay for it. It is a local file under `node_modules`, not a CDN — a desktop window
// must not need the network to draw a reply it already has.
let mermaidPromise = null;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = (async () => {
      // ONE LEVEL UP: this module lives in `hncode-gui/src/`, and the dependency is in the package root.
      const mod = await import('../node_modules/mermaid/dist/mermaid.esm.min.mjs');
      const api = mod.default || mod;
      api.initialize({
        startOnLoad: false,
        // NO CLICK HANDLERS FROM THE MODEL'S TEXT. A diagram is data; a link in one is not an invitation,
        // and `securityLevel: strict` is what makes mermaid sanitise the labels it renders.
        securityLevel: 'strict',
        theme: 'base',
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif',
        // THE PALETTE COMES FROM THE WINDOW, not from one of mermaid's built-in themes: the diagram sits
        // beside the prose and has to look like it belongs to the same interface.
        themeVariables: mermaidTheme(),
      });
      return api;
    })().catch((e) => { mermaidPromise = null; throw e; });
  }
  return mermaidPromise;
}

/** The window's colours, in the names mermaid gives them. */
function mermaidTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const bg = v('--panel', '#ffffff');
  const fg = v('--fg', '#171717');
  const line = v('--line', '#cccccc');
  const dim = v('--fg-dim', '#555555');
  return {
    background: bg,
    primaryColor: bg,
    primaryTextColor: fg,
    primaryBorderColor: line,
    secondaryColor: v('--panel-3', '#eeeeee'),
    tertiaryColor: v('--panel-2', '#f5f5f5'),
    lineColor: dim,
    textColor: fg,
    mainBkg: bg,
    nodeBorder: line,
    clusterBkg: v('--panel-2', '#f5f5f5'),
    clusterBorder: line,
    titleColor: fg,
    edgeLabelBackground: bg,
  };
}

// ONE RENDER PER SOURCE, kept for the life of the window. The transcript rebuilds while a render is in
// flight, so every copy is painted from the memo rather than re-rendering.
const diagramCache = new Map();
let diagramSeq = 0;

function renderDiagram(source) {
  if (!diagramCache.has(source)) {
    diagramCache.set(source, (async () => {
      try {
        const api = await loadMermaid();
        // A UNIQUE ID PER RENDER: mermaid writes a temporary node under this id and the SVG it returns
        // carries it, so reusing one id makes a second diagram overwrite the first.
        diagramSeq += 1;
        const out = await api.render(`mmd-${diagramSeq}`, source);
        return out && out.svg ? out.svg : null;
      } catch { return null; }
    })());
    if (diagramCache.size > 24) diagramCache.delete(diagramCache.keys().next().value);
  }
  return diagramCache.get(source);
}

/** Every box currently showing this source, so a rebuilt one is painted too. */
function diagramBoxes(source) {
  const out = [];
  for (const n of document.querySelectorAll('.md-mermaid')) {
    if (n.dataset.diagram === source) out.push(n);
  }
  return out;
}

async function paintDiagram(box, source) {
  const svg = await renderDiagram(source);
  const targets = diagramBoxes(source);
  if (box.isConnected && !targets.includes(box)) targets.push(box);
  if (!targets.length) return;

  if (!svg) {
    // NOT A DIAGRAM MERMAID UNDERSTANDS. The source is the honest display; a blank box would read as a
    // bug in the reply.
    for (const n of targets) {
      n.classList.add('md-mermaid-source');
      n.textContent = source;
    }
    return;
  }

  for (const n of targets) {
    if (n.querySelector('svg')) continue;   // already drawn
    n.classList.remove('md-mermaid-source');
    n.textContent = '';
    // MERMAID'S OWN OUTPUT: sanitised by `securityLevel: strict`, which strips scripts and event
    // handlers. It is the one place model-supplied text reaches `innerHTML`, and it reaches it through
    // the renderer that exists to make it safe.
    n.innerHTML = svg;
    const art = n.querySelector('svg');
    if (art) {
      // AT ITS OWN SIZE, EVERY TIME. mermaid writes `width="100%"` and I used to add `max-width: 100%`
      // inline on top — the SVG was then squeezed to the card while its viewBox kept the aspect ratio,
      // so a wide timeline came out as a band of pale lines a few pixels tall. The natural size from the
      // viewBox is what makes it legible; the box scrolls.
      const vb = (art.getAttribute('viewBox') || '').split(/[\s,]+/);
      const natural = vb.length === 4 ? Number(vb[2]) || 0 : 0;
      art.removeAttribute('style');
      art.removeAttribute('height');
      // THE WIDTH COMES FROM THE VIEWBOX, not from `width="100%"`: a fixed pixel width is what makes the
      // box scroll rather than the drawing shrink. Height is left to the aspect ratio.
      if (natural > 0) art.setAttribute('width', String(Math.ceil(natural)));
      art.style.maxWidth = 'none';
      art.style.height = 'auto';
      art.style.display = 'block';
    }
  }
}

// KATEX, LOADED ONCE. The module is ~590KB and the CSS ~23KB; both are local files under
// `node_modules`, so drawing a formula needs no network. A window that never shows maths never
// loads either.
let katexPromise = null;

function loadKatex() {
  if (!katexPromise) {
    katexPromise = (async () => {
      if (!document.getElementById('katex-css')) {
        const link = document.createElement('link');
        link.id = 'katex-css';
        link.rel = 'stylesheet';
        link.href = '../node_modules/katex/dist/katex.min.css';
        document.head.appendChild(link);
      }
      const mod = await import('../node_modules/katex/dist/katex.mjs');
      return mod.default || mod;
    })().catch((e) => { katexPromise = null; throw e; });
  }
  return katexPromise;
}

/**
 * Typeset one formula into its node.
 *
 * `display` is the difference KaTeX itself draws: a display formula is laid out on its own line at full
 * size, an inline one sits in the sentence. `throwOnError: false` is what keeps an unsupported command
 * from leaving a red error string in the middle of a reply — it renders the source in the formula font
 * instead, which the reader can still read.
 */
async function paintFormula(node, tex, display) {
  // AN ALGORITHM IS NOT A FORMULA. KaTeX answers a parse error for every line of one.
  if (isPseudocode(tex)) { await paintPseudocode(node, tex); return; }
  let katex = null;
  try { katex = await loadKatex(); } catch { return; }   // the source stays
  // THE NODE MAY HAVE BEEN REPLACED while the module loaded: the transcript rebuilds on every chunk.
  const targets = [];
  for (const n of document.querySelectorAll('.md-math[data-tex], .md-math-block[data-tex]')) {
    if (n.dataset.tex === tex) targets.push(n);
  }
  if (node.isConnected && !targets.includes(node)) targets.push(node);
  if (!targets.length) return;

  for (const n of targets) {
    if (n.querySelector('.katex')) continue;   // already typeset
    let html = '';
    try {
      html = katex.renderToString(tex, { throwOnError: false, displayMode: !!display, output: 'html' });
    } catch { continue; }
    n.classList.add('md-tex-drawn');
    n.textContent = '';
    // KATEX OUTPUT is its own DOM, built from the formula — the same trust boundary as mermaid's.
    n.innerHTML = html;
  }
}

// PSEUDOCODE IS NOT MATHEMATICS, and KaTeX cannot draw it.
//
// `\begin{algorithm}` and `\begin{algorithmic}` are LaTeX document environments from the `algorithms`
// bundle: numbered steps, a caption, indentation, `\State` and `\Repeat`. KaTeX and MathJax both refuse
// them — correctly, they typeset formulas — so a model writing an algorithm produced a wall of red parse
// errors. `pseudocode.js` exists for exactly this: it reads those environments and lays them out as HTML,
// with the math inside them handed to KaTeX.
let pseudocodePromise = null;

function loadPseudocode() {
  if (!pseudocodePromise) {
    pseudocodePromise = (async () => {
      // THE LIBRARY LOOKS FOR A GLOBAL `katex`. It reads `typeof katex` at construction time, so the module
      // has to be on `window` before the bundle is evaluated.
      const mod = await import('../node_modules/katex/dist/katex.mjs');
      window.katex = mod.default || mod;
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '../node_modules/pseudocode/build/pseudocode.min.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
      if (!document.getElementById('pseudocode-css')) {
        const link = document.createElement('link');
        link.id = 'pseudocode-css';
        link.rel = 'stylesheet';
        link.href = '../node_modules/pseudocode/build/pseudocode.min.css';
        document.head.appendChild(link);
      }
      return window.pseudocode;
    })().catch((e) => { pseudocodePromise = null; throw e; });
  }
  return pseudocodePromise;
}

/** Is this fence an algorithm, rather than a formula? */
function isPseudocode(tex) {
  return /\\begin\{(algorithm|algorithmic|algpseudocode|algorithm2e)\}/.test(String(tex || ''));
}

/**
 * The formula inside its display delimiters, without them.
 *
 * A fence labelled `latex` usually holds what would go in a document — `\[ … \]`, `$$ … $$`, or a
 * `\begin{equation}` — and KaTeX takes only the expression. It sees a `\[` it did not expect and answers
 * with a parse error, so the reader gets a paragraph of red TeX instead of the formula.
 */
function stripMathDelimiters(tex) {
  let s = String(tex == null ? '' : tex).trim();
  // FENCE AND DISPLAY PAIRS, outermost only: a formula may legitimately contain `\[` in a string.
  const pairs = [
    [/^\\\[([\s\S]*?)\\\]$/, 1],
    [/^\$\$([\s\S]*?)\$\$$/, 1],
    [/^\\\(([\s\S]*?)\\\)$/, 1],
    [/^\$([\s\S]*?)\$$/, 1],
    [/^\\begin\{equation\*?\}([\s\S]*?)\\end\{equation\*?\}$/, 1],
    [/^\\begin\{displaymath\}([\s\S]*?)\\end\{displaymath\}$/, 1],
    [/^\\begin\{align\*?\}([\s\S]*?)\\end\{align\*?\}$/, 1],
  ];
  for (const [re, group] of pairs) {
    const m = re.exec(s);
    if (m) { s = String(m[group] || '').trim(); break; }
  }
  return s;
}

/**
 * Typeset an algorithm into its node.
 *
 * THE OPTIONAL ARGUMENT IS STRIPPED. `\begin{algorithmic}[1]` means "number every line", which is what
 * `lineNumber: true` does anyway — and this library's parser rejects the bracket form outright.
 */
async function paintPseudocode(node, tex) {
  let lib = null;
  try { lib = await loadPseudocode(); } catch { return; }   // the source stays
  if (!lib) return;

  const targets = [];
  for (const n of document.querySelectorAll('.md-math-block[data-tex]')) {
    if (n.dataset.tex === tex) targets.push(n);
  }
  if (node.isConnected && !targets.includes(node)) targets.push(node);
  if (!targets.length) return;

  let html = '';
  try {
    html = lib.renderToString(String(tex).replace(/(\\begin\{algorithmic\})\s*\[[^\]]*\]/g, '$1'), {
      lineNumber: true,
      commentDelimiter: ' // ',
    });
  } catch {
    // outside what this renderer knows: the source is the honest display, and it is still readable LaTeX
    for (const n of targets) n.classList.add('md-tex-source-only');
    return;
  }

  for (const n of targets) {
    if (n.querySelector('.ps-algorithm')) continue;   // already typeset
    n.classList.add('md-tex-drawn', 'md-pseudocode');
    n.textContent = '';
    n.innerHTML = html;
  }
}
/** The class name a renderer role maps to. Unknown roles render as plain text. */
function roleClass(role) {
  switch (role) {
    case 'border': return 'dg-border';
    case 'edge': return 'dg-edge';
    case 'text': return 'dg-text';
    case 'title': return 'dg-title';
    default: return 'dg-none';
  }
}

/** The language of a fence, normalised to something safe for a class name and a label. */
function fenceLang(info) {
  const raw = String(info || '').trim().split(/\s+/)[0] || '';
  return raw.replace(/[^\w#+.-]/g, '').slice(0, 24);
}

/**
 * Inline spans: `code`, **bold**, *italic*, ~~strike~~, [text](url), $math$.
 *
 * One pass with a single alternation, so a `**` inside backticks stays literal — the code branch
 * matches first and consumes it.
 */
// NO MERMAID RENDERER for the same reason there is no math one: the CLI draws diagrams as a
// terminal bitmap and has no structured output for a window. The fence keeps its SOURCE, in a
// labelled block, which is what the terminal falls back to as well.

// NO MATH RENDERER. The CLI typesets formulas into a terminal bitmap through its TeX pipeline;
// that pipeline has no SVG output for a window to use, and the bridge that pretended otherwise
// was removed. The fence and the `$…$` span keep their SOURCE visible, which is what the
// terminal falls back to when it cannot place a formula either.

function inlineInto(parent, text) {
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\n]+)\*|~~([^~]+)~~|\[([^\]]+)\]\(([^)\s]+)\)|\$([^$\n]+)\$/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    if (m[1] !== undefined) {
      parent.appendChild(el2('code', 'md-code', m[1]));
    } else if (m[2] !== undefined || m[3] !== undefined) {
      parent.appendChild(el2('strong', null, m[2] !== undefined ? m[2] : m[3]));
    } else if (m[4] !== undefined) {
      parent.appendChild(el2('em', null, m[4]));
    } else if (m[5] !== undefined) {
      parent.appendChild(el2('del', null, m[5]));
    } else if (m[6] !== undefined) {
      // Only http(s) becomes a link: a `javascript:` URL in a reply stays inert text.
      if (/^https?:\/\//i.test(m[7])) {
        const a = el2('a', null, m[6]);
        a.href = m[7];
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        // Opened by the system browser, not by this window: `target=_blank` asks Electron for
        // a new window it does not grant, so the click used to do nothing at all.
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          try { window.hncode?.openExternal(a.href); } catch { /* no bridge */ }
        });
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(m[6]));
      }
    } else if (m[8] !== undefined) {
      const math = el2('span', 'md-math', m[8]);
      math.dataset.tex = m[8];
      parent.appendChild(math);
      paintFormula(math, m[8], false);
    }
    last = re.lastIndex;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

/**
 * A fenced block: a labelled card with a copy button.
 *
 * The label is the fence's own language, printed as written. The copy button copies the raw
 * source, not the rendered DOM, which is what pasting into an editor needs.
 */
/**
 * Finish the parts of a Markdown tree that are drawn asynchronously.
 *
 * A cached tree is a photograph taken mid-flight: the mermaid boxes and the formulas are still showing
 * their source, because their painters had not answered when the tree was cached. Every clone needs
 * them restarted — the renderer results are memoised, so this costs a lookup.
 */
export function wakeAsyncBlocks(root) {
  if (!root || !root.querySelectorAll) return;
  for (const box of root.querySelectorAll('.md-mermaid')) {
    if (box.querySelector('svg')) continue;   // already drawn by mermaid
    if (!box.dataset.diagram) continue;
    paintDiagram(box, box.dataset.diagram);
  }
  for (const node of root.querySelectorAll('.md-math[data-tex], .md-math-block[data-tex]')) {
    // A FORMULA IS DONE WHEN ITS SVG IS THERE; an algorithm is done when its table is.
    if (node.querySelector('svg') || node.querySelector('.ps-algorithm')) continue;
    const display = node.classList.contains('md-math-block');
    paintFormula(node, node.dataset.tex, display);
  }
}
function codeBlock(source, lang) {
  const wrap = el2('div', 'md-pre-wrap');

  const bar = el2('div', 'md-pre-bar');
  bar.appendChild(el2('span', 'md-pre-lang', lang || 'text'));

  const copy = el2('button', 'md-copy', tr('md.copy', 'Copy'));
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    // THROUGH THE MAIN PROCESS. `navigator.clipboard` throws "Document is not focused" when the
    // window is not the focused one, and the catch turned that into "Copy failed" for a button
    // that had done nothing wrong.
    let ok = false;
    try {
      if (window.hncode && window.hncode.clipboard) {
        ok = !!(await window.hncode.clipboard.write(source));
      } else {
        await navigator.clipboard.writeText(source);
        ok = true;
      }
    } catch { ok = false; }
    copy.textContent = ok ? tr('md.copied', 'Copied') : tr('md.copyFailed', 'Copy failed');
    setTimeout(() => { copy.textContent = tr('md.copy', 'Copy'); }, 1400);
  });
  bar.appendChild(copy);
  wrap.appendChild(bar);

  if (lang === 'mermaid') {
    // THE SOURCE IS SHOWN FIRST, then replaced by the drawing when it arrives. The renderer lives
    // in the main process and is async; a block that waited blank would be a hole in the reply
    // for as long as the round trip takes, and a block that showed nothing at all when the diagram
    // type was unsupported would look like a rendering bug.
    const box = el2('div', 'md-mermaid', source);
    box.dataset.diagram = source;
    wrap.appendChild(box);
    paintDiagram(box, source);
    return wrap;
  }
  if (['math', 'tex', 'latex'].includes(lang)) {
    // THE DELIMITERS COME OFF. A display-math fence usually holds `\[ … \]` or `$$ … $$` — the marks that
    // would introduce the formula in a document — and KaTeX takes the formula itself: it answers "expected
    // a math expression" for a `\[` it was not expecting, which is the red text a reader sees instead of
    // the formula.
    const body = stripMathDelimiters(source);
    const math = el2('div', 'md-math-block', body);
    math.dataset.tex = body;
    wrap.appendChild(math);
    paintFormula(math, body, true);
    return wrap;
  }
  const pre = el2('pre', 'md-pre');
  if (lang) pre.dataset.lang = lang;
  // HIGHLIGHTED BY THE TERMINAL'S TOKENIZER, and still one piece of text: the spans carry
  // colour, the characters are unchanged, so a reader selecting the block gets exactly the
  // source. The colour arrives from main (the CLI owns the palette), so the plain text is
  // painted first and replaced — a code block that waited blank would be worse.
  const plain = el2('span');
  plain.textContent = source;
  pre.appendChild(plain);
  colourWithCli(pre, source, lang);
  wrap.appendChild(pre);
  return wrap;
}

/**
 * Replace a code block's text with the CLI's colouring.
 *
 * `lang` is the label the fence carried; when it is empty the tokenizer still runs so literals
 * and comments are picked out, which is what the terminal does too.
 */
function colourWithCli(pre, source, lang) {
  if (!window.hncode || !window.hncode.highlight) return;
  const lines = String(source).split('\n');
  // A VERY LONG BLOCK STAYS PLAIN. The colouring is a round trip through the main process: one
  // line per element, one span per token run back. For a thousand-line file that is tens of
  // thousands of nodes for a block nobody reads token by token. The source is already on screen.
  if (lines.length > 400) return;
  window.hncode.highlight.lines(lines, lang || null).then((coloured) => {
    if (!coloured || !pre.isConnected) return;
    pre.textContent = '';
    for (const runs of coloured) {
      for (const run of runs) {
        const span = el2('span');
        span.textContent = run.text;
        if (run.color) span.style.color = run.color;
        if (run.bold) span.style.fontWeight = '600';
        pre.appendChild(span);
      }
      pre.appendChild(document.createTextNode('\n'));
    }
  }).catch(() => { /* the plain text stays */ });
}

/** A table: a header line, a `---|---` separator, then body rows. */
function tableBlock(headerLine, bodyLines) {
  const split = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

  const tbl = el2('table', 'md-table');
  const thead = el2('thead');
  const htr = el2('tr');
  for (const cell of split(headerLine)) {
    const th = el2('th');
    inlineInto(th, cell);
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  tbl.appendChild(thead);

  const tbody = el2('tbody');
  for (const line of bodyLines) {
    const tr = el2('tr');
    for (const cell of split(line)) {
      const td = el2('td');
      inlineInto(td, cell);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  if (bodyLines.length) tbl.appendChild(tbody);

  // Tables can be wider than the bubble; this keeps them scrollable rather than squashed.
  const wrap = el2('div', 'md-table-wrap');
  wrap.appendChild(tbl);
  return wrap;
}

/**
 * Render Markdown into a DocumentFragment.
 *
 * Block constructs are recognised by their first line, exactly as the CLI's renderer does; a
 * line that is none of them accumulates into the current paragraph, and a blank line closes it.
 */
export function renderMarkdown(src) {
  const frag = document.createDocumentFragment();
  const lines = String(src == null ? '' : src).replace(/\r\n/g, '\n').split('\n');

  let i = 0;
  let para = null;
  const flush = () => {
    if (para && para.textContent.trim()) frag.appendChild(para);
    para = null;
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code. A missing closing fence means the reply is still streaming; the rest of the
    // text is the block, which beats showing a raw ``` to the reader.
    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      flush();
      const lang = fenceLang(fence[1]);
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i++; }
      i++;
      frag.appendChild(codeBlock(body.join('\n'), lang));
      continue;
    }

    if (!line.trim()) { flush(); i++; continue; }

    // TABLE, before the heading check: a header row starts with `|`, never with `#`.
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:-]*-[\s|:-]*$/.test(lines[i + 1])) {
      flush();
      const header = line;
      i += 2;                       // header + separator
      const body = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { body.push(lines[i]); i++; }
      frag.appendChild(tableBlock(header, body));
      continue;
    }

    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const node = el2('h' + Math.min(6, h[1].length), 'md-h');
      inlineInto(node, h[2]);
      frag.appendChild(node);
      i++;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flush();
      frag.appendChild(el2('hr', 'md-hr'));
      i++;
      continue;
    }

    // A task item is a list item with a checkbox. THE BOX IS CSS (see .md-task-box): a bordered
    // square that every font draws identically, with a rotated-corner check when done. The text
    // content stays empty — a bracket pair in text reads as prose, and a glyph depends on the font.
    const task = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (task) {
      flush();
      const list = el2('ul', 'md-list md-tasks');
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        const item = el2('li', 'md-task');
        const box = el2('span', 'md-task-box', '');
        if (m[1] !== ' ') box.classList.add('done');
        item.appendChild(box);
        const span = el2('span');
        inlineInto(span, m[2]);
        item.appendChild(span);
        list.appendChild(item);
        i++;
      }
      frag.appendChild(list);
      continue;
    }

    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flush();
      const ordered = !!ol;
      const list = el2(ordered ? 'ol' : 'ul', 'md-list');
      while (i < lines.length) {
        const m = ordered ? /^\s*(\d+)[.)]\s+(.*)$/.exec(lines[i]) : /^\s*[-*+]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        const item = el2('li');
        inlineInto(item, ordered ? m[2] : m[1]);
        list.appendChild(item);
        i++;
      }
      frag.appendChild(list);
      continue;
    }

    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const q = el2('blockquote', 'md-quote');
      const body = [];
      while (i < lines.length) {
        const m = /^\s*>\s?(.*)$/.exec(lines[i]);
        if (!m) break;
        body.push(m[1]);
        i++;
      }
      inlineInto(q, body.join('\n'));
      frag.appendChild(q);
      continue;
    }

    if (!para) para = el2('p', 'md-p');
    else para.appendChild(document.createTextNode('\n'));
    inlineInto(para, line);
    i++;
  }

  flush();
  return frag;
}
