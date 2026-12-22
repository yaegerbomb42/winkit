// Step 81 — deploy and rollback perfection core: release manifests,
// canary rollouts with health gates, feature flags, rollback plans,
// winkit-source snapshot integrity, safe install one-liner.
//
// Gap this closes (measured on origin/main 2ae15d32): no deploy module
// existed (grep canary/featureFlag/deployService/snapshotIntegrity in
// server/winkit/daemon/ = 0; rollback appeared only scattered in
// self-mod/journal code). Deploys were operator-driven rsync/compose
// with no canary state machine, no flag system, no machine-checked
// rollback guard, and no manifest integrity check for the
// winkit-source snapshot or the install one-liner.
//
// Design: deterministic, in-memory, NO network and NO deploy
// execution — this core decides and records; a future wired executor
// (behind caller auth, approval-gated) acts on its verdicts. Health
// data below the gate's minimum samples is honest UNCERTAIN: the
// canary holds, it never promotes on thin data and never reports fake
// success. Error-budget or p95 breach auto-rolls-back to the previous
// known-good. Rollback across an irreversible migration is refused.
// Feature-flag bucketing is a deterministic subject hash (subjects are
// never stored), with kill switch and expiry/stale detection. Install
// commands are generated only in pinned + sha256-verified form;
// curl-pipe-shell is refused by the validator.
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam, integrity-hashed and fully re-validated;
// the hash is unkeyed, so restore is operator authority, equivalent
// to executeRollback — authenticate the caller, never expose raw).
// Health windows need caller idempotency keys to dedupe redelivery.
// Install-command validation checks pinned form, not hash authenticity.
// Health signals are caller-supplied aggregates — this core cannot
// verify they came from real telemetry (step 78). Actor/scope auth is
// the caller's job; scopeId here is an already-authenticated workspace
// scope. Bounds on every axis; hash-chained metadata audit.

import { createHash } from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const DEPLOY_LIMITS = Object.freeze({
  maxScopes: 100000,
  maxReleasesPerScope: 200,
  maxRolloutsPerScope: 200,
  maxFlagsPerScope: 500,
  maxStages: 10,
  maxSnapshotFiles: 5000,
  maxAuditEntries: 10000,
  maxIdempotencyEntries: 10000,
  maxNotesChars: 280,
  maxVersionChars: 64,
  maxFlagLifetimeMs: 63072000000, // 2 years: expiry must be real, not year-9999
  maxSnapshotContentChars: 16777216,
});

export const DEPLOY_CHANNELS = Object.freeze(["stable", "beta", "canary"]);

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FLAG_RE = /^[a-z][a-z0-9-]{0,63}$/;

export class DeployError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "DeployError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const hash = (s) => createHash("sha256").update(s).digest("hex");
const fail = (code, msg, extra) => { throw new DeployError(code, msg, extra); };
const validId = (v) => typeof v === "string" && ID_RE.test(v)
  && v !== "__proto__" && v !== "constructor" && v !== "prototype";
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;

export function validateReleaseManifest(m) {
  const bad = (msg) => fail("invalid_manifest", msg);
  if (!m || typeof m !== "object" || Array.isArray(m)) bad("manifest must be an object");
  // Capture each field exactly once: a getter must not swap values
  // between validation and storage.
  const { version, commit, artifactSha256, migrationIrreversible } = m;
  if (typeof version !== "string" || version.length > DEPLOY_LIMITS.maxVersionChars
      || !SEMVER_RE.test(version)) {
    bad("version must be pinned semver (no latest/range)");
  }
  if (typeof commit !== "string" || !COMMIT_RE.test(commit)) {
    bad("commit must be a full 40-hex SHA pin");
  }
  if (typeof artifactSha256 !== "string" || !SHA_RE.test(artifactSha256)) {
    bad("artifactSha256 must be 64-hex");
  }
  const channel = m.channel ?? "stable";
  if (!DEPLOY_CHANNELS.includes(channel)) bad(`channel must be one of ${DEPLOY_CHANNELS.join("/")}`);
  const schemaVersion = m.schemaVersion ?? 1;
  if (!isInt(schemaVersion, 0, 1000000)) bad("schemaVersion must be a non-negative integer");
  if (migrationIrreversible !== undefined && typeof migrationIrreversible !== "boolean") {
    bad("migrationIrreversible must be boolean");
  }
  if (m.notes !== undefined && typeof m.notes !== "string") bad("notes must be a string");
  const notes = m.notes === undefined ? ""
    : redactString(m.notes.slice(0, 8192)).slice(0, DEPLOY_LIMITS.maxNotesChars);
  return Object.freeze({ version, commit, artifactSha256, channel, schemaVersion,
    migrationIrreversible: migrationIrreversible === true, notes });
}

// Code-unit order, matching the default Array#sort for strings.
const byCodeUnit = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const isSafeSnapshotPath = (p) => typeof p === "string" && p.length > 0 && p.length <= 512
  && !p.startsWith("/") && !p.includes("\\") && !/[\u0000-\u001f\u007f]/.test(p)
  && p.split("/").every((seg) => seg !== ".." && seg !== "." && seg !== "");

function snapshotExpected(files, bad) {
  const expected = new Map();
  for (const f of files) {
    if (!f || typeof f !== "object" || !isSafeSnapshotPath(f.path)
        || typeof f.sha256 !== "string" || !SHA_RE.test(f.sha256)
        || expected.has(f.path)) bad("manifest entry invalid or duplicate");
    expected.set(f.path, f.sha256);
  }
  return expected;
}

function snapshotActual(actual, bad) {
  const seen = new Map();
  for (const f of actual) {
    if (!f || typeof f !== "object" || !isSafeSnapshotPath(f.path) || seen.has(f.path)) {
      bad("actual entry invalid or duplicate");
    }
    let digest;
    if (typeof f.content === "string"
        && f.content.length <= DEPLOY_LIMITS.maxSnapshotContentChars) digest = hash(f.content);
    else if (typeof f.sha256 === "string" && SHA_RE.test(f.sha256)) digest = f.sha256;
    else bad("actual entry needs bounded content or sha256");
    seen.set(f.path, digest);
  }
  return seen;
}

function snapshotDiff(expected, seen) {
  const mismatched = [], missing = [], extra = [];
  for (const [p, digest] of expected) {
    if (!seen.has(p)) missing.push(p);
    else if (seen.get(p) !== digest) mismatched.push(p);
  }
  for (const p of seen.keys()) if (!expected.has(p)) extra.push(p);
  return { mismatched, missing, extra };
}

// winkit-source snapshot integrity: manifest {commit, files:[{path,
// sha256, bytes?}]} vs actual entries [{path, content|sha256}].
// Returns Verified only when every file matches and nothing is extra.
export function verifySnapshotManifest(manifest, actual) {
  const bad = (msg) => fail("invalid_snapshot", msg);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) bad("manifest must be an object");
  if (typeof manifest.commit !== "string" || !COMMIT_RE.test(manifest.commit)) {
    bad("snapshot commit must be a full 40-hex SHA pin");
  }
  if (!Array.isArray(manifest.files) || manifest.files.length < 1
      || manifest.files.length > DEPLOY_LIMITS.maxSnapshotFiles) {
    // An empty manifest verifies nothing: never fake-green.
    bad(`files must be a non-empty array <= ${DEPLOY_LIMITS.maxSnapshotFiles}`);
  }
  if (!Array.isArray(actual) || actual.length > DEPLOY_LIMITS.maxSnapshotFiles) {
    bad(`actual must be an array <= ${DEPLOY_LIMITS.maxSnapshotFiles}`);
  }
  const expected = snapshotExpected(manifest.files, bad);
  const { mismatched, missing, extra } = snapshotDiff(expected, snapshotActual(actual, bad));
  const ok = !mismatched.length && !missing.length && !extra.length;
  return { state: ok ? "Verified" : "Failed", commit: manifest.commit,
    files: expected.size, mismatched: mismatched.toSorted(byCodeUnit),
    missing: missing.toSorted(byCodeUnit), extra: extra.toSorted(byCodeUnit) };
}

// Safe install one-liner: pinned version+commit, download to file,
// sha256 verified before execution. Never curl|sh.
export function installOneLiner({ version, commit, artifactSha256, baseUrl } = {}) {
  const bad = (msg) => fail("invalid_install", msg);
  if (typeof version !== "string" || version.length > DEPLOY_LIMITS.maxVersionChars
      || !SEMVER_RE.test(version)) bad("version must be pinned semver");
  if (typeof commit !== "string" || !COMMIT_RE.test(commit)) bad("commit must be a full 40-hex SHA pin");
  if (typeof artifactSha256 !== "string" || !SHA_RE.test(artifactSha256)) {
    bad("artifactSha256 required — unpinned/unverified install refused");
  }
  if (typeof baseUrl !== "string") bad("baseUrl must be a valid URL");
  let url;
  try { url = new URL(baseUrl); } catch { bad("baseUrl must be a valid URL"); }
  if (url.search || url.hash) bad("baseUrl must not carry a query or fragment");
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    bad("baseUrl must be https (http loopback only)");
  }
  if (url.username || url.password) bad("baseUrl must not carry credentials");
  if (/[\s'"`$\\;|&<>()]/.test(baseUrl)) bad("baseUrl contains shell metacharacters");
  let base = baseUrl;
  while (base.endsWith("/")) base = base.slice(0, -1);
  return `curl -fsSL '${base}/releases/${version}/install.sh' -o /tmp/winkit-install.sh`
    + ` && echo '${artifactSha256}  /tmp/winkit-install.sh' | sha256sum -c -`
    + ` && sh /tmp/winkit-install.sh --version ${version} --commit ${commit}`;
}

export function validateInstallCommand(cmd) {
  const bad = (msg) => fail("unsafe_install", msg);
  if (typeof cmd !== "string" || !cmd || cmd.length > 4096) bad("command must be a bounded string");
  // Form check only: a Verified verdict means pinned + hash-checked
  // shape, never that the hash/host is authentic (caller's trust root).
  if (/[\n\r;`<>]/.test(cmd) || cmd.includes("$(") || cmd.includes("||")
      || /\beval\b/.test(cmd) || /\bwget\b/.test(cmd)) {
    bad("install command contains shell constructs outside the pinned form");
  }
  // The only permitted pipe feeds the hash checker (echo '<sha>  file'
  // | sha256sum -c -). Pipe-to-interpreter in any spelling is refused.
  for (const m of cmd.matchAll(/\|\s*(\S+)/g)) {
    if (m[1] !== "sha256sum" && m[1] !== "shasum") {
      bad("curl-pipe-shell refused: download, verify hash, then run");
    }
  }
  if (!/[a-f0-9]{64}/.test(cmd)) bad("install command must pin a full sha256");
  const checkAt = cmd.search(/sha256sum\s+-c\b|shasum\s+-a\s+256\s+-c\b/);
  if (checkAt < 0) bad("install command must verify a pinned sha256 before executing");
  const runAt = cmd.search(/(?:^|&&\s*)(?:sh|bash|zsh)\s+\S/);
  if (runAt >= 0 && runAt < checkAt) bad("install command executes before hash verification");
  if (!/--version\s+(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(\s|$)/.test(cmd)) {
    bad("install command must pin --version semver");
  }
  if (!/--commit\s+[a-f0-9]{40}(\s|$)/.test(cmd)) {
    bad("install command must pin --commit to a full 40-hex SHA");
  }
  if (/latest/.test(cmd)) bad("install command must not reference latest");
  return { state: "Verified" };
}

const validStages = (stages) => Array.isArray(stages) && stages.length >= 1
  && stages.length <= DEPLOY_LIMITS.maxStages
  && !stages.some((p, i) => !isInt(p, 1, 100) || (i > 0 && p <= stages[i - 1]))
  && stages.at(-1) === 100;

const validHealthGate = (g) => Boolean(g) && isInt(g.minSamples, 1, 100000000)
  && isInt(g.maxErrorRateBps, 0, 10000) && isInt(g.maxP95Ms, 1, 3600000);

// Snapshot restore re-validation, split out of restore() so each piece
// stays simple. Every helper throws via bad() on the first defect.
const AUDIT_EVENTS = new Set(["release.register", "rollout.start", "rollout.uncertain",
  "rollout.auto_rollback", "rollout.promote_stage", "rollout.promoted", "rollout.abort",
  "flag.define", "flag.kill_switch", "rollback.execute", "snapshot.restore"]);
const AUDIT_KEYS = new Set(["at", "event", "prev", "hash", "version", "commit", "rolloutId",
  "stagePct", "samples", "rolloutPct", "reason", "errorRateBps", "p95Ms", "restoredVersion", "key", "on",
  "fromVersion", "toVersion", "releases", "flags"]);
const SNAPSHOT_KEYS = new Set(["scopeId", "releases", "rollouts", "flags", "currentVersion",
  "previousKnownGoodVersion", "audit", "auditAnchor"]);
const validTime = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 4102444800000; // <= 2100

function assertSnapshotShape(body, bad) {
  if (Object.keys(body).some((k) => !SNAPSHOT_KEYS.has(k))) bad("snapshot shape/bounds invalid");
  if (!Array.isArray(body.releases) || body.releases.length > DEPLOY_LIMITS.maxReleasesPerScope
      || !Array.isArray(body.rollouts) || body.rollouts.length > DEPLOY_LIMITS.maxRolloutsPerScope
      || !Array.isArray(body.flags) || body.flags.length > DEPLOY_LIMITS.maxFlagsPerScope
      || !Array.isArray(body.audit) || body.audit.length > DEPLOY_LIMITS.maxAuditEntries
      || typeof body.auditAnchor !== "string" || body.auditAnchor.length > 64) {
    bad("snapshot shape/bounds invalid");
  }
}

function restoreReleases(body, bad) {
  const releases = new Map();
  for (const r of body.releases) {
    let m;
    try { m = validateReleaseManifest(r); } catch { bad("release shape"); }
    if (releases.has(m.version) || !validTime(r.registeredAt)) bad("release shape");
    releases.set(m.version, { ...m, registeredAt: r.registeredAt });
  }
  for (const v of [body.currentVersion, body.previousKnownGoodVersion]) {
    if (v !== null && !releases.has(v)) bad("current/known-good not in releases");
  }
  if (body.currentVersion !== null
      && body.currentVersion === body.previousKnownGoodVersion) {
    bad("current and known-good must differ");
  }
  return releases;
}

function restoreRolloutRecord(r, releases) {
  return { rolloutId: r.rolloutId, version: r.version,
    stages: [...r.stages], stageIndex: r.stageIndex, stagePct: r.stagePct,
    state: r.state, reason: r.reason,
    healthGate: { ...r.healthGate },
    fromVersion: r.fromVersion, startedAt: r.startedAt, updatedAt: r.updatedAt };
}

function restoreRollouts(body, releases, bad) {
  const rollouts = new Map();
  let active = 0;
  for (const r of body.rollouts) {
    if (!r || typeof r !== "object" || !validId(r.rolloutId) || rollouts.has(r.rolloutId)
        || !releases.has(r.version)
        || !["canary", "UNCERTAIN", "promoted", "rolled_back", "aborted"].includes(r.state)
        || !validStages(r.stages)
        || !isInt(r.stageIndex, 0, r.stages.length - 1)
        || r.stagePct !== r.stages[r.stageIndex]
        || !validHealthGate(r.healthGate)
        || !(r.reason === null || ["insufficient_samples", "error_budget", "p95_budget",
             "operator_abort", "rollback", "irreversible_migration"].includes(r.reason))
        || !(r.fromVersion === null || releases.has(r.fromVersion))
        || !validTime(r.startedAt) || !validTime(r.updatedAt)) bad("rollout shape");
    if (r.state === "canary" || r.state === "UNCERTAIN") active += 1;
    rollouts.set(r.rolloutId, restoreRolloutRecord(r, releases));
  }
  if (active > 1) bad("multiple active rollouts");
  return rollouts;
}

function restoreFlags(body, bad) {
  const flags = new Map();
  for (const f of body.flags) {
    if (!f || typeof f !== "object" || typeof f.key !== "string" || !FLAG_RE.test(f.key)
        || flags.has(f.key) || !isInt(f.rolloutPct, 0, 100)
        || typeof f.defaultValue !== "boolean" || typeof f.killSwitch !== "boolean"
        || !validTime(f.expiresAt) || !validTime(f.createdAt)) bad("flag shape");
    flags.set(f.key, { key: f.key, rolloutPct: f.rolloutPct,
      defaultValue: f.defaultValue, expiresAt: f.expiresAt,
      killSwitch: f.killSwitch, createdAt: f.createdAt });
  }
  return flags;
}

function verifyAuditChain(body, bad) {
  let prev = body.auditAnchor;
  for (const e of body.audit) {
    if (!e || typeof e !== "object" || Array.isArray(e) || e.prev !== prev
        || typeof e.hash !== "string" || !AUDIT_EVENTS.has(e.event) || !validTime(e.at)
        || Object.keys(e).some((k) => !AUDIT_KEYS.has(k))
        || Object.values(e).some((v) => !(v === null || typeof v === "boolean"
             || (typeof v === "number" && Number.isFinite(v))
             || (typeof v === "string" && v.length <= 128)))) bad("audit chain");
    const { hash: h, ...rest } = e;
    if (hash(JSON.stringify(rest)) !== h) bad("audit chain");
    prev = h;
  }
}

export class DeployService {
  #now;
  #scopes = new Map();

  constructor({ now = () => Date.now() } = {}) { this.#now = now; }

  #tick() {
    const t = typeof this.#now === "function" ? this.#now() : NaN;
    if (!Number.isFinite(t)) fail("invalid_clock", "clock must return a finite timestamp");
    return t;
  }

  #scope(scopeId, create = false) {
    if (!validId(scopeId)) fail("invalid_scope", "scopeId must match [A-Za-z0-9._-], 1-128 chars");
    let s = this.#scopes.get(scopeId);
    if (!s && create) {
      if (this.#scopes.size >= DEPLOY_LIMITS.maxScopes) fail("capacity", "scope capacity");
      s = { releases: new Map(), rollouts: new Map(), flags: new Map(),
            currentVersion: null, previousKnownGoodVersion: null,
            idempotency: new Map(), audit: [], auditAnchor: "genesis" };
      this.#scopes.set(scopeId, s);
    }
    return s ?? null;
  }

  #audit(s, event, fields) {
    const prev = s.audit.length ? s.audit.at(-1).hash : s.auditAnchor;
    const entry = { at: this.#tick(), event, ...fields, prev };
    entry.hash = hash(JSON.stringify(entry));
    s.audit.push(entry);
    if (s.audit.length > DEPLOY_LIMITS.maxAuditEntries) {
      const dropped = s.audit.splice(0, s.audit.length - DEPLOY_LIMITS.maxAuditEntries);
      s.auditAnchor = dropped.at(-1).hash;
    }
  }

  #idem(s, key, fingerprint) {
    if (key === undefined) return null;
    if (!validId(key)) fail("invalid_idempotency_key", "idempotencyKey must be a bounded id");
    const prior = s.idempotency.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        fail("idempotency_conflict", "idempotencyKey reused with a different payload");
      }
      return { ...structuredClone(prior.result), duplicate: true };
    }
    return null;
  }

  #remember(s, key, fingerprint, result) {
    if (key === undefined) return;
    if (s.idempotency.size >= DEPLOY_LIMITS.maxIdempotencyEntries) {
      s.idempotency.delete(s.idempotency.keys().next().value);
    }
    s.idempotency.set(key, { fingerprint, result: structuredClone(result) });
  }

  registerRelease(scopeId, manifest, { idempotencyKey } = {}) {
    const m = validateReleaseManifest(manifest); // junk must not burn scope capacity
    if (idempotencyKey !== undefined && !validId(idempotencyKey)) {
      fail("invalid_idempotency_key", "idempotencyKey must be a bounded id");
    }
    this.#tick();
    const s = this.#scope(scopeId, true);
    const fp = hash(JSON.stringify(m));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (s.releases.has(m.version)) {
      fail("release_conflict", `version ${m.version} already registered (immutable)`);
    }
    if (s.releases.size >= DEPLOY_LIMITS.maxReleasesPerScope) fail("release_limit", "release limit reached");
    const rec = { ...m, registeredAt: this.#tick() };
    s.releases.set(m.version, rec);
    this.#audit(s, "release.register", { version: m.version, commit: m.commit });
    const result = { ...rec, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  listReleases(scopeId) {
    const s = this.#scope(scopeId);
    return s ? [...s.releases.values()].map((r) => ({ ...r })) : [];
  }

  currentRelease(scopeId) {
    const s = this.#scope(scopeId);
    return s?.currentVersion ? { ...s.releases.get(s.currentVersion) } : null;
  }

  previousKnownGood(scopeId) {
    const s = this.#scope(scopeId);
    return s?.previousKnownGoodVersion ? { ...s.releases.get(s.previousKnownGoodVersion) } : null;
  }

  startRollout(scopeId, { rolloutId, version, stages, healthGate } = {}) {
    if (!validId(rolloutId)) fail("invalid_rollout", "rolloutId must be a bounded id");
    if (!Array.isArray(stages) || stages.length < 1 || stages.length > DEPLOY_LIMITS.maxStages
        || stages.some((p, i) => !isInt(p, 1, 100) || (i > 0 && p <= stages[i - 1]))
        || stages.at(-1) !== 100) {
      fail("invalid_rollout", "stages must be strictly increasing percents ending at 100");
    }
    const g = healthGate ?? {};
    if (!isInt(g.minSamples, 1, 100000000) || !isInt(g.maxErrorRateBps, 0, 10000)
        || !isInt(g.maxP95Ms, 1, 3600000)) {
      fail("invalid_rollout", "healthGate needs integer minSamples/maxErrorRateBps/maxP95Ms");
    }
    const s = this.#scope(scopeId); // no creation: unknown scope has no releases
    if (!s?.releases.has(version)) fail("unknown_release", "version not registered");
    // A rollout is a deploy: it must not bypass the rollback guard by
    // canarying a lower-schema release over an irreversible migration.
    const current = s.currentVersion ? s.releases.get(s.currentVersion) : null;
    const target = s.releases.get(version);
    if (current?.migrationIrreversible && target.schemaVersion < current.schemaVersion) {
      fail("irreversible_migration",
        "rollout to a lower schema across an irreversible migration refused");
    }
    if (s.rollouts.has(rolloutId)) fail("rollout_exists", `rollout ${rolloutId} already exists`);
    if ([...s.rollouts.values()].some((r) => r.state === "canary" || r.state === "UNCERTAIN")) {
      fail("rollout_active", "another rollout is already active in this scope");
    }
    if (s.rollouts.size >= DEPLOY_LIMITS.maxRolloutsPerScope) fail("rollout_limit", "rollout limit reached");
    const rec = { rolloutId, version, stages: [...stages], stageIndex: 0,
      stagePct: stages[0], state: "canary", reason: null,
      healthGate: { minSamples: g.minSamples, maxErrorRateBps: g.maxErrorRateBps, maxP95Ms: g.maxP95Ms },
      fromVersion: s.currentVersion, startedAt: this.#tick(), updatedAt: this.#tick() };
    s.rollouts.set(rolloutId, rec);
    this.#audit(s, "rollout.start", { rolloutId, version, stagePct: rec.stagePct });
    return { ...rec, stages: [...rec.stages], healthGate: { ...rec.healthGate } };
  }

  #rolloutView(r) { return { ...r, stages: [...r.stages], healthGate: { ...r.healthGate } }; }

  recordHealth(scopeId, rolloutId, { samples, errors, p95Ms } = {}, { idempotencyKey } = {}) {
    const s = this.#scope(scopeId);
    const r = s?.rollouts.get(rolloutId);
    if (!r) fail("unknown_rollout", "rollout not found");
    if (!isInt(samples, 0, 1000000000) || !isInt(errors, 0, 1000000000)
        || errors > samples || !isInt(p95Ms, 1, 3600000)) {
      // p95Ms 0 with samples is missing data, not perfect latency.
      fail("invalid_health", "samples/errors/p95Ms must be bounded integers, errors <= samples, p95Ms >= 1");
    }
    // Duplicate health delivery must not advance another stage:
    // callers pass an idempotency key per health window.
    const fp = hash(JSON.stringify({ op: "health", rolloutId, samples, errors, p95Ms }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    if (r.state !== "canary" && r.state !== "UNCERTAIN") {
      fail("rollout_closed", `rollout is ${r.state}`);
    }
    r.updatedAt = this.#tick();
    if (samples < r.healthGate.minSamples) {
      r.state = "UNCERTAIN"; r.reason = "insufficient_samples";
      this.#audit(s, "rollout.uncertain", { rolloutId, samples });
      const view = this.#rolloutView(r);
      this.#remember(s, idempotencyKey, fp, view);
      return view;
    }
    // Exact comparison, never floored: 1 error in 100k samples still
    // breaches a 0-bps budget.
    const errorRateBps = Math.ceil((errors * 10000) / samples);
    let breach = null;
    if (errors * 10000 > r.healthGate.maxErrorRateBps * samples) breach = "error_budget";
    else if (p95Ms > r.healthGate.maxP95Ms) breach = "p95_budget";
    if (breach) {
      r.state = "rolled_back"; r.reason = breach;
      // currentVersion never moved during canary, so known-good stands.
      this.#audit(s, "rollout.auto_rollback", { rolloutId, version: r.version,
        reason: breach, errorRateBps, p95Ms, restoredVersion: s.currentVersion });
      const view = this.#rolloutView(r);
      this.#remember(s, idempotencyKey, fp, view);
      return view;
    }
    // Promotion-time recheck (state may have been restored): never
    // promote a lower schema over an irreversible migration.
    const currentRec = s.currentVersion ? s.releases.get(s.currentVersion) : null;
    const targetRec = s.releases.get(r.version);
    if (r.stageIndex === r.stages.length - 1 && currentRec?.migrationIrreversible
        && targetRec.schemaVersion < currentRec.schemaVersion) {
      r.state = "rolled_back"; r.reason = "irreversible_migration";
      this.#audit(s, "rollout.auto_rollback", { rolloutId, version: r.version,
        reason: "irreversible_migration", errorRateBps, p95Ms,
        restoredVersion: s.currentVersion });
      const view = this.#rolloutView(r);
      this.#remember(s, idempotencyKey, fp, view);
      return view;
    }
    r.reason = null;
    if (r.stageIndex < r.stages.length - 1) {
      r.stageIndex += 1; r.stagePct = r.stages[r.stageIndex]; r.state = "canary";
      this.#audit(s, "rollout.promote_stage", { rolloutId, stagePct: r.stagePct });
    } else {
      r.state = "promoted";
      if (s.currentVersion && s.currentVersion !== r.version) {
        s.previousKnownGoodVersion = s.currentVersion;
      }
      s.currentVersion = r.version;
      this.#audit(s, "rollout.promoted", { rolloutId, version: r.version });
    }
    const view = this.#rolloutView(r);
    this.#remember(s, idempotencyKey, fp, view);
    return view;
  }

  abortRollout(scopeId, rolloutId) {
    const s = this.#scope(scopeId);
    const r = s?.rollouts.get(rolloutId);
    if (!r) fail("unknown_rollout", "rollout not found");
    if (r.state !== "canary" && r.state !== "UNCERTAIN") {
      return { ...this.#rolloutView(r), duplicate: true };
    }
    r.state = "aborted"; r.reason = "operator_abort"; r.updatedAt = this.#tick();
    this.#audit(s, "rollout.abort", { rolloutId, version: r.version });
    return { ...this.#rolloutView(r), duplicate: false };
  }

  defineFlag(scopeId, { key, rolloutPct = 0, defaultValue = false, expiresAt } = {}) {
    if (typeof key !== "string" || !FLAG_RE.test(key)) {
      fail("invalid_flag", "key must match [a-z][a-z0-9-]{0,63}");
    }
    if (!isInt(rolloutPct, 0, 100)) fail("invalid_flag", "rolloutPct must be an integer 0-100");
    if (typeof defaultValue !== "boolean") fail("invalid_flag", "defaultValue must be boolean");
    if (!Number.isSafeInteger(expiresAt) || expiresAt < 0
        || expiresAt > this.#tick() + DEPLOY_LIMITS.maxFlagLifetimeMs) {
      fail("invalid_flag", "expiresAt required within the flag lifetime bound — flags must not live forever");
    }
    const s = this.#scope(scopeId, true); // junk must not burn scope capacity
    if (s.flags.has(key)) fail("flag_exists", `flag ${key} already defined`);
    if (s.flags.size >= DEPLOY_LIMITS.maxFlagsPerScope) fail("flag_limit", "flag limit reached");
    const rec = { key, rolloutPct, defaultValue, expiresAt,
      killSwitch: false, createdAt: this.#tick() };
    s.flags.set(key, rec);
    this.#audit(s, "flag.define", { key, rolloutPct });
    return { ...rec };
  }

  setKillSwitch(scopeId, key, on) {
    const s = this.#scope(scopeId);
    const f = s?.flags.get(key);
    if (!f) fail("unknown_flag", "flag not found");
    if (typeof on !== "boolean") fail("invalid_flag", "kill switch value must be boolean");
    if (f.killSwitch === on) return { ...f, duplicate: true }; // no audit flooding on no-op
    f.killSwitch = on;
    this.#audit(s, "flag.kill_switch", { key, on });
    return { ...f };
  }

  evaluateFlag(scopeId, key, subjectId) {
    const s = this.#scope(scopeId);
    const f = s?.flags.get(key);
    if (!f) return { key: String(key).slice(0, 64), value: null, state: "UNCERTAIN", reason: "unknown_flag" };
    if (typeof subjectId !== "string" || !subjectId || subjectId.length > 256) {
      fail("invalid_subject", "subjectId must be a non-empty string <=256 chars");
    }
    // Deterministic bucket; the subject itself is never stored/logged.
    const bucket = Number.parseInt(hash(`${key}:${subjectId}`).slice(0, 8), 16) % 10000;
    if (f.killSwitch) return { key, value: f.defaultValue, state: "Verified", reason: "kill_switch", bucket };
    if (this.#tick() >= f.expiresAt) {
      return { key, value: f.defaultValue, state: "Degraded", reason: "expired", bucket };
    }
    const on = bucket < f.rolloutPct * 100;
    return { key, value: on ? !f.defaultValue : f.defaultValue,
      state: "Verified", reason: on ? "rollout_bucket" : "default", bucket };
  }

  staleFlags(scopeId) {
    const s = this.#scope(scopeId);
    if (!s) return [];
    const now = this.#tick();
    return [...s.flags.values()].filter((f) => now >= f.expiresAt)
      .map((f) => ({ ...f, staleForMs: now - f.expiresAt }));
  }

  planRollback(scopeId, { toVersion } = {}) {
    const s = this.#scope(scopeId);
    if (!s?.currentVersion) {
      return { state: "UNCERTAIN", reason: "no_current_release", toVersion: null };
    }
    const target = toVersion ?? s.previousKnownGoodVersion;
    if (!target) return { state: "UNCERTAIN", reason: "no_known_good", toVersion: null };
    if (target === s.currentVersion) {
      return { state: "ready", reason: "already_at_target", fromVersion: s.currentVersion, toVersion: target };
    }
    const targetRec = s.releases.get(target);
    if (!targetRec) fail("unknown_release", "version not registered");
    const currentRec = s.releases.get(s.currentVersion);
    if (currentRec.migrationIrreversible && targetRec.schemaVersion < currentRec.schemaVersion) {
      fail("irreversible_migration",
        `rollback ${s.currentVersion} (schema ${currentRec.schemaVersion}, irreversible) -> ${target} (schema ${targetRec.schemaVersion}) refused`);
    }
    return { state: "ready", fromVersion: s.currentVersion, toVersion: target,
      schemaFrom: currentRec.schemaVersion, schemaTo: targetRec.schemaVersion };
  }

  executeRollback(scopeId, { toVersion, idempotencyKey } = {}) {
    if (idempotencyKey !== undefined && !validId(idempotencyKey)) {
      fail("invalid_idempotency_key", "idempotencyKey must be a bounded id");
    }
    const s = this.#scope(scopeId); // never create a scope to fail in it
    if (!s) fail("rollback_uncertain", "rollback not ready: no_current_release",
      { reason: "no_current_release" });
    const fp = hash(JSON.stringify({ op: "rollback", toVersion: toVersion ?? null }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    const plan = this.planRollback(scopeId, { toVersion });
    if (plan.state !== "ready") {
      fail("rollback_uncertain", `rollback not ready: ${plan.reason}`, { reason: plan.reason });
    }
    const fromVersion = s.currentVersion;
    if (plan.toVersion !== fromVersion) {
      for (const r of s.rollouts.values()) {
        if (r.state === "canary" || r.state === "UNCERTAIN") {
          r.state = "aborted"; r.reason = "rollback"; r.updatedAt = this.#tick();
        }
      }
      s.previousKnownGoodVersion = fromVersion;
      s.currentVersion = plan.toVersion;
      this.#audit(s, "rollback.execute", { fromVersion, toVersion: plan.toVersion });
    }
    const result = { state: "rolled_back", fromVersion, toVersion: plan.toVersion,
      duplicate: plan.toVersion === fromVersion };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  auditLog(scopeId) {
    const s = this.#scope(scopeId);
    return s ? s.audit.map((e) => ({ ...e })) : [];
  }

  snapshot(scopeId) {
    const s = this.#scope(scopeId);
    if (!s) fail("unknown_scope", `scope ${scopeId} not found`);
    const body = { scopeId,
      releases: [...s.releases.values()].map((r) => ({ ...r })),
      rollouts: [...s.rollouts.values()].map((r) => this.#rolloutView(r)),
      flags: [...s.flags.values()].map((f) => ({ ...f })),
      currentVersion: s.currentVersion,
      previousKnownGoodVersion: s.previousKnownGoodVersion,
      audit: s.audit.map((e) => ({ ...e })), auditAnchor: s.auditAnchor };
    return { ...body, integrity: hash(JSON.stringify(body)) };
  }

  restore(scopeId, snap) {
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
      fail("snapshot_integrity", "snapshot must be an object");
    }
    // Clone first: getters fire once, caller objects never alias state.
    // Restore is operator authority (unkeyed hash = corruption check,
    // not authenticity): the caller must be authenticated as such.
    try { snap = structuredClone(snap); } catch {
      fail("snapshot_integrity", "snapshot must be cloneable data");
    }
    if (snap.scopeId !== scopeId) fail("snapshot_scope", "snapshot belongs to a different scope");
    const { integrity, ...body } = snap;
    if (typeof integrity !== "string" || hash(JSON.stringify(body)) !== integrity) {
      fail("snapshot_integrity", "snapshot integrity hash mismatch");
    }
    // Integrity is an unkeyed hash (corruption check, not authenticity):
    // re-validate every record through the same validators as live writes.
    const bad = (m) => fail("snapshot_integrity", m);
    assertSnapshotShape(body, bad);
    const releases = restoreReleases(body, bad);
    const rollouts = restoreRollouts(body, releases, bad);
    const flags = restoreFlags(body, bad);
    verifyAuditChain(body, bad); // verify audit hash chain before trusting it
    const s = this.#scope(scopeId, true);
    s.releases = releases; s.rollouts = rollouts; s.flags = flags;
    s.currentVersion = body.currentVersion;
    s.previousKnownGoodVersion = body.previousKnownGoodVersion;
    s.audit = body.audit.map((e) => ({ ...e }));
    s.auditAnchor = body.auditAnchor;
    s.idempotency = new Map(); // keys do not survive restore; state guards writes
    this.#audit(s, "snapshot.restore", { releases: releases.size, flags: flags.size });
    return { releases: releases.size, flags: flags.size, currentVersion: s.currentVersion };
  }
}
