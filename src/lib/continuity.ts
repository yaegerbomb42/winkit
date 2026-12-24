"use client";

/**
 * Leave-and-return client (focus plan lane 5). Run state lives on the daemon
 * journal, not in this tab: the tab sends a "tab" presence heartbeat (losing
 * it never pauses work), reconnects from any device with the same pairing
 * identity via /session/snapshot, and surfaces finish/approval notifications
 * (web Notification when hidden + permission granted; daemon also fires the
 * channel hook). Machine heartbeats come from the helper/runner, not here.
 */
import { daemonBase, daemonHeaders, SseParser } from "./daemon";
import { canonicalApprovalNotifyKey, canonicalDaemonNotifyKey, claimBrowserNotification } from "./runNotify";
import type { Settings } from "./settings";

export type RunNotification = {
  id: number;
  kind: "run-finished" | "approval-pending" | "run-paused" | "run-resumed";
  workspaceId: string;
  runId: string | null;
  approvalId: string | null;
  status: string | null;
  title: string;
  body: string;
  trajectory: string | null;
  at: string;
};

export type SessionSnapshot = {
  workspaceId: string;
  machine: "present" | "lost" | "unknown";
  presence: { deviceId: string; kind: "tab" | "machine"; lastSeenAt: number; lost: boolean }[];
  contexts: unknown;
  runs: Record<string, unknown>[];
  activeRunIds: string[];
  pendingApprovals: Record<string, unknown>[];
  notifications: RunNotification[];
  notificationCursor: number;
};

const DEVICE_KEY = "winkit-device-id";
const CURSOR_KEY = "winkit-notification-cursor";

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = "tab-" + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "tab-unknown";
  }
}

export async function fetchSessionSnapshot(s: Settings): Promise<SessionSnapshot | null> {
  const after = Number(localStorage.getItem(CURSOR_KEY) || 0) || 0;
  const r = await fetch(daemonBase(s) + "/session/snapshot?afterNotification=" + after, {
    headers: daemonHeaders(s), credentials: "include", cache: "no-store",
  }).catch(() => null);
  if (!r || !r.ok) return null;
  return (await r.json()) as SessionSnapshot;
}

/** Tab presence heartbeat; returns a stop function. Never pauses work. */
export function startTabPresence(s: Settings, intervalMs = 30_000): () => void {
  const beat = () => {
    void fetch(daemonBase(s) + "/presence/heartbeat", {
      method: "POST", headers: daemonHeaders(s), credentials: "include",
      body: JSON.stringify({ kind: "tab", deviceId: deviceId() }),
    }).catch(() => {});
  };
  beat();
  const timer = setInterval(beat, intervalMs);
  return () => clearInterval(timer);
}

const shown = new Set<number>();

/** Advance the catch-up cursor monotonically; a replayed older note must never rewind it. */
export function markNotificationSeen(note: RunNotification): void {
  shown.add(note.id);
  if (shown.size > 500) {
    for (const id of shown) {
      if (id < note.id) shown.delete(id);
      if (shown.size <= 500) break;
    }
  }
  try {
    const cur = Number(localStorage.getItem(CURSOR_KEY) || 0) || 0;
    if (note.id > cur) localStorage.setItem(CURSOR_KEY, String(note.id));
  } catch (e) {
    // Private-mode/quota: in-memory `shown` still dedupes this tab;
    // a reload may replay from the daemon cursor, which dedupes again.
    console.warn("winkit: notification cursor not persisted", e);
  }
}

/**
 * Show a web notification once per daemon event, only when hidden and
 * the user has run notifications enabled. Dedupe is shared with the
 * leave-and-return UI (lib/runNotify claim registry + canonical tag):
 * whichever system announces a run finish / approval first wins, the
 * other stays silent. Returns true when the event has been announced
 * (by either system), so callers don't add a duplicate status entry.
 */
export function showWebNotification(note: RunNotification, opts: { enabled?: boolean } = {}): boolean {
  if (shown.has(note.id)) return true;
  markNotificationSeen(note);
  if (opts.enabled === false) return false;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
  if (typeof document !== "undefined" && !document.hidden) return false;
  const key =
    note.kind === "approval-pending" && note.approvalId
      ? canonicalApprovalNotifyKey(note.approvalId)
      : note.kind === "run-finished" && note.runId
        ? canonicalDaemonNotifyKey(note.runId, note.status)
        : null; // paused/resumed repeat per cycle: no exactly-once claim
  if (key && !claimBrowserNotification(key)) return true; // UI already announced it
  const tag = key ?? "winkit-" + note.kind + "-" + (note.runId || note.id) + "-" + note.id;
  try {
    new Notification(note.title || "Winkit", { body: note.body || "", tag });
    return true;
  } catch {
    return false;
  }
}

/** Must be called from a user gesture; never auto-requested on load. */
export async function requestNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.requestPermission();
}

/**
 * Follow the daemon notification stream with cursor catch-up + reconnect.
 * Missed notifications (tab closed, other device) replay from the cursor.
 */
export function watchNotifications(s: Settings, onNote: (n: RunNotification) => void): () => void {
  let stopped = false;
  const ac = new AbortController();
  void (async () => {
    let attempt = 0;
    while (!stopped) {
      try {
        const after = Number(localStorage.getItem(CURSOR_KEY) || 0) || 0;
        const r = await fetch(daemonBase(s) + "/notifications/stream?after=" + after, {
          headers: { ...daemonHeaders(s), accept: "text/event-stream" },
          credentials: "include", signal: ac.signal,
        });
        if (!r.ok || !r.body) throw new Error("stream " + r.status);
        attempt = 0;
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        const parser = new SseParser();
        for (;;) {
          const { done, value } = await reader.read();
          if (done || stopped) break;
          for (const frame of parser.push(dec.decode(value, { stream: true }))) {
            if (!frame.data) continue;
            try { onNote(JSON.parse(frame.data) as RunNotification); } catch {}
          }
        }
      } catch {
        if (stopped || ac.signal.aborted) return;
      }
      if (++attempt > 20) return;
      await new Promise((res) => setTimeout(res, Math.min(8000, 400 * 2 ** attempt)));
    }
  })();
  return () => { stopped = true; ac.abort(); };
}
