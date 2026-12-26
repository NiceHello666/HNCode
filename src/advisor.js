// The advisor: a second model that reads each step and may leave one note.

import { LLM } from './llm.js';
import { stableEnvBlock } from './agent.js';

/** What the advisor is asked, and what its answer must look like. */
const ADVISOR_PROMPT = `You watch another model work on a coding task and speak AS the user.
Read the conversation so far and decide what the user should tell the worker NEXT.
Write ONE line of next-step instruction, first person, imperative, casual:
- what to do next and why it matters: "继续跑完整测试再提交" / "先看下 init.js 的错误处理" / "retry on 1.2.3.4 instead"
- a step the worker skipped, a risk it has not covered, or a cheaper way to get the same result
The line MUST carry information the worker does not already have: a next action, a gap, a risk.
A short lead-in like 好的 / 明白 / ok is fine ONLY when the same line goes on with real content
("好的，接下来把 init.js 的错误处理补上"). A line that only acknowledges, thanks, praises, or
restates what the worker did carries no information and wastes tokens: never write it.
When there is nothing to tell the worker, reply with NOTHING. Silence is the default.
No severity prefix, no explanation, no quotes around it.`;

/** The maximum line the advisor may leave, and the maximum context it reads. */
const NOTE_LIMIT = 300;
const CONTEXT_MESSAGES = 12;
const BODY_LIMIT = 800;
const ADVISOR_TIMEOUT_MS = 8000;
const BODY_RECENT_LESS = 300;

/** Run one advisor pass over the conversation, on the secondary model or, when none is
 *  set, on the model doing the work. */
export async function advisorNote(cfg, messages, affinityText = '') {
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
    .map((m, i) => {
      // Recent rows get a wider slice than older ones: the decision the note is
      // about lives at the end, and a flat cap spends the budget on stale rows.
      const limit = i >= tail.length - 2 ? BODY_LIMIT : BODY_RECENT_LESS;
      let body;
      if (typeof m.content === 'string') {
        body = m.content
          .replace(/\n\n<env>[\s\S]*?<\/env>/g, '')
          .replace(/```[\s\S]*?```/g, (b) => b.slice(0, 160) + (b.length > 160 ? ' …\n```' : '\n```'))
          .replace(/\n{2,}/g, '\n');
      } else {
        // Tool calls: the name and the first argument tell the story; the full args
        // JSON never fits a 800-char slice anyway.
        const calls = (m.toolCalls || []).map((c) => {
          const a = c.args && (c.args.command || c.args.file_path || c.args.path || c.args.pattern || '');
          return c.name + (a ? ': ' + String(a).slice(0, 120) : '');
        }).join('; ');
        body = m.content ? String(m.content).slice(0, 200) : calls;
      }
      body = String(body || '').slice(0, limit);
      return `[${m.role}] ${body}`;
    })
    .join('\n');
  if (!transcript.trim()) return null;

  try {
    const llm = new LLM({ ...advisorCfg, stream: false, maxOutputTokens: 200 });
    // A slow advisor must never delay the turn: race the request against a timer and
    // give up on this round's note when the timer wins. No retry — one shot only.
    const out = await Promise.race([
      llm.requestText(
        [
          { role: 'system', content: ADVISOR_PROMPT + stableEnvBlock({ place: cfg.injectPlace !== false, affinity: affinityText }) },
          { role: 'user', content: transcript },
        ],
        { noTools: true, noReasoning: true },
      ),
      new Promise((r) => setTimeout(() => r(null), ADVISOR_TIMEOUT_MS)),
    ]);
    const line = String(out || '').trim()
      .replace(/^\(?(empty|none|nothing)\)?\.?$/i, '')
      .replace(/^["'`]|["'`]$/g, '')
      .trim();
    if (!line) return null;
    const cut = line.length > NOTE_LIMIT ? line.slice(0, NOTE_LIMIT - 1) + '…' : line;
    return { severity: 'note', text: cut };
  } catch { return null; }
}
