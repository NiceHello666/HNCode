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
]);


export function createCommandRunner({ $, el, t, state, notice, paintGoalLine, openSettings, renderPermission,
  closeModelPopover, openSub, openModelPopover, openStatsPanel, refreshSessions, applyTheme, applyLang }) {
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
          if (state.activeTurn) window.hncode.turn.goal(id, patch);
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
      case 'auto-trim':
      case 'auto-compact':
        // The context page owns these switches and thresholds.
        closeModelPopover();
        openSettings('context');
        return true;

      case 'compact':
        // The TERMINAL compacts inline: the summarising round lives in its dispatch closure,
        // and the headless CLI this window drives has no channel to ask for it. Saying so beats
        // sending "compact" to the model, which would answer with prose about a thing it cannot
        // do either. Auto-compact still guards the context on its own.
        notice(t('notice.compactInTerminal'), 'info');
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

      default:
        return false;             // leave it as a prompt for the agent
    }
  };
}
