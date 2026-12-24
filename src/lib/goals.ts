/**
 * Goals, tracking & reminders — the durable personal-agent-OS layer.
 *
 * A goal is a durable outcome (title, description, subgoals, activity log,
 * linked runs/jobs/memories). A tracked item is a concrete commitment
 * (reservation, delivery, project…) with a due date and a status lifecycle.
 * A reminder fires once or recurs, surfaces in the web app, and can enqueue
 * a runner job so the agent acts on it 24/7.
 *
 * Persistence is disk-backed in the daemon (~/.winkit/goals.json, atomic
 * writes, survives restart); the browser keeps a localStorage mirror so the
 * panel and the context bubble work web-only and offline. The daemon copy
 * wins whenever it is reachable. Agent-proposed goal updates land as
 * proposals and only apply on explicit user approval.
 *
 * The domain functions are pure and isomorphic (tested directly); the
 * client half at the bottom talks to the daemon like src/lib/runner.ts.
 */

import { daemonBase, getComputeRoute } from "./daemon";
import type { Settings } from "./settings";

/* ───────────── types ───────────── */

export type GoalStatus = "active" | "completed" | "archived";
export type ActivityKind = "progress" | "setback" | "decision" | "note";
export type TrackedKind = "reservation" | "delivery" | "reminder" | "project" | "other";
export type TrackedStatus = "open" | "waiting" | "done" | "cancelled";
export type ReminderStatus = "pending" | "delivered" | "snoozed" | "completed" | "cancelled";
export type Recurrence = { every: "day" | "week" | "month"; interval: number } | null;

export type GoalActivity = {
  id: string;
  kind: ActivityKind;
  text: string;
  at: number;
  /** Run/job that produced this entry, when it came from agent work. */
  runId?: string | null;
  jobId?: string | null;
};

export type Goal = {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  status: GoalStatus;
  parentId: string | null;
  /** Include this goal in the Goals context bubble. */
  inContext: boolean;
  activity: GoalActivity[];
  links: { runs: string[]; jobs: string[]; memories: string[] };
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
};

export type TrackedItem = {
  id: string;
  workspaceId: string;
  kind: TrackedKind;
  title: string;
  detail: string;
  status: TrackedStatus;
  dueAt: number | null;
  goalId: string | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
};

export type Reminder = {
  id: string;
  workspaceId: string;
  title: string;
  detail: string;
  dueAt: number;
  recurrence: Recurrence;
  status: ReminderStatus;
  goalId: string | null;
  /** When due, also enqueue a runner job so the agent surfaces/acts on it. */
  deliverViaAgent: boolean;
  deliveredAt: number | null;
  snoozedUntil: number | null;
  deliveries: number;
  lastJobId: string | null;
  createdAt: number;
  updatedAt: number;
};

/** An agent-proposed goal change; applies only on user approval. */
export type GoalProposal = {
  id: string;
  workspaceId: string;
  goalId: string | null; // null = propose a new goal
  kind: "activity" | "complete" | "create" | "subgoal";
  title: string;
  text: string;
  activityKind: ActivityKind;
  runId: string | null;
  jobId: string | null;
  status: "pending" | "approved" | "rejected";
  createdAt: number;
  decidedAt: number | null;
};

export type GoalsStore = {
  version: 1;
  goals: Goal[];
  tracked: TrackedItem[];
  reminders: Reminder[];
  proposals: GoalProposal[];
  updatedAt: number;
};

export const emptyGoalsStore = (now = Date.now()): GoalsStore => ({
  version: 1, goals: [], tracked: [], reminders: [], proposals: [], updatedAt: now,
});

/* ───────────── normalization (defensive rebuild, daemon + import share it) ───────────── */

const ID_RE = /^[a-z]-[a-z0-9]{6,32}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
const optNum = (v: unknown) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const idList = (v: unknown) =>
  [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && !!x).map((x) => x.slice(0, 120)))].slice(0, 100);

export function normalizeRecurrence(raw: unknown): Recurrence {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!["day", "week", "month"].includes(String(r.every))) return null;
  const interval = Math.max(1, Math.min(52, Math.round(Number(r.interval) || 1)));
  return { every: r.every as "day" | "week" | "month", interval };
}

export function normalizeGoalsStore(raw: unknown, now = Date.now()): GoalsStore {
  const store = emptyGoalsStore(now);
  if (!raw || typeof raw !== "object") return store;
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const take = (id: unknown) => {
    const s = String(id ?? "");
    if (!ID_RE.test(s) || seen.has(s)) return null;
    seen.add(s);
    return s;
  };
  for (const g of Array.isArray(r.goals) ? r.goals : []) {
    if (!g || typeof g !== "object") continue;
    const o = g as Record<string, unknown>;
    const id = take(o.id);
    const title = str(o.title, 200).trim();
    if (!id || !title) continue;
    const links = (o.links && typeof o.links === "object" ? o.links : {}) as Record<string, unknown>;
    store.goals.push({
      id,
      workspaceId: str(o.workspaceId, 80) || "default",
      title,
      description: str(o.description, 4000),
      status: (["active", "completed", "archived"].includes(String(o.status)) ? o.status : "active") as GoalStatus,
      parentId: typeof o.parentId === "string" && ID_RE.test(o.parentId) ? o.parentId : null,
      inContext: o.inContext !== false,
      activity: (Array.isArray(o.activity) ? o.activity : []).slice(-200).flatMap((a) => {
        if (!a || typeof a !== "object") return [];
        const x = a as Record<string, unknown>;
        const text = str(x.text, 2000).trim();
        if (!text) return [];
        return [{
          id: typeof x.id === "string" && ID_RE.test(x.id) ? x.id : `a-${id.slice(2, 10)}${store.goals.length}`,
          kind: (["progress", "setback", "decision", "note"].includes(String(x.kind)) ? x.kind : "note") as ActivityKind,
          text,
          at: num(x.at, now),
          runId: typeof x.runId === "string" ? x.runId.slice(0, 120) : null,
          jobId: typeof x.jobId === "string" ? x.jobId.slice(0, 120) : null,
        }];
      }),
      links: { runs: idList(links.runs), jobs: idList(links.jobs), memories: idList(links.memories) },
      createdAt: num(o.createdAt, now),
      updatedAt: num(o.updatedAt, now),
      completedAt: optNum(o.completedAt),
    });
  }
  // Subgoals must point at a real goal and never at themselves.
  const goalIds = new Set(store.goals.map((g) => g.id));
  for (const g of store.goals) if (!g.parentId || g.parentId === g.id || !goalIds.has(g.parentId)) g.parentId = null;

  for (const t of Array.isArray(r.tracked) ? r.tracked : []) {
    if (!t || typeof t !== "object") continue;
    const o = t as Record<string, unknown>;
    const id = take(o.id);
    const title = str(o.title, 200).trim();
    if (!id || !title) continue;
    store.tracked.push({
      id,
      workspaceId: str(o.workspaceId, 80) || "default",
      kind: (["reservation", "delivery", "reminder", "project", "other"].includes(String(o.kind)) ? o.kind : "other") as TrackedKind,
      title,
      detail: str(o.detail, 2000),
      status: (["open", "waiting", "done", "cancelled"].includes(String(o.status)) ? o.status : "open") as TrackedStatus,
      dueAt: optNum(o.dueAt),
      goalId: typeof o.goalId === "string" && goalIds.has(o.goalId) ? o.goalId : null,
      createdAt: num(o.createdAt, now),
      updatedAt: num(o.updatedAt, now),
      closedAt: optNum(o.closedAt),
    });
  }
  for (const t of Array.isArray(r.reminders) ? r.reminders : []) {
    if (!t || typeof t !== "object") continue;
    const o = t as Record<string, unknown>;
    const id = take(o.id);
    const title = str(o.title, 200).trim();
    const dueAt = optNum(o.dueAt);
    if (!id || !title || !dueAt) continue;
    store.reminders.push({
      id,
      workspaceId: str(o.workspaceId, 80) || "default",
      title,
      detail: str(o.detail, 2000),
      dueAt,
      recurrence: normalizeRecurrence(o.recurrence),
      status: (["pending", "delivered", "snoozed", "completed", "cancelled"].includes(String(o.status)) ? o.status : "pending") as ReminderStatus,
      goalId: typeof o.goalId === "string" && goalIds.has(o.goalId) ? o.goalId : null,
      deliverViaAgent: o.deliverViaAgent === true,
      deliveredAt: optNum(o.deliveredAt),
      snoozedUntil: optNum(o.snoozedUntil),
      deliveries: Math.max(0, Math.round(Number(o.deliveries) || 0)),
      lastJobId: typeof o.lastJobId === "string" ? o.lastJobId.slice(0, 120) : null,
      createdAt: num(o.createdAt, now),
      updatedAt: num(o.updatedAt, now),
    });
  }
  for (const p of Array.isArray(r.proposals) ? r.proposals : []) {
    if (!p || typeof p !== "object") continue;
    const o = p as Record<string, unknown>;
    const id = take(o.id);
    const title = str(o.title, 200).trim();
    if (!id || !title) continue;
    store.proposals.push({
      id,
      workspaceId: str(o.workspaceId, 80) || "default",
      goalId: typeof o.goalId === "string" && goalIds.has(o.goalId) ? o.goalId : null,
      kind: (["activity", "complete", "create", "subgoal"].includes(String(o.kind)) ? o.kind : "activity") as GoalProposal["kind"],
      title,
      text: str(o.text, 2000),
      activityKind: (["progress", "setback", "decision", "note"].includes(String(o.activityKind)) ? o.activityKind : "progress") as ActivityKind,
      runId: typeof o.runId === "string" ? o.runId.slice(0, 120) : null,
      jobId: typeof o.jobId === "string" ? o.jobId.slice(0, 120) : null,
      status: (["pending", "approved", "rejected"].includes(String(o.status)) ? o.status : "pending") as GoalProposal["status"],
      createdAt: num(o.createdAt, now),
      decidedAt: optNum(o.decidedAt),
    });
  }
  store.updatedAt = num(r.updatedAt, now);
  return store;
}

/* ───────────── pure domain ops ───────────── */

export const newGoalId = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;

export function goalProgress(store: GoalsStore, goal: Goal): { done: number; total: number; pct: number } {
  const subs = store.goals.filter((g) => g.parentId === goal.id && g.status !== "archived");
  if (!subs.length) return { done: goal.status === "completed" ? 1 : 0, total: 1, pct: goal.status === "completed" ? 100 : 0 };
  const done = subs.filter((g) => g.status === "completed").length;
  return { done, total: subs.length, pct: Math.round((done / subs.length) * 100) };
}

/** Next occurrence strictly after `from`, preserving local wall-clock time. */
export function nextReminderAt(recurrence: Recurrence, from: number): number | null {
  if (!recurrence) return null;
  const d = new Date(from);
  if (recurrence.every === "day") d.setDate(d.getDate() + recurrence.interval);
  else if (recurrence.every === "week") d.setDate(d.getDate() + 7 * recurrence.interval);
  else {
    // Clamp to the target month's last day: Jan 31 + 1 month is Feb 28,
    // not Mar 3 (plain setMonth overflows and silently skips February).
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + recurrence.interval);
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, lastDay));
  }
  return d.getTime();
}

export const reminderDueAt = (r: Reminder) => (r.status === "snoozed" && r.snoozedUntil ? r.snoozedUntil : r.dueAt);
export const isReminderDue = (r: Reminder, now: number) =>
  (r.status === "pending" || r.status === "snoozed") && reminderDueAt(r) <= now;
export const isTrackedOverdue = (t: TrackedItem, now: number) =>
  (t.status === "open" || t.status === "waiting") && t.dueAt != null && t.dueAt < now;

/**
 * Deliver every due reminder in-place. Recurring reminders advance to their
 * next occurrence (skipping missed ones) and stay pending; one-offs become
 * delivered. Returns the reminders that fired, for web surfacing / queueing.
 */
export function deliverDueReminders(store: GoalsStore, now = Date.now()): Reminder[] {
  const fired: Reminder[] = [];
  for (const r of store.reminders) {
    if (!isReminderDue(r, now)) continue;
    r.deliveries += 1;
    r.deliveredAt = now;
    r.updatedAt = now;
    fired.push(r);
    if (r.recurrence) {
      let next = nextReminderAt(r.recurrence, r.dueAt);
      while (next != null && next <= now) next = nextReminderAt(r.recurrence, next);
      r.dueAt = next ?? r.dueAt;
      r.status = "pending";
      r.snoozedUntil = null;
    } else {
      r.status = "delivered";
      r.snoozedUntil = null;
    }
  }
  return fired;
}

export type AttentionItem = { kind: "proposal" | "reminder" | "overdue" | "due-soon"; id: string; title: string; at: number };

/** Everything that needs the user's eyes, most urgent first. */
export function needsAttention(store: GoalsStore, workspaceId: string, now = 0): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const p of store.proposals)
    if (p.workspaceId === workspaceId && p.status === "pending") out.push({ kind: "proposal", id: p.id, title: p.title, at: p.createdAt });
  for (const r of store.reminders) {
    if (r.workspaceId !== workspaceId) continue;
    if (r.status === "delivered") out.push({ kind: "reminder", id: r.id, title: r.title, at: r.deliveredAt ?? r.dueAt });
    else if (isReminderDue(r, now)) out.push({ kind: "reminder", id: r.id, title: r.title, at: reminderDueAt(r) });
  }
  for (const t of store.tracked) {
    if (t.workspaceId !== workspaceId) continue;
    if (isTrackedOverdue(t, now)) out.push({ kind: "overdue", id: t.id, title: t.title, at: t.dueAt as number });
    else if ((t.status === "open" || t.status === "waiting") && t.dueAt != null && t.dueAt - now < 48 * 3600_000)
      out.push({ kind: "due-soon", id: t.id, title: t.title, at: t.dueAt });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Apply an approved proposal in-place; returns the affected goal or null. */
export function applyProposal(store: GoalsStore, proposal: GoalProposal, now = Date.now()): Goal | null {
  const mkGoal = (parentId: string | null): Goal => {
    const goal: Goal = {
      id: newGoalId("g"), workspaceId: proposal.workspaceId, title: proposal.title,
      description: proposal.text, status: "active", parentId, inContext: true,
      activity: [], links: { runs: proposal.runId ? [proposal.runId] : [], jobs: proposal.jobId ? [proposal.jobId] : [], memories: [] },
      createdAt: now, updatedAt: now, completedAt: null,
    };
    store.goals.push(goal);
    return goal;
  };
  if (proposal.kind === "create") return mkGoal(null);
  const goal = store.goals.find((g) => g.id === proposal.goalId);
  if (!goal) return null;
  if (proposal.kind === "subgoal") return mkGoal(goal.id);
  goal.activity.push({
    id: newGoalId("a"), kind: proposal.activityKind,
    text: proposal.text || proposal.title, at: now, runId: proposal.runId, jobId: proposal.jobId,
  });
  if (proposal.runId && !goal.links.runs.includes(proposal.runId)) goal.links.runs.push(proposal.runId);
  if (proposal.jobId && !goal.links.jobs.includes(proposal.jobId)) goal.links.jobs.push(proposal.jobId);
  if (proposal.kind === "complete") {
    goal.status = "completed";
    goal.completedAt = now;
  }
  goal.updatedAt = now;
  return goal;
}

/* ───────────── context bubble rendering ───────────── */

export type GoalContextItem = { id: string; title: string; text: string };

/**
 * One context item per active, in-context goal (subgoals folded into their
 * parent). The compiler packs these as the Goals bubble, so what the user
 * sees in the bubble is exactly what enters the prompt (1:1 identity).
 */
export function goalContextItems(store: GoalsStore, workspaceId: string, now = 0): GoalContextItem[] {
  const mine = store.goals.filter((g) => g.workspaceId === workspaceId);
  return mine
    .filter((g) => g.status === "active" && g.inContext && !g.parentId)
    .slice(0, 12)
    .map((g) => {
      const subs = mine.filter((s) => s.parentId === g.id && s.status !== "archived");
      const p = goalProgress(store, g);
      const recent = g.activity.slice(-3).map((a) => `  - [${a.kind}] ${a.text}`);
      const lines = [
        `Goal: ${g.title}${subs.length ? ` (${p.done}/${p.total} subgoals done)` : ""}`,
        ...(g.description ? [`  ${g.description}`] : []),
        ...subs.map((s) => `  - [${s.status === "completed" ? "x" : " "}] ${s.title}`),
        ...recent,
      ];
      return { id: g.id, title: g.title, text: lines.join("\n").slice(0, 1600) };
    })
    .concat(
      needsAttention(store, workspaceId, now)
        .filter((a) => a.kind !== "proposal")
        .slice(0, 6)
        .map((a) => ({
          id: `attn:${a.id}`, title: a.title,
          text: `${a.kind === "overdue" ? "Overdue commitment" : a.kind === "reminder" ? "Reminder due" : "Due soon"}: ${a.title} (${new Date(a.at).toLocaleString()})`,
        })),
    );
}

/* ───────────── export / import ───────────── */

export function exportGoals(store: GoalsStore, workspaceId: string): string {
  const mine = <T extends { workspaceId: string }>(xs: T[]) => xs.filter((x) => x.workspaceId === workspaceId);
  return JSON.stringify(
    { app: "winkit", kind: "goals", version: 1, exportedAt: new Date().toISOString(),
      goals: mine(store.goals), tracked: mine(store.tracked), reminders: mine(store.reminders), proposals: mine(store.proposals) },
    null, 2,
  );
}

/** Parse an export (or raw store) into a normalized store; throws on garbage. */
export function importGoals(text: string, now = Date.now()): GoalsStore {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || (!Array.isArray(raw.goals) && !Array.isArray(raw.tracked) && !Array.isArray(raw.reminders)))
    throw new Error("not a Winkit goals export");
  return normalizeGoalsStore(raw, now);
}

/* ───────────── browser mirror + daemon client ───────────── */

const MIRROR_KEY = "winkit-goals-v1";
export const GOALS_CHANGED_EVENT = "winkit-goals-changed";

export function loadGoalsMirror(): GoalsStore {
  try {
    if (typeof window === "undefined") return emptyGoalsStore(0);
    return normalizeGoalsStore(JSON.parse(window.localStorage.getItem(MIRROR_KEY) ?? "null"));
  } catch { return emptyGoalsStore(0); }
}

export function saveGoalsMirror(store: GoalsStore): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(MIRROR_KEY, JSON.stringify(store));
    window.dispatchEvent(new Event(GOALS_CHANGED_EVENT));
  } catch {}
}

/** Synchronous goal context for the send path (mirror-fed, like context controls).
 * `now` defaults to 0 so callers without a clock (prerender/preview) stay
 * deterministic; the send path passes its compile clock explicitly. */
export function cachedGoalContext(workspaceId: string, now = 0): GoalContextItem[] {
  return goalContextItems(loadGoalsMirror(), workspaceId, now);
}

function headers(s: Settings): Record<string, string> {
  return {
    ...(getComputeRoute() === "vps" ? {} : { authorization: `Bearer ${s.daemonToken}` }),
    "content-type": "application/json",
    "x-winkit-workspace": s.workspaceId || "default",
  };
}

async function call<T>(s: Settings, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`${daemonBase(s)}${path}`, {
    method: init.method ?? "GET",
    headers: headers(s),
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error || `goals request failed (${r.status})`);
  return j;
}

export type GoalsSnapshot = GoalsStore & { attention: AttentionItem[] };

/** Daemon copy wins; mirror is refreshed so context/send paths stay in sync. */
export async function fetchGoals(s: Settings): Promise<GoalsSnapshot> {
  const snap = await call<GoalsSnapshot>(s, "/goals");
  const store = normalizeGoalsStore(snap);
  saveGoalsMirror(store);
  return { ...store, attention: snap.attention ?? needsAttention(store, s.workspaceId || "default") };
}

const mutate = async (s: Settings, path: string, body: unknown, method = "POST"): Promise<GoalsSnapshot> => {
  await call(s, path, { method, body });
  return fetchGoals(s);
};

export const createGoal = (s: Settings, input: { title: string; description?: string; parentId?: string | null }) =>
  mutate(s, "/goals", input);
export const updateGoal = (s: Settings, id: string, patch: Partial<Goal>) =>
  mutate(s, `/goals/${encodeURIComponent(id)}`, patch, "PATCH");
export const deleteGoal = (s: Settings, id: string) =>
  mutate(s, `/goals/${encodeURIComponent(id)}`, undefined, "DELETE");
export const logGoalActivity = (s: Settings, id: string, input: { kind: ActivityKind; text: string; runId?: string; jobId?: string }) =>
  mutate(s, `/goals/${encodeURIComponent(id)}/activity`, input);
export const createTracked = (s: Settings, input: { kind: TrackedKind; title: string; detail?: string; dueAt?: number | null; goalId?: string | null }) =>
  mutate(s, "/tracked", input);
export const updateTracked = (s: Settings, id: string, patch: Partial<TrackedItem>) =>
  mutate(s, `/tracked/${encodeURIComponent(id)}`, patch, "PATCH");
export const deleteTracked = (s: Settings, id: string) =>
  mutate(s, `/tracked/${encodeURIComponent(id)}`, undefined, "DELETE");
export const createReminder = (s: Settings, input: { title: string; detail?: string; dueAt: number; recurrence?: Recurrence; goalId?: string | null; deliverViaAgent?: boolean }) =>
  mutate(s, "/reminders", input);
export const actReminder = (s: Settings, id: string, action: "snooze" | "complete" | "cancel", snoozeMs?: number) =>
  mutate(s, `/reminders/${encodeURIComponent(id)}/${action}`, { snoozeMs });
export const deleteReminder = (s: Settings, id: string) =>
  mutate(s, `/reminders/${encodeURIComponent(id)}`, undefined, "DELETE");
export const decideProposal = (s: Settings, id: string, approve: boolean) =>
  mutate(s, `/goals/proposals/${encodeURIComponent(id)}/${approve ? "approve" : "reject"}`, {});
export const importGoalsToDaemon = (s: Settings, text: string) =>
  mutate(s, "/goals/import", { data: text });
