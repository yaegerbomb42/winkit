// Bounded undo/redo history. States are opaque snapshots supplied by the
// caller (main.js passes deep-cloned docs). No DOM.

export class History {
  constructor(limit = 100) {
    this.limit = Math.max(1, Math.floor(limit) || 100);
    this.undoStack = [];
    this.redoStack = [];
  }

  get size() { return this.undoStack.length; }
  get redoSize() { return this.redoStack.length; }
  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  /** Record `state` as an undo point. Clears the redo stack (new edit). */
  push(state) {
    this.undoStack.push(state);
    while (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /**
   * Undo: pop the last undo point and return it; `current` (the live state
   * before undoing) goes onto the redo stack. Returns null if nothing to undo.
   */
  undo(current) {
    if (!this.undoStack.length) return null;
    const prev = this.undoStack.pop();
    this.redoStack.push(current);
    while (this.redoStack.length > this.limit) this.redoStack.shift();
    return prev;
  }

  /** Redo: inverse of undo(). Returns null if nothing to redo. */
  redo(current) {
    if (!this.redoStack.length) return null;
    const next = this.redoStack.pop();
    this.undoStack.push(current);
    while (this.undoStack.length > this.limit) this.undoStack.shift();
    return next;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
