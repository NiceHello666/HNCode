// The advisor: a second model that reads each step and may leave one note.

import { LLM } from './llm.js';

/** What the advisor is asked, and what its answer must look like. */
const ADVISOR_PROMPT = `You are an advisor watching another model work on a coding task.
You see the conversation so far. Reply with AT MOST ONE line addressed to the worker:
- Start with "note:" for an observation the worker may use,
- "concern:" for something that looks wrong and is worth weighing,
- "blocker:" for something that makes the work incorrect and must be fixed now,
- or reply with nothing (empty string) when there is nothing worth saying.
Speak only when it changes what the worker does next: suggest the next action, a cleaner
approach, or a skipped angle. Silence is the default. Never restate what the worker already
did. Never praise. Never explain yourself.`;

/** The maximum line the advisor may leave, and the maximum context it reads. */
const NOTE_LIMIT = 300;
const CONTEXT_MESSAGES = 12;
const BODY_LIMIT = 800;

/** Run one advisor pass over the conversation, on the secondary model or, when none is
 *  set, on the model doing the work. */
export async function advisorNote(cfg, messages) {
  if (!cfg || !cfg.advisorOn) return null;
  const name = cfg.secondaryModel || cfg.model;
  if (!name) return null;
  let advisorCfg;
  try {
    const { resolveModelArg } = await import('./config.js');
    if (cfg.raw && cfg.raw.models && cfg.raw.models[name]) {
      advisorCfg = resolveModelArg(cfg, name);
    } else {
      advisorCfg = cfg;
    }
  } catch { return null; }
  if (!advisorCfg || !advisorCfg.endpoint) return null;

// THE TAIL ONLY. The advisor reads what the worker did recently, which is where a mistake is actionable;
  const tail = (Array.isArray(messages) ? messages : []).slice(-CONTEXT_MESSAGES);
  const transcript = tail
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'tool'))
    .map((m) => {
      const body = typeof m.content === 'string'
        ? m.content.replace(/\n\n<env>[\s\S]*?<\/env>/g, '')
        : JSON.stringify(m.content || m.toolCalls || '');
      return `[${m.role}] ${String(body).slice(0, BODY_LIMIT)}`;
    })
    .join('\n\n');
  if (!transcript.trim()) return null;

  try {
    const llm = new LLM({ ...advisorCfg, stream: false, maxOutputTokens: 200 });
    const out = await llm.requestText(
      [
        { role: 'system', content: ADVISOR_PROMPT },
        { role: 'user', content: transcript },
      ],
      { noTools: true, noReasoning: true },
    );
    const line = String(out || '').trim();
    if (!line) return null;
    const cut = line.length > NOTE_LIMIT ? line.slice(0, NOTE_LIMIT - 1) + '…' : line;
    const lower = cut.toLowerCase();
    const severity = lower.startsWith('blocker:') ? 'blocker'
      : lower.startsWith('concern:') ? 'concern'
      : 'note';
    return { severity, text: cut };
  } catch { return null; }
}

/** The note as one harness message, ready to push. Empty text produces nothing. */
export function advisorMessage(note) {
  if (!note || !note.text) return null;
  return {
    role: 'user',
    _harness: true,
    content: `<advisor note (${note.severity})>\n${note.text}\n</advisor note>`,
  };
}
