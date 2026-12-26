// The advisor: a second model that reads each step and may leave one note.

import { LLM } from './llm.js';
import { stableEnvBlock } from './agent.js';

/** What the advisor is asked, and what its answer must look like. */
const ADVISOR_PROMPT = `You watch another model work on a coding task and speak AS the user.
You see the conversation so far. Write ONE line that is literally what the user would type next into the composer:
- first person, imperative, casual: "继续跑完整测试再提交" / "先看下 init.js 的错误处理" / "retry on 1.2.3.4 instead"
- it is the user TALKING, so never use third person about the user, never say "you should" or "the user should",
  never write announcements, summaries, questions to the user, or advice ABOUT the user
- no severity prefix, no explanation, no quotes around it
Reply with nothing when there is no such line.`;

/** The maximum line the advisor may leave, and the maximum context it reads. */
const NOTE_LIMIT = 300;
const CONTEXT_MESSAGES = 12;
const BODY_LIMIT = 800;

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
        { role: 'system', content: ADVISOR_PROMPT + stableEnvBlock({ place: cfg.injectPlace !== false, affinity: affinityText }) },
        { role: 'user', content: transcript },
      ],
      { noTools: true, noReasoning: true },
    );
    const line = String(out || '').trim()
      .replace(/^\(?(empty|none|nothing)\)?\.?$/i, '')
      .replace(/^["'`]|["'`]$/g, '')
      .trim();
    if (!line) return null;
    const cut = line.length > NOTE_LIMIT ? line.slice(0, NOTE_LIMIT - 1) + '…' : line;
    return { severity: 'note', text: cut };
  } catch { return null; }
}
