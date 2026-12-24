import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tmp } from "./helpers.mjs";

const machines = await import("../src/lib/machines.ts");
const version = await import("../shared/version.mjs");
const install = await import("../scripts/install.mjs");
const doctor = await import("../scripts/doctor.mjs");
const service = await import("../scripts/local-service.mjs");
const bundle = await import("../scripts/workspace-bundle.mjs");

const ROOT = process.cwd();
const node = process.execPath;
const step = (plan, id) => plan.steps.find((s) => s.id === id);

/* ───────────────────────── setup wizard ───────────────────────── */

test("setup wizard recommends the install script, not dev commands", () => {
  for (const os of ["macos", "linux"]) {
    const cmd = machines.setupCommand(os);
    assert.match(cmd, /install\.sh/);
    assert.match(cmd, /curl -fsSL/);
    assert.doesNotMatch(cmd, /npm run dev|git clone|npm ci/);
  }
  assert.match(machines.setupCommand("vps"), /--runner/);
  for (const os of ["macos", "linux", "vps"]) assert.match(machines.setupCommand(os), /raw\.githubusercontent\.com\/yaegerbomb42\/winkit\/winkit-source\/scripts\/install\.sh/, "wizard points at the winkit-source branch");
  assert.equal(install.DEFAULT_REF, "winkit-source");
  assert.match(machines.setupHint("macos"), /Docker.*optional/i);
  assert.match(machines.setupHint("vps"), /no VM|headless/i);
});

/* ───────────────────────── version compatibility ───────────────────────── */

test("version skew is honest: ok, warn, mismatch and unknown", () => {
  assert.deepEqual(version.parseVersion("v0.2.0"), { major: 0, minor: 2, patch: 0 });
  assert.deepEqual(version.parseVersion("0.2.1-rc.1"), { major: 0, minor: 2, patch: 1 });
  assert.equal(version.parseVersion("nightly"), null);
  assert.equal(version.parseVersion(""), null);

  assert.equal(machines.versionSkew("0.2.0", "0.2.0").level, "ok");
  assert.equal(machines.versionSkew("0.2.0", "0.2.9").level, "ok", "patch skew is compatible");

  const oldDaemon = machines.versionSkew("0.3.0", "0.2.0");
  assert.equal(oldDaemon.level, "warn");
  assert.match(oldDaemon.message, /older/);

  const newDaemon = machines.versionSkew("0.2.0", "0.3.0");
  assert.equal(newDaemon.level, "warn");
  assert.match(newDaemon.message, /newer/);

  const major = machines.versionSkew("1.0.0", "0.2.0");
  assert.equal(major.level, "mismatch");
  assert.match(major.message, /incompatible/);

  assert.equal(machines.versionSkew("0.2.0", null).level, "unknown", "missing daemon version is not ok");
  assert.equal(machines.versionSkew("nope", "0.2.0").level, "unknown");
  assert.match(machines.versionSkew(null, null).message, /Cannot compare/);
});

test("package.json version matches the daemon VERSION", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const daemonSrc = fs.readFileSync(path.join(ROOT, "public", "winkit.mjs"), "utf8");
  const m = daemonSrc.match(/const VERSION = "([^"]+)"/);
  assert.ok(m, "daemon VERSION constant present");
  assert.equal(pkg.version, m[1], "web and daemon versions must not drift");
});

/* ───────────────────────── install plan ───────────────────────── */

const baseInstall = {
  platform: "darwin",
  arch: "arm64",
  nodeVersion: "22.12.0",
  hasGit: true,
  hasDocker: true,
  prefix: path.join(tmp("winkit-plan-"), "prefix"),
};

test("install plan: supported host is ok and Docker stays optional", () => {
  const plan = install.planInstall(baseInstall);
  assert.equal(plan.ok, true);
  assert.equal(step(plan, "platform").status, "ok");
  assert.equal(step(plan, "node").status, "ok");
  assert.equal(step(plan, "docker").status, "ok");

  const noDocker = install.planInstall({ ...baseInstall, hasDocker: false });
  assert.equal(noDocker.ok, true, "no Docker is not a failure");
  assert.equal(step(noDocker, "docker").status, "warn");
  assert.match(step(noDocker, "docker").detail, /optional/i);
});

test("install plan: old Node and Windows fail with a fix, not a shrug", () => {
  const old = install.planInstall({ ...baseInstall, nodeVersion: "18.20.4" });
  assert.equal(old.ok, false);
  assert.equal(step(old, "node").status, "fail");
  assert.match(step(old, "node").hint, /Node 22/);

  const win = install.planInstall({ ...baseInstall, platform: "win32" });
  assert.equal(win.ok, false);
  assert.equal(step(win, "platform").status, "fail");
  assert.match(step(win, "platform").hint, /WSL/);
});

test("install plan: --runner alone implies no web build or start", () => {
  const plan = install.planInstall({ ...baseInstall, runner: true });
  assert.equal(plan.config.runner, true);
  assert.equal(plan.config.web, false);
  assert.match(step(plan, "start").detail, /runner mode/);
  assert.doesNotMatch(step(plan, "start").detail, /web on/);
  assert.equal(step(plan, "build"), undefined, "no web build for --runner");
  const parsed = install.parseArgs(["--runner", "--prefix", baseInstall.prefix]);
  assert.equal(install.planInstall({ ...baseInstall, ...parsed }).config.web, false);
  assert.equal(install.planInstall({ ...baseInstall, runner: true, web: true }).config.web, true);
  assert.equal(install.planInstall({ ...baseInstall }).config.web, true);
});

test("install plan: --no-start and installed deps are skipped, not planned", () => {
  const plan = install.planInstall({ ...baseInstall, start: false, depsInstalled: true });
  assert.equal(step(plan, "start").status, "skip");
  assert.equal(step(plan, "deps").status, "skip");
});

test("install dry-run is hermetic: no prefix, no config, no pid files", () => {
  const prefix = path.join(tmp("winkit-install-dry-"), "prefix");
  const r = spawnSync(node, ["scripts/install.mjs", "--dry-run", "--json", "--prefix", prefix, "--source", ROOT, "--no-web"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.dryRun, true);
  assert.equal(out.ok, true);
  assert.equal(fs.existsSync(prefix), false, "dry-run must not create the prefix");
});

test("install config reader rejects foreign manifests", () => {
  const prefix = tmp("winkit-cfg-");
  assert.equal(install.readInstallConfig(prefix), null);
  fs.writeFileSync(path.join(prefix, "install.json"), JSON.stringify({ format: "something-else", version: 1 }));
  assert.equal(install.readInstallConfig(prefix), null);
  fs.writeFileSync(path.join(prefix, "install.json"), JSON.stringify({ format: install.INSTALL_FORMAT, version: 1, daemonUrl: "http://127.0.0.1:7777" }));
  assert.equal(install.readInstallConfig(prefix).daemonUrl, "http://127.0.0.1:7777");
});

/* ───────────────────────── local service ───────────────────────── */

test("service context comes from install.json and never needs a token", () => {
  const prefix = tmp("winkit-service-");
  fs.writeFileSync(
    path.join(prefix, "install.json"),
    JSON.stringify({ format: "winkit-install", version: 1, sourceDir: ROOT, daemonPort: 17777, webPort: 13000, runner: true, daemonUrl: "http://127.0.0.1:17777", webUrl: "http://127.0.0.1:13000" }),
  );
  const ctx = service.serviceContext({ prefix });
  assert.equal(ctx.daemonPort, 17777);
  assert.equal(ctx.webPort, 13000);
  assert.equal(ctx.runner, true);
  assert.equal(ctx.sourceDir, ROOT);
  assert.equal(ctx.daemonUrl, "http://127.0.0.1:17777");
});

test("service log tail returns the last lines, not the whole log", () => {
  const dir = tmp("winkit-tail-");
  const file = path.join(dir, "daemon.log");
  fs.writeFileSync(file, "one\ntwo\nthree\nfour\n");
  assert.equal(service.tailLines(file, 2), "three\nfour");
  assert.equal(service.tailLines(path.join(dir, "missing.log"), 5), "");
});

/* ───────────────────────── doctor ───────────────────────── */

const doctorBase = {
  prefix: "/tmp/winkit-doctor-test",
  daemonUrl: "http://127.0.0.1:7777",
  webUrl: "http://127.0.0.1:3000",
  webVersion: "0.2.0",
  platform: "darwin",
  nodeVersion: "22.12.0",
  prefixMode: 0o700,
  disk: { freeGb: 42 },
};

const healthyProbes = {
  tokenProvided: true,
  ping: { ok: true, json: { winkit: true, version: "0.2.0" } },
  health: { ok: true, json: { runner: true, vmAttach: false } },
  providers: { ok: true, json: { profiles: [{ credentialMeta: { hasSecret: true, fingerprint: "deadbeefcafe" } }, { credentialMeta: { hasSecret: false, fingerprint: null } }] } },
  ports: { daemon: true, web: true },
};

test("doctor: healthy install reports runner mode and vault status only", () => {
  const report = doctor.doctorChecks({ ...doctorBase, ...healthyProbes });
  assert.equal(report.ok, true);
  assert.equal(report.summary.fail, 0);
  const vault = report.checks.find((c) => c.id === "vault");
  assert.match(vault.detail, /1\/2 provider profiles have a key/);
  assert.doesNotMatch(JSON.stringify(report), /deadbeefcafe/, "fingerprints are never surfaced");
  assert.match(report.checks.find((c) => c.id === "runner").detail, /runner mode/);
  assert.match(report.checks.find((c) => c.id === "version").detail, /both 0\.2\.0/);
});

test("doctor: unreachable daemon is a failure, not a warning", () => {
  const report = doctor.doctorChecks({ ...doctorBase, tokenProvided: false, ping: { ok: false, status: 0, error: "ECONNREFUSED" }, health: null, providers: null, ports: { daemon: false, web: true } });
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((c) => c.id === "daemon").status, "fail");
  assert.match(report.checks.find((c) => c.id === "daemon").detail, /ECONNREFUSED/);
});

test("doctor: missing token is skipped, and a rejected token fails", () => {
  const skipped = doctor.doctorChecks({ ...doctorBase, ...healthyProbes, tokenProvided: false });
  assert.equal(skipped.checks.find((c) => c.id === "vault").status, "skip");

  const rejected = doctor.doctorChecks({ ...doctorBase, ...healthyProbes, providers: { ok: false, status: 401, json: { error: "unauthorized" } } });
  assert.equal(rejected.checks.find((c) => c.id === "vault").status, "fail");
  assert.match(rejected.checks.find((c) => c.id === "vault").detail, /rejected/);
});

test("doctor: version skew warns on minor and fails on major", () => {
  const minor = doctor.doctorChecks({ ...doctorBase, ...healthyProbes, webVersion: "0.3.0" });
  assert.equal(minor.checks.find((c) => c.id === "version").status, "warn");
  const major = doctor.doctorChecks({ ...doctorBase, ...healthyProbes, webVersion: "1.0.0" });
  assert.equal(major.checks.find((c) => c.id === "version").status, "fail");
  const unknown = doctor.doctorChecks({ ...doctorBase, ...healthyProbes, webVersion: null });
  assert.equal(unknown.checks.find((c) => c.id === "version").status, "warn", "unknown is never reported as ok");
});

test("doctor: disk thresholds and dry-run skipping", () => {
  assert.equal(doctor.doctorChecks({ ...doctorBase, ...healthyProbes, disk: { freeGb: 3 } }).checks.find((c) => c.id === "disk").status, "warn");
  assert.equal(doctor.doctorChecks({ ...doctorBase, ...healthyProbes, disk: { freeGb: 0.4 } }).checks.find((c) => c.id === "disk").status, "fail");
  const dry = doctor.doctorChecks({ ...doctorBase, offline: true, tokenProvided: true, ping: { ok: false } });
  for (const id of ["daemon", "runner", "vault", "version", "ports"]) assert.equal(dry.checks.find((c) => c.id === id).status, "skip", id);
});

test("doctor CLI dry-run is hermetic and never prints the token", () => {
  const prefix = tmp("winkit-doctor-cli-");
  const secret = "operator-token-that-must-not-leak-123";
  fs.writeFileSync(path.join(prefix, "token"), secret + "\n", { mode: 0o600 });
  const r = spawnSync(node, ["scripts/doctor.mjs", "--dry-run", "--json", "--prefix", prefix], { cwd: ROOT, encoding: "utf8" });
  assert.doesNotMatch(r.stdout, new RegExp(secret));
  const report = JSON.parse(r.stdout);
  assert.ok(report.checks.some((c) => c.id === "disk"), "disk check present (value depends on host)");
});

test("doctor disk check is injectable so a low-disk host cannot flake tests", async () => {
  const prefix = tmp("winkit-doctor-disk-");
  const report = await doctor.runDoctor({ prefix, dryRun: true, daemonUrl: null, webUrl: null, token: null }, { diskFree: () => ({ freeGb: 42 }) });
  assert.equal(report.checks.find((c) => c.id === "disk").status, "ok");
  assert.equal(report.summary.fail, 0);
});

test("doctor sends the token only to loopback unless explicitly allowed", async () => {
  assert.equal(doctor.isLoopbackUrl("http://127.0.0.1:7777"), true);
  assert.equal(doctor.isLoopbackUrl("http://localhost:7777"), true);
  assert.equal(doctor.isLoopbackUrl("https://daemon.example.com"), false);
  assert.deepEqual(doctor.probeTarget("https://daemon.example.com"), { host: "daemon.example.com", port: 443 });
  assert.deepEqual(doctor.probeTarget("http://10.0.0.5"), { host: "10.0.0.5", port: 80 });
  assert.deepEqual(doctor.probeTarget("https://[::1]:8443"), { host: "::1", port: 8443 });
  const seen = [];
  const deps = {
    diskFree: () => ({ freeGb: 42 }),
    fetchJson: async (url, token) => { seen.push([url, token ?? null]); return { ok: true, json: { winkit: true, version: "0.2.0", runner: true, profiles: [] } }; },
    portOpen: async () => true,
  };
  const prefix = tmp("winkit-doctor-remote-");
  const remote = await doctor.runDoctor({ prefix, daemonUrl: "https://daemon.example.com", webUrl: null, token: "tok-remote" }, deps);
  assert.ok(seen.every(([, tok]) => tok === null), "token withheld from remote daemon");
  assert.equal(remote.checks.find((c) => c.id === "vault").status, "skip");
  assert.match(remote.checks.find((c) => c.id === "vault").detail, /withheld/);
  seen.length = 0;
  await doctor.runDoctor({ prefix, daemonUrl: "https://daemon.example.com", webUrl: null, token: "tok-remote", allowRemoteToken: true }, deps);
  assert.ok(seen.some(([url, tok]) => url.endsWith("/providers") && tok === "tok-remote"), "explicit opt-in sends it");
  seen.length = 0;
  await doctor.runDoctor({ prefix, daemonUrl: "http://127.0.0.1:7777", webUrl: null, token: "tok-local" }, deps);
  assert.ok(seen.some(([url, tok]) => url.endsWith("/providers") && tok === "tok-local"), "loopback gets it by default");
});

/* ───────────────────────── workspace bundles ───────────────────────── */

const fakeKey = "sk-" + "a".repeat(24);

test("settings export by allowlist: connector/browser/MCP secrets drop, maxTokens survives", () => {
  const b = bundle.buildBundle({
    workspaceId: "ws-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    sections: {
      settings: {
        theme: "dark",
        model: "claude-sonnet-4-5",
        maxTokens: 16384,
        maxContextTokens: 128000,
        apiKey: "sk-live-value",
        savedKeys: { anthropic: "sk-ant-value" },
        daemonToken: "tok",
        browserUseKey: "bu-secret-value",
        connectors: { GMAIL_TOKEN: "connector-secret-value" },
        mcpCustom: '{"mcpServers":{"x":{"env":{"KEY":"mcp-secret-value"}}}}',
        daemonUrl: "http://user:pass@127.0.0.1:7777",
        nested: { authorization: "Bearer abc", keep: 1 },
      },
    },
  });
  const settings = JSON.parse(b.files[0].text);
  assert.equal(settings.model, "claude-sonnet-4-5");
  assert.equal(settings.maxTokens, 16384, "allowlisted numeric key is not substring-stripped");
  assert.equal(settings.maxContextTokens, 128000);
  for (const k of ["theme", "apiKey", "savedKeys", "daemonToken", "browserUseKey", "connectors", "mcpCustom", "daemonUrl", "nested"])
    assert.equal(settings[k], undefined, k);
  for (const k of ["apiKey", "browserUseKey", "connectors", "mcpCustom"]) assert.ok(b.manifest.strippedKeys.includes(k), k);
  for (const v of ["sk-live-value", "bu-secret-value", "connector-secret-value", "mcp-secret-value"])
    assert.ok(!JSON.stringify(b).includes(v), v);
  assert.equal(bundle.verifyBundle(b).ok, true);
});

test("non-JSON settings/goals are refused, never exported raw", () => {
  assert.throws(() => bundle.buildBundle({ sections: { settings: "apiKey=sk-raw-text" } }), /non-JSON settings/);
  assert.throws(() => bundle.buildBundle({ sections: { goals: "password=hunter2" } }), /non-JSON goals/);
});

test("trajectories are redacted with broad secret shapes", () => {
  const dirty = [
    "key gsk_" + "a".repeat(24),
    "google AIza" + "b".repeat(35),
    "jwt eyJ" + "c".repeat(12) + "." + "d".repeat(12) + "." + "e".repeat(8),
    "link http://localhost:3000/#pair=paircode123456",
    "db postgres://user:s3cret@host:5432/db",
    "password=hunter2value",
    "DATABASE_URL=postgres://u:p@h/db",
  ].join("\n");
  const b = bundle.buildBundle({ sections: { trajectories: [{ name: "run-1.ndjson", text: dirty }] } });
  const text = b.files[0].text;
  for (const v of ["gsk_", "AIza", "eyJ", "paircode123456", "s3cret", "hunter2value", "postgres://u:p"])
    assert.ok(!text.includes(v), v);
  assert.match(text, /\[REDACTED\]/);
  assert.equal(bundle.verifyBundle(b).ok, true);
  assert.throws(() => bundle.buildBundle({ sections: { memory: "gsk_" + "a".repeat(24) } }), /credential/);
});

test("bundle round-trip verifies, and every file lands inside the Winkit home", () => {
  const b = bundle.buildBundle({
    workspaceId: "ws-1",
    sections: {
      settings: { model: "claude-sonnet-4-5", maxTokens: 16384 },
      memory: "Remember the deploy host.",
      goals: { goals: [{ id: "g1", text: "ship it" }] },
      procedures: [{ name: "Deploy Prod", text: "# Deploy\nsteps\n" }],
      trajectories: [{ name: "run-1.ndjson", text: '{"event":"tool"}\n' }],
    },
  });
  const v = bundle.verifyBundle(b);
  assert.equal(v.ok, true, JSON.stringify(v.issues));

  const home = tmp("winkit-bundle-home-");
  const plan = bundle.planImport(b, { home, now: 1234567890 });
  assert.equal(plan.ok, true);
  assert.ok(plan.entries.every((e) => e.target.startsWith(home + path.sep)));
  const applied = bundle.applyImport(plan);
  assert.equal(applied.ok, true);
  assert.equal(applied.written, b.files.length);
  assert.ok(fs.existsSync(path.join(home, "goals.json")));
  assert.ok(fs.existsSync(path.join(home, "workspaces", "ws-1", "work", "WINKIT_MEMORY.md")));
  assert.ok(fs.existsSync(path.join(home, "workspaces", "ws-1", "work", ".winkit", "skills", "deploy-prod", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(home, "runs", "run-1.ndjson")));
  assert.ok(fs.existsSync(path.join(home, "imported", "settings.json")));

  const again = bundle.planImport(b, { home, now: 2234567890 });
  assert.equal(again.ok, false, "existing files are conflicts");
  assert.ok(again.entries.every((e) => e.action === "conflict"));
  assert.equal(bundle.applyImport(again).ok, false);

  const forced = bundle.planImport(b, { home, force: true, now: 3234567890 });
  assert.equal(forced.ok, true);
  assert.ok(forced.entries.every((e) => e.action === "backup+write"));
  const forcedResult = bundle.applyImport(forced);
  assert.equal(forcedResult.backedUp, b.files.length);
  const backups = fs.readdirSync(path.join(home, "workspaces", "ws-1", "work")).filter((n) => n.includes(".bak-"));
  assert.ok(backups.length >= 1);
});

test("import refuses a symlinked parent that escapes the Winkit home", () => {
  const home = tmp("winkit-symlink-home-");
  const outside = tmp("winkit-symlink-outside-");
  fs.symlinkSync(outside, path.join(home, "workspaces"));
  const b = bundle.buildBundle({ sections: { memory: "hello" } });
  const plan = bundle.planImport(b, { home });
  assert.equal(plan.ok, true, "the plan is lexical; the write guard is what stops the escape");
  const r = bundle.applyImport(plan);
  assert.equal(r.ok, false);
  assert.match(r.error, /outside/);
  assert.deepEqual(fs.readdirSync(outside), [], "nothing was written through the symlink");
});

test("tampered bundles fail their checksum, not just their vibes", () => {
  const b = bundle.buildBundle({ sections: { goals: { goals: [] } } });
  const tampered = structuredClone(b);
  tampered.files[0].text += " ";
  const v = bundle.verifyBundle(tampered);
  assert.equal(v.ok, false);
  assert.ok(v.issues.some((i) => i.code === "checksum"));
});

test("path traversal, unknown sections and duplicates are rejected", () => {
  const good = bundle.buildBundle({ sections: { memory: "hello" } });
  const mk = (over) => ({ manifest: { ...good.manifest, files: [over] }, files: [{ path: over.path, section: over.section, text: "x", sha256: bundle.sha256Hex("x"), bytes: 1 }] });

  assert.ok(bundle.verifyBundle(mk({ path: "../escape.md", section: "memory", bytes: 1, sha256: bundle.sha256Hex("x") })).issues.some((i) => i.code === "unsafe-path"));
  assert.ok(bundle.verifyBundle(mk({ path: "/etc/passwd", section: "memory", bytes: 1, sha256: bundle.sha256Hex("x") })).issues.some((i) => i.code === "unsafe-path"));
  assert.ok(bundle.verifyBundle(mk({ path: "memory/ok.md", section: "vault", bytes: 1, sha256: bundle.sha256Hex("x") })).issues.some((i) => i.code === "bad-section"));
  assert.ok(bundle.verifyBundle(mk({ path: "trajectories/x", section: "memory", bytes: 1, sha256: bundle.sha256Hex("x") })).issues.some((i) => i.code === "section-prefix"));

  const dup = structuredClone(good);
  dup.files.push({ ...dup.files[0] });
  assert.ok(bundle.verifyBundle(dup).issues.some((i) => i.code === "duplicate"));
});

test("bundles refuse credential shapes on export and import", () => {
  assert.throws(() => bundle.buildBundle({ sections: { memory: `token: ${fakeKey}` } }), /credential/);

  const b = bundle.buildBundle({ sections: { settings: { model: "m" } } });
  const crafted = structuredClone(b);
  crafted.files[0].text = JSON.stringify({ model: "m", browserUseKey: "not-a-known-shape" });
  crafted.files[0].sha256 = bundle.sha256Hex(crafted.files[0].text);
  crafted.files[0].bytes = Buffer.byteLength(crafted.files[0].text);
  crafted.manifest.files[0] = { path: crafted.files[0].path, section: "settings", bytes: crafted.files[0].bytes, sha256: crafted.files[0].sha256 };
  const v = bundle.verifyBundle(crafted);
  assert.equal(v.ok, false);
  assert.ok(v.issues.some((i) => i.code === "settings-key"));
  assert.ok(!JSON.stringify(v.issues).includes("not-a-known-shape"), "never echo the value");
});

test("collectors read an allowlist only: vault, token, local-pair and .env stay out", () => {
  const home = tmp("winkit-collect-");
  fs.mkdirSync(path.join(home, "workspaces", "default", "work", ".winkit", "skills", "teach"), { recursive: true });
  fs.mkdirSync(path.join(home, "workspaces", "default", "work", ".winkit", "skills", "evil"), { recursive: true });
  fs.writeFileSync(path.join(home, "workspaces", "default", "work", "WINKIT_MEMORY.md"), "memory text\n");
  fs.writeFileSync(path.join(home, "workspaces", "default", "work", ".winkit", "skills", "teach", "SKILL.md"), "# Teach\n");
  // A symlinked SKILL.md pointing at the vault must not be followed.
  fs.symlinkSync(path.join(home, "vault.enc"), path.join(home, "workspaces", "default", "work", ".winkit", "skills", "evil", "SKILL.md"));
  fs.mkdirSync(path.join(home, "runs"), { recursive: true });
  fs.writeFileSync(path.join(home, "runs", "a.ndjson"), '{"n":1}\n');
  fs.writeFileSync(path.join(home, "runs", "b.ndjson"), '{"n":2}\n');
  fs.writeFileSync(path.join(home, "goals.json"), '{"goals":[]}\n');
  fs.writeFileSync(path.join(home, "vault.enc"), "VAULT-CIPHERTEXT");
  fs.writeFileSync(path.join(home, "vault.key"), "VAULT-KEY");
  fs.writeFileSync(path.join(home, "token"), "OPERATOR-TOKEN");
  fs.writeFileSync(path.join(home, "local-pair"), "LOCAL-PAIR-SECRET");
  fs.writeFileSync(path.join(home, ".env"), "ANTHROPIC_API_KEY=sk-nope");

  const collected = bundle.collectWorkspace({ home, trajectories: 1 });
  assert.ok(collected.sections.memory);
  assert.ok(collected.sections.goals);
  assert.equal(collected.sections.procedures.length, 1);
  assert.equal(collected.sections.trajectories.length, 1, "trajectory cap is honored");
  const built = bundle.buildBundle({ workspaceId: "default", sections: collected.sections });
  const all = JSON.stringify(built.files);
  for (const forbidden of ["VAULT-CIPHERTEXT", "VAULT-KEY", "OPERATOR-TOKEN", "LOCAL-PAIR-SECRET", "sk-nope"]) assert.ok(!all.includes(forbidden), forbidden);

  const none = bundle.collectWorkspace({ home, trajectories: "none" });
  assert.equal(none.sections.trajectories, undefined);
  const byDefault = bundle.collectWorkspace({ home });
  assert.equal(byDefault.sections.trajectories, undefined, "trajectories are opt-in by default");
  const link = path.join(home, "settings-link.json");
  fs.symlinkSync(path.join(home, "vault.enc"), link);
  assert.equal(bundle.readIfFile(link), null);
  const viaLink = bundle.collectWorkspace({ home, settingsPath: link, trajectories: "none" });
  assert.equal(viaLink.sections.settings, undefined);
});

test("import file-count cap refuses oversized bundles", () => {
  const files = Array.from({ length: bundle.MAX_FILES + 1 }, (_, i) => {
    const text = "x";
    return { path: `memory/f${i}.md`, section: "memory", text, sha256: bundle.sha256Hex(text), bytes: 1 };
  });
  const v = bundle.verifyBundle({ manifest: { format: bundle.BUNDLE_FORMAT, version: 1, workspaceId: "ws-1", secretsExcluded: true, files: [] }, files });
  assert.equal(v.ok, false);
  assert.ok(v.issues.some((i) => i.code === "too-many-files"));
});

test("export/import CLI: secrets are absent and --dry-run writes nothing", () => {
  const home = tmp("winkit-cli-home-");
  fs.mkdirSync(path.join(home, "workspaces", "default", "work"), { recursive: true });
  fs.writeFileSync(path.join(home, "workspaces", "default", "work", "WINKIT_MEMORY.md"), "We deploy on Fridays.\n");
  fs.writeFileSync(path.join(home, "goals.json"), '{"goals":[{"id":"g1","text":"ship"}]}\n');
  fs.writeFileSync(path.join(home, "vault.enc"), "VAULT-CIPHERTEXT");
  const settings = path.join(home, "browser-settings.json");
  fs.writeFileSync(settings, JSON.stringify({ model: "m", browserUseKey: "sk-live-should-not-export", daemonToken: "tok" }));

  const out = path.join(home, "backup.winkit.json");
  const r = spawnSync(node, ["scripts/workspace-bundle.mjs", "export", "--home", home, "--settings", settings, "--trajectories", "none", "--out", out], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(out, "utf8");
  assert.doesNotMatch(text, /sk-live-should-not-export/);
  assert.doesNotMatch(text, /VAULT-CIPHERTEXT/);
  const parsed = JSON.parse(text);
  assert.equal(parsed.manifest.secretsExcluded, true);
  assert.ok(parsed.manifest.counts.settings >= 1);

  const restoreHome = tmp("winkit-cli-restore-");
  const dry = spawnSync(node, ["scripts/workspace-bundle.mjs", "import", out, "--home", restoreHome, "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fs.existsSync(path.join(restoreHome, "goals.json")), false, "dry-run imports nothing");

  const real = spawnSync(node, ["scripts/workspace-bundle.mjs", "import", out, "--home", restoreHome], { cwd: ROOT, encoding: "utf8" });
  assert.equal(real.status, 0, real.stderr);
  assert.ok(fs.existsSync(path.join(restoreHome, "goals.json")));
  assert.ok(fs.existsSync(path.join(restoreHome, "workspaces", "default", "work", "WINKIT_MEMORY.md")));
});

/* ───────────────────────── install/service guards ───────────────────────── */

test("piped single-file install.sh fetches every module the installer imports", () => {
  const dir = tmp("winkit-piped-");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(ROOT, "scripts", "install.sh"), path.join(dir, "install.sh"));
  const stub = [
    "#!/bin/sh",
    'url=""; out=""',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done',
    'case "$url" in',
    '  */lib/install-config.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/install-config.mjs";;',
    '  */lib/helper.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/helper.mjs";;',
    '  */lib/atomic-write.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/atomic-write.mjs";;',
    '  */lib/timing.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/timing.mjs";;',
    '  */shared/hardware.mjs) src="$WINKIT_TEST_ROOT/shared/hardware.mjs";;',
    '  */shared/ollama-catalog.mjs) src="$WINKIT_TEST_ROOT/shared/ollama-catalog.mjs";;',
    '  */local-service.mjs) src="$WINKIT_TEST_ROOT/scripts/local-service.mjs";;',
    '  */install.mjs) src="$WINKIT_TEST_ROOT/scripts/install.mjs";;',
    '  *) echo "unexpected url $url" >&2; exit 22;;',
    "esac",
    'cp "$src" "$out"',
    "",
  ].join("\n");
  fs.writeFileSync(path.join(bin, "curl"), stub, { mode: 0o755 });
  const prefix = path.join(dir, "prefix");
  const r = spawnSync("bash", ["-s", "--", "--dry-run", "--json", "--runner", "--prefix", prefix], {
    cwd: dir,
    encoding: "utf8",
    input: fs.readFileSync(path.join(dir, "install.sh"), "utf8"),
    env: { ...process.env, PATH: bin + ":" + process.env.PATH, WINKIT_TEST_ROOT: ROOT },
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.config.runner, true);
  assert.equal(out.config.web, false, "--runner piped plan has no web");
  assert.equal(out.config.ref, "winkit-source");
  assert.equal(fs.existsSync(prefix), false, "dry-run writes nothing");
});

test("piped install.sh --helper also fetches helper.mjs and lib/service-unit.mjs", () => {
  const dir = tmp("winkit-piped-helper-");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(ROOT, "scripts", "install.sh"), path.join(dir, "install.sh"));
  const stub = [
    "#!/bin/sh",
    'url=""; out=""',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done',
    'case "$url" in',
    '  */lib/install-config.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/install-config.mjs";;',
    '  */lib/helper.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/helper.mjs";;',
    '  */lib/atomic-write.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/atomic-write.mjs";;',
    '  */lib/timing.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/timing.mjs";;',
    '  */lib/service-unit.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/service-unit.mjs";;',
    '  */lib/runtime.mjs) src="$WINKIT_TEST_ROOT/scripts/lib/runtime.mjs";;',
    '  */shared/runtime-matrix.mjs) src="$WINKIT_TEST_ROOT/shared/runtime-matrix.mjs";;',
    '  */shared/hardware.mjs) src="$WINKIT_TEST_ROOT/shared/hardware.mjs";;',
    '  */shared/ollama-catalog.mjs) src="$WINKIT_TEST_ROOT/shared/ollama-catalog.mjs";;',
    '  */local-service.mjs) src="$WINKIT_TEST_ROOT/scripts/local-service.mjs";;',
    '  */install.mjs) src="$WINKIT_TEST_ROOT/scripts/install.mjs";;',
    '  */helper.mjs) src="$WINKIT_TEST_ROOT/scripts/helper.mjs";;',
    '  *) echo "unexpected url $url" >&2; exit 22;;',
    "esac",
    'cp "$src" "$out"',
    "",
  ].join("\n");
  fs.writeFileSync(path.join(bin, "curl"), stub, { mode: 0o755 });
  const prefix = path.join(dir, "prefix");
  const r = spawnSync("bash", ["-s", "--", "--helper", "--dry-run", "--json", "--prefix", prefix], {
    cwd: dir,
    encoding: "utf8",
    input: fs.readFileSync(path.join(dir, "install.sh"), "utf8"),
    env: { ...process.env, PATH: bin + ":" + process.env.PATH, WINKIT_TEST_ROOT: ROOT },
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.dryRun, true);
  assert.equal(fs.existsSync(prefix), false, "dry-run writes nothing");
});

test("piped install.sh gives a plain error when a module download fails", () => {
  const dir = tmp("winkit-piped-fail-");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
  const prefix = path.join(dir, "prefix");
  const r = spawnSync("bash", ["-s", "--", "--dry-run", "--json", "--prefix", prefix], {
    cwd: dir,
    encoding: "utf8",
    input: fs.readFileSync(path.join(ROOT, "scripts", "install.sh"), "utf8"),
    env: { ...process.env, PATH: bin + ":" + process.env.PATH },
  });
  assert.notEqual(r.status, 0, `expected failure\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stderr, /install failed: could not download/);
  assert.match(r.stderr, /check your connection/);
  assert.doesNotMatch(r.stderr, /unbound variable/);
  assert.equal(fs.existsSync(prefix), false, "failed download must not create the prefix");
});

test("prefix and git option-injection guards", () => {
  const home = tmp("winkit-home-guard-");
  assert.match(install.validatePrefix(home, home), /home directory itself/);
  assert.match(install.validatePrefix("/", home), /root/);
  assert.match(install.validatePrefix("/etc/winkit", home), /must not be inside/);
  assert.equal(install.validatePrefix(path.join(home, ".winkit"), home), null);
  assert.match(install.validateRepoRef("--upload-pack=touch /tmp/x", null), /--repo/);
  assert.match(install.validateRepoRef("ext::sh -c x", null), /transport/);
  assert.match(install.validateRepoRef(null, "--force"), /--ref/);
  assert.match(install.validateRepoRef(null, "../evil"), /--ref/);
  assert.equal(install.validateRepoRef(install.DEFAULT_REPO, "winkit-source"), null);
  assert.throws(() => install.parseArgs(["--prefix", "~"]), /home directory/);
});

test("upgrade refuses a managed clone whose origin does not match", async () => {
  const prefix = tmp("winkit-upgrade-");
  const app = path.join(prefix, "app");
  fs.mkdirSync(path.join(app, "public"), { recursive: true });
  fs.mkdirSync(path.join(app, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(app, ".git"), { recursive: true });
  fs.writeFileSync(path.join(app, "package.json"), "{}");
  fs.writeFileSync(path.join(app, "public", "winkit.mjs"), "");
  fs.writeFileSync(path.join(app, "scripts", "local-service.mjs"), "");
  const calls = [];
  const r = await install.runInstall(
    { prefix, source: app, runner: true, start: false, skipDeps: true, skipBuild: true, json: true },
    { hasGit: true, hasDocker: false, exec: (cmd, args) => { calls.push([cmd, ...args]); return { ok: true, stdout: "https://example.com/other.git\n", stderr: "" }; } },
  );
  assert.equal(r.code, 1);
  assert.match(r.error, /origin .* does not match/);
  assert.ok(!calls.some((c) => c.includes("fetch")), "no fetch from a foreign origin");
});

test("child env scrub removes secrets, keeps the ordinary", () => {
  const env = install.scrubEnv({ PATH: "/bin", HOME: "/home/x", ANTHROPIC_API_KEY: "k", MY_TOKEN: "t", DATABASE_URL: "postgres://u:p@h/db", WINKIT_HOME: "/tmp/w" });
  assert.equal(env.PATH, "/bin");
  assert.equal(env.WINKIT_HOME, "/tmp/w");
  for (const k of ["ANTHROPIC_API_KEY", "MY_TOKEN", "DATABASE_URL"]) assert.equal(env[k], undefined, k);
  assert.equal(install.scrubEnv({ DATABASE_URL: "x" }, { allow: ["DATABASE_URL"] }).DATABASE_URL, "x");
});

test("pairing link is only scraped fresh from appended log bytes", () => {
  const dir = tmp("winkit-pair-");
  const log = path.join(dir, "daemon.log");
  fs.writeFileSync(log, "old http://localhost:3000/#pair=oldcode123456\n");
  const offset = fs.statSync(log).size;
  assert.equal(install.pairingLinkFromLog(log, { sinceOffset: offset }), null, "stale link not re-presented");
  fs.appendFileSync(log, "new http://localhost:3000/#pair=newcode123456\n");
  assert.match(install.pairingLinkFromLog(log, { sinceOffset: offset }), /newcode123456/);
  const old = Date.now() - 10 * 60_000;
  fs.utimesSync(log, new Date(old), new Date(old));
  assert.equal(install.pairingLinkFromLog(log, { now: Date.now() }), null, "expired log not scraped without offset");
});

test("service never signals a recycled or identity-less pid", async () => {
  assert.equal(service.verifyPidIdentity({ pid: 1, script: "/x/winkit.mjs" }).ok, false);
  assert.equal(service.verifyPidIdentity({ pid: process.pid, script: "/x/winkit.mjs" }).ok, false);
  const prefix = tmp("winkit-stop-guard-");
  fs.mkdirSync(path.join(prefix, "service"), { recursive: true });
  fs.writeFileSync(path.join(prefix, "service", "daemon.pid"), JSON.stringify({ pid: process.pid, script: "/nonexistent/winkit.mjs" }));
  const r = await service.stopServices({ prefix, quiet: true });
  assert.equal(r.ok, false);
  assert.match(r.summary, /refusing to signal/);
  assert.equal(fs.existsSync(path.join(prefix, "service", "daemon.pid")), false, "stale pid file removed");
});

test("service log tail refuses symlinks", () => {
  const dir = tmp("winkit-log-link-");
  const secret = path.join(dir, "secret.txt");
  fs.writeFileSync(secret, "do not read\n");
  const link = path.join(dir, "daemon.log");
  fs.symlinkSync(secret, link);
  assert.equal(service.tailLines(link, 5), "");
});

/* ───────────────────────── compose ───────────────────────── */

const composeFile = path.join(ROOT, "deploy", "selfhost", "docker-compose.yml");
const composeText = fs.readFileSync(composeFile, "utf8");

test("self-host compose runs web + runner with no Docker socket and real healthchecks", () => {
  assert.match(composeText, /^ {2}runner:$/m);
  assert.match(composeText, /^ {2}web:$/m);
  assert.doesNotMatch(composeText, /docker\.sock/);
  assert.doesNotMatch(composeText, /privileged:\s*true/);
  assert.match(composeText, /winkit-data:\/data/);
  assert.match(composeText, /healthcheck:/);
  assert.match(composeText, /cap_drop:/);
  assert.match(composeText, /no-new-privileges:true/);
  assert.match(composeText, /127\.0\.0\.1:7777:7777/);
  assert.match(composeText, /127\.0\.0\.1:3000:3000/);
  assert.match(composeText, /winkit-web-data:\/data/, "web auth state has its own volume");
  assert.doesNotMatch(composeText, /WINKIT_ADMIN_/, "no dead admin env in compose");
  assert.ok(fs.existsSync(path.join(ROOT, "deploy", "selfhost", ".env.example")), "selfhost .env.example exists");
  const ignore = fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  assert.match(ignore, /\*\*\/\.env\.\*/);
  assert.match(ignore, /!\*\*\/\.env\.example/);
  const runnerDocker = fs.readFileSync(path.join(ROOT, "deploy", "runner", "Dockerfile"), "utf8");
  assert.match(runnerDocker, /^COPY daemon \.\/daemon$/m, "daemon imports ../daemon/*");
  assert.match(runnerDocker, /chown winkit:winkit \/data/);
});

test("runner compose also mounts no Docker socket", () => {
  const runner = fs.readFileSync(path.join(ROOT, "deploy", "runner", "docker-compose.yml"), "utf8");
  const mounts = runner.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(mounts, /docker\.sock/);
  assert.match(runner, /WINKIT_RUNNER: "1"/);
});

test("compose config validates", { skip: spawnSync("docker", ["--version"]).status !== 0 ? "docker not installed" : false }, () => {
  const r = spawnSync("docker", ["compose", "-f", composeFile, "config", "-q"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
