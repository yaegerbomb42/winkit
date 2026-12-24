// Release-proof core: pure rules for verifying a Winkit deployment and for
// planning a release/rollback. No SSH, no network, no clock.
//
// The CLI (ops/scripts/vps.mjs) does the I/O; this module decides what the
// evidence means. Honesty rules match proof-core.mjs:
//   PASS       positive evidence
//   FAIL       the system answered and was wrong
//   UNCERTAIN  evidence missing/contradictory (never counted as success)
//   SKIP       does not apply here
import { VERDICT, aggregateVerdicts } from "./proof-core.mjs";

export const COMMIT_RE = /^[0-9a-f]{7,64}$/;

/** Lowercase hex or null. Never guesses a commit out of junk. */
export function normalizeCommit(value) {
  const v = String(value ?? "").trim().toLowerCase();
  return COMMIT_RE.test(v) ? v : null;
}

/**
 * Compare an expected commit with a deployed one. Short SHAs match their
 * full form (prefix in either direction), but empty/invalid never matches.
 */
export function commitsMatch(expected, actual) {
  const e = normalizeCommit(expected);
  const a = normalizeCommit(actual);
  if (!e || !a) return false;
  return e.startsWith(a) || a.startsWith(e);
}

const check = (id, verdict, detail, evidence) => ({
  id,
  verdict,
  detail,
  ...(evidence !== undefined ? { evidence } : {}),
});

/**
 * Evaluate GET /health evidence.
 * response = { status, json } | null (transport failure)
 */
export function evaluateHealth(response, { expectedCommit = null } = {}) {
  if (!response) return check("daemon:health", VERDICT.UNCERTAIN, "daemon health unreachable (no response)");
  if (response.status !== 200) {
    return check("daemon:health", VERDICT.FAIL, `daemon health HTTP ${response.status}`, { status: response.status });
  }
  const json = response.json || {};
  if (json.ok !== true) return check("daemon:health", VERDICT.FAIL, `daemon health is not ok: ${JSON.stringify(json).slice(0, 200)}`);
  const commit = normalizeCommit(json.commit);
  const version = json.version ?? "?";
  const mode = json.mode ?? "?";
  const base = { version, commit: json.commit ?? null, mode };
  if (!expectedCommit) {
    return check("daemon:health", VERDICT.PASS, `winkit ${version} ${mode} (commit ${json.commit ?? "unknown"})`, base);
  }
  const expected = normalizeCommit(expectedCommit);
  if (!expected) return check("daemon:health", VERDICT.UNCERTAIN, `expected commit ${JSON.stringify(expectedCommit)} is not a commit sha`);
  if (!commit) return check("daemon:health", VERDICT.UNCERTAIN, `daemon reports no commit (version ${version}); cannot verify ${expected.slice(0, 12)}`);
  if (!commitsMatch(expected, commit)) {
    return check("daemon:health", VERDICT.FAIL, `deployed commit ${commit.slice(0, 12)} != expected ${expected.slice(0, 12)}`, { ...base, expected });
  }
  return check("daemon:health", VERDICT.PASS, `winkit ${version} ${mode} at commit ${commit.slice(0, 12)} (matches expected)`, { ...base, expected });
}

/**
 * Markers that distinguish the current root UI from the pre-redeploy one.
 * The old live root already contains `computer-screen`, so that marker alone
 * proves nothing; the dashboard markers only exist in the apps/winkit export served at root (lane D; old root preserved at /welcome/).
 * A 200 root without every marker is the OLD UI still being served = FAIL,
 * never "site up, assume current".
 */
export const ROOT_UI_MARKERS = Object.freeze([
  "Agents with their own computer.",
  "#08090b",
  "/apps/winkit/_next/",
]);

export function missingRootMarkers(text) {
  const body = String(text || "");
  return ROOT_UI_MARKERS.filter((m) => !body.includes(m));
}

/** og.png: external tools probe the root alias; a 404 there hid for days. */
export function evaluateOg(og) {
  if (!og) return check("site:og", VERDICT.UNCERTAIN, "og.png unreachable (not probed or no response)");
  if (og.status !== 200) return check("site:og", VERDICT.FAIL, `og.png HTTP ${og.status} (expected 200)`, { status: og.status });
  if (!/image\/png/i.test(String(og.contentType || ""))) {
    return check("site:og", VERDICT.UNCERTAIN, `og.png 200 but content-type ${og.contentType || "?"} is not image/png`);
  }
  return check("site:og", VERDICT.PASS, "og.png 200 (image/png)", { status: 200 });
}

/**
 * Mission workspace. Source lives at apps/winkit/src/app/mission-workspace;
 * it is only live once the Pages export is REBUILT (apps/winkit/mission-
 * workspace/) and the site redeployed — a daemon/site redeploy of a stale
 * export keeps it 404. Accept either the root path or the export path, but
 * require the workspace marker so an SPA/404 fallback cannot fake a pass.
 * probes = [{ path, response }] or a single response.
 */
export function evaluateMissionWorkspace(probes) {
  const list = Array.isArray(probes) ? probes : [{ path: "/mission-workspace/", response: probes }];
  const answered = list.filter((p) => p.response);
  if (!answered.length) return check("site:mission-workspace", VERDICT.UNCERTAIN, "mission-workspace unreachable (not probed or no response)");
  for (const { path, response } of answered) {
    if (response.status === 200 && /mission workspace/i.test(String(response.text || ""))) {
      return check("site:mission-workspace", VERDICT.PASS, `mission-workspace 200 at ${path}`, { status: 200, path });
    }
  }
  const hollow = answered.find((p) => p.response.status === 200);
  if (hollow) {
    return check("site:mission-workspace", VERDICT.UNCERTAIN,
      `mission-workspace 200 at ${hollow.path} but no workspace marker (fallback page?)`, { status: 200, path: hollow.path });
  }
  const detail = answered.map((p) => `${p.path} HTTP ${p.response.status}`).join(", ");
  return check("site:mission-workspace", VERDICT.FAIL,
    `mission-workspace not live (${detail}); rebuild the apps/winkit export, then redeploy the site`);
}

/**
 * vmAttach is a VPS config flag (WINKIT_RUNNER_VM_ATTACH), default off.
 * health PASS + vmAttach:false does NOT prove a live VM screen, so it is
 * always reported: SKIP (visible, non-blocking) unless the operator passes
 * --expect-vm-attach, in which case false/missing is a FAIL.
 */
export function evaluateVmAttach(health, { expectVmAttach = false } = {}) {
  const value = health?.json?.vmAttach;
  if (value === true) return check("daemon:vm-attach", VERDICT.PASS, "vmAttach true (runner may attach a local VM)");
  if (expectVmAttach) {
    return check("daemon:vm-attach", VERDICT.FAIL,
      `vmAttach ${value === false ? "false" : "not reported"} but --expect-vm-attach was given (set WINKIT_RUNNER_VM_ATTACH=1 on the VPS runner)`);
  }
  return check("daemon:vm-attach", VERDICT.SKIP,
    `vmAttach ${value === false ? "false" : "not reported"} — computer flag off, live VM screen NOT proven by this check`);
}

/**
 * Evaluate the static site: root UI markers, llms.txt, og.png, mission.
 * root/llms/og = { status, text, contentType } | null; mission = probes.
 * profile "rollback": the previous state may predate the new surfaces, so
 * markers/og/mission are SKIP — rollback proof is "previous commit + root
 * and llms reachable again", not "previous state passes today's checklist".
 */
export function evaluateSite({ root, llms, og, mission } = {}, { profile = "release" } = {}) {
  const rollback = profile === "rollback";
  const out = [];
  if (!root) out.push(check("site:root", VERDICT.UNCERTAIN, "site root unreachable"));
  else if (root.status !== 200) out.push(check("site:root", VERDICT.FAIL, `site root HTTP ${root.status}`, { status: root.status }));
  else if (rollback) out.push(check("site:root", VERDICT.PASS, `site root 200 (${root.contentType || "html"}; UI markers not graded on rollback)`, { status: 200 }));
  else {
    const missing = missingRootMarkers(root.text);
    if (missing.length) {
      out.push(check("site:root", VERDICT.FAIL,
        `site root 200 but OLD UI (missing markers: ${missing.join(", ")}); redeploy the site from main`,
        { status: 200, missing }));
    } else {
      out.push(check("site:root", VERDICT.PASS, "site root 200 with dashboard markers (apps/winkit at /)", { status: 200 }));
    }
  }

  if (!llms) out.push(check("site:llms", VERDICT.UNCERTAIN, "llms.txt unreachable"));
  else if (llms.status !== 200) out.push(check("site:llms", VERDICT.FAIL, `llms.txt HTTP ${llms.status}`, { status: llms.status }));
  else if (!/winkit/i.test(String(llms.text || ""))) out.push(check("site:llms", VERDICT.UNCERTAIN, "llms.txt answered 200 but does not mention Winkit"));
  else out.push(check("site:llms", VERDICT.PASS, `llms.txt 200 (${String(llms.text).length} chars)`, { status: 200 }));

  if (rollback) {
    out.push(check("site:og", VERDICT.SKIP, "og.png not graded on rollback (previous state may predate it)"));
    out.push(check("site:mission-workspace", VERDICT.SKIP, "mission-workspace not graded on rollback"));
  } else {
    out.push(evaluateOg(og));
    out.push(evaluateMissionWorkspace(mission));
  }
  return out;
}

/**
 * Doctor's deploy-lag grade. A 200 /health hid an 83-commit lag because the
 * doctor only checked status. The deployed commit must match origin/main
 * (repo-mode release) or origin/winkit-source (branch flow); matching
 * neither is FAIL. Unresolvable local refs are UNCERTAIN, never PASS.
 * Returns a release-core check; the doctor maps verdict -> pass/warn/fail.
 */
export function evaluateDaemonLag(health, { mainCommit = null, sourceCommit = null } = {}) {
  if (!health) return check("winkit:commit", VERDICT.UNCERTAIN, "daemon health unreachable; deploy lag unknown");
  if (health.status !== 200) return check("winkit:commit", VERDICT.FAIL, `daemon health HTTP ${health.status}`, { status: health.status });
  const json = health.json || {};
  if (json.ok !== true) return check("winkit:commit", VERDICT.FAIL, "daemon health is not ok");
  const commit = normalizeCommit(json.commit);
  if (!commit) return check("winkit:commit", VERDICT.UNCERTAIN, "daemon reports no commit; deploy lag unknown");
  const main = normalizeCommit(mainCommit);
  const source = normalizeCommit(sourceCommit);
  if (!main && !source) return check("winkit:commit", VERDICT.UNCERTAIN, `daemon at ${commit.slice(0, 12)}; origin/main + origin/winkit-source unresolvable locally (git fetch first)`);
  if (main && commitsMatch(main, commit)) return check("winkit:commit", VERDICT.PASS, `daemon commit ${commit.slice(0, 12)} = origin/main`);
  if (source && commitsMatch(source, commit)) return check("winkit:commit", VERDICT.PASS, `daemon commit ${commit.slice(0, 12)} = origin/winkit-source (branch flow)`);
  const refs = [main && `main ${main.slice(0, 12)}`, source && `winkit-source ${source.slice(0, 12)}`].filter(Boolean).join(", ");
  return check("winkit:commit", VERDICT.FAIL, `DEPLOY LAG: daemon commit ${commit.slice(0, 12)} != ${refs}; redeploy (ops/REDEPLOY.md)`);
}

/**
 * Evaluate a daemon route probe.
 * response = { status, json, text } | null
 * 200 proves the route works; 401/403 proves it is mounted behind auth;
 * 404 proves it is missing; 5xx is a real failure; no response is unknown.
 */
export function evaluateRoute(id, response) {
  if (!response) return check(id, VERDICT.UNCERTAIN, `${id} unreachable`);
  if (response.status === 200) return check(id, VERDICT.PASS, `${id} 200 (mounted, authorized)`, { status: 200 });
  if (response.status === 401 || response.status === 403) return check(id, VERDICT.PASS, `${id} ${response.status} (mounted, auth required)`, { status: response.status });
  if (response.status === 404) return check(id, VERDICT.FAIL, `${id} 404 (route not mounted)`, { status: 404 });
  if (response.status >= 500) return check(id, VERDICT.FAIL, `${id} HTTP ${response.status}`, { status: response.status });
  return check(id, VERDICT.UNCERTAIN, `${id} unexpected HTTP ${response.status}`, { status: response.status });
}

/** Build the whole release checklist from collected evidence. */
export function buildReleaseChecklist({ expectedCommit = null, health = null, site = {}, routes = {}, expectVmAttach = false, profile = "release" } = {}) {
  const checks = [
    evaluateHealth(health, { expectedCommit }),
    evaluateVmAttach(health, { expectVmAttach: profile === "rollback" ? false : expectVmAttach }),
    ...evaluateSite(site, { profile }),
    evaluateRoute("daemon:vm-route", routes.computer),
    evaluateRoute("daemon:claude-route", routes.claude),
  ];
  const verdict = aggregateVerdicts(checks.map((c) => c.verdict));
  const summary = {
    pass: checks.filter((c) => c.verdict === VERDICT.PASS).length,
    fail: checks.filter((c) => c.verdict === VERDICT.FAIL).length,
    uncertain: checks.filter((c) => c.verdict === VERDICT.UNCERTAIN).length,
    skip: checks.filter((c) => c.verdict === VERDICT.SKIP).length,
  };
  return { verdict, expectedCommit: normalizeCommit(expectedCommit), checks, summary };
}

export function formatReleaseChecklist(result = {}) {
  const lines = [`release proof: ${result.verdict || VERDICT.UNCERTAIN}`];
  for (const c of result.checks || []) {
    lines.push(`  ${String(c.verdict).padEnd(9)} ${String(c.id).padEnd(22)} ${c.detail || ""}`.trimEnd());
  }
  const s = result.summary || {};
  lines.push(`  ${s.pass ?? 0} pass · ${s.fail ?? 0} fail · ${s.uncertain ?? 0} uncertain · ${s.skip ?? 0} skip`);
  return lines.join("\n");
}

/**
 * Plan a release as explicit operator commands. This is what `release
 * --dry-run` prints and what the docs quote; it never runs anything.
 */
export function planRelease({ mode = "repo", expectedCommit = "<main-sha>", autoRollback = false, site = true, daemon = true, healthUrl = "https://api.winkit.live/health" } = {}) {
  // Only allowlisted values are interpolated into printed shell commands.
  const safeMode = mode === "branch" ? "branch" : "repo";
  const sha = normalizeCommit(expectedCommit) || "<main-sha>";
  const steps = [
    { id: "one-operator", command: "ssh yaeger-vps 'ls -la ~/winkit-release/ 2>/dev/null; docker ps --format \"{{.Names}} {{.Status}}\"'", why: "ONE operator only: if a deploy.lock.d exists or another operator is mid-deploy, STOP and coordinate; never race a second deploy" },
    { id: "preflight", command: "git fetch origin main && git rev-parse origin/main && git status --porcelain", why: "resolve the commit that must be live; checkout must be clean and HEAD must equal it (release refuses otherwise)" },
    { id: "export-preflight", command: "test -f apps/winkit/mission-workspace/index.html && echo export-ok || echo STOP-export-stale", why: "mission-workspace is only live if the apps/winkit export was rebuilt; a stale export redeploys a 404 — rebuild+merge the export first, do not deploy around it" },
    { id: "baseline", command: `curl -fsS ${healthUrl}`, why: "record the currently deployed commit for rollback" },
    { id: "verify-before", command: `node ops/scripts/vps.mjs verify --expect-commit ${sha}`, why: "capture the before-state (expected FAIL while live lags main); save the output for the report" },
    { id: "snapshot-site", command: "ssh yaeger-vps 'sudo rm -rf ~/winkit-site-prev && sudo cp -a ~/puck-battle-arena/npm-data/site ~/winkit-site-prev'", why: "keep the previous static site" },
    { id: "record", command: `ssh yaeger-vps 'mkdir -p ~/winkit-release && cat > ~/winkit-release/last.json <<JSON\n{"expectedCommit":"${sha}","mode":"${safeMode}","sitePrev":"~/winkit-site-prev"}\nJSON'`, why: "persist what this release expects" },
  ];
  if (site) steps.push({ id: "deploy-site", command: "node ops/scripts/vps.mjs deploy site --mode repo", why: "publish the static site" });
  if (daemon) steps.push({ id: "deploy-daemon", command: `node ops/scripts/vps.mjs deploy winkit --mode ${safeMode}`, why: `rebuild the daemon (${safeMode} flow)` });
  steps.push({ id: "verify", command: `node ops/scripts/vps.mjs verify --expect-commit ${sha}`, why: "health commit = main, root VM-UI markers, llms.txt + og.png 200, mission-workspace, VM/Claude routes; vmAttach reported (add --expect-vm-attach only if the flag was deliberately enabled)" });
  steps.push({ id: "doctor", command: "node ops/scripts/vps.mjs doctor --public", why: "public surfaces + TLS; then screenshot winkit.live root (VM panel visible) — a 200 is not live proof" });
  if (autoRollback) steps.push({ id: "rollback-on-fail", command: "node ops/scripts/vps.mjs rollback", why: "restore the recorded previous state if verify fails" });
  return steps;
}

export function validateReleaseRecord(record) {
  const errors = [];
  if (!record || typeof record !== "object") errors.push("record is not an object");
  else {
    if (!normalizeCommit(record.previousCommit) && record.previousCommit != null) errors.push("previousCommit is not a commit sha");
    if (!normalizeCommit(record.expectedCommit)) errors.push("expectedCommit is missing or not a commit sha");
    // Never echo the record's mode value: a record file is untrusted input
    // and could carry a secret pasted into the wrong field.
    if (record.mode && !["repo", "branch"].includes(record.mode)) errors.push("unknown mode (expected repo or branch)");
    // Rollback restores a fixed snapshot path; a record naming another one
    // is not a record this tool wrote — refuse rather than rm/rsync it.
    if (record.sitePrev != null && record.sitePrev !== "~/winkit-site-prev") errors.push("sitePrev is not the recorded snapshot path");
  }
  return { ok: errors.length === 0, errors };
}

/** Plan a rollback from a release record. Refuses when the record is unusable. */
export function planRollback(record) {
  const v = validateReleaseRecord(record);
  if (!v.ok) return { ok: false, errors: v.errors, steps: [] };
  const prev = normalizeCommit(record.previousCommit);
  const steps = [
    { id: "restore-site", command: "ssh yaeger-vps 'sudo rsync -a --delete ~/winkit-site-prev/ ~/puck-battle-arena/npm-data/site/ && sudo chmod -R a+rX ~/puck-battle-arena/npm-data/site'", why: "put the previous static site back" },
  ];
  if (prev) {
    steps.push(
      record.mode === "branch"
        ? { id: "restore-daemon", command: `ssh yaeger-vps 'cd ~/winkit-runner-src && git checkout ${prev} && cd deploy/runner && docker compose up -d --build'`, why: `rebuild daemon at previous commit ${prev.slice(0, 12)}` }
        : { id: "restore-daemon", command: `rm -rf /tmp/winkit-prev && mkdir -p /tmp/winkit-prev && git archive ${prev} server/winkit | tar -x -C /tmp/winkit-prev && node ops/scripts/vps.mjs deploy winkit --mode repo --from /tmp/winkit-prev/server/winkit --sha ${prev}`, why: `rebuild daemon from previous commit ${prev.slice(0, 12)} (archive extracts to server/winkit under the temp dir)` },
      { id: "verify-rollback", command: `node ops/scripts/vps.mjs verify --expect-commit ${prev} --profile rollback`, why: "prove the previous commit is live again (new-surface checks SKIP: the old state may predate og/mission/new UI)" },
    );
  } else {
    steps.push({ id: "restore-daemon", command: "# MANUAL: no previous commit recorded; redeploy the last known good winkit-source commit", why: "cannot roll back what was never recorded" });
  }
  return { ok: true, errors: [], steps };
}
