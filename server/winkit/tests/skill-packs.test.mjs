import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const sdk = await import("../src/lib/skillPacks/sdk.ts");
const vp = await import("../src/lib/skillPacks/vacationPlanner.ts");
const registry = await import("../src/lib/skillPacks/registry.ts");
const router = await import("../src/lib/skillRouter.ts");
const seed = await import("../src/lib/catalog-seed-adapter.ts");
const verify = await import("../src/lib/verifyGate.ts");
const collectionRoute = await import("../src/app/api/skill-packs/route.ts");
const itemRoute = await import("../src/app/api/skill-packs/[id]/route.ts");
const exportRoute = await import("../src/app/api/skill-packs/[id]/export/route.ts");

const FIXED_NOW = Date.parse("2026-09-01T00:00:00Z");
const BASE = {
  destinations: ["Kyoto", "Osaka"],
  startDate: "2026-10-10",
  endDate: "2026-10-14",
  budget: 3000,
  travelers: 2,
  pace: "balanced",
  dietary: ["vegan"],
  accessibility: ["step-free"],
  transitMode: "mixed",
};
const run = (input = BASE, options = {}) => sdk.runSkillPack(vp.vacationPlannerPack, input, { now: () => FIXED_NOW, ...options });
const verifiedPlan = async (input = BASE) => {
  const result = await run(input);
  assert.equal(result.ok, true, JSON.stringify(result.verification.failed));
  return result.artifact;
};
const round2 = (n) => Math.round(n * 100) / 100;
const jsonRequest = (url, body) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const ctx = (id) => ({ params: Promise.resolve({ id }) });

/* ───────────────────────── SDK input schema ───────────────────────── */

const SCHEMA = {
  title: "test",
  fields: [
    { key: "name", label: "Name", type: "string", required: true, minLength: 2 },
    { key: "count", label: "Count", type: "integer", default: 2, min: 1, max: 5 },
    { key: "tags", label: "Tags", type: "string[]", maxItems: 2 },
    { key: "when", label: "When", type: "date" },
    { key: "mode", label: "Mode", type: "enum", enumValues: ["a", "b"], default: "a" },
  ],
};

test("validatePackInput applies defaults, coerces lists and reports typed issues", () => {
  const ok = sdk.validatePackInput(SCHEMA, { name: "Trip", tags: "x, y, x", when: "2026-01-02", extra: 1 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.tags, ["x", "y"]);
  assert.equal(ok.value.count, 2);
  assert.equal(ok.value.mode, "a");
  assert.ok(ok.issues.some((i) => i.code === "unknown-field" && i.severity === "warning"));

  const bad = sdk.validatePackInput(SCHEMA, { name: "x", count: 9, tags: ["a", "b", "c"], when: "2026-02-30", mode: "z" });
  assert.equal(bad.ok, false);
  const codes = bad.issues.map((i) => i.code);
  for (const code of ["min-length", "max", "max-items", "date", "enum"]) assert.ok(codes.includes(code), code);
  assert.equal(sdk.validatePackInput(SCHEMA, null).ok, false);
  assert.equal(sdk.validatePackInput(SCHEMA, "nope").issues[0].code, "type");
});

test("packInputJsonSchema mirrors required fields, enums and array items", () => {
  const schema = sdk.packInputJsonSchema(SCHEMA);
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["name"]);
  assert.equal(schema.properties.name.type, "string");
  assert.deepEqual(schema.properties.mode.enum, ["a", "b"]);
  assert.equal(schema.properties.tags.type, "array");
  assert.equal(schema.additionalProperties, false);
});

test("date and clock utilities reject calendar-invalid values", () => {
  assert.equal(sdk.isIsoDate("2026-02-29"), false);
  assert.equal(sdk.isIsoDate("2028-02-29"), true);
  assert.equal(sdk.addDaysIso("2026-12-31", 1), "2027-01-01");
  assert.equal(sdk.diffDaysIso("2026-01-01", "2026-01-31"), 30);
  assert.equal(sdk.minutesFromTime("23:59"), 1439);
  assert.equal(sdk.minutesFromTime("24:00"), Number.NaN);
  assert.equal(sdk.formatTime(1500), "01:00");
  assert.equal(sdk.formatTime(-30), "23:30");
});

/* ───────────────────────── registry & routing ───────────────────────── */

test("registry exposes the flagship pack with plug-and-play metadata", () => {
  assert.ok(registry.listSkillPacks().some((p) => p.id === "vacation-planner"));
  const descriptor = registry.getSkillPackDescriptor("vacation-planner");
  assert.equal(descriptor.category, "travel");
  assert.deepEqual(descriptor.invariants.map((i) => i.id), ["calendar", "transit", "budget", "completeness"]);
  assert.deepEqual(descriptor.invariants.map((i) => i.badge), ["Timing verified", "Transit buffers verified", "Budget verified", "Fallbacks verified"]);
  assert.equal(descriptor.inputJsonSchema.properties.destinations.type, "array");
  assert.equal(registry.getSkillPack("does-not-exist"), null);
  assert.throws(() => registry.registerSkillPack(registry.listSkillPacks()[0]), /already registered/);
});

test("skillRouter mounts packs just-in-time from a travel prompt", () => {
  const skillPacks = registry.skillPackCandidates();
  const mounted = router.selectJitContext({ prompt: "plan a vacation itinerary", skills: [], skillPacks });
  assert.deepEqual(mounted.skills.map((s) => s.item.id), ["skillpack:vacation-planner"]);
  assert.ok(mounted.skills[0].reasons.some((r) => r.startsWith("keyword:")));
  assert.ok(mounted.skills[0].reasons.includes("intent:travel"));
  const unrelated = router.selectJitContext({ prompt: "fix the auth bug", skills: [], skillPacks });
  assert.equal(unrelated.skills.length, 0);
  assert.match(unrelated.index, /vacation-planner/);
});

test("catalog seed surfaces registered skill packs", () => {
  const entries = seed.seedCatalogEntries();
  const pack = entries.find((e) => e.id === "skillpack:vacation-planner");
  assert.ok(pack);
  assert.equal(pack.category, "Skill Packs");
  assert.equal(pack.kind, "tool");
  assert.equal(pack.trust, "builtin");
});

test("a new vertical pack is plug-and-play through the registry", async () => {
  const custom = sdk.defineSkillPack({
    id: "event-planner-test",
    name: "Event Planner Test",
    version: "0.1.0",
    description: "Plans a small event.",
    category: "events",
    tags: ["events", "planning"],
    inputSchema: { title: "event", fields: [{ key: "guests", label: "Guests", type: "integer", default: 10, min: 1 }] },
    stages: [{ id: "plan", label: "plan", run: (ctx) => ({ guests: ctx.input.guests, venue: "Community hall" }) }],
    invariants: [{ id: "guests", label: "guests", check: (ctx) => ({ id: "guests", label: "guests", ok: ctx.artifact.guests >= 1 }) }],
  });
  registry.registerSkillPack(custom);
  try {
    assert.ok(registry.getSkillPackDescriptor("event-planner-test"));
    const result = await registry.executeRegisteredPack("event-planner-test", { guests: 12 });
    assert.equal(result.ok, true);
    assert.equal(result.artifact.guests, 12);
  } finally {
    registry.unregisterSkillPack("event-planner-test");
  }
  assert.equal(registry.getSkillPack("event-planner-test"), null);
});

/* ───────────────────────── flagship happy path ───────────────────────── */

test("vacation planner produces a verified, fully contingent 5-day itinerary", async () => {
  const result = await run();
  assert.equal(result.status, "verified");
  assert.equal(result.ok, true);
  const plan = result.artifact;
  assert.equal(plan.days.length, 5);
  assert.equal(plan.days[0].date, "2026-10-10");
  assert.equal(plan.days[4].date, "2026-10-14");
  assert.ok(plan.days.every((d, i) => d.index === i));
  assert.ok(plan.budget.total <= plan.budget.ceiling + 0.01);
  assert.equal(plan.budget.withinBudget, true);
  assert.equal(plan.budget.remaining, round2(plan.budget.ceiling - plan.budget.total));
  assert.deepEqual(result.verification.badges.map((b) => b.label), ["Timing verified", "Transit buffers verified", "Budget verified", "Fallbacks verified"]);
  assert.ok(result.verification.badges.every((b) => b.ok));
  assert.equal(result.verification.iterations, 0);
  assert.equal(result.verification.repairs.length, 0);
  const outdoor = plan.days.flatMap((d) => d.slots).filter((s) => s.kind === "activity" && !s.indoor);
  assert.ok(outdoor.length > 0);
  for (const slot of outdoor) assert.ok(slot.fallback?.indoor, slot.id);
  assert.ok(plan.contingencies.length >= outdoor.length);
  assert.ok(plan.bookingChecklist.length > 0);
  assert.ok(plan.transit.legs.length >= 1);
  assert.match(plan.planId, /^vp-[0-9a-f]{8}$/);
});

test("plans stay verified across paces, sizes and timezone crossings", async () => {
  const cases = [
    { destinations: ["Lisbon"], startDate: "2026-10-10", endDate: "2026-10-10", budget: 300 },
    { destinations: ["A", "B", "C"], startDate: "2026-10-10", endDate: "2026-10-12", budget: 2500 },
    { destinations: ["Tokyo"], startDate: "2026-10-10", endDate: "2026-10-13", budget: 4000, timezoneOffsetMinutes: 0, destinationOffsetMinutes: 540 },
    { destinations: ["Honolulu"], startDate: "2026-10-10", endDate: "2026-10-13", budget: 4000, timezoneOffsetMinutes: 0, destinationOffsetMinutes: -600 },
    { destinations: ["Tokyo", "Honolulu"], startDate: "2026-10-10", endDate: "2026-10-14", budget: 4000, destinationOffsetMinutes: 540, timezoneStepMinutes: -720 },
    { destinations: ["Lisbon", "Porto", "Madrid"], startDate: "2026-10-01", endDate: "2026-10-30", budget: 9000, pace: "packed" },
  ];
  for (const input of cases) {
    const result = await run(input);
    assert.equal(result.ok, true, `${input.destinations.join("→")}: ${JSON.stringify(result.verification.failed)}`);
    assert.equal(result.artifact.days.length, vp.dayCountOf(input.startDate, input.endDate));
  }
});

test("vacation input rejects reversed dates, missing dates and over-long spans", async () => {
  const reversed = await run({ ...BASE, startDate: "2026-10-14", endDate: "2026-10-10" });
  assert.equal(reversed.status, "invalid-input");
  assert.ok(reversed.issues.some((i) => i.code === "date-order"));
  const missing = await run({ destinations: ["Kyoto"], budget: 1000 });
  assert.equal(missing.status, "invalid-input");
  assert.ok(missing.issues.some((i) => i.path === "startDate"));
  assert.ok(missing.issues.some((i) => i.path === "endDate"));
  const tooLong = await run({ ...BASE, endDate: "2026-12-31" });
  assert.equal(tooLong.status, "invalid-input");
  assert.ok(tooLong.issues.some((i) => i.code === "date-span"));
  const noDestinations = await run({ ...BASE, destinations: [] });
  assert.equal(noDestinations.status, "invalid-input");
});

/* ───────────────────────── adversarial invariants ───────────────────────── */

test("calendar invariant catches overlapping slots, missing days and sleep-window violations", async () => {
  const overlap = structuredClone(await verifiedPlan());
  overlap.days[1].slots[1].start = overlap.days[1].slots[0].start;
  let fails = vp.checkVacationCalendar(overlap).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "overlap"), JSON.stringify(fails.map((f) => f.code)));

  const gap = structuredClone(await verifiedPlan());
  gap.days.splice(2, 1);
  fails = vp.checkVacationCalendar(gap).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "day-count" || f.code === "day-gap"));

  const sleep = structuredClone(await verifiedPlan());
  sleep.days[1].slots[0].start = "02:00";
  sleep.days[1].slots[0].end = "02:30";
  fails = vp.checkVacationCalendar(sleep).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "sleep-window"));

  const backwards = structuredClone(await verifiedPlan());
  backwards.days[0].slots[0].end = backwards.days[0].slots[0].start;
  fails = vp.checkVacationCalendar(backwards).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "slot-order"));
});

test("transit invariant flags 15-minute international layovers and thin airport buffers", async () => {
  const plan = structuredClone(await verifiedPlan());
  const leg = plan.transit.legs[0];
  leg.connectionMinutes = 15;
  leg.connectionInternational = true;
  leg.airportBufferMinutes = 60;
  const fails = vp.checkVacationTransit(plan).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "layover-too-short"), JSON.stringify(fails.map((f) => f.code)));
  assert.ok(fails.some((f) => f.code === "airport-buffer"));
});

test("transit feasibility is absolute-time based across timezone crossings", async () => {
  const plan = structuredClone(await verifiedPlan());
  const leg = plan.transit.legs[0];
  leg.departLocal = "10:00";
  leg.arriveLocal = "09:00";
  leg.departUtcOffsetMinutes = 0;
  leg.arriveUtcOffsetMinutes = 120;
  leg.arriveDayOffset = 0;
  // Local clock goes backwards (09:00 < 10:00) and the absolute duration is negative.
  let fails = vp.checkVacationTransit(plan).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "leg-too-short"));

  // A westward/eastward crossing where local arrival is *later* is not the test:
  // make the local clock jump +5h while the real elapsed time is 2h.
  leg.arriveLocal = "15:00";
  leg.arriveUtcOffsetMinutes = 180; // 15:00 − 3h = 12:00 absolute → 2h after 10:00
  fails = vp.checkVacationTransit(plan).filter((r) => !r.ok);
  assert.ok(!fails.some((f) => f.code === "leg-too-short"), "2h of real flight time must pass despite a 5h clock jump");
});

test("budget invariant catches unreconciled sums, ceiling breaches and negative lines", async () => {
  const mismatch = structuredClone(await verifiedPlan());
  mismatch.budget.total = round2(mismatch.budget.total + 100);
  let fails = vp.checkVacationBudget(mismatch).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "budget-sum-mismatch"));

  const over = structuredClone(await verifiedPlan());
  over.budget.lines.push({ id: "splurge", label: "Splurge", category: "other", amount: over.budget.ceiling });
  over.budget.total = round2(over.budget.lines.reduce((a, l) => a + l.amount, 0));
  over.budget.remaining = round2(over.budget.ceiling - over.budget.total);
  over.budget.withinBudget = false;
  fails = vp.checkVacationBudget(over).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "budget-exceeded"));

  const negative = structuredClone(await verifiedPlan());
  negative.budget.lines[0].amount = -5;
  fails = vp.checkVacationBudget(negative).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "negative-line"));

  const lie = structuredClone(await verifiedPlan());
  lie.budget.withinBudget = false; // total is still under the ceiling
  fails = vp.checkVacationBudget(lie).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "budget-flag-mismatch"));
});

test("non-finite budget values are failures, not silent passes", async () => {
  const plan = structuredClone(await verifiedPlan());
  plan.budget.total = Number.NaN;
  plan.budget.remaining = Number.NaN;
  const fails = vp.checkVacationBudget(plan).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "invalid-total"));
  assert.ok(fails.some((f) => f.code === "invalid-remaining"));
});

test("a throwing stage returns a structured failure instead of crashing", async () => {
  const pack = stubbornPack({
    stages: [
      {
        id: "boom",
        label: "boom",
        run: () => {
          throw new Error("stage exploded");
        },
      },
    ],
    repairs: [],
  });
  const result = await sdk.runSkillPack(pack, {});
  assert.equal(result.status, "unverified");
  assert.equal(result.artifact, null);
  assert.ok(result.issues.some((i) => i.code === "stage-error"));
});

test("a throwing repair is a no-op and is stopped by the breaker", async () => {
  const pack = stubbornPack({
    repairs: [
      {
        id: "boom",
        label: "boom",
        handles: ["never-ok"],
        apply: () => {
          throw new Error("repair exploded");
        },
      },
    ],
  });
  const result = await sdk.runSkillPack(pack, {});
  assert.equal(result.verification.circuitBreaker, "no-progress");
  assert.equal(result.artifact, null);
});

test("completeness invariant catches a stripped fallback and orphan contingencies", async () => {
  const plan = structuredClone(await verifiedPlan());
  const anchor = plan.days.flatMap((d) => d.slots).find((s) => s.kind === "activity" && !s.indoor);
  delete anchor.fallback;
  plan.contingencies = plan.contingencies.filter((c) => c.anchorId !== anchor.id);
  let fails = vp.checkVacationCompleteness(plan).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "missing-fallback" && f.path === anchor.id));
  assert.ok(fails.some((f) => f.code === "missing-contingency" && f.path === anchor.id));

  const orphan = structuredClone(await verifiedPlan());
  orphan.days = orphan.days.map((d) => ({ ...d, slots: d.slots.filter((s) => s.id !== orphan.contingencies[0].anchorId) }));
  fails = vp.checkVacationCompleteness(orphan).filter((r) => !r.ok);
  assert.ok(fails.some((f) => f.code === "orphan-contingency"));
});

/* ───────────────────────── refine-until-verified ───────────────────────── */

test("missing fallback is auto-repaired until verified", async () => {
  const plan = structuredClone(await verifiedPlan());
  const anchor = plan.days.flatMap((d) => d.slots).find((s) => s.kind === "activity" && !s.indoor);
  delete anchor.fallback;
  plan.contingencies = plan.contingencies.filter((c) => c.anchorId !== anchor.id);
  const result = await sdk.runSkillPack(vp.vacationPlannerPack, BASE, { now: () => FIXED_NOW, initialArtifact: plan, maxIterations: 4 });
  assert.equal(result.ok, true, JSON.stringify(result.verification.failed));
  assert.ok(result.verification.iterations >= 1);
  assert.ok(result.verification.repairs.some((r) => r.code === "missing-fallback" && r.applied));
  const repaired = result.artifact.days.flatMap((d) => d.slots).find((s) => s.id === anchor.id);
  assert.ok(repaired.fallback?.indoor);
  assert.ok(result.artifact.contingencies.some((c) => c.anchorId === anchor.id));
});

test("an over-ceiling draft is trimmed by the refine loop", async () => {
  const plan = structuredClone(await verifiedPlan());
  const lodging = plan.budget.lines.find((l) => l.id === "lodging");
  lodging.amount = round2(lodging.amount + (plan.budget.ceiling - plan.budget.total) + 250);
  plan.budget.total = round2(plan.budget.lines.reduce((a, l) => a + l.amount, 0));
  plan.budget.remaining = round2(plan.budget.ceiling - plan.budget.total);
  plan.budget.withinBudget = false;
  assert.ok(plan.budget.total > plan.budget.ceiling);
  const result = await sdk.runSkillPack(vp.vacationPlannerPack, BASE, { now: () => FIXED_NOW, initialArtifact: plan, maxIterations: 5 });
  assert.equal(result.ok, true, JSON.stringify(result.verification.failed));
  assert.ok(result.artifact.budget.total <= result.artifact.budget.ceiling + 0.01);
  assert.ok(result.verification.repairs.some((r) => r.code === "budget-exceeded"));
});

test("missing check-in / check-out blocks are auto-repaired", async () => {
  const plan = structuredClone(await verifiedPlan());
  plan.days[0].slots = plan.days[0].slots.filter((s) => s.kind !== "checkin");
  plan.days[4].slots = plan.days[4].slots.filter((s) => s.kind !== "checkout");
  const result = await sdk.runSkillPack(vp.vacationPlannerPack, BASE, { now: () => FIXED_NOW, initialArtifact: plan, maxIterations: 4 });
  assert.equal(result.ok, true, JSON.stringify(result.verification.failed));
  const repairedCodes = result.verification.repairs.filter((r) => r.applied).map((r) => r.code);
  assert.ok(repairedCodes.includes("missing-checkin"));
  assert.ok(repairedCodes.includes("missing-checkout"));
  assert.ok(result.artifact.days[0].slots.some((s) => s.kind === "checkin"));
  assert.ok(result.artifact.days[4].slots.some((s) => s.kind === "checkout"));
});

test("an impossible layover is auto-repaired to the minimum connection time", async () => {
  const plan = structuredClone(await verifiedPlan());
  plan.transit.legs[0].connectionMinutes = 15;
  plan.transit.legs[0].connectionInternational = true;
  const result = await sdk.runSkillPack(vp.vacationPlannerPack, BASE, { now: () => FIXED_NOW, initialArtifact: plan, maxIterations: 4 });
  assert.equal(result.ok, true, JSON.stringify(result.verification.failed));
  assert.ok(result.verification.repairs.some((r) => r.code === "layover-too-short" && r.applied));
  assert.ok((result.artifact.transit.legs[0].connectionMinutes ?? 0) >= 60);
});

test("an infeasible budget is blocked explicitly, never returned as a plan", async () => {
  const result = await run({ ...BASE, budget: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.status, "unverified");
  assert.equal(result.artifact, null);
  assert.ok(result.verification.failed.some((f) => f.code === "budget-exceeded"));
  assert.ok(["no-progress", "max-iterations"].includes(result.verification.circuitBreaker));
});

const stubbornPack = (overrides = {}) =>
  sdk.defineSkillPack({
    id: "stubborn-test",
    name: "Stubborn test pack",
    version: "1.0.0",
    description: "test",
    category: "test",
    tags: [],
    inputSchema: { title: "t", fields: [] },
    stages: [{ id: "make", label: "make", run: () => ({ value: 0 }) }],
    invariants: [{ id: "never", label: "never passes", check: () => ({ id: "never", label: "never passes", ok: false, code: "never-ok", detail: "always fails" }) }],
    repairs: [{ id: "bump", label: "bump", handles: ["never-ok"], apply: (artifact) => ((artifact.value += 1), true) }],
    refine: { maxIterations: 2 },
    ...overrides,
  });

test("the max-iteration breaker stops a repair that never satisfies the gate", async () => {
  const result = await sdk.runSkillPack(stubbornPack(), {}, { maxIterations: 2 });
  assert.equal(result.status, "unverified");
  assert.equal(result.artifact, null);
  assert.equal(result.verification.circuitBreaker, "max-iterations");
  assert.equal(result.verification.iterations, 2);
});

test("a no-repair failure is blocked immediately", async () => {
  const result = await sdk.runSkillPack(stubbornPack({ repairs: [] }), {});
  assert.equal(result.verification.circuitBreaker, "no-repair");
  assert.equal(result.verification.iterations, 0);
});

test("an oscillating repair is stopped by the repeated-artifact breaker", async () => {
  const pack = stubbornPack({
    repairs: [{ id: "toggle", label: "toggle", handles: ["never-ok"], apply: (artifact) => ((artifact.value = artifact.value === 0 ? 1 : 0), true) }],
  });
  const result = await sdk.runSkillPack(pack, {}, { maxIterations: 6 });
  assert.equal(result.verification.circuitBreaker, "no-progress");
  assert.ok(result.verification.iterations <= 1);
});

test("empty and throwing invariant checks are failures, not silent passes", async () => {
  const pack = stubbornPack({
    invariants: [
      { id: "empty", label: "empty", check: () => [] },
      {
        id: "throws",
        label: "throws",
        check: () => {
          throw new Error("boom");
        },
      },
    ],
    repairs: [],
  });
  const result = await sdk.runSkillPack(pack, {});
  assert.equal(result.ok, false);
  const codes = result.verification.failed.map((f) => f.code);
  assert.ok(codes.includes("empty-check"));
  assert.ok(codes.includes("check-threw"));
});

test("invalid input short-circuits stages before any artifact work", async () => {
  let ran = false;
  const pack = stubbornPack({
    inputSchema: { title: "t", fields: [{ key: "requiredField", label: "Required", type: "string", required: true }] },
    stages: [
      {
        id: "make",
        label: "make",
        run: () => {
          ran = true;
          return { value: 0 };
        },
      },
    ],
    invariants: [{ id: "ok", label: "ok", check: () => true }],
    repairs: [],
  });
  const result = await sdk.runSkillPack(pack, {});
  assert.equal(result.status, "invalid-input");
  assert.equal(ran, false);
  assert.equal(result.artifact, null);
});

test("verifyGate invariant runner never lets an empty or throwing check pass", () => {
  const results = verify.runInvariantChecks(
    [
      { id: "ok", label: "ok", check: () => true },
      { id: "empty", label: "empty", check: () => [] },
      {
        id: "throws",
        label: "throws",
        check: () => {
          throw new Error("boom");
        },
      },
    ],
    1,
  );
  assert.equal(results.find((r) => r.id === "ok").ok, true);
  assert.equal(results.find((r) => r.id === "empty").ok, false);
  assert.equal(results.find((r) => r.id === "throws").ok, false);
  assert.equal(verify.invariantGateDecision(results).canComplete, false);
  assert.equal(verify.invariantGateDecision([]).canComplete, false);
  assert.equal(verify.invariantGateDecision([{ id: "w", label: "w", ok: false, severity: "warning" }]).canComplete, true);
});

/* ───────────────────────── exports & API ───────────────────────── */

test("verified artifacts export deterministic Markdown and JSON", async () => {
  const plan = await verifiedPlan();
  const meta = { packId: "vacation-planner", packName: "Autonomous Vacation Planner", version: "1.0.0", exportedAt: "2026-09-01T00:00:00.000Z" };
  const markdown = sdk.exportArtifact(vp.vacationPlannerPack, plan, "markdown", meta);
  assert.match(markdown, /^# Vacation plan/);
  assert.match(markdown, /## Day 1/);
  assert.match(markdown, /## Budget/);
  assert.match(markdown, /## Booking checklist/);
  assert.match(markdown, /## Contingencies/);
  const json = JSON.parse(sdk.exportArtifact(vp.vacationPlannerPack, plan, "json", meta));
  assert.equal(json.plan.days.length, 5);
  assert.equal(json.pack, "vacation-planner");
  assert.match(sdk.artifactFilename("vacation-planner", "markdown", FIXED_NOW), /^vacation-planner-\d{8}-\d{6}\.md$/);
  assert.match(sdk.artifactFilename("vacation-planner", "json", FIXED_NOW), /\.json$/);
});

test("skill-pack API lists packs, executes with telemetry and validates bodies", async () => {
  const list = await collectionRoute.GET(new Request("http://localhost/api/skill-packs"));
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.ok(listBody.packs.some((p) => p.id === "vacation-planner"));
  assert.ok(listBody.categories.includes("travel"));

  const okRes = await collectionRoute.POST(jsonRequest("http://localhost/api/skill-packs", { packId: "vacation-planner", input: BASE }));
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.verification.badges.length, 4);
  assert.ok(okBody.verification.badges.every((b) => b.ok));

  const unknown = await collectionRoute.POST(jsonRequest("http://localhost/api/skill-packs", { packId: "nope", input: {} }));
  assert.equal(unknown.status, 404);
  const noPack = await collectionRoute.POST(jsonRequest("http://localhost/api/skill-packs", { input: {} }));
  assert.equal(noPack.status, 400);
  const badJson = await collectionRoute.POST(jsonRequest("http://localhost/api/skill-packs", "{"));
  assert.equal(badJson.status, 400);

  const invalid = await collectionRoute.POST(jsonRequest("http://localhost/api/skill-packs", { packId: "vacation-planner", input: { ...BASE, startDate: "2026-10-14", endDate: "2026-10-10" } }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).status, "invalid-input");
});

test("skill-pack item and export routes gate on verification", async () => {
  const item = await itemRoute.GET(new Request("http://localhost/api/skill-packs/vacation-planner"), ctx("vacation-planner"));
  assert.equal(item.status, 200);
  assert.equal((await item.json()).pack.id, "vacation-planner");
  const missing = await itemRoute.GET(new Request("http://localhost/api/skill-packs/nope"), ctx("nope"));
  assert.equal(missing.status, 404);

  const runRes = await itemRoute.POST(jsonRequest("http://localhost/api/skill-packs/vacation-planner", { input: BASE }), ctx("vacation-planner"));
  assert.equal(runRes.status, 200);
  assert.equal((await runRes.json()).ok, true);
  const blocked = await itemRoute.POST(jsonRequest("http://localhost/api/skill-packs/vacation-planner", { input: { ...BASE, budget: 1 } }), ctx("vacation-planner"));
  assert.equal(blocked.status, 422);

  const exported = await exportRoute.POST(jsonRequest("http://localhost/api/skill-packs/vacation-planner/export", { input: BASE, format: "markdown" }), ctx("vacation-planner"));
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-type"), /text\/markdown/);
  assert.equal(exported.headers.get("x-winkit-verified"), "true");
  assert.match(exported.headers.get("content-disposition"), /attachment; filename="vacation-planner-.*\.md"/);
  assert.match(await exported.text(), /^# Vacation plan/);

  const refused = await exportRoute.POST(jsonRequest("http://localhost/api/skill-packs/vacation-planner/export", { input: { ...BASE, budget: 1 } }), ctx("vacation-planner"));
  assert.equal(refused.status, 422);
  assert.equal(refused.headers.get("content-disposition"), null);
  assert.equal((await refused.json()).result.ok, false);

  const unknownExport = await exportRoute.POST(jsonRequest("http://localhost/api/skill-packs/nope/export", { input: BASE }), ctx("nope"));
  assert.equal(unknownExport.status, 404);
});
