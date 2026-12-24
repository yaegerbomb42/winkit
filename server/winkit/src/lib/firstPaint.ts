/**
 * First-paint declutter policy (James: minimal, friendly, no random text).
 *
 * The empty workspace used to paint the machinery before the task:
 * Mode/Autonomy/Reasoning/Verification controls, a checkpoints paragraph,
 * a no-steps timeline bar, a 3-card setup grid, and dash telemetry stats.
 * Baseline (empty/offline desktop, headless DOM count): 545 elements,
 * 75 buttons, 465 words. These helpers decide what earns first paint;
 * everything else is one tap away or appears when it carries real data.
 */

/** Empty checkpoints collapse to one quiet line; snapshots earn the panel. */
export function checkpointFirstPaint(turnCount: number): "quiet-line" | "panel" {
  return turnCount > 0 ? "panel" : "quiet-line";
}

/** CPU/RAM/Net/Disk only when the VM is on — no row of dashes while off. */
export function telemetryStatsVisible(vmOn: boolean): boolean {
  return vmOn;
}

/** Replay bar only when recorded steps exist to replay. */
export function timelineBarVisible(frameCount: number): boolean {
  return frameCount > 0;
}

export type SetupStepLike = { id: string; label: string; status: string };

/** The collapsed Get-set-up row names only the next step. */
export function nextSetupStep<T extends SetupStepLike>(items: readonly T[]): T | null {
  return items.find((i) => i.status === "active") ?? items.find((i) => i.status === "todo") ?? null;
}

const BEHAVIOR_ORDER = ["mode", "autonomy", "reasoning", "verification"] as const;

/**
 * One-line summary for the collapsed Behavior disclosure. Only picks the
 * user actually made are named; untouched controls stay "Defaults".
 */
export function behaviorSummary(picks: Record<string, string>): string {
  const chosen = BEHAVIOR_ORDER.map((id) => picks[id]).filter(Boolean);
  return chosen.length ? chosen.join(" · ") : "Defaults";
}
