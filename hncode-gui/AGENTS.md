# HNCode GUI — working rules

## Release policy

**NEVER publish.** Do not run `npm publish`, do not push to any remote, do not create a GitHub
release, and do not upload an installer anywhere. All work is committed locally only. The user
has explicitly said publishing requires their say-so; assume they have not given it.

`hncode-desktop` is a separate package published under its own name `hncode-desktop` when the
user eventually asks. It is NOT `@hncode/hncode-gui` and NOT under the `@hncode/` scope.

## Versioning

The GUI carries the SAME version as the hncode CLI it drives (`package.json` in the repo root).
Run `npm run sync-version` before building. Never hand-set a different number.

## Verification

The user's display may be off for hours at a time. Do NOT rely on screenshots, on launching the
GUI, or on reading the screen. Do not repeatedly kill and relaunch Electron — that costs time and
tells you nothing when there is no screen.

Work from source: read the code, use `node --check`, and write small headless Node scripts that
exercise the CLI through the exact argv the GUI builds. A CDP/DOM probe that calls the renderer's
own functions directly is NOT evidence that a real click works: the user caught that mistake.
Actual mouse/keyboard behaviour is for the user to test when they are awake; say plainly what was
and was not verified.

## The GUI is not a terminal

Migrate the *meaning* of a TUI command into a desktop control, not its terminal idiom. A window
has no editor to open, no keymap file, no shimmer; those commands stay TUI-only. A table in
`hncode-gui/COMMANDS.md` records the decision for all 98 commands — read it before adding a
control so the same command is not re-decided.

Never duplicate logic the CLI already has. Read `src/config.js`, `src/markdown.js`, and
`src/tools/` before writing anything similar: `addProvider`/`removeProvider`, the Markdown
subset, and the tool contracts all exist and must be reused (or mirrored faithfully in the DOM).

## Direction

Keep auditing hncode's commands, tools and callbacks against the GUI; add what belongs in a
window, leave out what does not, and improve the experience. Small verified steps, only local
commits. `AGENTS.md` itself must stay true — update it when a rule changes.

## Design references — read before adding controls

When deciding how a feature should LOOK in the GUI, consult one of these before inventing:

- the local DSH checkout at `D:/dsh` (cloned from `deepseek-ai/deepseek-harness`), especially
  `packages/client/ui-model-selection/src/client/ModelSelect.tsx` for menus and
  `apps/desktop/src/client/` for desktop patterns;
- Claude Code's desktop UI, via WebSearch when a pattern is not in DSH.

The pattern to take from both: a conversation's END carries a row of quiet action icons — copy,
undo, compact, fork — shown as icons only until hovered, when the tooltip says what each does.
Put that row after the last assistant reply, not a button on every bubble. A per-message copy
control is fine too, but the session-level actions belong at the end. A save-as-image action may
also live there: a terminal cannot do that one, so it is a legitimate desktop-only extra.

`COMMANDS.md` records the TUI/GUI decision for all 98 commands — read it first.

## The only two ways a GUI feature is allowed

Either BOTH front ends get it, or it is something a terminal genuinely cannot do.

1. **Both** — an existing CLI capability with a native control (`/model`, `context`,
   `AskUserQuestion`), or a prompt/command sent to the agent. If the TUI could have it but does
   not, add it to hncode FIRST, then wire the GUI.
2. **GUI-only, because a terminal cannot** — saving the conversation as an image, a native folder
   picker, rendering Markdown as DOM.

There is no third case. "Retry last turn" is forbidden: the CLI could have it but does not, so a
GUI-only button would leave the two front ends out of sync. "Share as image" is allowed: there is
no terminal equivalent possible.

When in doubt, ask whether the same operation could be added to the TUI tomorrow. If yes, add it
to hncode FIRST. This is the whole reason the GUI is a front end rather than a separate product.

## Editing these files

Most files in this repository are checked out with CRLF line endings. A Node script that does
`text.replace('a\nb', ...)` against them silently does nothing, and if the script only prints
"done" without re-reading the file, a broken or missing feature ships. After ANY scripted edit:

1. Re-read from disk into a NEW variable and assert against the exact string that was written.
   Asserting against the pre-edit variable proves nothing, and asserting a different string
   than the one written also proves nothing — both have shipped broken features here.
2. Run `node --check` on every touched JS file.
3. Run `node --test hncode-gui/test/features.test.mjs` — that suite names the features that were
   lost to earlier stale edits and missing bridges.

Prefer reading lines and splicing by a verified line number over whole-text replacement.

## Menu depth

The user once asked for a provider submenu on hover inside the model list. The desktop's answer
is a GROUPED list with a quiet provider heading above each set of models, not a third popover:
all choices stay visible, a pointer does not have to thread through nested panels, and the same
information is available in one glance. DSH groups its model list by provider for the same reason.
Do not reintroduce deep hover-only menus here.

## Background tasks and turn boundaries

Only genuinely long-lived commands belong in the background: a running GUI (`npm start`) and a
timer that waits until a fixed wall-clock time. Ordinary commands — tests, git, file edits,
one-shot checks — run in the foreground. A background timer's completion notification is the
turn boundary; do not poll the clock every round just to decide whether to stop.

When the user names a clock time and asks for a wait, one line is enough:

```powershell
while ((Get-Date -Format 'HHmm') -lt '1820') { Start-Sleep -Seconds 60 }; Get-Date -Format 'HH:mm:ss'
```

Do not add descriptions, comments or extra stages to that timer.

## GUI presentation

A tool card shows what the tool DID, not the CLI's receipt text. Write shows the content written,
Read shows what was read, Edit shows the diff, Bash drops the trailing `[exit code: N]`.
User messages use a near-white blue-tinted bubble, not a saturated blue. Session-end action
buttons are left-aligned icon buttons whose labels appear only on hover. Popovers flip below the
anchor when there is not enough room above, and cap their height to the viewport.

## Never re-implement these

Every one of these lives in the CLI and is reached through an IPC handler. A second copy in
the renderer drifts, and the drift is invisible until a user notices something is coloured or
counted differently in the window than in the terminal.

| What | Lives in | Reached by |
| --- | --- | --- |
| Tool failure (which results are failures) | src/tool-status.js | ailed on the tool_result event |
| Syntax highlighting and its palette | src/highlight.js | highlight:lines, highlight:lang |
| Edit diff rows (the LCS and the line numbers) | src/diff.js | diff:rows |
| Prompt presets (families x tasks) | src/prompt-presets.js | prompts:list |
| Permission rules (allow/ask/deny) | src/permissions.js | permissions:read, permissions:write |
| Session approval memory | src/session-approvals.js | pprovals:check, pprovals:remember |
| Personal preference files | src/config.js | personal:read, personal:write |
| Workspace file list for @ mentions | src/files.js | iles:mention |
| Settings schema and coercion | src/settings-schema.js | settings:read, settings:save |
| Provider catalog and wire-format detection | src/config.js (fetchCatalog) | providers:catalog |
| Model discovery from /v1/models | src/config.js (fetchModels) | providers:discover |
| Session fork (lineage, per-message copies) | src/fork.js | sessions:fork |
| Cost arithmetic (cache rates) | src/config.js (usageCost, modelCost) | usage:cost |

A language profile cannot cross IPC: pass a PATH or a fence label, never a resolved object.

## The edit-loop lesson

Editing a large file with the Edit tool repeatedly can DUPLICATE the neighbouring line: each
edit re-reads stale line numbers, and the repair restates a line that is already there. The
damage compounds silently. Three guards exist:

  * test/host-surface.test.mjs proves the dispatch host answers every name dispatch asks for;
  * test/style-integrity.test.mjs proves the stylesheet still parses (variables, braces,
    animation names);
  * a line-level dedupe pass over any file the edit loop touched, before committing.

And the working rule: Read the region immediately before every Edit, and after a failed
match prefer a small script over a third guess.
