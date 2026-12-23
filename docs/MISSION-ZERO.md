# Mission Zero — first assignment scorecard

Objective: turn winkit.live from an unproven website into a functioning AI
execution product five real developers can use. Deadline shape: 30 days from
adoption (2026-12-22), evidence-gated, personal-first first (James is user
zero), strangers only after James approves the UI. Companion:
`docs/1000-STEP-LEDGER.md`. Guard: `tests/mission-zero-ledger.test.mjs`.

| # | Completion requirement | Status | Evidence / blocker |
|---|---|---|---|
| 1 | Existing code and infrastructure audited | PARTIAL | Parity appendix source-verified (#675), SubQ passes fixed (#633-#659), product gaps ranked (docs/PRODUCT-GAPS.md); mirror drift + unwired cores still listed honestly |
| 2 | Initial customer problem validated | OWED | No developer interviews yet; hypothesis = long-running agent work that survives walk-away |
| 3 | Product positioning established | PARTIAL | Execution-OS thesis adopted 2026-12-22; public publish gated on UI approval |
| 4 | One complete execution workflow implemented | PARTIAL | Contract #653 -> trajectory #660 -> checkpoint/replay -> receipt #631; real-key tiny proof #630 (92 input tokens) |
| 5 | Persistent state and checkpoints working | PARTIAL | Journal/checkpoint/resume UNCERTAIN #614; kill-daemon acceptance test still owed |
| 6 | Failure recovery demonstrated | OWED | Recovery designed + unit-proven; live kill/restart demo not yet recorded |
| 7 | Completion independently verified | PARTIAL | Validator role + receipt Verified/Unverified/UNCERTAIN (#631, #678); daemon receipt follow-up owed |
| 8 | Five real developers have tested it | BLOCKED-JAMES | Strangers gated on James UI approval; admin seed (password tap) blocks personal proof first |
| 9 | Feedback and usage data documented | OWED | ST7 n=0; metrics opt-in default-off (#592) |
| 10 | Next milestone justified by evidence | OWED | Justified only after 4-9 produce numbers |

## Proof order (next, in sequence)

1. Seed admin (James password tap) -> paste pool key once -> real long run
   through the website on James's compute -> receipt + replay.
2. Overnight acceptance: 8h unattended run ends Verified, UNCERTAIN, or
   Failed with evidence — never fake done.
3. Kill-daemon resume acceptance: no repeated side effect, approvals stay
   pending, UNCERTAIN never auto-re-acts.
4. Browser-operator slice + memory files in run prompts (parity build order).
5. James UI verdict -> five developers, two distinct tasks each, ST7 measured.

Constraint: no unnecessary rewrites, speculative features, paid advertising,
or invented functionality. No posting, spend, or Stripe without James.
