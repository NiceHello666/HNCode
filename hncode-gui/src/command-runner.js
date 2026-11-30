// Dispatch the slash commands the desktop can perform itself.
//
// The terminal's -p path does not run slash commands: it sends the text to the model. A GUI
// command palette that merely inserts `/name ` into the composer therefore silently does nothing
// for the commands that change LOCAL state (model, effort, permission, language, theme) — they
// have GUI controls, and those controls are the real implementation.
//
// Everything else stays typed: the model understands a request to compact or recap, and those
// commands belong to the agent, not to a button in a window.

export function createCommandRunner({ $, state, openSettings, renderPermission,
  closeModelPopover, openSub }) {
  return async function run(name, arg) {
    switch (name) {
      case 'model':
      case 'effort':
        closeModelPopover();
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
        await openSettings('appearance');
        return true;
      case 'theme':
        openSettings('appearance');
        return true;
      case 'permission':
      case 'yolo':
      case 'auto':
      case 'ask': {
        const mode = name === 'permission' ? (arg || state.permission) : name;
        if (!['ask', 'yolo', 'auto'].includes(mode)) return false;
        state.permission = mode;
        localStorage.setItem('hncode.permission', mode);
        if (state.currentId && !String(state.currentId).startsWith('new-')) {
          window.hncode.sessions.setMode(state.currentId, mode);
        }
        renderPermission();
        return true;
      }
      case 'context':
      case 'usage':
      case 'stats':
      case 'cost':
        // Their data now arrives on the context event; the ring opens the panel. A typed
        // /context still reaches the model, which can explain the numbers.
        return false;
      default:
        return false;             // leave it as a prompt for the agent
    }
  };
}
