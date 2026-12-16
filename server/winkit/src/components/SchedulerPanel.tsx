"use client";

import { AlertTriangle, CalendarClock, Check, Pause, Pencil, Play, Plus, RefreshCw, Trash2, X, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import type { Link } from "@/lib/daemon";
import type { Settings } from "@/lib/settings";
import {
  cancelQueuedRun,
  createSchedule,
  deleteSchedule,
  describeSchedule,
  fetchScheduler,
  relativeTime,
  runScheduleNow,
  updateSchedule,
  type QueueItem,
  type QueueStatus,
  type RunSchedule,
  type SchedulerSnapshot,
} from "@/lib/scheduler";

const INTERVAL_PRESETS = [15, 60, 360, 1440];

const DAILY_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const QUEUE_TONE: Record<QueueStatus, string> = {
  queued: "border-white/[0.12] text-white/50",
  running: "border-teal-300/30 bg-teal-300/[0.07] text-teal-200/90",
  paused: "border-amber-300/25 text-amber-200/80",
  done: "border-emerald-300/25 text-emerald-300/80",
  error: "border-red-300/30 text-red-300/90",
  stopped: "border-amber-300/25 text-amber-200/80",
  cancelled: "border-white/[0.1] text-white/35",
};

type Draft = {
  /** null = create a new schedule. */
  id: string | null;
  name: string;
  prompt: string;
  mode: "every" | "daily" | "cron" | "once";
  every: number;
  dailyAt: string;
  cron: string;
  runAtLocal: string;
  tier: "pro" | "standard" | "grunt" | "compactor";
  spendCapUsd: number;
  enabled: boolean;
};

const NEW_DRAFT: Draft = { id: null, name: "", prompt: "", mode: "every", every: 60, dailyAt: "09:00", cron: "0 9 * * 1-5", runAtLocal: "", tier: "grunt", spendCapUsd: 0, enabled: true };

/** retryAt ships in the daemon snapshot but is not yet declared on the client QueueItem type. */
const retryAt = (q: QueueItem): number | null => (q as QueueItem & { retryAt?: number | null }).retryAt ?? null;

/** Nearest interval preset, used to light the preset chips. */
const intervalLabel = (minutes: number) => {
  if (minutes >= 1440 && minutes % 1440 === 0) return `every ${minutes / 1440}d`;
  if (minutes >= 60 && minutes % 60 === 0) return `every ${minutes / 60}h`;
  return `every ${minutes}m`;
};

function StatusPill({ status }: { status: QueueStatus }) {
  return <span className={`mt-0.5 flex-none rounded-full border px-1.5 py-px font-mono text-[9px] uppercase tracking-wide ${QUEUE_TONE[status]}`}>{status}</span>;
}

/**
 * Scheduler control surface for the Compute tab: live schedules with their
 * cadence and next run, an inline create/edit form, and the durable run queue
 * (active items plus a collapsed recent history). Talks only to
 * src/lib/scheduler.ts; the daemon routes are frozen.
 */
export function SchedulerPanel({ s, link }: { s: Settings; link: Link }) {
  const [snap, setSnap] = useState<SchedulerSnapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);

  const online = link === "online";

  useEffect(() => {
    if (!online) return;
    let alive = true;
    const load = () =>
      fetchScheduler(s)
        .then((next) => {
          if (!alive) return;
          setSnap(next);
          setError("");
        })
        .catch((e: Error) => {
          if (alive) setError(e.message);
        });
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [s, online, reloadKey]);

  useEffect(() => {
    if (!armedDelete) return;
    const t = setTimeout(() => setArmedDelete(null), 4000);
    return () => clearTimeout(t);
  }, [armedDelete]);

  const now = snap?.now ?? 0;
  const schedules = snap?.schedules ?? [];
  const activeQueue = snap?.queue.filter((q) => q.status === "queued" || q.status === "running") ?? [];
  const finishedQueue = snap?.queue.filter((q) => q.status !== "queued" && q.status !== "running") ?? [];

  const reload = () => setReloadKey((k) => k + 1);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError("");
    setNotice("");
    try {
      await fn();
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = (sc: RunSchedule) => act(`toggle-${sc.id}`, () => updateSchedule(s, sc.id, { enabled: !sc.enabled }));

  const runNow = (sc: RunSchedule) =>
    act(`run-${sc.id}`, async () => {
      const res = await runScheduleNow(s, sc.id);
      setNotice(res.enqueued ? "Queued a run now." : "This schedule already has a queued or running run.");
    });

  const remove = (sc: RunSchedule) => {
    if (armedDelete !== sc.id) return setArmedDelete(sc.id);
    setArmedDelete(null);
    void act(`delete-${sc.id}`, () => deleteSchedule(s, sc.id));
  };

  const cancel = (q: QueueItem) => act(`cancel-${q.id}`, () => cancelQueuedRun(s, q.id));

  const startEdit = (sc: RunSchedule) =>
    setDraft({
      id: sc.id,
      name: sc.name ?? "",
      prompt: sc.prompt,
      mode: sc.cron ? "cron" : sc.runAt ? "once" : sc.dailyAt ? "daily" : "every",
      every: sc.everyMinutes ?? 60,
      dailyAt: sc.dailyAt ?? "09:00",
      cron: sc.cron ?? "0 9 * * 1-5",
      runAtLocal: sc.runAt ? new Date(sc.runAt).toISOString().slice(0, 16) : "",
      tier: sc.tier ?? "grunt",
      spendCapUsd: sc.spendCapUsd ?? 0,
      enabled: sc.enabled,
    });

  const draftValid =
    !!draft &&
    draft.prompt.trim().length > 0 &&
    draft.prompt.trim().length <= 20_000 &&
    (draft.mode === "every"
      ? Number.isFinite(draft.every) && draft.every >= 1 && draft.every <= 525_600
      : draft.mode === "daily"
        ? DAILY_RE.test(draft.dailyAt)
        : draft.mode === "cron"
          ? draft.cron.trim().split(/\s+/).length === 5
          : !!draft.runAtLocal && new Date(draft.runAtLocal).getTime() > now);

  const saveDraft = () => {
    if (!draft || !draftValid) return;
    const input = {
      prompt: draft.prompt.trim(),
      name: draft.name.trim(),
      tier: draft.tier,
      spendCapUsd: draft.spendCapUsd,
      enabled: draft.enabled,
      ...(draft.mode === "every"
        ? { everyMinutes: draft.every }
        : draft.mode === "daily"
          ? { dailyAt: draft.dailyAt }
          : draft.mode === "cron"
            ? { cron: draft.cron.trim() }
            : { runAt: new Date(draft.runAtLocal).getTime() }),
    };
    void act(draft.id ? `save-${draft.id}` : "create", async () => {
      if (draft.id) await updateSchedule(s, draft.id, input);
      else await createSchedule(s, input);
      setDraft(null);
      setNotice(draft.id ? "Schedule updated." : "Schedule created.");
    });
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 pt-0.5">
        <span className="min-w-0 truncate font-mono text-[10px] tabular-nums text-white/35">
          {!online ? "offline" : !snap ? (error ? "unavailable" : "loading…") : `${schedules.length} schedule${schedules.length === 1 ? "" : "s"} · ${activeQueue.length} active`}
        </span>
        <span className="flex-1" />
        {online && (
          <>
            <button onClick={reload} className="icon-btn h-6 w-6" aria-label="Refresh schedules" title="Refresh">
              <RefreshCw size={11} className={busy ? "spin" : undefined} />
            </button>
            <button
              onClick={() => setDraft(draft ? null : { ...NEW_DRAFT })}
              className="neo-btn flex h-6 items-center gap-1 rounded-lg px-1.5 font-mono text-[10px] uppercase"
              aria-label={draft ? "Close schedule form" : "New schedule"}
              data-on={!!draft}
            >
              {draft ? <X size={10} /> : <Plus size={10} />}
              {draft ? "Close" : "New"}
            </button>
          </>
        )}
      </div>

      {!online && <p className="pb-1 text-[11.5px] leading-relaxed text-white/40">Connect compute to schedule unattended runs. Schedules live on the paired daemon and survive restarts.</p>}

      {error && (
        <div className="flex items-start gap-1.5 rounded-lg border border-red-300/20 bg-red-400/[0.05] px-2 py-1.5 font-mono text-[10.5px] leading-snug text-red-200/80">
          <AlertTriangle size={11} className="mt-px flex-none" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
          {online && (
            <button onClick={reload} className="flex-none rounded px-1 text-white/60 hover:bg-white/[0.06] hover:text-white">
              Retry
            </button>
          )}
        </div>
      )}

      {notice && !error && (
        <div className="flex items-center gap-1.5 font-mono text-[10.5px] text-teal-200/70">
          <Check size={11} className="flex-none" />
          {notice}
        </div>
      )}

      {draft && (
        <div className="space-y-2 rounded-xl border border-white/[0.08] bg-black/25 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-white/60">{draft.id ? "Edit schedule" : "New schedule"}</span>
            <div className="flex gap-0.5" role="group" aria-label="Schedule cadence">
              <button className="seg !h-6 !px-2 text-[10.5px]" data-on={draft.mode === "every"} onClick={() => setDraft({ ...draft, mode: "every" })}>
                Every
              </button>
              <button className="seg !h-6 !px-2 text-[10.5px]" data-on={draft.mode === "daily"} onClick={() => setDraft({ ...draft, mode: "daily" })}>
                Daily
              </button>
              <button className="seg !h-6 !px-2 text-[10.5px]" data-on={draft.mode === "cron"} onClick={() => setDraft({ ...draft, mode: "cron" })}>
                Cron
              </button>
              <button className="seg !h-6 !px-2 text-[10.5px]" data-on={draft.mode === "once"} onClick={() => setDraft({ ...draft, mode: "once" })}>
                Once
              </button>
            </div>
          </div>

          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="Name (optional)"
            aria-label="Schedule name"
            className="field !h-7 text-[12px]"
          />
          <textarea
            rows={2}
            value={draft.prompt}
            onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
            placeholder="What should the agent do on each run?"
            aria-label="Schedule prompt"
            className="field !h-auto resize-y py-2 text-[12px] leading-relaxed"
          />

          {draft.mode === "every" ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={525_600}
                value={draft.every}
                onChange={(e) => setDraft({ ...draft, every: Math.max(1, Number(e.target.value) || 1) })}
                aria-label="Minutes between runs"
                className="field !h-7 !w-20 font-mono !text-[11px]"
              />
              <span className="text-[10.5px] text-white/35">min · {intervalLabel(draft.every)}</span>
              <span className="flex-1" />
              {INTERVAL_PRESETS.map((m) => (
                <button key={m} className="seg !h-6 !px-1.5 font-mono text-[10px]" data-on={draft.every === m} onClick={() => setDraft({ ...draft, every: m })}>
                  {m >= 1440 ? `${m / 1440}d` : m >= 60 ? `${m / 60}h` : `${m}m`}
                </button>
              ))}
            </div>
          ) : draft.mode === "cron" ? (
            <div className="flex items-center gap-2">
              <input
                value={draft.cron}
                onChange={(e) => setDraft({ ...draft, cron: e.target.value })}
                aria-label="Cron expression"
                placeholder="0 9 * * 1-5"
                className="field !h-7 !w-36 font-mono !text-[11px]"
              />
              <span className="text-[10.5px] text-white/35">min hour dom month dow, local time</span>
            </div>
          ) : draft.mode === "once" ? (
            <div className="flex items-center gap-2">
              <input
                type="datetime-local"
                value={draft.runAtLocal}
                onChange={(e) => setDraft({ ...draft, runAtLocal: e.target.value })}
                aria-label="One-off run time"
                className="field !h-7 !w-48 font-mono !text-[11px]"
              />
              <span className="text-[10.5px] text-white/35">runs once, then disables</span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="time"
                value={draft.dailyAt}
                onChange={(e) => setDraft({ ...draft, dailyAt: e.target.value })}
                aria-label="Daily run time"
                className="field !h-7 !w-28 font-mono !text-[11px]"
              />
              <span className="text-[10.5px] text-white/35">local time, every day</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-white/45">
              Tier
              <select value={draft.tier} onChange={(e) => setDraft({ ...draft, tier: e.target.value as Draft["tier"] })} aria-label="Model tier" className="field !h-7 !w-24 !text-[11px]">
                <option value="grunt">grunt</option>
                <option value="standard">standard</option>
                <option value="pro">pro</option>
                <option value="compactor">compactor</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-white/45">
              Daily cap $
              <input type="number" min={0} step="0.5" value={draft.spendCapUsd || ""} placeholder="none" aria-label="Daily spend cap"
                onChange={(e) => setDraft({ ...draft, spendCapUsd: Math.max(0, Number(e.target.value) || 0) })} className="field !h-7 !w-20 font-mono !text-[11px]" />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-white/45">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
              Enabled
            </label>
            <span className="flex-1" />
            <button onClick={() => setDraft(null)} className="neo-btn h-7 rounded-lg px-2.5 text-[11px]">
              Cancel
            </button>
            <button disabled={!draftValid || !!busy} onClick={saveDraft} className="neo-btn h-7 rounded-lg px-2.5 text-[11px]" data-on={draftValid}>
              {busy === "create" || (draft.id && busy === `save-${draft.id}`) ? "Saving…" : draft.id ? "Save" : "Create"}
            </button>
          </div>
        </div>
      )}

      {online && !schedules.length && snap && !draft && (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-white/[0.08] px-2.5 py-2 text-[11.5px] text-white/35">
          <CalendarClock size={12} className="flex-none" />
          No schedules yet.
          <button onClick={() => setDraft({ ...NEW_DRAFT })} className="text-teal-200/70 underline-offset-2 hover:text-teal-100 hover:underline">
            Create one
          </button>
        </div>
      )}

      {schedules.length > 0 && (
        <ul className="space-y-1">
          {schedules.map((sc) => (
            <li key={sc.id} className="rounded-xl border border-white/[0.05] bg-white/[0.015] px-2.5 py-1.5">
              <div className="flex items-start gap-2">
                <i className="dot mt-[6px]" data-tone={sc.enabled ? "on" : "off"} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] leading-tight text-white/80" title={sc.prompt}>
                    {sc.name ? `${sc.name} — ${sc.prompt}` : sc.prompt}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[9.5px] tabular-nums text-white/30">
                    <span>{describeSchedule(sc)}</span>
                    <span>·</span>
                    <span>{sc.tier ?? "grunt"}{sc.spendCapUsd ? ` · cap $${sc.spendCapUsd}/day` : ""}</span>
                    <span>·</span>
                    {sc.enabled ? <span>next {relativeTime(sc.nextRunAt, now)}</span> : <span className="text-amber-200/60">paused</span>}
                    {sc.lastRunAt && (
                      <>
                        <span>·</span>
                        <span>
                          last {relativeTime(sc.lastRunAt, now)} {sc.lastStatus}
                        </span>
                      </>
                    )}
                  </div>
                  {sc.history && sc.history.length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer font-mono text-[9px] uppercase tracking-wide text-white/25">history · {sc.history.length}</summary>
                      <ul className="mt-0.5 space-y-0.5">
                        {[...sc.history].reverse().map((h, i) => (
                          <li key={i} className="flex items-center gap-1.5 font-mono text-[9.5px] text-white/35">
                            <span>{h.status}</span>
                            <span>{relativeTime(h.finishedAt, now)}</span>
                            {h.costUsd > 0 && <span>${h.costUsd.toFixed(2)}</span>}
                            {h.runId && <span className="truncate">run {h.runId.slice(0, 8)}</span>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
                <div className="flex flex-none items-center">
                  <button
                    onClick={() => void runNow(sc)}
                    disabled={!!busy}
                    className="icon-btn h-6 w-6 disabled:opacity-30"
                    aria-label={`Run ${sc.prompt} now`}
                    title="Run now (enqueue)"
                  >
                    <Zap size={11} className={busy === `run-${sc.id}` ? "spin" : undefined} />
                  </button>
                  <button
                    onClick={() => void toggleEnabled(sc)}
                    disabled={!!busy}
                    className="icon-btn h-6 w-6 disabled:opacity-30"
                    aria-label={sc.enabled ? "Pause schedule" : "Resume schedule"}
                    title={sc.enabled ? "Pause" : "Resume"}
                  >
                    {sc.enabled ? <Pause size={11} /> : <Play size={11} />}
                  </button>
                  <button onClick={() => startEdit(sc)} className="icon-btn h-6 w-6" aria-label="Edit schedule" title="Edit">
                    <Pencil size={11} />
                  </button>
                  <button
                    onClick={() => remove(sc)}
                    className={`icon-btn h-6 rounded-md disabled:opacity-30 ${armedDelete === sc.id ? "w-auto bg-red-400/15 px-1 font-mono text-[9.5px] text-red-200" : "w-6 hover:text-red-300"}`}
                    aria-label="Delete schedule"
                    title={armedDelete === sc.id ? "Click again to delete" : "Delete"}
                  >
                    {armedDelete === sc.id ? "confirm" : <Trash2 size={11} />}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {activeQueue.length > 0 && (
        <div>
          <div className="mb-1 mt-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">Queue · {activeQueue.length} active</div>
          <ul className="space-y-1">
            {activeQueue.map((q) => (
              <li key={q.id} className="flex items-start gap-2 rounded-lg border border-white/[0.05] bg-black/15 px-2 py-1.5">
                <StatusPill status={q.status} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] text-white/70" title={q.prompt}>
                    {q.prompt}
                  </div>
                  <div className="font-mono text-[9.5px] text-white/30">
                    {q.trigger} · {relativeTime(q.enqueuedAt, now)}
                    {q.attempts > 1 ? ` · ${q.attempts} attempts` : ""}
                    {q.status === "queued" && retryAt(q) ? ` · retry ${relativeTime(retryAt(q), now)}` : ""}
                  </div>
                  {q.error && (
                    <div className="truncate font-mono text-[9.5px] text-red-300/70" title={q.error}>
                      {q.error}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => void cancel(q)}
                  disabled={!!busy}
                  className="flex-none rounded-md px-1.5 py-0.5 font-mono text-[10px] text-white/45 hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
                  aria-label={q.status === "running" ? "Stop this run" : "Cancel queued run"}
                >
                  {busy === `cancel-${q.id}` ? "…" : q.status === "running" ? "Stop" : "Cancel"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {finishedQueue.length > 0 && (
        <details className="rounded-lg border border-white/[0.05] bg-black/10 px-2 py-1">
          <summary className="cursor-pointer font-mono text-[9.5px] uppercase tracking-[0.14em] text-white/25">Recent runs · {finishedQueue.length}</summary>
          <ul className="mt-1 space-y-0.5">
            {finishedQueue.map((q) => (
              <li key={q.id} className="flex items-center gap-2 font-mono text-[10px] text-white/35">
                <StatusPill status={q.status} />
                <span className="min-w-0 flex-1 truncate" title={q.prompt}>
                  {q.prompt}
                </span>
                <span className="flex-none tabular-nums">{relativeTime(q.finishedAt, now)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
