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

## Still missing — worth building

| Command | What it needs | Status |
|---|---|---|
| `context` | The ring gauge plus a breakdown of what fills the window. | Ring wired; breakdown not built. |
| `files`, `search` | `@` mention with a file picker and a recent-files list. | Not built. |
| `copy` | A copy button on each assistant bubble. | Not built (only fenced code blocks have one). |
| `tasks` | A task panel with output and input. | Not built; `!` results land in the transcript. |
| `team`, `agents` | A roster/message panel. | Not built. |
| `checkpoints` | A per-file restore panel. | Not built. |
| `compact`, `undo` | Buttons in the session header, next to the title. | Not built; typed commands work. |
| `steer`, `queue` | Steer is its own gesture; queue is Enter during a turn. | GUI queue and IPC wired; steer gesture not exposed. |
| `AskUserQuestion` | A structured dialog. | Built; protocol verified end-to-end at CLI level. |
