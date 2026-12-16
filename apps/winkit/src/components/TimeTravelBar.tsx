"use client";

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
  type StepDiff,
  type Timeline,
} from "@/lib/timeTravel";
import { formatErrorForLog } from "@/lib/errorInfo";

const PLAY_MS = 900;

/**
 * Time-travel scrubber for one session: play/pause step-through, draggable
 * slider with checkpoint/error markers, frame readout, compact diff drawer
 * (previous step → current), redacted trace export, and "Fork from here".
 * Data comes from /api/timeline/[sessionId]; renders nothing until frames
 * exist, and stays quiet on loading/error (local/offline sessions included).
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
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diff, setDiff] = useState<StepDiff | null>(null);
  const [diffState, setDiffState] = useState<"idle" | "loading" | "error">("idle");
  const [forkState, setForkState] = useState<"idle" | "busy" | "error">("idle");
  const [forkedId, setForkedId] = useState<string | null>(null);
  const diffKey = useRef("");

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/timeline/${encodeURIComponent(sessionId)}`, { credentials: "same-origin", cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((j) => {
        if (cancelled) return;
        const shaped = shapeTimeline(j);
        setTimeline(shaped);
        setIndex(Math.max(0, shaped.frames.length - 1));
      })
      .catch(() => {
        if (!cancelled) setTimeline(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const frames = useMemo(() => timeline?.frames ?? [], [timeline]);
  const frame = frames[clampStep(index, frames.length)] ?? null;
  const markers = useMemo(() => deriveMarkers(frames), [frames]);

  const loadDiff = useCallback(async (atIndex: number) => {
    const range = diffRange(frames, atIndex);
    if (!range) return;
    const key = `${sessionId}:${range.from}:${range.to}`;
    if (diffKey.current === key && diff) return;
    diffKey.current = key;
    setDiffState("loading");
    try {
      const r = await fetch(
        `/api/timeline/${encodeURIComponent(sessionId)}/diff?from=${range.from}&to=${range.to}`,
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!r.ok) throw new Error(String(r.status));
      setDiff(shapeDiff(await r.json()));
      setDiffState("idle");
    } catch {
      setDiffState("error");
    }
  }, [sessionId, frames, diff]);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setIndex((cur) => {
        const next = advanceStep(cur, frames.length);
        if (next.done) setPlaying(false);
        if (diffOpen) void loadDiff(next.step);
        return next.step;
      });
    }, PLAY_MS);
    return () => clearInterval(t);
  }, [playing, frames.length, diffOpen, loadDiff]);

  if (!timeline || !frames.length || !frame) return null;

  const atEnd = index >= frames.length - 1;
  const togglePlay = () => {
    if (!playing && atEnd) setIndex(0);
    setPlaying((p) => !p);
  };

  const fork = async () => {
    setForkState("busy");
    try {
      const r = await fetch(`/api/timeline/${encodeURIComponent(sessionId)}/fork`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(forkPayload(frame)),
      });
      if (!r.ok) throw new Error(String(r.status));
      const id = forkedSessionId(await r.json().catch((e) => { console.warn("[b3:fork]", formatErrorForLog(e)); return null; }));
      setForkState("idle");
      if (id && onOpenSession) onOpenSession(id);
      else setForkedId(id ?? "created");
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
        <a
          href={`/api/timeline/${encodeURIComponent(sessionId)}/export`}
          download
          className="neo-btn flex h-8 w-8 flex-none items-center justify-center rounded-full"
          aria-label="Export redacted replay trace"
          title="Export redacted replay trace"
        >
          <Download size={13} />
        </a>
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
        <span className="flex-1" />
        <span className="text-white/30">
          {fmtTokens(timeline.stats.totalInputTokens + timeline.stats.totalOutputTokens)} tok · {fmtLatency(timeline.stats.totalLatencyMs)} total
        </span>
        {timeline.lineage.parentSessionId && (
          <span className="text-white/35">
            forked{timeline.lineage.forkedFromStep !== null ? ` at step ${timeline.lineage.forkedFromStep}` : ""}
          </span>
        )}
      </div>

      {forkState === "error" && <div className="mt-1 font-mono text-[10.5px] text-red-300/80">Fork failed — try again.</div>}
      {forkedId && (
        <div className="mt-1 font-mono text-[10.5px] text-teal-200/80">
          Forked session created — open it from Sessions.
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
            <div className="text-white/35">No file changes in this step.</div>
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
