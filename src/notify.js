// Desktop notifications — one call, three platforms, never throws.
//
// WHY THIS EXISTS
// ---------------
// A turn can take minutes, and the reader is usually in another window while it runs. The
// only cue that it finished used to be the Working row changing on a terminal nobody was
// looking at. A desktop notification is that cue where the reader actually is.
//
// Delivery routes, tried in order:
//   1. tmux DCS passthrough — a tmux session swallows in-band OSCs, so the sequence is
//      wrapped in `DCS tmux; … ST` and a BEL flags the pane; one write, so a concurrent
//      frame cannot land between the two.
//   2. OSC 9 — iTerm2, Kitty, WezTerm, Ghostty raise their own toast; no helper needed.
//   3. OS helper — the platform's desktop notification (Windows WinRT toast, macOS
//      Notification Center, Linux freedesktop).
//   4. Linux D-Bus fallback — VTE-family terminals, Alacritty and bare xterm surface no
//      toast for BEL/OSC 9/777; when a session bus is reachable, `notify-send` or
//      `gdbus call` reaches the daemon directly.
//
// FIRE AND FORGET. Every path spawns a helper or writes bytes and returns immediately: a
// notification that is slow, refused, or unavailable must never hold up a paint or fail a
// turn. Nothing here reports success, because nothing upstream can act on it.
//
// NO BARE BEL outside tmux. `\x07` is deliberately never emitted on a direct terminal: on
// Windows Terminal it is an audible beep at whatever volume the console is set to, which is
// exactly the sound this replaces.
//
// THE ICON IS THE PROGRAM'S. `imgs/icon.png` is the SQUARE mark (the repository's
// `imgs/HNCode.png` is the README banner and is the wrong shape for a notification).

import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The square program icon, resolved next to this module so an installed package finds it too. */
export function notifyIconPath() {
  try {
    return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'imgs', 'icon.png');
  } catch {
    return '';
  }
}

/** The app id Windows attributes a toast to. Not registered, so the icon comes from the XML. */
const WIN_AUMID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

/**
 * The PowerShell program that raises a toast.
 *
 * WinRT is reached through PowerShell's type projection because it is the only way to a
 * toast that ships with the OS: BurntToast is a third-party module and `msg.exe` is not a
 * notification. The title and body arrive through the ENVIRONMENT, so no user text is ever
 * pasted into a command line — a session named `$(rm -rf /)` must be a toast, not code.
 *
 * THE ICON NEEDS THE PRIVATE SCHEMA. `ToastText02` alone shows the AUMID's own icon, which
 * for an unregistered id is PowerShell's. The `appLogoOverride` binding only exists in
 * version 3 of the schema, so the version is raised and the image node inserted; without
 * that the image is silently ignored.
 */
const WIN_SCRIPT = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]
$template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$texts = $template.GetElementsByTagName('text')
[void]$texts.Item(0).AppendChild($template.CreateTextNode($env:HNCODE_NOTIFY_TITLE))
[void]$texts.Item(1).AppendChild($template.CreateTextNode($env:HNCODE_NOTIFY_BODY))
$xml = $template.GetXml()
$icon = $env:HNCODE_NOTIFY_ICON
if ($icon -and (Test-Path -LiteralPath $icon)) {
  $src = ([System.Uri]::new($icon)).AbsoluteUri
  $img = '<image placement="appLogoOverride" hint-crop="square" src="' + $src + '"/>'
  $xml = $xml -replace 'binding template="ToastText02"', 'binding template="ToastGeneric"'
  $xml = $xml -replace '<binding template="ToastGeneric">', ('<binding template="ToastGeneric">' + $img)
  $xml = $xml -replace 'toast version="2"', 'toast version="3"'
}
$doc = [Windows.Data.Xml.Dom.XmlDocument]::new()
$doc.LoadXml($xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:HNCODE_NOTIFY_AUMID).Show($toast)
`;

/** Escape for an AppleScript double-quoted string literal. */
function appleScriptString(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// ── in-band routes (terminal + multiplexer) ───────────────────────────────

/** Terminals that raise their own toast for OSC 9, identified from the environment. */
const OSC9_ENV = /^(kitty|ghostty|wezterm)$/i;
const osc9Term = (env = process.env) => {
  const id = String(env.TERM_PROGRAM || '');
  if (id) return OSC9_ENV.test(id);
  return OSC9_ENV.test(String(env.TERM || '').replace(/-.*$/, ''));
};

/** Is a tmux session in the way? */
const inTmux = (env = process.env) => !!(env.TMUX || env.TMUX_PANE);

/** Wrap `sequence` in tmux's DCS passthrough envelope (`DCS tmux; … ST`) plus a BEL that
 *  flags the pane. The inner ESC is doubled so tmux's parser passes it through unmodified. */
export function tmuxPassthrough(sequence) {
  return `\x1bPtmux;${String(sequence).replace(/\x1b/g, '\x1b\x1b')}\x1b\\\x07`;
}

/** The OSC 9 in-band notification, one message line, `ST`-terminated. */
export function osc9(body) {
  return `\x1b]9;${String(body == null ? '' : body).replace(/[\x00-\x1f\x7f]/g, ' ')}\x1b\\`;
}

/** Whether a Linux desktop session is reachable for the D-Bus fallback: a session bus
 *  address, or the systemd user bus socket at `$XDG_RUNTIME_DIR/bus` (omp's check). */
export function hasLinuxDesktopSession(env = process.env) {
  if (process.platform !== 'linux') return false;
  if (env.DBUS_SESSION_BUS_ADDRESS) return true;
  const dir = env.XDG_RUNTIME_DIR;
  if (!dir) return false;
  try { return fs.existsSync(path.join(dir, 'bus')); } catch { return false; }
}

/**
 * Deliver a desktop notification by the first route that reaches this terminal.
 *
 * In-band first (tmux passthrough, then OSC 9), so the toast lands on the terminal the
 * reader is already in without a helper; the OS helper runs only when neither applies or
 * writing failed. Returns the spawned child, or null when everything was in-band.
 *
 * @param {{title: string, body: string}} opts
 * @returns {import('node:child_process').ChildProcess | null}
 */
export function notifyDesktop({ title, body } = {}) {
  const t = String(title == null ? '' : title).slice(0, 120);
  const b = String(body == null ? '' : body).slice(0, 400);
  if (!t && !b) return null;
  // THE IN-BAND ROUTES WRITE TO STDOUT, which the TUI owns: they go through the same
  // ordered path as frames so a concurrent write cannot split the sequence.
  const line = `${t}: ${b}`;
  try {
    if (inTmux()) {
      process.stdout.write(tmuxPassthrough(osc9(line)));
      return null;
    }
    if (osc9Term()) {
      process.stdout.write(osc9(line));
      return null;
    }
  } catch { /* fall through to the OS helper */ }
  const icon = notifyIconPath();
  let hasIcon = false;
  try { hasIcon = !!icon && fs.statSync(icon).isFile(); } catch { hasIcon = false; }
  let child = null;
  try {
    if (process.platform === 'win32') {
      child = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT], {
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          HNCODE_NOTIFY_TITLE: t,
          HNCODE_NOTIFY_BODY: b,
          HNCODE_NOTIFY_AUMID: WIN_AUMID,
          HNCODE_NOTIFY_ICON: hasIcon ? icon : '',
        },
      });
    } else if (process.platform === 'darwin') {
      // MACOS DRAWS THE POSTING APPLICATION'S ICON, and `display notification` has no
      // argument that overrides it — Script Editor's icon is what Notification Center
      // shows. There is no supported way to change it from a spawned helper, so this
      // carries the text only rather than pretending an icon was set.
      const script = `display notification "${appleScriptString(b)}" with title "${appleScriptString(t)}"`;
      child = cp.spawn('osascript', ['-e', script], { stdio: 'ignore' });
    } else {
      // `notify-send --icon` takes an absolute file path on every implementation that reads
      // it (libnotify resolves it against the icon theme otherwise). The fallback name is a
      // themed icon that exists on any freedesktop system.
      child = cp.spawn('notify-send', [
        '--app-name=hncode',
        `--icon=${hasIcon ? icon : 'utilities-terminal'}`,
        t, b,
      ], { stdio: 'ignore' });
    }
  } catch {
    return null;
  }
  // A HELPER THAT OUTLIVES THE CALL MUST NOT KEEP THE PROCESS ALIVE. `unref` is what makes
  // "fire and forget" true for a TUI that is about to exit on the same tick.
  try { child.unref(); } catch { /* already gone */ }
  // A helper that cannot start (notify-send absent on a minimal system) emits an error with
  // nobody listening, which is an uncaught exception in some Node versions. Absorb it.
  try { child.on('error', () => {}); } catch { /* no stream */ }
  return child;
}
