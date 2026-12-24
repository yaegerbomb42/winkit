// Per-tool elapsed time for the trajectory (Claude Code / Codex pattern,
// clean-room). A duration exists only when both ends were really recorded:
// live, the tool_use stamp -> tool_result arrival; on hydrate, the daemon
// timestamps the projector already resolved into toolLatencyMs. Missing or
// backwards timestamps yield no chip — never an invented number.

/** At/above this, a tool chip reads amber: the slow call is findable at a glance. */
export const SLOW_TOOL_MS = 10_000;

export function formatToolDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 999.5) return `${Math.round(ms)}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
}

/** Wall latency from two real stamps; undefined when either is absent/invalid/backwards. */
export function resolveToolLatencyMs(startedAt: number | undefined, endedAt: number | undefined): number | undefined {
  if (!startedAt || !endedAt || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return undefined;
  if (endedAt < startedAt) return undefined;
  return endedAt - startedAt;
}

export type ToolDurationChip = { label: string; slow: boolean };

export function toolDurationChip(e: { toolLatencyMs?: number }): ToolDurationChip | null {
  const label = formatToolDuration(e.toolLatencyMs);
  if (label === null) return null;
  return { label, slow: (e.toolLatencyMs ?? 0) >= SLOW_TOOL_MS };
}

/**
 * Collapsed-step total: sums only tools whose latency was measured and
 * reports how many that was, so a partial sum never reads as the whole step.
 */
export function stepToolTime(entries: { toolLatencyMs?: number }[]): { totalMs: number; measured: number; label: string } | null {
  let totalMs = 0;
  let measured = 0;
  for (const e of entries) {
    if (typeof e.toolLatencyMs === "number" && Number.isFinite(e.toolLatencyMs) && e.toolLatencyMs >= 0) {
      totalMs += e.toolLatencyMs;
      measured++;
    }
  }
  if (!measured) return null;
  return { totalMs, measured, label: `tools ${formatToolDuration(totalMs)}` };
}
