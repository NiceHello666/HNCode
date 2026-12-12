// Session-end actions.
//
// The last reply in a conversation is where a reader's eye already is, so that is where the
// actions belong — a row of quiet icons that name themselves on hover. Mirrors the desktop
// pattern in Claude Code and DSH.
//
// WHAT BELONGS HERE, and why:
//   copy      — the CLI has /copy, copying the last assistant message. Same operation.
//   image     — saving the conversation as a PNG is IMPOSSIBLE in a terminal, so a desktop may
//               own it. It is the one legitimate GUI-only action here.
//
// WHAT DOES NOT: retry (TUI could have it but does not), and undo/compact/fork, which are
// destructive enough that a one-click icon would be a mistake. Those stay typed commands.

const el = (tag, cls, text, title) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  if (title) n.title = title;
  return n;
};

/** The last assistant message with actual prose, which is what /copy copies. */
export function lastReply(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && String(m.text || '').trim()) return m;
  }
  return null;
}

export function createSessionActions({ t, $, state, openCapture, exportMd, copyText, msgIcon }) {
  /** Append an action bar under the last message, or do nothing if there is no reply. */
  function paint() {
    const existing = $('#sessionActions');
    if (existing) existing.remove();

    const reply = lastReply(state.messages);
    if (!reply) return;

    const bar = el('div', 'session-actions');
    bar.id = 'sessionActions';

    // ICON BUTTONS, the same drawn set (msgIcon) the message rows use — one stroke language, no
    // font glyphs, nothing that can render as a box. Each keeps its text title for the tooltip.
    const copy = el('button', 'sa-btn');
    copy.type = 'button';
    copy.title = t('action.copyLast');
    copy.appendChild(msgIcon('copy'));
    copy.addEventListener('click', async () => {
      // THE CLIPBOARD IS THE MAIN PROCESS'S. `navigator.clipboard` throws "Document is not
      // focused" when the window is not the focused one, and the catch turned that into a quiet
      // "!" — a button that had failed looked exactly like one that had done nothing.
      if (await copyText(reply.text)) {
        copy.replaceChildren(msgIcon('check'));
        copy.classList.add('done');
      } else {
        copy.classList.add('failed');
      }
      setTimeout(() => {
        copy.replaceChildren(msgIcon('copy'));
        copy.classList.remove('done', 'failed');
      }, 1400);
    });
    bar.appendChild(copy);

    // The image action needs the main process: only it can rasterise a window.
    const image = el('button', 'sa-btn');
    image.type = 'button';
    image.title = t('action.saveImage');
    image.appendChild(msgIcon('image'));
    image.addEventListener('click', () => openCapture && openCapture());
    bar.appendChild(image);

    const md = el('button', 'sa-btn');
    md.type = 'button';
    md.title = t('action.exportMd');
    md.appendChild(msgIcon('doc'));
    md.addEventListener('click', async () => {
      const rows = (state.messages || []).map((m) => ({ role: m.role, text: m.text || '', tools: m.tools || [] }));
      if (!rows.some((r) => r.role === 'user' || r.role === 'assistant')) return;
      await exportMd(rows, ($('#convoTitle').textContent || '').trim());
    });
    bar.appendChild(md);

    $('#chatBody').appendChild(bar);
  }

  return { paint };
}
