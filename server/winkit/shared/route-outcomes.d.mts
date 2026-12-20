export type OutcomeKind = "verified-success" | "verified-failure" | "model-failure" | "tool-format-failure" | "provider-outage" | "cancelled" | "unknown";
export type PriceSource = "reported" | "list" | "free-local" | "unknown";
export interface RouteOutcome {
  version: number; runId: string | null; requestId: string | null; attemptId: string;
  profileId: string | null; model: string; requestedModel: string | null;
  normalizedModel: string; servedModel: string | null; taskKind: string; tier: string;
  capabilityTier: string; contextBand: string; policyRevision: string; modelVersion: string | null;
  outcome: OutcomeKind; verificationSource: string | null; recoveries: number; humanCorrections: number;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  tokenSource: "provider-reported" | "estimated"; inputTokenSource: "provider-reported" | "estimated" | null; outputTokenSource: "provider-reported" | "estimated" | null;
  latencyMs: number | null; timeToHeadersMs: number | null; costUsd: number | null;
  priceSource: PriceSource; baselineModel: string | null; baselineCostUsd: number | null;
  fallbackReason: string | null; status: number | null; terminalStream: string | null; attribution: "known" | "unknown"; adapterId: string | null; adapterSurface: "plugin" | "code" | "dom" | "gui" | null; at: number;
}
export interface Posterior {
  successes: number; failures: number; outages: number; cancelled: number; unknown: number;
  comparable: number; alpha: number; beta: number; mean: number; conservative: number;
  mature: boolean; avgCostUsd: number | null; avgLatencyMs: number | null;
}
export interface MeasuredCandidate {
  profileId: string; model?: string; bucketKey?: string; enabled?: boolean;
  capabilityOk?: boolean; contextWindow?: number | null; estimatedCostUsd?: number | null;
  latencyMs?: number | null; cooling?: boolean; explicit?: boolean;
}
export declare const ROUTE_OUTCOME_VERSION: number;
export declare const POLICY_REVISION: string;
export declare const MIN_MATURE_OUTCOMES: number;
export declare const MAX_ESCALATIONS: number;
export declare const OUTCOME_KINDS: OutcomeKind[];
export declare const CACHE_READ_FACTOR: number;
export declare const CACHE_WRITE_FACTOR: number;
export declare function contextBand(tokens: number): string;
export declare function capabilityTierOf(caps: unknown): string;
export declare function normalizeRouteOutcome(raw: unknown): RouteOutcome | null;
export declare function outcomeBucketKey(r: RouteOutcome): string;
export declare function mergeRouteOutcomes(existing: unknown[], incoming: unknown[], max?: number): RouteOutcome[];
export declare function posteriorFor(records: RouteOutcome[], prior?: { success: number; failure: number }): Posterior;
export declare function bucketPosteriors(records: RouteOutcome[], priorFor?: (sample: RouteOutcome) => { success: number; failure: number }): Map<string, { key: string; sample: RouteOutcome; records: RouteOutcome[]; posterior: Posterior }>;
export declare function eligibility(candidate: MeasuredCandidate, req?: { contextTokens?: number; budgetUsd?: number }): { eligible: boolean; reasons: string[] };
export declare function selectMeasured(candidates: MeasuredCandidate[], posteriors: Map<string, Posterior> | Record<string, Posterior>, req?: { contextTokens?: number; budgetUsd?: number; reliabilityFloor?: number }): { selected: MeasuredCandidate | null; scored: unknown[]; mode: string; reasons: string[] };
export declare function shadowDecision(actual: MeasuredCandidate | null, candidates: MeasuredCandidate[], posteriors: Map<string, Posterior> | Record<string, Posterior>, req?: object, opts?: { learnedOptIn?: boolean }): { selected: MeasuredCandidate | null; shadow: { profileId: string; model: string | null; mode: string; reasons: string[] } | null; applied: boolean; mode: string; reasons: string[] };
export declare function newAttributionState(taskId?: string | null): { taskId: string | null; attributableFailures: number; escalations: number; lastOutcome: string | null };
export declare function attributionStep(state: ReturnType<typeof newAttributionState>, signal: { taskId?: string; outcome: OutcomeKind; routine?: boolean; strongDrift?: boolean }): { state: ReturnType<typeof newAttributionState>; escalate: boolean; deescalate: boolean; reason: string };
export declare function resolvePrice(input?: { reportedPrice?: { input: number; output: number } | null; listPrice?: { input: number; output: number } | null; freeLocal?: boolean }): { price: { input: number; output: number } | null; source: PriceSource };
export declare function normalizeCacheUsage(usage: object, semantics?: string): { uncached: number; cacheRead: number; cacheWrite: number; output: number };
export declare function costWithProvenance(usage: object, resolved: { price: { input: number; output: number } | null; source: PriceSource }, semantics?: string): { costUsd: number | null; priceSource: PriceSource };
export declare function savingsSnapshot(usage: object, actualResolved: object, baselineModel: string | null, baselineResolved: object, semantics?: string): { costUsd: number | null; priceSource: PriceSource; baselineModel: string | null; baselineCostUsd: number | null; baselinePriceSource: PriceSource; savedUsd: number | null };
export declare function summarizeEconomics(records: { costUsd: number | null; baselineCostUsd?: number | null; priceSource?: string; outcome?: string }[]): { turns: number; knownCostTurns: number; unknownCostTurns: number; actualCostUsd: number; baselineCostUsd: number | null; pairedActualCostUsd: number | null; baselineKnownTurns: number; savedUsd: number | null; byPriceSource: Record<string, number> };
export declare function tierOutcomeReport(records: RouteOutcome[]): Record<string, unknown>[];
