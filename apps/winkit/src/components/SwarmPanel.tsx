"use client";

/**
 * Swarm panel: launch parallel worktree lanes and watch them run truly
 * concurrently (FORGE daemon multi-run). Objective → lane plan with
 * ownership scopes → dispatch → swimlanes with per-lane state/runId/stop →
 * dependency-ordered, gate-passed-only merge. Serialization the daemon
 * imposes (cap, workspace-busy, provider-conflict) is shown, not hidden.
 */

import { GitMerge, Play, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildAutonomousRunBody } from "@/lib/autonomous";
import { daemonRunStatus, post, startDetachedRun, type DaemonState } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import type { SwarmLanePlan, SwarmRun } from "@/lib/swarm";
import { SwarmDispatcher, type SwarmDispatchSnapshot } from "@/lib/swarmClient";

type PlanResponse = { lanes: SwarmLanePlan[]; overlaps: { a: string; b: string; scope: string }[] };

async function swarmApi<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const r = await fetch(path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error || `swarm request failed (${r.status})`);
  return j;
}

const STATE_LABEL: Record<string, string> = {
  "waiting-deps": "waiting",
  "queued-cap": "queued",
  "queued-provider": "queued · provider",
  "waiting-workspace": "waiting · workspace busy",
  dispatching: "starting",
  running: "running",
  gating: "gating",
  repairing: "repairing",
  done: "done ✓",
  failed: "failed",
  blocked: "blocked",
  cancelled: "cancelled",
  merged: "merged ✓",
  paused: "paused",
};

export function SwarmPanel({ state }: { state: DaemonState | null }) {
  const [goal, setGoal] = useState("");
  const [laneCount, setLaneCount] = useState(3);
  const [sameModel, setSameModel] = useState(true);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [run, setRun] = useState<SwarmRun | null>(null);
  const [snap, setSnap] = useState<SwarmDispatchSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dispatcher = useRef<SwarmDispatcher | null>(null);
  const workspaceId = getSettings().workspaceId || "default";
  const cap = state?.maxConcurrentRuns ?? 3;

  useEffect(() => () => dispatcher.current?.stop(), []);

  const preview = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setPlan(await swarmApi<PlanResponse>("/api/swarm", { action: "plan", goal, laneCount, workspaceId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [goal, laneCount, workspaceId]);

  const dispatch = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const created = await swarmApi<{ run: SwarmRun }>("/api/swarm", {
        action: "create",
        goal,
        lanes: plan?.lanes,
        laneCount,
        workspaceId,
      });
      setRun(created.run);
      const s = getSettings();
      const runBody = await buildAutonomousRunBody(s);
      const d = new SwarmDispatcher(
        created.run,
        runBody,
        {
          swarmAction: async (runId, action, laneId, extra) => {
            const r = await swarmApi<{ run: SwarmRun }>(`/api/swarm/${runId}`, {
              action,
              laneId,
              workspaceId,
              ...extra,
            });
            setRun(r.run);
            return r.run;
          },
          startRun: (body) => startDetachedRun(s, body),
          runStatus: (runId) => daemonRunStatus(s, runId),
          stopRun: async (runId) => {
            await post(s, `/runs/${runId}/stop`);
          },
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          onSnapshot: setSnap,
        },
        { cap, sameModel },
      );
      dispatcher.current = d;
      await d.runToCompletion();
      setRun(d.run);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [goal, laneCount, plan, workspaceId, cap, sameModel]);

  const merge = useCallback(async () => {
    if (!run) return;
    setBusy(true);
    setError("");
    try {
      const r = await swarmApi<{ run: SwarmRun }>(`/api/swarm/${run.id}`, { action: "merge", workspaceId });
      setRun(r.run);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [run, workspaceId]);

  const laneState = (laneId: string) => snap?.lanes.find((l) => l.laneId === laneId);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[12px]">
      <div>
        <div className="text-[13px] font-medium">Swarm</div>
        <p className="mt-0.5 text-white/50">
          Parallel lanes in isolated worktrees, up to {cap} at once. Same provider/model lanes run truly
          concurrently; gate-passed lanes merge in dependency order.
        </p>
      </div>
      <textarea
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        placeholder="Goal to split across lanes…"
        rows={3}
        className="w-full resize-none rounded-xl border border-white/10 bg-white/[0.03] p-2.5 outline-none placeholder:text-white/30"
      />
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-white/60">
          Lanes
          <select
            value={laneCount}
            onChange={(e) => setLaneCount(Number(e.target.value))}
            className="rounded-lg border border-white/10 bg-white/[0.03] px-1.5 py-1"
          >
            {[2, 3, 4].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 text-white/60" title="All lanes use the active model so they can run concurrently">
          <input type="checkbox" checked={sameModel} onChange={(e) => setSameModel(e.target.checked)} />
          Same model (parallel)
        </label>
        <button type="button" className="neo-btn h-7 rounded-lg px-2.5 text-[11px]" disabled={busy || !goal.trim()} onClick={preview}>
          Preview lanes
        </button>
        <button
          type="button"
          className="neo-btn h-7 gap-1 rounded-lg px-2.5 text-[11px]"
          disabled={busy || !goal.trim()}
          onClick={dispatch}
        >
          <Play size={11} /> Dispatch
        </button>
      </div>
      {error && <div className="rounded-xl border border-red-400/20 bg-red-400/[0.06] p-2.5 text-red-200">{error}</div>}
      {plan && !run && (
        <div className="flex flex-col gap-1.5">
          {plan.lanes.map((lane) => (
            <div key={lane.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2.5">
              <div className="font-medium">{lane.title}</div>
              <div className="mt-0.5 text-white/50">{lane.brief}</div>
              <div className="mt-1 font-mono text-[10.5px] text-white/40">
                owns: {lane.scope.join(", ") || "—"}
                {lane.dependsOn.length ? ` · after ${lane.dependsOn.join(", ")}` : ""}
              </div>
            </div>
          ))}
          {plan.overlaps.length > 0 && (
            <div className="text-amber-200/80">
              Scope overlaps ({plan.overlaps.map((o) => `${o.a}∩${o.b}`).join(", ")}) — merge will block if both lanes edit the shared scope.
            </div>
          )}
        </div>
      )}
      {run && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-white/60">
            <span>
              {run.id} · {run.status}
              {snap && snap.concurrent > 0 ? ` · ${snap.concurrent} running concurrently` : ""}
            </span>
            <button type="button" className="neo-btn h-7 gap-1 rounded-lg px-2.5 text-[11px]" disabled={busy} onClick={merge}>
              <GitMerge size={11} /> Merge gate-passed
            </button>
          </div>
          {snap?.providerNote && <div className="text-amber-200/80">{snap.providerNote}</div>}
          {run.lanes.map((lane) => {
            const rt = laneState(lane.id);
            const label = rt ? STATE_LABEL[rt.state] || rt.state : lane.status;
            return (
              <div key={lane.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium">{lane.title}</span>
                  <span className="flex flex-none items-center gap-1.5">
                    <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10.5px] text-white/70">{label}</span>
                    {rt?.state === "running" && (
                      <button
                        type="button"
                        className="neo-btn h-6 gap-1 rounded-lg px-2 text-[10.5px]"
                        onClick={() => void dispatcher.current?.stopLane(lane.id)}
                      >
                        <Square size={10} /> Stop
                      </button>
                    )}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[10.5px] text-white/40">
                  {lane.branch}
                  {rt?.daemonRunId ? ` · run ${rt.daemonRunId}` : ""}
                  {lane.diff.files.length ? ` · ${lane.diff.files.length} files +${lane.diff.insertions}/−${lane.diff.deletions}` : ""}
                </div>
                {(rt?.note || lane.error) && <div className="mt-1 text-white/50">{rt?.note || lane.error}</div>}
              </div>
            );
          })}
          {run.mergeReport && (
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2.5 text-white/70">
              {run.mergeReport.message}
              {run.mergeReport.blocked.map((b) => (
                <div key={b.laneId} className="text-white/50">{b.laneId}: {b.reason}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
