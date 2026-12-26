// TodoList tool: mirrors the hncode TodoList tool schema & behavior.
// Replaces the whole tree, or moves one todo by its id.

const VALID = ['pending', 'in_progress', 'done'];

/** Children of a todo, whatever key the payload used. */
function kidsOf(t) {
  if (!t) return [];
  if (Array.isArray(t.children)) return t.children;
  if (Array.isArray(t.subtasks)) return t.subtasks;
  return [];
}

/** A category's status follows its children: active if any child is, done when all are. */
export function deriveStatus(t) {
  const kids = kidsOf(t);
  if (!kids.length) return t.status || 'pending';
  const states = kids.map(deriveStatus);
  if (states.includes('in_progress')) return 'in_progress';
  if (states.every((s) => s === 'done' || s === 'completed')) return 'done';
  return 'pending';
}

/** Recompute every category's status after a leaf moved. */
function refreshDerived(list) {
  for (const t of list || []) {
    if (!t) continue;
    const kids = kidsOf(t);
    if (kids.length) {
      refreshDerived(kids);
      t.status = deriveStatus(t);
    }
  }
  return list;
}

/** Every node in the tree, parents included. */
function* walk(list) {
  for (const t of list || []) {
    if (!t) continue;
    yield t;
    yield* walk(kidsOf(t));
  }
}

/** The largest numeric suffix already used by a `tN` id, so new ids never collide. */
function nextSeq(tree) {
  let max = 0;
  for (const t of walk(tree)) {
    const m = /^t(\d+)$/.exec(String(t.id || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

/** Find a node by id, with its parent list so the caller can re-derive statuses. */
function findById(list, id) {
  for (const t of list || []) {
    if (!t) continue;
    if (t.id === id) return t;
    const hit = findById(kidsOf(t), id);
    if (hit) return hit;
  }
  return null;
}

export const spec = {
  name: 'TodoList',
  description: `Track multi-step work. Two modes:
- action "replace" (default): pass the COMPLETE tree in todos; it replaces the current list.
- action "update": move todos by id, grouped by the status they land in:
  done: ["t1"], in_progress: ["t2"] — one call does both halves of a handoff, so
  the list never sits with no item in progress.

Every todo is created with an id (t1, t2 ...) that the reply shows; use those in update.
A parent with children is a CATEGORY, not a task: its status is derived from its children
and update refuses it. The UI lights a category while a child is in_progress.
Group related steps under one category instead of listing them flat.

- Exactly ONE leaf in_progress at a time.
- Never pending -> done: pass through in_progress first.
- Marking a leaf done requires its work to be VERIFIED in this turn.
- Update as each step starts and finishes, not in a batch at the end.
- Do not repeat the list back to the user; the UI already shows it.`,
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['replace', 'update'],
        description: 'replace (default) sends the whole tree; update moves todos by id.',
      },
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Assigned on creation; leave it out on replace.' },
            title: { type: 'string', description: 'Short, actionable task title.' },
            status: { type: 'string', enum: VALID, description: 'Current status; a category derives it from its children.' },
            children: {
              type: 'array',
              description: 'Sub-steps of this category, same { title, status } shape.',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  title: { type: 'string' },
                  status: { type: 'string', enum: VALID },
                },
                required: ['title', 'status'],
              },
            },
          },
          required: ['title', 'status'],
        },
        description: 'The full todo tree (replace mode).',
      },
      pending: {
        type: 'array',
        items: { type: 'string' },
        description: 'Ids that move to pending (update mode).',
      },
      in_progress: {
        type: 'array',
        items: { type: 'string' },
        description: 'Ids that move to in_progress (update mode).',
      },
      done: {
        type: 'array',
        items: { type: 'string' },
        description: 'Ids that move to done (update mode).',
      },
    },
    required: [],
  },
  /** Replace the whole tree, or move todos by status-keyed id groups. */
  async execute(args, ctx) {
    const action = String((args && args.action) || 'replace').toLowerCase();
    if (action === 'update') return updateTodos(args, ctx);
    if (action !== 'replace') {
      return `Error: unknown action ${JSON.stringify(action)}; use replace or update.`;
    }
    if (!Array.isArray(args.todos)) {
      return 'Error: `todos` must be an array of { title, status }.';
    }
    const nodes = [...walk(args.todos)].filter(Boolean);
    const badStatus = nodes.find((t) => t.status != null && !VALID.includes(t.status));
    if (badStatus) {
      return `Error: invalid status ${JSON.stringify(badStatus.status)}; use one of ${VALID.join(' | ')}.`;
    }
    const empty = nodes.find((t) => typeof t.title !== 'string' || !t.title.trim());
    if (empty) return 'Error: every todo needs a non-empty `title`.';

    let seq = nextSeq([...(ctx.todoState || []), ...args.todos]);
    const used = new Set();
    const clean = (t) => {
      const node = { id: '', title: String(t.title).trim(), status: t.status || 'pending' };
      const given = typeof t.id === 'string' && t.id && !used.has(t.id) ? t.id : '';
      node.id = given || `t${seq++}`;
      used.add(node.id);
      const kids = Array.isArray(t.children) ? t.children.filter(Boolean) : [];
      if (kids.length) {
        node.children = kids.map(clean);
        node.status = deriveStatus(node);
      }
      return node;
    };
    ctx.todoState = refreshDerived(args.todos.filter(Boolean).map(clean));
    return render(ctx.todoState);
  },
};

/** Update todos by id, grouped by the status they land in. Categories are refused. */
function updateTodos(args, ctx) {
  const items = [];
  for (const status of VALID) {
    const ids = args && args[status];
    if (!Array.isArray(ids)) continue;
    for (const raw of ids) {
      const id = typeof raw === 'string' ? raw.trim() : String(raw == null ? '' : raw).trim();
      if (id) items.push({ id, status });
    }
  }
  if (!items.length) {
    return 'Error: update needs at least one id under pending, in_progress or done.';
  }
  const list = ctx.todoState || [];
  for (const it of items) {
    const node = findById(list, it.id);
    if (!node) {
      const ids = [...walk(list)].map((t) => t.id).filter(Boolean).join(', ');
      return `Error: no todo with id ${JSON.stringify(it.id)}.${ids ? ` Known ids: ${ids}.` : ' The list is empty.'}`;
    }
    if (kidsOf(node).length) {
      return `Error: ${it.id} is a category; its status follows its children and cannot be set. Update a child id instead.`;
    }
  }
  for (const it of items) {
    const node = findById(list, it.id);
    if (node) node.status = it.status;
  }
  refreshDerived(list);
  return render(list);
}

export function render(list, indent = '') {
  const lines = [];
  for (const t of list || []) {
    if (!t) continue;
    const id = t.id ? `${t.id} ` : '';
    lines.push(`${indent}- [${t.status}] ${id}${t.title}`);
    if (Array.isArray(t.children) && t.children.length) lines.push(render(t.children, indent + '  '));
  }
  return indent ? lines.join('\n') : 'Todo list:\n' + lines.join('\n');
}
