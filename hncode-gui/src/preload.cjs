// The renderer gets a NARROW bridge, not Node.
//
// Every capability is an explicit method with an explicit name. The renderer never sees
// `require`, `fs`, or `child_process`, so a stray script in a message cannot turn a markdown
// link into a shell command.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hncode', {
  sessions: {
    list: () => ipcRenderer.invoke('sessions:list'),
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
    onStart: (fn) => ipcRenderer.on('turn-start', (_e, p) => fn(p)),
    onEvent: (fn) => ipcRenderer.on('turn-event', (_e, p) => fn(p)),
    // The state of every session this process owns, pushed whenever it changes.
    onRuntime: (fn) => ipcRenderer.on('runtime:changed', (_e, p) => fn(p)),
    onDone: (fn) => ipcRenderer.on('turn-done', (_e, p) => fn(p)),
    onError: (fn) => ipcRenderer.on('turn-error', (_e, p) => fn(p)),
    onStderr: (fn) => ipcRenderer.on('turn-stderr', (_e, p) => fn(p)),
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
  media: {
    save: (dataUrl, name, workspace) => ipcRenderer.invoke('media:save', dataUrl, name, workspace),
  },
  highlight: {
    lines: (lines, lang) => ipcRenderer.invoke('highlight:lines', lines, lang),
  },
  diff: {
    rows: (diff) => ipcRenderer.invoke('diff:rows', diff),
  },
  session: {
    capture: (rows) => ipcRenderer.invoke('session:capture', { rows }),
    exportMd: (rows, title) => ipcRenderer.invoke('session:exportMd', { rows, title }),
  },
  shell: {
    run: (command, cwd) => ipcRenderer.invoke('shell:run', command, cwd),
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
  files: {
    mention: (root, query) => ipcRenderer.invoke('files:mention', root, query),
  },
  theme: {
    get: () => ipcRenderer.invoke('theme:get'),
    set: (theme) => ipcRenderer.invoke('theme:set', theme),
    onChange: (fn) => ipcRenderer.on('theme:changed', (_e, t) => fn(t)),
  },
  update: {
    onReady: (fn) => ipcRenderer.on('update:ready', (_e, v) => fn(v)),
    install: () => ipcRenderer.invoke('update:install'),
  },
  info: () => ipcRenderer.invoke('app:info'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  errorBox: (msg) => ipcRenderer.invoke('dialog:error', msg),
});
