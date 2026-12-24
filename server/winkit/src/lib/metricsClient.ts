/**
 * Business metrics client (CEO lane). Talks to the daemon's flag-gated
 * /metrics endpoints. Events are allowlisted server-side (shared/metrics.mjs):
 * type + anonymous id + optional UTM slugs + run outcome class. No task text,
 * keys, or PII ever leave through here. Without explicit user opt-in (metricsConsentOn, default off)
 * emit() never sends; when the daemon has metrics off it is also a no-op and fetchSummary() reports enabled:false so the
 * dashboard can show an honest empty state instead of invented numbers.
 */
import { daemonBase, daemonHeaders, type Link } from "./daemon";
import type { Settings } from "./settings";

export type MetricEventType = "visit" | "connect" | "first_run" | "second_task" | "first_task_qualified" | "second_task_qualified" | "run_finished" | "waitlist" | "paid" | "landing_vote" | "feedback" | "client_error";

export type MetricsSummary = {
  enabled: boolean;
  note?: string;
  generatedAt: number;
  empty: boolean;
  eventCount: number;
  uniqueUsers: number;
  northStar: { metric: string; users: number; rateFromFirstRun: number | null; rateFromVisit: number | null };
  st7?: { eligibleFirstTaskUsers: number; secondTask7dUsers: number; qualifiedEligibleFirstTaskUsers?: number; qualifiedSecondTask7dUsers?: number; immatureFirstTaskUsers: number; qualifiedImmatureFirstTaskUsers?: number; rate: number | null; qualifiedRate?: number | null };
  funnel: { stage: string; users: number; conversionFromVisit: number | null }[];
  channels: ({ source: string; secondTaskRate: number | null } & Record<string, number | string | null>)[];
  cohorts: {
    day: string;
    size: number;
    d1Rate: number | null;
    d7Rate: number | null;
    d30Rate: number | null;
  }[];
  experiments: Record<string, Record<string, Record<string, number>>>;
  feedback: { count: number; averageRating: number | null; categories: Record<string, number> };
  clientErrors?: { total: number; users: number; categories: Record<string, number>; rateFromVisit: number | null };
  runs: {
    total: number;
    outcomes: Record<string, number>;
    successRate: number | null;
    uncertainRate: number | null;
    medianTimeToFirstOutputMs: number | null;
  };
};

/* Canonical anon-id key, shared with root index.html (same precedent as
   the consent key below): one browser must be one funnel user across
   surfaces or visit -> second_task never joins. The pre-unification app
   key is adopted into the canonical key when present, and both keys are
   kept in sync so a cached old bundle still agrees on the id. */
const ANON_KEY = "winkit.metrics.anon.v1";
const LEGACY_ANON_KEY = "winkit-metrics-anon-id";
/** Funnel consent: default off. No metric event leaves the browser until
 * the user explicitly opts in (root Dashboard -> Analytics). Same key on
 * every surface, so one choice covers root + legacy app. Server-side
 * drop-by-default is defense in depth, not consent. */
export const METRICS_CONSENT_KEY = "winkit.metrics.consent.v1";
export function metricsConsentOn(): boolean {
  try { return localStorage.getItem(METRICS_CONSENT_KEY) === "1"; } catch { return false; }
}

let ephemeralAnonId: string | null = null;
const UTM_KEY = "winkit-metrics-utm";

/** Stable per-browser anonymous id; random, rotatable by clearing storage. */
export function metricsAnonId(): string {
  try {
    const valid = (v: string | null): v is string =>
      !!v && /^[A-Za-z0-9_-]{8,64}$/.test(v) && v !== "anon-ephemeral";
    const existing = localStorage.getItem(ANON_KEY);
    if (valid(existing)) {
      if (localStorage.getItem(LEGACY_ANON_KEY) !== existing)
        localStorage.setItem(LEGACY_ANON_KEY, existing);
      return existing;
    }
    const legacy = localStorage.getItem(LEGACY_ANON_KEY);
    if (valid(legacy)) {
      localStorage.setItem(ANON_KEY, legacy);
      return legacy;
    }
    const id = "anon-" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    localStorage.setItem(ANON_KEY, id);
    localStorage.setItem(LEGACY_ANON_KEY, id);
    return id;
  } catch {
    // Storage blocked: per-page-load random id held in memory only. Never
    // a shared constant — that bucket would merge every blocked browser
    // into one publicly erasable/countable identity.
    ephemeralAnonId ??= "anon-" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    return ephemeralAnonId;
  }
}

/** First-touch UTM capture from the landing URL; slugs only, stored locally. */
export function captureUtm(search: string = typeof location !== "undefined" ? location.search : ""): {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
} {
  try {
    const stored = localStorage.getItem(UTM_KEY);
    if (stored) return JSON.parse(stored) as ReturnType<typeof captureUtm>;
    const q = new URLSearchParams(search);
    const slug = (v: string | null) => (v && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v) ? v.toLowerCase() : undefined);
    const utm = { utmSource: slug(q.get("utm_source")), utmMedium: slug(q.get("utm_medium")), utmCampaign: slug(q.get("utm_campaign")) };
    if (utm.utmSource || utm.utmMedium || utm.utmCampaign) localStorage.setItem(UTM_KEY, JSON.stringify(utm));
    return utm;
  } catch {
    return {};
  }
}

/** Fire-and-forget funnel event. No-op offline; daemon drops it when disabled. */
export function emitMetric(
  s: Settings,
  link: Link,
  type: MetricEventType,
  extra: { outcome?: string; durationMs?: number; timeToFirstOutputMs?: number; experiment?: string; variant?: string; rating?: number; category?: string } = {},
): void {
  if (!metricsConsentOn()) return;
  if (link !== "online") return;
  if (typeof navigator !== "undefined" && navigator.doNotTrack === "1") return;
  const event = { type, anonId: metricsAnonId(), ts: Date.now(), ...captureUtm(), ...extra };
  fetch(`${daemonBase(s)}/metrics/events`, {
    method: "POST",
    headers: daemonHeaders(s),
    credentials: "include",
    body: JSON.stringify({ events: [event] }),
  }).catch((e) => console.warn("[winkit:metrics] emit failed (best-effort)", e instanceof Error ? e.message : e));
}

export type PublicMetricEventType = "visit" | "connect" | "first_run" | "second_task" | "first_task_qualified" | "second_task_qualified" | "landing_vote" | "waitlist" | "client_error";

/** Anonymous funnel emit for pre-connect traffic (visit/vote). No auth
 * headers, no credentials; daemon only accepts it when the operator opted
 * into WINKIT_METRICS_PUBLIC=1, otherwise it 404s and is dropped. */
export function emitPublicMetric(
  s: Settings,
  type: PublicMetricEventType,
  extra: { experiment?: string; variant?: string } = {},
): void {
  if (!metricsConsentOn()) return;
  if (typeof navigator !== "undefined" && navigator.doNotTrack === "1") return;
  const event = { type, anonId: metricsAnonId(), ts: Date.now(), ...captureUtm(), ...extra };
  fetch(`${daemonBase(s)}/metrics/public/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events: [event] }),
    keepalive: true,
  }).catch((e) => console.warn("[winkit:metrics] public emit failed (best-effort)", e instanceof Error ? e.message : e));
}

const TASK_START_KEY = "winkit-metrics-task-starts";
const TASK_FIRST_START_KEY = "winkit-metrics-first-task-start-ts";
export const ST7_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Returns first_run for the first dispatched task and second_task only
 * when the second dispatch is within the ST7 7-day window of the first
 * (docs/distribution/metrics-st7.md). A second dispatch after the window
 * — or with an unknown first-start time (counter predates this fix) —
 * emits nothing: an unqualified run-start must not inflate ST7/north-star.
 * Still a dispatch proxy: success/distinctness are not proven here, so
 * ST7 stays unquotable publicly until emission is success-qualified.
 * Local counter only; the event itself carries no task content. */
export function nextTaskStartMetric(now: number = Date.now()): "first_run" | "second_task" | null {
  try {
    const next = (Number(localStorage.getItem(TASK_START_KEY)) || 0) + 1;
    localStorage.setItem(TASK_START_KEY, String(next));
    if (next === 1) {
      localStorage.setItem(TASK_FIRST_START_KEY, String(now));
      return "first_run";
    }
    if (next === 2) {
      const first = Number(localStorage.getItem(TASK_FIRST_START_KEY));
      return Number.isFinite(first) && first > 0 && now > first && now <= first + ST7_WINDOW_MS
        ? "second_task"
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchMetricsSummary(s: Settings): Promise<MetricsSummary> {
  const r = await fetch(`${daemonBase(s)}/metrics/summary`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  if (!r.ok) throw new Error(`metrics summary failed (${r.status})`);
  return (await r.json()) as MetricsSummary;
}

export function metricsExportUrl(s: Settings): string {
  return `${daemonBase(s)}/metrics/export`;
}

const TASK_COUNT_KEY = "winkit-metrics-task-count";

/** Local-only task counter: drives the post-second-task interview prompt. */
export function recordTaskCompleted(): number {
  try {
    const next = (Number(localStorage.getItem(TASK_COUNT_KEY)) || 0) + 1;
    localStorage.setItem(TASK_COUNT_KEY, String(next));
    return next;
  } catch {
    return 0;
  }
}

export function secondTaskDone(): boolean {
  try {
    return (Number(localStorage.getItem(TASK_COUNT_KEY)) || 0) >= 2;
  } catch {
    return false;
  }
}

export type ExperimentResult = {
  id: string;
  flag: string;
  status: string;
  hypothesis: string;
  primaryMetric: string;
  killCriteria: { minFirstRunsPerVariant: number; killIfSecondTaskRateBelow: number; winnerMargin: number };
  variants: { id: string; label: string; visit: number; firstRun: number; secondTask: number; votes: number; secondTaskRate: number | null; verdict: string }[];
  winner: string | null;
  state: string;
};

export async function fetchExperiments(s: Settings): Promise<{ enabled: boolean; experiments: ExperimentResult[] }> {
  const r = await fetch(`${daemonBase(s)}/experiments`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  if (!r.ok) throw new Error(`experiments failed (${r.status})`);
  return (await r.json()) as { enabled: boolean; experiments: ExperimentResult[] };
}
