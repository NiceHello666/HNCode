// The renderer gets a NARROW bridge, not Node.
//
// Every capability is an explicit method with an explicit name. The renderer never sees
// `require`, `fs`, or `child_process`, so a stray script in a message cannot turn a markdown
// link into a shell command.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hncode', {
  // THE USER HOME, for paths the renderer shows in HOME-RELATIVE form (~/code/project). The
  // renderer has no Node, so it cannot call os.homedir() itself.
  home: () => ipcRenderer.invoke('app:home'),
  sessions: {
    list: () => ipcRenderer.invoke('sessions:list'),
    // The archived side of the store, for the rail's archive view. Same row shape as `list`.
    listArchived: () => ipcRenderer.invoke('sessions:listArchived'),
    // THE STORE CHANGED ON DISK, often because the terminal wrote it. The rail listens to this
    // instead of polling: a conversation running in `hncode` shows up here as it is saved.
    onStoreChanged: (fn) => ipcRenderer.on('sessions:changed', () => fn()),
    messages: (id, limit, before) => ipcRenderer.invoke('sessions:messages', id, limit, before),
    read: (id) => ipcRenderer.invoke('sessions:read', id),
    setGoal: (id, patch) => ipcRenderer.invoke('sessions:setGoal', id, patch),
    setFlag: (id, flag, value) => ipcRenderer.invoke('sessions:setFlag', id, flag, value),
    remove: (id) => ipcRenderer.invoke('sessions:delete', id),
    fork: (id) => ipcRenderer.invoke('sessions:fork', id),
    memoryProfile: (id) => ipcRenderer.invoke('sessions:memoryProfile', id),
    rename: (id, title) => ipcRenderer.invoke('sessions:rename', id, title),
    setMode: (id, mode) => ipcRenderer.invoke('sessions:setMode', id, mode),
    setWorkspace: (id, dir) => ipcRenderer.invoke('sessions:setWorkspace', id, dir),
    // ARCHIVE: the session stays in the store with a flag and leaves the rail. `list` brings it back.
    setArchived: (id, archived) => ipcRenderer.invoke('sessions:setArchived', id, archived),
  },
  turn: {
    start: (id, text, opts) => ipcRenderer.invoke('turn:start', id, text, opts),
    stop: (id) => ipcRenderer.invoke('turn:stop', id),
    remap: (from, to) => ipcRenderer.invoke('turn:remap', from, to),
    approve: (id, approvalId, approved) => ipcRenderer.invoke('turn:approve', id, approvalId, approved),
    answer: (id, questionId, answers) => ipcRenderer.invoke('turn:answer', id, questionId, answers),
    steer: (id, text) => ipcRenderer.invoke('turn:steer', id, text),
    stdin: (id, text) => ipcRenderer.invoke('turn:stdin', id, text),
    background: (id) => ipcRenderer.invoke('turn:background', id),
    goal: (id, patch) => ipcRenderer.invoke('turn:goal', id, patch),
    // A slash command, run by the terminal's own command runner on the server.
    dispatch: (id, cmd, arg) => ipcRenderer.invoke('turn:dispatch', id, cmd, arg),
    // Rewind the conversation and the files its turns touched. The server refuses a mid-turn rewind.
    undo: (id, count) => ipcRenderer.invoke('turn:undo', id, count),
    // THE ANSWER TO A PICKER OR AN EDITOR THE SERVER PUT UP. `target` names the request, so an answer to a dialog
    // that has already closed cannot land on whatever took its place.
    pick: (id, target, index, cancelled) => ipcRenderer.invoke('turn:askAnswer', id, 'pick', target, { index, cancelled }),
    editorSave: (id, target, text, cancelled) => ipcRenderer.invoke('turn:askAnswer', id, 'editor_save', target, { text, cancelled }),
    // THE VALUES OUT OF AN MCP ELICITATION FORM. Whole object, keyed by property name.
    formSave: (id, target, values, cancelled) => ipcRenderer.invoke('turn:askAnswer', id, 'form_save', target, { values, cancelled }),
    onStart: (fn) => ipcRenderer.on('turn-start', (_e, p) => fn(p)),
    onEvent: (fn) => ipcRenderer.on('turn-event', (_e, p) => fn(p)),
    // The state of every session this process owns, pushed whenever it changes.
    onRuntime: (fn) => ipcRenderer.on('runtime:changed', (_e, p) => fn(p)),
    onDone: (fn) => ipcRenderer.on('turn-done', (_e, p) => fn(p)),
    onError: (fn) => ipcRenderer.on('turn-error', (_e, p) => fn(p)),
    onStderr: (fn) => ipcRenderer.on('turn-stderr', (_e, p) => fn(p)),
  },
  // WHAT THE PLUGINS ASKED THE WINDOW TO ADD. The install() ran in the main process, so this is
  // the list it collected; a click is reported back by id and the plugin's own function runs
  // there, where it lives.
  plugins: {
    gui: () => ipcRenderer.invoke('plugins:gui'),
    railClick: (id) => ipcRenderer.invoke('plugins:railClick', id),
    paletteRun: (name, arg) => ipcRenderer.invoke('plugins:paletteRun', name, arg),
    onNotice: (fn) => ipcRenderer.on('plugin-notice', (_e, p) => fn(p)),
    onRepaint: (fn) => ipcRenderer.on('plugin-repaint', () => fn()),
  },
  // The plugins and skills pages. TWO CALLS, not one: the local listing is a directory read and
  // the remote one is a GitHub fetch, and the page must be usable before the fetch answers.
  registry: {
    local: (kind) => ipcRenderer.invoke('registry:local', kind),
    remote: (kind) => ipcRenderer.invoke('registry:remote', kind),
    install: (kind, name) => ipcRenderer.invoke('registry:install', kind, name),
    remove: (kind, name) => ipcRenderer.invoke('registry:remove', kind, name),
    reload: () => ipcRenderer.invoke('registry:reload'),
    // A SKILL FROM THIS MACHINE. Two entry points, because the reader has two habits: pick a file
    // from a dialog, or drop one onto the page. Both end at the same `skills.importSkill`, and the
    // dialog opens in the MAIN process — a renderer cannot, and must not, reach the filesystem.
    pickSkillFile: () => ipcRenderer.invoke('registry:pick-skill'),
    importSkillFiles: (paths) => ipcRenderer.invoke('registry:import-skill', paths),
  },
  // The CLIPBOARD GOES THROUGH THE MAIN PROCESS. `navigator.clipboard` is the DOM API, and the DOM
  // API refuses to work unless the DOCUMENT has focus: a copy button in a window that lost focus
  // fails with "Document is not focused" and, because the failure was swallowed into a quiet
  // exclamation mark, looked like a button that did nothing. Electron's own clipboard module has
  // no such requirement.
  clipboard: {
    write: (text) => ipcRenderer.invoke('clipboard:write', String(text == null ? '' : text)),
    read: () => ipcRenderer.invoke('clipboard:read'),
    // Plain text AND html on the clipboard together; the receiving application picks its flavour.
    writeHtml: (text, html) => ipcRenderer.invoke('clipboard:writeHtml', String(text == null ? '' : text), String(html == null ? '' : html)),
  },
  models: {
    read: () => ipcRenderer.invoke('models:read'),
    save: (choice) => ipcRenderer.invoke('models:save', choice),
    detail: (id) => ipcRenderer.invoke('models:detail', id),
    edit: (id, fields) => ipcRenderer.invoke('models:edit', id, fields),
    saveModelEntry: (provider, modelId) => ipcRenderer.invoke('models:saveModelEntry', provider, modelId),
    cost: (modelId, usage) => ipcRenderer.invoke('usage:cost', modelId, usage),
    readProviders: () => ipcRenderer.invoke('providers:read'),
    saveProvider: (p) => ipcRenderer.invoke('providers:save', p),
    catalog: () => ipcRenderer.invoke('providers:catalog'),
    // FIVE arguments. The catalog's model table is the fifth, and dropping it here silently
    // turned every install into the bare-id path: no context window, no thinking levels, no
    // price — the exact failure importing from the catalog exists to prevent.
    discover: (name, baseUrl, apiKey, protocol, catalogModels) =>
      ipcRenderer.invoke('providers:discover', name, baseUrl, apiKey, protocol, catalogModels),
    removeProvider: (name) => ipcRenderer.invoke('providers:remove', name),
  },
  prompts: {
    list: () => ipcRenderer.invoke('prompts:list'),
  },
  approvals: {
    check: (sessionId, name, args) => ipcRenderer.invoke('approvals:check', sessionId, name, args),
    remember: (sessionId, name, args) => ipcRenderer.invoke('approvals:remember', sessionId, name, args),
  },
  permissions: {
    read: () => ipcRenderer.invoke('permissions:read'),
    write: (rules) => ipcRenderer.invoke('permissions:write', rules),
  },
  personal: {
    read: (scope, workspace) => ipcRenderer.invoke('personal:read', scope, workspace),
    write: (scope, workspace, text) => ipcRenderer.invoke('personal:write', scope, workspace, text),
  },
  memory: {
    read: (scope, workspace) => ipcRenderer.invoke('memory:read', scope, workspace),
    write: (scope, workspace, text) => ipcRenderer.invoke('memory:write', scope, workspace, text),
  },
  settings: {
    read: () => ipcRenderer.invoke('settings:read'),
    save: (key, value) => ipcRenderer.invoke('settings:save', key, value),
  },
  schedule: {
    entries: () => ipcRenderer.invoke('schedule:entries'),
    save: (entries) => ipcRenderer.invoke('schedule:save', entries),
    describe: (expr) => ipcRenderer.invoke('schedule:describe', expr),
  },
  mcp: {
    read: () => ipcRenderer.invoke('mcp:read'),
    servers: (workspace) => ipcRenderer.invoke('mcp:servers', workspace),
    saveServer: (scope, workspace, name, def) => ipcRenderer.invoke('mcp:saveServer', scope, workspace, name, def),
  },
  hooks: {
    read: () => ipcRenderer.invoke('hooks:read'),
  },
  commands: {
    list: () => ipcRenderer.invoke('commands:list'),
  },
  search: {
    // `/search` — a project-wide grep. The Grep tool runs in the main process, so the hits arrive already
    // filtered by the workspace's ignore files.
    grep: (root, query) => ipcRenderer.invoke('search:grep', root, query),
  },
  media: {
    save: (dataUrl, name, workspace) => ipcRenderer.invoke('media:save', dataUrl, name, workspace),
  },
  highlight: {
    // THE WINDOW'S THEME GOES WITH THE REQUEST. The tokenizer's palette is chosen per theme, and a light
    // page needs the light palette's deep cyan and dark orange — the dark theme's bright ones are invisible
    // on white.
    lines: (lines, lang, theme) => ipcRenderer.invoke('highlight:lines', lines, lang, theme),
  },
  // The CLI's own diagram renderer — the same layout engine the terminal uses, so a fence looks
  // the same in both front ends. `null` means there is nothing to draw and the caller shows the
  // source instead.
  mermaid: {
    render: (source) => ipcRenderer.invoke('mermaid:render', source),
  },
  tex: {
    render: (tex, opts) => ipcRenderer.invoke('tex:render', tex, opts),
  },
  diff: {
    rows: (diff) => ipcRenderer.invoke('diff:rows', diff),
  },
  session: {
    capture: (rows) => ipcRenderer.invoke('session:capture', { rows }),
    exportMd: (rows, title) => ipcRenderer.invoke('session:exportMd', { rows, title }),
    // Pick a Markdown file and read it, for `/import-session`. The text comes back so the prompt can carry it.
    pickMarkdown: () => ipcRenderer.invoke('session:pickMarkdown'),
  },
  memory: {
    read: (scope, workspace) => ipcRenderer.invoke('memory:read', scope, workspace),
    write: (scope, workspace, text) => ipcRenderer.invoke('memory:write', scope, workspace, text),
  },
  shell: {
    run: (command, cwd) => ipcRenderer.invoke('shell:run', command, cwd),
    // Ctrl+G: the draft goes to the system editor and comes back with whatever was saved.
    compose: (initial) => ipcRenderer.invoke('editor:compose', initial),
    // Reveal a folder in the OS file manager.
    reveal: (dir) => ipcRenderer.invoke('shell:reveal', dir),
  },
  git: {
    // The branch of ONE folder, for the rail's meta line. Cached by the renderer per workspace.
    branch: (cwd) => ipcRenderer.invoke('git:branch', cwd),
    // The +N/-N of that branch against its default (codex GitBranchDiffStats). Same cache shape.
    branchStats: (cwd) => ipcRenderer.invoke('git:branchStats', cwd),
  },
  app: {
    reload: () => ipcRenderer.invoke('app:reload'),
    doctor: () => ipcRenderer.invoke('app:doctor'),
    onReloaded: (fn) => ipcRenderer.on('app:reloaded', () => fn()),
  },
  lang: {
    get: () => ipcRenderer.invoke('lang:get'),
    set: (lang) => ipcRenderer.invoke('lang:set', lang),
  },
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    pin: (on) => ipcRenderer.invoke('win:pin', on),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  },
  ws: {
    recent: () => ipcRenderer.invoke('ws:recent'),
    default: () => ipcRenderer.invoke('ws:default'),
    pick: () => ipcRenderer.invoke('ws:pick'),
    use: (dir) => ipcRenderer.invoke('ws:use', dir),
    pickExtra: () => ipcRenderer.invoke('ws:pickExtra'),
  },
  // A font FILE, as bytes. The window builds the @font-face from what comes back, because a path
  // is not a family name and the interface has to be able to use the face immediately.
  ui: {
    pickFont: () => ipcRenderer.invoke('ui:pickFont'),
  },
  files: {
    mention: (root, query) => ipcRenderer.invoke('files:mention', root, query),
    // `/files` — the workspace as a flat list, for the window's own tree.
    tree: (root, query) => ipcRenderer.invoke('files:tree', root, query),
  },
  theme: {
    get: () => ipcRenderer.invoke('theme:get'),
    set: (theme) => ipcRenderer.invoke('theme:set', theme),
    onChange: (fn) => ipcRenderer.on('theme:changed', (_e, t) => fn(t)),
  },
  update: {
    onReady: (fn) => ipcRenderer.on('update:ready', (_e, v) => fn(v)),
    install: () => ipcRenderer.invoke('update:install'),
    check: () => ipcRenderer.invoke('update:check'),
  },
  collab: {
    share: (opts) => ipcRenderer.invoke('collab:share', opts),
    // What the share looks like now — polled once after starting, because the router call finishes later.
    shareInfo: () => ipcRenderer.invoke('collab:shareInfo'),
    stopSharing: () => ipcRenderer.invoke('collab:stopSharing'),
    join: (opts) => ipcRenderer.invoke('collab:join', opts),
    leave: () => ipcRenderer.invoke('collab:leave'),
    request: (op, payload) => ipcRenderer.invoke('collab:request', op, payload),
    shareDefaults: () => ipcRenderer.invoke('collab:shareDefaults'),
    chat: (opts) => ipcRenderer.invoke('collab:chat', opts),
    // What the reader is called. The server needs it for the roster, and it learns it from whichever side of
    // the connection this window is on.
    setName: (name) => ipcRenderer.invoke('collab:setName', name),
    onClosed: (fn) => ipcRenderer.on('collab:closed', (_e, p) => fn(p || {})),
    // What the peer is showing, pushed when it changes rather than polled.
    onInfo: (fn) => ipcRenderer.on('collab:info', (_e, p) => fn(p || {})),
    // A link the operating system handed to this window. It already carries the whole invitation.
    onInvite: (fn) => ipcRenderer.on('collab:invite', (_e, p) => fn(p || {})),
    // Build the link to send someone. `packed` is the invitation base64url-encoded, because a certificate
    // is long and a URL that breaks across lines is one nobody can paste whole.
    link: (invite) => ipcRenderer.invoke('collab:link', invite),
  },
  info: () => ipcRenderer.invoke('app:info'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  errorBox: (msg) => ipcRenderer.invoke('dialog:error', msg),
});
