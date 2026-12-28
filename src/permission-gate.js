// The one place that decides whether a tool call runs without asking.
//
// WHY THIS IS A MODULE AND NOT A CLOSURE
// --------------------------------------
// The terminal answered this question inline, inside its approval callback, and the headless run
// answered it with a single `if (cfg.auto) return true`: a key nothing ever set. So every window
// that passed `--auto` still received an approval request for each tool call, and the mode the user
// had chosen in the UI had no effect on the run at all.
//
// Two front ends asking the same question need the same answer, and the terminal's version is the
// complete one: standing rules, session grants, plugin-declared auto-approval, the safe-tool list,
// read-only shell commands, and the three modes. This module holds it once.
//
// WHAT IT DOES NOT DO: it never draws anything and never asks. It returns a verdict, and each front
// end decides how to put the question to the person. That split is what lets the window show a card
// in the composer where the terminal shows a prompt on its status row.
import { decideFromRules } from './permissions.js';
import { isApprovedForSession } from './session-approvals.js';
import { isDestructiveCommand, isReadOnlyCommand } from './shell-safety.js';
import { pluginTools } from './plugin.js';

// Tools whose only effects are reads or the session's own bookkeeping. A permission prompt for one
// of these is a prompt the user has no decision to make about.
//
// AskUserQuestion is on the list because ASKING is not a side effect; gating it would mean answering
// two prompts to ask one question. (In auto mode the tool refuses itself before any UI.)
const SAFE_TOOLS = [
  'Read', 'Grep', 'Glob', 'FetchURL', 'WebSearch', 'TaskOutput', 'TaskList', 'TaskStop', 'TaskWait',
  'TodoList', 'Goal', 'ActivateSkill', 'ListSkill', 'PTC', 'FileLines', 'AgentList', 'AgentMessage',
  'AgentInterrupt', 'AgentClose', 'TaskInput', 'SendMessage', 'TeamTaskCreate', 'TeamTaskUpdate',
  'TeamTaskList', 'ListTeammates', 'Memory', 'AskUserQuestion',
];

/**
 * The verdict for one tool call: `'allow'`, `'deny'` or `'ask'`.
 *
 * @param {object} o
 * @param {string} o.mode - `ask`, `yolo` or `auto`.
 * @param {string} o.toolName - the tool the model asked for.
 * @param {object} o.args - that call's arguments.
 * @param {object} [o.rules] - `cfg.permissions`, the standing rules.
 * @param {string[]} [o.sessionApprovals] - grants given with Ctrl+A for this session.
 * @returns {'allow'|'deny'|'ask'}
 */
export function decideApproval({ mode, toolName, args, rules, sessionApprovals }) {
  const cur = mode === 'auto' || mode === 'yolo' ? mode : 'ask';
  const cmd = String((args && (args.command || args.cmd)) || '');

  // STANDING RULES COME FIRST, before every mode rule, so a `deny` cannot be escaped by switching to
  // Auto, an explicit `ask` still prompts in a mode that auto-approves, and an `allow` spares the
  // user the same prompt on every turn.
  const rule = decideFromRules(rules, toolName, args);
  if (rule === 'deny') return 'deny';

  // A destructive shell command is never auto-approved, not even by an `allow` rule: a rule is
  // written for the command the user had in mind, and one line can carry a second command the rule
  // never described.
  const destructive = toolName === 'Bash' && isDestructiveCommand(cmd);
  if (rule === 'allow' && !destructive) return 'allow';

  // AUTO ANSWERS HERE, and it answers everything. The mode means "nothing asks": the user has
  // already said they do not want to be interrupted for this session, so nothing below may send
  // them a prompt: not a destructive-looking command, not a heuristic that misfired. A mode that
  // claims to ask nothing and then asks anyway teaches the user to hold down Enter, which destroys
  // the value of every prompt that follows.
  //
  // `deny` above still wins, and an explicit `ask` rule skips this: both are decisions the user
  // wrote down deliberately, and they outrank a mode chosen in a menu.
  if (rule !== 'ask' && cur === 'auto') return 'allow';

  // Session grants come AFTER the configured rules and BEFORE the mode shortcuts: after, so a `deny`
  // or an explicit `ask` rule still wins; before, so a grant covers the modes that would ask again.
  if (rule !== 'ask' && isApprovedForSession(sessionApprovals, toolName, args, destructive)) return 'allow';

  // A PLUGIN'S TOOL ANSWERS FOR ITSELF. A plugin's tools cannot be added to the list below from
  // outside, so without this every one of them asked whatever it did. A spec declaring
  // `autoApprove: true` says so itself, which is the only place that knows whether it touches
  // anything.
  //
  // LOOKED UP IN `pluginTools`, NOT `getTool`: the registry import pulled all 26 tool
  // implementations into every process that loads this gate (134 ms cold). A plugin's spec is the
  // only place `autoApprove` can be set, so the plugin list is the only place to look.
  if (rule !== 'ask') {
    const own = pluginTools.find((t) => t && t.name === toolName);
    if (own && own.autoApprove === true) return 'allow';
  }
  if (rule !== 'ask' && SAFE_TOOLS.includes(toolName)) return 'allow';

  // A read-only SHELL COMMAND is as safe as a read-only tool, so it runs without a prompt in Ask
  // mode too: there is no decision to make about `git log`.
  if (cur === 'ask' && rule !== 'ask' && toolName === 'Bash') {
    if (isReadOnlyCommand(cmd) && !destructive) return 'allow';
  }

  // YOLO: routine work runs, and files are not a reason to ask. A user in yolo has said they do not
  // want to confirm edits, and a path is still just a path. What still asks is DESTRUCTION: a
  // command that deletes, rewrites history or kills a process: because that is the one class of
  // action nobody means to authorise wholesale.
  if (cur === 'yolo' && rule !== 'ask') {
    if (toolName === 'Bash') { if (!destructive) return 'allow'; }
    else return 'allow';
  }

  return 'ask';
}

export default { decideApproval };
