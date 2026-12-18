// tests/helpers/memory-storage.mjs — In-memory localStorage stub.
//
// Test files that import save.ts directly (no sim-harness) run in plain
// node, where localStorage is undefined. Install a per-process in-memory
// store so writeSave/loadSave round-trip like in the browser instead of
// silently dropping every write. Import this FIRST in such test files.
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}
