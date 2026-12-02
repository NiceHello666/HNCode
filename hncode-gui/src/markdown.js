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
function codeBlock(source, lang) {
  const wrap = el2('div', 'md-pre-wrap');

  const bar = el2('div', 'md-pre-bar');
  bar.appendChild(el2('span', 'md-pre-lang', lang || 'text'));

  const copy = el2('button', 'md-copy', 'Copy');
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source);
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy'; }, 1400);
    } catch {
      copy.textContent = 'Copy failed';
      setTimeout(() => { copy.textContent = 'Copy'; }, 1400);
    }
  });
  bar.appendChild(copy);
  wrap.appendChild(bar);

  if (lang === 'mermaid') {
    const box = el2('div', 'md-mermaid', source);
    box.dataset.diagram = source;
    wrap.appendChild(box);
    return wrap;
  }
  if (['math', 'tex', 'latex'].includes(lang)) {
    const math = el2('div', 'md-math-block', source);
    math.dataset.tex = source;
    wrap.appendChild(math);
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

    // A task item is a list item with a checkbox. The CLI draws ✓ / ○ and keeps the content
    // plain; here the checkbox is a real input so it reads the way a task list should.
    const task = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (task) {
      flush();
      const list = el2('ul', 'md-list md-tasks');
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        const item = el2('li', 'md-task');
        const box = el2('span', 'md-task-box', m[1] === ' ' ? '○' : '✓');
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
