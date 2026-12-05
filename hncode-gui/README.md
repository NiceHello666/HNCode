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

## Build an installer

```bash
npm run dist
```

Produces `dist/HNCode Setup <version>.exe` and `dist/latest.yml`. The second file is what the updater
reads: without it an installed copy checks for updates, finds nothing, and stays quiet forever.

The NSIS installer creates a desktop shortcut and a Start menu entry, both named `HNCode`, and asks
where to install. It does not need an administrator account and never touches the CLI: the agent is a
separate package, and removing the window must not remove the thing it drives.

`npm run dist:dir` builds `dist/win-unpacked/` without the installer, which is faster when you only
want to look at a packaged run.

### Other platforms

The build config carries macOS (`dmg`) and Linux (`AppImage`) targets. Both need their own machine —
electron-builder does not cross-compile a `.dmg` from Windows. `npm run icons` writes `icon.ico`,
`icon.icns` and `build/icons/*.png` from one HTML source, so all three platforms share a mark.

## Rules

- Do NOT publish or push. Work stays local until the user says otherwise.
- The npm package name is `hncode-desktop`; the displayed product name is `HNCode`.
- The bundled CLI is a dependency. GUI and CLI versions are kept equal by `npm run sync-version`.
- A GUI feature must either exist in the CLI too, or be something a terminal genuinely cannot do
  (native folder picker, image output, DOM Markdown).
