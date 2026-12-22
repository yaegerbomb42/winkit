export type CostWorkload = {
  inputTokens?: number; outputTokens?: number;
  cacheReadTokens?: number; cacheWriteTokens?: number; batch?: boolean;
  batchPlan?: { itemCount: number; minBatchSize: number; waitMs: number; deadlineSlackMs: number };
};
export type CostCandidate = {
  profileId: string; model: string;
  reportedPrice?: { input: number; output: number } | null;
  listPrice?: { input: number; output: number } | null;
  freeLocal?: boolean; local?: boolean;
  contextWindow?: number; capabilityTier?: "fast" | "balanced" | "frontier";
  supportsTools?: boolean; supportsVision?: boolean;
  cacheSupported?: boolean; cacheReadFactor?: number; cacheWriteFactor?: number;
  batchSupported?: boolean; batchDiscountBps?: number;
  latencyMs?: number; enabled?: boolean; cooling?: boolean;
};
export type CostEstimate = {
  costUsd: number | null;
  priceSource: "reported" | "list" | "free-local" | "unknown";
  breakdown: {
    inputTokens: number; outputTokens: number; cacheReadTokens: number;
    cacheWriteTokens: number; readFactor: number; writeFactor: number;
    batchDiscountBps: number;
  } | null;
  notes: string[];
};
export type OptimizeRequest = {
  workload: CostWorkload; contextTokens?: number;
  requiresTools?: boolean; requiresVision?: boolean;
  minCapabilityTier?: "fast" | "balanced" | "frontier";
  budgetUsd?: number; maxLatencyMs?: number;
  baseline?: CostCandidate; explicitModel?: string; explicitProfileId?: string;
  privacy?: "local" | "cloud" | "any"; localOnly?: boolean;
};
export type SavingsProof = {
  baselineModel: string | null; baselineCostUsd: number | null;
  selectedCostUsd: number | null; savedUsd: number | null; savedPct: number | null;
};
export type OptimizeResult = {
  selected: CostCandidate | null; selectedEstimate: CostEstimate | null;
  ranked: { candidate: CostCandidate; estimate: CostEstimate }[];
  rejected: { candidate: CostCandidate; reasons: string[] }[];
  mode: "cheapest-sufficient" | "explicit" | "uncertain-only" | "none" | "invalid-request";
  savings: SavingsProof; reasons: string[]; notes: string[];
};
export declare const COST_OPTIMIZER_VERSION: number;
export declare const MAX_CANDIDATES: number;
export declare function estimateCost(candidate: CostCandidate, workload?: CostWorkload): CostEstimate;
export declare function checkConstraints(candidate: CostCandidate, req?: OptimizeRequest, estimate?: CostEstimate | null): { ok: boolean; reasons: string[] };
export declare function savingsProof(selected: CostEstimate | null, baseline: CostEstimate | null, baselineModel?: string | null): SavingsProof;
export declare function evaluateBatch(input?: { itemCount?: number; minBatchSize?: number; waitMs?: number; deadlineSlackMs?: number; discountBps?: number }): { verdict: "batch" | "immediate" | "uncertain"; reasons: string[] };
export declare function optimizeRoute(candidates: CostCandidate[], req?: OptimizeRequest): OptimizeResult;
