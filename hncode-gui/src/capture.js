// Save selected conversation messages as a PNG.
//
// A terminal cannot capture its transcript as an image, so this is a legitimate desktop-only
// action. The renderer owns selection and canvas drawing; the main process owns the native save
// dialog and the file write. No DOM-to-image dependency: the canvas is drawn directly from the
// message text so it works with the same fonts and colours in every build.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
export function createCapture({ t, $, state, saveImage, exportMd }) {
  let picked = null;

  function open() {
    const list = $('#captureList');
    list.textContent = '';
    $('#captureAll').checked = true;
    picked = null;
    state.messages.forEach((m, i) => {
      const hasText = !!String(m.text || '').trim();
      const hasTools = !!(m.tools && m.tools.length);
      if (!hasText && !hasTools) return;
      if (m.role !== 'user' && m.role !== 'assistant') return;
      const label = el('label', 'capture-row on');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = true;
      const syncRow = () => {
        label.classList.toggle('on', box.checked);
        if (picked) picked[i] = box.checked;
      };
      box.addEventListener('change', syncRow);
      label.appendChild(box);
      const role = m.role === 'user' ? t('chat.you') : t('chat.assistant');
      label.appendChild(el('span', 'capture-who', role));
      const preview = hasText
        ? String(m.text).replace(/\s+/g, ' ').slice(0, 90)
        : (m.tools || []).map((x) => x.name).filter(Boolean).join(', ');
      label.appendChild(el('span', 'capture-what', preview));
      if (!picked) picked = {};
      picked[i] = true;
      list.appendChild(label);
    });
    $('#captureSheet').hidden = false;
  }


  function setAll(checked) {
    picked = null;
    document.querySelectorAll('#captureList input').forEach((box) => {
      box.checked = checked;
      const row = box.closest('.capture-row');
      if (row) row.classList.toggle('on', checked);
    });
    if (checked) return;
    picked = {};
    state.messages.forEach((m, i) => {
      if (m.text && (m.role === 'user' || m.role === 'assistant')) picked[i] = false;
    });
  }


  function close() { $('#captureSheet').hidden = true; }

  async function save() {
    const all = $('#captureAll').checked;
    const chosen = state.messages.filter((m, i) =>
      (m.text || (m.tools && m.tools.length))
      && (m.role === 'user' || m.role === 'assistant')
      && (all || (picked && picked[i])));
    if (!chosen.length) return;

    const rows = chosen.map((m) => ({
      role: m.role,
      text: m.text || '',
      tools: m.tools || [],
    }));
    if ($('#captureMd').checked) {
      // TEXT, not a picture: the same selection written as Markdown, for feeding into another
      // session or for grepping. A picture is for sharing; a file is for reuse.
      await exportMd(rows, ($('#convoTitle').textContent || '').trim());
    } else {
      // The main process screenshots a hidden window that renders these rows through the SAME
      // code the transcript uses, so the picture is the conversation as it looks — bubbles,
      // markdown, tool cards — instead of a redrawing that only shares the text.
      await saveImage(rows);
    }
    close();
  }

  return { open, close, save, setAll };
}
