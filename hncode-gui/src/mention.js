// @ file references in the composer.
//
// The TUI's contract, in `src/tui.js`: typing `@query` opens a ranked list of paths relative to
// the workspace, and accepting one replaces the WHOLE token with `@relative/path`. This does the
// same in the DOM: the textarea keeps focus, the list narrows as the token grows, and Enter or a
// click inserts the path. Nothing is sent until the user presses Enter again.
//
// Two details from reading the TUI that matter here:
//   * accepting replaces the token, not just inserting at the caret;
//   * directories are listed too, because `@src/` is a useful way to name a whole area.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/** The `@token` under the caret, or null. */
function tokenAt(value, caret) {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  // A token ends at whitespace: a path may contain `/`, `-`, `.` and `_`, but not a space.
  const tail = before.slice(at + 1);
  if (/\s/.test(tail)) return null;
  if (tail.length > 120) return null;
  return { at, query: tail };
}

export function createMention({ t, $, state }) {
  let selected = 0;
  let files = [];
  let token = null;
  let timer = null;

  function close() {
    clearTimeout(timer);
    $('#mentionPanel').hidden = true;
    token = null;
    files = [];
    selected = 0;
  }

  function paint() {
    const list = $('#mentionList');
    list.textContent = '';
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const row = el('div', 'mention-item' + (i === selected ? ' on' : ''));
      // PLAIN ASCII MARKERS. A directory is a trailing slash on its own text; a task is the word
      // "task"; a file needs no marker. Glyphs of this kind render as boxes in fonts that lack them.
      row.appendChild(el('span', 'mention-icon', f.dir ? '/' : (f.isTask ? 'task' : '')));
      row.appendChild(el('span', 'mention-path', f.rel));
      // A TASK ROW NAMES WHAT IT IS. A path's identity is its own text; a task id like `bash1`
      // says nothing, so the summary sits beside it in the dim style the rest of the UI uses.
      if (f.isTask && f.sub) row.appendChild(el('span', 'mention-sub', f.sub));
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();                 // keep focus in the textarea
        accept(i);
      });
      list.appendChild(row);
    }
  }

  function place() {
    const panel = $('#mentionPanel');
    panel.hidden = false;
    // THE VISIBLE COMPOSER. `#composer` is always in the DOM — hidden while the new-session pane
    // is up — so `$('#composer') || …` always took the hidden one and positioned the panel from a
    // zero rect, off screen. That reads exactly like `@` doing nothing.
    const anchor = $('#newPane').hidden
      ? ($('#composer') || $('#newComposer'))
      : ($('#newComposer') || $('#composer'));
    if (!anchor) { panel.hidden = true; return; }
    const r = anchor.getBoundingClientRect();
    panel.style.left = Math.round(r.left) + 'px';
    panel.style.bottom = (window.innerHeight - r.top + 8) + 'px';
  }

  /** Look up workspace files for the token currently under the caret, plus any running tasks. */
  async function refresh(input) {
    const next = tokenAt(input.value, input.selectionStart ?? input.value.length);
    if (!next) { close(); return false; }

    // The same token need not be looked up twice.
    if (token && token.query === next.query && !$('#mentionPanel').hidden) return true;
    token = next;
    try {
      files = await window.hncode.files.mention(state.workspace || '', next.query) || [];
    } catch { files = []; }
    // TASKS JOIN THE LIST, the same way the terminal's mention does: `@task:<id>` cites a
    // background task, and the summary after the id is what a reader recognises it by. The
    // snapshot rides every tool_result, so it is as live as a window can be.
    const tasks = (Array.isArray(state.liveTasks) ? state.liveTasks : [])
      .filter((tk) => tk && tk.id)
      .map((tk) => ({
        rel: 'task:' + tk.id,
        dir: false,
        isTask: true,
        sub: String(tk.summary || tk.status || ''),
      }));
    files = [...files, ...tasks];
    if (!files.length) { close(); return false; }
    selected = Math.min(selected, files.length - 1);
    paint();
    place();
    return true;
  }

  /** Replace the whole @token with the chosen path. */
  function accept(index) {
    const choice = files[index == null ? selected : index];
    const input = $('#prompt')?.matches(':focus') ? $('#prompt') : $('#newPrompt');
    if (!choice || !token || !input) return false;

    const value = input.value;
    const end = input.selectionStart ?? value.length;
    const after = value.slice(end);
    const next = value.slice(0, token.at) + '@' + choice.rel + ' ' + after;
    input.value = next;
    const caret = token.at + choice.rel.length + 2;
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
    input.focus();
    return true;
  }

  /** Called from the textarea's keydown. Returns true when the key was consumed. */
  function keydown(e, input) {
    if ($('#mentionPanel').hidden) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + files.length) % files.length;
      paint();
      return true;
    }
    if ((e.key === 'Enter' && !e.isComposing) || e.key === 'Tab') {
      e.preventDefault();
      return accept();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return true;
    }
    return false;
  }

  // A debounce keeps a fast typist from launching a directory walk per keystroke.
  function changed(input) {
    clearTimeout(timer);
    timer = setTimeout(() => refresh(input), 90);
  }

  return { changed, keydown, close };
}
