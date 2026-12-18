export declare const P0_TOTAL_BUDGET_MS: number;
export declare const P0_STEPS: { id: string; label: string; budgetMs: number }[];
export type P0Timing = { id: string; ms: number; source?: "live" | "fixture" };
export type P0GateResult = {
  pass: boolean; livePass: boolean; totalMs: number; budgetMs: number;
  steps: { id: string; label: string; budgetMs: number; ms: number | null; source: string | null; status: string }[];
  blockers: string[]; slowest: string | null;
};
export declare function evaluateP0Gate(timings?: P0Timing[]): P0GateResult;
export declare function formatP0Gate(result: P0GateResult): string;
