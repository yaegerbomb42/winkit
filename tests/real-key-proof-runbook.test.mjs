/* Real-key proof runbook honesty: picker-only key entry, one key per
   provider, no pooling, tiny-proof/resume/famous-job legs named, and a
   SKIP or UNCERTAIN can never be recorded as proof. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const url = new URL("../docs/REAL-KEY-PROOF.md", import.meta.url);
assert.ok(existsSync(url), "docs/REAL-KEY-PROOF.md exists");
const doc = readFileSync(url, "utf8");
const live = readFileSync(new URL("../docs/LIVE-PROOF.md", import.meta.url), "utf8");

for (const marker of [
  "provider picker",           // key is connected in Winkit's own picker
  "one key per provider",
  "no pooling",
  "never paste",               // keys never enter chat/files/prompts
  "--tiny-proof",
  "1000",                      // <1000 provider-reported input tokens
  "--resume-check",
  "--famous-job-evidence",
  "UNCERTAIN",
  "SKIP",
])
  assert.ok(doc.toLowerCase().includes(marker.toLowerCase()), `runbook names ${marker}`);

/* The exact gated command, not a looser hand-rolled variant. */
assert.ok(/proof\.mjs run[^\n]*--tiny-proof[^\n]*--resume-check/.test(doc),
  "one command runs tiny-proof + resume legs together");
assert.ok(!/--max-input-tokens\s+[2-9]\d{3,}/.test(doc),
  "runbook never widens the tiny-proof budget");

/* Evidence is recorded with the numbers, and missing legs stay unproven. */
for (const field of ["input tokens", "output tokens", "run id", "commit"])
  assert.ok(doc.toLowerCase().includes(field), `evidence records ${field}`);
assert.ok(/not a pass|never a pass/i.test(doc), "SKIP/UNCERTAIN is not a pass");

/* No secret-shaped material and no instruction to share a key. */
assert.ok(!/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/.test(doc),
  "no secret-shaped strings in runbook");
assert.ok(!/share (your|the) key|send (me|us) (your|the) key/i.test(doc),
  "runbook never asks for a key to be shared");

assert.ok(live.includes("REAL-KEY-PROOF.md"), "LIVE-PROOF.md links the runbook");
console.log("real-key-proof-runbook ok");
