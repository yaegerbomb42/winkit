/**
 * Swarm dispatch client: the missing half of the swarm. The coordinator
 * (src/lib/swarm.ts) plans lanes, creates worktrees, gates and merges; the
 * daemon (FORGE RunRegistry) runs worktree-isolated runs concurrently.
 * This module connects them: it schedules ready lanes into isolated daemon
 * runs, polls them to completion, feeds finished lanes to the merge gate,
 * and redispatches gate repairs — honestly surfacing every serialization
 * the daemon imposes (cap, workspace-busy, provider-conflict) instead of
 * claiming parallelism that is not happening.
 *
 * Pure scheduler + injected seams, so the whole loop is unit-testable
 * without a daemon, a VM, or a provider.
 */
import type { SwarmLane, SwarmRun } from "./swarm";
import { worktreeIsolation, type RunIsolation } from "./daemon";

export type LaneDispatchState =
  | "waiting-deps"
  | "queued-cap"
  | "queued-provider"
  | "waiting-workspace"
  | "dispatching"
  | "running"
  | "gating"
  | "repairing"
  | "done"
  | "failed"
  | "blocked"
  | "cancelled"
  | "merged"
  | "paused";

export type LaneRuntime = {
  laneId: string;
  state: LaneDispatchState;
  daemonRunId: string | null;
  note: string;
  attempts: number;
};

export type SwarmDispatchSnapshot = {
  runId: string;
  lanes: LaneRuntime[];
  /** Lanes the daemon is executing right now (real parallelism, counted). */
  concurrent: number;
  cap: number;
  providerNote: string | null;
  finished: boolean;
};

/** Provider/model identity a lane wants; concurrent lanes must share one. */
export function laneProviderKey(lane: Pick<SwarmLane, "model">, sameModel: boolean): string {
  if (sameModel) return "active";
  const m = lane.model || ({} as SwarmLane["model"]);
  return [m.profileId || "", m.providerLabel || "", m.model || ""].join("|");
}

export function laneIsolation(run: Pick<SwarmRun, "id">, lane: Pick<SwarmLane, "id" | "worktreeRel" | "title">): RunIsolation {
  const rel = lane.worktreeRel.replace(/\\/g, "/").replace(/^\.?\//, "");
  return worktreeIsolation(`/workspace/${rel}`, `swarm ${run.id} · ${lane.id}`);
}

export function buildLanePrompt(run: Pick<SwarmRun, "goal">, lane: SwarmLane, repairPrompt?: string | null): string {
  const lines = [
    `You are lane "${lane.id}" (${lane.title}) of a parallel swarm working one goal. Other lanes run concurrently in their own worktrees — stay inside yours.`,
    "",
    "## Goal",
    run.goal,
    "",
    "## Your lane",
    lane.brief,
    "",
    "## Ownership scope (spec-lock: edits outside this scope are blocked at the merge gate)",
    ...(lane.scope.length ? lane.scope.map((s) => `- ${s}`) : ["- (no explicit scope; keep changes minimal and focused on your brief)"]),
    "",
    "Work only in your current directory. Verify your change (tests/build) before finishing. Do not merge, rebase, or touch other lanes' files.",
  ];
  if (repairPrompt) lines.push("", "## Repair required — the verification gate failed", repairPrompt);
  return lines.join("\n");
}

export function buildLaneRunBody(
  runBody: Record<string, unknown>,
  run: Pick<SwarmRun, "id" | "goal">,
  lane: SwarmLane,
  repairPrompt?: string | null,
  opts: { sameModel?: boolean; knownProfileIds?: ReadonlySet<string> } = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...runBody,
    prompt: buildLanePrompt(run, lane, repairPrompt),
    isolation: laneIsolation(run, lane),
  };
  if (opts.sameModel === false) {
    // The lane's own provider/model must reach execution, not just grouping.
    const profileId = lane.model?.profileId;
    if (!profileId) {
      throw new Error(
        `lane "${lane.id}" wants ${lane.model?.providerLabel || "a different provider"}/${lane.model?.model || "?"} but has no provider profile configured`,
      );
    }
    if (opts.knownProfileIds && !opts.knownProfileIds.has(profileId)) {
      throw new Error(`lane "${lane.id}" provider profile "${profileId}" is not configured`);
    }
    const provider = { ...((runBody.provider as Record<string, unknown>) ?? {}) };
    provider.profileId = profileId;
    if (lane.model.model) provider.model = lane.model.model;
    provider.apiKey = "";
    body.provider = provider;
  }
  return body;
}

const TERMINAL: ReadonlySet<SwarmLane["status"]> = new Set(["done", "failed", "cancelled", "merged"]);

/**
 * Which queued lanes may dispatch right now. Dependencies must be done or
 * merged; at most `cap` lanes run at once; lanes wanting a different
 * provider/model than the active group queue (daemon gateway limit).
 */
export function planDispatch(
  run: Pick<SwarmRun, "lanes" | "maxVerifyRetries">,
  opts: { cap: number; runningLaneIds: ReadonlySet<string>; sameModel: boolean },
): { dispatch: string[]; states: Map<string, { state: LaneDispatchState; note: string }>; providerNote: string | null } {
  const byId = new Map(run.lanes.map((l) => [l.id, l]));
  const states = new Map<string, { state: LaneDispatchState; note: string }>();
  const running = run.lanes.filter((l) => opts.runningLaneIds.has(l.id));
  const activeKey = running.length ? laneProviderKey(running[0], opts.sameModel) : null;
  let slots = Math.max(0, opts.cap - running.length);
  const dispatch: string[] = [];
  let chosenKey = activeKey;
  let providerNote: string | null = null;

  for (const lane of run.lanes) {
    if (TERMINAL.has(lane.status)) {
      states.set(lane.id, {
        state: lane.status === "done" ? "done" : lane.status === "merged" ? "merged" : lane.status === "cancelled" ? "cancelled" : "failed",
        note: lane.error || "",
      });
      continue;
    }
    if (opts.runningLaneIds.has(lane.id)) {
      states.set(lane.id, { state: "running", note: "" });
      continue;
    }
    if (lane.status === "running" && !opts.runningLaneIds.has(lane.id)) {
      states.set(lane.id, {
        state: "blocked",
        note: lane.daemonRunId
          ? "reconciling persisted daemon run before any redispatch"
          : "lane is marked running without a daemon run id; refusing to redispatch blindly",
      });
      continue;
    }
    if (lane.status === "paused") {
      states.set(lane.id, { state: "paused", note: "" });
      continue;
    }
    if (lane.status === "blocked-by-gate" && (!lane.repairPrompt || lane.repairAttempts >= run.maxVerifyRetries)) {
      states.set(lane.id, { state: "blocked", note: lane.error || "blocked by verification gate" });
      continue;
    }
    const unmet = lane.dependsOn.filter((d) => {
      const dep = byId.get(d);
      return !dep || (dep.status !== "done" && dep.status !== "merged");
    });
    if (unmet.length) {
      const depFailed = unmet.some((d) => byId.get(d)?.status === "failed" || byId.get(d)?.status === "cancelled");
      states.set(lane.id, {
        state: depFailed ? "blocked" : "waiting-deps",
        note: depFailed ? `dependency ${unmet.join(", ")} did not complete` : `waiting on ${unmet.join(", ")}`,
      });
      continue;
    }
    const key = laneProviderKey(lane, opts.sameModel);
    if (chosenKey === null) chosenKey = key;
    if (key !== chosenKey) {
      providerNote =
        "Lanes with different provider/model configs cannot run concurrently (daemon gateway routes per workspace); they queue until the active group finishes, or enable same-model to parallelize all lanes.";
      states.set(lane.id, { state: "queued-provider", note: "queued: different provider/model than active lanes" });
      continue;
    }
    if (slots <= 0) {
      states.set(lane.id, { state: "queued-cap", note: `queued: concurrency cap (${opts.cap}) reached` });
      continue;
    }
    slots--;
    dispatch.push(lane.id);
    states.set(lane.id, {
      state: lane.status === "blocked-by-gate" ? "repairing" : "dispatching",
      note: lane.status === "blocked-by-gate" ? "redispatching gate repair" : "",
    });
  }
  return { dispatch, states, providerNote };
}

export type SwarmDispatchDeps = {
  /** POST /api/swarm/[runId] action; returns updated run. */
  swarmAction: (runId: string, action: string, laneId?: string, extra?: Record<string, unknown>) => Promise<SwarmRun>;
  /** Start a detached daemon run; mirrors startDetachedRun + error code. */
  startRun: (body: Record<string, unknown>) => Promise<{ ok: boolean; status: number; runId?: string; error?: string; code?: string }>;
  runStatus: (runId: string) => Promise<{ status: string } | null>;
  stopRun: (runId: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  onSnapshot?: (snap: SwarmDispatchSnapshot) => void;
};

export type SwarmDispatchOptions = {
  cap?: number;
  sameModel?: boolean;
  pollMs?: number;
  /** Consecutive 409 waits before surfacing as blocked (workspace-busy etc.). */
  maxConflictWaits?: number;
  /** Consecutive unknown daemon statuses before a lane is surfaced blocked. */
  maxStatusMisses?: number;
  /** Provider profile ids that actually exist; lane profiles checked against it. */
  knownProfileIds?: ReadonlySet<string>;
};

/**
 * Drives one swarm run to completion: dispatch ready lanes concurrently,
 * poll, gate finished lanes, redispatch repairs, repeat. A lane crash,
 * timeout, or 409 never wedges the others.
 */
export class SwarmDispatcher {
  private deps: SwarmDispatchDeps;
  private runBody: Record<string, unknown>;
  private cap: number;
  private sameModel: boolean;
  private pollMs: number;
  private maxConflictWaits: number;
  private maxStatusMisses: number;
  private knownProfileIds?: ReadonlySet<string>;
  private statusMisses = new Map<string, number>();
  private active = new Map<string, string>(); // laneId -> daemonRunId
  private notes = new Map<string, string>();
  private stopped = false;
  run: SwarmRun;

  constructor(run: SwarmRun, runBody: Record<string, unknown>, deps: SwarmDispatchDeps, opts: SwarmDispatchOptions = {}) {
    this.run = run;
    this.runBody = runBody;
    this.deps = deps;
    this.cap = Math.min(8, Math.max(1, Math.floor(opts.cap ?? 3)));
    this.sameModel = opts.sameModel !== false;
    this.pollMs = opts.pollMs ?? 4000;
    this.maxConflictWaits = opts.maxConflictWaits ?? 90;
    this.maxStatusMisses = Math.max(1, Math.floor(opts.maxStatusMisses ?? 5));
    this.knownProfileIds = opts.knownProfileIds;
    // Reload recovery: lanes persisted as running with a daemon run id are
    // reconciled by polling that run — never redispatched as new work.
    for (const lane of run.lanes) {
      if (lane.status === "running" && lane.daemonRunId) this.active.set(lane.id, lane.daemonRunId);
    }
  }

  stop(): void {
    this.stopped = true;
  }

  async stopLane(laneId: string): Promise<void> {
    const daemonRunId = this.active.get(laneId);
    if (daemonRunId) {
      await this.deps.stopRun(daemonRunId).catch(() => {});
      this.active.delete(laneId);
    }
    this.run = await this.deps.swarmAction(this.run.id, "cancel", laneId);
    this.emit();
  }

  private snapshot(finished = false): SwarmDispatchSnapshot {
    const plan = planDispatch(this.run, {
      cap: this.cap,
      runningLaneIds: new Set(this.active.keys()),
      sameModel: this.sameModel,
    });
    return {
      runId: this.run.id,
      cap: this.cap,
      concurrent: this.active.size,
      providerNote: plan.providerNote,
      finished,
      lanes: this.run.lanes.map((lane) => {
        const planned = plan.states.get(lane.id);
        return {
          laneId: lane.id,
          state: this.active.has(lane.id) ? "running" : planned?.state ?? "queued-cap",
          daemonRunId: this.active.get(lane.id) ?? lane.daemonRunId,
          note: this.notes.get(lane.id) || planned?.note || lane.error || "",
          attempts: lane.repairAttempts,
        };
      }),
    };
  }

  private emit(finished = false): void {
    this.deps.onSnapshot?.(this.snapshot(finished));
  }

  async runToCompletion(): Promise<SwarmDispatchSnapshot> {
    let conflictWaits = 0;
    for (;;) {
      if (this.stopped) break;
      const plan = planDispatch(this.run, {
        cap: this.cap,
        runningLaneIds: new Set(this.active.keys()),
        sameModel: this.sameModel,
      });
      let dispatched = 0;
      let conflict: string | null = null;
      for (const laneId of plan.dispatch) {
        const lane = this.run.lanes.find((l) => l.id === laneId)!;
        const repair = lane.status === "blocked-by-gate" ? lane.repairPrompt : null;
        let body: Record<string, unknown>;
        try {
          body = buildLaneRunBody(this.runBody, this.run, lane, repair, {
            sameModel: this.sameModel,
            knownProfileIds: this.knownProfileIds,
          });
        } catch (e) {
          this.run = await this.deps.swarmAction(this.run.id, "fail", laneId, {
            error: e instanceof Error ? e.message : String(e),
          });
          continue;
        }
        const res = await this.deps.startRun(body);
        if (res.ok && res.runId) {
          this.active.set(laneId, res.runId);
          this.notes.delete(laneId);
          dispatched++;
          try {
            this.run = await this.deps.swarmAction(this.run.id, "dispatch", laneId, {
              daemonRunId: res.runId,
              repair: !!repair,
            });
          } catch {
            // Launched but not recorded: retry once, else stop the orphaned
            // run rather than leaving unowned work executing.
            try {
              this.run = await this.deps.swarmAction(this.run.id, "dispatch", laneId, {
                daemonRunId: res.runId,
                repair: !!repair,
              });
            } catch (e) {
              await this.deps.stopRun(res.runId).catch(() => {});
              this.active.delete(laneId);
              dispatched--;
              this.notes.set(laneId, "dispatch could not be recorded; launched run stopped");
              this.run = await this.deps
                .swarmAction(this.run.id, "fail", laneId, {
                  error: `dispatch persistence failed: ${e instanceof Error ? e.message : String(e)}`,
                })
                .catch(() => this.run);
            }
          }
        } else if (res.status === 409) {
          conflict = res.code || "conflict";
          this.notes.set(
            laneId,
            conflict === "workspace-busy"
              ? "waiting: a workspace run is active; swarm lanes start when it finishes"
              : conflict === "provider-conflict"
                ? "waiting: provider/model differs from an active run (gateway limit)"
                : `waiting: daemon busy (${res.error || "409"})`,
          );
        } else {
          this.run = await this.deps.swarmAction(this.run.id, "fail", laneId, {
            error: res.error || `daemon rejected lane start (${res.status})`,
          });
        }
      }
      this.emit();

      if (!this.active.size) {
        const anyActionable = plan.dispatch.length > 0 || [...plan.states.values()].some((s) =>
          ["queued-cap", "queued-provider", "waiting-deps", "dispatching", "repairing"].includes(s.state),
        );
        if (!anyActionable) break;
        if (conflict) {
          if (++conflictWaits > this.maxConflictWaits) {
            for (const laneId of plan.dispatch) {
              this.run = await this.deps.swarmAction(this.run.id, "fail", laneId, {
                error: `could not start lane: daemon stayed busy (${conflict})`,
              });
            }
            break;
          }
          await this.deps.sleep(this.pollMs);
          continue;
        }
        // Queued only behind deps/provider with nothing running: next loop
        // picks the next provider group; deps-blocked lanes are terminal-ish.
        if (!dispatched) break;
      } else {
        conflictWaits = 0;
      }

      await this.deps.sleep(this.pollMs);
      // Poll active lanes; finish each independently.
      for (const [laneId, daemonRunId] of [...this.active.entries()]) {
        const st = await this.deps.runStatus(daemonRunId).catch(() => null);
        if (!st) {
          const misses = (this.statusMisses.get(laneId) ?? 0) + 1;
          this.statusMisses.set(laneId, misses);
          if (misses >= this.maxStatusMisses) {
            this.active.delete(laneId);
            this.statusMisses.delete(laneId);
            this.notes.set(laneId, "daemon run status unavailable; lane blocked, not redispatched");
            this.run = await this.deps.swarmAction(this.run.id, "fail", laneId, {
              error: `daemon run ${daemonRunId} status unavailable after ${misses} checks; not redispatched`,
            });
          }
          continue;
        }
        this.statusMisses.delete(laneId);
        if (st.status === "running" || st.status === "paused") continue;
        this.active.delete(laneId);
        if (st.status === "completed") {
          this.notes.set(laneId, "running verification gate…");
          this.emit();
          this.run = await this.deps.swarmAction(this.run.id, "complete", laneId);
          const lane = this.run.lanes.find((l) => l.id === laneId);
          if (lane?.status === "blocked-by-gate" && lane.repairPrompt && lane.repairAttempts < this.run.maxVerifyRetries) {
            this.notes.set(laneId, "gate failed; repair queued");
          } else if (lane?.status === "blocked-by-gate") {
            this.notes.set(laneId, lane.error || "blocked by verification gate");
          } else {
            this.notes.delete(laneId);
          }
        } else {
          this.run = await this.deps.swarmAction(this.run.id, "fail", laneId, {
            error: `lane run ${st.status}`,
          });
        }
      }
      this.emit();
    }
    const snap = this.snapshot(true);
    this.deps.onSnapshot?.(snap);
    return snap;
  }
}
