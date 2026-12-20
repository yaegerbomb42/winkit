# Winkit Intelligence Core

Other agent systems run a loop — prompt, model, tool, repeat — with context
as an ever-growing string and routing as static config. Winkit **compiles**:

```
task ─▶ TrajectoryCompiler   DAG IR + optimization passes (dedup, dead-code,
        │                    speculation + verification + checkpoint placement)
        ├─▶ TokenMarket      budget allocated across the DAG by marginal value;
        │                    models bid, clearing price rations scarce quota
        ├─▶ ContextOS        virtual memory for context: typed pages, working
        │                    set, demand paging, pinned constraints, swap tiers
        ├─▶ RoutingBrain     contextual Thompson sampling per task-kind,
        │                    quota shadow prices, CUSUM drift detection,
        │                    exploration that shrinks as the deadline nears
        ├─▶ VerifierSociety  heterogeneous verifiers + calibrated jury;
        │                    no pass = unverified, never rounded up to done
        └─▶ MemoryGraph      episodic → semantic consolidation, contradiction
                             detection, spreading-activation recall, provenance
```

Deadline is a first-class input, not a timeout: exploration, speculation,
verification depth, checkpoint cadence and context pressure all scale with
remaining slack. Every routing decision, page fault, market clearing and
verdict is journaled — the trajectory is explainable after the fact, and
every verified outcome teaches the routing brain and consolidates memory.

Modules (`server/winkit/daemon/runs/intelligence/`):
- `brain.mjs` — IntelligenceCore orchestrator (plan → allocate → page →
  route → execute → verify → remember → learn), honest UNCERTAIN semantics.
- `routing-brain.mjs` — posteriors, shadow prices, drift, decision journal.
- `context-os.mjs` — paging/virtual memory for context.
- `trajectory-compiler.mjs` — DAG IR, compiler passes, deadline scheduler,
  token market, replanning.
- `memory-graph.mjs` — long-horizon memory with consolidation + provenance.
- `verifier-society.mjs` — calibrated verifier jury + escalation ladder.

Built on pillars 1–3 (honesty ledger/governor, token economy, routing);
the core is the layer that makes them one system instead of three features.
