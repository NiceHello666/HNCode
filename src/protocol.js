// The wire protocol between a front end and a running hncode session.
//
// WHY A PROTOCOL FILE
// -------------------
// The events used to be an informal set of shapes: the CLI wrote `{"type":"data","text":…}`
// to stdout and the window read them with a switch. Nothing said which fields each type
// carries, what a front end may send, or what the answer to a request looks like — so a new
// event meant guessing, and a wrong guess was a field that was silently `undefined` on the
// other side.
//
// This file is the ONE place that says it. Every event has a name and a fixed field list; every
// request has a name and an answer shape. Both ends read this, so a field cannot be added on
// one side and forgotten on the other.
//
// THE ENVELOPE
// ------------
// Everything on the wire is one JSON object per line (NDJSON). A line is a complete message, so
// a reader never has to guess where a message ends, and a writer never has to frame one.
//
//   SERVER -> CLIENT
//     { "type": "event", "event": { … } }     a thing happened
//     { "type": "reply", "id": "…", "ok": true, "result": … }
//     { "type": "hello", "session": { … } }   the first line, once
//
//   CLIENT -> SERVER
//     { "id": "…", "op": "submit", "text": "…" }
//     { "id": "…", "op": "interrupt" }
//
// Every request carries an `id`, and the reply carries the same one: a front end that sends
// three things at once can tell which answer belongs to which.
//
// WHY ONE DIRECTION OF TRUTH
// --------------------------
// The session is the only authority. The front end holds a COPY of what it has seen, and the
// server pushes the authoritative state whenever it changes. The front end never merges its own
// idea of the conversation with the server's: that is how two views of one conversation drift
// apart and start disagreeing about what was said.

// The events the session publishes. Each entry says what the event means and which fields it
// carries; a field that is not listed does not exist.
export const EVENTS = {
  // A chunk of the reply's text.
  data: { fields: ['text'] },
  // A chunk of the model's reasoning.
  think: { fields: ['text'] },
  // The reasoning finished for this step.
  thinking_done: { fields: [] },
  // A tool call started; `id` identifies it for everything that follows.
  tool_start: { fields: ['id', 'name'] },
  // The tool's arguments, arriving in pieces.
  tool_args: { fields: ['id', 'chunk'] },
  // The tool's arguments, complete.
  tool_use: { fields: ['id', 'name', 'args'] },
  // A piece of the tool's output.
  tool_output: { fields: ['id', 'chunk'] },
  // The tool finished. `failed` is true when it did not succeed. `tasks` is a snapshot of the
  // background-task store at this moment — the window has no other channel for it, and the
  // `@task:` mention list needs one to offer anything.
  tool_result: { fields: ['id', 'name', 'output', 'failed', 'diff', 'editDiff', 'content', 'text', 'tasks'] },
  // The tool wants the person to type something.
  tool_stdin_waiting: { fields: ['id', 'waiting'] },
  // A round of the agent's loop began.
  step_start: { fields: ['step', 'round'] },
  // The context window's current state.
  context: { fields: ['tokens', 'max', 'breakdown'] },
  // Token and cost accounting.
  usage: { fields: ['usage', 'total'] },
  // The plan the agent is working through.
  todos: { fields: ['todos'] },
  // The turn's prose is complete.
  done: { fields: [] },
  // The turn was stopped by the person.
  stopped: { fields: [] },
  // The turn ended because the provider aborted it.
  aborted: { fields: [] },
  // Something went wrong. `error` says what.
  error: { fields: ['error'] },
  // A line was steered into the running turn.
  steer: { fields: ['text'] },
  // The history was compacted.
  compacting: { fields: ['before', 'keep', 'dropped'] },
  // The compaction was called off.
  compaction_cancelled: { fields: ['reason'] },
  // Old tool results were dropped to make room.
  results_trimmed: { fields: ['elided', 'elidedBytes'] },
  // The provider's response was truncated and the turn was retried.
  truncation_recovery: { fields: ['attempt'] },
  // The session's objective changed.
  goal: { fields: ['goal', 'owner', 'round'] },
  // The tool wants permission to run.
  // HYPHENATED, matching the window's own switch. The underscore spelling never matched, so a
  // tool waiting for permission was invisible and its turn hung.
  'approval-request': { fields: ['id', 'name', 'args'] },
  // The tool wants the person to answer a question.
  'question-request': { fields: ['id', 'questions'] },
  // The status sentence for the session's footer.
  status: { fields: ['status', 'field', 'value'] },
  // SOMEBODY SAID SOMETHING. A line of conversation between the people sharing this session, which is a different
  // thing from a message to the model: it is not part of the transcript the model reads, and it does not run a
  // turn. `id` identifies it for an edit, `at` is when it arrived, and `mentions` lists the readers it names.
  chat: { fields: ['id', 'from', 'text', 'at', 'mentions'] },
  // WHO IS IN THE ROOM. The names changed, so every window redraws its roster.
  people: { fields: ['people'] },
  // SOMETHING A COMMAND SAID. A slash command that runs on the server prints through this, the way a terminal
  // prints it into the transcript — so a command whose only output is a line of text is not silent in a window.
  notice: { fields: ['text', 'role', 'phase', 'before', 'after', 'summary'] },
  // A BLOCK OF TEXT A COMMAND WANTS READ. `/git`, `/log`, `/diff` and the rest draw into a panel in the terminal;
  // in a window the same lines arrive here, because a notice is a toast that disappears before a diff can be read.
  panel: { fields: ['title', 'lines'] },
  // A LIST A COMMAND WANTS CHOSEN FROM. The items are the same ones the terminal draws, labels and subtitles only:
  // a picker carries callbacks and half of them are closures over a terminal, so what crosses the wire is what a
  // reader can see. `id` is what the answer names.
  'picker-request': { fields: ['id', 'title', 'items', 'searchable', 'hint'] },
  // A MULTILINE BUFFER A COMMAND WANTS EDITED — an output style, a keybinding file. The window owns the editing
  // surface; the command owns what the text means.
  'editor-request': { fields: ['id', 'title', 'text', 'hint'] },
  // AN MCP ELICITATION, AS A FORM. The server asked the READER a question with a JSON schema; the
  // window draws text / boolean / enum fields from `schema` and answers with the values through the
  // `form_save` request. `message` is the server's own wording.
  'form-request': { fields: ['id', 'title', 'message', 'schema'] },
  // A STREAM RULE FIRED (TTSR): the partial reply is discarded and the step retries with the rule
  // notice in front of the model. `rule` names the rule file, `matched` the excerpt that fired it.
  ttsr: { fields: ['rule', 'matched', 'source'] },
};

// The requests a front end may make.
//
//   submit    — run a turn with this text
//   dispatch  — run a slash command
//   interrupt — stop the running turn
//   enqueue   — queue a line for after the current turn
//   set_mode  — change the permission mode
//   approve   — answer a permission request
//   answer    — answer a question request
//   ping      — keep the connection alive
export const REQUESTS = {
  // Which conversation this connection is watching. Answered with its current state, so a front
  // end that just connected does not start from an empty window.
  // `workspace` is the folder the caller wants a NEW conversation to work in. The catalogue strips
  // any field it does not name, so leaving it out here dropped the window's chosen folder before
  // the server ever saw it.
  open: { fields: ['sessionId', 'workspace', 'name'], result: 'object' },
  // A NAME ARRIVING AFTER THE CONNECTION. A window connects first and asks the reader what to call them once the
  // sheet is up, so the name is usually known after the `open` that made the connection.
  set_name: { fields: ['name'], result: 'boolean' },
  submit: { fields: ['text'], result: 'null' },
  dispatch: { fields: ['cmd', 'arg'], result: 'any' },
  interrupt: { fields: [], result: 'null' },
  enqueue: { fields: ['text'], result: 'boolean' },
  set_mode: { fields: ['mode'], result: 'string' },
  // A MODE FLAG — plan, focus, swarm, ptc — on the RECORD and on the live state.
  //
  // `set_mode` covers the permission mode only. These four change which tools the model is offered, they live on
  // the session record, and the window used to write them straight to the file: the server keeps its own copy of
  // that record, so the next turn overwrote the file with the value it remembered and the toggle undid itself.
  set_flag: { fields: ['flag', 'value'], result: 'object' },
  // THE OBJECTIVE, on the record and on the live state. `/goal` writes the file for a session at rest; a session
  // the server has OPEN keeps its own copy of that record, and a goal written only to the file vanishes from the
  // run the next time the turn saves. Same split as `set_mode` and `set_flag`.
  set_goal: { fields: ['goal', 'paused', 'owner'], result: 'object' },
  // The folder a conversation works in. The chip can change it mid-session, and every tool
  // resolves a path against it.
  set_workspace: { fields: ['workspace'], result: 'boolean' },
  // Re-read config.toml. The window owns the model picker, and every choice writes that file;
  // without this the server keeps the model it resolved at startup.
  reload_config: { fields: [], result: 'object' },
  approve: { fields: ['target', 'approved'], result: 'null' },
  answer: { fields: ['target', 'answers'], result: 'null' },
  ping: { fields: [], result: 'string' },
  // Moving a running foreground command out of the turn's way — the terminal's Ctrl+B.
  background: { fields: [], result: 'boolean' },
  // Collaboration. `share_start` opens a listener carrying this conversation and answers with what a peer needs
  // to join: the port and the token. A peer then reads `share_info`.
  //
  // `sessionId` SAYS WHICH CONVERSATION IS SHARED, because the server cannot guess. It holds several at once,
  // and a peer that connects to the wrong one sees a conversation nobody meant to share. The window knows which
  // one it is showing; it says so.
  share_start: { fields: ['port', 'token', 'sessionId'], result: 'object' },
  share_stop: { fields: [], result: 'boolean' },
  share_info: { fields: [], result: 'object' },
  // A line of conversation between the people sharing this session. Separate from `submit` on purpose: a
  // message to the model runs a turn, and a message to the room must not.
  chat: { fields: ['text', 'from'], result: 'object' },
  undo: { fields: ['count'], result: 'object' },
  // THE ANSWER TO A PICKER THE SERVER PUT UP. `target` names the request — the envelope's own `id` belongs to this
  // message, so reusing it answered the wrong one. `index` is which item was chosen, the position rather than the
  // label because two items can carry the same one, and `cancelled` says the reader dismissed it. A picker nobody
  // answers would otherwise leave the command waiting for a reader who has closed the window.
  pick: { fields: ['target', 'index', 'cancelled'], result: 'boolean' },
  // THE TEXT OUT OF AN EDITOR REQUEST. `text` is the whole buffer; `cancelled` means it was dismissed unsaved.
  editor_save: { fields: ['target', 'text', 'cancelled'], result: 'boolean' },
  // THE VALUES OUT OF AN MCP ELICITATION FORM. `values` is a plain object keyed by property name;
  // `cancelled` is the reader's own answer and reaches the server as `cancel`, not as empty fields.
  form_save: { fields: ['target', 'values', 'cancelled'], result: 'boolean' },
};

/**
 * Build a server-to-client message.
 *
 * `event` is checked against the catalogue: an event nobody declared is a mistake, and it is
 * worth saying so where it happened rather than letting the other end read a missing field.
 */
export function eventMessage(name, payload = {}) {
  const spec = EVENTS[name];
  if (!spec) throw new Error(`unknown event: ${name}`);
  const event = { type: name };
  for (const f of spec.fields) {
    if (payload[f] !== undefined) event[f] = payload[f];
  }
  return { type: 'event', event };
}

/**
 * Build a client-to-server message.
 *
 * The same check as the events: an unknown operation is rejected at the boundary, with a reason
 * the caller can show, rather than being ignored and leaving the caller waiting for an answer
 * that will never come.
 */
export function requestMessage(id, op, payload = {}) {
  const spec = REQUESTS[op];
  if (!spec) throw new Error(`unknown operation: ${op}`);
  const msg = { id: String(id || ''), op };
  for (const f of spec.fields) {
    if (payload[f] !== undefined) msg[f] = payload[f];
  }
  return msg;
}

/** Is this a well-formed request? Returns an error string, or '' when it is fine. */
export function validateRequest(msg) {
  if (!msg || typeof msg !== 'object') return 'not an object';
  if (typeof msg.op !== 'string') return 'no op';
  const spec = REQUESTS[msg.op];
  if (!spec) return `unknown operation: ${msg.op}`;
  if (msg.id === undefined || msg.id === null || msg.id === '') return 'no id';
  if (msg.op === 'submit' && !(typeof msg.text === 'string' && msg.text.trim())) {
    return 'submit needs a text';
  }
  if (msg.op === 'dispatch' && !(typeof msg.cmd === 'string' && msg.cmd.trim())) {
    return 'dispatch needs a command';
  }
  if (msg.op === 'enqueue' && !(typeof msg.text === 'string' && msg.text.trim())) {
    return 'enqueue needs a text';
  }
  if (msg.op === 'set_mode' && !['ask', 'yolo', 'auto'].includes(msg.mode)) {
    return `unknown mode: ${msg.mode}`;
  }
  // AN ANSWER NAMES THE REQUEST IT ANSWERS, in `target` — the envelope's own `id` belongs to this message, and
  // reading it as the picker's id would answer the wrong one.
  if ((msg.op === 'pick' || msg.op === 'editor_save')
    && !(typeof msg.target === 'string' && msg.target)) {
    return `${msg.op} needs a target`;
  }
  return '';
}
