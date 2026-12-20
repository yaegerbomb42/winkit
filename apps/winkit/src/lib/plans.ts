/**
 * Hosted Always-On plans + entitlements (monetization MVP, spec:
 * docs/research/2026-12-monetization-spec.md §A).
 *
 * Charter constraints encoded here:
 *  - The core stays free and open: self-host plan has no feature gates.
 *  - Paid tiers sell compute/uptime/isolation we provide — never provider
 *    quota. Provider keys stay the user's own (BYOK), one key per provider.
 *  - No checkout is wired yet: `checkoutUrl` is null until James creates the
 *    Paddle product (MoR, 5% + $0.50 verified 2026-12-20). UI must say
 *    "not yet available", never fake a buy button.
 */

export type PlanId = "free" | "always-on" | "pro" | "team";

export interface Plan {
  id: PlanId;
  name: string;
  /** USD/month. 0 = free forever. */
  priceUsdMo: number;
  /** Internal accounting allocation; not provider quota or a payment balance. */
  includedCredits: number;
  seats: number | null; // null = your hardware, unbounded by us
  concurrentRuns: number | null;
  workspaceGb: number | null;
  hosted: boolean;
  features: string[];
  /** Paddle hosted-checkout URL once the product exists; null = not for sale yet. */
  checkoutUrl: string | null;
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free (self-host)",
    priceUsdMo: 0,
    includedCredits: 100,
    seats: null,
    concurrentRuns: null,
    workspaceGb: null,
    hosted: false,
    features: ["Everything, forever", "Your compute, your disk", "All providers, all routing"],
    checkoutUrl: null,
  },
  {
    id: "always-on",
    name: "Always-On",
    priceUsdMo: 19,
    includedCredits: 1500,
    seats: 1,
    concurrentRuns: 2,
    workspaceGb: 20,
    hosted: true,
    features: ["24/7 daemon on our box", "Isolated container per seat", "Survives your laptop closing", "Check runs from your phone"],
    checkoutUrl: null,
  },
  {
    id: "pro",
    name: "Always-On Pro",
    priceUsdMo: 49,
    includedCredits: 4000,
    seats: 3,
    concurrentRuns: 6,
    workspaceGb: 100,
    hosted: true,
    features: ["Priority queue", "Longer max run", "30-day run history"],
    checkoutUrl: null,
  },
  {
    id: "team",
    name: "Team",
    priceUsdMo: 149,
    includedCredits: 12000,
    seats: 10,
    concurrentRuns: 12,
    workspaceGb: 300,
    hosted: true,
    features: ["Shared run library", "One invoice"],
    checkoutUrl: null,
  },
];

export function planById(id: PlanId): Plan {
  const plan = PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`unknown plan: ${id}`);
  return plan;
}

/** Per-seat price, for honest comparison copy. Null for free/unbounded. */
export function pricePerSeatUsd(plan: Plan): number | null {
  if (!plan.seats || plan.priceUsdMo === 0) return null;
  return Math.round((plan.priceUsdMo / plan.seats) * 100) / 100;
}

export interface Entitlement {
  planId: PlanId;
  /** Seat is provisioned and paid-current. Free plan: always true (self-host). */
  active: boolean;
}

export type EntitlementCheck =
  | { ok: true }
  | { ok: false; reason: "plan-inactive" | "seat-limit" | "run-limit" | "workspace-limit"; detail: string };

/** Unknown counts (NaN/negative/non-number) never prove headroom. */
function knownCount(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

/** Can this entitlement start another concurrent hosted run? Self-host: always. */
export function canStartRun(ent: Entitlement, activeRuns: number): EntitlementCheck {
  const plan = planById(ent.planId);
  if (!plan.hosted) return { ok: true };
  if (!ent.active) return { ok: false, reason: "plan-inactive", detail: `${plan.name} seat is not active` };
  if (!knownCount(activeRuns)) return { ok: false, reason: "run-limit", detail: "active run count unknown" };
  if (plan.concurrentRuns !== null && activeRuns >= plan.concurrentRuns) {
    return { ok: false, reason: "run-limit", detail: `${plan.name} allows ${plan.concurrentRuns} concurrent runs` };
  }
  return { ok: true };
}

export function canAddSeat(ent: Entitlement, currentSeats: number): EntitlementCheck {
  const plan = planById(ent.planId);
  if (!plan.hosted) return { ok: true };
  if (!ent.active) return { ok: false, reason: "plan-inactive", detail: `${plan.name} seat is not active` };
  if (!knownCount(currentSeats)) return { ok: false, reason: "seat-limit", detail: "current seat count unknown" };
  if (plan.seats !== null && currentSeats >= plan.seats) {
    return { ok: false, reason: "seat-limit", detail: `${plan.name} includes ${plan.seats} seat${plan.seats === 1 ? "" : "s"}` };
  }
  return { ok: true };
}

export function withinWorkspace(ent: Entitlement, usedGb: number): EntitlementCheck {
  const plan = planById(ent.planId);
  if (!plan.hosted || plan.workspaceGb === null) return { ok: true };
  if (!knownCount(usedGb)) return { ok: false, reason: "workspace-limit", detail: "workspace usage unknown" };
  if (usedGb > plan.workspaceGb) {
    return { ok: false, reason: "workspace-limit", detail: `${plan.name} workspace is ${plan.workspaceGb} GB` };
  }
  return { ok: true };
}

/**
 * Hosted-tier provider guardrails (spec §A.5): terms that change when we run
 * the daemon for a paying customer. Returns a block/warn reason or null.
 */
export function hostedProviderGuardrail(providerId: string, region?: string): { level: "block" | "warn"; reason: string } | null {
  const id = providerId.toLowerCase();
  if (id.includes("nvidia")) {
    return { level: "block", reason: "NVIDIA NIM trial terms are internal-testing only; disabled on the hosted tier" };
  }
  if (id.includes("gemini") || id.includes("google")) {
    const r = (region ?? "").toUpperCase();
    if (["EEA", "UK", "CH", "EU"].includes(r)) {
      return { level: "warn", reason: "EEA/UK/CH hosted use requires a paid-tier Gemini key" };
    }
  }
  if (id.includes("together")) {
    return { level: "warn", reason: "Together prompt storage may feed product improvement; your data, your call" };
  }
  return null;
}

/** Contribution estimate per spec §A.7 — estimate, labeled as such wherever shown. */
export function estimateContributionUsd(plan: Plan): { gross: number; paymentFee: number; infra: number; support: number; contribution: number } | null {
  if (!plan.hosted || plan.priceUsdMo === 0 || !plan.seats) return null;
  const gross = plan.priceUsdMo;
  const paymentFee = Math.round((gross * 0.05 + 0.5) * 100) / 100; // Paddle 5% + $0.50, verified 2026-12-20
  const infra = Math.round(plan.seats * 0.65 * 100) / 100; // estimate: $0.32 compute + $0.33 storage per seat
  const support = plan.seats * 3; // estimate: 0.3 tickets × 20 min × $30/hr per seat
  return { gross, paymentFee, infra, support, contribution: Math.round((gross - paymentFee - infra - support) * 100) / 100 };
}
