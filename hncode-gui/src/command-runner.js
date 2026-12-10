// Dispatch the slash commands the desktop can perform itself.
//
// The terminal's -p path does not run slash commands: it sends the text to the model. A GUI
// command palette that merely inserted '/name ' silently did nothing for commands that change
// local state — those have GUI controls, and those controls are the real implementation.
//
// Everything else stays typed: the model understands a request to compact or recap, and those
// commands belong to the agent, not to a button in a window.

// Commands the desktop can carry out itself. The palette shows only these: listing commands
// that a prompt would silently turn into prose is worse than not listing them.
//
// `status`, `usage`, `stats` and `cost` are the same figures the terminal prints; a window
// already has the panel, so they open it instead of asking the model to describe numbers it
// would only guess at.
import { lastReply } from './session-actions.js';

export const NATIVE_COMMANDS = new Set([
  'model', 'effort', 'provider', 'settings', 'lang',
  'permission', 'yolo', 'auto', 'ask',
  'context', 'reload', 'reload-config',
  'status', 'usage', 'stats', 'cost',
  // Session-level actions that already have a control; the command is a second way in, not a
  // second implementation.
  'new', 'rename', 'title', 'copy',
  'theme', 'trim', 'auto-trim', 'auto-compact', 'feedback', 'compact', 'goal',
  // A lookup, not a turn: the list is already here.
  'help', 'sessions', 'exit', 'plan', 'focus', 'swarm', 'ptc',
  // The rail's context menu and the settings panes already do these; the command is the typed way in.
  'fork', 'add-dir', 'external', 'personal', 'skills',
  // A file written from the conversation. The action bar under the last reply does the same thing.
  'export-md',
  // FORWARDED TO THE TERMINAL'S OWN COMMAND RUNNER. `/init` writes an AGENTS.md through the same prompt the
  // terminal sends, and `/version` prints the same string — a second implementation here would drift.
  'init', 'version',
  // A file read INTO the conversation. The content travels with the message, so no Read call is needed.
  'import-session',
  // THE SETTINGS PANE IS THE EDITOR for each of these; the command is the typed way in.
  'memory', 'logout', 'permissions', 'statusline',
  // Destroys work, so it answers through a sheet with a confirm step, never straight from a typed Enter.
  'undo',
  // A SEARCH IS THE WINDOW'S OWN. The terminal's `/search` writes into `state.picker`, which does not exist here —
  // so the same Grep tool runs in the main process and the hits land in a sheet that inserts `path:line` into the
  // composer.
  'search',
  // THE FILE TREE IS THE WINDOW'S OWN for the same reason: the terminal opens a `state.fileTree` overlay.
  'files',
]);

// COMMANDS THE SERVER RUNS, with no window-side implementation at all.
//
// The window sends the name and the argument; the terminal's own `dispatch` does the rest. What comes back is a
// `panel` event for anything that printed a block, a `notice` for a line, or a `picker-request` when the command
// needs an answer — and the three sheets in index.html are what draw those.
//
// WHY NOT IMPLEMENT THEM HERE. `/commit` stages, drafts a message and commits; `/worktree new` moves the session into
// a new checkout. Both are already written against the terminal's state, and a second copy in the renderer would be
// a second git client that drifts. Forwarding is one line each and cannot disagree.
export const FORWARDED = new Set([
  // git
  'git', 'add', 'diff', 'log', 'branch', 'commit', 'push', 'stash', 'rebase', 'worktree', 'pr', 'review',
  // panels, pickers and editors
  'checkpoints', 'replay', 'recap', 'teleport', 'agents', 'tasks', 'btw', 'team',
  'output-style', 'experiments', 'keybindings', 'mcp', 'mcp-config', 'hooks', 'memory-profile', 'doctor',
  'all-sessions',
  // one setting each
  'sampling', 'set', 'affinity', 'auto-title', 'save-history', 'reduced-motion', 'auto-update', 'cache',
  'subagent-model', 'secondary-model', 'set-system-prompt', 'websearch-api', 'move', 'update',
  'plugins', 'import-skill',
  // the repair kit and the second model: /fresh resets the provider's stream state, /annotate pins
  // notes through the editor sheet, /pause holds the agent at a safe boundary, /advisor sets the
  // reviewer.
  'fresh', 'annotate', 'pause', 'advisor',
]);

/** Everything the window can answer by itself, either locally or through the server. */
export const KNOWN_COMMANDS = new Set([...NATIVE_COMMANDS, ...FORWARDED]);


export function createCommandRunner({ $, el, t, state, notice, paintGoalLine, openSettings, renderPermission,
  closeModelPopover, openSub, openModelPopover, openStatsPanel, refreshSessions, applyTheme, applyLang,
  sendText, openUndoSheet, openPick }) {
  // Synchronous on purpose: the caller uses the return value to decide whether the command was
  // consumed here or should be left as a prompt for the model. An async function would always
  // return a truthy Promise and swallow every command.
  return function run(name, arg) {
    // THE CLI'S ALIASES, honoured here too.
    //
    // `commands.js` declares them for the terminal, and the composer menu lists them because it
    // reads that same table. Typing one reached this switch under a name it did not know, so
    // `/objective` or `/h` was sent to the MODEL as a prompt — a command that existed, was
    // offered, and did nothing.
    const ALIASES = {
      yes: 'yolo', config: 'settings', manual: 'ask', thinking: 'effort',
      providers: 'provider', h: 'help', clear: 'new', objective: 'goal',
      autotrim: 'auto-trim', summary: 'stats', ctx: 'context', bug: 'feedback',
      autocompact: 'auto-compact',
    };
    name = ALIASES[name] || name;
    switch (name) {
      case 'plan':
      case 'focus':
      case 'swarm':
      case 'ptc': {
        // A SESSION FLAG the terminal owns, written through the same record patch the mode and
        // the goal use. `plan` changes which tools the model is offered, so it is saved with the
        // session and travels with a resume — the same guarantee the terminal gives.
        //
        // `ptc` is stored as `ptcMode`, which is the key the record and the CLI use.
        const recordKey = name === 'ptc' ? 'ptcMode' : name;
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        (async () => {
          const full = await window.hncode.sessions.read(state.currentId).catch(() => null);
          if (!full) return;
          const next = !full[recordKey];
          await window.hncode.sessions.setFlag(state.currentId, recordKey, next);
          notice(t('mode.toggled', {
            name: t('mode.' + name),
            state: next ? t('mode.on') : t('mode.off'),
          }));
          if (typeof refreshSessions === 'function') await refreshSessions();
        })().catch(() => notice(t('goal.saveFailed')));
        return true;
      }
      case 'sessions':
        // The rail IS the session browser, and it is always on screen. A command that opened a
        // second one would be a second way to do the same thing.
        notice(t('sessions.useRail'));
        return true;
      case 'exit':
        // There is no terminal to quit. Saying so beats letting the model answer a command the
        // user thought would close the window.
        notice(t('app.closeHint'));
        return true;
      case 'new':
        // The rail's own button, clicked rather than re-implemented: two code paths for starting
        // a session is how one of them ends up not clearing something.
        $('#newSession').click();
        return true;
      case 'rename':
      case 'title':
        // A SESSION NEEDS TO EXIST FIRST. The header control returns early without one, so the
        // command appeared to do nothing at all.
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
  // THE TITLE IS THE CONTROL now: the pencil was deleted, so the rename command focuses the
  // name and opens its editor directly. Clicking a button that no longer exists was a command
  // that silently did nothing.
  const title = $('#convoTitle');
  if (title) {
    title.focus();
    title.dispatchEvent(new MouseEvent('mouseenter'));
  }
        return true;
      case 'copy': {
        // The last reply, through the same clipboard call the bubble's button uses.
        // ONE PREDICATE for "the last reply", shared with the bubble's copy button: two copies
        // of the same rule is how the command and the button end up disagreeing about which
        // message is current.
        const last = lastReply(state.messages);
        if (!last) { notice(t('chat.copyNothing')); return true; }
        // SAID OUT LOUD, both ways. A silent failure looked identical to a silent success, and
        // a permission refusal is a normal answer on a locked-down machine.
        navigator.clipboard.writeText(last.text)
          .then(() => notice(t('chat.copied')))
          .catch(() => notice(t('chat.copyFailed')));
        return true;
      }
      case 'model':
      case 'effort':
        // openSub only toggles panes; the popover itself must be shown and anchored first.
        openModelPopover($('#modelChip'));
        openSub(name === 'model' ? 'Model' : 'Effort');
        return true;

      case 'provider':
        closeModelPopover();
        openSettings('providers');
        return true;

      case 'settings':
        openSettings(arg || 'appearance');
        return true;

      case 'lang': {
        // AN ARGUMENT SWITCHES DIRECTLY, the way the terminal does; a bare /lang opens the
        // appearance pane and focuses the choice. Sending either to the model can never change
        // the interface.
        const want = String(arg || '').trim().toLowerCase();
        if (want) {
          if (want !== 'zh' && want !== 'en') { notice(t('lang.unknown', { name: want })); return true; }
          applyLang(want);
          window.hncode.lang.set(want).catch(() => { /* the UI already switched */ });
          notice(t('lang.applied', { name: want }));
          return true;
        }
        openSettings('appearance');
        requestAnimationFrame(() => {
          const first = document.querySelector('#langSegment button');
          if (first) first.focus();
        });
        return true;
      }

      case 'permission':
      case 'yolo':
      case 'auto':
      case 'ask': {
        // A BARE /permission REPORTS. Writing the current value back changes nothing and says
        // nothing; the reader wanted to know which mode is in force.
        if (name === 'permission' && !String(arg || '').trim()) {
          notice(t('permission.current', { mode: t('perm.' + state.permission) }));
          return true;
        }
        const mode = name === 'permission' ? String(arg || '').trim() : name;
        if (!['ask', 'yolo', 'auto'].includes(mode)) return false;
        state.permission = mode;
        localStorage.setItem('hncode.permission', mode);
        // The TUI writes the mode into the session; do the same so a resumed session starts in
        // the mode it was left in. Fire-and-forget: no need to block the dialog on a disk write.
        if (state.currentId && !String(state.currentId).startsWith('new-')) {
          window.hncode.sessions.setMode(state.currentId, mode);
        }
        renderPermission();
        return true;
      }

      case 'reload':
      case 'reload-config':
        // Fire-and-forget: the reload notifies the renderer when it is done.
        window.hncode.app.reload();
        return true;

      case 'context':
        // Same panel the ring opens; the data arrived on the context event.
        $('#ctxRing').click();
        return true;
      case 'goal': {
        // The terminal's /goal, over the window.
        //
        // TWO PLACES HOLD IT. The session record is what a resume reads, and the running turn
        // holds its own copy that would overwrite the file at its next save — so a change goes
        // to both, through one helper, or a /goal typed mid-turn survives the window and
        // vanishes from the run.
        const sub = String(arg || '').trim();
        const lower = sub.toLowerCase();
        const id = state.currentId;
        const write = (patch, message) => {
          window.hncode.sessions.setGoal(id, patch)
            .then(() => notice(message))
            .catch(() => notice(t('goal.saveFailed')));
          // NOT ONLY WHILE A TURN IS RUNNING. The record is what a RESUME reads; the server keeps its own copy of
          // that record for the session it has open, and it is that copy a turn actually uses. A goal set while
          // the session sat idle therefore reached the file and nothing else, and the next save from the server
          // put its remembered value back — the change looked like it had been ignored.
          window.hncode.turn.goal(id, patch).catch(() => { /* no live session: the file is the whole story */ });
        };
        if (!sub || lower === 'status') {
          const goal = String(state.goal || '');
          notice(goal
            ? t('goal.status', { goal, state: state.goalPaused ? t('goal.paused') : t('goal.active') })
            : t('goal.none'));
          return true;
        }
        // A TRANSIENT id has no record yet: the CLI names a session when its first run finishes,
        // so a goal written now would fail in silence while the window claimed success.
        if (!id || String(id).startsWith('new-')) { notice(t('goal.needSession')); return true; }
        if (lower === 'pause' || lower === 'resume') {
          const paused = lower === 'pause';
          state.goalPaused = paused;
          write({ paused }, t(paused ? 'goal.pausedNow' : 'goal.resumedNow'));
          paintGoalLine();
          return true;
        }
        if (lower === 'cancel' || lower === 'clear') {
          write({ goal: '', paused: false, owner: 'agent' }, t('goal.cleared'));
          state.goal = '';
          state.goalOwner = 'agent';
          paintGoalLine();
          return true;
        }
        // A bare objective, or `replace <text>`.
        const text = lower.startsWith('replace ') ? sub.slice(8).trim() : sub;
        if (!text) return true;
        write({ goal: text, paused: false, owner: 'user' }, t('goal.set', { goal: text }));
        state.goal = text;
        state.goalOwner = 'user';
        paintGoalLine();
        return true;
      }

      case 'theme': {
        // THE TERMINAL APPLIES THE ARGUMENT; so does this. A bare /theme opens the page — the
        // same behaviour as /settings — because eleven palettes are a list to browse, not one to
        // guess.
        const wanted = String(arg || '').trim().toLowerCase();
        if (!wanted) {
          closeModelPopover();
          openSettings('appearance');
          return true;
        }
        // `applyTheme` validates against THEMES and persists through main into the same
        // config.toml the CLI reads, so an unknown name falls back to auto rather than being
        // sent to the model.
        applyTheme(wanted);
        notice(t('theme.applied', { name: state.theme }));
        return true;
      }
      case 'trim':
        // A RUN, NOT A SETTING. `/trim` elides output the reader is done with, right now; the keep ratio in the
        // context page is what /auto-trim uses later. Opening a settings pane for a command the reader expects to
        // act made it look like nothing happened.
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        window.hncode.turn.dispatch(state.currentId, 'trim', arg || '')
          .catch((e) => notice(t('cmd.dispatchFailed', { name: 'trim', why: (e && e.message) || '' })));
        return true;
      case 'auto-trim':
      case 'auto-compact':
        // The context page owns these switches and thresholds.
        closeModelPopover();
        openSettings('context');
        return true;

      case 'compact':
        // THE SERVER COMPACTS. This used to say "do it in the terminal": the summarising round lived inside that
        // process and the window had no channel to ask for it. It has one now — `dispatch` runs the terminal's own
        // command against the live session — so the button does what it says instead of telling the reader to go
        // somewhere else.
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        window.hncode.turn.dispatch(state.currentId, 'compact', arg || '')
          .catch((e) => notice(t('cmd.dispatchFailed', { name: 'compact', why: (e && e.message) || '' })));
        return true;
      case 'status':
      case 'usage':
      case 'stats':
      case 'cost':
        // The session's own numbers, from the panel the header already carries. The terminal
        // prints these from the same session record; asking the model would only produce a
        // description of figures it cannot see.
        if (openStatsPanel) { openStatsPanel(); return true; }
        return false;

      case 'feedback': {
        // The terminal builds the issue URL and prints it; a window can OPEN it. The split on
        // a `|` is the same, so the usage carries over.
        const parts = String(arg || '').trim();
        if (!parts) { el('div', 'mm-empty', ''); return true; }
        const bar = parts.indexOf('|');
        let title, body;
        if (bar !== -1) { title = parts.slice(0, bar).trim(); body = parts.slice(bar + 1).trim(); }
        else {
          const sp = parts.indexOf(' ');
          title = sp === -1 ? parts : parts.slice(0, sp);
          body = sp === -1 ? '' : parts.slice(sp + 1).trim();
        }
        if (!title) return true;
        const url = 'https://github.com/NiceHello666/HNCode/issues/new'
          + '?title=' + encodeURIComponent(title)
          + (body ? '&body=' + encodeURIComponent(body) : '');
        window.hncode.openExternal(url);
        return true;
      }

      case 'help': {
        // A LOOKUP, not a turn. The full command list is already in the renderer (the CLI sends
        // it for the composer palette), so showing it costs nothing and answers "what can I
        // type" without asking the model to invent a list. Anything not native is marked as one
        // the model handles, because that is what typing it does here.
        const panel = $('#commandPanel');
        const list = $('#commandList');
        if (!panel || !list) return true;
        list.textContent = '';
        const native = panel.querySelector('.command-head');
        if (native) native.textContent = t('commands.title');
        const all = (state.commands || []);
        for (const c of all) {
          const row = el('div', 'command-item');
          row.appendChild(el('span', 'ci-name', '/' + c.name));
          if (c.hint) row.appendChild(el('span', 'ci-hint', c.hint));
          const label = NATIVE_COMMANDS.has(c.name)
            ? (c.desc || '')
            : t('commands.modelHandled');
          row.appendChild(el('span', 'ci-desc', label));
          row.addEventListener('mousedown', () => {
            const input = $('#prompt');
            if (input) {
              input.value = '/' + c.name + ' ';
              input.focus();
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          });
          list.appendChild(row);
        }
        panel.hidden = false;
        const box = $('#composer').getBoundingClientRect();
        panel.style.left = Math.round(box.left) + 'px';
        panel.style.bottom = (window.innerHeight - box.top + 8) + 'px';
        return true;
      }

      case 'export-md': {
        // THE SAME CALL THE ACTION BAR MAKES. A second implementation would drift from it the first time either
        // one learned something about the rows it exports.
        const rows = (state.messages || []).map((m) => ({ role: m.role, text: m.text || '', tools: m.tools || [] }));
        if (!rows.some((r) => r.role === 'user' || r.role === 'assistant')) { notice(t('cmd.nothingToExport')); return true; }
        window.hncode.session.exportMd(rows, (($('#convoTitle') || {}).textContent || '').trim())
          .then((ok) => notice(ok ? t('cmd.exported') : t('cmd.exportCancelled')));
        return true;
      }

      case 'fork':
      case 'add-dir': {
        // BOTH ARE ENTRIES IN THE RAIL'S CONTEXT MENU, and the menu's handlers know the rules — a running turn
        // cannot be forked, because the fork copies the FILE and a turn in flight is not on disk yet. Opening the
        // menu on the session row runs those handlers, so a command cannot do what the menu would refuse.
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        const row = document.querySelector(`.session[data-session-id="${state.currentId}"]`);
        if (!row) { notice(t('sessions.renameNeedsSession')); return true; }
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        return true;
      }

      case 'external':
      case 'personal': {
        // THESE ARE SETTINGS, so the command opens the pane that holds the control rather than toggling it blind —
        // a switch that flips without being seen is a switch nobody can undo with confidence.
        if (typeof openSettings === 'function') openSettings(name === 'external' ? 'behaviour' : 'prompt');
        return true;
      }

      case 'skills':
        // The rail's own button. Clicking it runs the real handler, so a change to the page's loading is one
        // change rather than two.
        $('#openSkills')?.click();
        return true;

      case 'init':
      case 'version': {
        // THE TERMINAL RUNS IT. The server has `dispatch` wired to the terminal's own function, so `/init` sends
        // the same prompt it always did and `/version` prints the same string — and a command the terminal gains
        // later works here the moment the server is restarted, with nothing to port.
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        window.hncode.turn.dispatch(state.currentId, name, arg || '')
          .catch((e) => notice(t('cmd.dispatchFailed', { name, why: (e && e.message) || '' })));
        return true;
      }

      case 'import-session': {
        // THE FILE'S TEXT TRAVELS WITH THE MESSAGE, so the model does not need a Read call to see it — that is
        // what makes this an import rather than a path to name. The terminal does the same thing.
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        (async () => {
          const got = await window.hncode.session.pickMarkdown();
          if (!got) return;                                   // the dialog was cancelled
          if (got.empty) { notice(t('cmd.importEmpty')); return; }
          const rel = got.name || got.path || 'the file';
          notice(t('cmd.importing', { name: rel, n: got.text.length }));
          if (typeof sendText === 'function') {
            sendText(
              `The following is the contents of ${rel}, provided inline so you do not need to read it with a tool.\n\n`
              + `<file path="${rel}">\n${got.text}\n</file>\n\n`
              + 'Use it as context for whatever I ask next.',
            );
          }
        })().catch(() => notice(t('cmd.importFailed')));
        return true;
      }

      case 'memory': {
        // THE SETTINGS PANE IS THE EDITOR. The memory fields live there and their save button writes both scopes,
        // so the command opens the pane at them rather than building a second editor — two editors for one file is
        // how the two ends up disagreeing about what was saved.
        if (typeof openSettings === 'function') openSettings('prompt');
        return true;
      }

      case 'logout': {
        // THE PROVIDER PANE IS WHERE A KEY IS MANAGED. Clearing it blind from a command would log the reader out
        // of the provider they are mid-conversation with; opening the pane puts the control where the decision is.
        if (typeof openSettings === 'function') openSettings('providers');
        return true;
      }

      case 'permissions': {
        // SAME RULE: the pane shows the modes and the standing rules, and a command that only read them out loud
        // would be a weaker copy of what is already on screen.
        if (typeof openSettings === 'function') openSettings('permissions');
        return true;
      }

      case 'undo':
        // A SHEET, NOT AN IMMEDIATE REWIND. This destroys the transcript and the files of the turns it drops, and
        // there is no redo — a picker with a confirm step is the same guard the terminal puts in front of it.
        if (typeof openUndoSheet === 'function') openUndoSheet();
        return true;

      case 'search': {
        // A GREP, THEN A LIST. The terminal's `/search` writes into `state.picker`, which this side does not have —
        // so the same Grep tool runs in the main process and the hits open in a picker. Choosing one puts
        // `path:line` in the composer, which is exactly what the terminal inserts.
        const root = state.workspace || '';
        if (!root) { notice(t('cmd.needWorkspace')); return true; }
        const typed = String(arg || '').trim();
        if (!typed) {
          // NOTHING TYPED. A search for the empty string is every line of the project, so the pattern is the
          // reader's next decision and this says so rather than opening a list of everything.
          notice(t('cmd.searchNeedPattern'));
          return true;
        }
        (async () => {
          const hits = await window.hncode.search.grep(root, typed).catch(() => []);
          openPick({
            title: t('cmd.searchTitle', { q: typed }),
            items: hits.length
              ? hits.map((h) => ({ label: h.path ? `${h.path}:${h.line}` : h.text, sub: h.text }))
              : [{ label: t('cmd.searchNone'), sub: '' }],
            onPick: (it) => {
              if (!it || !it.sub) return true;
              const input = $('#prompt')?.matches(':focus') ? $('#prompt') : $('#newPrompt');
              if (!input) return true;
              input.value = (input.value || '') + String(it.label || '');
              input.setSelectionRange(input.value.length, input.value.length);
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.focus();
              return true;
            },
          });
        })().catch(() => notice(t('cmd.searchFailed')));
        return true;
      }

      case 'files': {
        // THE WORKSPACE AS A LIST, in a picker. A tree control is a whole surface; the terminal's browser ends up
        // showing paths anyway, and a filterable list of them fits the sheet.
        const root = state.workspace || '';
        if (!root) { notice(t('cmd.needWorkspace')); return true; }
        const filter = String(arg || '').trim().toLowerCase();
        (async () => {
          const rows = await window.hncode.files.tree(root, '').catch(() => []);
          const shown = rows
            .filter((f) => !filter || String(f.rel).toLowerCase().includes(filter))
            .slice(0, 400);
          openPick({
            title: t('cmd.filesTitle', { n: shown.length }),
            items: shown.length
              ? shown.map((f) => ({ label: f.rel, sub: f.dir ? t('cmd.filesDir') : '' }))
              : [{ label: t('cmd.filesNone'), sub: '' }],
            onPick: (it) => {
              if (!it) return true;
              const input = $('#prompt')?.matches(':focus') ? $('#prompt') : $('#newPrompt');
              if (!input) return true;
              input.value = (input.value || '') + String(it.label || '');
              input.setSelectionRange(input.value.length, input.value.length);
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.focus();
              return true;
            },
          });
        })().catch(() => notice(t('cmd.filesFailed')));
        return true;
      }

      case 'statusline': {
        // THE STATUS ROW IS ALWAYS ON SCREEN here — there is no terminal to toggle it in, and the figures it
        // shows (rounds, steps, rate, spend) are on the footer and the stats panel already. Saying so beats a
        // command that opens a dialog to manage a bar that does not exist.
        notice(t('cmd.statuslineHint'));
        return true;
      }

      default:
        // THE SERVER RUNS IT. Everything in FORWARDED is a command the terminal already implements, and the server
        // calls that same function — so `/log` prints the same commits, `/commit` drafts the same message, and
        // `/output-style` opens the same list. What comes back is a panel, a notice or a picker the window draws.
        //
        // A COMMAND THAT IS NOT IN EITHER SET is left as a prompt: the model understands "review this" and "summarise
        // where we got to", and swallowing it here would take that answer away.
        if (!FORWARDED.has(name)) return false;
        if (!state.currentId) { notice(t('sessions.renameNeedsSession')); return true; }
        window.hncode.turn.dispatch(state.currentId, name, arg || '')
          .catch((e) => notice(t('cmd.dispatchFailed', { name, why: (e && e.message) || '' })));
        return true;
    }
  };
}
