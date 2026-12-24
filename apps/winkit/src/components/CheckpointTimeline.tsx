"use client";

import { Check, ChevronDown, ChevronRight, Copy, History, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Entry, RollbackMeta } from "@/lib/agent";
import { mergeCheckpoints, summarizeDiff, type CheckpointTurn, type RollbackTarget } from "@/lib/checkpointSummary";
import {
  CHECKPOINT_EMPTY_NOTE,
  checkpointAge,
  checkpointHeadline,
  checkpointTotals,
  restoreActions,
} from "@/lib/checkpointTimeline";
import { authorizeCheckpointRollback, fetchCheckpoints } from "@/lib/checkpointsClient";
import { checkpointFirstPaint } from "@/lib/firstPaint";
import { fetchWorkspaceDiff, rollbackWorkspace, type WorkspaceDiff } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import { Panel } from "./ui";

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 8) : "—");
const AMBER = "#ffc43d";

/** Checkpoint turns already present in the live/hydrated entry stream. */
function turnsFromEntries(entries: Entry[], sessionId: string | null): CheckpointTurn[] {
  const out: CheckpointTurn[] = [];
  for (const e of entries) {
    if (e.kind !== "checkpoint" || !e.checkpoint) continue;
    const cp = e.checkpoint;
    if (!cp.preSha && !cp.postSha) continue;
    out.push({
      id: cp.postSha ?? (cp.preSha as string),
      sessionId: sessionId ?? "",
      runId: null,
      seq: e.id,
      turnId: cp.turnId || null,
      preSha: cp.preSha,
      postSha: cp.postSha,
      filesChanged: cp.filesChanged,
      insertions: cp.insertions,
      deletions: cp.deletions,
      label: "",
      createdAt: null,
      source: "event",
    });
  }
  return out;
}

function TurnRow({
  cp,
  index,
  isLatest,
  sessionId,
  running,
  onRestored,
}: {
  cp: CheckpointTurn;
  index: number;
  isLatest: boolean;
  sessionId: string | null;
  running: boolean;
  onRestored: (rb: RollbackMeta) => void;
}) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const [diffState, setDiffState] = useState<"idle" | "loading" | "error">("idle");
  const [armed, setArmed] = useState<RollbackTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<RollbackMeta | null>(null);
  const [copied, setCopied] = useState(false);
  const changed = cp.filesChanged > 0;
  const actions = restoreActions(cp, { index, isLatest, running });
  const [nowMs] = useState(() => Date.now());
  const age = checkpointAge(cp.createdAt, nowMs);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 5000);
    return () => clearTimeout(t);
  }, [armed]);

  const loadDiff = useCallback(async () => {
    if (!cp.preSha || !cp.postSha) return;
    setDiffState("loading");
    try {
      setDiff(await fetchWorkspaceDiff(getSettings(), cp.preSha, cp.postSha));
      setDiffState("idle");
    } catch {
      setDiffState("error");
    }
  }, [cp.preSha, cp.postSha]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && changed && !diff && diffState !== "loading") void loadDiff();
  };

  const restore = async (target: RollbackTarget) => {
    const action = actions.find((a) => a.target === target);
    if (!action || action.disabledReason) return;
    setBusy(true);
    setError("");
    try {
      // Server authorizes ownership + target when persistence is configured;
      // offline/local mode restores the sha from the checkpoint event itself.
      let targetSha = action.sha;
      if (sessionId) {
        const auth = await authorizeCheckpointRollback(sessionId, cp.id, target);
        if ("targetSha" in auth) targetSha = auth.targetSha;
      }
      const rb = await rollbackWorkspace(getSettings(), targetSha);
      setDone(rb);
      onRestored(rb);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setArmed(null);
    }
  };

  const copySha = async () => {
    const sha = cp.postSha ?? cp.preSha;
    if (!sha) return;
    try {
      await navigator.clipboard.writeText(sha);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      console.warn("winkit: checkpoint sha copy failed", e);
    }
  };

  const summary = diff ? summarizeDiff(diff.files) : null;
  const armedAction = actions.find((a) => a.target === armed);

  return (
    <li className="relative pl-5">
      <i
        className="dot absolute left-0 top-[7px]"
        style={{ color: isLatest ? AMBER : changed ? "rgb(255 196 61 / 0.55)" : "rgb(255 255 255 / 0.25)" }}
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1">
        <button onClick={toggle} className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-white/70 hover:text-white" aria-expanded={open}>
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className="max-w-[180px] truncate text-white/40">{checkpointHeadline(cp, index)}</span>
          <span>{short(cp.postSha ?? cp.preSha)}</span>
        </button>
        {isLatest && (
          <span
            className="rounded-full px-1.5 py-px font-mono text-[9.5px] uppercase tracking-wide"
            style={{ color: AMBER, background: "rgb(255 196 61 / 0.12)" }}
          >
            latest
          </span>
        )}
        {changed ? (
          <span className="font-mono text-[10.5px] tabular-nums text-white/50">
            <span className="text-emerald-300/90">+{cp.insertions}</span> <span className="text-red-300/90">-{cp.deletions}</span>
            <span className="text-white/30"> · {cp.filesChanged} {cp.filesChanged === 1 ? "file" : "files"}</span>
          </span>
        ) : (
          <span className="font-mono text-[10.5px] text-white/35">no file changes</span>
        )}
        {age && <span className="font-mono text-[10.5px] text-white/30">{age}</span>}
        <button
          onClick={() => void copySha()}
          title="Copy snapshot sha"
          aria-label="Copy snapshot sha"
          className="rounded-md p-0.5 text-white/35 hover:bg-white/[0.06] hover:text-white"
        >
          {copied ? <Check size={10} style={{ color: AMBER }} /> : <Copy size={10} />}
        </button>
        <span className="flex-1" />
        {done ? (
          <span className="font-mono text-[10.5px] text-amber-200/70">
            restored · {done.filesRestored} restored, {done.filesDeleted} removed
          </span>
        ) : armedAction ? (
          <span className="flex items-center gap-1.5">
            <button
              disabled={busy}
              onClick={() => void restore(armedAction.target)}
              className="rounded-md bg-amber-300/15 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-100 hover:bg-amber-300/25 disabled:opacity-30"
            >
              {busy ? "Restoring…" : armedAction.confirmLabel}
            </button>
            <button onClick={() => setArmed(null)} className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/40 hover:text-white">
              Cancel
            </button>
          </span>
        ) : (
          actions.map((a) => (
            <button
              key={a.target}
              disabled={busy || !!a.disabledReason}
              onClick={() => setArmed(a.target)}
              title={a.disabledReason ?? `${a.label} — restore /workspace to ${a.target === "pre" ? "before" : "after"} this turn (a safety backup is taken first)`}
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/60 hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
            >
              <RotateCcw size={10} /> {a.label}
            </button>
          ))
        )}
      </div>
      {error && <div className="pb-1 font-mono text-[10.5px] text-red-300/80">{error}</div>}
      {open && (
        <div className="mb-1.5 rounded-lg border border-white/[0.07] bg-black/30 px-2 py-1.5 font-mono text-[11px] text-white/60">
          <div className="text-white/35">
            {short(cp.preSha)} → {short(cp.postSha)}
            {cp.createdAt && <span> · {new Date(cp.createdAt).toLocaleTimeString()}</span>}
            <span> · {cp.source === "table" ? "saved checkpoint" : "live turn"}</span>
          </div>
          {!changed && <div className="pt-1 text-white/35">No file changes this turn</div>}
          {changed && diffState === "loading" && <div className="pt-1 text-white/35">Loading diff…</div>}
          {changed && diffState === "error" && (
            <div className="flex items-center gap-2 pt-1">
              <span className="text-red-300/80">Diff unavailable</span>
              <button onClick={() => void loadDiff()} className="rounded-md px-1.5 py-0.5 text-white/60 hover:bg-white/[0.06] hover:text-white">
                Retry
              </button>
            </div>
          )}
          {summary && diff && (
            <>
              <div className="pt-1 tabular-nums">
                <span className="text-emerald-300/90">{summary.added} added</span>
                <span className="text-white/30"> · </span>
                <span className="text-amber-200/90">{summary.modified} modified</span>
                <span className="text-white/30"> · </span>
                <span className="text-red-300/90">{summary.deleted} deleted</span>
                <span className="text-white/30"> · </span>
                <span className="text-emerald-300/90">+{summary.insertions}</span> <span className="text-red-300/90">-{summary.deletions}</span>
              </div>
              <ul className="scroll max-h-40 overflow-y-auto pt-1">
                {diff.files.map((f) => (
                  <li key={f.path} className="flex items-center gap-2 py-px">
                    <span
                      className="w-3 text-center"
                      style={{ color: f.status === "A" ? AMBER : f.status === "D" ? "rgb(248 113 113)" : "rgb(251 191 36)" }}
                    >
                      {f.status}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{f.path}</span>
                    {f.isBinary ? (
                      <span className="text-white/30">binary</span>
                    ) : (
                      <span className="tabular-nums">
                        <span className="text-emerald-300/80">+{f.insertions}</span> <span className="text-red-300/80">-{f.deletions}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Consolidated per-turn shadow-checkpoint timeline beside the run log.
 * Turns come from the live entry stream, merged with the persisted list
 * from /api/checkpoints when available (so earlier sessions' turns still
 * show). Always rendered: with no checkpoints yet it says so plainly and
 * explains the snapshot, instead of vanishing.
 */
export function CheckpointTimeline({
  entries,
  sessionId,
  running,
  onRestored,
}: {
  entries: Entry[];
  sessionId: string | null;
  running: boolean;
  onRestored: (rb: RollbackMeta) => void;
}) {
  const [persisted, setPersisted] = useState<CheckpointTurn[]>([]);
  const [loadError, setLoadError] = useState("");
  const [authRequired, setAuthRequired] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const liveCount = useMemo(() => entries.filter((e) => e.kind === "checkpoint").length, [entries]);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    fetchCheckpoints(sessionId)
      .then((result) => {
        if (cancelled) return;
        setLoadError("");
        if (result.kind === "auth") {
          // Signed out in local mode: a sign-in hint, never an error banner.
          setAuthRequired(true);
          return;
        }
        setAuthRequired(false);
        if (result.kind === "ok") setPersisted(result.turns);
      })
      .catch((e: Error) => {
        if (!cancelled) setLoadError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, liveCount, reloadKey]);

  const turns = useMemo(
    () => mergeCheckpoints([...persisted, ...turnsFromEntries(entries, sessionId)]),
    [persisted, entries, sessionId],
  );
  const totals = useMemo(() => checkpointTotals(turns), [turns]);

  // Declutter: no snapshots yet = one quiet line, not a panel + paragraph.
  // The full honest note stays on the line's title; the panel returns the
  // moment a real snapshot exists.
  if (checkpointFirstPaint(turns.length) === "quiet-line") {
    return (
      <div
        className="flex flex-none items-center gap-2 px-1 py-0.5 font-mono text-[10.5px] text-white/35"
        title={CHECKPOINT_EMPTY_NOTE}
        aria-label="Checkpoints"
      >
        <History size={11} className="flex-none text-white/30" />
        <span className="min-w-0 truncate">
          {loadError ? loadError : authRequired ? "Checkpoints · sign in to view saved snapshots" : "Checkpoints · none yet — snapshots appear after a run"}
        </span>
        {loadError && (
          <button onClick={() => setReloadKey((k) => k + 1)} className="flex-none rounded-md px-1.5 py-0.5 text-white/60 hover:bg-white/[0.06] hover:text-white">
            Retry
          </button>
        )}
      </div>
    );
  }

  return (
    <Panel
      title="Checkpoints"
      count={turns.length || undefined}
      className="max-h-[38%] flex-none"
      action={<History size={12} className="text-white/35" />}
    >
      <div className="scroll min-h-0 flex-1 overflow-y-auto px-4 pb-2">
        {loadError && (
          <div className="flex items-center gap-2 py-1 font-mono text-[10.5px] text-red-300/80">
            <span>{loadError}</span>
            <button onClick={() => setReloadKey((k) => k + 1)} className="rounded-md px-1.5 py-0.5 text-white/60 hover:bg-white/[0.06] hover:text-white">
              Retry
            </button>
          </div>
        )}
        {authRequired && (
          <div className="py-1 font-mono text-[10.5px] text-white/40">
            Sign in to view checkpoints · live turns still appear below
          </div>
        )}
        {turns.length === 0 ? (
          <p className="py-1 font-mono text-[10.5px] leading-relaxed text-white/35">{CHECKPOINT_EMPTY_NOTE}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-2 py-1 font-mono text-[10.5px] tabular-nums text-white/40">
              <span>
                {totals.turns} {totals.turns === 1 ? "snapshot" : "snapshots"}
              </span>
              <span className="text-white/20">·</span>
              <span>
                {totals.changedTurns} with changes
              </span>
              <span className="text-white/20">·</span>
              <span>
                <span className="text-emerald-300/80">+{totals.insertions}</span>{" "}
                <span className="text-red-300/80">-{totals.deletions}</span>
                <span className="text-white/30"> across {totals.filesChanged} {totals.filesChanged === 1 ? "file" : "files"}</span>
              </span>
              {running && <span style={{ color: AMBER }}>· restores pause while the agent runs</span>}
            </div>
            <ol className="relative">
              <span className="absolute bottom-2 left-[3px] top-2 w-px bg-white/[0.07]" aria-hidden />
              {turns.map((cp, i) => (
                <TurnRow
                  key={cp.id + ":" + i}
                  cp={cp}
                  index={i}
                  isLatest={cp.id === totals.latestId && i === turns.length - 1}
                  sessionId={sessionId}
                  running={running}
                  onRestored={onRestored}
                />
              ))}
            </ol>
          </>
        )}
      </div>
    </Panel>
  );
}
