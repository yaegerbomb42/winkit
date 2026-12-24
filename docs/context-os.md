# Context OS — virtual memory for agent context

Invention lane B, 2026-12-19. Code: `daemon/runs/context-os.mjs`,
agent tools: `daemon/runs/context-os-tools.mjs`, wiring:
`createContextSession()` in `daemon/runs/wiring.mjs`
(`WINKIT_CONTEXT_OS=off` => legacy transcript context).
Tests: `tests/context-os.test.mjs`, `tests/context-os-evidence.test.mjs`.

## Why

Every other agent system treats context as an append-only string:
fill the window, then truncate, summarize-and-pray, or die. The goal,
the constraint, and the one tool result that mattered are equally
likely to fall off the end. Context OS treats context as what it is —
a scarce fast tier over slower cheap tiers — and gives it an OS.

## The machine

| OS concept | Context OS |
|---|---|
| Page | Budgeted unit: goal/constraint/fact/plan/tool-result/file/verdict… |
| Page table | id → frame/swap, dirty/referenced bits, hash, reload cost |
| Frames | Resident token budget (not message count) |
| TLB | Descriptor cache with shootdown on evict/write/fork |
| Swap | Content-addressed, deduped, deflated, hash-verified JSONL |
| Page fault | Demand-load by id/key; unknown page = loud error |
| Eviction | ARC ghost lists + CLOCK + cost model (P(refault)×reload/size) |
| Prefetch | Markov transition predictor over the fault stream |
| Working set | Denning estimate; thrash detection + admission control |
| fork/COW | Subagents share pages free until written; merge reports conflicts |
| mmap | File pages fault in lazily, never wholly resident by default |
| Protection | Pinned (goal/constraint/verdict/system) never evicted; constraint pages protected; read-only faults |
| Memories | working / project / preferences / evidence / history |
| Evidence | provenance, hash, validity, confidence, auth-scope on every page |
| Huge pages | Split oversized, coalesce cold; compaction = cache-stable order |

## Key properties

- **Eviction is lossless.** A page leaving frames is written to swap
  first and faults back verbatim. Nothing is summarized away silently.
- **Absence is visible.** Assembly emits one-line fault stubs for
  swapped pages; the agent demand-loads by key instead of hallucinating
  what was dropped.
- **Deterministic assembly.** Compaction orders pinned/stable first, so
  the provider prompt-cache prefix stays byte-stable across turns.
- **Thrash is admitted, not hidden.** When the working set exceeds
  frames, `admit()` refuses new work with a reason instead of letting
  every run degrade into fault-per-token collapse.
- **Subagents share one brain.** COW fork costs zero tokens until a
  write; merge adopts child pages and reports write/write conflicts.
- **Dirty persist before evict.** A written page is hashed into swap
  before the frame is reused; reload returns the dirty body.
- **Summaries keep the source.** `summarizePage` writes a derived page
  and leaves the original in the table.
- **Retrieval is gated then scored.** Auth-scope filters first; then
  keyword score, confidence, validity, retrieval budget, and a
  redundancy penalty against pages already picked.
- **Refault and reuse are counted.** Dashboard stats expose refaults
  after eviction and reuse of already-touched pages.

## Agent tools

`context_map`, `context_load`, `context_page_out`, `context_pin`,
`context_store`, `context_find`, `context_admit`, `context_fork`
(+ join). Inspecting memory never returns bodies; only explicit
demand-load does.

## Invariants (assertInvariants)

Resident ≤ budget unless only pinned pages remain (loud overcommit);
pinned and protected always resident; no non-resident page without a
swap slot; dirty pages never leave frames; resident hashes match; key
index coherent; accounting exact.

## Not yet

Benchmarks vs transcript baseline (owner deferred testing), browser-side
port, daemon monolith turn-loop adoption beyond the session factory,
capability-token enforcement on cross-run sharing.
