// Prewalk: plan on the main model, then hand the implementation phase to a cheaper one.
//
// WHY THIS IS A SEPARATE MODULE
// -----------------------------
// The RESOLVER — which model to switch to, whether the target is a real configured model, and when a
// turn is "in implementation" — is pure logic that a test can call without starting a TUI. The TUI
// only owns the moment of the switch.
//
// WHAT "IMPLEMENTATION" MEANS HERE
// --------------------------------
// The planning model does the investigation and reads; the handoff happens at the first WRITE-side
// tool call of the turn, because that is the point where the cheap model's editing is all that is
// left — and switching a moment earlier would hand the cheap model the investigation too.
//
// ONE-SHOT PER ARM. `used` is set once the switch has happened for an armed prewalk, so the planning
// model is not put back on every turn — `/prewalk restart` re-arms it.

/** Tool names that mark implementation: the model is about to change code or run commands. */
export const IMPLEMENT_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit', 'Bash']);

/**
 * The model a prewalk should hand off to, or '' when there is none configured.
 *
 * @param {{prewalk?: boolean, prewalkInto?: string, secondaryModel?: string,
 *          raw?: {models?: object}}} cfg
 * @returns {string} a model key in cfg.raw.models, or '' to keep the current model
 */
export function prewalkTarget(cfg) {
  if (!cfg) return '';
  const models = (cfg.raw && cfg.raw.models) || {};
  const want = String(cfg.prewalkInto || cfg.secondaryModel || '').trim();
  if (!want || !models[want]) return '';
  return want;
}

/** Whether an armed prewalk can still hand off. */
export function prewalkArmed(state, cfg) {
  return !!(state && state.prewalk && !state.prewalkUsed && prewalkTarget(cfg));
}

/** Tool start event says the turn has reached implementation. */
export function isImplementationTool(name) {
  return IMPLEMENT_TOOLS.has(String(name || ''));
}
