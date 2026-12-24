"use client";
import { apiPath } from "@/lib/apiBase";

import { ChevronDown, ChevronRight, Download, GitBranch, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  advanceStep,
  clampStep,
  deriveMarkers,
  diffRange,
  fmtLatency,
  fmtTokens,
  forkPayload,
  forkedSessionId,
  shapeDiff,
  shapeTimeline,
  timelineFromSessionTimeline,
  type StepDiff,
  type Timeline,
} from "@/lib/timeTravel";
import { WinkitPersistenceClient } from "@/lib/storage";
import { forkRestoreBody, forkRestoreInstruction, type ForkRestoreInstruction } from "@/lib/checkpointFork";
import { daemonBase } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";

const PLAY_MS = 900;

type BarMode = "loading" | "server" | "local" | "unavailable";

/**
 * Time-travel scrubber for one session: play/pause step-through, draggable
 * slider with checkpoint/error markers, frame readout, compact diff drawer
 * (previous step → current), redacted trace export, and "Fork from here".
 * Data comes from /api/timeline/[sessionId]; when that is unavailable
 * (IndexedDB local mode) the timeline is shaped from the locally stored
 * session instead of vanishing — fields the local store never recorded stay
 * null, and with no recorded steps at all the bar shows a quiet honest state.
 */
export function TimeTravelBar(props: {
  sessionId: string | null;
  /** Selects the forked session (Workspace passes agent.switchSession). */
  onOpenSession?: (id: string) => void;
}) {
  if (!props.sessionId) return null;
  // Keyed by session: switching sessions resets scrubber state wholesale.
  return <TimeTravelBarInner key={props.sessionId} sessionId={props.sessionId} onOpenSession={props.onOpenSession} />;
}

function TimeTravelBarInner({
  sessionId,
  onOpenSession,
}: {
  sessionId: string;
  onOpenSession?: (id: string) => void;
}) {
  const [client] = useState(() => new WinkitPersistenceClient());
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [mode, setMode] = useState<BarMode>("loading");
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diff, setDiff] = useState<StepDiff | null>(null);
  const [diffState, setDiffState] = useState<"idle" | "loading" | "error">("idle");
  const [forkState, setForkState] = useState<"idle" | "busy" | "error">("idle");
  const [forkedId, setForkedId] = useState<string | null>(null);
  const [restore, setRestore] = useState<{
    state: "idle" | "restoring" | "restored" | "pending";
    filesRestored?: number;
    instruction: ForkRestoreInstruction | null;
  }>({ state: "idle", filesRestored: undefined, instruction: null });
  const diffKey = useRef("");
  const indexRef = useRef(0);
  useEffect(() => { indexRef.current = index; }, [index]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch(apiPath(`/api/timeline/${encodeURIComponent(sessionId)}`), { credentials: "same-origin", cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        if (cancelled) return;
        const shaped = shapeTimeline(j);
        setTimeline(shaped);
        setIndex(Math.max(0, shaped.frames.length - 1));
        setMode("server");
      } catch {
        // Offline / route unavailable: shape the timeline from the locally stored
        // session (frames from local entries, lineage from the local store) rather
        // than hiding the bar. Unrecorded fields stay null.
        const local = await client.getTimeline(sessionId).catch(() => null);
        if (cancelled) return;
        if (local) {
          setTimeline(timelineFromSessionTimeline(local));
          setIndex(Math.max(0, local.frames.length - 1));
          setMode("local");
        } else {
          setMode("unavailable");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, client]);

  const frames = useMemo(() => timeline?.frames ?? [], [timeline]);
  const frame = frames[clampStep(index, frames.length)] ?? null;
  const markers = useMemo(() => deriveMarkers(frames), [frames]);

  const loadDiff = useCallback(
    async (atIndex: number) => {
      const range = diffRange(frames, atIndex);
      if (!range) return;
      const key = `${sessionId}:${range.from}:${range.to}`;
      if (diffKey.current === key && diff) return;
      diffKey.current = key;
      setDiffState("loading");
      if (mode === "local") {
        // No shadow repo in the browser: only the recorded checkpoint summary
        // (refs + counts) is shown, never fabricated file bodies.
        try {
          const d = await client.getStepDiff(sessionId, range.from, range.to);
          setDiff(
            shapeDiff(
              d
                ? {
                    files: d.files.map((f) => ({ path: f.path, status: f.status, insertions: f.insertions, deletions: f.deletions })),
                    unified: d.unifiedDiff,
                    summary: d.summary,
                  }
                : null,
            ),
          );
          setDiffState("idle");
        } catch {
          setDiffState("error");
        }
        return;
      }
      try {
        const r = await fetch(
          apiPath(`/api/timeline/${encodeURIComponent(sessionId)}/diff?from=${range.from}&to=${range.to}`),
          { credentials: "same-origin", cache: "no-store" },
        );
        if (!r.ok) throw new Error(String(r.status));
        setDiff(shapeDiff(await r.json()));
        setDiffState("idle");
      } catch {
        setDiffState("error");
      }
    },
    [sessionId, frames, diff, mode, client],
  );

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      // Side effects live outside the state updater: updaters must stay pure
      // (StrictMode double-invokes them, which double-fired loadDiff).
      const next = advanceStep(indexRef.current, frames.length);
      indexRef.current = next.step;
      setIndex(next.step);
      if (next.done) setPlaying(false);
      if (diffOpen) void loadDiff(next.step);
    }, PLAY_MS);
    return () => clearInterval(t);
  }, [playing, frames.length, diffOpen, loadDiff]);

  /** Materializes the fork's checkpoint into the child workspace via the daemon. */
  const runForkRestore = useCallback(async (instruction: ForkRestoreInstruction): Promise<{ ok: boolean; filesRestored?: number }> => {
    const s = getSettings();
    const r = await fetch(`${daemonBase(s)}/workspace/fork-restore`, {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/json",
        "x-winkit-workspace": instruction.workspaceId,
        ...(s.daemonToken ? { authorization: `Bearer ${s.daemonToken}` } : {}),
      },
      body: JSON.stringify(forkRestoreBody(instruction)),
      cache: "no-store",
    }).catch(() => null);
    if (!r || !r.ok) return { ok: false };
    const j = (await r.json().catch(() => null)) as { event?: unknown; filesRestored?: unknown } | null;
    if (!j || (j.event !== "fork-restore" && typeof j.filesRestored !== "number")) return { ok: false };
    return { ok: true, filesRestored: typeof j.filesRestored === "number" ? j.filesRestored : undefined };
  }, []);

  /**
   * Re-authorizes the fork's restore from the server-side record (never the
   * client) and materializes the checkpoint into the child workspace. The
   * forked session only opens once its historical files exist.
   */
  const restoreForked = async (childId: string): Promise<"restored" | "pending" | "idle"> => {
    try {
      const r = await fetch(apiPath(`/api/timeline/${encodeURIComponent(childId)}/fork/restore`), {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!r.ok) return "idle";
      const j = (await r.json().catch(() => null)) as { restore?: { status?: unknown; targetSha?: unknown; workspaceId?: unknown; parentWorkspaceId?: unknown } } | null;
      const rs = j?.restore ?? null;
      if (!rs || rs.status === "no-checkpoint") return "idle";
      const instruction = forkRestoreInstruction({
        targetSha: typeof rs.targetSha === "string" ? rs.targetSha : "",
        workspaceId: typeof rs.workspaceId === "string" ? rs.workspaceId : "",
        parentWorkspaceId: typeof rs.parentWorkspaceId === "string" ? rs.parentWorkspaceId : "",
      });
      if (!instruction) return "idle";
      setRestore({ state: "restoring", instruction });
      const out = await runForkRestore(instruction);
      if (out.ok) {
        setRestore({ state: "restored", filesRestored: out.filesRestored, instruction });
        return "restored";
      }
      setRestore({ state: "pending", instruction });
      return "pending";
    } catch {
      return "idle";
    }
  };

  const retryRestore = async () => {
    const instruction = restore.instruction;
    if (!instruction) return;
    setRestore({ state: "restoring", instruction });
    const out = await runForkRestore(instruction);
    if (out.ok) setRestore({ state: "restored", filesRestored: out.filesRestored, instruction });
    else setRestore({ state: "pending", instruction });
  };

  // Quiet honest states instead of vanishing: offline with nothing (recorded)
  // locally for this session.
  if (mode === "unavailable") {
    return (
      <section aria-label="Session time travel" className="glass mt-2.5 flex-none rounded-[18px] px-3.5 py-2.5">
        <div className="font-mono text-[10.5px] text-white/35">
          Timeline unavailable — this session has no recorded steps on this device.
        </div>
      </section>
    );
  }
  if (mode === "local" && (!timeline || !frames.length)) {
    return (
      <section aria-label="Session time travel" className="glass mt-2.5 flex-none rounded-[18px] px-3.5 py-2.5">
        <div className="font-mono text-[10.5px] text-white/35">
          {timeline ? "No recorded steps on this device yet — replay and fork appear as the agent records turns." : "Loading local timeline…"}
        </div>
      </section>
    );
  }

  if (!timeline || !frames.length || !frame) return null;

  const atEnd = index >= frames.length - 1;
  const togglePlay = () => {
    if (!playing && atEnd) setIndex(0);
    setPlaying((p) => !p);
  };

  const fork = async () => {
    setForkState("busy");
    setRestore({ state: "idle", filesRestored: undefined, instruction: null });
    try {
      let id: string | null = null;
      if (mode !== "local") {
        const r = await fetch(apiPath(`/api/timeline/${encodeURIComponent(sessionId)}/fork`), {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(forkPayload(frame)),
        });
        if (r.ok) id = forkedSessionId(await r.json().catch(() => null));
        if (r.ok && id) {
          // Restore before opening: the child must materialize its exact
          // historical files first; a pending daemon keeps it closed.
          const outcome = await restoreForked(id);
          setForkState("idle");
          if (outcome === "pending") {
            setForkedId(id);
            return;
          }
        }
      }
      if (!id) {
        // Offline (or the route refused): fork through the persistence
        // primitives, which write a local child with lineage and copied history.
        const child = await client.forkFromStep(sessionId, frame.stepIndex).catch(() => null);
        id = child?.id ?? null;
      }
      setForkState("idle");
      if (id && onOpenSession) onOpenSession(id);
      else if (id) setForkedId(id);
      else setForkState("error");
    } catch {
      setForkState("error");
    }
  };

  return (
    <section aria-label="Session time travel" className="glass mt-2.5 flex-none rounded-[18px] px-3.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          onClick={togglePlay}
          className="neo-btn flex h-8 w-8 flex-none items-center justify-center rounded-full"
          aria-label={playing ? "Pause replay" : "Play replay"}
          title={playing ? "Pause" : atEnd ? "Replay from step 1" : "Play"}
        >
          {playing ? <Pause size={13} /> : <Play size={13} className="translate-x-px" />}
        </button>

        <div className="relative min-w-0 flex-1">
          <input
            type="range"
            min={0}
            max={frames.length - 1}
            step={1}
            value={clampStep(index, frames.length)}
            onChange={(e) => {
              setPlaying(false);
              const next = clampStep(Number(e.target.value), frames.length);
              setIndex(next);
              if (diffOpen) void loadDiff(next);
            }}
            className="w-full accent-teal-300"
            aria-label={`Step ${index + 1} of ${frames.length}`}
          />
          <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2" aria-hidden>
            {markers.map((m) => (
              <i
                key={`${m.kind}:${m.index}`}
                className="dot absolute -translate-x-1/2"
                style={{
                  left: `${m.leftPct}%`,
                  color: m.kind === "error" ? "rgb(248 113 113)" : "rgb(94 234 212 / 0.9)",
                }}
              />
            ))}
          </div>
        </div>

        <span className="flex-none font-mono text-[11px] tabular-nums text-white/50">
          {index + 1}<span className="text-white/25">/{frames.length}</span>
        </span>

        <button
          onClick={() => {
            setDiffOpen((o) => !o);
            if (!diffOpen) void loadDiff(index);
          }}
          className="neo-btn flex h-8 flex-none items-center gap-1 rounded-full px-3 text-[12px] font-medium"
          aria-expanded={diffOpen}
          title="Diff from the previous step"
        >
          {diffOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Diff
        </button>
        {mode !== "local" && (
          <a
            href={`/api/timeline/${encodeURIComponent(sessionId)}/export`}
            download
            className="neo-btn flex h-8 w-8 flex-none items-center justify-center rounded-full"
            aria-label="Export redacted replay trace"
            title="Export redacted replay trace"
          >
            <Download size={13} />
          </a>
        )}
        <button
          onClick={() => void fork()}
          disabled={forkState === "busy"}
          className="flex h-8 flex-none items-center gap-1.5 rounded-full border border-teal-300/35 bg-teal-300/[0.08] px-3.5 text-[12px] font-medium text-white transition hover:bg-teal-300/[0.14] disabled:opacity-40"
          title={`Fork a new session from step ${frame.stepIndex} — this session stays intact`}
        >
          <GitBranch size={12} /> {forkState === "busy" ? "Forking…" : "Fork from here"}
        </button>
      </div>

      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-white/45">
        <span className={frame.status === "error" || frame.status === "failed" ? "text-red-300/90" : "text-white/70"}>
          {frame.actionType}
        </span>
        {frame.model && <span className="max-w-44 truncate" title={frame.model}>{frame.model}</span>}
        <span>{fmtLatency(frame.latencyMs)}</span>
        <span>
          {fmtTokens(frame.inputTokens)}<span className="text-white/25">→</span>{fmtTokens(frame.outputTokens)} tok
        </span>
        {frame.filesTouched.length > 0 && (
          <span className="min-w-0 truncate" title={frame.filesTouched.join("\n")}>
            {frame.filesTouched.length} file{frame.filesTouched.length === 1 ? "" : "s"}
          </span>
        )}
        {frame.checkpointRef && <span className="text-teal-200/70">checkpoint {frame.checkpointRef.slice(0, 8)}</span>}
        {mode === "local" && <span className="text-white/30" title="Built from locally stored data (server offline)">local</span>}
        <span className="flex-1" />
        <span className="text-white/30">
          {fmtTokens(timeline.stats.totalInputTokens + timeline.stats.totalOutputTokens)} tok · {fmtLatency(timeline.stats.totalLatencyMs)} total
        </span>
        {timeline.lineage.parentSessionId && (
          <span className="text-white/35">
            forked{timeline.lineage.forkedFromStep !== null ? ` at step ${timeline.lineage.forkedFromStep}` : ""}
          </span>
        )}
        {timeline.lineage.children.length > 0 && (
          <span className="text-white/35" title={timeline.lineage.children.map((c) => c.sessionId).join(", ")}>
            {timeline.lineage.children.length} fork{timeline.lineage.children.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {forkState === "error" && <div className="mt-1 font-mono text-[10.5px] text-red-300/80">Fork failed — try again.</div>}
      {forkedId && (
        <div className="mt-1 font-mono text-[10.5px] text-teal-200/80">
          Forked session created — open it from Sessions.
        </div>
      )}
      {restore.state === "restoring" && (
        <div className="mt-1 font-mono text-[10.5px] text-teal-200/80">
          Restoring workspace to checkpoint {restore.instruction?.targetSha.slice(0, 8) ?? ""}…
        </div>
      )}
      {restore.state === "restored" && (
        <div className="mt-1 font-mono text-[10.5px] text-teal-200/80">
          Workspace restored to checkpoint {restore.instruction?.targetSha.slice(0, 8) ?? ""}
          {typeof restore.filesRestored === "number" ? ` · ${restore.filesRestored} files` : ""}
        </div>
      )}
      {restore.state === "pending" && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-[10.5px] text-amber-200/85">
          <span>Workspace restore pending — daemon unavailable; the forked session stays closed until it succeeds.</span>
          <button onClick={() => void retryRestore()} className="rounded-md px-1.5 py-0.5 text-white/70 hover:bg-white/[0.06] hover:text-white">
            Retry restore
          </button>
        </div>
      )}

      {diffOpen && (
        <div className="scroll mt-2 max-h-44 overflow-y-auto rounded-xl border border-white/[0.07] bg-black/30 px-3 py-2 font-mono text-[11px] text-white/60">
          {diffState === "loading" && <div className="text-white/35">Loading diff…</div>}
          {diffState === "error" && (
            <div className="flex items-center gap-2">
              <span className="text-red-300/80">Diff unavailable</span>
              <button onClick={() => { diffKey.current = ""; void loadDiff(index); }} className="rounded-md px-1.5 py-0.5 text-white/60 hover:bg-white/[0.06] hover:text-white">
                Retry
              </button>
            </div>
          )}
          {diffState === "idle" && diff && diff.files.length === 0 && !diff.unified && (
            <div className="text-white/35">
              {diff.summary && diff.summary.filesChanged > 0
                ? `Recorded checkpoint: ${diff.summary.filesChanged} file${diff.summary.filesChanged === 1 ? "" : "s"} changed (+${diff.summary.insertions} −${diff.summary.deletions}). File bodies are not stored locally.`
                : "No file changes in this step."}
            </div>
          )}
          {diffState === "idle" && diff && diff.files.length > 0 && (
            <ul className="space-y-0.5">
              {diff.files.map((f) => (
                <li key={f.path} className="flex items-center gap-2">
                  <span
                    className="w-3 flex-none text-center"
                    style={{ color: f.status === "A" ? "rgb(94 234 212)" : f.status === "D" ? "rgb(248 113 113)" : "rgb(251 191 36)" }}
                  >
                    {f.status}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{f.path}</span>
                  {(f.insertions !== null || f.deletions !== null) && (
                    <span className="flex-none tabular-nums">
                      <span className="text-emerald-300/80">+{f.insertions ?? 0}</span>{" "}
                      <span className="text-red-300/80">-{f.deletions ?? 0}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {diffState === "idle" && diff && diff.unified && (
            <pre className="scroll mt-1 max-h-32 overflow-auto whitespace-pre-wrap text-[10.5px] leading-relaxed text-white/50">{diff.unified}</pre>
          )}
        </div>
      )}
    </section>
  );
}
