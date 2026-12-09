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

/**
 * Everything the pane needs from the host: the bridge, the strings, the draft store, and the
 * confirm dialog — deleting a provider takes its models with it, so it has to ask first, and the
 * dialog belongs to the window rather than to this pane.
 */
export function createProviderPane({ bridge, t, state, $, askConfirm, onSaved }) {
  async function load() {
    const providers = await bridge.models.readProviders();
    state.providerDraft = providers.map((p) => ({
      name: p.name,
      originalName: p.name,   // the table to drop if the name is edited
      baseUrl: p.baseUrl,
      protocol: p.protocol,
      keyHint: p.keyHint,
      hasKey: p.hasKey,
      // THE STORED VALUE, prefilled into the one input that edits it. Empty means "no key yet", which the
      // placeholder says; a save writes whatever this holds.
      key: p.key || '',
      isNew: false,
      // WHERE IT CAME FROM, carried through so a refresh can re-pull this provider's model table
      // from models.dev instead of asking the endpoint for bare ids.
      known: p.known || '',
      catalog: p.catalog || '',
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
      // Deleting is a head action, next to the name: it is a property of this provider, not of the
      // key row. The terminal removes the provider AND its models; this asks first, because the
      // models go with it.
      const del = el('button', 'link-btn danger', t('settings.remove'));
      del.type = 'button';
      del.addEventListener('click', async () => {
        if (p.isNew) {  // never saved: drop the draft row, nothing on disk to remove
          state.providerDraft = state.providerDraft.filter((x) => x !== p);
          paint();
          return;
        }
        const ok = await askConfirm(
          t('provider.confirmRemove', { name: p.name }),
          t('settings.remove'), t('settings.cancel'),
        );
        if (!ok) return;
        await bridge.models.removeProvider(p.originalName || p.name);
        await load();
      });
      head.appendChild(del);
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

      // THE KEY IS ONE FIELD: masked until it is touched. A password input alone hid the value it was prefilled
      // with, so the field looked empty and the only way to check a key was to retype it; a plain text field puts
      // a credential on screen for whoever walks past. Focus is the compromise — the value is readable exactly
      // while the reader is working in it.
      const keyRow = el('div', 'provider-row');
      keyRow.appendChild(el('label', '', t('settings.apiKey')));
      const key = el('input', 'form-input provider-key');
      key.type = 'password';
      key.value = p.key || p.realKey || '';
      key.placeholder = p.hasKey ? p.keyHint : t('settings.notSet');
      key.spellcheck = false;
      key.autocomplete = 'off';
      // A TYPE CHANGE KEEPS THE VALUE BUT NOT THE CARET. Without this, clicking into the field put the cursor at
      // the end of a key that is already longer than the box, so the reader saw the middle of it.
      key.addEventListener('focus', () => {
        const at = key.selectionStart;
        key.type = 'text';
        try { key.setSelectionRange(at, at); } catch { /* the type may already have moved it */ }
      });
      key.addEventListener('blur', () => { key.type = 'password'; });
      key.addEventListener('input', () => { p.key = key.value.trim(); });
      keyRow.appendChild(key);
      // A BLANK BOX MEANS "LEAVE IT ALONE", so erasing a credential needs its own control. Without one the only
      // way to remove a stored key was to delete the provider and add it back, which also throws away its models.
      if (p.hasKey) {
        const clear = el('button', 'link-btn danger', t('provider.clearKey'));
        clear.type = 'button';
        clear.addEventListener('click', () => {
          p.clearKey = true;
          p.hasKey = false;
          p.keyHint = '';
          key.value = '';
          key.placeholder = t('settings.notSet');
          clear.remove();
        });
        keyRow.appendChild(clear);
      }
      card.appendChild(keyRow);

      // RE-FETCH THE MODELS. The terminal has Ctrl+R for this on the provider list; its use is the same
      // one: an endpoint that was unreachable when the provider was added, and the picker is still empty.
      const actionRow = el('div', 'provider-row');
      const refresh = el('button', 'link-btn', t('provider.refreshModels'));
      refresh.type = 'button';
      refresh.addEventListener('click', async () => {
        refresh.disabled = true;
        refresh.textContent = t('provider.discovering');
        // SAVED FIRST, BECAUSE DISCOVERY READS THE FILE. The panel holds a draft, and the base URL, the protocol
        // and the key a reader just typed are all in it — asking the endpoint from the draft is the only way the
        // refresh tests what is on screen rather than what was there before the edit.
        //
        // The key is safe to pass now: the field carries the real value, not a mask. `|| undefined` still means
        // "unchanged" for a provider whose key the reader never touched.
        await bridge.models.saveProvider({
          name: p.name,
          renameFrom: p.originalName && p.originalName !== p.name ? p.originalName : undefined,
          baseUrl: p.baseUrl,
          protocol: p.protocol,
          apiKey: p.key || undefined,
          // Preserved across a save: without them the refresh would demote a catalog provider to a hand-entered
          // one, and the next pull would lose the limits and prices with it.
          known: p.known || undefined,
          catalog: p.catalog || undefined,
        });
        // A CATALOG PROVIDER REFRESHES FROM THE CATALOG. Its model table, context windows, output limits,
        // thinking levels and prices all come from models.dev; asking only the endpoint returns ids and nothing
        // else, so the numbers would quietly degrade on every refresh.
        let catalogModels;
        if (p.catalog) {
          const entries = await bridge.models.catalog().catch(() => []);
          const hit = (entries || []).find((e) => e.id === p.catalog);
          if (hit) catalogModels = hit.models;
        }
        const found = await bridge.models.discover(p.name, p.baseUrl, p.key || '', p.protocol, catalogModels)
          .catch(() => ({ ok: false, count: 0 }));
        refresh.disabled = false;
        // AN EMPTY ANSWER IS SAID AS ONE. The models that were already there are still there — discovery wrote
        // nothing — so telling the reader "0 found" reads as if the table had been emptied.
        refresh.textContent = !found || !found.ok
          ? t('provider.discoverFailed')
          : (found.empty ? t('provider.discoverEmpty') : t(found.source === 'catalog' ? 'provider.discoveredCatalog' : 'provider.discovered', { n: found.count }));
        setTimeout(() => { refresh.textContent = t('provider.refreshModels'); }, 4000);
        await load();
      });
      actionRow.appendChild(refresh);
      card.appendChild(actionRow);

      list.appendChild(card);
    }
  }

  /**
   * Adding a provider, with the SAME TWO PATHS the terminal offers.
   *
   *   catalog — pick an entry from models.dev. Its base URL arrives with the entry and its wire
   *             format is detected from the SDK the catalog records, so the only thing to type
   *             is the key. The desktop had only the custom path, so adding DeepSeek meant
   *             knowing its base URL by heart.
   *   custom  — name, base URL, protocol and key, all entered by hand.
   *
   * Nothing is written until Add is pressed, in either path.
   */
  let catalogEntries = null;
  let addSource = 'catalog';
  let chosenEntry = null;

  function setSource(which) {
    addSource = which;
    $('#npSource').querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.value === which);
    });
    // The catalog supplies the URL and the wire format, so those fields are hidden while it is
    // in use — showing them filled and greyed would suggest they could be overridden.
    $('#npCatalogField').hidden = which !== 'catalog';
    $('#npUrlField').hidden = which === 'catalog';
    $('#npProtocolField').hidden = which === 'catalog';
  }

  async function ensureCatalog() {
    if (catalogEntries) return catalogEntries;
    const list = $('#npCatalogList');
    if (list) list.textContent = t('provider.loading');
    try { catalogEntries = await bridge.models.catalog(); } catch { catalogEntries = []; }
    if (!catalogEntries || !catalogEntries.length) {
      catalogEntries = [];
      if (list) list.textContent = t('provider.catalogEmpty');
    }
    return catalogEntries;
  }

  function paintCatalog(filter) {
    const list = $('#npCatalogList');
    if (!list) return;
    list.textContent = '';
    const q = String(filter || '').trim().toLowerCase();
    const shown = (catalogEntries || []).filter((e) => !q
      || e.id.toLowerCase().includes(q) || String(e.name).toLowerCase().includes(q));
    for (const e of shown.slice(0, 200)) {
      const row = el('button', 'catalog-row');
      row.type = 'button';
      row.appendChild(el('span', 'catalog-name', e.name));
      row.appendChild(el('span', 'catalog-sub', e.id + (e.modelCount ? ' · ' + e.modelCount : '')));
      if (chosenEntry && chosenEntry.id === e.id) row.classList.add('on');
      row.addEventListener('click', () => {
        chosenEntry = e;
        // The name is PRE-FILLED with the catalog display name but stays editable: two
        // accounts on one provider need two names.
        $('#npName').value = e.name || e.id;
        $('#npUrl').value = e.baseUrl || '';
        $('#npProtocol').querySelectorAll('button').forEach((b) => {
          b.classList.toggle('on', b.dataset.value === e.protocol);
        });
        paintCatalog($('#npCatalogSearch').value);
      });
      list.appendChild(row);
    }
    if (!shown.length) list.appendChild(el('div', 'catalog-empty', t('provider.catalogEmpty')));
  }

  function add() {
    $('#npName').value = '';
    $('#npUrl').value = '';
    $('#npKey').value = '';
    $('#npCatalogSearch').value = '';
    chosenEntry = null;
    $('#npProtocol').querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.value === 'openai');
    });
    setSource('catalog');
    $('#providerSheet').hidden = false;
    ensureCatalog().then(() => paintCatalog(''));
    requestAnimationFrame(() => $('#npCatalogSearch').focus());
  }

  $('#npSource')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (b) setSource(b.dataset.value);
  });
  $('#npCatalogSearch')?.addEventListener('input', (e) => paintCatalog(e.target.value));

  function closeAdd() { $('#providerSheet').hidden = true; }

  async function create() {
    const name = $('#npName').value.trim();
    const baseUrl = $('#npUrl').value.trim();
    const apiKey = $('#npKey').value.trim();
    const protocol = ($('#npProtocol').querySelector('button.on') || {}).dataset?.value || 'openai';
    // The catalog path has already filled the URL and the protocol by the time Add is pressed, so
    // the only thing that can be missing is the selection itself.
    if (addSource === 'catalog' && !chosenEntry) { $('#npCatalogSearch').focus(); return; }
    if (!name) { $('#npName').focus(); return; }
    if (!baseUrl) { $('#npUrl').focus(); return; }

    // `known` and `catalog` are what the terminal records: the source, and the entry id, so a
    // renamed provider still maps back to its catalog row.
    const fromCatalog = addSource === 'catalog' && chosenEntry;
    await bridge.models.saveProvider({
      name, baseUrl, apiKey, protocol,
      known: fromCatalog ? 'models.dev' : undefined,
      catalog: fromCatalog ? chosenEntry.id : undefined,
    });
    // Discover the models straight away, like the terminal does. Without this the provider exists
    // but the model picker is empty until an id is typed by hand — the provider is configured and
    // still unusable. A failure here is not fatal: a private gateway may expose no /v1/models, and
    // the provider is already written.
    const note = $('#providerNote');
    if (note) note.textContent = t('provider.discovering');
    const found = await bridge.models.discover(name, baseUrl, apiKey, protocol,
      fromCatalog ? chosenEntry.models : undefined)
      .catch(() => ({ ok: false, count: 0 }));
    closeAdd();
    await load();
    // THE PICKER TOO: a provider added through discovery is not in the list the composer is holding.
    if (found && found.ok && onSaved) {
      try { await onSaved(); } catch { /* the picker keeps what it has */ }
    }
    if (note) {
      note.textContent = found && found.ok
        ? t(found.source === 'catalog' ? 'provider.discoveredCatalog' : 'provider.discovered', { n: found.count })
        : t('provider.discoverFailed');
      setTimeout(() => { note.textContent = ''; }, 4000);
    }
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
        // An empty key means "unchanged": writing '' would erase a working credential. An ERASE is a separate
        // flag — the backend deletes the provider's block and writes it back without the field, which is the one
        // path that removes a stored credential.
        apiKey: p.clearKey ? undefined : (p.key || undefined),
        clearKey: p.clearKey || undefined,
      });
      p.clearKey = false;
      if (!ok) failed++;
    }
    if (note) {
      note.textContent = failed ? t('settings.saveFailed') : t('settings.savedNote');
      setTimeout(() => { note.textContent = ''; }, 2600);
    }
    await load();
    // THE MODEL PICKER READS ITS OWN LIST, and a provider saved here is in neither.
    //
    // `load()` above refreshes this pane only: which providers exist, and what they are called. The
    // composer's picker holds the models it was given when the window opened, so a provider added here
    // stayed invisible there until the next launch — the one moment a user is certain it worked and sees
    // nothing new. This callback is what makes the two lists agree again.
    if (!failed && onSaved) {
      try { await onSaved(); } catch { /* the picker keeps what it has */ }
    }
  }

  return { load, paint, add, save, create, closeAdd };
}
