/**
 * Leave-and-return notifications (focus plan P1): when a long run finishes,
 * fails, or needs approval while the tab is backgrounded, tell the user —
 * browser Notification (permission asked only from the user's toggle),
 * document.title badge, and an in-app toast + history entry on return.
 *
 * This module is the pure decision layer: no DOM, no React, no backend.
 * It derives everything from run/approval state the UI already polls
 * (agent entries, daemon active-run registry, HITL approvals), so there is
 * no new server surface. The component in components/RunNotifications.tsx
 * feeds snapshots in and renders the decisions out.
 *
 * Honesty rules baked in here:
 * - Permission denied / unsupported never pretends a browser notification
 *   will fire; the channels note says exactly what still works.
 * - A run whose outcome is unknown is "ended", never dressed up as success.
 * - First observation (page load / hydration) never notifies: a run that
 *   was already finished, or an approval already pending, when the tab
 *   opened is shown by the normal UI, not re-announced.
 * - Foreground transitions produce a history entry only — the user is
 *   looking at the log; a browser notification would be noise.
 */

export type NotifyKind = "finished" | "failed" | "stopped" | "ended" | "approval";

export type RunPhase = "running" | "paused" | "completed" | "error" | "stopped" | "ended";

/** One run as observed by the UI (local agent turn or daemon registry run). */
export type ObservedRun = {
  /** Stable identity: daemon runId when known, else session-scoped turn id. */
  id: string;
  label: string;
  phase: RunPhase;
  /** Epoch ms the run started, when known (daemon registry / first sighting). */
  startedAt?: number;
};

/** One pending HITL approval as observed via the existing /hitl poll. */
export type ObservedApproval = { id: string; tool: string; reason: string };

export type NotifySnapshot = { runs: ObservedRun[]; approvals: ObservedApproval[] };

export type NotifyPermission = "granted" | "denied" | "default" | "unsupported";

export type NotifyChannels = {
  /** Fire a browser Notification. Only when backgrounded + granted. */
  browser: boolean;
  /** Prefix document.title with an unseen-count badge. Background only. */
  titleBadge: boolean;
  /** Queue an in-app toast to show when the user returns. Background only. */
  toastOnReturn: boolean;
  /** Always record in the in-app history (the return surface). */
  history: boolean;
  /** Plain-language note about what will/won't happen, or null when all on. */
  note: string | null;
};

export type NotifyDecision = {
  kind: NotifyKind;
  /** Dedupe identity: one decision per run outcome / approval, ever. */
  key: string;
  title: string;
  body: string;
  at: number;
  channels: NotifyChannels;
};

export type NotifySuppression = { key: string; reason: "disabled" | "duplicate" | "first-observation" | "too-short" | "not-terminal" };

/**
 * Runs shorter than this don't earn a finish/fail notification — the user
 * barely had time to leave. Approvals always notify: the run is blocked on
 * the user no matter how young it is. Unknown start time never suppresses
 * (we can't prove it was short).
 */
export const NOTIFY_MIN_RUN_MS = 15_000;

export const NOTIFY_HISTORY_CAP = 50;
export const NOTIFY_HISTORY_KEY = "winkit.runNotifications.v1";

const oneLine = (text: string, max: number): string => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
};

const KIND_TITLE: Record<NotifyKind, string> = {
  finished: "Winkit run finished",
  failed: "Winkit run failed",
  stopped: "Winkit run stopped",
  ended: "Winkit run ended",
  approval: "Winkit needs your approval",
};

function decisionCopy(kind: NotifyKind, label: string, detail?: string): { title: string; body: string } {
  const name = oneLine(label, 90) || "Untitled run";
  switch (kind) {
    case "finished":
      return { title: KIND_TITLE.finished, body: `“${name}” completed. Open Winkit to see the result and replay.` };
    case "failed":
      return { title: KIND_TITLE.failed, body: `“${name}” hit an error${detail ? `: ${oneLine(detail, 140)}` : ""}. Open Winkit to inspect the log.` };
    case "stopped":
      return { title: KIND_TITLE.stopped, body: `“${name}” was stopped before it finished.` };
    case "ended":
      // Outcome unknown (registry run vanished, status unreachable): say so.
      return { title: KIND_TITLE.ended, body: `“${name}” is no longer running. Open Winkit to see how it ended.` };
    case "approval":
      return { title: KIND_TITLE.approval, body: `${name}${detail ? ` — ${oneLine(detail, 140)}` : ""}. The run is paused until you decide.` };
  }
}

/**
 * Which surfaces a decision may use, given the toggle, the browser
 * permission, and whether the tab is currently visible. Pure so the
 * denied/unsupported copy is testable and never overpromises.
 */
export function notifyChannels(opts: { enabled: boolean; permission: NotifyPermission; visible: boolean }): NotifyChannels {
  const { enabled, permission, visible } = opts;
  if (!enabled) return { browser: false, titleBadge: false, toastOnReturn: false, history: false, note: "Run notifications are off." };
  if (visible) {
    // Watching live: history only, no interruption. Permission state is
    // irrelevant until they actually leave.
    return { browser: false, titleBadge: false, toastOnReturn: false, history: true, note: null };
  }
  const base = { titleBadge: true, toastOnReturn: true, history: true };
  if (permission === "granted") return { ...base, browser: true, note: null };
  if (permission === "denied")
    return { ...base, browser: false, note: "Browser notifications are blocked for this site, so Winkit can't pop one up. The tab title badge and in-app history still work; unblock notifications in your browser's site settings to get pop-ups." };
  if (permission === "unsupported")
    return { ...base, browser: false, note: "This browser doesn't support notifications, so Winkit can't pop one up. The tab title badge and in-app history still work." };
  return { ...base, browser: false, note: "Browser notification permission hasn't been granted yet, so no pop-up will fire. The tab title badge and in-app history still work." };
}

/** Settings-row status line for the toggle, honest per permission state. */
export function notifyStatusLine(opts: { enabled: boolean; permission: NotifyPermission }): string {
  if (!opts.enabled) return "Off — long runs finish silently while you're away.";
  switch (opts.permission) {
    case "granted":
      return "On — browser notification, tab badge, and in-app history when a long run finishes, fails, or needs approval while this tab is in the background.";
    case "denied":
      return "On, but browser notifications are blocked for this site — only the tab badge and in-app history will fire. Unblock notifications in site settings for pop-ups.";
    case "unsupported":
      return "On — this browser has no Notification API, so only the tab badge and in-app history will fire.";
    case "default":
      return "On — browser permission not granted yet, so only the tab badge and in-app history will fire until you allow pop-ups.";
  }
}

const phaseKind = (phase: RunPhase): NotifyKind | null =>
  phase === "completed" ? "finished" : phase === "error" ? "failed" : phase === "stopped" ? "stopped" : phase === "ended" ? "ended" : null;

/**
 * Diff two snapshots into notification decisions.
 *
 * `prev === null` is the first observation after mount: everything in it is
 * baseline, nothing notifies. `seen` holds dedupe keys already decided in
 * earlier diffs (persisted by the caller across reloads via history), so a
 * re-render, reconnect replay, or approval that resolves and reappears can
 * never double-notify. The caller must advance its snapshot even when
 * disabled, so turning the toggle on later doesn't replay old outcomes.
 */
export function diffNotify(
  prev: NotifySnapshot | null,
  next: NotifySnapshot,
  opts: { enabled: boolean; permission: NotifyPermission; visible: boolean; now: number; seen?: ReadonlySet<string>; minRunMs?: number },
): { decisions: NotifyDecision[]; suppressed: NotifySuppression[] } {
  const decisions: NotifyDecision[] = [];
  const suppressed: NotifySuppression[] = [];
  const seen = opts.seen ?? new Set<string>();
  const minRunMs = opts.minRunMs ?? NOTIFY_MIN_RUN_MS;
  const channels = notifyChannels(opts);

  const emit = (kind: NotifyKind, key: string, label: string, detail?: string) => {
    if (!opts.enabled) return suppressed.push({ key, reason: "disabled" });
    if (seen.has(key) || decisions.some((d) => d.key === key)) return suppressed.push({ key, reason: "duplicate" });
    const { title, body } = decisionCopy(kind, label, detail);
    decisions.push({ kind, key, title, body, at: opts.now, channels });
  };

  if (prev === null) {
    for (const run of next.runs) if (phaseKind(run.phase)) suppressed.push({ key: `run:${run.id}:${run.phase}`, reason: "first-observation" });
    for (const a of next.approvals) suppressed.push({ key: `approval:${a.id}`, reason: "first-observation" });
    return { decisions, suppressed };
  }

  const prevRuns = new Map(prev.runs.map((r) => [r.id, r]));
  for (const run of next.runs) {
    const kind = phaseKind(run.phase);
    if (!kind) continue;
    const key = `run:${run.id}:${run.phase}`;
    const before = prevRuns.get(run.id);
    if (!before) {
      // Appeared already-terminal without ever being seen running (hydration,
      // another tab's finished run surfacing): baseline, not news.
      suppressed.push({ key, reason: "first-observation" });
      continue;
    }
    if (phaseKind(before.phase)) {
      // Already terminal last snapshot; same outcome re-observed.
      if (before.phase === run.phase) suppressed.push({ key, reason: "duplicate" });
      continue;
    }
    const startedAt = run.startedAt ?? before.startedAt;
    if (startedAt !== undefined && opts.now - startedAt < minRunMs) {
      suppressed.push({ key, reason: "too-short" });
      continue;
    }
    emit(kind, key, run.label);
  }

  const prevApprovals = new Set(prev.approvals.map((a) => a.id));
  for (const a of next.approvals) {
    if (prevApprovals.has(a.id)) continue; // still pending, already announced
    emit("approval", `approval:${a.id}`, a.tool ? `Approval needed: ${a.tool}` : "Approval needed", a.reason);
  }

  return { decisions, suppressed };
}

/* ── document.title badge ── */

const BADGE_RE = /^\(\d+\)\s+/;

export const stripTitleBadge = (title: string): string => title.replace(BADGE_RE, "");

/** "(2) Winkit" while unseen decisions wait; plain title at zero. Idempotent. */
export function badgedTitle(title: string, unseen: number): string {
  const base = stripTitleBadge(title) || "Winkit";
  return unseen > 0 ? `(${unseen}) ${base}` : base;
}

/* ── in-app history (the return surface) ── */

export type NotifyHistoryEntry = { kind: NotifyKind; key: string; title: string; body: string; at: number; seen: boolean };

/** Newest first, deduped by key, capped. Existing entries keep their seen flag. */
export function appendHistory(list: NotifyHistoryEntry[], decisions: NotifyDecision[], cap = NOTIFY_HISTORY_CAP): NotifyHistoryEntry[] {
  const have = new Set(list.map((e) => e.key));
  const fresh = decisions
    .filter((d) => !have.has(d.key))
    .map((d) => ({ kind: d.kind, key: d.key, title: d.title, body: d.body, at: d.at, seen: false }));
  return [...fresh.reverse(), ...list].slice(0, Math.max(0, cap));
}

export const unseenCount = (list: NotifyHistoryEntry[]): number => list.filter((e) => !e.seen).length;

export function parseHistory(raw: string | null): NotifyHistoryEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is NotifyHistoryEntry =>
          !!e && typeof e === "object" && typeof (e as NotifyHistoryEntry).key === "string" && typeof (e as NotifyHistoryEntry).title === "string",
      )
      .slice(0, NOTIFY_HISTORY_CAP)
      .map((e) => ({ kind: e.kind, key: e.key, title: e.title, body: String(e.body ?? ""), at: Number(e.at) || 0, seen: !!e.seen }));
  } catch {
    return [];
  }
}

/* ── deriving the local run's phase from existing agent entries ── */

export type NotifyEntryLike = { kind: string; tag?: string; text?: string; err?: boolean; runId?: string };

/**
 * The local agent exposes `running: boolean` + entries, not a terminal
 * status. Derive the current turn's phase honestly from the entries since
 * the last user prompt: a stopped marker wins, then any error entry means
 * failed, otherwise a finished turn completed. Returns null when there is
 * no turn to observe yet.
 */
export function deriveLocalRun(
  entries: NotifyEntryLike[],
  running: boolean,
  sessionId: string | null,
  sessionTitle: string,
): ObservedRun | null {
  let lastUser = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser < 0) return null;
  const turn = entries.slice(lastUser);
  const prompt = oneLine(turn[0].text ?? "", 90);
  const label = prompt || oneLine(sessionTitle, 90) || "Winkit run";
  let phase: RunPhase = "running";
  if (!running) {
    if (turn.some((e) => e.kind === "status" && e.tag === "stopped")) phase = "stopped";
    else if (turn.some((e) => e.err || e.kind === "error")) phase = "error";
    else phase = "completed";
  }
  // Identity must be stable across the running→terminal flip, so it cannot
  // be the daemon runId (entries only learn it mid-turn). Session + turn
  // position is append-stable; daemon-registry runs are deduped against
  // localDaemonRunId() by the caller instead.
  return { id: `${sessionId ?? "local"}:turn:${lastUser}`, label, phase };
}

/** Daemon runId stamped on the current turn's entries, if known yet. */
export function localDaemonRunId(entries: NotifyEntryLike[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].runId) return entries[i].runId as string;
    if (entries[i].kind === "user") return null;
  }
  return null;
}

/* ── cross-system browser-notification dedupe ──
 *
 * Two systems can announce the same daemon event: this module's UI
 * decisions (components/RunNotifications) and the continuity client
 * (lib/continuity, daemon /notifications/stream). They must share ONE
 * canonical identity per event — used as both the claim-registry key and
 * the browser Notification `tag` (same tag replaces, never stacks, even
 * across tabs racing the registry) — or the user gets two pop-ups for
 * one run finish / approval.
 */

/** Canonical key for a daemon run outcome, whatever spelling arrived. */
export function canonicalDaemonNotifyKey(runId: string, status: string | null | undefined): string {
  const phase =
    status === "completed" || status === "done" ? "completed"
    : status === "error" || status === "failed" ? "error"
    : status === "stopped" || status === "cancelled" ? "stopped"
    : "ended";
  return `run:daemon:${runId}:${phase}`;
}

/** Canonical key for a HITL approval (already the diffNotify key shape). */
export const canonicalApprovalNotifyKey = (approvalId: string): string => `approval:${approvalId}`;

/**
 * Canonical key a UI decision must claim before popping a browser
 * notification. Daemon-registry and approval decisions already carry
 * canonical keys; a local-turn decision maps through its daemon runId
 * when known (the continuity stream announces that same runId).
 */
export function canonicalKeyForDecision(key: string, localRunId: string | null): string {
  if (key.startsWith("run:daemon:") || key.startsWith("approval:")) return key;
  const phase = key.split(":").pop();
  if (localRunId && phase && ["completed", "error", "stopped", "ended"].includes(phase)) {
    return canonicalDaemonNotifyKey(localRunId, phase);
  }
  return key;
}

export const NOTIFY_CLAIMS_KEY = "winkit.runNotifications.claims.v1";
export const NOTIFY_CLAIMS_CAP = 200;

export type NotifyClaimStorage = {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
};

const defaultClaimStorage = (): NotifyClaimStorage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/**
 * Exactly-once claim for one browser notification, persisted across
 * reloads and shared by both notification systems. Returns true only
 * for the first claimer. Storage failure/corruption fails OPEN (claim
 * granted, tag replacement still dedupes) rather than wedging every
 * future notification.
 */
export function claimBrowserNotification(key: string, storage: NotifyClaimStorage | null = defaultClaimStorage()): boolean {
  if (!key) return false;
  if (!storage) return true;
  let claims: string[] = [];
  try {
    const parsed = JSON.parse(storage.getItem(NOTIFY_CLAIMS_KEY) || "[]") as unknown;
    if (Array.isArray(parsed)) claims = parsed.filter((c): c is string => typeof c === "string");
  } catch {
    claims = [];
  }
  if (claims.includes(key)) return false;
  claims.push(key);
  try {
    storage.setItem(NOTIFY_CLAIMS_KEY, JSON.stringify(claims.slice(-NOTIFY_CLAIMS_CAP)));
  } catch (e) {
    // Quota/private-mode: claim still granted; the in-page caller dedupes
    // via its own seen-set and the shared Notification tag replaces.
    console.warn("winkit: notification claim not persisted", e);
    return true;
  }
  return true;
}
