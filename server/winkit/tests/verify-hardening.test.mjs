// Step 69 verify-pass hardening: a malformed or adversarial vote must
// never manufacture an accept, a deterministic fact-reject must not be
// outvoted by a deterministic accept on a different check, and garbled
// stakes must fail closed (UNCERTAIN/escalate), never silently downgrade.
import test from "node:test";
import assert from "node:assert/strict";
import {
  VerifierSociety, schemaVerifier, citationVerifier, consistencyVerifier,
  juryVerifier,
} from "../daemon/runs/intelligence/verifier-society.mjs";
import { applyHierarchy, tierOf } from "../daemon/runs/intelligence/verifiers/index.mjs";

const T0 = 1_700_000_000_000;
const society = (opts = {}) => new VerifierSociety({ now: () => T0, ...opts });
const stub = (id, kind, verdict, confidence, extra = {}) => ({
  id, kind, verify: () => ({ verdict, confidence, reasons: ["r"], ...extra }),
});

// ---- deterministic reject dominance ----------------------------------------

test("deterministic citation reject is not outvoted by schema accept", async () => {
  const s = society();
  s.register(schemaVerifier({ schema: { required: ["name"] } }));
  s.register(citationVerifier({ sources: { s1: "alpha beta" } }));
  const r = await s.verify({
    data: { name: "x" },
    citations: [
      { sourceId: "s1", quote: "alpha" },
      { sourceId: "s1", quote: "fabricated quote" },
    ],
    minCitations: 2,
  });
  assert.equal(r.decision, "reject");
  assert.equal(r.hierarchy.tier, "deterministic");
});

test("deterministic consistency reject is not outvoted by schema accept", async () => {
  const s = society();
  s.register(schemaVerifier({ schema: { required: ["name"] } }));
  s.register(consistencyVerifier({
    knownFacts: [{ subject: "sky", predicate: "color", value: "blue" }],
  }));
  const r = await s.verify({
    data: { name: "x" },
    facts: [{ subject: "sky", predicate: "color", value: "green" }],
  });
  assert.equal(r.decision, "reject");
});

test("applyHierarchy: deterministic reject dominates, unknown tier ignored", () => {
  const h = applyHierarchy([
    { tier: "deterministic", verdict: "accept", confidence: 1, weight: 3 },
    { tier: "deterministic", verdict: "reject", confidence: 0.5, weight: 1 },
  ]);
  assert.equal(h.decision, "reject");
  // A made-up tier name must not decide anything.
  assert.equal(applyHierarchy([
    { tier: "god-mode", verdict: "accept", confidence: 1, weight: 3 },
  ]).applied, false);
  // Negative / NaN confidence or weight cannot flip a lean.
  const h2 = applyHierarchy([
    { tier: "tool", verdict: "accept", confidence: -5, weight: 1 },
    { tier: "tool", verdict: "reject", confidence: 0.5, weight: 1 },
  ]);
  assert.equal(h2.decision, "reject");
});

test("tierOf normalizes case and whitespace (no self-report bypass)", async () => {
  assert.equal(tierOf(" Self-Report "), "self-report");
  assert.equal(tierOf("MODEL"), "independent-model");
  const s = society();
  s.register(stub("self", " Self-Report ", "accept", 1));
  const r = await s.verify({ text: "trust me" });
  assert.equal(r.decision, "escalate");
});

// ---- malformed votes ---------------------------------------------------------

test("non-finite / non-numeric confidence abstains, never accepts at 0.5", async () => {
  for (const confidence of [NaN, Infinity, "high", null, undefined]) {
    const s = society();
    s.register(stub("m", "model", "accept", confidence));
    const r = await s.verify({ text: "x" });
    assert.notEqual(r.decision, "accept", `confidence=${String(confidence)}`);
    assert.equal(r.votes[0].verdict, "abstain");
  }
});

test("jury ballots with malformed confidence do not meet quorum", async () => {
  const s = society();
  s.register(juryVerifier({ judges: [
    { id: "j1", family: "a", judge: () => ({ verdict: "accept", confidence: NaN }) },
    { id: "j2", family: "b", judge: () => ({ verdict: "accept", confidence: "yes" }) },
  ] }));
  const r = await s.verify({ text: "x" });
  assert.notEqual(r.decision, "accept");
});

test("uncloneable / circular / oversized reasons+evidence cannot crash or bloat", async () => {
  const s = society();
  const circular = { note: "x" };
  circular.self = circular;
  s.register(stub("m", "model", "accept", 0.9, {
    reasons: "y".repeat(1_000_000),
    evidence: [() => 1, circular, "z".repeat(1_000_000), 10n],
  }));
  const r = await s.verify({ text: "x" });
  assert.ok(JSON.stringify(r).length < 100_000, "ledger entry is bounded");
  assert.ok(Array.isArray(r.votes[0].reasons));
  assert.ok(Array.isArray(r.votes[0].evidence));
  // Snapshot must stay JSON-serializable for persistence.
  assert.ok(JSON.stringify(s.snapshot()).length < 100_000);
});

test("appliesTo throwing abstains visibly instead of crashing verify", async () => {
  const s = society();
  s.register({
    id: "broken", kind: "model",
    appliesTo: () => { throw new Error("boom"); },
    verify: () => ({ verdict: "accept", confidence: 1 }),
  });
  const r = await s.verify({ text: "x" });
  assert.notEqual(r.decision, "accept");
  assert.equal(r.votes[0].verdict, "abstain");
  assert.match(r.votes[0].reasons.join(" "), /boom/);
});

test("appliesTo throwing a falsy/non-Error value still abstains (no fail-open)", async () => {
  for (const thrown of [null, undefined, "boom-str", 42]) {
    const s = society();
    s.register({
      id: "broken", kind: "model",
      appliesTo: () => { throw thrown; },
      verify: () => ({ verdict: "accept", confidence: 1 }),
    });
    const r = await s.verify({ text: "x" });
    assert.notEqual(r.decision, "accept", `thrown=${String(thrown)}`);
    assert.equal(r.votes[0].verdict, "abstain", `thrown=${String(thrown)}`);
  }
});

// ---- stakes fail closed ------------------------------------------------------

test("garbled stakes fail closed to human, never downgrade to low", async () => {
  for (const stakes of ["CRITICAL", " critical ", "critcal", NaN, Infinity, 2.5]) {
    const s = society();
    s.register(stub("m", "model", "accept", 0.99));
    const r = await s.verify({ text: "x", stakes });
    assert.equal(r.decision, "escalate", `stakes=${String(stakes)}`);
    assert.equal(r.escalation.level, 3, `stakes=${String(stakes)}`);
  }
  // Known stakes keep working.
  const s = society();
  s.register(stub("m", "model", "accept", 0.99));
  assert.equal((await s.verify({ text: "x", stakes: "low" })).decision, "accept");
  assert.equal((await s.verify({ text: "x" })).decision, "accept");
});
