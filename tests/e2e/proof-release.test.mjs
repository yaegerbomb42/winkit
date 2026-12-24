// Release-proof rules: commit matching, evidence grading, and the release /
// rollback plans. Pure fixtures, no SSH, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCommit, commitsMatch, evaluateHealth, evaluateSite, evaluateRoute,
  buildReleaseChecklist, formatReleaseChecklist, planRelease, planRollback,
  validateReleaseRecord, evaluateOg, evaluateMissionWorkspace, evaluateVmAttach,
  evaluateDaemonLag, missingRootMarkers, ROOT_UI_MARKERS,
} from "../../ops/scripts/lib/release-core.mjs";

const NEW_ROOT = { status: 200, contentType: "text/html", text: `<meta name="theme-color" content="#08090b"><meta name="description" content="Agents with their own computer."><script src="/apps/winkit/_next/static/chunks/x.js"></script>` };
const OLD_ROOT = { status: 200, contentType: "text/html", text: `<title>Winkit — one task</title><div id="computer-screen" aria-label="Agent computer screen"></div>` };
const GOOD_SITE = {
  root: NEW_ROOT,
  llms: { status: 200, text: "# Winkit" },
  og: { status: 200, contentType: "image/png" },
  mission: [{ path: "/apps/winkit/mission-workspace/", response: { status: 200, text: "Winkit — Mission workspace" } }],
};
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

test("site: root markers, llms, og and mission are graded separately", () => {
  assert.equal(evaluateSite(GOOD_SITE).every((c) => c.verdict === VERDICT.PASS), true);
  const missing = evaluateSite({ root: { status: 404 }, llms: { status: 404 }, og: { status: 404 }, mission: [{ path: "/mission-workspace/", response: { status: 404 } }] });
  assert.deepEqual(missing.map((c) => c.verdict), [VERDICT.FAIL, VERDICT.FAIL, VERDICT.FAIL, VERDICT.FAIL]);
  const hollow = evaluateSite({ ...GOOD_SITE, llms: { status: 200, text: "not about the product" } });
  assert.equal(hollow.find((c) => c.id === "site:llms").verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateSite({}).every((c) => c.verdict === VERDICT.UNCERTAIN), true);
});

test("site root: 200 with the OLD UI is FAIL, not pass (computer-screen alone proves nothing)", () => {
  assert.deepEqual(missingRootMarkers(OLD_ROOT.text), ["Agents with their own computer.", "#08090b", "/apps/winkit/_next/"]);
  assert.deepEqual(missingRootMarkers(NEW_ROOT.text), []);
  assert.equal(ROOT_UI_MARKERS.length, 3);
  const old = evaluateSite({ ...GOOD_SITE, root: OLD_ROOT });
  assert.equal(old.find((c) => c.id === "site:root").verdict, VERDICT.FAIL);
  assert.match(old.find((c) => c.id === "site:root").detail, /OLD UI/);
});

test("og: 404 fails, wrong content-type is uncertain, png passes", () => {
  assert.equal(evaluateOg({ status: 404 }).verdict, VERDICT.FAIL);
  assert.equal(evaluateOg({ status: 200, contentType: "text/html" }).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateOg({ status: 200, contentType: "image/png" }).verdict, VERDICT.PASS);
  assert.equal(evaluateOg(null).verdict, VERDICT.UNCERTAIN);
});

test("mission-workspace: needs 200 + marker at root or export path; 404s fail with the export hint", () => {
  const both404 = evaluateMissionWorkspace([
    { path: "/mission-workspace/", response: { status: 404 } },
    { path: "/apps/winkit/mission-workspace/", response: { status: 404 } },
  ]);
  assert.equal(both404.verdict, VERDICT.FAIL);
  assert.match(both404.detail, /rebuild the apps\/winkit export/);
  const fallback = evaluateMissionWorkspace([{ path: "/mission-workspace/", response: { status: 200, text: "landing" } }]);
  assert.equal(fallback.verdict, VERDICT.UNCERTAIN);
  const good = evaluateMissionWorkspace([
    { path: "/mission-workspace/", response: { status: 404 } },
    { path: "/apps/winkit/mission-workspace/", response: { status: 200, text: "Mission workspace" } },
  ]);
  assert.equal(good.verdict, VERDICT.PASS);
  assert.equal(evaluateMissionWorkspace(null).verdict, VERDICT.UNCERTAIN);
});

test("vmAttach: reported always, SKIP by default, FAIL only when expected", () => {
  const off = { status: 200, json: { ok: true, vmAttach: false } };
  assert.equal(evaluateVmAttach(off).verdict, VERDICT.SKIP);
  assert.match(evaluateVmAttach(off).detail, /NOT proven/);
  assert.equal(evaluateVmAttach(off, { expectVmAttach: true }).verdict, VERDICT.FAIL);
  assert.equal(evaluateVmAttach({ json: { vmAttach: true } }, { expectVmAttach: true }).verdict, VERDICT.PASS);
  assert.equal(evaluateVmAttach(null, { expectVmAttach: true }).verdict, VERDICT.FAIL);
});

test("doctor lag: health 200 at an old commit is FAIL; main or winkit-source match passes", () => {
  const lagging = { status: 200, json: { ok: true, commit: "eb1ba908a591" } };
  const lag = evaluateDaemonLag(lagging, { mainCommit: "515b5976e870", sourceCommit: "8e45f2252deb" });
  assert.equal(lag.verdict, VERDICT.FAIL);
  assert.match(lag.detail, /DEPLOY LAG/);
  assert.equal(evaluateDaemonLag({ status: 200, json: { ok: true, commit: "515b5976e870" } }, { mainCommit: "515b5976" }).verdict, VERDICT.PASS);
  assert.equal(evaluateDaemonLag({ status: 200, json: { ok: true, commit: "8e45f2252deb" } }, { mainCommit: "515b5976", sourceCommit: "8e45f225" }).verdict, VERDICT.PASS);
  assert.equal(evaluateDaemonLag(lagging, {}).verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateDaemonLag(null, { mainCommit: "515b5976" }).verdict, VERDICT.UNCERTAIN);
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
  const health = { status: 200, json: { ok: true, version: "0.3.0", commit: "936e9ca16810", mode: "runner", vmAttach: false } };
  const routes = { computer: { status: 401 }, claude: { status: 401 } };
  const pass = buildReleaseChecklist({ expectedCommit: "936e9ca", health, site: GOOD_SITE, routes });
  assert.equal(pass.verdict, VERDICT.PASS);
  assert.equal(pass.summary.pass, 7);
  assert.equal(pass.summary.skip, 1); // vmAttach false: visible, non-blocking
  const vmExpected = buildReleaseChecklist({ expectedCommit: "936e9ca", health, site: GOOD_SITE, routes, expectVmAttach: true });
  assert.equal(vmExpected.verdict, VERDICT.FAIL);
  const oldUi = buildReleaseChecklist({ expectedCommit: "936e9ca", health, site: { ...GOOD_SITE, root: OLD_ROOT }, routes });
  assert.equal(oldUi.verdict, VERDICT.FAIL);
  assert.match(formatReleaseChecklist(pass), /release proof: PASS/);

  const missingRoute = buildReleaseChecklist({ expectedCommit: "936e9ca", health, site: GOOD_SITE, routes: { computer: { status: 404 }, claude: { status: 401 } } });
  assert.equal(missingRoute.verdict, VERDICT.FAIL);

  const unknownCommit = buildReleaseChecklist({ expectedCommit: "unresolved", health, site: GOOD_SITE, routes });

  // Rollback profile: previous state predates og/mission/new UI — those SKIP,
  // and the verdict rests on previous commit + root/llms reachable.
  const rolledBack = buildReleaseChecklist({
    expectedCommit: "936e9ca", health, routes, profile: "rollback",
    site: { root: OLD_ROOT, llms: { status: 200, text: "Winkit" }, og: { status: 404 }, mission: [{ path: "/mission-workspace/", response: { status: 404 } }] },
  });
  assert.equal(rolledBack.verdict, VERDICT.PASS);
  assert.equal(rolledBack.checks.find((c) => c.id === "site:og").verdict, VERDICT.SKIP);
  assert.equal(unknownCommit.verdict, VERDICT.UNCERTAIN);
});

test("release plan names the exact deploy and verify commands", () => {
  const plan = planRelease({ mode: "repo", expectedCommit: "936e9ca16810", autoRollback: true });
  const ids = plan.map((s) => s.id);
  for (const id of ["one-operator", "preflight", "export-preflight", "baseline", "verify-before", "snapshot-site", "record", "deploy-site", "deploy-daemon", "verify", "doctor", "rollback-on-fail"]) assert.ok(ids.includes(id), id);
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
  assert.match(good.steps.find((s) => s.id === "verify-rollback").command, /--profile rollback/);
  // Printed manual rollback must name the real extracted path + pin the sha.
  assert.match(good.steps.find((s) => s.id === "restore-daemon").command, /--from \/tmp\/winkit-prev\/server\/winkit --sha 41b7907aa/);
  assert.equal(validateReleaseRecord({ expectedCommit: "936e9ca16810", sitePrev: "/etc" }).ok, false);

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
