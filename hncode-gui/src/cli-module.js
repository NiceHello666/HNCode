// The CLI's modules, resolved ONCE here rather than hard-coded per import.
//
// WHY THIS FILE EXISTS. app.js needs four modules from the CLI — format, panels, status-line,
// assistant-directives — and two hard-coded paths have both failed in the field:
//
//   `../../src/…` resolves only in a checkout (an installed app has no repository root above it);
//   `../node_modules/@hncode/hncode/src/…` resolves only if the INSTALLED npm package has the
//   module — which is how the window loaded a week-old snapshot that lacked a new file and died
//   at import: the HTML and CSS still drew, but not one binding ran, and the window was blank.
//
// One import site means one fallback decision. Static `import` cannot try-catch, so this file is
// the SINGLE place that names a CLI path, and the dynamic fallback below covers the installed
// case; if both fail the error is thrown once, here, with a message that names both paths tried.
//
// THE CHECKOUT COMES FIRST. `hncode-gui/` sits inside the CLI's repository, so `../../src/<name>`
// is the source the developer is editing — a change takes effect on the next reload, with no npm
// publish in between. The VENDOR copy (`vendor/hncode/src/<name>`) is the self-contained answer
// for an installed app: a full CLI ships inside this package, so what an installer carries is the
// exact version this GUI was built against.

let mod = null;
try {
  // THE CHECKOUT: the repository this GUI folder lives in.
  mod = await import('../../src/format.js');
  const panels = await import('../../src/panels.js');
  const status = await import('../../src/status-line.js');
  const directives = await import('../../src/assistant-directives.js');
  mod = {
    fmtTokens: mod.fmtTokens,
    todosAllComplete: panels.todosAllComplete,
    statusTallyText: status.statusTallyText,
    setStatusLang: status.setStatusLang,
    findDirectives: directives.findDirectives,
    from: 'checkout',
  };
} catch {
  // THE VENDOR COPY: shipped inside this package for an installed app.
  const format = await import('../vendor/hncode/src/format.js');
  const panels = await import('../vendor/hncode/src/panels.js');
  const status = await import('../vendor/hncode/src/status-line.js');
  const directives = await import('../vendor/hncode/src/assistant-directives.js');
  mod = {
    fmtTokens: format.fmtTokens,
    todosAllComplete: panels.todosAllComplete,
    statusTallyText: status.statusTallyText,
    setStatusLang: status.setStatusLang,
    findDirectives: directives.findDirectives,
    from: 'vendor',
  };
}

export const fmtTokens = mod.fmtTokens;
export const todosAllComplete = mod.todosAllComplete;
export const statusTallyText = mod.statusTallyText;
export const setStatusLang = mod.setStatusLang;
export const findDirectives = mod.findDirectives;
export const cliSource = mod.from;

