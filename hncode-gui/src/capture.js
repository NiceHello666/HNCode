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

const WIDTH = 760;
const PAD = 22;
const LINE = 22;
const FONT = '13px system-ui, -apple-system, "Segoe UI", sans-serif';
const BOLD = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif';

function wrap(ctx, text, maxWidth) {
  const out = [];
  for (const paragraph of String(text || '').split(/\r?\n/)) {
    if (!paragraph) { out.push(''); continue; }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line ? line + ' ' + word : word;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        out.push(line);
        line = word;
      } else line = candidate;
    }
    out.push(line);
  }
  return out;
}

export function createCapture({ t, $, state, saveImage }) {
  let picked = null;

  function open() {
    const list = $('#captureList');
    list.textContent = '';
    $('#captureAll').checked = true;
    picked = null;
    state.messages.forEach((m, i) => {
      if (!m.text || (m.role !== 'user' && m.role !== 'assistant')) return;
      const label = el('label', 'capture-row');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = true;
      box.addEventListener('change', () => {
        if (picked) picked[i] = box.checked;
      });
      label.appendChild(box);
      const role = m.role === 'user' ? t('chat.you') : t('chat.assistant');
      const preview = String(m.text).replace(/\s+/g, ' ').slice(0, 80);
      label.appendChild(el('span', '', role + ': ' + preview));
      if (!picked) picked = {};
      picked[i] = true;
      list.appendChild(label);
    });
    $('#captureSheet').hidden = false;
  }

  function setAll(checked) {
    picked = null;
    document.querySelectorAll('#captureList input').forEach((box) => { box.checked = checked; });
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
      m.text && (m.role === 'user' || m.role === 'assistant')
      && (all || (picked && picked[i])));
    if (!chosen.length) return;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    // measureText in wrap() must use the same font the final drawing uses.
    ctx.font = FONT;
    const lines = [];
    for (const m of chosen) {
      const role = m.role === 'user' ? t('chat.you') : t('chat.assistant');
      lines.push({ role, bold: true });
      for (const line of wrap(ctx, m.text, WIDTH - PAD * 2)) lines.push({ text: line });
      lines.push({ gap: true });
    }
    // Chromium caps canvas height (~16384px). At dpr 2 that is about 4000 lines.
    const MAX_LINES = 3600;
    const truncated = lines.length > MAX_LINES;
    if (truncated) lines.length = MAX_LINES;
    if (truncated) lines.push({ text: t('capture.truncated'), bold: true });
    const height = Math.max(120, PAD * 2 + lines.reduce((h, l) => h + (l.gap ? LINE / 2 : LINE), 0));
    const dpr = 2;
    canvas.width = WIDTH * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, WIDTH, height);
    ctx.textBaseline = 'top';
    let y = PAD;
    for (const l of lines) {
      if (l.gap) { y += LINE / 2; continue; }
      ctx.font = l.bold ? BOLD : FONT;
      ctx.fillStyle = l.bold ? '#1d4ed8' : '#1f2937';
      ctx.fillText(l.bold ? l.role : l.text, PAD, y);
      y += LINE;
    }
    await saveImage(canvas.toDataURL('image/png'));
    close();
  }

  return { open, close, save, setAll };
}
