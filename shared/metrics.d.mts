export type MetricEventType = "visit" | "connect" | "first_run" | "second_task" | "first_task_qualified" | "second_task_qualified" | "run_finished" | "waitlist" | "paid" | "landing_vote" | "feedback" | "client_error";
export type RunOutcome = "success" | "uncertain" | "error" | "stopped";
export type MetricEvent = {
  type: MetricEventType;
  anonId: string;
  ts: number;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  outcome?: RunOutcome;
  durationMs?: number;
  timeToFirstOutputMs?: number;
  experiment?: string;
  variant?: string;
  rating?: number;
  category?: string;
};
export type FunnelRow = { stage: string; users: number; conversionFromVisit: number | null };
export type ChannelRow = { source: string; secondTaskRate: number | null } & Record<string, number | string | null>;
export type CohortRow = {
  day: string;
  size: number;
  d1: number | null;
  d1Rate: number | null;
  d7: number | null;
  d7Rate: number | null;
  d30: number | null;
  d30Rate: number | null;
};
export type MetricsSummary = {
  generatedAt: number;
  empty: boolean;
  eventCount: number;
  retentionDays: number;
  droppedEvents: number;
  duplicatesDropped: number;
  uniqueUsers: number;
  northStar: { metric: string; users: number; rateFromFirstRun: number | null; rateFromVisit: number | null };
  st7: { eligibleFirstTaskUsers: number; secondTask7dUsers: number; qualifiedSecondTask7dUsers: number; immatureFirstTaskUsers: number; rate: number | null; qualifiedRate: number | null };
  funnel: FunnelRow[];
  channels: ChannelRow[];
  cohorts: CohortRow[];
  experiments: Record<string, Record<string, Record<string, number>>>;
  feedback: { count: number; averageRating: number | null; categories: Record<string, number> };
  clientErrors: { total: number; users: number; categories: Record<string, number>; rateFromVisit: number | null };
  runs: {
    total: number;
    outcomes: Record<RunOutcome, number>;
    successRate: number | null;
    uncertainRate: number | null;
    medianTimeToFirstOutputMs: number | null;
  };
};
export declare const METRIC_EVENT_TYPES: MetricEventType[];
export declare const FUNNEL_STAGES: string[];
export declare const RUN_OUTCOMES: RunOutcome[];
export declare const PUBLIC_METRIC_EVENT_TYPES: MetricEventType[];
export declare function sanitizeMetricEvent(input: unknown, now?: number): MetricEvent | null;
export declare function sanitizeMetricBatch(
  input: unknown,
  now?: number,
  maxBatch?: number,
): { accepted: MetricEvent[]; rejected: number };
export declare function sanitizePublicMetricBatch(
  input: unknown,
  now?: number,
  maxBatch?: number,
): { accepted: MetricEvent[]; rejected: number };
export declare const METRICS_RETENTION_DAYS: number;
export declare const RESERVED_ANON_IDS: string[];
export declare const PUBLIC_METRIC_MAX_AGE_DAYS: number;
export declare function hasOptOutSignal(input: unknown): boolean;
export declare function cleanStoredMetricEvents(
  events: MetricEvent[],
  now?: number,
): { kept: MetricEvent[]; dropped: number; duplicates: number };
export declare function pruneMetricEvents(
  events: MetricEvent[],
  now?: number,
  retentionDays?: number,
): { kept: MetricEvent[]; expired: number };
export declare function deleteMetricEventsForAnon(
  events: MetricEvent[],
  anonId: string,
): { kept: MetricEvent[]; deleted: number };
export declare function aggregateMetrics(events: MetricEvent[], now?: number): MetricsSummary;
