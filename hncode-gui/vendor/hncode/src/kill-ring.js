// Kill ring for Emacs-style composer deletes, kimi-code kill-ring.ts port.
// Ctrl+K (kill to end of line), Ctrl+W / Alt+Backspace (kill word backwards):
// killed text accumulates, consecutive kills merge into one entry, and
// Ctrl+Y yanks the most recent entry; repeated Ctrl+Y cycles older entries.

export class KillRing {
  /** `index` is the yank cursor: -1 means not yanking. */
  constructor(limit = 10) {
    this.ring = [];
    this.limit = limit;
    this.index = -1;
  }

  /** Record killed text. `accumulate` merges with the previous entry, consecutive kills.
   *  A fresh kill resets the yank cursor. */
  push(text, { accumulate = false } = {}) {
    if (!text) return;
    if (accumulate && this.ring.length) {
      this.ring[this.ring.length - 1] += text;
    } else {
      this.ring.push(text);
      if (this.ring.length > this.limit) this.ring.shift();
    }
    this.index = -1;
  }

  /** Most recent entry, or undefined. Enters yank mode. */
  yank() {
    if (!this.ring.length) return undefined;
    this.index = this.ring.length - 1;
    return this.ring[this.index];
  }

  /** While yanking, cycle to the older entry. Outside yank mode: nothing. */
  yankPop() {
    if (!this.ring.length || this.index < 0) return undefined;
    this.index = (this.index - 1 + this.ring.length) % this.ring.length;
    return this.ring[this.index];
  }

  get length() { return this.ring.length; }
}
