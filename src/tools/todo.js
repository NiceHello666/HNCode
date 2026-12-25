// TodoList tool — mirrors the hncode TodoList tool schema & behavior.
// Replaces the agent's todo list with the full list provided.

export const spec = {
  name: 'TodoList',
  description: `Track multi-step work. Pass the COMPLETE list; it replaces the current one.

Use it for work with several ordered steps, or a request asking for more than one thing. Not for a task you can finish in a step or two, and never for a single item.

- Exactly ONE item in_progress at a time.
- Never pending -> done: set in_progress first. Do not tick several off in one update after the fact.
- Update as each step starts and finishes, not in a batch at the end. Marking a item done requires its work to be VERIFIED in this turn — a claim without a run behind it stays in_progress. When a step produced several outputs, tick each one off in its OWN update as it completes, not in one batch later.
- A task bigger than one edit SHOULD carry children for its sub-steps; they render as a nested branch under it. A parent is done only when every child is done.
- If your understanding changes, replace the whole list and say why.
- Finish with every item done, or say which you abandoned and why — never leave it stale.
- Do not repeat the list back to the user; the UI already shows it.`,
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short, actionable task title.' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'], description: 'Current status.' },
            children: {
              type: 'array',
              description: 'Optional sub-steps of this task, same { title, status } shape.',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
                },
                required: ['title', 'status'],
              },
            },
          },
          required: ['title', 'status'],
        },
        description: 'The full todo list.',
      },
    },
    required: ['todos'],
  },
  async execute(args, ctx) {
    // `todos` is required, but a missing or mistyped value must not throw: an
    // uncaught error here aborts the whole turn. Return a message the model can
    // act on, like every other tool.
    if (!Array.isArray(args.todos)) {
      return 'Error: `todos` must be an array of { title, status }.';
    }
    const VALID = ['pending', 'in_progress', 'done'];
    const flatten = [];
    const collect = (arr) => {
      for (const t of arr) {
        if (t) { flatten.push(t); if (Array.isArray(t.children)) collect(t.children); }
      }
    };
    collect(args.todos);
    const badStatus = flatten.find((t) => t.status != null && !VALID.includes(t.status));
    if (badStatus) {
      return `Error: invalid status ${JSON.stringify(badStatus.status)}; use one of ${VALID.join(' | ')}.`;
    }
    const empty = flatten.find((t) => typeof t.title !== 'string' || !t.title.trim());
    if (empty) return 'Error: every todo needs a non-empty `title`.';
    const clean = (t) => {
      const node = { title: String(t.title).trim(), status: t.status || 'pending' };
      const kids = Array.isArray(t.children) ? t.children.filter(Boolean) : [];
      if (kids.length) node.children = kids.map(clean);
      return node;
    };
    ctx.todoState = args.todos.filter(Boolean).map(clean);
    return render(ctx.todoState);
  },
};

export function render(list, indent = '') {
  const lines = [];
  for (const t of list || []) {
    if (!t) continue;
    lines.push(`${indent}- [${t.status}] ${t.title}`);
    if (Array.isArray(t.children) && t.children.length) lines.push(render(t.children, indent + '  '));
  }
  return indent ? lines.join('\n') : 'Todo list:\n' + lines.join('\n');
}
