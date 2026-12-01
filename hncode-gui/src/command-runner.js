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
export const NATIVE_COMMANDS = new Set([
  'model', 'effort', 'provider', 'settings', 'lang',
  'permission', 'yolo', 'auto', 'ask',
  'context', 'reload-config',
  'status', 'usage', 'stats', 'cost',
  // Session-level actions that already have a control; the command is a second way in, not a
  // second implementation.
  'new', 'rename', 'title', 'copy',
]);


export function createCommandRunner({ $, state, openSettings, renderPermission,
  closeModelPopover, openSub, openModelPopover, openStatsPanel }) {
  // Synchronous on purpose: the caller uses the return value to decide whether the command was
  // consumed here or should be left as a prompt for the model. An async function would always
  // return a truthy Promise and swallow every command.
  return function run(name, arg) {
    switch (name) {
      case 'new':
        // The rail's own button, clicked rather than re-implemented: two code paths for starting
        // a session is how one of them ends up not clearing something.
        $('#newSession').click();
        return true;
      case 'rename':
      case 'title':
        // The header's rename control, for the same reason.
        $('#convoRename')?.click();
        return true;
      case 'copy': {
        // The last reply, through the same clipboard call the bubble's button uses.
        const last = [...state.messages].reverse()
          .find((m) => m.role === 'assistant' && String(m.text || '').trim());
        if (last) navigator.clipboard.writeText(last.text).catch(() => {});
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

      case 'lang':
        // Open the appearance pane and put the language choice in front of the reader; sending
        // '/lang' to the model can never change the interface.
        openSettings('appearance');
        requestAnimationFrame(() => {
          const first = document.querySelector('#langSegment button');
          if (first) first.focus();
        });
        return true;

      case 'permission':
      case 'yolo':
      case 'auto':
      case 'ask': {
        const mode = name === 'permission' ? (arg || state.permission) : name;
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
      case 'status':
      case 'usage':
      case 'stats':
      case 'cost':
        // The session's own numbers, from the panel the header already carries. The terminal
        // prints these from the same session record; asking the model would only produce a
        // description of figures it cannot see.
        if (openStatsPanel) { openStatsPanel(); return true; }
        return false;

      default:
        return false;             // leave it as a prompt for the agent
    }
  };
}
