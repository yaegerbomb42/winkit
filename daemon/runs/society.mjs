// Winkit Agent Society — a constitution-governed society of role agents.
//
// Why this exists: every other agent system is one mind in a loop, or a
// swarm with no law. Winkit runs for deadlines (10m-24h), so its failure
// mode is not one bad answer, it is drift: hours of locally-reasonable
// steps nobody challenged. The society fixes drift structurally:
//   * Separation of powers: scout/planner/builder/critic/archivist/governor.
//     The builder cannot approve its own work; the critic cannot build;
//     the governor cannot propose. Approval requires a quorum across roles.
//   * Dissent is preserved, not averaged away: minority reports ride with
//     every decision and are re-read when outcomes verify.
//   * Reputation is earned only from VERIFIED outcomes, per role, with
//     decay — fluent-but-wrong work earns nothing.
//   * Precedent memory: past decisions (with dissent + verified outcome)
//     are retrieved by similarity before new votes.
//   * Budgets are law: each role gets a share of deadline/quota; the
//     governor enforces it and escalates to UNCERTAIN rather than letting
//     the society spend past its mandate.
// Deterministic seeded mode for tests/replay. No network, no secrets.
import { createHash } from "node:crypto";

export const SOCIETY_VERSION = 1;
export const ROLES = ["scout", "planner", "builder", "critic", "archivist", "governor"];
// Separation of powers: which roles may do what. Enforced, not advisory.
export const POWERS = {
  propose: ["scout", "planner", "builder"],
  debate: ROLES,
  vote: ["planner", "builder", "critic", "archivist"],
  execute: ["builder"],
  verify: ["critic", "archivist"],
  govern: ["governor"],
  archive: ["archivist"],
};
export const DEFAULT_CONSTITUTION = Object.freeze({
  quorumFraction: 0.6,          // of eligible voters, must vote
  approvalFraction: 0.6,        // of votes cast, must approve
  criticVeto: true,             // a critic reject blocks unless overridden
  overrideFraction: 0.85,       // supermajority to override critic veto
  minVoters: 3,
  reputationDecayPerDay: 0.02,
  reputationPrior: 0.5,
  budgetShares: { scout: 0.12, planner: 0.18, builder: 0.42, critic: 0.16, archivist: 0.07, governor: 0.05 },
  maxOpenProposals: 12,
  precedentLimit: 5,
  escalationStallMs: 15 * 60 * 1000,
});

const sha = (s) => createHash("sha256").update(s).digest("hex");
export function canonical(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  return `{${Object.keys(v).sort((a,b)=>a.localeCompare(b)).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
}
// Deterministic PRNG (mulberry32) so societies replay exactly.
export function seededRng(seed = 42) {
  let a = Math.trunc(seed) >>> 0;
  return () => { a = Math.trunc(a); a = Math.trunc(a + 0x6d2b79f5); let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const words = (s) => new Set(String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
export function similarity(a, b) {
  const A = words(a), B = words(b); if (!A.size || !B.size) return 0;
  let hit = 0; for (const w of A) if (B.has(w)) hit++;
  return hit / Math.sqrt(A.size * B.size);
}

export class SocietyError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

export class AgentSociety {
  constructor({ constitution = {}, seed = 42, now = () => Date.now(), id = "society" } = {}) {
    this.id = id; this.now = now; this.rng = seededRng(seed); this.seed = seed;
    this.constitution = { ...DEFAULT_CONSTITUTION, ...constitution,
      budgetShares: { ...DEFAULT_CONSTITUTION.budgetShares, ...(constitution.budgetShares || {}) } };
    this.members = new Map();       // memberId -> {id, role, family, reputation:{role:{alpha,beta}}, load, joinedAt}
    this.blackboard = [];           // typed entries with provenance
    this.proposals = new Map();     // proposalId -> proposal
    this.precedents = [];           // decided proposals w/ outcome
    this.journal = [];              // hash-chained events
    this.budgets = {};              // role -> {granted, spent}
    this.seq = 0;
    this._journal("society.founded", { constitution: this.constitution });
  }
  // ---- journal (hash chain, tamper-evident) ----
  _journal(type, data) {
    const prev = this.journal.length ? this.journal[this.journal.length - 1].hash : "genesis";
    const entry = { seq: this.seq++, at: this.now(), type, data, prev };
    entry.hash = sha(prev + canonical({ seq: entry.seq, at: entry.at, type, data }));
    this.journal.push(entry); return entry;
  }
  verifyJournal() {
    let prev = "genesis";
    for (const e of this.journal) {
      if (e.prev !== prev) return { ok: false, at: e.seq, reason: "prev-mismatch" };
      if (e.hash !== sha(prev + canonical({ seq: e.seq, at: e.at, type: e.type, data: e.data })))
        return { ok: false, at: e.seq, reason: "hash-mismatch" };
      prev = e.hash;
    }
    return { ok: true, entries: this.journal.length };
  }
  // ---- membership & roles ----
  admit(memberId, role, family = "unknown") {
    if (!ROLES.includes(role)) throw new SocietyError("BAD_ROLE", `unknown role ${role}`);
    if (this.members.has(memberId)) throw new SocietyError("DUPLICATE", memberId);
    const m = { id: memberId, role, family, load: 0, joinedAt: this.now(),
      reputation: Object.fromEntries(ROLES.map((r) => [r, { alpha: 2, beta: 2 }])) };
    this.members.set(memberId, m);
    this._journal("member.admitted", { memberId, role, family });
    return m;
  }
  reputation(memberId, role) {
    const m = this._member(memberId); const r = m.reputation[role || m.role];
    return r.alpha / (r.alpha + r.beta);
  }
  _member(id) { const m = this.members.get(id); if (!m) throw new SocietyError("NO_MEMBER", id); return m; }
  _require(memberId, power) {
    const m = this._member(memberId);
    if (!POWERS[power].includes(m.role))
      throw new SocietyError("SEPARATION_OF_POWERS", `${m.role} may not ${power}`);
    return m;
  }
  // Assign a role to the best member: reputation in-role, load, and for
  // critic, family diversity vs the builder (cross-family review).
  assignRole(role, { exclude = [], avoidFamily = null } = {}) {
    const cands = [...this.members.values()].filter((m) => !exclude.includes(m.id));
    if (!cands.length) return null;
    const scored = cands.map((m) => {
      let score = this.reputation(m.id, role) * 2 - m.load * 0.25 + (m.role === role ? 0.3 : 0);
      if (role === "critic" && avoidFamily && m.family === avoidFamily) score -= 1.5;
      score += this.rng() * 0.01; // deterministic tie-break jitter
      return { m, score };
    }).sort((a, b) => b.score - a.score);
    const chosen = scored[0].m;
    this._journal("role.assigned", { role, memberId: chosen.id, score: +scored[0].score.toFixed(4) });
    return chosen;
  }
  rotateRoles() {
    // Rotate assignments by reputation so no member owns a role forever.
    const byRole = {};
    for (const role of ROLES) { const m = this.assignRole(role, { exclude: Object.values(byRole) }); if (m) byRole[role] = m.id; }
    for (const [role, id] of Object.entries(byRole)) this.members.get(id).role = role;
    this._journal("roles.rotated", { byRole });
    return byRole;
  }
  // ---- budgets (deadline/quota law) ----
  grantBudget(totalUnits) {
    for (const role of ROLES)
      this.budgets[role] = { granted: Math.floor(totalUnits * this.constitution.budgetShares[role]), spent: 0 };
    this._journal("budget.granted", { totalUnits, budgets: this.budgets });
    return this.budgets;
  }
  spend(memberId, units, why = "") {
    const m = this._member(memberId); const b = this.budgets[m.role];
    if (!b) throw new SocietyError("NO_BUDGET", "grantBudget first");
    if (b.spent + units > b.granted) {
      this._journal("budget.denied", { memberId, role: m.role, units, why });
      throw new SocietyError("BUDGET_EXCEEDED", `${m.role} budget exhausted`);
    }
    b.spent += units; m.load += units;
    this._journal("budget.spent", { memberId, role: m.role, units, why });
    return { remaining: b.granted - b.spent };
  }
  budgetReport() {
    return Object.fromEntries(Object.entries(this.budgets).map(([r, b]) =>
      [r, { ...b, remaining: b.granted - b.spent, fractionUsed: b.granted ? +(b.spent / b.granted).toFixed(3) : 0 }]));
  }
  // ---- blackboard ----
  post(memberId, kind, text, refs = []) {
    const m = this._member(memberId);
    const entry = { id: `bb-${this.blackboard.length}`, at: this.now(), author: memberId, role: m.role, kind, text, refs };
    this.blackboard.push(entry);
    this._journal("blackboard.post", { id: entry.id, kind, author: memberId });
    return entry;
  }
  readBoard(kind = null) { return kind ? this.blackboard.filter((e) => e.kind === kind) : [...this.blackboard]; }
  // ---- proposals: propose -> debate -> vote -> execute -> verify ----
  propose(memberId, { title, plan, costUnits = 0, risk = "normal" } = {}) {
    const m = this._require(memberId, "propose");
    const open = [...this.proposals.values()].filter((p) => ["open", "debating", "voting"].includes(p.state));
    if (open.length >= this.constitution.maxOpenProposals)
      throw new SocietyError("TOO_MANY_OPEN", "society is overloaded; decide something first");
    if (!title || !plan) throw new SocietyError("BAD_PROPOSAL", "title and plan required");
    const precedents = this.recallPrecedents(`${title} ${plan}`);
    const p = { id: `prop-${this.proposals.size}`, title, plan, costUnits, risk,
      proposer: memberId, proposerRole: m.role, proposerFamily: m.family,
      state: "open", createdAt: this.now(), debate: [], votes: {}, dissent: [],
      precedents: precedents.map((x) => x.id), outcome: null };
    this.proposals.set(p.id, p);
    this._journal("proposal.created", { id: p.id, title, proposer: memberId, precedents: p.precedents });
    return p;
  }
  debate(memberId, proposalId, stance, text) {
    const m = this._require(memberId, "debate"); const p = this._proposal(proposalId);
    if (!["open", "debating"].includes(p.state)) throw new SocietyError("BAD_STATE", p.state);
    if (!["support", "oppose", "amend"].includes(stance)) throw new SocietyError("BAD_STANCE", stance);
    p.state = "debating";
    const entry = { memberId, role: m.role, stance, text, at: this.now() };
    p.debate.push(entry);
    if (stance === "oppose") p.dissent.push({ memberId, role: m.role, text, at: entry.at });
    this._journal("proposal.debate", { id: p.id, memberId, stance });
    return entry;
  }
  amend(memberId, proposalId, newPlan) {
    this._require(memberId, "debate"); const p = this._proposal(proposalId);
    if (!["open", "debating", "voting"].includes(p.state)) throw new SocietyError("BAD_STATE", p.state);
    p.plan = newPlan; p.state = "debating"; p.votes = {}; // amendment resets votes: no bait-and-switch
    this._journal("proposal.amended", { id: p.id, memberId });
    return p;
  }
  _proposal(id) { const p = this.proposals.get(id); if (!p) throw new SocietyError("NO_PROPOSAL", id); return p; }
  eligibleVoters(p) {
    // Proposer cannot vote on own proposal (separation of powers).
    return [...this.members.values()].filter((m) => POWERS.vote.includes(m.role) && m.id !== p.proposer);
  }
  vote(memberId, proposalId, approve, reason = "") {
    const m = this._require(memberId, "vote"); const p = this._proposal(proposalId);
    if (memberId === p.proposer) throw new SocietyError("SEPARATION_OF_POWERS", "proposer cannot vote");
    if (!["open", "debating", "voting"].includes(p.state)) throw new SocietyError("BAD_STATE", p.state);
    p.state = "voting";
    // Vote weight = reputation in voter's role, bounded so no tyrant.
    const weight = 0.5 + this.reputation(memberId, m.role);
    p.votes[memberId] = { approve: !!approve, reason, role: m.role, family: m.family, weight: +weight.toFixed(4), at: this.now() };
    if (!approve && reason) p.dissent.push({ memberId, role: m.role, text: reason, at: this.now() });
    this._journal("proposal.vote", { id: p.id, memberId, approve: !!approve });
    return this.tally(proposalId);
  }
  tally(proposalId) {
    const p = this._proposal(proposalId); const eligible = this.eligibleVoters(p);
    const votes = Object.values(p.votes);
    const cast = votes.length;
    const approveW = votes.filter((v) => v.approve).reduce((s, v) => s + v.weight, 0);
    const totalW = votes.reduce((s, v) => s + v.weight, 0);
    const quorumNeeded = Math.max(this.constitution.minVoters,
      Math.ceil(eligible.length * this.constitution.quorumFraction));
    const criticReject = votes.some((v) => v.role === "critic" && !v.approve);
    const approval = totalW ? approveW / totalW : 0;
    let decision = "pending";
    if (cast >= quorumNeeded) {
      if (criticReject && this.constitution.criticVeto && approval < this.constitution.overrideFraction)
        decision = "blocked-by-critic";
      else decision = approval >= this.constitution.approvalFraction ? "approved" : "rejected";
    }
    return { cast, eligible: eligible.length, quorumNeeded, approval: +approval.toFixed(4),
      criticReject, decision };
  }
  decide(proposalId) {
    const p = this._proposal(proposalId); const t = this.tally(proposalId);
    if (t.decision === "pending") throw new SocietyError("NO_QUORUM", `${t.cast}/${t.quorumNeeded} votes`);
    p.state = t.decision === "approved" ? "approved" : "rejected";
    p.decidedAt = this.now(); p.tally = t;
    this._journal("proposal.decided", { id: p.id, decision: t.decision, tally: t, dissent: p.dissent.length });
    return { proposal: p, tally: t };
  }
  // Execute an approved proposal via a caller-supplied effect function.
  // The society never fabricates execution: effect result is recorded,
  // and only a later verify() can mark it verified.
  async execute(memberId, proposalId, effectFn) {
    this._require(memberId, "execute"); const p = this._proposal(proposalId);
    if (p.state !== "approved") throw new SocietyError("BAD_STATE", `cannot execute ${p.state}`);
    if (p.costUnits) this.spend(memberId, p.costUnits, `execute ${p.id}`);
    p.state = "executing"; p.executor = memberId;
    try {
      p.result = await effectFn(p);
      p.state = "executed";
      this._journal("proposal.executed", { id: p.id, executor: memberId });
    } catch (err) {
      p.state = "failed"; p.error = String(err && err.message || err);
      this._journal("proposal.failed", { id: p.id, error: p.error });
    }
    return p;
  }
  // Verification is the only path to reputation and precedent.
  verify(memberId, proposalId, { verified, evidence = "" } = {}) {
    const m = this._require(memberId, "verify"); const p = this._proposal(proposalId);
    if (memberId === p.executor) throw new SocietyError("SEPARATION_OF_POWERS", "executor cannot verify own work");
    if (!["executed", "failed"].includes(p.state)) throw new SocietyError("BAD_STATE", p.state);
    p.state = verified ? "verified" : "unverified";
    p.verification = { by: memberId, role: m.role, verified: !!verified, evidence, at: this.now() };
    // Reputation: proposer + executor gain/lose only on verified truth.
    const delta = verified ? "alpha" : "beta";
    for (const id of [p.proposer, p.executor].filter(Boolean)) {
      const mem = this.members.get(id); if (mem) mem.reputation[mem.role][delta] += 1;
    }
    // Dissenters who were right gain reputation too — honesty pays.
    if (!verified) for (const d of p.dissent) {
      const mem = this.members.get(d.memberId); if (mem) mem.reputation[mem.role].alpha += 0.5;
    }
    const precedent = { id: p.id, title: p.title, plan: p.plan, verified: !!verified,
      dissent: p.dissent, tally: p.tally, at: this.now() };
    this.precedents.push(precedent);
    this._journal("proposal.verified", { id: p.id, verified: !!verified, by: memberId });
    return p;
  }
  recallPrecedents(text, limit = null) {
    const lim = limit ?? this.constitution.precedentLimit;
    return this.precedents.map((pr) => ({ ...pr, score: +similarity(text, `${pr.title} ${pr.plan}`).toFixed(4) }))
      .filter((pr) => pr.score > 0.05).sort((a, b) => b.score - a.score).slice(0, lim);
  }
  // Governor: stall detection + escalation to UNCERTAIN/human.
  govern() {
    const actions = []; const now = this.now();
    for (const p of this.proposals.values()) {
      if (["open", "debating", "voting"].includes(p.state) &&
          now - p.createdAt > this.constitution.escalationStallMs) {
        p.state = "escalated"; p.escalatedAt = now;
        actions.push({ type: "escalate", proposalId: p.id, reason: "stalled-no-decision" });
        this._journal("governor.escalate", { id: p.id });
      }
    }
    for (const [role, b] of Object.entries(this.budgets))
      if (b.granted && b.spent / b.granted > 0.9)
        actions.push({ type: "budget-warning", role, fractionUsed: +(b.spent / b.granted).toFixed(3) });
    return actions;
  }
  decayReputations(days = 1) {
    const f = Math.pow(1 - this.constitution.reputationDecayPerDay, days);
    for (const m of this.members.values()) for (const r of ROLES) {
      const rep = m.reputation[r];
      rep.alpha = 2 + (rep.alpha - 2) * f; rep.beta = 2 + (rep.beta - 2) * f;
    }
    this._journal("reputation.decayed", { days });
  }
  state() {
    return { id: this.id, version: SOCIETY_VERSION, members: this.members.size,
      proposals: [...this.proposals.values()].map((p) => ({ id: p.id, title: p.title, state: p.state,
        dissent: p.dissent.length, tally: p.tally || null })),
      budgets: this.budgetReport(), precedents: this.precedents.length,
      journal: { entries: this.journal.length, ...this.verifyJournal() } };
  }
  serialize() {
    return JSON.stringify({ version: SOCIETY_VERSION, id: this.id, seed: this.seed,
      constitution: this.constitution, seq: this.seq,
      members: [...this.members.values()], blackboard: this.blackboard,
      proposals: [...this.proposals.values()], precedents: this.precedents,
      budgets: this.budgets, journal: this.journal });
  }
  static deserialize(json, { now } = {}) {
    let data; try { data = JSON.parse(json); } catch { throw new SocietyError("CORRUPT", "unparseable society state"); }
    if (!data || data.version !== SOCIETY_VERSION || !Array.isArray(data.journal))
      throw new SocietyError("CORRUPT", "bad society state shape");
    const s = new AgentSociety({ constitution: data.constitution, seed: data.seed, now, id: data.id });
    s.seq = data.seq; s.members = new Map(data.members.map((m) => [m.id, m]));
    s.blackboard = data.blackboard; s.proposals = new Map(data.proposals.map((p) => [p.id, p]));
    s.precedents = data.precedents; s.budgets = data.budgets; s.journal = data.journal;
    const v = s.verifyJournal();
    if (!v.ok) throw new SocietyError("CORRUPT", `journal chain broken at ${v.at}: ${v.reason}`);
    return s;
  }
}
export function societyEnabled(env = process.env) { return env.WINKIT_SOCIETY !== "off"; } // default on (integration); =off legacy

// ---- Committees, appeals, amendments, deliberation runner, metrics ----
// A committee is a focused sub-society for one question: it inherits the
// constitution, gets its own budget slice, and must report dissent upward.
export class Committee {
  constructor(society, { name, memberIds, budgetUnits = 0 } = {}) {
    this.society = society; this.name = name; this.memberIds = memberIds;
    this.budgetUnits = budgetUnits; this.spent = 0; this.findings = [];
    society._journal("committee.formed", { name, memberIds, budgetUnits });
  }
  spend(units, why = "") {
    if (this.spent + units > this.budgetUnits)
      throw new SocietyError("BUDGET_EXCEEDED", `committee ${this.name} budget exhausted`);
    this.spent += units;
    this.society._journal("committee.spent", { name: this.name, units, why });
    return { remaining: this.budgetUnits - this.spent };
  }
  report(authorId, finding, dissent = null) {
    if (!this.memberIds.includes(authorId))
      throw new SocietyError("NOT_COMMITTEE", authorId);
    const entry = { authorId, finding, dissent, at: this.society.now() };
    this.findings.push(entry);
    this.society.post(authorId, "committee-report", `${this.name}: ${finding}`);
    if (dissent) this.society.post(authorId, "committee-dissent", `${this.name}: ${dissent}`);
    return entry;
  }
}
AgentSociety.prototype.formCommittee = function (name, roles, budgetUnits = 0) {
  const memberIds = [];
  for (const role of roles) {
    const m = this.assignRole(role, { exclude: memberIds });
    if (m) memberIds.push(m.id);
  }
  return new Committee(this, { name, memberIds, budgetUnits });
};
// Appeals: a rejected/blocked proposal can be appealed ONCE with new
// evidence; the critic who vetoed must re-vote, dissent stays attached.
AgentSociety.prototype.appeal = function (memberId, proposalId, newEvidence) {
  this._require(memberId, "debate");
  const p = this._proposal(proposalId);
  if (p.state !== "rejected") throw new SocietyError("BAD_STATE", `cannot appeal ${p.state}`);
  if (p.appealed) throw new SocietyError("ALREADY_APPEALED", proposalId);
  if (!newEvidence) throw new SocietyError("BAD_APPEAL", "new evidence required");
  p.appealed = true; p.state = "debating"; p.votes = {};
  p.debate.push({ memberId, role: this._member(memberId).role, stance: "amend",
    text: `APPEAL: ${newEvidence}`, at: this.now() });
  this._journal("proposal.appealed", { id: p.id, memberId });
  return p;
};
// Constitutional amendments require supermajority of ALL members.
AgentSociety.prototype.amendConstitution = function (memberId, patch, votesFor) {
  this._require(memberId, "govern");
  const needed = Math.ceil(this.members.size * this.constitution.overrideFraction);
  if (votesFor < needed)
    throw new SocietyError("NO_SUPERMAJORITY", `${votesFor}/${needed}`);
  const before = { ...this.constitution };
  this.constitution = { ...this.constitution, ...patch,
    budgetShares: { ...this.constitution.budgetShares, ...(patch.budgetShares || {}) } };
  this._journal("constitution.amended", { by: memberId, patch, before });
  return this.constitution;
};
// Deliberation runner: drives one task through the full society pipeline
// with caller-supplied role functions (LLM calls live outside; the society
// supplies law, order, budgets, and record). Every stage is journaled;
// failure at any stage yields honest state, never invented success.
export async function deliberate(society, task, roleFns, { costUnits = 100 } = {}) {
  const scout = society.assignRole("scout");
  const planner = society.assignRole("planner", { exclude: [scout?.id] });
  const builder = society.assignRole("builder", { exclude: [scout?.id, planner?.id] });
  const critic = society.assignRole("critic",
    { exclude: [scout?.id, planner?.id, builder?.id], avoidFamily: builder?.family });
  const archivist = society.assignRole("archivist",
    { exclude: [scout?.id, planner?.id, builder?.id, critic?.id] });
  if (!planner || !builder || !critic)
    return { state: "uncertain", reason: "society understaffed", task };
  let findings = "";
  if (scout && roleFns.scout) {
    findings = String(await roleFns.scout(task) || "");
    society.post(scout.id, "scout-findings", findings.slice(0, 4000));
  }
  const plan = roleFns.plan ? String(await roleFns.plan(task, findings) || "") : task;
  const proposal = society.propose(planner.id,
    { title: String(task).slice(0, 120), plan, costUnits });
  if (roleFns.critique) {
    const critique = String(await roleFns.critique(proposal) || "");
    society.debate(critic.id, proposal.id,
      /reject|block|wrong|unsafe/i.test(critique) ? "oppose" : "support", critique.slice(0, 2000));
  }
  // Votes: builder + critic + archivist (proposer excluded by law).
  for (const voter of [builder, critic, archivist].filter(Boolean)) {
    const approve = roleFns.vote ? !!(await roleFns.vote(voter, proposal)) : true;
    society.vote(voter.id, proposal.id, approve, approve ? "" : "voted no in deliberation");
  }
  let decided;
  try { decided = society.decide(proposal.id); }
  catch (e) { return { state: "uncertain", reason: e.code || e.message, proposalId: proposal.id }; }
  if (decided.proposal.state !== "approved")
    return { state: decided.proposal.state, proposalId: proposal.id,
      dissent: decided.proposal.dissent, tally: decided.tally };
  await society.execute(builder.id, proposal.id,
    async (p) => roleFns.build ? roleFns.build(p) : p.plan);
  const executed = society.proposals.get(proposal.id);
  if (executed.state === "failed")
    return { state: "failed", proposalId: proposal.id, error: executed.error,
      dissent: executed.dissent };
  let verified = false, evidence = "no verify function supplied";
  if (roleFns.verify) {
    const v = await roleFns.verify(executed);
    verified = !!(v && (v.verified ?? v));
    evidence = String((v && v.evidence) || "");
  }
  society.verify(critic.id, proposal.id, { verified, evidence });
  const final = society.proposals.get(proposal.id);
  return { state: final.state, proposalId: proposal.id, result: final.result,
    dissent: final.dissent, tally: final.tally,
    precedents: final.precedents, verification: final.verification };
}
// Metrics: the society's own report card, from journal + precedents only.
AgentSociety.prototype.metrics = function () {
  const props = [...this.proposals.values()];
  const decided = props.filter((p) => p.tally);
  const verified = props.filter((p) => p.state === "verified").length;
  const unverified = props.filter((p) => p.state === "unverified").length;
  const dissentTotal = props.reduce((s, p) => s + p.dissent.length, 0);
  const dissentVindicated = this.precedents
    .filter((pr) => !pr.verified && pr.dissent.length).length;
  return {
    members: this.members.size, proposals: props.length,
    approved: decided.filter((p) => p.tally.decision === "approved").length,
    rejected: decided.filter((p) => p.tally.decision !== "approved").length,
    verified, unverified,
    verifiedRate: verified + unverified ? +(verified / (verified + unverified)).toFixed(3) : null,
    dissentTotal, dissentVindicated,
    precedents: this.precedents.length,
    budgets: this.budgetReport(),
    reputations: Object.fromEntries([...this.members.values()]
      .map((m) => [m.id, { role: m.role, reputation: +this.reputation(m.id).toFixed(3) }])),
  };
};
