# Winkit product gaps — ranked by user value x proof

2026-12-22. Core loop first: connect -> task -> trajectory -> verified output -> second task.
Merged/library cores do not count as proof. Strangers gated on James UI approval.

1. **Real-key run completes end to end.** Translator path errored 177s/0 tokens on a
   verified Groq key while direct chat took 0.7s. Nothing else matters until one real
   task finishes with provider-reported tokens. (Lane running.)
2. **Engine dependency is invisible until it breaks.** Runner spawns a `claude`
   binary; missing binary surfaced as in-stream spawn ENOENT after run creation.
   Preflight before reserve with install next-step. (This PR.) Longer term: native
   engine / optional runners (OpenCode/Pi/Codex adapters) remove the dependency.
3. **UI hard for humans.** First paint must answer: what do I type, is a model
   connected, what happens when I walk away. Small edits, screenshot-checked,
   clicks/decisions stranger->connected->first task measured. (Lane running.)
4. **No stranger/second-task proof.** ST7 n=0. After UI approval: 5 strangers
   unassisted, kill criteria agreed in advance. Distribution is the constraint.
5. **Imported context/memory not in run prompts.** Migration imports exist but do
   not reliably shape runs; life-migration promise unproven.
6. **Daemon roles + cross-provider per-role routing.** Role morph is browser-loop
   only; nine roles should be phases with separate contexts in daemon runs.
7. **Repo-map unwired in main run path.** Library exists; wiring cuts tokens on
   code tasks (pillar 2) with measured before/after.
8. **Account sync / server vault.** Browser vault only; OAuth GitHub/Google inert
   pending James registration. Continuity is the Pro $12 offer — unbuilt.
9. **Legacy pricing entitlement shape.** Always-On $19 vs Pro $12 are different
   offers entangled across plans/checkout/entitlements. James decision, then one PR.
10. **Domain control risk.** IONOS account for winkit.live possibly lost; renewal/
    recovery unresolved while site runs on it. James tap, existential if it lapses.

Explicitly not gaps to fill now: more providers, more library cores, marketplace,
swarms, VM-first surfaces, Stripe before users would pay.
