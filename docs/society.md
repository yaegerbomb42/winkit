# Winkit Agent Society (invention lane C)
Other agent systems: one mind in a loop, or a swarm with no law. Winkit runs
deadlines up to 24h; its failure mode is drift — hours of locally-reasonable
steps nobody challenged. The society makes drift structurally hard.
## Law
- Separation of powers: scout/planner/builder/critic/archivist/governor.
  Builder cannot approve/verify own work; critic cannot build; governor
  cannot propose or vote; proposer cannot vote.
- Quorum + reputation-weighted votes; critic veto, 85% override.
- Dissent preserved on every decision; vindicated dissenters gain reputation.
- Reputation only from verified outcomes, per role, decaying to prior.
- Role budgets from deadline/quota shares; governor escalates stalls to
  UNCERTAIN/human instead of spending past mandate.
- Precedent memory: decided proposals + dissent + outcome, recalled by
  similarity before new proposals.
- Committees with own budgets + minority reports; one appeal with new
  evidence; constitutional amendments need supermajority of all members.
- Hash-chained journal; persistence fail-closed on tamper/corruption.
- Deterministic seeded assignment for replay/tests. Flag: WINKIT_SOCIETY=on.
## Use
`deliberate(society, task, roleFns)` drives scout→plan→critique→vote→
execute→verify; LLM calls are caller-supplied, society supplies law/order/
budgets/record. Unverified is a first-class outcome, never dressed as success.
## Honest limitations
Similarity is lexical, not semantic. Vote weights/reputation are heuristics
until measured on real runs. Society overhead costs tokens — worth it for
long/high-stakes runs, wasteful for trivial tasks (governor should route
those around the society). No live multi-model society run yet.
