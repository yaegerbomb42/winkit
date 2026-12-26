import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { classifyTask, buildPaths, customizePath, checkRails, compressToolOutput, maskStaleObservations, loopBreaker, buildReceipt, appendReceipt, calibrationSummary } from "../daemon/core/preflight.mjs";

test("classifier + 5 paths with hard caps, heuristic label", () => {
  assert.equal(classifyTask("fix bug and run tests").outcome, "verifiable");
  assert.equal(classifyTask("design a beautiful logo").outcome, "opinionated");
  const r = buildPaths("fix the login bug, run tests");
  assert.equal(r.paths.length, 5);
  assert.match(r.confidenceLabel, /Heuristic/);
  for (const p of r.paths) { assert.ok(p.hardCap.maxSpendUsd >= 0); assert.ok(p.hardCap.maxMinutes >= 1); assert.ok(p.proof); }
  assert.equal(r.paths[2].id, "balanced");
});
test("hard rails stop on spend and time", () => {
  const cap = { maxSpendUsd: 0.15, maxMinutes: 3, onTimeout: "Return best checkpoint" };
  assert.equal(checkRails({ startedAt: 0, now: 1000, spentUsd: 0.15, cap }).reason, "spend-cap");
  assert.equal(checkRails({ startedAt: 0, now: 180000, spentUsd: 0, cap }).reason, "time-cap");
  assert.equal(checkRails({ startedAt: 0, now: 1000, spentUsd: 0.01, cap }).ok, true);
  assert.equal(customizePath(buildPaths("x").paths[2], { maxSpendUsd: 5 }).hardCap.maxSpendUsd, 5);
});
test("compressor strips ANSI/pass/dupes, keeps failures, counts savings", () => {
  const raw = "\x1b[31mFAIL a.test.mjs:12 expected 1\x1b[0m\nPASS b\nPASS b\nFAIL a.test.mjs:12 expected 1\n";
  const r = compressToolOutput(raw.repeat(20));
  assert.match(r.text, /FAIL a\.test\.mjs:12/); assert.ok(!r.text.includes("\x1b")); assert.ok(r.savedTokens > 0);
});
test("masking + loop breaker + receipt + calibration", () => {
  const turns = Array.from({ length: 6 }, (_, i) => ({ role: "tool", content: "x".repeat(50) + i }));
  assert.match(maskStaleObservations(turns)[0].content, /masked/);
  assert.equal(loopBreaker([{ ok: false, fingerprint: "a", tool: "t", error: "e" }, { ok: false, fingerprint: "a", tool: "t", error: "e" }]).tripped, true);
  const rec = buildReceipt({ predicted: buildPaths("fix tests").paths[2], actual: { costUsd: 0.1, minutes: 2, verified: true, tokensSaved: 500 } });
  assert.equal(rec.outcome, "Verified Pass");
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wk-")), "r.jsonl");
  appendReceipt(f, rec); assert.equal(calibrationSummary(f).n, 1);
});
test("stream UI carries neo-glass path cards + receipt", () => {
  const html = fs.readFileSync(new URL("../../../stream/index.html", import.meta.url), "utf8");
  const ui = fs.readFileSync(new URL("../../../assets/loop/ui.js", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../../../assets/loop/glass.css", import.meta.url), "utf8");
  for (const s of ["/assets/loop/glass.css", "/assets/loop/stream.js"]) assert.ok(html.includes(s), s);
  assert.ok(ui.includes("Choose your path")); assert.ok(css.includes("backdrop-filter"));
});
