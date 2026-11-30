

// hncode-gui — Electron main process.
//
// WHAT THIS PROCESS DOES, AND DOES NOT DO
// ---------------------------------------
// It owns three things: the window, the list of sessions on disk, and a set of hncode child
// processes (one per active conversation). Everything else lives in the renderer.
//
// It does NOT reimplement hncode. Every turn is a `hncode -p ... --output-format stream-json`
// child; its stdout lines are the event stream the UI renders. That is the same contract the
// CLI already exposes, so the GUI cannot drift from what hncode actually does.
//
// WHY ELECTRON 22
// ---------------
// 22 is the last Electron major that runs on Windows 7 (Chromium 108). Newer majors would
// leave Win7 users with no GUI at all. The trade-off is a frozen renderer, so the frontend
// avoids modern-only CSS deliberately.

const { app, BrowserWindow, ipcMain, dialog, nativeTheme } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { readModels, saveModelChoice, listProviders, readTheme, saveTheme, readProviders, saveProvider, readSettings, saveSetting } = require('./config-read.cjs');
const { pathToFileURL } = require('node:url');

const isDev = !app.isPackaged;

// ---- session store -----------------------------------------------------------

function sessionsDir() {
  if (process.env.HNCODE_HOME) return path.join(process.env.HNCODE_HOME, 'sessions');
  return path.join(os.homedir(), '.hncode', 'sessions');
}

/** Read the lightweight meta of every session, newest first. */
function listSessions() {
  const dir = sessionsDir();
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json') || f === 'caps.json' || f.startsWith('tr-')) continue;
    const full = path.join(dir, f);
    try {
      const st = fs.statSync(full);
      const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
      const messages = Array.isArray(doc.messages) ? doc.messages : [];
      // The last user message is a better label than the filename.
      let preview = '';
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.role === 'user') { preview = String(m.content || '').slice(0, 120); break; }
      }
      out.push({
        id: doc.id || f.replace(/\.json$/, ''),
        title: String(doc.title || preview || 'Untitled').slice(0, 120),
        preview,
        workspace: doc.workspace || '',
        model: doc.model || '',
        updatedAt: doc.updatedAt || st.mtimeMs,
        createdAt: doc.createdAt || 0,
        messageCount: messages.length,
      });
    } catch { /* a damaged session is skipped, not shown as blank */ }
  }
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return out;
}

function readSession(id) {
  const full = path.join(sessionsDir(), `${id}.json`);
  try { return JSON.parse(fs.readFileSync(full, 'utf8')); } catch { return null; }
}

/**
 * The messages, flattened to the rows the renderer draws.
 *
 * A LONG SESSION HAS THOUSANDS OF THEM — one real transcript measured 4299, of which 1915
 * were tool calls — and putting all of that in the DOM stalls the window. Only the newest
 * `limit` are sent; the renderer asks for more when the user scrolls up.
 *
 * A tool call carries its name and arguments so the renderer can draw a one-line card
 * ("Edited a.js +12 −3") instead of dumping its output into the transcript.
 */
function sessionMessages(id, limit = 150, before = null) {
  const doc = readSession(id);
  if (!doc) return { rows: [], total: 0 };
  const all = (doc.messages || []).filter((x) => x && x.role && x.role !== 'system');
  const end = before == null ? all.length : Math.max(0, Math.min(all.length, before));
  const start = Math.max(0, end - Math.max(1, limit));
  // toolCallId -> { name, args }, from every assistant message in the session.
  const calls = new Map();
  for (const x of all) {
    if (x.role !== 'assistant' || !Array.isArray(x.toolCalls)) continue;
    for (const c of x.toolCalls) {
      if (c && c.id) calls.set(c.id, { name: c.name || c.function?.name || '', args: c.args || c.arguments || {} });
    }
  }

  const rows = all.slice(start, end).map((x) => {
    if (x.role === 'tool' || x.role === 'tool_result') {
      const meta = calls.get(x.toolCallId) || {};
      return {
        role: 'tool',
        name: meta.name || x.toolName || x.name || '',
        args: meta.args || {},
        text: typeof x.content === 'string' ? x.content : (typeof x.text === 'string' ? x.text : ''),
        failed: x.failed === true,
        at: x.at || 0,
      };
    }
    // A message whose content is only tool calls has no prose. Sending "[]" put a literal
    // "..." in the transcript for every assistant turn that called something.
    let text = '';
    if (typeof x.content === 'string') text = x.content;
    else if (Array.isArray(x.content)) {
      text = x.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('');
    }
    return { role: x.role, text, at: x.at || 0 };
  });
  return { rows, total: all.length, start, end };
}

function deleteSession(id) {
  try { fs.unlinkSync(path.join(sessionsDir(), `${id}.json`)); return true; } catch { return false; }
}

function renameSession(id, title) {
  const full = path.join(sessionsDir(), `${id}.json`);
  try {
    const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
    doc.title = String(title || '').slice(0, 120);
    fs.writeFileSync(full, JSON.stringify(doc));
    return true;
  } catch { return false; }
}

// ---- locating the hncode executable -----------------------------------------

/** The hncode package root, so its modules can be imported by path. */
function hncodeRoot() {
  const bin = hncodePath();
  if (!bin) return '';
  return path.dirname(path.dirname(bin));   // <root>/bin/hncode -> <root>
}

let rendererLog = () => {};
function hncodePath() {
  if (process.env.HNCODE_BIN && fs.existsSync(process.env.HNCODE_BIN)) return process.env.HNCODE_BIN;
  const candidates = [
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'hncode', 'bin', 'hncode'),
    path.join('/usr', 'local', 'lib', 'node_modules', 'hncode', 'bin', 'hncode'),
    path.join('/usr', 'lib', 'node_modules', 'hncode', 'bin', 'hncode'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

// ---- one running turn --------------------------------------------------------

const running = new Map();   // sessionId -> { child, rl }

/**
 * Start one turn as a child process.
 *
 * `--output-format stream-json` puts one event per line on stdout, which is the whole UI
 * contract. `--approval` makes tool use emit an `approval-request` event that the renderer
 * answers through `answerApproval` below.
 */
function startTurn(sessionId, text, opts = {}) {
  stopTurn(sessionId);
  const bin = hncodePath();
  if (!bin) {
    mainWindow?.webContents.send('turn-error', { sessionId, error: i18nValue('error.noHncode') || 'hncode is not installed' });
    return { ok: false, error: 'no hncode' };
  }
  const args = [bin];
  if (sessionId) args.push('-S', sessionId);
  args.push('-p', String(text), '--output-format', 'stream-json', '--approval');
  if (opts.workspace) args.push('--workspace', opts.workspace);

  // Windows needs the `.cmd` shim when launched directly; going through the same shell the
  // user's PATH resolves avoids guessing whether `bin` is a script or a `.cmd`.
  const child = spawn(process.execPath, args, {
    cwd: opts.workspace || os.homedir(),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  const err = readline.createInterface({ input: child.stderr, terminal: false });
  const rec = { child, rl, err };
  running.set(sessionId, rec);

  mainWindow?.webContents.send('turn-start', { sessionId, text });

  rl.on('line', (line) => {
    let ev;
    try { ev = JSON.parse(String(line).trim()); } catch { return; }
    mainWindow?.webContents.send('turn-event', { sessionId, event: ev });
    // A finished event is the child's own terminating record; it still exits shortly.
  });
  err.on('line', (line) => {
    const s = String(line).trim();
    if (s) mainWindow?.webContents.send('turn-stderr', { sessionId, text: s });
  });
  child.on('exit', (code) => {
    if (running.get(sessionId) === rec) running.delete(sessionId);
    mainWindow?.webContents.send('turn-done', { sessionId, code });
  });
  child.on('error', (e) => {
    mainWindow?.webContents.send('turn-error', { sessionId, error: e.message });
  });
  return { ok: true };
}

function stopTurn(sessionId) {
  const rec = running.get(sessionId);
  if (!rec) return false;
  try { rec.child.kill(); } catch { /* already gone */ }
  running.delete(sessionId);
  return true;
}

/** Answer an approval-request by writing one JSON line to the child's stdin. */
function answerApproval(sessionId, id, approved) {
  const rec = running.get(sessionId);
  if (!rec) return false;
  try {
    rec.child.stdin.write(JSON.stringify({ id, approved: !!approved }) + '\n');
    return true;
  } catch { return false; }
}

// ---- i18n (system language decides on first launch) -------------------------

let uiLang = 'en';

function systemLanguage() {
  let tag = '';
  try { tag = new Intl.DateTimeFormat().resolvedOptions().locale || ''; } catch { /* no Intl */ }
  const t = String(tag || process.env.LANG || '').toLowerCase().replace('_', '-');
  return (t === 'zh' || t.startsWith('zh-')) ? 'zh' : 'en';
}

function configPath() {
  if (process.env.HNCODE_CONFIG) return process.env.HNCODE_CONFIG;
  return path.join(os.homedir(), '.hncode', 'config.toml');
}

function loadLang() {
  // The user's explicit `lang` wins; otherwise the system region decides, exactly as in the
  // CLI. Reading the file directly keeps the GUI independent of hncode's module graph.
  try {
    const text = fs.readFileSync(configPath(), 'utf8');
    const m = /(?:^|\n)\s*lang\s*=\s*["']([^"']+)["']/.exec(text);
    if (m) {
      const v = m[1].toLowerCase();
      uiLang = v.startsWith('zh') ? 'zh' : 'en';
      return;
    }
  } catch { /* no config yet */ }
  uiLang = systemLanguage();
}

function setLang(lang) {
  uiLang = lang === 'zh' ? 'zh' : 'en';
}

// The small set of strings the MAIN process itself needs. Everything else is in the renderer.
const MAIN_TEXT = {
  zh: { 'error.noHncode': '未找到 hncode，请先安装或设置 HNCODE_BIN' },
  en: { 'error.noHncode': 'hncode was not found. Install it or set HNCODE_BIN' },
};
function i18nValue(key) { return (MAIN_TEXT[uiLang] || {})[key] || ''; }

// ---- window ------------------------------------------------------------------

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 720,
    minHeight: 480,
    // The system decides the first paint. A fixed dark colour is a black flash on a light
    // desktop, and the user's complaint was exactly that.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0F1115' : '#F4F6F9',
    titleBarStyle: 'hidden',
    frame: false,           // the title bar is drawn by the app, so it matches the theme
    show: false,            // shown on ready-to-show, so no white/dark flash

    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // THE RENDERER'S VOICE. With no visible screen, a JavaScript error in the page is
  // otherwise invisible, so console output and crashes go to one appendable file.
  const logPath = path.join(os.tmpdir(), 'hncode-gui-renderer.log');
  const logLine = (s) => { try { fs.appendFileSync(logPath, s + '\n'); } catch { /* best effort */ } };
  rendererLog = logLine;
  mainWindow.webContents.on('console-message', (_e, level, message, line, source) => {
    logLine(`[console:${level}] ${source}:${line} ${message}`);
  });
  mainWindow.webContents.on('preload-error', (_e, preloadPath, error) => {
    logLine(`[preload-error] ${preloadPath} ${error && error.message}`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logLine('[render-gone] ' + JSON.stringify(details));
  });
  mainWindow.webContents.on('did-finish-load', async () => {
    if (!process.env.HNCODE_GUI_SHOT) return;
    // Let the first paint settle before capturing.
    setTimeout(async () => {
      try {
        const img = await mainWindow.webContents.capturePage();
        fs.writeFileSync(process.env.HNCODE_GUI_SHOT, img.toPNG());
        logLine('[shot] ' + process.env.HNCODE_GUI_SHOT);
      } catch (e) { logLine('[shot-error] ' + e.message); }
    }, 1500);
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logLine(`[did-fail-load] ${code} ${desc} ${url}`);
  });
  
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  loadLang();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  startAutoUpdate();
});

app.on('window-all-closed', () => {
  for (const id of [...running.keys()]) stopTurn(id);
  if (process.platform !== 'darwin') app.quit();
});

// ---- IPC ---------------------------------------------------------------------

ipcMain.handle('sessions:list', () => listSessions());
ipcMain.handle('sessions:messages', (_e, id, limit, before) => sessionMessages(id, limit, before));
ipcMain.handle('sessions:delete', (_e, id) => deleteSession(id));
ipcMain.handle('sessions:rename', (_e, id, title) => renameSession(id, title));
ipcMain.handle('turn:start', (_e, sessionId, text, opts) => startTurn(sessionId, text, opts || {}));
ipcMain.handle('turn:stop', (_e, sessionId) => stopTurn(sessionId));
ipcMain.handle('turn:approve', (_e, sessionId, id, approved) => answerApproval(sessionId, id, approved));
ipcMain.handle('lang:get', () => uiLang);
ipcMain.handle('lang:set', (_e, lang) => { setLang(lang); return uiLang; });
ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, bin: hncodePath() }));
ipcMain.handle('dialog:error', (_e, message) => dialog.showErrorBox('HNCode', String(message || '')));

// Model and provider configuration. The renderer sees only these three calls — it never
// reads config.toml itself.
ipcMain.handle('models:read', () => readModels());
ipcMain.handle('models:save', (_e, choice) => saveModelChoice(choice || {}));
ipcMain.handle('providers:list', () => listProviders());

// Window controls. The frame is ours, so minimise/maximise/close have to be wired up.
ipcMain.handle('win:minimize', () => { mainWindow && mainWindow.minimize(); });
ipcMain.handle('win:maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('win:close', () => { mainWindow && mainWindow.close(); });

// THE THEME COMES FROM HNCODE'S OWN CONFIG, resolved against the OS.
//
// 'auto' means follow the desktop light/dark mode, which is what nativeTheme reports.
// The GUI keeps no preference of its own: a second store would drift from the CLI the
// first time either side changed it.
function resolveTheme() {
  const configured = readTheme();
  const system = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return { configured, system, resolved: configured === 'auto' ? system : configured };
}
ipcMain.handle('theme:get', () => resolveTheme());
ipcMain.handle('theme:set', (_e, theme) => { saveTheme(theme); return resolveTheme(); });
nativeTheme.on('updated', () => {
  if (mainWindow) mainWindow.webContents.send('theme:changed', resolveTheme());
});

// Provider settings are their own screen, reached from the model picker.
ipcMain.handle('providers:read', () => readProviders());
ipcMain.handle('providers:save', (_e, p) => saveProvider(p || {}));

// The settings screen: the same config.toml keys the CLI reads, in groups.
ipcMain.handle('settings:read', () => readSettings());
ipcMain.handle('settings:save', (_e, key, value) => saveSetting(key, value));

// The slash-command list, filtered to what a window can actually run.
let commandCache = null;
ipcMain.handle('commands:list', async () => {
  if (commandCache) return commandCache;
  try {
    const mod = await import(pathToFileURL(path.join(hncodeRoot(), 'src', 'commands.js')).href);
    commandCache = mod.commandsForSurface('gui').map((c) => ({
      name: c.name, desc: c.desc, aliases: c.aliases || [], hint: c.argumentHint || '',
    }));
  } catch (e) {
    commandCache = [];
    rendererLog('[commands] ' + e.message);
  }
  return commandCache;
});

// ---- auto update -------------------------------------------------------------
//
// The CLI updates itself with npm; a packaged GUI has no npm in front of it. The feed is
// the same release the installer came from, and the switch is the SAME `auto_update` key the
// CLI reads — a user who turned updates off there has turned them off here.
function startAutoUpdate() {
  if (!app.isPackaged) return;                 // a dev run has no feed and nothing to replace
  let enabled = true;
  try { enabled = readSettings().auto_update !== false && readSettings().auto_update !== "false"; } catch { /* default on */ }
  if (!enabled) return;

  let autoUpdater;
  try { ({ autoUpdater } = require("electron-updater")); } catch (e) { rendererLog("[update] " + e.message); return; }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", (e) => rendererLog("[update] error " + (e && e.message)));
  autoUpdater.on("update-available", (i) => rendererLog("[update] available " + (i && i.version)));
  autoUpdater.on("update-downloaded", (i) => {
    rendererLog("[update] downloaded " + (i && i.version));
    // Say so rather than restarting under the user: a turn may be mid-flight.
    if (mainWindow) mainWindow.webContents.send("update:ready", { version: i && i.version });
  });

  // Once at launch, then every six hours. A tighter interval buys nothing: the release
  // cadence is days.
  autoUpdater.checkForUpdates().catch(() => {});
  const timer = setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

ipcMain.handle("update:install", () => {
  try {
    const { autoUpdater } = require("electron-updater");
    autoUpdater.quitAndInstall();
    return true;
  } catch { return false; }
});