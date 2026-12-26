// Context-window breakdown, shared by the TUI's /context and the headless event stream.

// Shared by the TUI's /context and the headless event stream, so both front ends read the
// same breakdown.
// numbers.

import { messageTokens } from './term.js';
import { toolNames } from './tool-names.js';

export function contextBreakdown(session, cfg) {
  // `cfg` is optional: callers building a state directly (tests, headless paths) may have none,
  // and an absent config must only mean the tool-definition count falls back to the full list.
  const conf = cfg || {};
  const byRole = { system: 0, user: 0, assistant: 0, tool: 0, other: 0 };
  const countByRole = { system: 0, user: 0, assistant: 0, tool: 0, other: 0 };

  for (const m of ((session && session.messages) || [])) {
    const t = messageTokens(m, conf);
    const r = (m.role === 'system' || m.role === 'user' || m.role === 'assistant' || m.role === 'tool')
      ? m.role : 'other';
    byRole[r] += t;
    countByRole[r] += 1;
  }

  const toolCount = Array.isArray(conf.toolFilter) ? conf.toolFilter.length : toolNames().length;
  return { byRole, countByRole, toolDefTokens: toolCount * 8, toolCount };
}
