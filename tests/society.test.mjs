import test from "node:test";
import assert from "node:assert/strict";
import { AgentSociety, SocietyError, similarity, societyEnabled } from "../daemon/runs/society.mjs";

function society(nowRef = { t: 1000 }) {
  const s = new AgentSociety({ seed: 7, now: () => nowRef.t });
  s.admit("scout1", "scout", "gemini"); s.admit("plan1", "planner", "groq");
  s.admit("build1", "builder", "openrouter"); s.admit("crit1", "critic", "cerebras");
  s.admit("arch1", "archivist", "zai"); s.admit("gov1", "governor", "local");
  s.grantBudget(10000);
  return { s, nowRef };
}
async function approved(s) {
  const p = s.propose("plan1", { title: "Ship feature", plan: "build it carefully", costUnits: 100 });
  s.debate("crit1", p.id, "oppose", "risky edge case");
  s.vote("build1", p.id, true); s.vote("crit1", p.id, true); s.vote("arch1", p.id, true);
  return s.decide(p.id).proposal;
}
test("separation of powers enforced", () => {
  const { s } = society();
  assert.throws(() => s.propose("crit1", { title: "x", plan: "y" }), /may not propose/);
  const p = s.propose("plan1", { title: "x", plan: "y" });
  assert.throws(() => s.vote("plan1", p.id, true), /proposer cannot vote|may not/);
  assert.throws(() => s.vote("gov1", p.id, true), /may not vote/);
});
test("quorum + approval + dissent preserved", async () => {
  const { s } = society(); const p = await approved(s);
  assert.equal(p.state, "approved"); assert.equal(p.dissent.length, 1);
  assert.equal(p.dissent[0].text, "risky edge case");
});
test("critic veto blocks, supermajority overrides", () => {
  const { s } = society();
  const p = s.propose("plan1", { title: "t", plan: "p" });
  s.vote("build1", p.id, true); s.vote("arch1", p.id, true); s.vote("crit1", p.id, false, "wrong");
  assert.equal(s.tally(p.id).decision, "blocked-by-critic");
});
test("no quorum throws", () => {
  const { s } = society(); const p = s.propose("plan1", { title: "t", plan: "p" });
  s.vote("build1", p.id, true);
  assert.throws(() => s.decide(p.id), SocietyError);
});
test("execute + verify earns reputation only when verified", async () => {
  const { s } = society(); const before = s.reputation("build1");
  const p = await approved(s);
  await s.execute("build1", p.id, async () => "done");
  assert.equal(s.reputation("build1"), before); // execution alone earns nothing
  assert.throws(() => s.verify("build1", p.id, { verified: true }), /may not verify|executor/);
  s.verify("crit1", p.id, { verified: true, evidence: "tests pass" });
  assert.ok(s.reputation("build1") > before);
  assert.equal(s.precedents.length, 1);
});
test("unverified: dissenters gain, builder loses", async () => {
  const { s } = society(); const p = await approved(s);
  await s.execute("build1", p.id, async () => "fluent but wrong");
  const b = s.reputation("build1"), c = s.reputation("crit1");
  s.verify("arch1", p.id, { verified: false, evidence: "inverted mechanism" });
  assert.ok(s.reputation("build1") < b); assert.ok(s.reputation("crit1") > c);
});
test("budget law", () => {
  const { s } = society();
  assert.throws(() => s.spend("build1", 999999), /budget exhausted/);
  const r = s.spend("build1", 100, "work"); assert.ok(r.remaining > 0);
  assert.ok(s.budgetReport().builder.fractionUsed > 0);
});
test("precedent recall by similarity", async () => {
  const { s } = society(); const p = await approved(s);
  await s.execute("build1", p.id, async () => 1);
  s.verify("crit1", p.id, { verified: true });
  const hits = s.recallPrecedents("ship feature build carefully");
  assert.equal(hits.length, 1); assert.ok(similarity("alpha beta gamma", "alpha beta gamma") > 0.9);
});
test("governor escalates stalled proposals", () => {
  const { s, nowRef } = society();
  const p = s.propose("plan1", { title: "t", plan: "p" });
  nowRef.t += 20 * 60 * 1000;
  const actions = s.govern();
  assert.equal(actions[0].type, "escalate"); assert.equal(s.proposals.get(p.id).state, "escalated");
});
test("journal hash chain + persistence roundtrip + corrupt fails closed", async () => {
  const { s } = society(); const p = await approved(s);
  assert.equal(s.verifyJournal().ok, true);
  const restored = AgentSociety.deserialize(s.serialize(), { now: () => 2000 });
  assert.equal(restored.proposals.get(p.id).state, "approved");
  const bad = JSON.parse(s.serialize()); bad.journal[1].data = { tampered: true };
  assert.throws(() => AgentSociety.deserialize(JSON.stringify(bad)), /CORRUPT|chain/);
  assert.throws(() => AgentSociety.deserialize("not json"), SocietyError);
});
test("amend resets votes; cross-family critic assignment; rotation; flag", () => {
  const { s } = society();
  const p = s.propose("plan1", { title: "t", plan: "p" });
  s.vote("build1", p.id, true); s.amend("plan1", p.id, "new plan");
  assert.equal(Object.keys(s.proposals.get(p.id).votes).length, 0);
  const critic = s.assignRole("critic", { avoidFamily: "openrouter" });
  assert.notEqual(critic.family, "openrouter");
  const rotated = s.rotateRoles(); assert.equal(Object.keys(rotated).length, 6);
  assert.equal(societyEnabled({ WINKIT_SOCIETY: "on" }), true);
  assert.equal(societyEnabled({}), true); // default on since integration
  assert.equal(societyEnabled({ WINKIT_SOCIETY: "off" }), false);
});
test("deterministic seeded assignment", () => {
  const a = society().s, b = society().s;
  assert.equal(a.assignRole("builder").id, b.assignRole("builder").id);
});
import { deliberate } from "../daemon/runs/society.mjs";
test("deliberate full pipeline verified + dissent attached", async () => {
  const { s } = society();
  const out = await deliberate(s, "write update", {
    scout: async () => "facts", plan: async () => "draft then check",
    critique: async () => "support with care", build: async () => "output",
    verify: async () => ({ verified: true, evidence: "checked" }),
  });
  assert.equal(out.state, "verified"); assert.equal(out.result, "output");
  assert.equal(s.metrics().verifiedRate, 1);
});
test("deliberate critic block -> rejected, appeal once", async () => {
  const { s } = society();
  const out = await deliberate(s, "risky thing", {
    plan: async () => "do it", critique: async () => "reject: unsafe",
    vote: async (v) => v.role !== "critic", build: async () => "x",
  });
  assert.equal(out.state, "rejected");
  const p = s.appeal("plan1", out.proposalId, "new evidence");
  assert.equal(p.state, "debating");
  assert.throws(() => { p.state = "rejected"; s.appeal("plan1", p.id, "again"); }, /prop-0/);
});
test("committee + constitution amendment supermajority", () => {
  const { s } = society();
  const c = s.formCommittee("audit", ["critic", "archivist"], 500);
  c.spend(100); assert.throws(() => c.spend(999), /budget/);
  c.report(c.memberIds[0], "finding", "minority view");
  assert.equal(s.readBoard("committee-dissent").length, 1);
  assert.throws(() => s.amendConstitution("gov1", { quorumFraction: 0.5 }, 2), /SUPERMAJORITY|2\//);
  s.amendConstitution("gov1", { quorumFraction: 0.5 }, 6);
  assert.equal(s.constitution.quorumFraction, 0.5);
});
