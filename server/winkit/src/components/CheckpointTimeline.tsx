"use client";

import { ChevronDown, ChevronRight, History, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Entry, RollbackMeta } from "@/lib/agent";
import { mergeCheckpoints, summarizeDiff, type CheckpointTurn } from "@/lib/checkpointSummary";
import { authorizeCheckpointRollback, fetchCheckpoints } from "@/lib/checkpointsClient";
import { fetchWorkspaceDiff, rollbackWorkspace, type WorkspaceDiff } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import { Panel } from "./ui";

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 8) : "—");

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
  sessionId,
  disabled,
  onRestored,
}: {
  cp: CheckpointTurn;
  index: number;
  sessionId: string | null;
  disabled: boolean;
  onRestored: (rb: RollbackMeta) => void;
}) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const [diffState, setDiffState] = useState<"idle" | "loading" | "error">("idle");
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<RollbackMeta | null>(null);
  const changed = cp.filesChanged > 0;

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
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

  const rollback = async () => {
    if (!cp.preSha) return;
    setBusy(true);
    setError("");
    try {
      // Server authorizes ownership + target when persistence is configured;
      // offline/local mode restores the sha from the checkpoint event itself.
      let targetSha = cp.preSha;
      if (sessionId) {
        const auth = await authorizeCheckpointRollback(sessionId, cp.id, "pre");
        if ("targetSha" in auth) targetSha = auth.targetSha;
      }
      const rb = await rollbackWorkspace(getSettings(), targetSha);
      setDone(rb);
      onRestored(rb);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  const summary = diff ? summarizeDiff(diff.files) : null;

  return (
    <li className="relative pl-5">
      <i className="dot absolute left-0 top-[7px]" style={{ color: changed ? "rgb(94 234 212 / 0.9)" : "rgb(255 255 255 / 0.25)" }} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1">
        <button onClick={toggle} className="flex items-center gap-1 font-mono text-[11px] text-white/70 hover:text-white" aria-expanded={open}>
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className="text-white/40">turn {index + 1}</span>
          <span>{short(cp.postSha)}</span>
        </button>
        {changed ? (
          <span className="font-mono text-[10.5px] tabular-nums text-white/50">
            <span className="text-emerald-300/90">+{cp.insertions}</span> <span className="text-red-300/90">-{cp.deletions}</span>
            <span className="text-white/30"> · {cp.filesChanged} {cp.filesChanged === 1 ? "file" : "files"}</span>
          </span>
        ) : (
          <span className="font-mono text-[10.5px] text-white/35">no file changes</span>
        )}
        <span className="flex-1" />
        {done ? (
          <span className="font-mono text-[10.5px] text-amber-200/70">
            restored · {done.filesRestored} restored, {done.filesDeleted} removed
          </span>
        ) : armed ? (
          <span className="flex items-center gap-1.5">
            <button
              disabled={disabled || busy}
              onClick={() => void rollback()}
              className="rounded-md bg-amber-300/15 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-100 hover:bg-amber-300/25 disabled:opacity-30"
            >
              {busy ? "Restoring…" : `Confirm rollback to before turn ${index + 1}`}
            </button>
            <button onClick={() => setArmed(false)} className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/40 hover:text-white">
              Cancel
            </button>
          </span>
        ) : (
          changed &&
          cp.preSha && (
            <button
              disabled={disabled || busy}
              onClick={() => setArmed(true)}
              title={disabled ? "Unavailable while the agent is running" : "Restore /workspace to before this turn (a safety backup is taken first)"}
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] text-white/60 hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
            >
              <RotateCcw size={10} /> Roll back
            </button>
          )
        )}
      </div>
      {error && <div className="pb-1 font-mono text-[10.5px] text-red-300/80">{error}</div>}
      {open && (
        <div className="mb-1.5 rounded-lg border border-white/[0.07] bg-black/30 px-2 py-1.5 font-mono text-[11px] text-white/60">
          <div className="text-white/35">
            {short(cp.preSha)} → {short(cp.postSha)}
            {cp.createdAt && <span> · {new Date(cp.createdAt).toLocaleTimeString()}</span>}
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
                      style={{ color: f.status === "A" ? "rgb(94 234 212)" : f.status === "D" ? "rgb(248 113 113)" : "rgb(251 191 36)" }}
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
 * Consolidated per-turn checkpoint timeline beside the run log. Turns come
 * from the live entry stream, merged with the persisted list from
 * /api/checkpoints when available (so earlier sessions' turns still show).
 * Renders nothing until the first checkpoint exists.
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

  if (!turns.length && !loadError && !authRequired) return null;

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
        <ol className="relative">
          <span className="absolute bottom-2 left-[3px] top-2 w-px bg-white/[0.07]" aria-hidden />
          {turns.map((cp, i) => (
            <TurnRow key={cp.id + ":" + i} cp={cp} index={i} sessionId={sessionId} disabled={running} onRestored={onRestored} />
          ))}
        </ol>
      </div>
    </Panel>
  );
}
