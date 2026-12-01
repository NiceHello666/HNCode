# Command surface: TUI vs desktop

The CLI has 98 slash commands. A window is not a terminal: some of them are terminal affordances
that should never be offered, some already have a GUI control, some are plain prompts that work
as typed text, and a few are missing controls worth building. This table is the decision record so
that adding a command does not mean re-deciding all of it.

The filter lives in `src/commands.js` as `TUI_ONLY_COMMANDS` / `commandsForSurface('gui')`. A
command absent from that set is offered as text: the user types `/name` and it is sent as the
prompt, which is how the CLI receives commands in `-p` mode too.

## Never in a window

| Command | Why |
|---|---|
| `vim` | Opens `$EDITOR`, a terminal editor. A window has its own textarea. |
| `theme` | Handled by the settings pane and the system theme. |
| `keybindings` | A terminal keymap; the window has its own shortcuts. |
| `reduced-motion`, `shimmer-edge`, `statusline`, `raw`, `output-style` | Terminal display settings. The desktop has its own CSS and animation policy. |
| `web` | The web UI was removed from hncode; this GUI replaced it. |
| `exit` | Closing the window is the close button. |

Also deliberately absent from the GUI's SETTINGS (not from the command list): `swarm`, `plan`,
`focus`, `ptc`, `permission` as a saved preference. These are SESSION switches. `/swarm` no longer
writes `swarm_mode` to config.toml, and `settings-schema.js` no longer lists it.

## Already has a GUI control

| Command | Control |
|---|---|
| `model`, `effort` | The cascading model menu, with a submenu for thinking levels. |
| `provider` | The providers pane: add, rename, edit URL and key, delete via hncode's own writer. |
| `permission`, `yolo`, `auto`, `ask` | The permission picker in the composer strip. |
| `lang`, `theme` | Settings / appearance. |
| `sessions`, `all-sessions`, `new` | The rail and the new-session pane. |
| `update`, `auto-update` | The update notice and the `auto_update` setting. |
| `/` commands | The command palette. |
| plain text with `!` | The shell escape, rendered as a tool card. |

## Works as typed text — no control needed

`btw`, `recap`, `goal`, `init`, `compact`, `trim`, `auto-trim`, `undo`, `fork`, `title`,
`auto-title`, `subagent-model`, `secondary-model`, `cache`, `teleport`, `export-md`,
`import-session`, `set-system-prompt`, `personal`, `calm-mode`, `memory-profile`, `status`,
`usage`, `stats`, `cost`, `context`, `doctor`, `mcp`, `mcp-config`, `plugins`, `skills`,
`import-skill`, `hooks`, `schedule`, `add-dir`, `move`, `permissions`, `external`, `reload`,
`reload-config`, `sampling`, `set`, `websearch-api`, `version`, and the git wrappers
(`git`, `commit`, `branch`, `worktree`, `pr`, `add`, `diff`, `review`, `log`, `push`, `stash`,
`rebase`).

These all either ask the agent to do something (so the prompt IS the interface) or print
information that belongs in the transcript, where a separate panel would duplicate it.

## Controls built from CLI capabilities

| Command | What it needs | Status |
|---|---|---|
| `context` | The ring gauge plus a breakdown panel; the CLI now attaches the same breakdown the TUI's /context prints to its context event. | Built. |
| `files`, `search` | `@` mention with a file list. | Built. |
| `copy` | Copy on each bubble and a session-end action. | Built. |
| `steer`, `queue` | Queue on Enter during a turn; a button on the queued line steers it now. | Built. |
| `AskUserQuestion` | A structured dialog. | Built; protocol verified at CLI level. |
| `settings`, `set`, `set-system-prompt`, `personal` | Nine grouped setting classes, prompt presets, personal files. | Built. |
| `provider`, `doctor` | Provider editor with presets and protocol; environment diagnostics. | Built. |
| `permissions` | Structured allow/ask/deny rule editor. | Built. |
| `websearch-api` | Multi-line WebSearch keys. | Built. |
| session export | Select messages, render to canvas, save PNG. | Built, desktop-only. |
| `provider` add | models.dev catalog path, wire format detected, models discovered from /v1/models, remove, refresh. | Built. |
| `model` | Cascading picker; a typed id not in the list is accepted. | Built. |
| `cost`, `usage` | Cost priced by the CLI (USD/CNY), usage split input/output/cache/reasoning and request count. | Built. |
| `fork` | Rail context menu; the CLI's forkOf does the copy. | Built. |
| `export-md` | Same selection as the screenshot, written as Markdown. | Built. |
| `hooks`, `schedule` | Read through the CLI's describers. Read-only: arrays have no CLI writer. | Built, read-only. |
| `memory` | MEMORY.md global and per-project, alongside the personal notes. | Built. |
| `theme` | All eleven terminal palettes, generated from colors.js. | Built. |
| `status`, `stats` | Numbers panel from the header. | Built. |
| `new`, `rename`, `title` | Rail button and header control. | Built. |
| `reload-config` | Renderer reload; the CLI re-reads config. | Built. |
| `help` | Full command list, native vs model-handled marked. | Built. |
| stdin mode, Ctrl+G, Ctrl+B | Ctrl+G points the composer at a running Bash command (a toggle); Ctrl+B backgrounds it. | Built. |
| `compact` | Not possible: the summarising round lives in the terminal's closure. The command says so instead of asking the model. | Documented. |
| prompt history | Arrow keys recall earlier prompts per session. | Built. |
| reasoning stream | Collapsible strip above the reply. | Built. |

## Audited and deliberately NOT built

| Command / tool | Reason |
|---|---|
| `tasks` | Background tasks are started BY THE MODEL through Bash's `run_in_background`, not by the person. Their output already lands in the transcript as a tool card. A separate panel would duplicate it. |
| `agents`, `team` | These belong to the agent runtime; their messages already surface in the transcript. A roster panel is a possible future desktop extra, but only if it calls existing CLI commands. |
| `checkpoints` | `/undo` covers the common case. A per-file restore panel would need a CLI command that does not exist yet. |
| `replay`, `recap`, `btw` | Pure prompts. The typed command IS the interface; a wizard would add nothing. |
| `retry` | Does not exist in the CLI and the CLI could have it — forbidden by AGENTS.md. |
| save-as-image | Allowed and built: a terminal cannot capture the transcript as a PNG. |
| paste image | Same contract as `@`: the GUI saves the image and inserts its path, which is what the TUI does. |

## Turn events surfaced in the desktop

The CLI emits more than text. The GUI consumes: context (ring + breakdown), todos, usage,
compacting, compacted, results_trimmed, truncation_recovery, approval-request,
question-request, result (including its error), and the full tool lifecycle.
step_start and done carry no new information for a window. tool_stdin_waiting is deliberately
not shown: TaskInput is called BY THE MODEL, which writes to the task stdin itself. It is not
a question addressed to the person, so a GUI input box would be answered by the wrong party.

## Known behaviour differences (deliberate)

- Yolo mode in the GUI still asks before every tool. The TUI auto-approves routine edits and
  commands inside the workspace. Being stricter is safe; pretending to match without the TUI's
  full rule engine would not be. Auto mode does match — nothing asks.
- Session approvals are NOT remembered in the GUI: an approved tool is asked about again on
  its next call. The TUI skips repeat approvals via isApprovedForSession. Adding this to the
  desktop requires sharing the TUI rule engine, not a local cache — a naive cache would
  wrongly reuse an approval for a destructive command.
- Steering takes effect on the next model request, as in the TUI. A reply that never calls a tool
  has no such request, so a steer typed mid-answer will appear to do nothing until the turn ends.

## Native controls added after the first audit

- TodoList events now drive a plan panel off the session status line.
- status/usage numbers are shown in the same panel, including the session id and token totals.
- reload-config works in place instead of requiring a full restart.
- the model list is grouped by provider.
- approval prompts name the action, not just the tool.

## Known gap: add-dir

The TUI can add extra directories to a session with /add-dir. The desktop has a single
workspace and the global tool_allow_external_paths switch instead. Adding per-session
directories would mean changing the session model, the CLI argv, and the @ file search;
it is not a presentation difference, so it stays a documented gap rather than a button.

## Media attachments

ReadMediaFile returns `{ text, media: [{ type, mimeType, data }] }`. The agent emits the media
array on `tool_result`; -p forwards it; the desktop renders image/audio/video in the tool card.
Pasted or dropped images are saved with `media:save` and their path inserted into the composer,
the same path the TUI would use. History files keep only the receipt text, so attachments show in
the turn that produced them, in both front ends.

## Configuration and path parity

The desktop reads config.toml and sessions from the same places as the CLI: HNCODE_CONFIG,
then HNCODE_HOME, then ~/.hncode. The @ file list uses the TUI's own collector, moved into
src/files.js, so the two front ends rank and filter the same paths for the same query.

Tool arguments, media attachments, edit diffs and status-event fields are all forwarded over
stream-json; the desktop renders them rather than dropping them as terminal-only details.

## Known gap: auto-title

The TUI names a new session from the first exchange with a small model request. The -p path
the desktop drives has no such request, so a new session is titled with the first 60
characters of the prompt. The title is still editable from the header. Sharing the TUI
naming helper would mean a second model call inside headless mode, which is a CLI change,
not a desktop presentation change.

## Prompt preset research

The Prompt pane offers hncode default / Minimal / Strict. The preset shapes follow the four
pillars of a coding-agent system prompt found in current references: identity and method,
tool-use protocol, constraint boundaries, and state/memory. Common failures avoided are
over-constraint, vague error handling, and no state awareness. DeepSeek-specific guidance
converges on the same point: address the model as a senior engineer with precise rules,
not a junior assistant with generic encouragement.

Sources: azmx.ai/blog/optimizing-system-prompts-for-coding-agents, deepseekhelp.org/deepseek-coding-prompts-2026.
