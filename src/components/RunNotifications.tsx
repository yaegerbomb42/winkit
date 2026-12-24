"use client";

import { AlertTriangle, Bell, BellOff, Check, Square, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Entry } from "@/lib/agent";
import { daemonRunStatus, fetchHitl, type ActiveRunInfo, type Link } from "@/lib/daemon";
import {
  NOTIFY_HISTORY_KEY,
  appendHistory,
  badgedTitle,
  canonicalKeyForDecision,
  claimBrowserNotification,
  deriveLocalRun,
  diffNotify,
  localDaemonRunId,
  notifyStatusLine,
  parseHistory,
  stripTitleBadge,
  unseenCount,
  type NotifyDecision,
  type NotifyHistoryEntry,
  type NotifyKind,
  type NotifyPermission,
  type NotifySnapshot,
  type ObservedApproval,
  type ObservedRun,
} from "@/lib/runNotify";
import { getSettings, updateSettings, useSettings } from "@/lib/settings";

/**
 * Leave-and-return notifications UI (focus plan P1). All decisions come from
 * the pure layer in lib/runNotify.ts, fed by state the workspace already
 * has: local agent entries, the daemon's active-run registry, and the
 * existing HITL approvals endpoint. No new backend.
 *
 * Browser permission is requested ONLY from the toggle click below — never
 * on mount, never on run start. Denied/unsupported still gets the tab-title
 * badge + in-app history, and the status line says so plainly.
 */

const KIND_ICON: Record<NotifyKind, React.ReactNode> = {
  finished: <Check size={12} className="text-teal-300" />,
  failed: <AlertTriangle size={12} className="text-red-300" />,
  stopped: <Square size={11} className="text-white/50" />,
  ended: <Square size={11} className="text-amber-200" />,
  approval: <Bell size={12} className="text-amber-200" />,
};

function readPermission(): NotifyPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

function relative(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function RunNotifications({
  entries,
  running,
  sessionId,
  sessionTitle,
  daemonRuns,
  link,
}: {
  entries: Entry[];
  running: boolean;
  sessionId: string | null;
  sessionTitle: string;
  daemonRuns: ActiveRunInfo[] | undefined;
  link: Link;
}) {
  const settings = useSettings();
  const enabled = settings.runNotifications;
  const [permission, setPermission] = useState<NotifyPermission>(() => readPermission());
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(0);
  const [history, setHistory] = useState<NotifyHistoryEntry[]>(() => {
    try {
      return typeof window === "undefined" ? [] : parseHistory(localStorage.getItem(NOTIFY_HISTORY_KEY));
    } catch {
      return [];
    }
  });
  const [toasts, setToasts] = useState<NotifyDecision[]>([]);
  const [approvals, setApprovals] = useState<ObservedApproval[] | null>(null);
  // Daemon runs that left the registry: held as "running" in the snapshot
  // until /runs/:id/status resolves their real outcome (or "ended").
  const [departed, setDeparted] = useState<ObservedRun[]>([]);

  const prevSnapshot = useRef<NotifySnapshot | null>(null);
  const approvalsBaseline = useRef(false);
  const firstSeenAt = useRef(new Map<string, number>());
  const queuedToasts = useRef<NotifyDecision[]>([]);
  const baseTitle = useRef<string | null>(null);
  const historyRef = useRef<NotifyHistoryEntry[]>([]);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    baseTitle.current = stripTitleBadge(document.title);
  }, []);

  const persistHistory = useCallback((next: NotifyHistoryEntry[]) => {
    setHistory(next);
    try {
      localStorage.setItem(NOTIFY_HISTORY_KEY, JSON.stringify(next));
    } catch {}
  }, []);

  /* ── approvals: existing /hitl poll, only while opted in + online ── */
  useEffect(() => {
    if (!enabled || link !== "online") return;
    let alive = true;
    const load = () =>
      fetchHitl(getSettings())
        .then((hitl) => {
          if (!alive) return;
          setApprovals(
            (hitl.approvals ?? [])
              .filter((a) => a.status === "pending")
              .map((a) => ({ id: a.id, tool: a.tool, reason: a.reason })),
          );
        })
        .catch(() => {}); // older daemon / transient: keep last known, never invent
    void load();
    const t = setInterval(() => void load(), running ? 2500 : 6000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabled, link, running]);

  /* ── daemon registry departures -> terminal phase via existing status API ── */
  const localRunId = useMemo(() => localDaemonRunId(entries), [entries]);
  const activeDaemon = useMemo<ObservedRun[]>(
    () =>
      (daemonRuns ?? [])
        // The local turn is already observed via entries; don't double-count
        // the same run from the registry (by runId stamp or session match).
        .filter((r) => r.runId !== localRunId && !(sessionId && r.sessionId === sessionId))
        .map((r) => ({
          id: `daemon:${r.runId}`,
          label: r.label || r.cwd || "Daemon run",
          phase: "running" as const,
          startedAt: Date.parse(r.startedAt) || undefined,
        })),
    [daemonRuns, localRunId, sessionId],
  );
  const prevActiveDaemon = useRef<ObservedRun[]>([]);
  useEffect(() => {
    const prev = prevActiveDaemon.current;
    prevActiveDaemon.current = activeDaemon;
    const stillActive = new Set(activeDaemon.map((r) => r.id));
    const gone = prev.filter((r) => !stillActive.has(r.id));
    if (!gone.length) return;
    setDeparted((cur) => [...cur, ...gone.filter((g) => !cur.some((c) => c.id === g.id))].slice(-10));
    for (const g of gone) {
      const runId = g.id.replace(/^daemon:/, "");
      void daemonRunStatus(getSettings(), runId).then((st) => {
        // Map every terminal spelling the daemon/journal uses; "done" is
        // a completion, not an unknown ending (and must canonicalize to
        // the same dedupe key the continuity stream claims).
        const phase =
          st?.status === "completed" || st?.status === "done" ? "completed"
          : st?.status === "error" || st?.status === "failed" ? "error"
          : st?.status === "stopped" || st?.status === "cancelled" ? "stopped"
          : "ended";
        setDeparted((cur) => cur.map((c) => (c.id === g.id ? { ...c, phase } : c)));
      });
    }
  }, [activeDaemon]);

  /* ── snapshot diff -> decisions (built in-effect: first-seen times are refs) ── */
  useEffect(() => {
    const runs: ObservedRun[] = [];
    const local = deriveLocalRun(entries, running, sessionId, sessionTitle);
    if (local) {
      if (local.phase === "running" && !firstSeenAt.current.has(local.id)) firstSeenAt.current.set(local.id, Date.now());
      runs.push({ ...local, startedAt: firstSeenAt.current.get(local.id) });
    }
    runs.push(...activeDaemon, ...departed);
    const snapshot: NotifySnapshot = { runs, approvals: approvals ?? [] };

    // First approvals fetch is baseline (pending-at-load is shown by the
    // HITL UI itself), not a fresh "needs approval" announcement.
    if (approvals !== null && !approvalsBaseline.current) {
      approvalsBaseline.current = true;
      if (prevSnapshot.current) prevSnapshot.current = { ...prevSnapshot.current, approvals };
    }
    const visible = typeof document === "undefined" || document.visibilityState === "visible";
    const { decisions } = diffNotify(prevSnapshot.current, snapshot, {
      enabled,
      permission,
      visible,
      now: Date.now(),
      seen: new Set(historyRef.current.map((e) => e.key)),
    });
    // Advance even while disabled so enabling later never replays old news.
    prevSnapshot.current = snapshot;
    if (!decisions.length) return;
    persistHistory(appendHistory(historyRef.current, decisions));
    for (const d of decisions) {
      if (d.channels.browser && "Notification" in window && Notification.permission === "granted") {
        // Shared claim with the continuity client: one pop-up per daemon
        // event across both systems; canonical tag replaces cross-tab.
        const claimKey = canonicalKeyForDecision(d.key, localRunId);
        if (!claimBrowserNotification(claimKey)) {
          if (d.channels.toastOnReturn) queuedToasts.current = [...queuedToasts.current, d];
          continue;
        }
        try {
          const note = new Notification(d.title, { body: d.body, tag: claimKey });
          note.onclick = () => {
            window.focus();
            note.close();
          };
        } catch {}
      }
      if (d.channels.toastOnReturn) queuedToasts.current = [...queuedToasts.current, d];
    }
  }, [entries, running, sessionId, sessionTitle, activeDaemon, departed, enabled, permission, approvals, persistHistory, localRunId]);

  /* ── title badge while away; toasts + badge clear on return ── */
  const unseen = unseenCount(history);
  useEffect(() => {
    const apply = () => {
      const base = baseTitle.current ?? stripTitleBadge(document.title);
      if (document.visibilityState === "hidden" && enabled && unseen > 0) {
        document.title = badgedTitle(base, unseen);
      } else {
        document.title = base;
        if (queuedToasts.current.length) {
          const queued = queuedToasts.current;
          queuedToasts.current = [];
          setToasts((cur) => [...cur, ...queued].slice(-4));
          persistHistory(historyRef.current.map((e) => (queued.some((q) => q.key === e.key) ? { ...e, seen: true } : e)));
        }
      }
    };
    apply();
    document.addEventListener("visibilitychange", apply);
    return () => document.removeEventListener("visibilitychange", apply);
  }, [unseen, enabled, persistHistory]);

  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((cur) => cur.slice(1)), 9000);
    return () => clearTimeout(t);
  }, [toasts]);

  /* ── toggle: the ONLY place browser permission is requested ── */
  const toggle = useCallback(async () => {
    if (enabled) {
      updateSettings({ runNotifications: false });
      queuedToasts.current = [];
      if (baseTitle.current) document.title = baseTitle.current;
      return;
    }
    updateSettings({ runNotifications: true });
    if ("Notification" in window && Notification.permission === "default") {
      try {
        setPermission(await Notification.requestPermission());
      } catch {
        setPermission(readPermission());
      }
    } else {
      setPermission(readPermission());
    }
  }, [enabled]);

  const openPanel = () => {
    setNow(Date.now());
    setOpen((o) => !o);
    if (!open && unseen > 0) persistHistory(history.map((e) => ({ ...e, seen: true })));
  };

  return (
    <div className="relative flex-none">
      <button
        type="button"
        onClick={openPanel}
        className="neo-btn relative !h-7 !rounded-full !px-2 !text-[11.5px]"
        title={enabled ? "Run notifications on — finishes, failures and approvals while you're away" : "Run notifications off"}
        aria-label={`Run notifications ${enabled ? "on" : "off"}${unseen ? `, ${unseen} unseen` : ""}`}
        aria-expanded={open}
      >
        {enabled ? <Bell size={13} /> : <BellOff size={13} className="text-white/40" />}
        {unseen > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-teal-300 px-0.5 text-[9px] font-semibold text-black">
            {unseen > 9 ? "9+" : unseen}
          </span>
        )}
      </button>

      {open && (
        <div
          className="glass absolute right-0 top-9 z-50 w-[320px] max-w-[86vw] rounded-2xl p-3 text-[12px] text-white/80 shadow-xl"
          role="dialog"
          aria-label="Run notifications"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[13px] font-medium text-white/90">Notify me while I&apos;m away</div>
              <p className="mt-0.5 leading-snug text-white/50">{notifyStatusLine({ enabled, permission })}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Run notifications"
              onClick={() => void toggle()}
              className={`relative h-6 w-11 flex-none rounded-full border transition-colors ${enabled ? "border-teal-300/40 bg-teal-300/25" : "border-white/15 bg-white/[0.05]"}`}
            >
              <span className={`absolute top-0.5 rounded-full bg-white/90 transition-all ${enabled ? "left-[22px]" : "left-0.5"}`} style={{ height: 18, width: 18 }} />
            </button>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2">
            <span className="text-[10px] uppercase tracking-[0.14em] text-white/30">While you were away</span>
            {history.length > 0 && (
              <button type="button" className="flex items-center gap-1 text-[11px] text-white/40 hover:text-white/75" onClick={() => persistHistory([])}>
                <Trash2 size={11} /> Clear
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="py-2 text-white/40">
              Nothing yet. When a long run finishes, fails, or needs approval while this tab is in the background, it lands here.
            </p>
          ) : (
            <ul className="scroll max-h-[260px] space-y-2 overflow-y-auto py-1">
              {history.map((e) => (
                <li key={e.key} className="flex gap-2">
                  <span className="mt-0.5 flex-none">{KIND_ICON[e.kind]}</span>
                  <span className="min-w-0">
                    <span className="flex items-baseline gap-2">
                      <span className="truncate font-medium text-white/85">{e.title}</span>
                      <span className="flex-none text-[10px] text-white/30">{relative(e.at, now)}</span>
                    </span>
                    <span className="block leading-snug text-white/50">{e.body}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Return toasts: queued while backgrounded, shown on visibility return. */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex w-[320px] max-w-[86vw] flex-col gap-2" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.key} className="glass flex items-start gap-2 rounded-2xl p-3 text-[12px] text-white/80 shadow-xl">
              <span className="mt-0.5 flex-none">{KIND_ICON[t.kind]}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-white/90">{t.title}</span>
                <span className="block leading-snug text-white/55">{t.body}</span>
              </span>
              <button
                type="button"
                aria-label="Dismiss notification"
                className="flex-none text-white/40 hover:text-white/80"
                onClick={() => setToasts((cur) => cur.filter((x) => x.key !== t.key))}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
