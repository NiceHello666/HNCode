import fs from 'node:fs';
const f = 'hncode-gui/COMMANDS.md';
let s = fs.readFileSync(f, 'utf8');

s += `
## Audited and deliberately NOT built

| Command / tool | Reason |
|---|---|
| `tasks` | Background tasks are started BY THE MODEL through Bash's \`run_in_background\`, not by the person. Their output already lands in the transcript as a tool card. A separate panel would duplicate it. |
| `agents`, `team` | These belong to the agent runtime; the tool cards and the members' own messages already surface in the transcript. A roster panel is a possible future desktop extra, but only if it calls existing CLI commands. |
| `checkpoints` | \`/undo\` covers the common case. A per-file restore panel needs a CLI command that does not exist yet. |
| `replay`, `recap`, `btw` | Pure prompts. The typed command IS the interface; a wizard would add nothing. |
| `retry` | Does not exist in the CLI and the CLI could have it — forbidden by AGENTS.md. |
| save-as-image | Allowed and built: a terminal cannot capture the transcript as a PNG. |
| `@` mention | Presentation of the CLI's own ReadMediaFile / file-path contract; built. |
| paste image | Same contract: the GUI saves the image and inserts its path, which is what the TUI does. |
`;
fs.writeFileSync(f, s, 'utf8');
console.log('audit decisions recorded');
