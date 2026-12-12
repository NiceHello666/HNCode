// The advisor: a second model that reads each step and may leave one note.
//
// WHY A SECOND MODEL. The model doing the work is busy doing it; a reviewer with its own context and its own
// weights sees what the worker rushed past — an acceptance criterion the fix quietly dropped, an error caught
// one branch too wide. That is a different skill from the work itself, which is why it is a different model.
//
// DEFAULT OFF, AND OFF IS THE POINT. Every note costs one side request per step, on the reader's account. A
// feature that spends the user's tokens by default is a tax on everyone for the benefit of the few who want a
// reviewer; `advisor_model` set in config.toml is the opt-in.
//
// ONE NOTE PER STEP, AND NOT EVERY STEP. The advisor reads the step's new messages and answers either with a
// note or with nothing. A reviewer that talks every step is noise the worker learns to ignore; the value is in
// the step where it actually has something to say. Hard blockers are rare and a blocked step is worth more than
// a fast one.

import { LLM } from './llm.js';

/**
 * What the advisor is asked, and what its answer must look like.
 *
 * THE SHAPE IS DELIBERATE. One line or none: a paragraph the worker must read is a paragraph of context the
 * worker pays for, and most steps deserve none. The three severities map to how the worker may act — a note is
 * information, a concern is something to weigh, a blocker is something to fix before carrying on.
 */
const ADVISOR_PROMPT = `You are an advisor watching another model work on a coding task.
You see the conversation so far. Reply with AT MOST ONE line:
- Start with "note:" for an observation the worker may use,
- "concern:" for something that looks wrong and is worth weighing,
- "blocker:" for something that makes the work incorrect and must be fixed now,
- or reply with nothing (empty string) when there is nothing worth saying.
Never restate what the worker already did. Never praise. Never explain yourself.`;

/** The maximum line the advisor may leave, and the maximum context it reads. */
const NOTE_LIMIT = 300;
const CONTEXT_MESSAGES = 30;

/**
 * Run one advisor pass over the conversation.
 *
 * Returns { severity, text } or null. EVERY failure returns null: an advisor that cannot run — no model, a
 * network error, an unparseable reply — must not break the step it is watching, and must not turn itself into
 * an error the reader has to dismiss. The reviewer is optional by construction.
 */
export async function advisorNote(cfg, messages) {
  const name = cfg && cfg.advisorModel;
  if (!name) return null;
  // THE SAME RESOLUTION /model USES, so the advisor can be any entry in the model pool. A name that no
  // longer resolves falls back to nothing rather than to the session's own model: silently reviewing with
  // the model that is doing the work is worse than not reviewing, because it doubles the cost and changes
  // nothing.
  let advisorCfg;
  try {
    const { resolveModelArg } = await import('./config.js');
    if (!(cfg.raw && cfg.raw.models && cfg.raw.models[name])) return null;
    advisorCfg = resolveModelArg(cfg, name);
  } catch { return null; }
  if (!advisorCfg || !advisorCfg.endpoint) return null;

  // THE TAIL ONLY. The advisor reads what the worker did recently, which is where a mistake is actionable;
  // the whole history is the worker's context, not the reviewer's, and sending it doubles the cost of the
  // review for information the reviewer cannot act on anyway.
  const tail = (Array.isArray(messages) ? messages : []).slice(-CONTEXT_MESSAGES);
  const transcript = tail
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'tool'))
    .map((m) => {
      const body = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || m.toolCalls || '');
      return `[${m.role}] ${String(body).slice(0, 2000)}`;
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
