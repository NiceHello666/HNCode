// Composer history incremental search (Ctrl+R), ported from codex-rust
// chat_composer_history: bounded, newest-first traversal over the session's
// prompt history with per-search dedup and cursor state separate from the
// plain Up/Down recall (state.historyIdx).

/** Open a history search seeded from the current composer text. */
export function openHistorySearch(state) {
  state.historySearch = {
    query: String(state.input || ''),
    cursor: (state.history || []).length,        // one past the newest: stepHistorySearch moves first
    matches: [],
    tried: new Set(),                            // exact texts already offered this search
    draft: state.input || '',                    // composer text to restore on cancel
    caret: state.caret || 0,
  };
  stepHistorySearch(state, 0);
}

/** Move the search cursor. dir>0 toward older entries, dir<0 back toward newer. */
export function stepHistorySearch(state, dir) {
  const hs = state.historySearch;
  if (!hs) return;
  const q = hs.query.toLowerCase();
  const hist = state.history || [];
  for (let i = hs.cursor + (dir >= 0 ? -1 : 1); i >= 0 && i < hist.length; i += (dir >= 0 ? -1 : 1)) {
    const text = String(hist[i] || '');
    if (!q || text.toLowerCase().includes(q)) {
      if (q && hs.tried.has(text)) continue;     // already offered in this search
      hs.cursor = i;
      hs.tried.add(text);
      state.input = text;
      state.caret = text.length;
      return;
    }
  }
}

/** Close the search. `commit` keeps the found entry in the composer; `false` restores the draft. */
export function closeHistorySearch(state, commit = true) {
  const hs = state.historySearch;
  if (!hs) return;
  if (!commit) {
    state.input = hs.draft;
    state.caret = hs.caret;
  }
  state.historySearch = null;
}
