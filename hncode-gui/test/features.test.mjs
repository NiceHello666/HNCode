// Regression guard for features that had been silently removed by later edits.
//
// Several times a function was rewritten from a stale view of the file and swallowed the code
// that had been inserted below it: the permission chip stopped writing to the session, the mode
// badges vanished, the mention and context panels disappeared from the HTML. Syntax checks could
// not see any of it. This test names each feature, so losing one fails loudly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// This test lives at <repo>/hncode-gui/test, so two levels up is the repository root.
const root = path.resolve(import.meta.dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const pre = read('hncode-gui/src/preload.cjs');
const md = read('hncode-gui/src/markdown.js');
const cfg = read('hncode-gui/src/config-read.cjs');
const runner = read('hncode-gui/src/command-runner.js');
const app = read('hncode-gui/src/app.js');
const main = read('hncode-gui/src/main.cjs');
const html = read('hncode-gui/src/index.html');
const cli = read('src/index.js');
const agent = read('src/agent.js');
const tui = read('src/tui.js');
const sheet = read('hncode-gui/src/style.css');

const cases = [
  ['workspace is filled on boot', app, 'ws.default()'],
  ['permission mode is written to the session', app, 'sessions.setMode'],
  ['opening a session restores its mode', app, "if (s.mode === 'ask' || s.mode === 'yolo' || s.mode === 'auto')"],
  ['opening a session restores its effort', app, 'state.selectedEffort = s.effort'],
  ['mode badges in the header', app, "s.plan && 'plan'"],
  ['live tool cards render', app, 'for (const tool of m.tools)'],
  ['session actions are painted once', app, 'sessionActions.paint()'],
  ['context breakdown is stored', app, 'state.contextBreakdown'],
  ['context panel is drawn', app, 'paintContextBreakdown'],
  ['AskUserQuestion dialog opens', app, 'questionDialog.open'],
  ['question-request is wired', app, "case 'question-request':"],
  ['approval-request is wired', app, "case 'approval-request':"],
  ['tool_start is wired', app, "case 'tool_start':"],
  ['tool_result is wired', app, "case 'tool_result':"],
  ['error events are shown', app, "case 'error':"],
  ['streaming updates the tail', app, 'updateStreamingTail(m)'],
  ['lifecycle events do not create bubbles', app, '`currentAssistant()` is deliberately NOT called here'],
  ['queue can steer', app, 'queue.steer'],
  ['shell escape is handled', app, "text.startsWith('!')"],
  ['busy input is queued', app, 'state.queued.push({ text, sessionId: state.turnSessionId'],
  ['queue drains after a turn', app, 'setTimeout(drainQueue, 60)'],
  ['the queue is not cleared when reopening a session', app, 'Do NOT clear the queue here'],
  ['send is disabled until a folder exists', app, 'btn.disabled = !mine && !canSend'],
  ['both context rings update', app, "{ ring: $('#newCtxRing'), fill: $('#newCtxFill') }"],
  ['stderr is surfaced', app, 'turn.onStderr'],
  // The palette lists what the window can actually run: its own commands and the ones the server runs.
  ['command palette is filtered', app, 'KNOWN_COMMANDS.has(c.name)'],
  // THE TRANSCRIPT IS NOT RE-READ WHEN A TURN ENDS. It was built from the events, and under a
  // resident server the write happens on the server's schedule — reading the file back here could
  // put the pre-turn transcript on screen and erase the answer that had just streamed.
  ['a finished turn keeps its transcript', app, 'const doneId = finalId || sessionId;'],
  ['turn-error carries the real id', app, 'function onTurnError({ sessionId, finalId, error })'],
  ['approvals answer from the keyboard', app, "approvalAllow').focus"],
  ['the mention panel exists', html, 'id="mentionPanel"'],
  ['the context panel exists', html, 'id="ctxPanel"'],
  ['the question dialog exists', html, 'id="questionSheet"'],
  // THE MODE REACHES THE RUN. `cfg.auto` was tested here and nothing ever set it, so a window that
  // chose Auto still received an approval request per tool call. The mode now travels as a value
  // and is decided by the same module the terminal uses.
  ['auto mode skips approval', cli, "decideApproval({ mode: permissionMode"],
  ['the window passes the mode it chose', main, "args.push('--auto')"],
  // THE SNAPSHOT REPORTS WHAT WAS RECORDED. It used to be assembled from `running` — the map of
  // per-turn child processes, which the resident server replaced — and every entry missing there
  // was rewritten as `active: false`. So each push said "nothing is running": the working marker
  // lit and went out in the same second, and the stop button never appeared.
  ['the runtime snapshot is the recorded state', main, 'active: !!st.active,'],
  ['the snapshot does not consult the child map', main, 'function runtimeSnapshot() {'],
  // THE TERMINAL WRITES THE SAME FILES. Nothing in the window looked at the session directory, so a
  // conversation started with `hncode` in a terminal stayed invisible until this window saved
  // something of its own. A directory watch is the whole mechanism — no child process to spawn and
  // no second protocol.
  ['the session store is watched', main, 'fs.watch(dir, { persistent: false }'],
  ['a change reaches the window', main, "send('sessions:changed')"],
  ['the rail listens for it', app, 'onStoreChanged('],
  // AN EMPTY LIST ENTRY IS NOT AN EMPTY SESSION: a refresh can land mid-rebuild, and reading its
  // `workspace` cleared the folder chip on a conversation that had always had one.
  ['the folder survives a refresh', app, 'if (s.workspace) {'],
  // A FAILED CALL SAYS WHY ON ITS OWN ROW, and the card is found by id rather than by position:
  // the result can arrive after the reply text has closed that message, and looking only at the
  // newest one left the running dot over output that said it had failed.
  ['a failed tool names its reason', app, "el('span', 'tool-fail', why)"],
  ['a tool result is looked up across the transcript', app, 'findToolById(event.id)'],
  // THE REASONING SURVIVES THE TURN. It was persisted nowhere, so the card only existed while the
  // stream was live: finishing the turn re-read the file and the reasoning vanished.
  ['the record keeps its reasoning', agent, 'thinking: thought && thought.trim() ? thought : undefined'],
  // THE ROW BUILDER MOVED AND IS NOW SHARED. The window and the server both draw a transcript from one function,
  // so the reasoning field is asserted where it lives rather than where it used to be.
  ['the window can rebuild that card', read('src/transcript-rows.js'), "thinking: typeof x.thinking === 'string'"],
  // PICKING A THINKING LEVEL KEEPS THE LIST OPEN, so the levels can still be compared.
  ['the effort list does not fold on pick', app, 'THE LIST STAYS OPEN'],
  // THE PLAN SURVIVES THE TURN, the same way the reasoning does. The terminal keeps its todo list
  // on `session.todos`; a headless run kept it only in memory, so the window's panel was filled by
  // the live event and then read as empty as soon as the conversation was reopened.
  ['the run saves the todo list', cli, 'saved.todos = agent.ctx.todoState.slice()'],
  ['the window restores it from the record', app, 'state.liveTodos = Array.isArray(list)'],
  // HEADLESS TAKES THE WHOLE HISTORY. A hard cap of 30 messages here silently dropped most of a
  // conversation that was nowhere near full, and could not help one that was too big. The agent
  // measures the window and compacts; a second, smaller cap only made the two disagree.
  ['headless sends the whole history', cli, 'for (const m of hist) messages.push(m)'],
  // A FAILED TURN MUST NOT HIDE THE PROMPT. Creating an assistant bubble on `error`/`turn-error`
  // left an empty message under the prompt when the run died before writing a character, and the
  // re-read that ends the turn then made the prompt look swallowed.
  ['the error event creates no bubble', app, "if (reason) state.pendingError = reason"],
  ['turn-error closes only a live bubble', app, "if (last && last.role === 'assistant' && last.streaming) last.streaming = false"],
  ['the failure reason survives to the result row', app, 'event.error || state.pendingError'],
  // THE STATUS LINE IS THE TERMINAL'S SENTENCE, TRANSLATED ONCE. A window has no tok/s meter or
  // step counter of its own, and deriving them here would mean a second translation that drifts.
  ['the CLI attaches the status sentence', cli, "line.status = statusTallyText("],
  ['the terminal row reuses the same wording', tui, 'statusTallyText({'],
  ['the window paints what arrived', app, 'if (event.status) { state.statusLine = event.status; paintStatusLine(); }'],
  ['the status row exists', html, 'id="convoStatus"'],
  // THE READING COLUMN IS ONE VALUE. A fixed 880px left the composer and the transcript narrow on
  // a wide window; 90% follows it, and the composer and the messages share the same measure.
  ['the column scales with the container', sheet, '--col: min(90%, 1600px)'],
  ['the composer uses the column', sheet, '.composer-wrap .new-card { max-width: var(--col)'],
  ['the session actions use the column', sheet, 'max-width: var(--col); margin: 0 auto 14px;'],
  // THE REASONING ROW IS ONE FIXED-HEIGHT LINE UNTIL IT IS OPENED, which is dsh's shape and the
  // reason is layout: a block that grows with its content moves everything below it on every
  // streaming chunk. One builder draws both the live row and the settled one, so the height does
  // not change when the turn ends.
  ['the reasoning row has one builder', app, 'function thinkRow(text, running) {'],
  // "THINKING" IS THE REASONING STILL GROWING, not the turn still running: judged by `streaming`
  // alone the row said "thinking" through the reply and every tool call, because the turn outlives
  // the thought. A message that already has tools or prose has moved past its reasoning.
  ['the live row reuses it', app, 'const row = thinkRow(m.thinking, thinking)'],
  ['thinking follows the reasoning', app, 'const thinking = !!m.streaming && !movedOn && grew'],
  // A REBUILT ROW KEEPS ITS TAIL while its reasoning is the last thing happening: passing `false` parked
  // it at the opening of the sentence, and the next chunk jumped it to the end.
  ['a rebuilt row stays live', app, 'const live = !!m.streaming && !movedOn;'],
  ['the summary is one line', app, "el(\"span\", \"think-summary\""],
  ['the summary never wraps', sheet, '.think-summary {'],
  ['the row is a disclosure', app, 'head.setAttribute("aria-expanded"'],
  // AN INTERRUPTED TURN IS NOT A FINISHED ONE. The reasoning row said "thinking" about a turn the
  // reader had just stopped, because the message kept its streaming flag.
  ['a stop ends the stream', app, 'msg.streaming = false;'],
  ['session list has a JSON form', cli, 'args.json'],
  ['share the context breakdown', fs.readFileSync(path.join(root, 'src/context.js'), 'utf8'), 'export function contextBreakdown'],
  ['agent emits the breakdown', agent, 'breakdown: contextBreakdown'],
  ['TUI uses the shared breakdown', tui, "from './context.js'"],
  ['session mode handler exists', main, 'ipcMain.handle(\'sessions:setMode\''],
  ['shell escape handler exists', main, 'shell:run'],
  ['image paste handler exists', main, 'media:save'],
  ['long-capture handler exists', main, 'session:capture'],
  // PLUGINS REACH THE WINDOW. install() runs in the main process and the drawing happens here, so
  // the registrations are collected there, listed over IPC, and a click is reported back by id —
  // the plugin's own function never leaves the process that owns it.
  ['plugins load with the window surface', main, 'await loadPluginsForWindow()'],
  ['the window declares its surface', main, "boot.bootstrap({ surface: 'gui' })"],
  ['the window collects GUI registrations', main, 'registerRailAction(spec)'],
  ['the renderer asks for them', app, 'window.hncode.plugins.gui()'],
  ['a rail click runs in the main process', app, 'window.hncode.plugins.railClick(row.id)'],
  ['a palette command is dispatched, not typed', app, 'window.hncode.plugins.paletteRun(command, arg)'],
  ['the plugin rail exists', html, 'id="pluginRail"'],
  // A BATCH SHIM IS NOT A NODE SCRIPT. Feeding hncode.cmd to an interpreter as an argument fails
  // with ERR_UNKNOWN_FILE_EXTENSION before the diagnosis runs.
  ['doctor runs the shim through cmd.exe', main, "isCmd ? ['/c', bin, 'doctor']"],
  ['rail paging', app, 'SESSIONS_PER_PAGE'],
  ['transcript paging', app, 'loadEarlierMessages'],
  ['scroll loads older rows', app, "chatBody.addEventListener('scroll'"],
  // THE READER'S OWN GESTURE BEATS THE STREAM. A wheel event detaches the follow immediately,
  // because the `scroll` handler alone could not tell a human's scroll from the one the stream
  // itself caused by setting `scrollTop` every frame.
  ['a wheel detaches the follow', app, "chatBody.addEventListener('wheel'"],
  ['an upward wheel only', app, 'if (e.deltaY < 0) state.pinnedToBottom = false;'],
  ['paging args reach the main process', pre, "messages: (id, limit, before)"],
  ['session stats panel', html, 'id="statsPanel"'],
  ['session stats rendered', app, 'paintSessionStats'],
  ['session list uses CLI metadata', main, 'sess.listSessions()'],
  ['preview forwarded', main, "preview: s.title || ''"],
  ['stats forwarded', main, 'ctxTokens: s.ctxTokens'],
  ['session mode handler', main, 'sessions:setMode'],
  ['turn done carries both ids', main, 'finalId, code'],
  ['message bridge forwards paging', pre, 'messages: (id, limit, before)'],
  ['turn completion is guarded', app, 'turn-done failed'],
  // The TeX/mermaid bridges were REMOVED on purpose: the CLI's renderer targets a terminal, and
  // it has no SVG pipeline for the window to call. The markdown renderer's try/catch keeps the
  // fence source visible, which is the honest fallback. The negative tests below the array pin
  // the removal so neither dead channel quietly returns.
  ['math keeps its source: no renderer exists', read('hncode-gui/src/markdown.js'), 'NO MATH RENDERER'],
  ['todo events handled', app, "case 'todos':"],
  ['usage events handled', app, "case 'usage':"],
  ['live token total shown', app, "t('stats.tokens')"],
  ['context notices are shown', app, 'function showContextNotice'],
  ['compacting event handled', app, "case 'compacting':"],
  ['trim event handled', app, "case 'results_trimmed':"],
  ['history retention settings shown', html, 'data-key="save_history"'],
  ['thinking retention settings shown', html, 'data-key="save_thinking"'],
  ['retention keys readable', read('hncode-gui/src/config-read.cjs'), "'save_thinking'"],
  ['model command opens the menu', read('hncode-gui/src/command-runner.js'), 'openModelPopover('],
  ['settings use CLI coercion', main, 'coerceSetting(key, value)'],
  ['system theme changes are followed', app, 'theme.onChange'],
];

// The dead TeX bridge must stay dead (see the comment in `cases` above).
test('no dead tex bridge in the preload', () => assert.ok(!pre.includes('tex:svg')));
// THE DIAGRAM BRIDGE IS LIVE, and this used to assert the opposite. `main.cjs` handles the
// channel by reusing the terminal's own layout engine, so a fence renders identically in both
// front ends; the test was written when the handler was missing and stayed behind when it was
// added. What is worth pinning is the PAIRING — a bridge with no handler is silent `undefined`.
test('the diagram bridge has a handler behind it', () => {
  assert.ok(pre.includes("mermaid:render"), 'the renderer can call it');
  assert.ok(main.includes("ipcMain.handle('mermaid:render'"), 'and the main process answers');
});

// Whole-surface static integrity: no handler without a bridge, no missing translation, no
// reference to an element that does not exist, no undefined CSS variable.
{
  const main = read('hncode-gui/src/main.cjs');
  const html = read('hncode-gui/src/index.html');
  const i18n = read('hncode-gui/src/i18n.js');
  const css = read('hncode-gui/src/style.css');

  const handlers = [...new Set([...main.matchAll(/ipcMain\.handle\(["']([^"']+)/g)].map((m) => m[1]))];
  for (const h of handlers) {
    test('handler bridged: ' + h, () => assert.ok(pre.includes("'" + h + "'"), h));
  }

  const keys = new Set([...i18n.matchAll(/'([a-zA-Z][\w.]*)'\s*:/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-ph|-title)?="([^"]+)"/g)) {
    test('translated: ' + m[1], () => assert.ok(keys.has(m[1]), m[1]));
  }

  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of app.matchAll(/\$\('#([\w-]+)'\)/g)) {
    test('element exists: ' + m[1], () => assert.ok(ids.has(m[1]), m[1]));
  }

  const vars = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[\w-]+)/g)) {
    test('css variable: ' + m[1], () => assert.ok(vars.has(m[1]), m[1]));
  }
}

cases.push(['todo panel exists', html, 'id="todoPanel"']);
cases.push(['todo panel rendered', app, 'function paintTodos']);

cases.push(['reload command', runner, "case 'reload-config':"]);
cases.push(['reload handler in main', main, "ipcMain.handle('app:reload'"]);
cases.push(['app reload bridge', pre, 'app:reload']);
cases.push(['doctor handler in main', main, "ipcMain.handle('app:doctor'"]);
cases.push(['doctor button in about', html, 'id="runDoctor"']);
cases.push(['doctor called from renderer', app, 'app.doctor()']);
cases.push(['reload subscribed', app, 'app.onReloaded']);
cases.push(['workspace persistence handler', main, 'sessions:setWorkspace']);
cases.push(['workspace persistence helper', app, 'function setWorkspace(']);
cases.push(['editDiff forwarded', read('src/index.js'), 'line.editDiff = e.editDiff']);
cases.push(['diff rows come from the CLI', app, 'window.hncode.diff.rows']);
cases.push(['status event fields forwarded', read('src/index.js'), 'elidedBytes']);
cases.push(['media emitted by agent', read('src/agent.js'), 'media: out.result']);
cases.push(['media forwarded', read('src/index.js'), 'line.media = e.media']);
cases.push(['media rendered', app, 'tool-image']);
cases.push(['stdin interrupt in CLI', read('src/index.js'), "msg.type === 'interrupt'"]);
cases.push(['graceful stop in desktop', main, "type: 'interrupt'"]);
cases.push(['media saved in workspace', main, '.hncode-media']);
cases.push(['media bridge passes workspace', pre, 'dataUrl, name, workspace']);
cases.push(['file drop handled', app, 'async function handleDrop(']);
cases.push(['all mode labels translated', read('hncode-gui/src/i18n.js'), "'mode.ptc'"]);

// The stop helper must call the bridge, not itself — a recursive stop overflows on the first
// click of the stop button.
{
  const m = app.match(/function stopTurnAndCloseDialogs\(\) \{([\s\S]{0,160})/);
  test('stop helper is not recursive', () => {
    assert.ok(m, 'helper exists');
    assert.ok(m[1].includes('window.hncode.turn.stop('), 'calls the bridge');
    assert.ok(!/\n\s*stopTurnAndCloseDialogs\(\)/.test(m[1]), 'does not call itself');
  });
}

cases.push(['workspace chip shortened', app, 'slice(-2).join']);
cases.push(['language persisted', main, "saveSetting('lang', uiLang)"]);
cases.push(['lang setting key', cfg, "'auto_title', 'lang'"]);
cases.push(['plain output not diff-coloured', app, 'isDiff && /^\\+']);
cases.push(['diff counts only for edits', app, 'const editsFiles =']);
cases.push(['tool output streams', app, 'function updateToolOutput']);
cases.push(['tool cards have ids', app, 'card.dataset.toolId']);
cases.push(['tool chunk forwarded', read('src/index.js'), "'chunk',"]);
cases.push(['tool result replaces stream', app, 'tool.output = String(event.content)']);
// NO PROSE MEANS NO BUBBLE, and the cards are appended by exactly one line (see the count below).
cases.push(['no empty assistant bubble', app, 'NO PROSE MEANS NO BUBBLE']);
cases.push(['tool args forwarded', read('src/index.js'), 'line.args = e.args']);
cases.push(['writeToChild handles remap', main, 'r.finalSessionId === sessionId']);
cases.push(['approval uses child writer', main, 'return writeToChild(sessionId, { id, approved']);
cases.push(['shared file collector exists', read('src/files.js'), 'export function collectWorkspaceFiles']);
cases.push(['tui uses shared collector', read('src/tui.js'), "from './files.js'"]);
cases.push(['desktop uses shared collector', main, 'collectWorkspaceFiles(root)']);
cases.push(['permission rules read handler', main, "ipcMain.handle('permissions:read'"]);
cases.push(['permission rules write handler', main, "ipcMain.handle('permissions:write'"]);
cases.push(['permissions pane', html, 'pane-permissions']);
cases.push(['rules editor wired', app, 'permissions.write(readRules())']);
cases.push(['switch save rollback', app, 'el2.checked = was']);
cases.push(['enum save rollback', app, 'x === previous']);
cases.push(['range save rollback', app, 'r.dataset.saved = r.value']);
cases.push(['config path honours HNCODE_HOME', cfg, 'process.env.HNCODE_HOME || path.join(os.homedir()']);
cases.push(['theme flip avoids config write', app, 'writing config here would be']);
// ONE PAGE BY DEFAULT. Every row is ~90 DOM nodes, so the first paint of a long session is the largest
// thing the window builds; 300 of them made typing slow for a transcript nobody was reading.
cases.push(['transcript page is one screen', main, 'function sessionMessages(id, limit = 100']);

// A missing closing div in a settings pane silently breaks every pane after it.
{
  test('settings HTML balanced', () => {
    let depth = 0;
    for (const line of html.split('\n')) {
      depth += (line.match(/<div\b/g) || []).length;
      depth -= (line.match(/<\/div>/g) || []).length;
      if (depth < 0) throw new Error('div closed before it opened');
    }
    if (depth !== 0) throw new Error('unbalanced divs: ' + depth);
  });
}

cases.push(['prompt keys writable', cfg, "'system_prompt'"]);
cases.push(['web search key writable', cfg, "'web_search_api_key'"]);

// Every setting the GUI exposes must be in the CLI's writable key list, and every bridge the
// renderer calls must exist in preload. A missing key makes Save silently do nothing.
{
  test('all settings keys writable', () => {
    const keys = [...new Set([...html.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]))];
    for (const k of keys) assert.ok(cfg.includes("'" + k + "'"), 'not writable: ' + k);
  });
  test('all renderer bridges exist', () => {
    const used = [...new Set([...app.matchAll(/window\.hncode\.\w+\.(\w+)\(/g)].map((m) => m[1]))];
    for (const b of used) assert.ok(pre.includes(b + ':') || pre.includes(b + ' ('), 'no bridge: ' + b);
  });
}

cases.push(['transcript uses a fragment', app, 'document.createDocumentFragment()']);
for (const [name, src, needle] of cases) {
  test(name, () => assert.ok(src.includes(needle), `missing: ${needle}`));
}

// THE CALLS ARE APPENDED ONCE. They were appended before the prose and again inside the text-less
// branch, so a step without prose drew two cards for one call — the duplicate that appeared during a
// turn and vanished when the transcript was rebuilt from the record.
test('tool cards are appended by one line', () => {
  const src2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const hits = src2.match(/for \(const tool of m\.tools\) node\.appendChild\(renderTool\(tool\)\)/g) || [];
  assert.equal(hits.length, 1);
});
test('the schedule form clamps hour and minute', () => {
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  assert.match(app2, /function clampInt\(value, min, max, fallback\)/);
  const fn = app2.slice(app2.indexOf('function composeCron('));
  assert.match(fn.slice(0, 600), /clampInt\(parts\[0\], 0, 23, 9\)/);
  assert.match(fn.slice(0, 600), /clampInt\(parts\[1\], 0, 59, 0\)/);
});
test('a config-rewriting handler verifies what it wrote', () => {
  const m = fs.readFileSync(path.join(root, 'hncode-gui/src/main.cjs'), 'utf8');
  for (const [name, tag] of [['permissions:write', '[permissions:write] rollback'], ['schedule:save', '[schedule:save] rollback']]) {
    const at = m.indexOf(tag);
    assert.ok(at > 0, name + ' has no verification block');
    const before = m.slice(Math.max(0, at - 900), at);
    assert.match(before, /\.parse\(fs\.readFileSync\(file/, name + ' verifies by parsing the file');
    assert.doesNotMatch(before, /resolveConfig\(\)/, name + ' must not import the CLI runtime');
  }
});
test('the send button answers for its own session', () => {
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const fn = app2.slice(app2.indexOf('function updateComposer('));
  const head = fn.slice(0, 700);
  // ONE DEFINITION OF "THIS TURN IS MINE". `turnIsMine()` answers for the transient `new-…` id as
  // well: while `turn:start` is in flight the two ids cannot match, and an ids-only comparison kept
  // the marker and the stop button off for the first seconds of every turn.
  assert.match(head, /const mine = turnIsMine\(\)/,
    'the button is scoped to the session that owns the turn');
  assert.match(app2.slice(app2.indexOf('function turnIsMine('), app2.indexOf('function turnIsMine(') + 500),
    /state\.activeTurn/, 'a placeholder id falls back to the running flag');
  assert.doesNotMatch(fn.slice(0, 2600), /btn\.classList\.toggle\('stop', state\.activeTurn\)/,
    'the stop glyph must not follow the window-wide flag');
});
test('switching sessions leaves the other turn running', () => {
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const fn = app2.slice(app2.indexOf('async function openSession('));
  const head = fn.slice(0, 600);
  assert.match(head, /if \(state\.activeTurn && \(!state\.turnSessionId \|\| state\.turnSessionId === state\.currentId\)\) \{/,
    'only the turn belonging to the session being left is stopped');
  assert.doesNotMatch(head, /if \(state\.activeTurn\) stopTurnAndCloseDialogs\(\);/,
    'a bare window-wide check would kill the other conversation');
});
test('the rail can be walked from the keyboard', () => {
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const from = app2.indexOf('function sessionRow(');
  const to = app2.indexOf('function openSessionMenu(');
  assert.ok(from >= 0 && to > from, 'sessionRow is where expected');
  const body = app2.slice(from, to);
  assert.match(body, /row\.tabIndex = 0;/, 'a rail row must be a stop in the tab order');
  assert.match(body, /ArrowDown/, 'the arrow keys must move between rows');
  assert.match(body, /scrollIntoView\(\{ block: 'nearest' \}\)/, 'the row must be brought into view');
  assert.match(body, /e\.key === 'Enter'/, 'Enter must open the focused row');
});

test('a multi-line value is replaced whole', () => {
  // The bug this pins: setRootKey replaced only line one of a value and left the rest behind as
  // bare text, which is not valid TOML — the next start read "no config" and every setting was
  // effectively gone.
  const src = fs.readFileSync(path.join(root, 'hncode-gui/src/config-read.cjs'), 'utf8');
  const from = src.indexOf('function setRootKey(');
  const to = src.indexOf('function writeConfigAtomic(');
  assert.ok(from >= 0 && to > from, 'the writer is where expected');
  const fn = src.slice(from, to);
  assert.match(fn, /let last = at;/, 'the block end must be found, not assumed');
  assert.match(fn, /lines\.splice\(at, last - at \+ 1,/, 'the whole block is removed in one splice');
  assert.doesNotMatch(fn, /^\s*lines\[at\] = /m, 'rewriting the first line alone is what broke the file');
});
test('the save buttons target panes that exist', () => {
  // The panes are `<section class="pane" id="pane-x">`. The save buttons used `.pane-x` class
  // selectors, which match nothing: every save round-tripped zero fields and reported success.
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const html2 = fs.readFileSync(path.join(root, 'hncode-gui/src/index.html'), 'utf8');
  for (const m of app2.matchAll(/saveSettingsFor\('([^']+)'/g)) {
    const sel = m[1];
    const paneId = (sel.match(/#(pane-[\w-]+)/) || [])[1];
    assert.ok(paneId, 'the selector names a pane id, not a class: ' + sel);
    assert.ok(html2.includes('id="' + paneId + '"'), 'the pane exists: ' + paneId);
  }
  assert.doesNotMatch(app2, /saveSettingsFor\('\.pane-/, 'a class selector would match nothing');
});
test('a repaint re-applies the search marks', () => {
  // runFind marks rows by class and a rebuild replaces them: the counter read "1/1123" while
  // nothing on screen was highlighted. renderMessages has to re-run it without scrolling.
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const from = app2.indexOf('function renderMessages()');
  const to = app2.indexOf('function renderPlanCard(');
  assert.ok(from >= 0 && to > from, 'renderMessages is where expected');
  const fn = app2.slice(from, to);
  assert.match(fn, /runFind\(false\)/, 'the marks are re-applied after a rebuild');
  assert.match(fn, /#findInput/, 'only when the find bar has a query');
});
test('a half-written message is parked with its session', () => {
  // The composer belonged to the window: switching conversations threw the draft away, which is
  // the one piece of work the window can never reconstruct. The park is ON DISK now, so a draft
  // also survives a window restart — parkDraft writes localStorage under the session id and
  // loadDraft reads it back, with the in-memory map still the live copy for this window.
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  assert.match(app2, /draftsBySession: new Map\(\)/, 'drafts are parked per session');
  assert.match(app2, /function parkDraft\(/, 'the park writes through to localStorage');
  const open = app2.slice(app2.indexOf('async function openSession('));
  assert.match(open.slice(0, 2000), /parkDraft\(state\.currentId/, 'the draft is saved on the way out');
  assert.match(open.slice(0, 2000), /loadDraft\(id\)/, 'and restored on the way in');
  // Deleting the session must drop it, or it outlives the conversation it was written for.
  assert.match(app2, /state\.draftsBySession\.delete\(id\)/, 'a deleted session takes its draft');
});

test('a written config still parses', () => {
  // The real failure: a save left bare continuation lines behind and the file stopped parsing, so
  // the next start read "no config" and the user's settings were effectively gone.
  const cfgSrc = fs.readFileSync(path.join(root, 'hncode-gui/src/config-read.cjs'), 'utf8');
  const from = cfgSrc.indexOf('function setRootKey(');
  const to = cfgSrc.indexOf('function writeConfigAtomic(');
  assert.ok(from >= 0 && to > from, 'the writer is where expected');
  const setRootKey = new Function('return ' + cfgSrc.slice(from, to) + ';')();

  const fixture = [
    'theme = "auto"',
    'system_prompt = """',
    'line one',
    'line two',
    '"""',
    'title_display = true',
  ].join('\n');

  const after = setRootKey(fixture, 'theme', 'dark');
  const lines = after.split('\n');
  assert.equal(lines[0], 'theme = "dark"', 'the named key changed');
  // EVERY LINE MUST STILL BE PART OF A KEY, A TABLE, OR A QUOTED BLOCK. A bare continuation is
  // what made the file unparsable.
  const bare = lines.filter((l) => l && !/^[A-Za-z_][\w-]*\s*=/.test(l) && !/^\s*\[/.test(l)
    && !/^"""/.test(l) && !/^line (one|two)$/.test(l));
  assert.deepEqual(bare, [], 'no bare continuation lines are left behind: ' + JSON.stringify(bare));
  assert.ok(after.includes('title_display = true'), 'the key after it is untouched');
  assert.ok(after.includes('line two'), 'the multi-line value is still whole');
});
test('the WebSearch key is masked at rest', () => {
  // It is a secret in a textarea: a screenshot or a shared screen shows it, and the provider list
  // already masks its own keys, so this was the one place one sat in the open.
  const css2 = fs.readFileSync(path.join(root, 'hncode-gui/src/style.css'), 'utf8');
  assert.match(css2, /settings-text\[data-key="web_search_api_key"\]\s*\{[^}]*text-security:\s*disc/,
    'masked when idle');
  assert.match(css2, /settings-text\[data-key="web_search_api_key"\]:focus\s*\{[^}]*text-security:\s*none/,
    'revealed while focused, so what was typed can be checked');
});
test('deleting the open session lands on the new-session pane', () => {
  // Clearing the id and the transcript but leaving a bare empty transcript behind is a
  // conversation that cannot be continued, with nothing on screen to say why.
  const app2 = fs.readFileSync(path.join(root, 'hncode-gui/src/app.js'), 'utf8');
  const from = app2.indexOf('if (state.currentId === s.id) {');
  assert.ok(from >= 0, 'the delete branch exists');
  const seg = app2.slice(from, from + 1600);
  assert.match(seg, /state\.currentId = null/, 'the id is cleared');
  assert.match(seg, /state\.messages = \[\]/, 'the transcript is cleared');
  assert.match(seg, /showNewPane\(true\)/, 'the new-session pane takes over');
  assert.match(seg, /box\.value = ''/, 'the composer is emptied');
  assert.match(seg, /document\.title = 'HNCode'/, 'the window title is reset');
});
