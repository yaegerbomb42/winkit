import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COST_OPTIMIZER_VERSION, estimateCost, checkConstraints, optimizeRoute,
  evaluateBatch, savingsProof,
} from "../shared/cost-optimizer.mjs";

const W = { inputTokens: 100_000, outputTokens: 10_000 };
const paid = (model, inp, out, extra = {}) => ({
  profileId: "p1", model, listPrice: { input: inp, output: out },
  contextWindow: 200_000, capabilityTier: "balanced", supportsTools: true, supportsVision: true, ...extra,
});

test("cheapest sufficient wins over input order (cold-start gap)", () => {
  const r = optimizeRoute([paid("expensive", 10, 30), paid("cheap", 0.1, 0.3)], { workload: W });
  assert.equal(r.selected.model, "cheap");
  assert.equal(r.mode, "cheapest-sufficient");
  assert.equal(r.ranked.length, 2);
  assert.ok(r.ranked[0].estimate.costUsd < r.ranked[1].estimate.costUsd);
});

test("free/local preferred only when actually free/local; unknown price never $0", () => {
  const local = { profileId: "ollama", model: "llama", freeLocal: true, local: true, contextWindow: 200_000, capabilityTier: "balanced", supportsTools: true };
  const unknown = { profileId: "p2", model: "mystery", contextWindow: 200_000, capabilityTier: "balanced", supportsTools: true };
  const r = optimizeRoute([unknown, paid("cheap", 0.1, 0.3), local], { workload: W });
  assert.equal(r.selected.model, "llama");
  assert.equal(r.selectedEstimate.costUsd, 0);
  assert.equal(r.selectedEstimate.priceSource, "free-local");
  const u = r.ranked.find((x) => x.candidate.model === "mystery");
  assert.equal(u.estimate.costUsd, null);
  assert.equal(r.ranked[r.ranked.length - 1].candidate.model, "mystery");
});

test("unknown-price-only selection is UNCERTAIN mode, no savings claim", () => {
  const unknown = { profileId: "p2", model: "mystery", contextWindow: 200_000, capabilityTier: "balanced" };
  const r = optimizeRoute([unknown], { workload: W, baseline: paid("base", 5, 15) });
  assert.equal(r.mode, "uncertain-only");
  assert.equal(r.savings.savedUsd, null);
});

test("constraints fail closed: context/tools/vision/tier unknown or insufficient", () => {
  const req = { workload: W, contextTokens: 150_000, requiresTools: true, requiresVision: true, minCapabilityTier: "frontier" };
  const noCtx = paid("a", 1, 1, { contextWindow: undefined, capabilityTier: "frontier" });
  const smallCtx = paid("b", 1, 1, { contextWindow: 32_000, capabilityTier: "frontier" });
  const noTools = paid("c", 1, 1, { supportsTools: undefined, capabilityTier: "frontier" });
  const weak = paid("d", 1, 1, { capabilityTier: "fast" });
  const ok = paid("e", 9, 9, { capabilityTier: "frontier" });
  const r = optimizeRoute([noCtx, smallCtx, noTools, weak, ok], req);
  assert.equal(r.selected.model, "e");
  assert.equal(r.rejected.length, 4);
  for (const rej of r.rejected) assert.ok(rej.reasons.length >= 1);
  assert.match(r.rejected.find((x) => x.candidate.model === "a").reasons.join(" "), /context.*unknown|unknown.*context/i);
});

test("budget: over-budget and unknown-cost cannot prove within budget", () => {
  const unknown = { profileId: "p2", model: "mystery", contextWindow: 200_000, capabilityTier: "balanced" };
  const r = optimizeRoute([paid("pricey", 100, 100), unknown, paid("cheap", 0.1, 0.3)], { workload: W, budgetUsd: 0.05 });
  assert.equal(r.selected.model, "cheap");
  assert.equal(r.rejected.length, 2);
  const none = optimizeRoute([paid("pricey", 100, 100)], { workload: W, budgetUsd: 0.01 });
  assert.equal(none.selected, null);
  assert.equal(none.mode, "none");
});

test("invalid requirements are a hard stop, never a silent pass", () => {
  for (const req of [{ workload: W, budgetUsd: NaN }, { workload: W, contextTokens: -1 }, { workload: { inputTokens: NaN, outputTokens: 1 } }, { workload: W, minCapabilityTier: "godlike" }]) {
    const r = optimizeRoute([paid("cheap", 0.1, 0.3)], req);
    assert.equal(r.selected, null, JSON.stringify(req));
    assert.equal(r.mode, "invalid-request");
  }
});

test("cache reuse: discounted only when cache supported; else full rate + note", () => {
  const w = { inputTokens: 10_000, outputTokens: 0, cacheReadTokens: 90_000, cacheWriteTokens: 0 };
  const sup = estimateCost(paid("a", 10, 0, { cacheSupported: true, cacheReadFactor: 0.1, cacheWriteFactor: 1.25 }), w);
  // Supported but factors unknown for this candidate: full rate, no assumed discount.
  assert.ok(Math.abs(estimateCost(paid("a", 10, 0, { cacheSupported: true }), w).costUsd - 1.0) < 1e-9);
  const unsup = estimateCost(paid("a", 10, 0, { cacheSupported: false }), w);
  const unk = estimateCost(paid("a", 10, 0), w);
  // 10k full + 90k*0.1 = 19k tokens * $10/M = $0.19
  assert.ok(Math.abs(sup.costUsd - 0.19) < 1e-9);
  assert.ok(Math.abs(unsup.costUsd - 1.0) < 1e-9);
  assert.ok(Math.abs(unk.costUsd - 1.0) < 1e-9);
  assert.ok(unk.notes.some((n) => /cache/i.test(n)));
});

test("batch: discount only when supported with known discount; plan respects deadline", () => {
  const w = { ...W, batch: true, batchPlan: { itemCount: 10, minBatchSize: 5, waitMs: 1000, deadlineSlackMs: 5000 } };
  // batch:true without a plan verdict never discounts.
  assert.ok(Math.abs(estimateCost(paid("a", 10, 10, { batchSupported: true, batchDiscountBps: 5000 }), { ...W, batch: true }).costUsd - estimateCost(paid("a", 10, 10), { ...W }).costUsd) < 1e-9);
  const sup = estimateCost(paid("a", 10, 10, { batchSupported: true, batchDiscountBps: 5000 }), w);
  const plain = estimateCost(paid("a", 10, 10), { ...W });
  assert.ok(Math.abs(sup.costUsd - plain.costUsd / 2) < 1e-9);
  const noDisc = estimateCost(paid("a", 10, 10, { batchSupported: true }), w);
  assert.ok(Math.abs(noDisc.costUsd - plain.costUsd) < 1e-9);
  assert.ok(noDisc.notes.some((n) => /batch/i.test(n)));
  assert.equal(evaluateBatch({ itemCount: 10, minBatchSize: 5, waitMs: 1000, deadlineSlackMs: 5000, discountBps: 5000 }).verdict, "batch");
  assert.equal(evaluateBatch({ itemCount: 2, minBatchSize: 5, waitMs: 1000, deadlineSlackMs: 5000, discountBps: 5000 }).verdict, "immediate");
  assert.equal(evaluateBatch({ itemCount: 10, minBatchSize: 5, waitMs: 9000, deadlineSlackMs: 5000, discountBps: 5000 }).verdict, "immediate");
  assert.equal(evaluateBatch({ itemCount: 10, minBatchSize: 5, waitMs: 1000, deadlineSlackMs: 5000 }).verdict, "uncertain");
});

test("savings proof only vs known baseline; negative savings preserved", () => {
  const sel = estimateCost(paid("cheap", 0.1, 0.3), W);
  const base = estimateCost(paid("base", 10, 30), W);
  const s = savingsProof(sel, base, "base");
  assert.ok(s.savedUsd > 0 && s.savedPct > 90);
  const neg = savingsProof(base, sel, "cheap");
  assert.ok(neg.savedUsd < 0);
  const unk = savingsProof(sel, estimateCost({ profileId: "x", model: "?" }, W), "?");
  assert.equal(unk.savedUsd, null);
  assert.equal(unk.savedPct, null);
});

test("explicit user selection wins within constraints; savings shows the delta", () => {
  const r = optimizeRoute([paid("cheap", 0.1, 0.3), paid("mine", 10, 30)], { workload: W, explicitModel: "mine" });
  assert.equal(r.selected.model, "mine");
  assert.equal(r.mode, "explicit");
  assert.ok(r.savings.savedUsd < 0); // vs cheapest sufficient
});

test("explicit model violating constraints is disclosed, not silently swapped", () => {
  const r = optimizeRoute([paid("cheap", 0.1, 0.3), paid("mine", 10, 30, { contextWindow: 1000 })],
    { workload: W, contextTokens: 150_000, explicitModel: "mine" });
  assert.equal(r.selected.model, "cheap");
  assert.ok(r.notes.some((n) => /explicit model mine/.test(n)));
});

test("disabled/cooling excluded; candidate cap and hostile values bounded", () => {
  const r = optimizeRoute([
    paid("off", 0.01, 0.01, { enabled: false }),
    paid("cool", 0.01, 0.01, { cooling: true }),
    paid("nan-price", NaN, 1),
    paid("neg-price", -5, 1),
    paid("ok", 1, 1),
  ], { workload: W });
  assert.equal(r.selected.model, "ok");
  assert.equal(r.rejected.length, 2);
  const many = Array.from({ length: 600 }, (_, i) => paid("m" + i, 1, 1));
  const capped = optimizeRoute(many, { workload: W });
  assert.ok(capped.ranked.length + capped.rejected.length <= 512);
  assert.ok(capped.notes.some((n) => /cap|truncat/i.test(n)));
});

test("deterministic tie-break: local > free > paid, then latency, then input order", () => {
  const free = { profileId: "f", model: "free-tier", freeLocal: true, contextWindow: 200_000, capabilityTier: "balanced" };
  const local = { ...free, profileId: "l", model: "local", local: true };
  const r = optimizeRoute([free, local], { workload: W });
  assert.equal(r.selected.model, "local");
  const a = paid("a", 1, 1, { latencyMs: 900 });
  const b = paid("b", 1, 1, { latencyMs: 100 });
  assert.equal(optimizeRoute([a, b], { workload: W }).selected.model, "b");
});

test("checkConstraints + version + mirror byte-identical", () => {
  assert.equal(COST_OPTIMIZER_VERSION, 1);
  assert.equal(checkConstraints(paid("a", 1, 1), { workload: W }).ok, true);
  const apps = readFileSync(new URL("../shared/cost-optimizer.mjs", import.meta.url));
  const server = readFileSync(new URL("../../../server/winkit/shared/cost-optimizer.mjs", import.meta.url));
  assert.ok(apps.equals(server), "mirrors must be byte-identical");
  const appsD = readFileSync(new URL("../shared/cost-optimizer.d.mts", import.meta.url));
  const serverD = readFileSync(new URL("../../../server/winkit/shared/cost-optimizer.d.mts", import.meta.url));
  assert.ok(appsD.equals(serverD), "d.mts mirrors must be byte-identical");
});

test("audit fix: prototype tier, privacy, unknown keys, derived context fail closed", () => {
  for (const tier of ["constructor", "__proto__", "toString"]) {
    assert.equal(optimizeRoute([paid("a", 1, 1)], { workload: W, minCapabilityTier: tier }).mode, "invalid-request");
    assert.equal(checkConstraints(paid("a", 1, 1, { capabilityTier: tier }), { workload: W, minCapabilityTier: "frontier" }).ok, false);
  }
  const local = { profileId: "ollama", model: "llama", freeLocal: true, local: true, contextWindow: 200_000, capabilityTier: "balanced" };
  assert.equal(optimizeRoute([paid("cloud-cheap", 0.1, 0.3), local], { workload: W, privacy: "local" }).selected.model, "llama");
  assert.equal(optimizeRoute([paid("a", 1, 1)], { workload: W, minTier: "frontier" }).mode, "invalid-request");
  // Workload-derived context: 110k tokens cannot fit a 32k window.
  assert.equal(optimizeRoute([paid("small", 0.1, 0.3, { contextWindow: 32_000 }), paid("big", 1, 1)], { workload: W }).selected.model, "big");
});

test("audit fix: zero/invalid price never beats positive; savings need eligible baseline", () => {
  const zeroReported = paid("z", 10, 30, { reportedPrice: { input: 0, output: 0 } });
  assert.ok(estimateCost(zeroReported, W).costUsd > 0);
  assert.equal(estimateCost(paid("z2", 0, 0), W).costUsd, null);
  assert.equal(estimateCost({ profileId: "x", model: "m", freeLocal: true, reportedPrice: { input: NaN, output: -1 } }, W).costUsd, null);
  const decoy = optimizeRoute([paid("cheap", 0.1, 0.3), paid("decoy", 1000, 3000)], { workload: W });
  assert.equal(decoy.savings.savedUsd, null);
  const ineligible = optimizeRoute([paid("cheap", 0.1, 0.3)], { workload: W, baseline: paid("base", 10, 30, { enabled: false }) });
  assert.equal(ineligible.savings.savedUsd, null);
  const eligible = optimizeRoute([paid("cheap", 0.1, 0.3)], { workload: W, baseline: paid("base", 10, 30) });
  assert.ok(eligible.savings.savedUsd > 0);
});

test("audit fix: missing token side, forged estimate, explicit profile ambiguity", () => {
  assert.equal(estimateCost(paid("a", 0, 1000), { inputTokens: 1000 }).costUsd, null);
  assert.equal(checkConstraints(paid("pricey", 1000, 3000), { workload: W, budgetUsd: 0.01 }, { costUsd: 0 }).ok, false);
  const a = paid("same", 10, 30, { profileId: "mine", local: true });
  const b = paid("same", 0.1, 0.3, { profileId: "cloud" });
  const amb = optimizeRoute([a, b], { workload: W, explicitModel: "same" });
  assert.notEqual(amb.mode, "explicit");
  assert.ok(amb.notes.some((n) => /ambiguous/.test(n)));
  const pinned = optimizeRoute([a, b], { workload: W, explicitModel: "same", explicitProfileId: "mine" });
  assert.equal(pinned.mode, "explicit");
  assert.equal(pinned.selected.profileId, "mine");
  assert.equal(optimizeRoute([], null).mode, "invalid-request");
  assert.equal(checkConstraints({}, { workload: W }).ok, false);
});
