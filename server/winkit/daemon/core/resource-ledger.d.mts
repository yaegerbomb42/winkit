export type QuotaMetric = "rpm" | "rpd" | "tpm" | "tokens" | "money_micro" | "custom";
export type QuotaWindowType = "sliding" | "fixed";
export type ReservationStatus = "RESERVED" | "DISPATCHED" | "UNCERTAIN" | "SETTLED" | "RELEASED";

export interface QuotaSpec {
  key: string;
  providerId?: string | null;
  metric?: QuotaMetric;
  capacity: number;
  windowMs: number;
  windowType?: QuotaWindowType;
  anchorAtMs?: number;
  resetAtMs?: number | null;
  safetyFraction?: number;
  safetyUnits?: number;
  updatedAtMs?: number;
}

export interface ProviderQuotaLimits {
  rpm?: number | null;
  rpd?: number | null;
  tpm?: number | null;
  dailyResetAtMs?: number | null;
  now?: number;
  safetyFraction?: number;
}

export interface ResourceAmount {
  key: string;
  amount: number;
}

export interface ResourceReservation {
  id: string;
  runId: string;
  idempotencyHash: string;
  fingerprint: string;
  purpose: string;
  resources: ResourceAmount[];
  metadata: Record<string, unknown>;
  status: ReservationStatus;
  createdAtMs: number;
  expiresAtMs: number;
  dispatchedAtMs: number | null;
  completedAtMs: number | null;
  actuals?: ResourceAmount[];
  evidenceId?: string | null;
  overrun?: boolean;
}

export interface ResourceLedgerOptions {
  dir: string;
  now?: () => number;
  snapshotEvery?: number;
  reservationTtlMs?: number;
  uncertainAfterMs?: number;
  terminalRetentionMs?: number;
}

export interface ReserveRequest {
  runId: string;
  idempotencyKey: string;
  resources: ResourceAmount[];
  purpose?: string;
  reservationId?: string;
  ttlMs?: number;
  metadata?: Record<string, unknown>;
}

export interface ReserveResult {
  accepted: boolean;
  dispatchEligible?: boolean;
  duplicate: boolean;
  reservation?: ResourceReservation | null;
  reservationId: string;
  reason?: string | null;
  blockers?: Array<{
    key: string;
    reason: string;
    requested?: number;
    available?: number;
    capacity?: number;
    usage?: number;
    externalUsed?: number;
    held?: number;
    total?: number;
  }>;
}

export interface Availability {
  key: string;
  providerId: string | null;
  metric: QuotaMetric;
  capacity: number;
  safetyReserve: number;
  used: number;
  externalUsed: number;
  held: number;
  total: number;
  available: number;
  windowType: QuotaWindowType;
  windowStartMs: number;
  windowEndMs: number;
  resetAtMs: number | null;
}

export declare const RESOURCE_LEDGER_VERSION: number;
export declare const DEFAULT_SNAPSHOT_EVERY: number;
export declare const DEFAULT_RESERVATION_TTL_MS: number;
export declare const DEFAULT_UNCERTAIN_AFTER_MS: number;
export declare const DEFAULT_TERMINAL_RETENTION_MS: number;
export declare const DEFAULT_SAFETY_FRACTION: number;
export declare const ZERO_HASH: string;

export declare function providerQuotaKey(providerId: string, metric: string): string;
export declare function providerQuotaSpecs(providerId: string, limits?: ProviderQuotaLimits): QuotaSpec[];

export declare class ResourceLedger {
  constructor(options: ResourceLedgerOptions);

  configureQuota(input: QuotaSpec): Promise<QuotaSpec>;
  configureProvider(providerId: string, limits: ProviderQuotaLimits): Promise<QuotaSpec[]>;

  seedExternalUsage(input: {
    key: string;
    amount: number;
    seedId: string;
    source?: string;
    observedAtMs?: number;
  }): Promise<{ seeded: boolean; duplicate: boolean; reason?: string; key?: string; amount?: number; observedAtMs?: number }>;

  removeQuota(key: string): Promise<boolean>;
  reserveAtomic(input: ReserveRequest): Promise<ReserveResult>;
  markDispatched(reservationId: string): Promise<{
    ok: boolean;
    duplicate: boolean;
    status: ReservationStatus;
    reason?: string;
    dispatchedAtMs?: number;
    blockers?: ReserveResult["blockers"];
  }>;
  settle(input: {
    reservationId: string;
    actuals?: ResourceAmount[];
    evidenceId?: string | null;
  }): Promise<{ settled: boolean; duplicate: boolean; reservation: ResourceReservation }>;
  markUncertain(reservationId: string, reason?: string): Promise<{ status: "UNCERTAIN"; duplicate: boolean }>;
  release(reservationId: string, options?: {
    reason?: string;
    confirmedNoEffect?: boolean;
    evidenceId?: string | null;
  }): Promise<{ released: boolean; duplicate?: boolean; reason?: string }>;
  reconcile(reservationId: string, input: {
    outcome: "NOT_EXECUTED" | "EXECUTED";
    evidenceId: string;
    actuals?: ResourceAmount[];
  }): Promise<unknown>;
  sweepExpired(): Promise<{ released: string[]; uncertain: string[] }>;

  getReservation(reservationId: string): ResourceReservation | null;
  getOutstanding(filter?: { providerId?: string | null; runId?: string | null }): ResourceReservation[];
  availability(key: string, nowMs?: number): Availability | null;
  snapshot(): Record<string, unknown>;
  compact(): Promise<{ seq: number; head: string }>;
  close(): Promise<void>;
}

export default ResourceLedger;
