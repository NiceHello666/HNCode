// Composer undo stack (kimi-code undo-stack.ts port).
// structuredClone snapshots pushed before each mutating edit; a single undo
// pops the most recent snapshot back into the composer.

export class UndoStack {
  constructor(limit = 50) {
    this.stack = [];
    this.limit = limit;
  }

  /** Snapshot the composer state BEFORE an edit. */
  push(state) {
    this.stack.push(structuredClone(state));
    if (this.stack.length > this.limit) this.stack.shift();
  }

  /** Pop the most recent snapshot, or undefined when nothing to undo. */
  pop() {
    return this.stack.pop();
  }

  clear() { this.stack.length = 0; }

  get length() { return this.stack.length; }
}
