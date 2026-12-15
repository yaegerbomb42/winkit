/**
 * VM persistence policy, shared by the settings UI, the agent lifecycle and the tests.
 *
 * - "persistent" keeps the VM container (and /workspace) across tasks; idle handling may
 *   pause it, but nothing is discarded.
 * - "reset" makes every task ephemeral: when a run ends the browser asks the daemon to
 *   remove the container. In Hosted VPS mode the tenant workspace is discarded too, so the
 *   next start is fresh enough to claim a warm standby slot; in Local mode only the VM is
 *   recreated and files under /workspace stay on the host.
 */

export type VmPersistence = "persistent" | "reset";
export type ComputeRoute = "local" | "vps";

export const VM_PERSISTENCE_DEFAULT: VmPersistence = "persistent";

export function normalizeVmPersistence(value: unknown): VmPersistence {
  return value === "reset" ? "reset" : "persistent";
}

export function vmPersistenceLabel(value: VmPersistence): string {
  return normalizeVmPersistence(value) === "reset" ? "Resets per task" : "Persistent";
}

export function vmPersistenceDescription(value: VmPersistence, mode: ComputeRoute): string {
  if (normalizeVmPersistence(value) === "persistent") return "The VM and /workspace stay alive between tasks (paused when idle).";
  return mode === "vps"
    ? "The VM is discarded after every task and the next run claims a fresh warm-pool slot."
    : "The VM is recreated after every task; files under /workspace stay on the host.";
}

export type VmPersistenceGate = { persistent: boolean; reset: boolean; reason?: string };

/**
 * Hosted VPS persistence (an always-on or paused container) is an admin-only
 * capability. Local VMs and the reset policy are always available.
 */
export function vmPersistenceGate({ mode, vpsAllowed }: { mode: ComputeRoute; vpsAllowed: boolean }): VmPersistenceGate {
  if (mode === "vps" && !vpsAllowed) return { persistent: false, reset: true, reason: "Hosted compute is admin-only — connect your own machine or local VM." };
  return { persistent: true, reset: true };
}

/** Coerces a saved choice to what the current account and compute route may actually use. */
export function effectiveVmPersistence(value: VmPersistence, gate: { mode: ComputeRoute; vpsAllowed: boolean }): VmPersistence {
  const wanted = normalizeVmPersistence(value);
  return wanted === "persistent" && !vmPersistenceGate(gate).persistent ? "reset" : wanted;
}

export type VmResetRequest = { path: "/vm/reset"; body: { force: true; ephemeral: true; discardWorkspace: boolean } };

/** The reset request sent when a task ends, or null when the VM should persist. */
export function vmResetRequest({ persistence, mode }: { persistence: VmPersistence; mode: ComputeRoute }): VmResetRequest | null {
  if (normalizeVmPersistence(persistence) !== "reset") return null;
  return { path: "/vm/reset", body: { force: true, ephemeral: true, discardWorkspace: mode === "vps" } };
}

/** Terminal run states end a task; paused runs stay resumable and are never reset. */
export function shouldResetAfterRun(persistence: VmPersistence, status: string): boolean {
  if (normalizeVmPersistence(persistence) !== "reset") return false;
  return status === "completed" || status === "error" || status === "stopped";
}
