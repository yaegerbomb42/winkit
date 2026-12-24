export declare const PERSISTENT_VERSION: 1;
export type PersistentState =
  | "queued" | "running" | "paused" | "sleeping"
  | "done" | "budget-exhausted" | "stopped" | "error";
export type PersistentPhase = "plan" | "execute" | "inspect" | "backtrack" | "verify";
export type PersistentOutcome = "done" | "continue" | "blocked";
export type PersistentExhaustedBy = "time" | "tokens" | "cost" | "chains";

export declare const PERSISTENT_STATES: readonly PersistentState[];
export declare const PERSISTENT_TERMINAL_STATES: readonly PersistentState[];
export declare function isPersistentTerminal(state: string): boolean;
export declare const PERSISTENT_PHASES: readonly PersistentPhase[];
export declare const PERSISTENT_TRANSITIONS: Readonly<Record<PersistentState, readonly PersistentState[]>>;
export declare function canPersistentTransition(from: string, to: string): boolean;

export interface PersistentBudget {
  durationMs: number | null;
  untilDone: boolean;
  tokenCeiling: number | null;
  costCeilingUsd: number | null;
  maxChains: number;
  heartbeatMs: number;
}
export declare const PERSISTENT_MIN_DURATION_MS: number;
export declare const PERSISTENT_MAX_DURATION_MS: number;
export declare const PERSISTENT_DEFAULT_MAX_CHAINS: number;
export declare const PERSISTENT_MAX_CHAINS: number;
export declare const PERSISTENT_DEFAULT_HEARTBEAT_MS: number;
export interface PersistentBudgetPreset { id: string; label: string; durationMs?: number; untilDone?: boolean }
export declare const PERSISTENT_BUDGET_PRESETS: readonly PersistentBudgetPreset[];
export declare function normalizePersistentBudget(raw?: unknown):
  | { ok: true; budget: PersistentBudget }
  | { ok: false; errors: string[] };

export interface PersistentUsage { elapsedMs: number; tokens: number; costUsd: number; chains: number }
export interface PersistentBudgetStatus {
  exhausted: boolean;
  exhaustedBy: PersistentExhaustedBy | null;
  remainingMs: number | null;
  remainingTokens: number | null;
  remainingCostUsd: number | null;
  remainingChains: number;
  fractionUsed: number;
}
export declare function persistentBudgetStatus(budget: PersistentBudget, usage?: Partial<PersistentUsage>): PersistentBudgetStatus;

export interface PersistentContextRef { id: string; label: string; kind: string }
export declare function normalizeContextRefs(raw: unknown): PersistentContextRef[];

export interface PersistentSpec {
  version: 1;
  enabled: boolean;
  objective: string;
  budget: PersistentBudget;
  contextRefs: PersistentContextRef[];
}
export declare function normalizePersistentSpec(raw?: unknown):
  | { ok: true; spec: PersistentSpec }
  | { ok: false; errors: string[] };

export declare function persistentDigest(text: string): string;
export interface PersistentHandoff {
  summary: string;
  nextStep: string;
  artifacts: string[];
  contextRefs: PersistentContextRef[];
  digest: string;
}
export declare function normalizeHandoff(raw?: unknown): PersistentHandoff;
export declare function emptyHandoff(): PersistentHandoff;
export declare const PERSISTENT_OUTCOMES: readonly PersistentOutcome[];
export declare function parsePersistentOutcome(text: string): {
  outcome: PersistentOutcome; explicit: boolean; nextStep: string; summary: string;
};
export declare function buildPersistentChainPrompt(input: {
  objective: string; chainIndex?: number; handoff?: Partial<PersistentHandoff> | null;
  budget?: PersistentBudget | null; remainingMs?: number | null;
}): string;

export interface PersistentCheckpoint {
  version: 1;
  persistentId: string;
  workspaceId: string | null;
  objective: string;
  state: PersistentState;
  phase: PersistentPhase | null;
  chainIndex: number;
  budget: PersistentBudget | null;
  contextRefs: PersistentContextRef[];
  handoff: PersistentHandoff;
  usage: PersistentUsage;
  lastRunId: string | null;
  startedAt: number | null;
  deadlineAt: number | null;
  updatedAt: number | null;
  reason: string | null;
}
export interface PersistentChainLink {
  version: 1;
  persistentId: string;
  fromChain: number;
  toChain: number;
  fromRunId: string | null;
  toRunId: string | null;
  reason: string;
  handoffDigest: string;
  handoff: PersistentHandoff;
  createdAt: number | null;
}
export interface PersistentEvent {
  type: "winkit";
  event: "persistent.state" | "persistent.heartbeat" | "persistent.checkpoint" | "persistent.chain-link";
  version: 1;
  persistentId: string;
  chainIndex: number;
  [key: string]: unknown;
}
export declare function persistentStateEvent(input: {
  persistentId: string; chainIndex?: number; state: PersistentState; reason?: string | null;
}): PersistentEvent;
export declare function persistentHeartbeatEvent(input: {
  persistentId: string; chainIndex?: number; phase?: PersistentPhase | null;
  elapsedMs?: number; remainingMs?: number | null; lastRunId?: string | null;
}): PersistentEvent;
export declare function persistentCheckpointEvent(cp: Partial<PersistentCheckpoint>): PersistentEvent;
export declare function normalizePersistentCheckpoint(cp?: unknown): PersistentCheckpoint;
export declare function persistentChainLinkEvent(link: Partial<PersistentChainLink> & { handoff?: Partial<PersistentHandoff> }): PersistentEvent;

export interface ReducedPersistentState extends PersistentCheckpoint {
  links: PersistentChainLink[];
  lastHeartbeatAt: number | null;
}
export declare function reducePersistentEvents(frames?: unknown[]): ReducedPersistentState | null;

export interface PersistentStatusView {
  enabled: boolean;
  state: PersistentState | "idle";
  [key: string]: unknown;
}
export declare function persistentStatusView(cp: Partial<PersistentCheckpoint> | null, now?: number): PersistentStatusView;
