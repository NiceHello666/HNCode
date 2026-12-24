// Autolearn: after a substantive turn, prompt the model to save what it learned.
//
// WHY THIS EXISTS
// ---------------
// A session's lessons — a build command that works, a project convention, a debugging recipe
// proven twice — usually do nothing for the next session unless someone writes them down. This
// mode watches turn ends and, when a turn did real work, runs one hidden capture turn: the model
// may write a skill file, add a Memory note, or do nothing.
//
// THE CAPTURE TURN IS NOT A USER MESSAGE. Its prompt rides as a system message, which the
// transcript strips on save — so /undo never counts it and the next session never sees it as
// something the person typed.
//
// SETTINGS (config.toml): `autolearn` arms the mode, `autolearn_auto_continue` enables the hidden
// capture turn (off means only the standing guidance in the system prompt), `autolearn_min_tool_calls`
// is the threshold of tool calls a turn must make to count as substantive.

import { skillsDir } from './skills.js';

/** The prompt injected for the hidden capture turn. Not a user reply. */
export const AUTOLEARN_NUDGE = [
  'Automated capture turn — not a user reply; the user has not responded to your previous turn. Do not treat',
  'this prompt as their answer, approval to continue, or acceptance of any pending action; only the user can do so.',
  '',
  'If your previous turn produced reusable output, capture it now only if it will genuinely help next time:',
  '- a repeatable procedure (setup sequence, debugging recipe, project workflow) → a skill file, written with',
  '  the Write tool to the skills directory named below;',
  '- a durable fact, convention, or gotcha → the Memory tool with action "add".',
  'If nothing is worth keeping, do nothing.',
  '',
  'Then stop. Do not run other tools, resume prior work, answer pending questions, or produce a continuation',
  'reply. Yield; wait for the user\'s next prompt.',
].join('\n');

/**
 * The standing guidance appended to the system prompt while the mode is armed.
 *
 * Keyed on the skills directory path, because that is where a skill written in the capture turn
 * lands and where the next session will list it from.
 */
export function autolearnGuidance(skillsPath = skillsDir()) {
  return [
    '## Auto-Learn',
    '',
    'After a substantive turn the harness may run one hidden capture turn. Use it sparingly:',
    `- A repeatable procedure → write a skill file to ${skillsPath}/<name>.md with the Write tool.`,
    '  Its frontmatter carries `name` and `description`; the body is the instructions.',
    '- A durable fact, convention, or gotcha → Memory tool, action "add".',
    '- Never rewrite the user\'s own preferences; skills and memory are the agent\'s own library.',
  ].join('\n');
}

/**
 * Whether a just-finished turn earns a capture turn.
 *
 * Only a turn that ran real tool work counts. Aborted, failed, plan-mode and loop-driven turns
 * (goal, autoresearch) do not: the user interrupted, or the loop owns what happens next.
 */
export function shouldCapture({
  enabled = false,
  autoContinue = false,
  toolCalls = 0,
  minToolCalls = 5,
  turnFailed = false,
  interrupted = false,
  planMode = false,
  goalActive = false,
  autoresearchActive = false,
} = {}) {
  if (!enabled || !autoContinue) return false;
  if (turnFailed || interrupted) return false;
  if (planMode || goalActive || autoresearchActive) return false;
  return Number(toolCalls) >= Math.max(1, Number(minToolCalls) || 5);
}
