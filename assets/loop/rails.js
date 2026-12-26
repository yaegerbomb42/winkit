/**
 * Hard rails for one run: a spend cap and a deadline that STOP the run, plus
 * the best verified checkpoint reached so far. Pure (injected clock) so the
 * daemon, tests and the browser sample share one implementation.
 */
export function createRails({ capUsd = Infinity, deadlineMs = Infinity, onTimeout = "best", now = () => Date.now() } = {}) {
  const startedAt = now();
  let spent = 0;
  let stopped = null; // { reason, atMs }
  let best = null;
  const listeners = new Set();
  const elapsed = () => Math.max(0, now() - startedAt);

  function stop(reason) {
    if (stopped) return stopped;
    stopped = { reason, atMs: elapsed() };
    for (const fn of listeners) fn(stopped);
    return stopped;
  }
  function check() {
    if (!stopped) {
      if (elapsed() >= deadlineMs) stop("deadline");
      else if (spent >= capUsd && spent > 0) stop("budget");
    }
    return stopped;
  }

  return {
    startedAt,
    capUsd,
    deadlineMs,
    onTimeout,
    onStop(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    stop,
    check,
    elapsed,
    remainingMs: () => (deadlineMs === Infinity ? Infinity : Math.max(0, deadlineMs - elapsed())),
    spent: () => spent,
    stopped: () => stopped,
    /** Ask BEFORE spending: false means the step would cross the cap and must not start. */
    canSpend(estimateUsd) {
      if (check()) return false;
      if (spent + Math.max(0, Number(estimateUsd) || 0) > capUsd + 1e-9) { stop("budget"); return false; }
      return true;
    },
    /** Record a spend delta. */
    charge(usd) { spent += Math.max(0, Number(usd) || 0); return check(); },
    /** Replace the running estimate with the provider's reported total. */
    settle(totalUsd) { if (Number.isFinite(totalUsd) && totalUsd >= 0) spent = totalUsd; return check(); },
    /** Only green checkpoints can become "best"; later green ones win. */
    checkpoint({ green, label, ref = null }) {
      if (green) best = { label: String(label || "checkpoint").slice(0, 120), ref, atMs: elapsed() };
      return best;
    },
    best: () => best,
    /** What a forced stop means for the person waiting. */
    outcome() {
      if (!stopped) return null;
      if (onTimeout === "pause") return "needs_input";
      return best ? "best_checkpoint" : "needs_input";
    },
  };
}

export function formatClock(ms) {
  if (!Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
