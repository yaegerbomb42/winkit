"use client";

/**
 * Saved work + replay (focus plan lane 6): library of past runs from the
 * daemon journal store, one-click deterministic replay stepped from the
 * journal, saved-work artifacts, and revocable read-only share links.
 * SharedRunView renders the same replay for a ?share= recipient (no auth,
 * token-scoped, redacted payload from the daemon).
 */
import { ArrowLeft, Check, Copy, FileOutput, Link2, Pause, Play, RefreshCw, Rewind, Share2, SkipBack, SkipForward, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { daemonBase, getComputeRoute } from "@/lib/daemon";
import {
  buildShareUrl,
  clampCursor,
  createShare,
  fetchReplay,
  fetchRunsLibrary,
  fetchSharedRun,
  formatDuration,
  formatOffset,
  isLiveStatus,
  listShares,
  parseShareParams,
  revokeShare,
  type ReplayPayload,
  type RunSummary,
  type ShareGrant,
} from "@/lib/runsLibrary";
import { relativeTime } from "@/lib/sessionHistory";
import { getSettings, type Settings } from "@/lib/settings";

const headers = (s: Settings) => ({
  ...(getComputeRoute() === "vps" ? {} : { authorization: "Bearer " + s.daemonToken }),
  "content-type": "application/json",
  "x-winkit-workspace": s.workspaceId || "default",
});

const STATUS_STYLE: Record<string, string> = {
  completed: "text-emerald-300/85",
  running: "text-sky-300/85",
  paused: "text-amber-200/80",
  error: "text-red-300/85",
  failed: "text-red-300/85",
  stopped: "text-white/45",
  cancelled: "text-white/45",
};

function SummaryMeta({ run }: { run: RunSummary }) {
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[10px] text-white/35">
      <span className={STATUS_STYLE[run.status] || "text-white/50"}>{run.status}</span>
      <span>{relativeTime(run.startedAt)}</span>
      <span>· {formatDuration(run.durationMs)}</span>
      {run.model && <span>· {run.model}</span>}
      {run.context.workspaceId && <span>· {run.context.label || run.context.workspaceId}</span>}
      {run.context.mode && <span>· {run.context.mode}</span>}
      {run.tokensUsed != null && <span>· {run.tokensUsed.toLocaleString()} tok</span>}
      {run.costUsd != null && <span>· ${run.costUsd.toFixed(3)}</span>}
    </div>
  );
}

/** Deterministic step-through: cursor reveals steps in journal seq order. */
export function ReplayView({ payload }: { payload: ReplayPayload }) {
  const { summary, steps, artifacts } = payload;
  const [cursor, setCursor] = useState(steps.length);
  const [playing, setPlaying] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setCursor((c) => {
        const next = clampCursor(c + 1, steps.length);
        if (next >= steps.length) setPlaying(false);
        return next;
      });
    }, 650);
    return () => clearInterval(t);
  }, [playing, steps.length]);

  useEffect(() => {
    listRef.current?.querySelector("[data-current='true']")?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const revealed = steps.slice(0, cursor);
  const shownArtifacts = artifacts.filter((a) => a.firstSeq <= (revealed[revealed.length - 1]?.seq ?? 0));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-none px-4 pb-2">
        <div className="truncate text-[13px] text-white/90" title={summary.title}>{summary.title}</div>
        <SummaryMeta run={summary} />
        {payload.integrity && !payload.integrity.ok && (
          <div className="mt-1 font-mono text-[10.5px] text-amber-200/80">
            journal integrity warning: {payload.integrity.gaps.length ? payload.integrity.gaps.length + " gap(s) " : ""}
            {payload.integrity.corrupt ? payload.integrity.corrupt + " corrupt " : ""}
            {payload.integrity.truncatedTail ? "truncated tail " : ""}
            {payload.integrity.invalidAt ? "chain invalid at seq " + payload.integrity.invalidAt : ""}
          </div>
        )}
        <div className="mt-2 flex items-center gap-1.5">
          <button className="neo-btn h-7 w-7 rounded-lg" aria-label="Restart replay" title="Restart" onClick={() => { setPlaying(false); setCursor(0); }}>
            <Rewind size={12} />
          </button>
          <button className="neo-btn h-7 w-7 rounded-lg" aria-label="Previous step" onClick={() => { setPlaying(false); setCursor((c) => clampCursor(c - 1, steps.length)); }}>
            <SkipBack size={12} />
          </button>
          <button
            className="neo-btn flex h-7 items-center gap-1 rounded-lg px-2.5 font-mono text-[11px]"
            aria-label={playing ? "Pause replay" : "Play replay"}
            onClick={() => {
              if (!playing && cursor >= steps.length) setCursor(0);
              setPlaying((v) => !v);
            }}
          >
            {playing ? <Pause size={12} /> : <Play size={12} />} {playing ? "Pause" : "Play"}
          </button>
          <button className="neo-btn h-7 w-7 rounded-lg" aria-label="Next step" onClick={() => { setPlaying(false); setCursor((c) => clampCursor(c + 1, steps.length)); }}>
            <SkipForward size={12} />
          </button>
          <input
            type="range"
            min={0}
            max={steps.length}
            value={cursor}
            onChange={(e) => { setPlaying(false); setCursor(clampCursor(Number(e.target.value), steps.length)); }}
            className="min-w-0 flex-1 accent-teal-300"
            aria-label="Replay position"
          />
          <span className="flex-none font-mono text-[10.5px] tabular-nums text-white/40">{cursor}/{steps.length}</span>
        </div>
      </div>

      <div ref={listRef} className="scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
        {revealed.length === 0 && <div className="px-1 py-6 text-center font-mono text-[11px] text-white/35">Press play to step through this run.</div>}
        {revealed.map((step, i) => (
          <div
            key={step.seq + "-" + i}
            data-current={i === revealed.length - 1 ? "true" : undefined}
            className={`rounded-xl border p-2 ${i === revealed.length - 1 ? "border-teal-300/30 bg-teal-300/[0.06]" : "border-white/[0.05] bg-white/[0.015]"}`}
          >
            <div className="flex items-baseline gap-2">
              <span className="flex-none font-mono text-[10px] tabular-nums text-white/30">{formatOffset(step.offsetMs)}</span>
              <span className="flex-none rounded bg-white/[0.06] px-1 font-mono text-[9.5px] uppercase tracking-wide text-white/45">{step.kind}</span>
              <span className="min-w-0 truncate text-[12px] text-white/85" title={step.title}>{step.title}</span>
            </div>
            {step.detail && <pre className="mt-1 max-h-32 overflow-hidden whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-white/45">{step.detail}</pre>}
          </div>
        ))}
      </div>

      {shownArtifacts.length > 0 && (
        <div className="flex-none border-t border-white/[0.06] px-4 py-2.5">
          <div className="label mb-1.5 flex items-center gap-1.5 !text-white/55">
            <FileOutput size={12} /> Saved work
          </div>
          <ul className="max-h-28 space-y-1 overflow-y-auto">
            {shownArtifacts.map((a) => (
              <li key={a.kind + ":" + (a.path || a.firstSeq)} className="flex items-baseline gap-2 font-mono text-[10.5px]">
                <span className="flex-none rounded bg-white/[0.06] px-1 text-[9.5px] uppercase text-white/45">{a.kind}</span>
                <span className="min-w-0 truncate text-white/70" title={a.path || a.text || ""}>
                  {a.path || (a.text || "").replace(/\s+/g, " ").slice(0, 120)}
                </span>
                {a.kind === "file" && a.edits > 1 && <span className="flex-none text-white/30">×{a.edits}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ShareControls({ runId }: { runId: string }) {
  const [shares, setShares] = useState<ShareGrant[]>([]);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      setShares(await listShares(daemonBase(getSettings()), headers(getSettings()), runId));
    } catch {
      /* older daemon without share routes: controls stay empty */
    }
  }, [runId]);

  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const s = getSettings();
      const grant = await createShare(daemonBase(s), headers(s), runId);
      setLink(buildShareUrl(window.location.origin + window.location.pathname, new URL(daemonBase(s)).origin, grant.token));
      await reload();
    } catch (e) {
      setError((e as Error).message || "could not create share link");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (shareId: string) => {
    try {
      await revokeShare(daemonBase(getSettings()), headers(getSettings()), runId, shareId);
      setLink("");
      await reload();
    } catch (e) {
      setError((e as Error).message || "could not revoke share link");
    }
  };

  return (
    <div className="flex-none border-t border-white/[0.06] px-4 py-2.5">
      <div className="flex items-center justify-between">
        <span className="label flex items-center gap-1.5 !text-white/55">
          <Share2 size={12} /> Share read-only replay
        </span>
        <button onClick={() => void create()} disabled={busy} className="neo-btn flex h-7 items-center gap-1 rounded-lg px-2.5 font-mono text-[11px] disabled:opacity-50">
          <Link2 size={12} /> {busy ? "Creating…" : "Create link"}
        </button>
      </div>
      <p className="mt-1 font-mono text-[10px] leading-relaxed text-white/35">
        Anyone with the link can replay this one run (7 days, revocable). Keys and secrets are redacted from the shared payload.
      </p>
      {link && (
        <div className="mt-2 flex items-center gap-1.5">
          <input readOnly value={link} className="field h-8 min-w-0 flex-1 font-mono text-[10.5px]" aria-label="Share link" onFocus={(e) => e.target.select()} />
          <button
            className="neo-btn flex h-8 flex-none items-center gap-1 rounded-lg px-2.5 font-mono text-[11px]"
            onClick={() => {
              void navigator.clipboard?.writeText(link).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      {shares.length > 0 && (
        <ul className="mt-2 space-y-1">
          {shares.map((s) => (
            <li key={s.id} className="flex items-center justify-between font-mono text-[10.5px] text-white/45">
              <span>link · expires {new Date(s.expiresAt).toISOString().slice(0, 10)}</span>
              <button onClick={() => void revoke(s.id)} className="flex items-center gap-1 rounded px-1 py-0.5 text-white/40 hover:bg-red-400/10 hover:text-red-200" aria-label="Revoke share link">
                <Trash2 size={11} /> revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <div className="mt-1 font-mono text-[10.5px] text-red-300/80">{error}</div>}
    </div>
  );
}

export function RunsLibrary({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<RunSummary | null>(null);
  const [replay, setReplay] = useState<ReplayPayload | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRuns(await fetchRunsLibrary(daemonBase(getSettings()), headers(getSettings())));
    } catch (e) {
      setError((e as Error).message || "could not load saved runs — is the daemon paired?");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [open, load]);

  const close = () => {
    setSelected(null);
    setReplay(null);
    onClose();
  };

  const openRun = async (run: RunSummary) => {
    setSelected(run);
    setReplay(null);
    setReplayLoading(true);
    setError("");
    try {
      setReplay(await fetchReplay(daemonBase(getSettings()), headers(getSettings()), run.runId));
    } catch (e) {
      setError((e as Error).message || "could not load replay");
    } finally {
      setReplayLoading(false);
    }
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[3px]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <aside className="glass slide-in m-3 flex w-[560px] max-w-[calc(100vw-1.5rem)] flex-col rounded-[26px] !bg-[#0a0d13]/85" aria-label="Saved runs and replay">
        <header className="flex h-14 flex-none items-center justify-between px-3 pl-4">
          <div className="flex items-center gap-2">
            {selected ? (
              <button onClick={() => { setSelected(null); setReplay(null); }} className="neo-btn h-8 w-8 rounded-lg" aria-label="Back to saved runs">
                <ArrowLeft size={14} />
              </button>
            ) : (
              <Play size={15} className="text-white/50" />
            )}
            <h2 className="label !text-white/75">{selected ? "Replay" : "Saved runs"}</h2>
          </div>
          <div className="flex items-center gap-1.5">
            {!selected && (
              <button onClick={() => void load()} className="neo-btn h-8 w-8 rounded-lg" aria-label="Refresh saved runs" title="Refresh">
                <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
              </button>
            )}
            <button onClick={close} className="neo-btn h-8 w-8 rounded-lg" aria-label="Close saved runs">
              <X size={14} />
            </button>
          </div>
        </header>

        {error && <div className="flex-none px-4 pb-2 font-mono text-[10.5px] text-red-300/80">{error}</div>}

        {selected ? (
          <>
            {replayLoading && <div className="px-4 py-8 text-center font-mono text-[11px] text-white/40">Loading journal…</div>}
            {replay && <ReplayView key={replay.summary.runId + ":" + replay.steps.length} payload={replay} />}
            {replay && <ShareControls key={selected.runId} runId={selected.runId} />}
          </>
        ) : (
          <ul className="scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-4">
            {runs.length === 0 && !loading && (
              <li className="px-1 py-8 text-center font-mono text-[11px] leading-relaxed text-white/35">
                No saved runs yet. Finished runs land here with a replay and their saved work.
              </li>
            )}
            {runs.map((run) => (
              <li key={run.runId}>
                <button
                  onClick={() => void openRun(run)}
                  className="block w-full rounded-xl border border-white/[0.05] bg-white/[0.015] p-2.5 text-left hover:border-teal-300/25 hover:bg-teal-300/[0.04]"
                  aria-label={"Replay run: " + run.title}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-white/85" title={run.title}>{run.title}</span>
                    {isLiveStatus(run.status) && <span className="flex-none font-mono text-[10px] text-sky-300/80">live</span>}
                  </span>
                  <SummaryMeta run={run} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

/**
 * Recipient view for ?share=<token>&daemon=<origin>: read-only replay fetched
 * straight from the owner's daemon. Renders nothing without valid params.
 */
export function SharedRunView() {
  const [payload, setPayload] = useState<ReplayPayload | null>(null);
  const [error, setError] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(false);

  useEffect(() => {
    const parsed = parseShareParams(window.location.search);
    if (!parsed) return;
    const t = setTimeout(() => {
      setActive(true);
      fetchSharedRun(parsed.daemonOrigin, parsed.token)
        .then(setPayload)
        .catch(() => setError("This share link is expired, revoked, or the daemon is unreachable."));
    }, 0);
    return () => clearTimeout(t);
  }, []);

  if (!active || dismissed) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-3 backdrop-blur-[3px]">
      <section className="glass flex max-h-[calc(100vh-1.5rem)] w-[640px] max-w-full flex-col rounded-[26px] !bg-[#0a0d13]/90" aria-label="Shared run replay">
        <header className="flex h-14 flex-none items-center justify-between px-4">
          <div className="flex items-center gap-2">
            <Play size={15} className="text-white/50" />
            <h2 className="label !text-white/75">Shared run · read-only</h2>
          </div>
          <button onClick={() => setDismissed(true)} className="neo-btn h-8 w-8 rounded-lg" aria-label="Close shared run">
            <X size={14} />
          </button>
        </header>
        {error && <div className="px-4 py-8 text-center font-mono text-[11.5px] text-red-300/85">{error}</div>}
        {!error && !payload && <div className="px-4 py-8 text-center font-mono text-[11px] text-white/40">Loading shared replay…</div>}
        {payload && <ReplayView key={payload.summary.runId + ":" + payload.steps.length} payload={payload} />}
      </section>
    </div>
  );
}
