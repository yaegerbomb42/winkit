// Release-proof rules: commit matching, evidence grading, and the release /
// rollback plans. Pure fixtures, no SSH, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCommit, commitsMatch, evaluateHealth, evaluateSite, evaluateRoute,
  buildReleaseChecklist, formatReleaseChecklist, planRelease, planRollback,
  validateReleaseRecord,
} from "../../ops/scripts/lib/release-core.mjs";
import { VERDICT } from "../../ops/scripts/lib/proof-core.mjs";

test("commit matching: exact and prefix, never junk", () => {
  assert.equal(normalizeCommit("936E9CA"), "936e9ca");
  assert.equal(normalizeCommit("not-a-sha"), null);
  assert.equal(normalizeCommit(""), null);
  assert.equal(commitsMatch("936e9ca16810", "936e9ca"), true);
  assert.equal(commitsMatch("936e9ca", "936e9ca16810"), true);
  assert.equal(commitsMatch("936e9ca", "41b7907"), false);
  assert.equal(commitsMatch("", "936e9ca"), false);
  assert.equal(commitsMatch("936e9ca", null), false);
});

test("health: missing evidence is UNCERTAIN, wrong commit is FAIL, match is PASS", () => {
  assert.equal(evaluateHealth(null).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateHealth({ status: 502, json: null }).verdict, VERDICT.FAIL);
  assert.equal(evaluateHealth({ status: 200, json: { ok: false } }).verdict, VERDICT.FAIL);
  const good = { status: 200, json: { ok: true, version: "0.3.0", commit: "936e9ca16810", mode: "runner" } };
  assert.equal(evaluateHealth(good, { expectedCommit: "936e9ca" }).verdict, VERDICT.PASS);
  assert.equal(evaluateHealth(good, { expectedCommit: "41b7907" }).verdict, VERDICT.FAIL);
  const noCommit = { status: 200, json: { ok: true, version: "0.3.0", commit: null } };
  assert.equal(evaluateHealth(noCommit, { expectedCommit: "936e9ca" }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateHealth(noCommit).verdict, VERDICT.PASS);
  assert.equal(evaluateHealth(good, { expectedCommit: "unresolved" }).verdict, VERDICT.UNCERTAIN);
});

test("site: root and llms are graded separately and llms content is checked", () => {
  const root = { status: 200, contentType: "text/html" };
  assert.equal(evaluateSite({ root, llms: { status: 200, text: "# Winkit" } }).every((c) => c.verdict === VERDICT.PASS), true);
  const missing = evaluateSite({ root: { status: 404 }, llms: { status: 404 } });
  assert.deepEqual(missing.map((c) => c.verdict), [VERDICT.FAIL, VERDICT.FAIL]);
  const hollow = evaluateSite({ root, llms: { status: 200, text: "not about the product" } });
  assert.equal(hollow.find((c) => c.id === "site:llms").verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateSite({}).every((c) => c.verdict === VERDICT.UNCERTAIN), true);
});

test("routes: 200 and 401/403 prove mounted; 404 and 5xx fail; no answer is unknown", () => {
  assert.equal(evaluateRoute("r", { status: 200 }).verdict, VERDICT.PASS);
  assert.equal(evaluateRoute("r", { status: 401 }).verdict, VERDICT.PASS);
  assert.equal(evaluateRoute("r", { status: 403 }).verdict, VERDICT.PASS);
  assert.equal(evaluateRoute("r", { status: 404 }).verdict, VERDICT.FAIL);
  assert.equal(evaluateRoute("r", { status: 500 }).verdict, VERDICT.FAIL);
  assert.equal(evaluateRoute("r", null).verdict, VERDICT.UNCERTAIN);
});

test("checklist aggregates honestly", () => {
  const health = { status: 200, json: { ok: true, version: "0.3.0", commit: "936e9ca16810", mode: "runner" } };
  const site = { root: { status: 200 }, llms: { status: 200, text: "Winkit docs" } };
  const routes = { computer: { status: 401 }, claude: { status: 401 } };
  const pass = buildReleaseChecklist({ expectedCommit: "936e9ca", health, site, routes });
  assert.equal(pass.verdict, VERDICT.PASS);
  assert.equal(pass.summary.pass, 5);
  assert.match(formatReleaseChecklist(pass), /release proof: PASS/);

  const missingRoute = buildReleaseChecklist({ expectedCommit: "936e9ca", health, site, routes: { computer: { status: 404 }, claude: { status: 401 } } });
  assert.equal(missingRoute.verdict, VERDICT.FAIL);

  const unknownCommit = buildReleaseChecklist({ expectedCommit: "unresolved", health, site, routes });
  assert.equal(unknownCommit.verdict, VERDICT.UNCERTAIN);
});

test("release plan names the exact deploy and verify commands", () => {
  const plan = planRelease({ mode: "repo", expectedCommit: "936e9ca16810", autoRollback: true });
  const ids = plan.map((s) => s.id);
  for (const id of ["preflight", "baseline", "snapshot-site", "record", "deploy-site", "deploy-daemon", "verify", "rollback-on-fail"]) assert.ok(ids.includes(id), id);
  assert.match(plan.find((s) => s.id === "deploy-daemon").command, /deploy winkit --mode repo/);
  assert.match(plan.find((s) => s.id === "verify").command, /936e9ca16810/);
  const noRollback = planRelease({});
  assert.equal(noRollback.some((s) => s.id === "rollback-on-fail"), false);
});

test("release records validate and rollback refuses to guess", () => {
  assert.equal(validateReleaseRecord(null).ok, false);
  assert.equal(validateReleaseRecord({ expectedCommit: "junk" }).ok, false);
  assert.equal(validateReleaseRecord({ expectedCommit: "936e9ca16810", previousCommit: "41b7907aa", mode: "repo" }).ok, true);

  const good = planRollback({ expectedCommit: "936e9ca16810", previousCommit: "41b7907aa", mode: "repo" });
  assert.equal(good.ok, true);
  assert.ok(good.steps.some((s) => s.id === "restore-site"));
  assert.ok(good.steps.some((s) => s.id === "restore-daemon"));
  assert.ok(good.steps.some((s) => s.id === "verify-rollback"));
  assert.match(good.steps.find((s) => s.id === "verify-rollback").command, /41b7907aa/);

  const branch = planRollback({ expectedCommit: "936e9ca16810", previousCommit: "41b7907aa", mode: "branch" });
  assert.match(branch.steps.find((s) => s.id === "restore-daemon").command, /git checkout 41b7907aa/);

  const noPrev = planRollback({ expectedCommit: "936e9ca16810", previousCommit: null, mode: "repo" });
  assert.equal(noPrev.ok, true);
  assert.match(noPrev.steps.find((s) => s.id === "restore-daemon").command, /MANUAL/);

  const bad = planRollback({ expectedCommit: "nope" });
  assert.equal(bad.ok, false);
  assert.equal(bad.steps.length, 0);
});

test("untrusted record/plan values are never echoed into errors or shell commands", () => {
  const secretish = "sk-live-do-not-print";
  const v = validateReleaseRecord({ expectedCommit: "936e9ca16810", mode: secretish });
  assert.equal(v.ok, false);
  assert.equal(v.errors.join(" ").includes(secretish), false);
  const plan = planRelease({ mode: `repo'; rm -rf /; echo '`, expectedCommit: "junk; rm -rf /" });
  const text = plan.map((s) => s.command).join("\n");
  assert.equal(text.includes("rm -rf /;"), false);
  assert.match(plan.find((s) => s.id === "deploy-daemon").command, /--mode repo/);
  assert.match(plan.find((s) => s.id === "verify").command, /<main-sha>/);
});
