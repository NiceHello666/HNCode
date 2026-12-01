// Provider pane, kept in its own module.
//
// It is the one settings page with real editing state — a key that is masked until Edit, edits
// that accumulate until Save — and that state plus its rendering is more than belongs inline in
// app.js, where every edit risked the surrounding wiring.
//
// TWO RULES, both about not lying to the reader:
//   * a key is masked until Edit is pressed, and the mask shows the REAL hint from config.toml.
//     A blank box would read as "no key configured" on a provider that works.
//   * edits are collected in memory and written by Save, so a half-typed URL is never saved on
//     blur, and an untouched key field never erases a working credential.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/** Everything the pane needs from the host: the bridge, the strings, and the draft store. */
export function createProviderPane({ bridge, t, state, $ }) {
  async function load() {
    const providers = await bridge.models.readProviders();
    state.providerDraft = providers.map((p) => ({
      name: p.name,
      originalName: p.name,   // the table to drop if the name is edited
      baseUrl: p.baseUrl,
      protocol: p.protocol,
      keyHint: p.keyHint,
      hasKey: p.hasKey,
      key: '',            // only set once the user types a replacement
      editingKey: false,
      isNew: false,
    }));
    paint();
  }

  function paint() {
    const list = $('#providerList');
    list.textContent = '';

    for (const p of state.providerDraft) {
      const card = el('div', 'provider');

      const head = el('div', 'provider-head');
      const name = el('input', 'provider-name-input');
      name.value = p.name;
      name.spellcheck = false;
      name.addEventListener('input', () => { p.name = name.value.trim(); });
      head.appendChild(name);
      if (p.isNew) head.appendChild(el('span', 'provider-tag', t('settings.providerNew')));
      card.appendChild(head);

      const urlRow = el('div', 'provider-row');
      urlRow.appendChild(el('label', '', t('settings.baseUrl')));
      const url = el('input');
      url.value = p.baseUrl;
      url.spellcheck = false;
      url.addEventListener('input', () => { p.baseUrl = url.value.trim(); });
      urlRow.appendChild(url);
      card.appendChild(urlRow);

      const protocolRow = el('div', 'provider-row');
      protocolRow.appendChild(el('label', '', t('settings.protocol')));
      const protocol = el('select', 'provider-protocol');
      for (const value of ['openai', 'responses', 'anthropic']) {
        const label = { openai: 'OpenAI', responses: 'Responses', anthropic: 'Anthropic' }[value];
        const option = el('option', '', label);
        option.value = value;
        protocol.appendChild(option);
      }
      protocol.value = p.protocol || 'openai';
      protocol.addEventListener('change', () => { p.protocol = protocol.value; });
      protocolRow.appendChild(protocol);
      card.appendChild(protocolRow);

      const keyRow = el('div', 'provider-row');
      keyRow.appendChild(el('label', '', t('settings.apiKey')));
      if (p.editingKey) {
        const key = el('input');
        key.type = 'text';
        key.value = p.key;
        key.placeholder = p.hasKey ? p.keyHint : t('settings.notSet');
        key.spellcheck = false;
        key.addEventListener('input', () => { p.key = key.value.trim(); });
        keyRow.appendChild(key);
      } else {
        const shown = el('div', 'provider-key-hidden', p.hasKey ? p.keyHint : t('settings.notSet'));
        if (!p.hasKey) shown.classList.add('unset');
        keyRow.appendChild(shown);
      }
      const editKey = el('button', 'link-btn', p.editingKey ? t('settings.done') : t('settings.edit'));
      editKey.type = 'button';
      editKey.addEventListener('click', () => {
        p.editingKey = !p.editingKey;
        if (!p.editingKey) p.key = '';
        paint();
      });
      keyRow.appendChild(editKey);
      card.appendChild(keyRow);

      list.appendChild(card);
    }
  }

  /**
   * Adding is a dialog, not a blank card.
   *
   * A provider only works once BASE URL, protocol and key are all set, and an empty row in the
   * list gave no sign of that — it looked like an editable record that was mostly optional. The
   * dialog asks for the four fields at once and writes only when Add is pressed.
   */
  function add() {
    $('#npName').value = '';
    $('#npUrl').value = '';
    $('#npKey').value = '';
    $('#npProtocol').querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.value === 'openai');
    });
    $('#providerSheet').hidden = false;
    requestAnimationFrame(() => $('#npName').focus());
  }

  // Known providers only prefill the fields; nothing is written until Add is pressed.
  const PRESETS = {
    deepseek: { name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', protocol: 'openai' },
    openai: { name: 'openai', baseUrl: 'https://api.openai.com/v1', protocol: 'openai' },
    anthropic: { name: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', protocol: 'anthropic' },
    moonshot: { name: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1', protocol: 'openai' },
    zhipu: { name: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', protocol: 'openai' },
    dashscope: { name: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'openai' },
    ollama: { name: 'ollama', baseUrl: 'http://localhost:11434/v1', protocol: 'openai' },
    commandcode: { name: 'CommandCode', baseUrl: 'https://api.commandcode.ai/provider/v1', protocol: 'openai' },
  };
  $('#npPreset')?.addEventListener('change', (e) => {
    const p = PRESETS[e.target.value];
    if (!p) return;
    $('#npName').value = p.name;
    $('#npUrl').value = p.baseUrl;
    $('#npProtocol').querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.value === p.protocol);
    });
  });

  function closeAdd() { $('#providerSheet').hidden = true; }

  async function create() {
    const name = $('#npName').value.trim();
    const baseUrl = $('#npUrl').value.trim();
    const apiKey = $('#npKey').value.trim();
    const protocol = ($('#npProtocol').querySelector('button.on') || {}).dataset?.value || 'openai';
    if (!name) { $('#npName').focus(); return; }

    await bridge.models.saveProvider({ name, baseUrl, apiKey, protocol });
    closeAdd();
    await load();
  }

  async function save() {
    const note = $('#providerNote');
    let failed = 0;
    for (const p of state.providerDraft) {
      if (!p.name) { failed++; continue; }
      const ok = await bridge.models.saveProvider({
        name: p.name,
        // Set only when the name changed: the provider's old table is deleted after the new one
        // is written, so a rename moves the block instead of copying it.
        renameFrom: p.originalName && p.originalName !== p.name ? p.originalName : undefined,
        baseUrl: p.baseUrl,
        protocol: p.protocol,
        // An empty key means "unchanged": writing '' would erase a working credential.
        apiKey: p.key || undefined,
      });
      if (!ok) failed++;
    }
    if (note) {
      note.textContent = failed ? t('settings.saveFailed') : t('settings.savedNote');
      setTimeout(() => { note.textContent = ''; }, 2600);
    }
    await load();
  }

  return { load, paint, add, save, create, closeAdd };
}
