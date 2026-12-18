/** Idle-room reap rule. Empty rooms go after 60s; any room after 60 minutes. */
export function shouldReapRoom(hasPlayers: boolean, idleMs: number): boolean {
  if (idleMs < 0 || !Number.isFinite(idleMs)) return false;
  if (!hasPlayers && idleMs > 60_000) return true;
  if (idleMs > 60 * 60 * 1000) return true;
  return false;
}
