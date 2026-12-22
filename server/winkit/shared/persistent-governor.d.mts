import type { ToolRisk } from "./tool-risk.d.mts";

export declare const MAX_DURATION_MS: number;
export declare const DEFAULT_STALL_WINDOW_MS: number;
export declare const DEFAULT_MAX_STALLS: number;

export type BudgetSpec = {
  durationMs?: number;
  untilDone?: boolean;
  tokenCeiling?: number;
  costCeiling?: number;
  costCeilingUsd?: number;
};
export type NormalizedBudget = {
  durationMs: number | null;
  untilDone: boolean;
  tokenCeiling: number | null;
  costCeiling: number | null;
};
export type Territory = { paths?: string[]; origins?: string[] };
export type GovernorState = "idle" | "running" | "paused" | "stopping" | "stopped" | "killed";
export type GovernorEvent = { type: string; at: number; state: GovernorState; [key: string]: unknown };
export type Remaining = {
  elapsedMs: number; durationMs: number | null; timeRemainingMs: number | null;
  tokensUsed: number; tokenCeiling: number | null; tokensRemaining: number | null;
  costUsed: number; costCeiling: number | null; costRemaining: number | null;
};
export type ActionDecision = {
  decision: "allow" | "approval-required" | "paused-scope" | "blocked";
  risk: ToolRisk;
  reasons: string[];
  violation?: { kind: "path" | "origin"; value: string; resolved: string | null; territory: string[] };
};

export declare function normalizeBudget(spec?: BudgetSpec): NormalizedBudget;
export declare function normalizePath(p: string): string;

export declare class PersistentGovernor {
  constructor(opts: {
    budget: BudgetSpec;
    territory?: Territory;
    stall?: { windowMs?: number; maxStalls?: number };
    cwd?: string | null;
    now?: () => number;
    journal?: ((event: GovernorEvent) => void) | null;
    onCheckpoint?: ((reason: string) => Promise<void> | void) | null;
    onSignal?: ((signal: GovernorEvent) => void) | null;
    initialElapsedMs?: number;
  });
  state: GovernorState;
  events: GovernorEvent[];
  start(): ReturnType<PersistentGovernor["snapshot"]>;
  seedElapsed(ms: number): number;
  excludeElapsed(ms: number): number;
  elapsedMs(at?: number): number;
  remaining(): Remaining;
  requestStop(reason?: string): Promise<ReturnType<PersistentGovernor["snapshot"]>>;
  settled(): Promise<ReturnType<PersistentGovernor["snapshot"]>>;
  recordUsage(usage?: { tokens?: number; cost?: number }): Remaining;
  recordProgress(kind?: string, detail?: unknown): { kind: string; detail: unknown; at: number };
  tick(): { state: GovernorState; action: string; reason?: string; stall?: number; report?: string; remaining?: Remaining };
  pause(reason?: string): ReturnType<PersistentGovernor["snapshot"]>;
  resume(): ReturnType<PersistentGovernor["snapshot"]>;
  kill(reason?: string): ReturnType<PersistentGovernor["snapshot"]>;
  guardWrite<T>(fn: () => Promise<T> | T): Promise<T>;
  checkAction(
    action?: { name?: string; input?: Record<string, unknown>; path?: string; url?: string; description?: string },
    opts?: { approved?: boolean },
  ): ActionDecision;
  snapshot(): {
    state: GovernorState; pauseReason: string | null; stopReason: string | null;
    budget: NormalizedBudget; territory: { paths: string[]; origins: string[] };
    remaining: Remaining; consecutiveStalls: number; totalStalls: number;
    lastProgress: { kind: string; detail: unknown; at: number } | null; writesInFlight: number;
  };
  report(headline?: string | null): string;
}
