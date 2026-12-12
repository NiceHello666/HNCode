// Turn a session's stored messages into the flat rows a window draws.
//
// WHY THIS IS A MODULE. Two places need the same shape and they had two implementations of it — the desktop's
// session page and, now, the transcript a peer receives when it joins a shared conversation. A second copy would
// drift the first time either learned something about a message (that reasoning travels as `thinking`, that a tool
// result carries its diff, that a tool call's NAME lives on the assistant message rather than on the result).
//
// The rows are deliberately flat and already resolved: a tool row carries the name and arguments of the call it
// belongs to, so a renderer never has to look anything up.

/**
 * @param {Array} messages  a session's stored messages
 * @param {{limit?: number, before?: number}} [opts]  page size, and where the page ends
 * @returns {{rows: Array, total: number, start: number, end: number}}
 */
export function transcriptRows(messages, { limit = 100, before = null } = {}) {
  const all = (Array.isArray(messages) ? messages : [])
    // A SYSTEM MESSAGE IS NOT PART OF THE CONVERSATION the reader scrolls: it is the prompt being rebuilt, and
    // drawing it put paragraphs of instruction in the middle of the transcript.
    .filter((x) => x && x.role && x.role !== 'system');
  const end = before == null ? all.length : Math.max(0, Math.min(all.length, before));
  const start = Math.max(0, end - Math.max(1, limit));

  // toolCallId -> { name, args }, collected from every assistant message. A tool RESULT knows only the id, so
  // without this map a card cannot say which tool it was.
  const calls = new Map();
  for (const x of all) {
    if (x.role !== 'assistant' || !Array.isArray(x.toolCalls)) continue;
    for (const c of x.toolCalls) {
      if (c && c.id) {
        calls.set(c.id, {
          name: c.name || (c.function && c.function.name) || '',
          args: c.args || c.arguments || {},
        });
      }
    }
  }

  const rows = all.slice(start, end).map((x) => {
    if (x.role === 'tool' || x.role === 'tool_result') {
      const meta = calls.get(x.toolCallId) || {};
      return {
        role: 'tool',
        id: x.toolCallId || '',
        name: meta.name || x.toolName || x.name || '',
        args: meta.args || {},
        text: typeof x.content === 'string' ? x.content : (typeof x.text === 'string' ? x.text : ''),
        failed: x.failed === true,
        diff: x.editDiff && typeof x.editDiff === 'object' ? x.editDiff : null,
        at: x.at || 0,
      };
    }
    // A MESSAGE THAT ONLY CALLED A TOOL HAS NO PROSE. Rendering its content array directly put a literal "[]" in
    // the transcript for every assistant step that called something.
    let text = '';
    if (typeof x.content === 'string') text = x.content;
    else if (Array.isArray(x.content)) {
      text = x.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('');
    }
    return {
      role: x.role,
      text,
      // REASONING IS PART OF THE RECORD. It travels as `thinking` so a reopened conversation can rebuild its
      // collapsed card; without it the card existed only while the turn streamed.
      thinking: typeof x.thinking === 'string' ? x.thinking : '',
      at: x.at || 0,
    };
  });

  return { rows, total: all.length, start, end };
}
