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
 * Evaluate the static site root and llms.txt.
 * root/llms = { status, text, contentType } | null
 */
export function evaluateSite({ root, llms } = {}) {
  const out = [];
  if (!root) out.push(check("site:root", VERDICT.UNCERTAIN, "site root unreachable"));
  else if (root.status !== 200) out.push(check("site:root", VERDICT.FAIL, `site root HTTP ${root.status}`, { status: root.status }));
  else out.push(check("site:root", VERDICT.PASS, `site root 200 (${root.contentType || "html"})`, { status: 200 }));

  if (!llms) out.push(check("site:llms", VERDICT.UNCERTAIN, "llms.txt unreachable"));
  else if (llms.status !== 200) out.push(check("site:llms", VERDICT.FAIL, `llms.txt HTTP ${llms.status}`, { status: llms.status }));
  else if (!/winkit/i.test(String(llms.text || ""))) out.push(check("site:llms", VERDICT.UNCERTAIN, "llms.txt answered 200 but does not mention Winkit"));
  else out.push(check("site:llms", VERDICT.PASS, `llms.txt 200 (${String(llms.text).length} chars)`, { status: 200 }));
  return out;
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
export function buildReleaseChecklist({ expectedCommit = null, health = null, site = {}, routes = {} } = {}) {
  const checks = [
    evaluateHealth(health, { expectedCommit }),
    ...evaluateSite(site),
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
    { id: "preflight", command: "git fetch origin main && git rev-parse origin/main", why: "resolve the commit that must be live" },
    { id: "baseline", command: `curl -fsS ${healthUrl}`, why: "record the currently deployed commit for rollback" },
    { id: "snapshot-site", command: "ssh yaeger-vps 'sudo rm -rf ~/winkit-site-prev && sudo cp -a ~/puck-battle-arena/npm-data/site ~/winkit-site-prev'", why: "keep the previous static site" },
    { id: "record", command: `ssh yaeger-vps 'mkdir -p ~/winkit-release && cat > ~/winkit-release/last.json <<JSON\n{"expectedCommit":"${sha}","mode":"${safeMode}","sitePrev":"~/winkit-site-prev"}\nJSON'`, why: "persist what this release expects" },
  ];
  if (site) steps.push({ id: "deploy-site", command: "node ops/scripts/vps.mjs deploy site --mode repo", why: "publish the static site" });
  if (daemon) steps.push({ id: "deploy-daemon", command: `node ops/scripts/vps.mjs deploy winkit --mode ${safeMode}`, why: `rebuild the daemon (${safeMode} flow)` });
  steps.push({ id: "verify", command: `node ops/scripts/vps.mjs verify --expect-commit ${sha}`, why: "health commit, llms.txt, VM/Claude routes" });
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
        : { id: "restore-daemon", command: `git archive ${prev} server/winkit | tar -x -C /tmp/winkit-prev && node ops/scripts/vps.mjs deploy winkit --mode repo --from /tmp/winkit-prev`, why: `rebuild daemon from previous commit ${prev.slice(0, 12)}` },
      { id: "verify-rollback", command: `node ops/scripts/vps.mjs verify --expect-commit ${prev}`, why: "prove the rollback actually landed" },
    );
  } else {
    steps.push({ id: "restore-daemon", command: "# MANUAL: no previous commit recorded; redeploy the last known good winkit-source commit", why: "cannot roll back what was never recorded" });
  }
  return { ok: true, errors: [], steps };
}
