// BUILDER-89 tests: node --test tests/claudeready.test.mjs
// Pure logic only: tag derivation, docker-output parsing, evidence search,
// creds classifier, and runAudit with injected docker runner + fixture daemon text.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  tagForContextHash, parseDockerImages, compareExpectedTag,
  findEvidence, classifyCredVar, runAudit, parseArgs,
} from "../scripts/claudeready.mjs";

const FIXTURE_DAEMON = [
  'const DOCKERFILE = [ "FROM debian:bookworm-slim",',
  '"RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs",',
  '"RUN npm install -g @anthropic-ai/claude-code @playwright/mcp",',
  "export const SERVICE_ENV_NAMES = new Set([]);",
  'if (secrets.translator && translator && /^\\/anthropic(\\/|$)/.test(url)) { return translator(req,res,"/"); }',
  'const presented = String(req.headers["x-winkit-proxy-token"] || "");',
  "const readToken = () => { try { return fs.readFileSync('/run/winkit/proxy-token','utf8').trim(); } catch { return ''; } };",
  "// The host writes the current proxy port to /run/winkit/secret-proxy.port on every daemon start;",
  "export function writeSecretEnvFile(dir, secretEnv, name) {}",
  "// Raw provider/connector credentials stay on the host; the VM receives only the proxy token.",
  'ANTHROPIC_BASE_URL: "http://127.0.0.1:" + SECRET_BRIDGE_PORT + "/anthropic",',
  "ANTHROPIC_API_KEY: w.proxyToken,",
  'w.name, "claude", "-p", "--output-format", "stream-json"',
  'if (body.sessionId) args.push("--resume", String(body.sessionId));',
  'if (ev.type === "system" && ev.subtype === "init" && ev.session_id) journal.meta.sessionId = ev.session_id;',
  "if (plan && assistantTurns > plan.limits.maxTurns) stopRun(w);",
  "function stopRun(w) { try { w.run.proc.kill('SIGTERM'); } catch {} }",
  'journal.append({ type: "winkit", event: "error", text: "vm is not running" });',
].join("\n");

function dockerStub(imagesText) {
  return async (cmd, args) => {
    assert.equal(cmd, "docker");
    if (args[0] === "--version") return { ok: true, code: 0, out: "Docker version fake-1.0", err: "" };
    if (args[0] === "info") return { ok: true, code: 0, out: "29.2.1", err: "" };
    if (args[0] === "images") return { ok: true, code: 0, out: imagesText, err: "" };
    return { ok: false, code: 1, out: "", err: "unexpected docker call " + args.join(" ") };
  };
}
function fixtureHome(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit89-home-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, ".winkit");
  fs.mkdirSync(path.join(home, "workspaces", "ws1"), { recursive: true });
  fs.writeFileSync(path.join(home, "vault.enc"), "fake-vault-bytes");
  fs.writeFileSync(path.join(home, "providers.json"), JSON.stringify({ v: 1, profiles: { p1: {}, p2: {} }, active: null }));
  fs.writeFileSync(path.join(home, "connectors.json"), "{}");
  return home;
}

test("tag derivation: winkit-vm:<first 10 hex of context hash>", () => {
  assert.equal(tagForContextHash("99cf85c6b0deadbeefcafe"), "winkit-vm:99cf85c6b0");
  assert.equal(tagForContextHash("0123456789abcdef"), "winkit-vm:0123456789");
});

test("parseDockerImages + compareExpectedTag: present, stale-only, ghcr form", () => {
  const text = [
    "winkit-vm:0123456789|2026-12-15 10:00:00 -0600 CST|3.36GB",
    "winkit-vm:89abcdef01|2026-12-11 22:05:47 -0600 CST|3.29GB",
    "ghcr.io/yaegerbomb42/winkit-desktop:0123456789|2026-12-15 10:00:00 -0600 CST|3.36GB",
    "other-app:latest|2026-01-01|100MB",
    "",
  ].join("\n");
  const images = parseDockerImages(text);
  assert.equal(images.length, 4);
  assert.equal(images[0].repo, "winkit-vm");
  assert.equal(images[0].tag, "0123456789");
  assert.equal(images[0].size, "3.36GB");
  const hit = compareExpectedTag("winkit-vm:0123456789", images);
  assert.equal(hit.present, true);
  assert.equal(hit.matching.length, 3); // 2 local + 1 ghcr with same hash
  const miss = compareExpectedTag("winkit-vm:ffffffffff", images);
  assert.equal(miss.present, false);
  assert.equal(miss.matching.length, 3);
  assert.deepEqual(parseDockerImages(""), []);
});

test("findEvidence: finds short lines, skips giant embedded lines, truncates excerpts", () => {
  const giant = "x".repeat(600) + "NEEDLE-HERE";
  const text = [giant, "  const needle = NEEDLE-HERE && more();", "NEEDLE-HERE again later"].join("\n");
  const hit = findEvidence(text, /NEEDLE-HERE/);
  assert.equal(hit.line, 2);
  assert.ok(hit.excerpt.startsWith("const needle"));
  assert.equal(findEvidence(text, /NOT-PRESENT-ANYWHERE/), null);
  const long = findEvidence("y".repeat(400) + " tail", /tail/, { excerptLen: 10 });
  assert.ok(long.excerpt.length <= 10);
});

test("classifyCredVar: per-var injection + failure-mode classes", () => {
  const cases = [
    ["ANTHROPIC_BASE_URL", /bridge-endpoint/, /fail-at-use/],
    ["ANTHROPIC_API_KEY", /proxy token — NOT a real/, /401/],
    ["ANTHROPIC_AUTH_TOKEN", /stripped/, /fail-at-use/],
    ["GH_TOKEN", /by name only/, /fail-at-use/],
    ["SOME_API_KEY", /by name only/, /fail-at-use/],
    ["WINKIT_PROXY_TOKEN", /must NOT be present/, /must-not-be-present/],
    ["WINKIT_SECRET_PROXY_PORT", /fallback/, /fail-at-use/],
    ["WINKIT_SECRET_PROXY_HOST", /bridge upstream/, /fail-at-use/],
    ["x-winkit-proxy-token", /auth header/, /401/],
    ["SERVICE_ENV_NAMES", /stripped/, /proxy-only/],
    ["HOME", /static harness/, /fail-at-boot/],
    ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", /static harness/, /fail-at-boot/],
    ["RANDOM_WHATEVER", /other\/unknown/, /unknown/],
  ];
  for (const [name, clsRe, failRe] of cases) {
    const c = classifyCredVar(name);
    assert.match(c.valueClass, clsRe, `${name} valueClass: ${c.valueClass}`);
    assert.match(c.failureMode, failRe, `${name} failureMode: ${c.failureMode}`);
  }
});

test("runAudit with injected deps: exact image absent -> BLOCKED, creds rows GO from fixture evidence", async (t) => {
  const home = fixtureHome(t);
  const report = await runAudit({ home }, {
    run: dockerStub("winkit-vm:89abcdef01|2026-12-11|3.36GB\n"),
    daemonText: FIXTURE_DAEMON,
    expectedImage: "winkit-vm:0123456789",
  });
  assert.equal(report.verdict, "BLOCKED");
  const byId = Object.fromEntries(report.rows.map((r) => [r.id, r]));
  assert.equal(byId["vm-image-exact"].verdict, "BLOCKED");
  assert.equal(byId["vm-must-be-running"].verdict, "BLOCKED");
  assert.equal(byId["docker-daemon"].verdict, "GO");
  assert.equal(byId["claude-code-package"].verdict, "UNKNOWN"); // unpinned install line in fixture
  assert.equal(byId["provider-host-material"].verdict, "GO");
  assert.match(byId["provider-host-material"].evidence, /profiles=2/);
  assert.equal(byId["workspace-exists"].verdict, "GO");
  for (const row of report.rows.filter((r) => r.id.startsWith("creds-"))) {
    assert.equal(row.verdict, "GO", `${row.id}: ${row.evidence}`);
    assert.match(row.evidence, /public\/winkit\.mjs:\d+/);
  }
  assert.equal(byId["run-exec-argv"].verdict, "GO");
  assert.equal(byId["session-journal-resume"].verdict, "GO");
});

test("runAudit happy path: exact image present -> READY-WITH-NOTES (unpinned rows stay UNKNOWN)", async (t) => {
  const home = fixtureHome(t);
  const report = await runAudit({ home }, {
    run: dockerStub("winkit-vm:0123456789|2026-12-15|3.36GB\n"),
    daemonText: FIXTURE_DAEMON,
    expectedImage: "winkit-vm:0123456789",
  });
  assert.equal(report.verdict, "READY-WITH-NOTES");
  assert.equal(report.rows.find((r) => r.id === "vm-image-exact").verdict, "GO");
  assert.equal(report.rows.find((r) => r.id === "vm-must-be-running").verdict, "GO");
  assert.equal(report.rows.filter((r) => r.verdict === "BLOCKED").length, 0);
});

test("runAudit: pinned claude-code line flips package row to GO", async (t) => {
  const home = fixtureHome(t);
  const pinned = FIXTURE_DAEMON.replace("@anthropic-ai/claude-code ", "@anthropic-ai/claude-code@2.1.42 ");
  const report = await runAudit({ home }, {
    run: dockerStub("winkit-vm:0123456789|2026-12-15|3.36GB\n"),
    daemonText: pinned,
    expectedImage: "winkit-vm:0123456789",
  });
  assert.equal(report.rows.find((r) => r.id === "claude-code-package").verdict, "GO");
});

test("parseArgs: audit default, --fail-on-blocked, --home", () => {
  assert.equal(parseArgs([]).failOnBlocked, false);
  assert.equal(parseArgs(["audit"]).failOnBlocked, false);
  assert.equal(parseArgs(["audit", "--fail-on-blocked"]).failOnBlocked, true);
  assert.ok(parseArgs([]).home.endsWith(".winkit"));
  assert.throws(() => parseArgs(["bogus"]), /unknown command/);
  assert.throws(() => parseArgs(["--nope"]), /unknown flag/);
});
