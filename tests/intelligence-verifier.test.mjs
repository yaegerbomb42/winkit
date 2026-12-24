import test from "node:test";
import assert from "node:assert/strict";
import {
  VerifierSociety, evaluateArithmetic, schemaVerifier, arithmeticVerifier,
  citationVerifier, consistencyVerifier, juryVerifier, claimHash,
} from "../daemon/runs/intelligence/verifier-society.mjs";

const T0 = 1_700_000_000_000;
const society = (opts = {}) => new VerifierSociety({ now: () => T0, ...opts });
const stub = (id, verdict, confidence = 0.9, extra = {}) => ({
  id, kind: extra.kind ?? "stub",
  verify: extra.verify ?? (() => ({ verdict, confidence, reasons: [`${id} says ${verdict}`] })),
  ...extra.rest,
});

// ---- arithmetic evaluator ---------------------------------------------------

test("evaluateArithmetic handles precedence, parens, powers, unary minus", () => {
  assert.equal(evaluateArithmetic("2 + 3 * 4"), 14);
  assert.equal(evaluateArithmetic("(2 + 3) * 4"), 20);
  assert.equal(evaluateArithmetic("2 ^ 3 ^ 2"), 512); // right-assoc
  assert.equal(evaluateArithmetic("-3 + 5"), 2);
  assert.equal(evaluateArithmetic("-(3 + 1) * 2"), -8);
  assert.equal(evaluateArithmetic("10 % 3"), 1);
  assert.equal(evaluateArithmetic("7 / 2"), 3.5);
  assert.equal(evaluateArithmetic("1.5 * 2 + .5"), 3.5);
  assert.equal(evaluateArithmetic("--5"), 5);
});

test("evaluateArithmetic rejects malformed and unsafe input", () => {
  for (const bad of ["", "2 +", "(2 + 3", "2 3", "2 + * 3", "()", "x + 1",
    "process.exit()", "2; 3", "1..2", "2(3)"]) {
    assert.throws(() => evaluateArithmetic(bad), undefined, bad);
  }
  assert.throws(() => evaluateArithmetic("1 / 0"), RangeError);
  assert.throws(() => evaluateArithmetic("1 % 0"), RangeError);
});

// ---- built-in verifiers -------------------------------------------------------

test("schemaVerifier accepts valid payloads, rejects with reasons", () => {
  const v = schemaVerifier({ schema: {
    required: ["name", "user.email"],
    properties: {
      name: { type: "string", minLength: 2 },
      age: { type: "number", min: 0, max: 150 },
      role: { enum: ["admin", "user"] },
      "user.email": { type: "string", pattern: "@" },
    },
  }});
  assert.equal(v.verify({ data: { name: "Ada", age: 36, role: "admin", user: { email: "a@b.c" } } }).verdict, "accept");
  const bad = v.verify({ data: { name: "A", age: 999, role: "root", user: { email: "nope" } } });
  assert.equal(bad.verdict, "reject");
  assert.equal(bad.confidence, 1);
  assert.ok(bad.reasons.length >= 4);
  const missing = v.verify({ data: {} });
  assert.ok(missing.reasons.some((r) => r.includes("missing required")));
  assert.equal(v.verify({ data: "string" }).verdict, "reject");
});

test("schemaVerifier allowAdditional:false flags unexpected fields", () => {
  const v = schemaVerifier({ schema: { properties: { a: { type: "number" } }, allowAdditional: false } });
  assert.equal(v.verify({ data: { a: 1 } }).verdict, "accept");
  const r = v.verify({ data: { a: 1, b: 2 } });
  assert.equal(r.verdict, "reject");
  assert.ok(r.reasons[0].includes("unexpected field: b"));
});

test("arithmeticVerifier checks assertions and abstains without them", () => {
  const v = arithmeticVerifier();
  assert.equal(v.verify({ assertions: [{ expression: "12 * 9", expected: 108 }] }).verdict, "accept");
  assert.equal(v.verify({ assertions: [{ a: 12, op: "*", b: 9, expected: 100 }] }).verdict, "reject");
  assert.equal(v.verify({ expression: "0.1 + 0.2", expected: 0.3 }).verdict, "accept"); // tolerance
  assert.equal(v.verify({ text: "no numbers here" }).verdict, "abstain");
  const broken = v.verify({ assertions: [{ expression: "1/0", expected: 0 }] });
  assert.equal(broken.verdict, "reject");
  assert.ok(broken.reasons[0].includes("cannot evaluate"));
});

test("citationVerifier grounds quotes in source text", () => {
  const v = citationVerifier({ sources: {
    doc1: "The daemon listens on port 8080 by default.",
    doc2: { text: "Retries use exponential backoff." },
  }});
  assert.equal(v.verify({ citations: [{ sourceId: "doc1", quote: "listens on port 8080" }] }).verdict, "accept");
  const fabricated = v.verify({ citations: [{ sourceId: "doc1", quote: "listens on port 9090" }] });
  assert.equal(fabricated.verdict, "reject");
  assert.ok(fabricated.reasons[0].includes("quote not found"));
  assert.equal(v.verify({ citations: [{ sourceId: "nope", quote: "x" }] }).verdict, "reject");
  assert.equal(v.verify({ text: "uncited claim", minCitations: 1 }).verdict, "reject");
  assert.equal(v.verify({ text: "opinion" }).verdict, "abstain");
});

test("consistencyVerifier catches known-fact and self contradictions", () => {
  const v = consistencyVerifier({ knownFacts: [{ subject: "daemon", predicate: "port", value: "8080" }] });
  assert.equal(v.verify({ facts: [{ subject: "daemon", predicate: "port", value: "8080" }] }).verdict, "accept");
  const contra = v.verify({ facts: [{ subject: "daemon", predicate: "port", value: "9090" }] });
  assert.equal(contra.verdict, "reject");
  assert.ok(contra.reasons[0].includes("contradicts known fact"));
  const self = v.verify({ facts: [
    { subject: "x", predicate: "is", value: "a" },
    { subject: "x", predicate: "is", value: "b" },
  ]});
  assert.equal(self.verdict, "reject");
  assert.ok(self.reasons[0].includes("self-contradiction"));
  assert.equal(v.verify({ text: "no facts" }).verdict, "abstain");
});

test("juryVerifier weights judges and discounts same-family copies", async () => {
  const judge = (id, family, verdict, confidence = 1) => ({
    id, family, judge: () => ({ verdict, confidence, reasons: [] }),
  });
  const jury = juryVerifier({ judges: [
    judge("a1", "famA", "accept"), judge("a2", "famA", "accept"), judge("a3", "famA", "accept"),
    judge("b1", "famB", "reject"), judge("c1", "famC", "reject"),
  ]});
  const r = await jury.verify({ text: "claim" });
  // Undiscounted this is 3-2 accept; discounted famA weighs 1+0.71+0.58=2.29
  // vs 2.0 reject: still accept but with a much thinner margin.
  assert.equal(r.verdict, "accept");
  assert.ok(r.confidence < 0.2, `margin should be thin, got ${r.confidence}`);
  assert.equal(r.evidence.length, 5);
});

test("juryVerifier abstains below quorum and survives judge errors", async () => {
  const jury = juryVerifier({ quorum: 2, judges: [
    { id: "ok", family: "a", judge: () => ({ verdict: "accept", confidence: 0.9 }) },
    { id: "boom", family: "b", judge: () => { throw new Error("model down"); } },
  ]});
  const r = await jury.verify({ text: "claim" });
  assert.equal(r.verdict, "abstain");
  assert.ok(r.reasons[0].includes("quorum"));
});

// ---- society: voting ----------------------------------------------------------

test("unanimous society accepts with wide margin, ledger entry written", async () => {
  const s = society();
  s.register(stub("v1", "accept")).register(stub("v2", "accept"));
  const r = await s.verify({ text: "true claim" });
  assert.equal(r.decision, "accept");
  assert.equal(r.lean, "accept");
  assert.ok(r.margin > 0.9);
  assert.equal(r.escalation.level, 0);
  assert.equal(r.escalation.action, "auto");
  assert.equal(s.ledger.length, 1);
  assert.equal(r.claimHash, claimHash({ text: "true claim" }));
});

test("unanimous rejection rejects; abstentions do not dilute margin", async () => {
  const s = society();
  s.register(stub("v1", "reject")).register(stub("v2", "abstain", 0));
  const r = await s.verify({ text: "false claim" });
  assert.equal(r.decision, "reject");
  assert.ok(r.margin < -0.9);
});

test("split vote escalates instead of coin-flipping", async () => {
  const s = society();
  s.register(stub("v1", "accept")).register(stub("v2", "reject"));
  const r = await s.verify({ text: "contested" });
  assert.equal(r.decision, "escalate");
  assert.ok(Math.abs(r.margin) < 0.01);
  assert.ok(r.escalation.level >= 1);
});

test("no votes at all escalates to jury level", async () => {
  const s = society();
  s.register(stub("v1", "abstain", 0));
  const r = await s.verify({ text: "uncheckable" });
  assert.equal(r.decision, "escalate");
  assert.equal(r.lean, null);
  assert.equal(r.escalation.level, 2);
  assert.equal(r.escalation.action, "jury");
});

test("crashing verifier abstains, error counted, verdict still reached", async () => {
  const s = society();
  s.register({ id: "boom", kind: "stub", verify: () => { throw new Error("kaboom"); } });
  s.register(stub("ok", "accept"));
  const r = await s.verify({ text: "claim" });
  assert.equal(r.decision, "accept");
  const boomVote = r.votes.find((v) => v.verifierId === "boom");
  assert.equal(boomVote.verdict, "abstain");
  assert.ok(boomVote.reasons[0].includes("kaboom"));
  assert.equal(s.stats().verifiers.boom.errors, 1);
});

test("slow verifier times out into abstention", async () => {
  const s = society({ timeoutMs: 20 });
  s.register({ id: "slow", kind: "stub",
    verify: () => new Promise((resolve) => setTimeout(() => resolve({ verdict: "reject", confidence: 1 }), 200)) });
  s.register(stub("fast", "accept"));
  const r = await s.verify({ text: "claim" });
  assert.equal(r.decision, "accept");
  assert.ok(r.votes.find((v) => v.verifierId === "slow").reasons[0].includes("timed out"));
});

test("kinds filter and appliesTo gate eligibility", async () => {
  const s = society();
  s.register(arithmeticVerifier());
  s.register({ ...stub("never", "reject"), appliesTo: () => false });
  const r = await s.verify({ assertions: [{ expression: "2+2", expected: 4 }] }, {}, { kinds: ["arithmetic"] });
  assert.equal(r.votes.length, 1);
  assert.equal(r.decision, "accept");
});

test("duplicate registration and unknown weight lookups throw", () => {
  const s = society();
  s.register(stub("v1", "accept"));
  assert.throws(() => s.register(stub("v1", "accept")), TypeError);
  assert.throws(() => s.register({ id: "x" }), TypeError);
  assert.throws(() => s.weightOf("nope"), TypeError);
});

// ---- calibration ---------------------------------------------------------------

test("track record calibrates weight: right verifiers gain, wrong lose", async () => {
  const s = society();
  s.register(stub("good", "accept"));
  s.register(stub("bad", "reject"));
  const w0good = s.weightOf("good");
  for (let i = 0; i < 6; i++) {
    const r = await s.verify({ text: `claim ${i}` });
    s.recordOutcome(r.id, "accept");
  }
  assert.ok(s.weightOf("good") > w0good);
  assert.ok(s.weightOf("bad") < w0good);
  assert.ok(s.accuracyOf("good") > 0.8);
  assert.ok(s.accuracyOf("bad") < 0.3);
  // Calibrated society now decides despite the persistent dissenter.
  const r = await s.verify({ text: "another true claim" });
  assert.equal(r.decision, "accept");
});

test("weight is clamped and never inverts for worse-than-chance verifiers", async () => {
  const s = society();
  s.register(stub("always-wrong", "accept", 1));
  s.register(stub("anchor", "reject", 1));
  for (let i = 0; i < 30; i++) {
    const r = await s.verify({ text: `c${i}` });
    s.recordOutcome(r.id, "reject");
  }
  assert.ok(s.weightOf("always-wrong") >= 0.05);
  assert.ok(s.weightOf("always-wrong") < 0.2);
  assert.ok(s.weightOf("anchor") <= 3);
});

test("recordOutcome guards: unknown verdict, bad truth, double record", async () => {
  const s = society();
  s.register(stub("v1", "accept"));
  const r = await s.verify({ text: "claim" });
  assert.throws(() => s.recordOutcome("verdict-999", "accept"), TypeError);
  assert.throws(() => s.recordOutcome(r.id, "maybe"), TypeError);
  s.recordOutcome(r.id, "accept");
  assert.throws(() => s.recordOutcome(r.id, "accept"), TypeError);
});

test("false-accept accounting in stats", async () => {
  const s = society();
  s.register(stub("v1", "accept"));
  const r1 = await s.verify({ text: "actually false" });
  const outcome = s.recordOutcome(r1.id, "reject");
  assert.equal(outcome.falseAccept, true);
  const r2 = await s.verify({ text: "actually true" });
  s.recordOutcome(r2.id, "accept");
  await s.verify({ text: "truth unknown" });
  const stats = s.stats();
  assert.equal(stats.verdicts, 3);
  assert.equal(stats.accepted, 3);
  assert.equal(stats.falseAccepts, 1);
  assert.equal(stats.falseAcceptRate, 0.5);
  assert.equal(stats.withTruth, 2);
  assert.ok(stats.verifiers.v1.brier > 0);
  assert.equal(stats.verifiers.v1.votes, 2);
  assert.equal(stats.verifiers.v1.correct, 1);
});

// ---- challenge rounds & escalation ----------------------------------------------

test("challenge round lets a verifier flip after seeing other reasons", async () => {
  const s = society();
  let calls = 0;
  s.register({
    id: "persuadable", kind: "stub", acceptsChallenge: true,
    verify: (claim, ctx) => {
      calls++;
      if (ctx.challenge) {
        // Sees the schema verifier's hard rejection and flips.
        return { verdict: "reject", confidence: 0.9, reasons: ["convinced by schema evidence"] };
      }
      return { verdict: "accept", confidence: 0.6, reasons: ["looks fine"] };
    },
  });
  s.register(stub("hard", "reject", 1));
  const r = await s.verify({ text: "borderline" });
  assert.ok(calls >= 2);
  assert.equal(r.rounds.length, 2);
  assert.equal(r.rounds[1].flips, 1);
  assert.equal(r.decision, "reject");
});

test("adversarial challenger attacks the leading verdict via challenge()", async () => {
  const s = society();
  s.register(stub("fan", "accept", 0.55));
  s.register({
    id: "devil", kind: "adversarial",
    verify: () => ({ verdict: "abstain", confidence: 0, reasons: ["waiting to attack"] }),
    challenge: (claim, ctx) => ({
      verdict: ctx.challenge.leader === "accept" ? "reject" : "accept",
      confidence: 0.95, reasons: ["found a counterexample"],
    }),
  }, { adversarial: true });
  const r = await s.verify({ text: "thin-margin claim" });
  assert.equal(r.rounds.length, 2);
  const devil = r.votes.find((v) => v.verifierId === "devil");
  assert.equal(devil.phase, "challenge");
  assert.equal(devil.verdict, "reject");
  assert.equal(r.decision, "escalate"); // now genuinely contested
});

test("challenge rounds stop when nobody flips", async () => {
  const s = society({ maxChallengeRounds: 5 });
  s.register({ ...stub("a", "accept", 0.6), acceptsChallenge: true });
  s.register({ ...stub("b", "reject", 0.6), acceptsChallenge: true });
  const r = await s.verify({ text: "stalemate" });
  assert.equal(r.rounds.length, 2); // initial + one fruitless challenge
  assert.equal(r.rounds[1].flips, 0);
  assert.equal(r.decision, "escalate");
});

test("wide margin skips challenge rounds entirely", async () => {
  const s = society();
  let challenged = false;
  s.register({ id: "a", kind: "stub", acceptsChallenge: true,
    verify: (claim, ctx) => { if (ctx.challenge) challenged = true;
      return { verdict: "accept", confidence: 1, reasons: [] }; } });
  const r = await s.verify({ text: "obvious" });
  assert.equal(challenged, false);
  assert.equal(r.rounds.length, 1);
});

test("high stakes demand a wider margin; critical always escalates to human", async () => {
  const s = society();
  s.register(stub("a", "accept", 0.8));
  s.register(stub("b", "reject", 0.35));
  // margin = (0.8-0.35)/(0.8+0.35) ~= 0.39: fine for low, thin for high.
  const low = await s.verify({ text: "x", stakes: "low" });
  assert.equal(low.decision, "accept");
  const high = await s.verify({ text: "x", stakes: "high" });
  assert.equal(high.decision, "escalate");
  assert.equal(high.lean, "accept");
  const s2 = society();
  s2.register(stub("a", "accept", 1));
  const critical = await s2.verify({ text: "delete prod", stakes: "critical" });
  assert.equal(critical.decision, "escalate");
  assert.equal(critical.escalation.level, 3);
  assert.equal(critical.escalation.action, "human");
  assert.equal(critical.lean, "accept");
});

test("escalation reaches jury level when jury has not voted, human after it has", async () => {
  const split = (s) => {
    s.register({ ...stub("a", "accept", 0.6), acceptsChallenge: true });
    s.register({ ...stub("b", "reject", 0.6), acceptsChallenge: true });
  };
  const s1 = society(); split(s1);
  const r1 = await s1.verify({ text: "contested" });
  assert.equal(r1.escalation.level, 2); // jury next
  const s2 = society(); split(s2);
  s2.register(juryVerifier({ judges: [
    { id: "j1", family: "x", judge: () => ({ verdict: "accept", confidence: 0.5 }) },
    { id: "j2", family: "y", judge: () => ({ verdict: "reject", confidence: 0.5 }) },
  ]}));
  const r2 = await s2.verify({ text: "contested" });
  assert.equal(r2.decision, "escalate");
  assert.equal(r2.escalation.level, 3); // jury already weighed in -> human
});

// ---- heterogeneous integration & snapshot ---------------------------------------

test("heterogeneous society catches what each verifier alone would miss", async () => {
  const s = society();
  s.register(schemaVerifier({ schema: { required: ["total"], properties: { total: { type: "number" } } } }));
  s.register(arithmeticVerifier());
  s.register(citationVerifier({ sources: { report: "Revenue grew 12 percent." } }));
  s.register(consistencyVerifier({ knownFacts: [{ subject: "revenue", predicate: "growth", value: "12%" }] }));

  const good = await s.verify({
    data: { total: 108 },
    assertions: [{ expression: "12 * 9", expected: 108 }],
    citations: [{ sourceId: "report", quote: "Revenue grew 12 percent" }],
    facts: [{ subject: "revenue", predicate: "growth", value: "12%" }],
  });
  assert.equal(good.decision, "accept");

  const badMath = await s.verify({
    data: { total: 100 },
    assertions: [{ expression: "12 * 9", expected: 100 }],
    citations: [{ sourceId: "report", quote: "Revenue grew 12 percent" }],
    facts: [{ subject: "revenue", predicate: "growth", value: "12%" }],
  });
  // Arithmetic hard-rejects: three soft accepts cannot outvote a wrong sum.
  assert.equal(badMath.decision, "reject");
  assert.equal(badMath.veto.verifierId, "arithmetic");
  assert.ok(badMath.votes.find((v) => v.verifierId === "arithmetic").verdict === "reject");
});

test("snapshot/restore preserves ledger, records and seq", async () => {
  const s = society();
  s.register(stub("v1", "accept"));
  const r = await s.verify({ text: "claim" });
  s.recordOutcome(r.id, "reject");
  const snap = JSON.parse(JSON.stringify(s.snapshot()));

  const s2 = society();
  s2.register(stub("v1", "accept"));
  s2.restore(snap);
  assert.equal(s2.ledger.length, 1);
  assert.equal(s2.stats().falseAccepts, 1);
  assert.equal(s2.weightOf("v1"), s.weightOf("v1"));
  const next = await s2.verify({ text: "next claim" });
  assert.equal(next.id, "verdict-2"); // seq continues, no id collision
  assert.throws(() => s2.restore({ version: 99, records: {}, ledger: [] }), TypeError);
});

test("claimHash is key-order independent", () => {
  assert.equal(claimHash({ a: 1, b: { c: 2, d: 3 } }), claimHash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(claimHash({ a: 1 }), claimHash({ a: 2 }));
});
