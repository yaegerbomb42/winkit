/**
 * Dependency-closed eligibility + SHA-bound integration contract for the
 * swarm coordinator (Astra Worker 11).
 *
 * Individually green lanes do not prove their combination works, and a gate
 * result is only evidence for the exact commit it ran against. This module
 * owns the pure decisions: which lanes may integrate (dependency closure in
 * topological order, regardless of input order), and the shape of an
 * integration attempt (verified SHAs combined in a coordinator-owned
 * worktree, full gate on the combined result, target updated only when the
 * gate passes and the target identity is unchanged).
 */

export type IntegrationLane = {
  id: string;
  dependsOn: readonly string[];
  status: string;
  commitSha: string | null;
};

export type Eligibility = {
  /** Lane ids eligible to integrate, dependency-first. */
  order: string[];
  blockers: { laneId: string; reason: string }[];
};

/**
 * Dependency-closed eligibility: a lane is eligible only when it is itself
 * in `candidateIds` and every transitive dependency is already merged or
 * eligible earlier in topological order. A failed/blocked ancestor blocks
 * all downstream dependents no matter how the input array is ordered.
 */
export function dependencyClosedEligibility(
  lanes: readonly IntegrationLane[],
  candidateIds: ReadonlySet<string>,
  topoOrder: readonly string[],
): Eligibility {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const eligible = new Set<string>();
  const blockers: { laneId: string; reason: string }[] = [];
  for (const id of topoOrder) {
    if (!candidateIds.has(id)) continue;
    const lane = byId.get(id);
    if (!lane) continue;
    const unmet = lane.dependsOn.filter((d) => {
      const dep = byId.get(d);
      return !dep || (dep.status !== "merged" && !eligible.has(d));
    });
    if (unmet.length) {
      blockers.push({ laneId: id, reason: `dependencies not mergeable: ${unmet.join(", ")}` });
      continue;
    }
    eligible.add(id);
  }
  return { order: topoOrder.filter((id) => eligible.has(id)), blockers };
}

export type IntegrationAttempt = {
  /** Target branch HEAD the integration worktree was created from. */
  targetSha: string;
  /** Verified lane commit SHAs combined, in dependency order. */
  laneShas: { laneId: string; sha: string }[];
  /** Integration worktree path (coordinator-owned, always cleaned up). */
  worktree: string;
  branch: string;
  outcome: "merged" | "conflict" | "gate-failed" | "target-moved" | "error";
  detail: string;
};

const SHA_RE = /^[0-9a-f]{7,64}$/i;
export const isCommitSha = (value: unknown): value is string =>
  typeof value === "string" && SHA_RE.test(value);
