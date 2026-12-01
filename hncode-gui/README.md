# hncode-desktop

The desktop front end for hncode. It is a real Electron window, not a terminal emulator: TUI
capabilities are re-presented as controls where a window can do better, and TUI-only terminal
affordances are left out. See `COMMANDS.md` for the decision on every command and `AGENTS.md` for
the rules that keep the two front ends in sync.

## Run

```bash
npm install
npm start
```

The desktop bundles the CLI as a dependency; without `npm install` it has no engine to drive.

## Test

```bash
npm test
```

From the repository root, the CLI suite is `node --test test/*.test.mjs`.

## Rules

- Do NOT publish or push. Work stays local until the user says otherwise.
- The npm package name is `hncode-desktop`; the displayed product name is `HNCode`.
- The bundled CLI is a dependency. GUI and CLI versions are kept equal by `npm run sync-version`.
- A GUI feature must either exist in the CLI too, or be something a terminal genuinely cannot do
  (native folder picker, image output, DOM Markdown).
