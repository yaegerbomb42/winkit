// logOnce.ts — Warn once per key so unknown-id / fallback paths stay loud
// without spamming the console every frame or every lookup.

const warned = new Set<string>();

/**
 * Log a warning the first time a given key is seen; later calls with the
 * same key are silent. Use for unknown registry ids, degraded fallbacks and
 * other "should not happen in shipped data" paths: loud enough to notice,
 * quiet enough to keep the game playable.
 */
export function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

/** Test hook: forget every warned key so a fresh test can re-observe them. */
export function resetWarnOnce(): void {
  warned.clear();
}
