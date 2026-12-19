"use client";

import { Bell, Eye, Moon, Pause, Play, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getSettings } from "@/lib/settings";
import { relativeTime } from "@/lib/scheduler";
import {
  ackBrief,
  createWatcher,
  deleteWatcher,
  fetchProactive,
  generateBrief,
  trajectoryUrl,
  updateProactiveSettings,
  updateWatcher,
  type ProactiveSnapshot,
  type WatcherKind,
} from "@/lib/proactive";
import {
  CHECK_DEFAULT_MINUTES,
  CHECK_PRESETS,
  COOLDOWN_DEFAULT_MINUTES,
  COOLDOWN_PRESETS,
  formatMinutes,
  presetOptions,
  watcherStatus,
  type WatcherState,
} from "@/lib/watcherSchedule";

const STATE_TONE: Record<WatcherState, string> = {
  paused: "border-white/[0.12] text-white/40",
  error: "border-red-300/30 text-red-200/90",
  cooling: "border-amber-300/30 text-amber-200/90",
  due: "border-teal-300/30 text-teal-200",
  waiting: "border-white/[0.12] text-white/50",
};

const KINDS: { id: WatcherKind; label: string; targetHint: string }[] = [
  { id: "file", label: "File", targetHint: "workspace-relative path, e.g. docs/plan.md" },
  { id: "url", label: "URL", targetHint: "https://example.com/status" },
  { id: "job", label: "Job", targetHint: "schedule or queue id (s-… / q-…)" },
  { id: "scoreboard", label: "Scoreboard", targetHint: ".winkit/autonomous/scoreboard-history.jsonl" },
];

/**
 * Proactive panel: briefs feed, watchers, quiet hours, follow-through opt-in.
 * Everything here runs on the daemon/runner queue — grunt tier by default,
 * capped, and stopped by the runner pause-all kill switch.
 */
export function ProactivePanel() {
  const [snap, setSnap] = useState<ProactiveSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ kind: WatcherKind; target: string; prompt: string; name: string; checkEveryMinutes: number; cooldownMinutes: number } | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setSnap(await fetchProactive(getSettings()));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "proactive unreachable");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchProactive(getSettings())
        .then((next) => { if (alive) { setSnap(next); setError(""); } })
        .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "proactive unreachable"); });
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "action failed");
    } finally {
      setBusy(false);
    }
  };

  const s = getSettings();
  const settings = snap?.settings;
  const now = snap?.now ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[12px] text-white/80">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-white/90">
            <Sparkles size={13} /> Proactive
            {snap && snap.unreadBriefs > 0 && (
              <span className="rounded-full border border-teal-300/30 bg-teal-300/[0.08] px-1.5 font-mono text-[9px] text-teal-200">{snap.unreadBriefs} new</span>
            )}
          </div>
          <div className="text-[11px] text-white/45">
            Briefs, watchers and follow-through on the runner queue · grunt tier by default
            {snap?.quietNow ? " · quiet hours now" : ""}
            {snap?.activity?.lastRunAt
              ? ` · last proactive run ${relativeTime(snap.activity.lastRunAt, now)}${snap.activity.lastStatus ? ` (${snap.activity.lastStatus})` : ""}`
              : ""}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button className="seg !h-7 !px-2" title="Refresh" onClick={() => void refresh()}>
            <RefreshCw size={12} />
          </button>
          <button className="seg !h-7 !px-2.5" disabled={busy} title="Generate a brief now" onClick={() => void act(() => generateBrief(s))}>
            <Bell size={12} /> Brief now
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-300/25 bg-red-300/[0.06] px-2.5 py-2 text-red-200/90">{error}</div>}
      {snap?.pausedAll && (
        <div className="rounded-lg border border-amber-300/25 bg-amber-300/[0.06] px-2.5 py-2 text-amber-200/90">
          Kill switch on — proactive jobs will not start until the runner is resumed.
        </div>
      )}

      {/* Briefs feed */}
      <div className="flex flex-col gap-1.5">
        <div className="font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">Briefs</div>
        {snap && snap.briefs.length === 0 && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-3 text-white/45">
            No briefs yet. Morning/evening briefs appear here only when something changed — silence otherwise.
          </div>
        )}
        {snap?.briefs.map((b) => (
          <div key={b.id} className={`rounded-xl border px-3 py-2 ${b.readAt ? "border-white/[0.05] bg-white/[0.015]" : "border-teal-300/20 bg-teal-300/[0.04]"}`}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-medium text-white/85">{b.title}</span>
              <span className="flex-none font-mono text-[9.5px] text-white/35">{relativeTime(b.createdAt, now)}</span>
              {!b.readAt && (
                <button className="seg !h-6 !px-1.5" disabled={busy} onClick={() => void act(() => ackBrief(s, b.id))}>Read</button>
              )}
            </div>
            <ul className="mt-1 space-y-0.5">
              {b.items.map((it, i) => {
                const url = trajectoryUrl(s, it.runId);
                return (
                  <li key={i} className="flex items-start gap-1.5 text-[11.5px] leading-snug text-white/65">
                    <span className={`mt-0.5 flex-none rounded-full border px-1 font-mono text-[8.5px] uppercase ${it.kind === "attention" ? "border-amber-300/30 text-amber-200/90" : "border-white/[0.12] text-white/40"}`}>{it.kind}</span>
                    <span className="min-w-0 flex-1">{it.text}</span>
                    {url && <a className="flex-none text-teal-200/70 underline-offset-2 hover:underline" href={url} target="_blank" rel="noreferrer">trajectory</a>}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {/* Watchers */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">Watchers</span>
          <span className="flex-1" />
          <button className="seg !h-6 !px-2" onClick={() => setDraft(draft ? null : { kind: "file", target: "", prompt: "", name: "", checkEveryMinutes: CHECK_DEFAULT_MINUTES, cooldownMinutes: COOLDOWN_DEFAULT_MINUTES })}>
            {draft ? <X size={11} /> : <Plus size={11} />} {draft ? "Close" : "New"}
          </button>
        </div>
        {draft && (
          <div className="space-y-2 rounded-xl border border-white/[0.08] bg-black/25 p-2.5">
            <div className="flex gap-0.5" role="group" aria-label="Watcher kind">
              {KINDS.map((k) => (
                <button key={k.id} className="seg !h-6 !px-2 text-[10.5px]" data-on={draft.kind === k.id} onClick={() => setDraft({ ...draft, kind: k.id })}>
                  {k.label}
                </button>
              ))}
            </div>
            <input className="field !h-7 text-[11.5px]" placeholder={KINDS.find((k) => k.id === draft.kind)?.targetHint} aria-label="Watcher target"
              value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
            <textarea rows={2} className="field !h-auto resize-y py-2 text-[12px]" placeholder="What should the agent do when this changes?" aria-label="Watcher prompt"
              value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
            <input className="field !h-7 text-[11.5px]" placeholder="Name (optional)" aria-label="Watcher name"
              value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/55">
              <label className="flex items-center gap-1.5">Check every
                <select className="field !h-7 !w-auto font-mono !text-[11px]" aria-label="Check interval" value={draft.checkEveryMinutes}
                  onChange={(e) => setDraft({ ...draft, checkEveryMinutes: Number(e.target.value) })}>
                  {CHECK_PRESETS.map((m) => <option key={m} value={m}>{formatMinutes(m)}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1.5">Cooldown
                <select className="field !h-7 !w-auto font-mono !text-[11px]" aria-label="Cooldown after firing" value={draft.cooldownMinutes}
                  onChange={(e) => setDraft({ ...draft, cooldownMinutes: Number(e.target.value) })}>
                  {COOLDOWN_PRESETS.map((m) => <option key={m} value={m}>{formatMinutes(m)}</option>)}
                </select>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[10.5px] text-white/35">Fires only on change, after cooldown · grunt tier · report lands in Briefs</span>
              <span className="flex-1" />
              <button className="neo-btn h-7 rounded-lg px-2.5 text-[11px]" disabled={busy || !draft.target.trim() || !draft.prompt.trim()}
                onClick={() => void act(async () => { await createWatcher(s, draft); setDraft(null); })}>
                Create watcher
              </button>
            </div>
          </div>
        )}
        {snap && snap.watchers.length === 0 && !draft && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-3 text-white/45">
            No watchers. Watch a file, URL, job or the scoreboard — the agent runs only when it changes.
          </div>
        )}
        {snap?.watchers.map((w) => {
          const status = watcherStatus(w, now);
          return (
          <div key={w.id} className="flex items-start gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-2.5 py-2">
            <Eye size={12} className="mt-0.5 flex-none text-white/40" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 truncate text-white/85">{w.name || w.prompt}</span>
                <span className={`flex-none rounded-full border px-1.5 font-mono text-[8.5px] uppercase ${STATE_TONE[status.state]}`}>{status.label}</span>
              </div>
              {w.name && <div className="truncate text-[11px] text-white/45">{w.prompt}</div>}
              <div className="flex flex-wrap gap-x-2 font-mono text-[9.5px] text-white/35">
                <span>{w.kind}: {w.target}</span>
                <span>{w.tier}</span>
                <span>fired {w.fireCount}×</span>
                <span>{w.lastFiredAt ? `last fired ${relativeTime(w.lastFiredAt, now)}` : "never fired"}</span>
                {w.lastCheckedAt ? <span>checked {relativeTime(w.lastCheckedAt, now)}</span> : <span>never checked</span>}
                {status.nextCheckAt !== null && (
                  <span title="Earliest the daemon may check again — it fires only if the target changed">
                    next check {status.nextCheckAt <= now ? "due now" : relativeTime(status.nextCheckAt, now)}
                  </span>
                )}
                {status.cooldownUntil && <span>cooldown lifts {relativeTime(status.cooldownUntil, now)}</span>}
                {w.lastError && <span className="text-red-300/80">{w.lastError}</span>}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-white/45">
                <label className="flex items-center gap-1">every
                  <select className="field !h-6 !w-auto font-mono !text-[10.5px]" aria-label={`Check interval for ${w.name || w.target}`} value={w.checkEveryMinutes} disabled={busy}
                    onChange={(e) => void act(() => updateWatcher(s, w.id, { checkEveryMinutes: Number(e.target.value) }))}>
                    {presetOptions(CHECK_PRESETS, w.checkEveryMinutes).map((m) => <option key={m} value={m}>{formatMinutes(m)}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1">cooldown
                  <select className="field !h-6 !w-auto font-mono !text-[10.5px]" aria-label={`Cooldown for ${w.name || w.target}`} value={w.cooldownMinutes} disabled={busy}
                    onChange={(e) => void act(() => updateWatcher(s, w.id, { cooldownMinutes: Number(e.target.value) }))}>
                    {presetOptions(COOLDOWN_PRESETS, w.cooldownMinutes).map((m) => <option key={m} value={m}>{formatMinutes(m)}</option>)}
                  </select>
                </label>
                <span className="text-white/30">fires only on change · report in Briefs above</span>
              </div>
            </div>
            <div className="flex flex-none items-center gap-1">
              <button className="seg !h-6 !px-1.5" title={w.enabled ? "Pause watcher" : "Resume watcher"} disabled={busy}
                onClick={() => void act(() => updateWatcher(s, w.id, { enabled: !w.enabled }))}>
                {w.enabled ? <Pause size={11} /> : <Play size={11} />}
              </button>
              <button className={`seg !h-6 !px-1.5 ${armedDelete === w.id ? "text-red-200" : ""}`} title="Delete watcher" disabled={busy}
                onClick={() => {
                  if (armedDelete !== w.id) return setArmedDelete(w.id);
                  setArmedDelete(null);
                  void act(() => deleteWatcher(s, w.id));
                }}>
                {armedDelete === w.id ? "confirm" : <Trash2 size={11} />}
              </button>
            </div>
          </div>
          );
        })}
      </div>

      {/* Settings */}
      {settings && (
        <div className="flex flex-col gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
          <div className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/25">
            <Moon size={10} /> Proactive settings
          </div>
          <label className="flex items-center gap-2 text-[11.5px] text-white/65">
            <input type="checkbox" checked={settings.enabled} disabled={busy}
              onChange={(e) => void act(() => updateProactiveSettings(s, { enabled: e.target.checked }))} />
            Proactive layer enabled
          </label>
          <label className="flex items-center gap-2 text-[11.5px] text-white/65">
            <input type="checkbox" checked={settings.briefsEnabled} disabled={busy}
              onChange={(e) => void act(() => updateProactiveSettings(s, { briefsEnabled: e.target.checked }))} />
            Morning {settings.morningBriefAt} / evening {settings.eveningBriefAt} briefs (silent when nothing new)
          </label>
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-white/65">
            <span>Quiet hours</span>
            <input type="time" className="field !h-7 !w-24 font-mono !text-[11px]" value={settings.quietStart ?? ""} aria-label="Quiet hours start"
              onChange={(e) => void act(() => updateProactiveSettings(s, { quietStart: e.target.value || null }))} />
            <span>–</span>
            <input type="time" className="field !h-7 !w-24 font-mono !text-[11px]" value={settings.quietEnd ?? ""} aria-label="Quiet hours end"
              onChange={(e) => void act(() => updateProactiveSettings(s, { quietEnd: e.target.value || null }))} />
          </div>
          <label className="flex items-center gap-2 text-[11.5px] text-white/65">
            <input type="checkbox" checked={settings.followThroughEnabled} disabled={busy}
              onChange={(e) => void act(() => updateProactiveSettings(s, { followThroughEnabled: e.target.checked }))} />
            Follow-through look-back after {settings.followThroughQuietMinutes}m quiet (opt-in)
          </label>
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-white/65">
            <span>Daily proactive spend cap $</span>
            <input type="number" min={0} step="0.5" className="field !h-7 !w-20 font-mono !text-[11px]" defaultValue={settings.dailySpendCapUsd || ""} placeholder="none" aria-label="Daily proactive spend cap"
              onBlur={(e) => void act(() => updateProactiveSettings(s, { dailySpendCapUsd: Math.max(0, Number(e.target.value) || 0) }))} />
          </div>
        </div>
      )}
    </div>
  );
}
