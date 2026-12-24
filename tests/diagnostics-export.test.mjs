import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const D = require("../assets/diagnostics.js");

// Built programmatically: no literal credential shapes in tracked text.
const j = (...parts) => parts.join("");
const SECRETS = [
  j("sk-ant-", "api03-", "A".repeat(20)), j("sk-or-v1-", "B".repeat(20)),
  j("sk-proj-", "C".repeat(20)), j("sk-", "D".repeat(20)),
  j("gsk_", "E".repeat(24)), j("AIzaSy", "F".repeat(27)),
  j("hf_", "G".repeat(24)), j("xai-", "H".repeat(24)),
  j("ghp_", "I".repeat(20)), j("github_pat_", "J".repeat(20)),
  j("AKIA", "K".repeat(16)), j("xox", "b-1111-2222-", "L".repeat(12)),
  j("nvapi-", "M".repeat(20)), j("pplx-", "N".repeat(20)),
  j("ya29.", "O".repeat(20)), j("wks_", "P".repeat(20)),
  j("hsurr:", "Q".repeat(20)), j("whsec_", "R".repeat(20)),
  j("sk_live_", "S".repeat(20)),
  j("eyJhbGciOiJIUzI1NiJ9", ".eyJzdWIiOiIxIn0", ".signaturepart"),
  j("-----BEGIN ", "PRIVATE KEY-----\n", "T".repeat(8), "\n-----END ", "PRIVATE KEY-----"),
];
function assertNoSecrets(text, label) {
  for (const s of SECRETS) assert.ok(!text.includes(s), `${label} leaked ${s.slice(0, 12)}…`);
  assert.ok(!/Bearer\s+(?!\[redacted\])[A-Za-z0-9._~+/-]{12,}/.test(text), label + " bearer");
  assert.ok(!/\/home\/[a-z]/.test(text) && !/\/Users\/[a-z]/.test(text), label + " home path");
}
test("corpus: no secret shape survives any field", () => {
  const joined = SECRETS.join(" ");
  const report = D.buildReport({
    generatedAt: "2026-12-22T22:28:00Z",
    winkit: { version: "0.3.0 " + joined, commit: "abc1234", mode: "runner" },
    runtime: { browser: "UA " + joined + " /home/james/x /Users/james/y", daemonHealth: "ok " + joined, executionMode: "browser" },
    provider: { id: "groq", model: "openai/gpt-oss-120b " + joined, apiKey: SECRETS[0], keys: { groq: SECRETS[4] } },
    runs: [{ id: "run-1", status: "error", outcome: "uncertain", startedAt: "2026-12-22T22:00:00Z",
      error: "failed " + joined + " Authorization: Bearer abcdefghijklmnopqrstuv",
      task: "SECRET TASK TEXT " + joined, output: "SECRET OUTPUT",
      checkpointId: "cp-1", journal: { lastSeq: 21, gaps: [3], corrupt: 0, truncatedTail: false },
      tokens: { input: 10, output: 2 } }],
    errors: [{ at: "2026-12-22T22:01:00Z", class: "provider", message: joined, cookie: "session=abc", env: { OPENAI_API_KEY: SECRETS[3] } }],
    reproduction: "clicked start " + joined,
  });
  const json = JSON.stringify(report);
  assertNoSecrets(json, "json");
  assertNoSecrets(D.formatText(report), "text");
  assert.ok(!json.includes("SECRET TASK TEXT") && !json.includes("SECRET OUTPUT"), "task/output excluded");
  assert.equal(report.provider.id, "groq");
  assert.equal(report.runs[0].journal.lastSeq, 21);
  assert.equal(report.runs[0].outcome, "uncertain");
});
test("allowlist + caps: unknown fields dropped, lists capped", () => {
  const r = D.buildReport({ evil: "x", runs: Array.from({length: 100}, (_, i) => ({ id: "r" + i, status: "done" })),
    errors: Array.from({length: 100}, () => ({ message: "e".repeat(5000) })) });
  assert.equal(r.evil, undefined);
  assert.ok(r.runs.length <= 20 && r.errors.length <= 20);
  assert.ok(JSON.stringify(r).length < 60000);
  assert.ok(r.generatedAt);
});
test("redactValue drops secret-named keys at any depth", () => {
  const v = D.redactValue({ a: { apiKey: "x", nested: [{ token: "y", keep: "z" }] }, maxTokens: 5 });
  const s = JSON.stringify(v);
  assert.ok(!s.includes('"x"') && !s.includes('"y"') && s.includes('"z"') && s.includes("5"));
});
import { readFileSync } from "node:fs";
test("wiring: UI preview/copy/download + daemon API, no key fields gathered", () => {
  const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
  assert.ok(readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8").includes("diagnostics-open"));
  assert.ok(readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8").includes("./assets/diagnostics.js"), "lazy loader in studio.js");
  const asset = readFileSync(new URL("../assets/diagnostics.js", import.meta.url), "utf8");
  for (const id of ["diagnostics-dialog", "diagnostics-preview", "diagnostics-copy",
    "diagnostics-download-json", "diagnostics-download-text"])
    assert.ok(asset.includes(id), id);
  assert.ok(!/settings\.keys|daemonToken/.test(asset), "gather must not read keys/token");
  const daemon = readFileSync(new URL("../server/winkit/public/winkit.mjs", import.meta.url), "utf8");
  assert.ok(daemon.includes('sub === "/diagnostics"'));
  assert.ok(daemon.includes("sharedRedactValue({"));
});
