// Whether a tool result is a FAILURE, and why.
//
// Shared by both front ends: the terminal colours the row from it, and the CLI puts the answer on
// the stream as `failed` so a window does not have to re-guess with its own regex. The desktop
// used to do exactly that, and its short list missed "Edit rejected:" — a refused edit showed a
// green dot over text that said it had been refused.

// Failure prefixes that the built-in tools actually return (verified against src/tools/*.js).
//   "Error: old_string not found in …"      (Edit)
//   "Error reading/writing <path>: …"       (Read/Write/Edit)
//   "Cannot read: <path> appears to be …"   (Read)
//   "Edit rejected: …"                      (Edit staleness / read guards)
//   "Command cannot be empty."              (Bash)
// resolvePath throws are surfaced verbatim as `e.message`, e.g.
//   "Path outside workspace: …" / "ENOENT: no such file or directory …".
const FAIL_PREFIX = /^(Error\b|\[error:|Cannot read:|Edit rejected:|Command cannot be empty\b|Path outside workspace\b|ENOENT\b|EACCES\b|EPERM\b|EISDIR\b|ENOTDIR\b)/i;

export function isFailureResult(text, toolName) {
  const s = String(text == null ? '' : text);
  const trimmed = s.trim();
  if (FAIL_PREFIX.test(trimmed)) return true;
  // A non-zero Bash exit code marks the call as failed. The `[exit code: N]` line itself is
  // bookkeeping for the model and is never shown.
  const m = /\[exit code:\s*([^\]]+)\]/.exec(s);
  if (!m) return false;
  const v = m[1].trim();
  return v !== '0';
}

/**
 * The human-readable failure reason, or '' when there is nothing extra to say.
 *
 * Shown under the tool call for non-Bash tools; a Bash failure is already obvious from the
 * command's own output.
 */
export function failureReason(text, toolName) {
  const name = String(toolName || '').toLowerCase();
  if (name === 'bash') return '';
  const s = String(text == null ? '' : text);
  const trimmed = s.trim();
  if (!FAIL_PREFIX.test(trimmed)) return '';
  let line = trimmed.split('\n')[0].trim();
  line = line.replace(/^\[error:\s*/i, '').replace(/\]$/, '').trim();
  return line;
}
