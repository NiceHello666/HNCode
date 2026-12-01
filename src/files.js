// Workspace file collection shared by the TUI's @ mention list and the desktop's.
//
// It is bounded (depth + entry count) because the TUI calls it on a keystroke, and deterministic
// because a list that reorders between two keystrokes is unusable. Both front ends must rank the
// same paths for the same query.

import fs from 'node:fs';
import path from 'node:path';

export function collectWorkspaceFiles(root, { limit = 4000, maxDepth = 8 } = {}) {
  const out = [];
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', '__pycache__', '.hncode-media']);
  const walk = (dir, rel, depth) => {
    if (out.length >= limit || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= limit) return;
      if (skip.has(e.name)) continue;
      const relPath = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        out.push({ label: relPath + '/', isDir: true, rel: relPath + '/' });
        walk(path.join(dir, e.name), relPath, depth + 1);
      } else {
        out.push({ label: relPath, isDir: false, rel: relPath });
      }
    }
  };
  walk(root, '', 0);
  return out;
}
