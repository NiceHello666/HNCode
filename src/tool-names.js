// The tool NAME table, and nothing else.
//
// `toolNames()` used to answer from `tools/index.js`, which imports all 26 tool implementations to
// read their `spec.name`: 166 ms of every launch, measured, for a list the context breakdown only
// counts. The names are stable: a tool's registry entry and this table are kept in step by test: 
// so the count costs nothing, and the IMPLEMENTATIONS still load exactly where they always did:
// `tools/index.js` for anything that executes, `tools/goal.js` for the goal store.
//
// A NEW TOOL IS ADDED IN TWO PLACES. tools/index.js builds the real registry from the module specs;
// this table is what startup reads. `test/tool-names.test.mjs` asserts the two agree, so a tool
// added to one and not the other fails loudly rather than silently vanishing from /context.

export const TOOL_NAMES = [
  'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'TodoList',
  'FetchURL', 'WebSearch', 'ReadMediaFile', 'GenerateImage', 'FileLines',
  'Git', 'AskUserQuestion', 'Agent', 'AgentSwarm',
  'TaskList', 'TaskOutput', 'TaskStop', 'TaskWait', 'TaskInput',
  'AgentList', 'AgentMessage', 'AgentInterrupt', 'AgentClose',
  'NotebookEdit', 'Diagnostics', 'LSP', 'Memory', 'FileHistory', 'Goal', 'Autoresearch',
  'ActivateSkill', 'ListSkill', 'PTC',
  // The team set, exported by tools/team.js as TEAM_TOOL_SPECS.
  'TeamCreate', 'TeamDelete', 'SendMessage', 'TeamTaskCreate', 'TeamTaskUpdate',
  'TeamTaskList', 'ListTeammates',
];

/** The names, as tools/index.js' `toolNames()` would produce them. */
export function toolNames() {
  return [...TOOL_NAMES];
}
