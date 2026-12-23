# Real-key proof runbook

The one proof only the account owner can run: connect **one real provider
key** in Winkit, run one tiny real task, and record provider-reported token
numbers. Everything before this page is mocked, synthetic, or local — this
runbook is how that changes, without a key ever leaving the owner's hands.
Harness details live in [LIVE-PROOF.md](LIVE-PROOF.md); this page is the
checklist around it.

## Rules that do not bend

- **Connect the key in the provider picker** on winkit.live (or your local
  Winkit) — nowhere else. Never paste a key into chat, a file, a prompt, an
  issue, or a terminal command. Nobody needs to see it to grade the proof.
- **Your own account — one key per provider.** No pooling, no rotation
  across accounts, no borrowed keys. The proof is "a stranger's own key
  works", so it has to be exactly that.
- **A missing leg is unproven, not passed.** `SKIP` and `UNCERTAIN` are
  never a pass; only `PASS` with the numbers below counts.
- Pick the cheapest model that provider offers for the tiny leg. This proof
  measures the path, not the model's intelligence.

## 1. Connect (owner, ~2 minutes)

1. Open winkit.live, open the provider picker, choose one provider you
   already have a key for, paste the key into the picker field, and let it
   validate. A validated connection shows the provider's real model list.
2. Select a small/cheap model as the active route.
3. Sanity check in the UI: send one short message and confirm a real reply
   comes back with token usage shown. If validation fails, stop here — a
   proof run on a dead key only proves the error path.

## 2. Tiny-proof + resume (one command)

Against the daemon that holds the connected provider:

```bash
node ops/scripts/proof.mjs run --target vps --tiny-proof --resume-check --out /tmp/winkit-proof
# local daemon instead: --target local
```

What this grades, in one run:

- **real-task + replay** — a real task completes under the deadline and the
  replay hash chain verifies, with the answer in an assistant step.
- **token-budget (`--tiny-proof`)** — provider-reported input tokens must
  be **under 1000** (cache-inclusive split from the replay summary).
  Synthetic estimates never count; a missing split is `UNCERTAIN`, over
  budget is `FAIL` with the real numbers. Do not widen the budget to make
  it pass — if the path costs more than 1000 input tokens, that is the
  finding, and it gets fixed in the prompt path, not in the gate.
- **resume-exactly-once (`--resume-check`)** — resuming the completed run
  must refuse (`409`) without growing the journal or re-executing. A `200`
  is a resurrection and fails the proof.

Exit code `0` = `PASS`, `1` = `FAIL`, `2` = `UNCERTAIN`. Anything but `0`
means the real-key claim stays unproven; record the verdict as-is.

## 3. Famous-job leg (separate evidence)

The famous job — paste a GitHub repo link, Winkit serves it with a one-line
heading change — is graded from recorded evidence, never fabricated:

```bash
node ops/scripts/proof.mjs run --target vps --tiny-proof --resume-check \
  --famous-job-evidence /tmp/famous-job.json --out /tmp/winkit-proof
```

`/tmp/famous-job.json` records `repoUrl`, `servedStatus` (must be `200`),
`headingBefore`, `headingAfter` (must differ), `diffLines` (must be `1`),
and `generatedAt` (at most 7 days old). Stale or missing fields grade
`UNCERTAIN`; wrong values grade `FAIL`. Without the file the leg is `SKIP`
with the reason named — say so in the report, do not imply it ran.

## 4. Record the evidence

Append one line to the board with only these fields (no key material, no
task text beyond the proof prompt):

- date, provider name, model id
- verdict per leg: real-task / replay / token-budget / resume / famous-job
- provider-reported **input tokens** and **output tokens** (and cache split
  if reported)
- **run id** and the live health **commit** the run executed against
- artifact path (`--out` directory) so the replay can be re-graded later

Template:

```text
real-key proof <date>: provider=<name> model=<id> commit=<sha> run=<run id>
  real-task=PASS replay=PASS token-budget=PASS (input <n>/1000, output <n>)
  resume=PASS famous-job=SKIP (no evidence file yet)
```

## Failure triage

| Symptom | Meaning | Next step |
|---|---|---|
| Picker validation fails | Key, base URL, or provider account issue | Fix in the picker; do not run the proof |
| `token-budget` FAIL over 1000 | Prompt path too heavy for the tiny target | Shrink system/context payload; re-run |
| `token-budget` UNCERTAIN | Provider reported no usage split | Try another model/provider; claim stays unproven |
| `resume` FAIL (`200`) | Completed run resurrected — exactly-once bug | Stop, file it as P0, do not re-run blindly |
| `auth` UNCERTAIN/FAIL | Daemon token missing/rejected | Operator token lives on the VPS; never commit it |
| Any leg `SKIP` | That leg did not run | Report it as unproven, run it explicitly next time |

After a `PASS`, the honest claim becomes: "one real key, connected in the
picker, completed a verified task under 1000 provider-reported input
tokens, and resume refused to re-execute." Nothing broader — stranger
onboarding, second-task retention, and other providers each need their own
evidence.

## Muse self-test (keyless, no James needed)

Agents and CI can exercise a real model through the proof harness with
**no owner and no key**:

```bash
node ops/scripts/proof.mjs keyless --out /tmp/winkit-proof
```

This calls one anonymous free-tier endpoint (Pollinations, model
`openai-fast`, no signup, no Authorization header, no retry — a `429`
stops the run as `UNCERTAIN`), runs the same tiny task shape
(`37*3`, nonce, provider-reported input must be under 1000 when usage is
reported; estimated usage grades `UNCERTAIN`, never `PASS`), checkpoints
the completed step, and grades a resume leg that re-grades the checkpoint
without re-calling the model.

Honest limits: the tier is anonymous and rate-limited, its terms can
change, and the model behind the alias can change. A keyless `PASS`
proves the harness + a real model path work end to end for self-testing.
It **never replaces** the picker real-key proof above — "a stranger's own
key works" still needs the owner leg. Never use anyone's real key, a
vault key, pooling, or rotation for self-testing.
