# Winkit launch assets (drafts — owner approves before posting)
Measured claims only. Synthetic/sim numbers labeled. No superlatives.

## One-liner
Winkit: give an agent a deadline, not a dial — it runs for 10m–24h on free
provider keys or your own compute, routes each step to the right model, and
says UNCERTAIN instead of inventing output.

## Demo script (60–90s)
1. First paint: one bar. Type a real task, pick 30m, Start.
2. Connect gate: paste free OpenRouter key, validated live, free models only.
3. Run view: elapsed/remaining, one-line step, expand trajectory.
4. Dashboard: Runs, Ledger (measured), Routing reasons, Pillars learning trend.
5. Kill/leave-and-return beat if daemon paired. End on output + honest
   unverified flag. Caption: "No account. Your key, your compute."

## Draft: Show HN
Title: Show HN: Winkit – an agent harness you give a deadline, not a dial
Body: I kept bouncing off chat agents for long tasks, so Winkit is one input
bar + a time budget. It runs a single trajectory on free providers
(Gemini/OpenRouter :free/Groq/Cerebras) or local Ollama/paired daemon,
paces quota so a 24h run doesn't burn a daily limit in 15 minutes, routes
each step by learned capability + quota price, slices tool results to save
tokens, and labels unknown outcomes UNCERTAIN instead of fabricating.
No account; keys stay in your browser. Synthetic token harness and routing
simulations are in-repo with gates; live numbers are still being collected —
I'd rather show the ledger than claim benchmarks. Feedback wanted on the
connect flow and whether deadline runs match how you actually work.

## Draft: r/LocalLLaMA
Title: Winkit: deadline-based agent runs on free tiers + local Ollama, with quota pacing and an honesty ledger
Body: [same facts, lead with Ollama/local + free-tier pacing, link live site,
ask what models/limits people actually hit. Follow subreddit self-promo rules;
disclose authorship.]

## Stranger test protocol (P0 gate, 5 users)
Unassisted, screen-recorded with consent: open site -> connect free model ->
first task output -> second task. Record time-to-first-output, every
hesitation, connect failures by provider. Success = second real task.
Fix friction only; no new features until 5 complete.
