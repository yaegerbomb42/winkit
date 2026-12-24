import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const idx = fs.readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const log = fs.readFileSync(new URL("../changelog.html", import.meta.url), "utf8");
test("changelog has dated real entries and honest gated roadmap", () => {
  assert.match(log, /2026-12-22/);
  for (const pr of ["#624","#619","#614","#604"]) assert.ok(log.includes(pr), pr);
  assert.match(log, /Before strangers/);
  assert.match(log, /waitlist-only, not available/);
});
test("feedback links in footer, waitlist, faq", () => {
  assert.ok((idx.match(/winkit\/issues/g) || []).length >= 3);
  assert.ok((idx.match(/security\/advisories\/new/g) || []).length >= 3);
  assert.ok(idx.includes('/changelog.html'));
});
test("example gallery visible with 20 copy-paste tasks and expected outputs", () => {
  assert.ok(idx.includes('id="examples"'));
  assert.equal((idx.match(/copy-task/g) || []).length >= 20, true);
  assert.equal((idx.match(/class="ghost copy-task"/g) || []).length, 20);
});

test("changelog is in deploy site paths and doctor probes", () => {
  const vps = fs.readFileSync(new URL("../ops/scripts/vps.mjs", import.meta.url), "utf8");
  assert.ok((vps.match(/"changelog\.html"/g) || []).length >= 2);
});

// #660 trajectory run-view assets must be in the static deploy allowlist,
// else index.html references them and live 404s (same trap as changelog).
{
  const vps = fs.readFileSync(new URL("../ops/scripts/vps.mjs", import.meta.url), "utf8");
  assert.match(vps, /"trajectory-run-view\.js"/, "trajectory js in SITE_PATHS");
  assert.match(vps, /"trajectory-run-view\.css"/, "trajectory css in SITE_PATHS");
}
