// The advisor: a second model that reads each step and may leave one note.

import { LLM } from './llm.js';

/** What the advisor is asked, and what its answer must look like. */
const ADVISOR_PROMPT = `You watch another model work on a coding task and speak AS the user.
Read the conversation so far and decide what the user should tell the worker NEXT.
Write ONE short line of next-step instruction, first person, imperative, casual, at most about
20 words:
- what to do next and why it matters: "继续跑完整测试再提交" / "先看下 init.js 的错误处理" / "retry on 1.2.3.4 instead"
- a step the worker skipped, a risk it has not covered, or a cheaper way to get the same result
The line MUST carry information the worker does not already have: a next action, a gap, a risk.
Keep it to one sentence. No lists, no preamble, no explanation of why the advice is good.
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
 *  set, on the model doing the work. Reads only the recent tail, and races the request
 *  against a timer so a slow endpoint never delays the turn. */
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

  const tail = (Array.isArray(messages) ? messages : []).slice(-CONTEXT_MESSAGES);
  const transcript = tail
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'tool'))
    .map((m, i) => {
      const limit = i >= tail.length - 2 ? BODY_LIMIT : BODY_RECENT_LESS;
      let body;
      if (typeof m.content === 'string') {
        body = m.content
          .replace(/\n\n<env>[\s\S]*?<\/env>/g, '')
          .replace(/```[\s\S]*?```/g, (b) => b.slice(0, 160) + (b.length > 160 ? ' …\n```' : '\n```'))
          .replace(/\n{2,}/g, '\n');
      } else {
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
    // The advisor needs the place and affinity facts; they are stable, so they ride on the
    // system prompt rather than the transcript tail.
    const env = [];
    if (cfg.injectPlace !== false) {
      const zone = (() => {
        try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
      })();
      const { placeOf } = await import('./agent.js');
      const here = placeOf(zone);
      if (here) env.push(`Location: ${here.country} — answer in ${here.language} unless the user writes in another language`);
    }
    if (affinityText) env.push(`Affinity — ${affinityText}`);
    const envBlock = env.length ? `\n\n<env>${env.join('\n')}</env>` : '';
    const out = await Promise.race([
      llm.requestText(
        [
          { role: 'system', content: ADVISOR_PROMPT + envBlock },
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
