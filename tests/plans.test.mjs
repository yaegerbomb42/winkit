import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PLANS,
  planById,
  pricePerSeatUsd,
  canStartRun,
  canAddSeat,
  withinWorkspace,
  hostedProviderGuardrail,
  estimateContributionUsd,
} from "../src/lib/plans.ts";

test("plans match spec §A.2 pricing", () => {
  assert.deepEqual(
    PLANS.map((p) => [p.id, p.priceUsdMo, p.seats, p.concurrentRuns, p.workspaceGb]),
    [
      ["free", 0, null, null, null],
      ["always-on", 19, 1, 2, 20],
      ["pro", 49, 3, 6, 100],
      ["team", 149, 10, 12, 300],
    ],
  );
  assert.deepEqual(PLANS.map((p) => p.includedCredits), [100, 1500, 4000, 12000]);
  assert.equal(pricePerSeatUsd(planById("pro")), 16.33);
  assert.equal(pricePerSeatUsd(planById("team")), 14.9);
  assert.equal(pricePerSeatUsd(planById("free")), null);
});

test("no checkout is faked: hosted plans have no URL until Paddle exists", () => {
  for (const p of PLANS) assert.equal(p.checkoutUrl, null, p.id);
});

test("self-host is never gated", () => {
  const ent = { planId: "free", active: false };
  assert.equal(canStartRun(ent, 999).ok, true);
  assert.equal(canAddSeat(ent, 999).ok, true);
  assert.equal(withinWorkspace(ent, 99999).ok, true);
});

test("hosted entitlements enforce seat/run/workspace limits", () => {
  const ent = { planId: "always-on", active: true };
  assert.equal(canStartRun(ent, 1).ok, true);
  assert.equal(canStartRun(ent, 2).reason, "run-limit");
  assert.equal(canAddSeat(ent, 1).reason, "seat-limit");
  assert.equal(withinWorkspace(ent, 20).ok, true);
  assert.equal(withinWorkspace(ent, 20.1).reason, "workspace-limit");
  const inactive = { planId: "always-on", active: false };
  assert.equal(canStartRun(inactive, 0).reason, "plan-inactive");
  assert.equal(canAddSeat(inactive, 0).reason, "plan-inactive");
});

test("hosted provider guardrails (spec §A.5)", () => {
  assert.equal(hostedProviderGuardrail("nvidia-nim").level, "block");
  assert.equal(hostedProviderGuardrail("gemini", "EEA").level, "warn");
  assert.equal(hostedProviderGuardrail("gemini", "US"), null);
  assert.equal(hostedProviderGuardrail("together").level, "warn");
  assert.equal(hostedProviderGuardrail("groq"), null);
});

test("contribution estimate matches spec §A.7 arithmetic", () => {
  assert.deepEqual(estimateContributionUsd(planById("always-on")), {
    gross: 19, paymentFee: 1.45, infra: 0.65, support: 3, contribution: 13.9,
  });
  assert.equal(estimateContributionUsd(planById("pro")).contribution, 35.1);
  assert.equal(estimateContributionUsd(planById("team")).contribution, 104.55);
  assert.equal(estimateContributionUsd(planById("free")), null);
});

test("hosted limits fail closed on unknown counts (NaN is not headroom)", () => {
  const ent = { planId: "always-on", active: true };
  for (const n of [NaN, -1, undefined, "0"]) {
    assert.equal(canStartRun(ent, n).ok, false, `runs ${String(n)}`);
    assert.equal(canAddSeat(ent, n).ok, false, `seats ${String(n)}`);
    assert.equal(withinWorkspace(ent, n).ok, false, `gb ${String(n)}`);
  }
  // Self-host stays ungated even with unknown counts.
  const free = { planId: "free", active: false };
  assert.equal(canStartRun(free, NaN).ok, true);
});
