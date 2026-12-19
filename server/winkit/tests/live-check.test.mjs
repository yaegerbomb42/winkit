// Live-check: pure logic against fixtures + full runs against a local stub
// server on an ephemeral port. No real network, no real secrets.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BYO_KEY_ENV_VARS,
  checkByoKeys,
  formatHuman,
  formatJson,
  healthUrlFor,
  joinUrl,
  ollamaTagsUrl,
  parseArgs,
  parseOllamaTags,
  parseVersionStamp,
  redactSecrets,
  redactUrl,
  runChecks,
  summarize,
  validateHealth,
} from "../scripts/live-check.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "scripts", "live-check.mjs");
const FAKE_KEY = "sk-fake-livecheck-value-1234567890";

/* ── pure helpers ── */

test("joinUrl / healthUrlFor normalize slashes and suffixes", () => {
  assert.equal(joinUrl("https://x.test/apps/winkit/", "VERSION"), "https://x.test/apps/winkit/VERSION");
  assert.equal(joinUrl("https://x.test/apps/winkit", "/VERSION"), "https://x.test/apps/winkit/VERSION");
  assert.equal(healthUrlFor("https://x.test/winkit"), "https://x.test/winkit/health");
  assert.equal(healthUrlFor("https://x.test/winkit/health"), "https://x.test/winkit/health");
  assert.equal(healthUrlFor("http://127.0.0.1:7777/"), "http://127.0.0.1:7777/health");
});

test("ollamaTagsUrl handles scheme-less hosts and /v1 profile bases", () => {
  assert.equal(ollamaTagsUrl("127.0.0.1:11434"), "http://127.0.0.1:11434/api/tags");
  assert.equal(ollamaTagsUrl("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/api/tags");
  assert.equal(ollamaTagsUrl("http://gpu-box:11434/"), "http://gpu-box:11434/api/tags");
  assert.equal(ollamaTagsUrl(""), "http://127.0.0.1:11434/api/tags");
});

test("parseVersionStamp parses the real export stamp shape", () => {
  const stamp = parseVersionStamp(
    "version: 0.2.0\nsource: server/winkit main abc1234\nexport-built: 2026-12-18\nbasePath: /apps/winkit\n",
  );
  assert.deepEqual(stamp, {
    version: "0.2.0",
    source: "server/winkit main abc1234",
    exportBuilt: "2026-12-18",
    basePath: "/apps/winkit",
  });
  assert.equal(parseVersionStamp("<html>not a stamp</html>"), null);
  assert.equal(parseVersionStamp("version: latest\n"), null);
  assert.equal(parseVersionStamp(null), null);
});

test("validateHealth accepts the live runner shape and rejects impostors", () => {
  assert.equal(validateHealth({ ok: true, version: "0.2.0", mode: "runner", runner: true, vmAttach: false }).valid, true);
  assert.equal(validateHealth({ ok: true, version: "v1.2.3", mode: "vm" }).valid, true);
  for (const bad of [
    null,
    "ok",
    { ok: false, version: "0.2.0", mode: "runner" },
    { ok: true, mode: "runner" },
    { ok: true, version: "0.2.0" },
    { ok: true, version: "0.2.0", mode: "runner", vmAttach: "yes" },
  ]) {
    const r = validateHealth(bad);
    assert.equal(r.valid, false, JSON.stringify(bad));
    assert.ok(r.problems.length > 0);
  }
});

test("parseOllamaTags lists model names, tolerates junk", () => {
  assert.deepEqual(
    parseOllamaTags({ models: [{ name: "llama3.1:8b" }, { model: "qwen2.5:7b" }, { nope: 1 }, null] }),
    ["llama3.1:8b", "qwen2.5:7b"],
  );
  assert.deepEqual(parseOllamaTags({}), []);
  assert.deepEqual(parseOllamaTags(null), []);
});

test("checkByoKeys returns names only, ignores empty values", () => {
  const env = { ANTHROPIC_API_KEY: FAKE_KEY, OPENAI_API_KEY: "  ", GROQ_API_KEY: "x" };
  assert.deepEqual(checkByoKeys(env), ["ANTHROPIC_API_KEY", "GROQ_API_KEY"]);
  assert.deepEqual(checkByoKeys({}), []);
  assert.ok(BYO_KEY_ENV_VARS.length >= 5);
});

test("redaction strips URL credentials, secret params, and literal values", () => {
  const url = redactUrl("https://user:hunter2@x.test/winkit/health?token=abc123&mode=runner");
  assert.ok(!url.includes("hunter2") && !url.includes("abc123"), url);
  assert.ok(url.includes("mode=runner"), url);
  assert.equal(redactSecrets(`leaked ${FAKE_KEY} here`, [FAKE_KEY]), "leaked [redacted] here");
  assert.equal(redactSecrets("short stays", ["abc"]), "short stays");
});

test("summarize: exit 0 only with no FAIL; --strict also fails on WARN", () => {
  const mk = (...statuses) => statuses.map((status) => ({ status }));
  assert.deepEqual(summarize(mk("PASS", "SKIP")), {
    counts: { PASS: 1, WARN: 0, FAIL: 0, SKIP: 1 }, verdict: "PASS", exitCode: 0,
  });
  assert.equal(summarize(mk("PASS", "WARN")).exitCode, 0);
  assert.equal(summarize(mk("PASS", "WARN"), { strict: true }).exitCode, 1);
  assert.equal(summarize(mk("WARN", "FAIL")).verdict, "FAIL");
  assert.equal(summarize(mk("FAIL")).exitCode, 1);
});

test("parseArgs: defaults, env, flags, and loud errors", () => {
  const d = parseArgs([], {});
  assert.match(d.pagesUrl, /yaegerbomb42\.github\.io\/apps\/winkit/);
  assert.match(d.runnerUrl, /\/winkit\/health$/);
  assert.equal(d.daemonUrl, null);

  const o = parseArgs(
    ["--daemon-url", "http://127.0.0.1:7777", "--json", "--strict", "--skip", "ollama,byo-keys", "--timeout-ms", "1234"],
    { OLLAMA_HOST: "gpu-box:11434" },
  );
  assert.equal(o.daemonUrl, "http://127.0.0.1:7777");
  assert.equal(o.ollamaHost, "gpu-box:11434");
  assert.equal(o.timeoutMs, 1234);
  assert.ok(o.json && o.strict && o.skip.has("ollama"));

  assert.throws(() => parseArgs(["--nope"], {}), /unknown option/);
  assert.throws(() => parseArgs(["--skip", "nope"], {}), /unknown check/);
  assert.throws(() => parseArgs(["--timeout-ms", "-5"], {}), /positive/);
  assert.throws(() => parseArgs(["--pages-url"], {}), /needs a value/);
});

/* ── stub-server integration ── */

function startStub(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

const healthyStub = (req, res) => {
  const routes = {
    "/apps/winkit/": [200, "text/html", "<html><title>Winkit</title></html>"],
    "/apps/winkit/VERSION": [200, "text/plain", "version: 0.2.0\nsource: test\nexport-built: 2026-12-18\nbasePath: /apps/winkit\n"],
    "/winkit/health": [200, "application/json", JSON.stringify({ ok: true, version: "0.2.0", mode: "runner", runner: true, vmAttach: false })],
    "/health": [200, "application/json", JSON.stringify({ ok: true, version: "0.2.0", mode: "vm", vmAttach: true })],
    "/api/tags": [200, "application/json", JSON.stringify({ models: [{ name: "llama3.1:8b" }, { name: "qwen2.5:7b" }] })],
  };
  const [status, type, body] = routes[req.url] || [404, "text/plain", "nope"];
  res.writeHead(status, { "content-type": type });
  res.end(body);
};

function optsFor(base, extra = {}) {
  return {
    pagesUrl: `${base}/apps/winkit/`,
    runnerUrl: `${base}/winkit`,
    daemonUrl: base,
    ollamaHost: base,
    timeoutMs: 2000,
    json: false,
    strict: false,
    skip: new Set(),
    ...extra,
  };
}

test("runChecks: everything healthy -> all PASS, exit 0, secret never printed", async () => {
  const { server, base } = await startStub(healthyStub);
  try {
    const result = await runChecks(optsFor(base), { env: { ANTHROPIC_API_KEY: FAKE_KEY } });
    assert.equal(result.verdict, "PASS");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.checks.map((c) => [c.id, c.status]), [
      ["pages", "PASS"], ["version", "PASS"], ["runner", "PASS"], ["daemon", "PASS"],
      ["ollama", "PASS"], ["byo-keys", "PASS"], ["model-path", "PASS"],
    ]);
    const ollama = result.checks.find((c) => c.id === "ollama");
    assert.match(ollama.detail, /llama3\.1:8b/);
    for (const rendered of [formatHuman(result), formatJson(result)]) {
      assert.ok(!rendered.includes(FAKE_KEY), "key value leaked into output");
      assert.ok(rendered.includes("ANTHROPIC_API_KEY"));
    }
  } finally {
    server.close();
  }
});

test("runChecks: dead runner FAILs, missing Ollama/key only WARN, no crash", async () => {
  const { server, base } = await startStub(healthyStub);
  const dead = "http://127.0.0.1:1"; // nothing listens on port 1
  try {
    const result = await runChecks(
      optsFor(base, { runnerUrl: `${dead}/winkit`, daemonUrl: null, ollamaHost: dead, timeoutMs: 1000 }),
      { env: {} },
    );
    const byId = Object.fromEntries(result.checks.map((c) => [c.id, c]));
    assert.equal(byId.pages.status, "PASS");
    assert.equal(byId.runner.status, "FAIL");
    assert.ok(byId.runner.hint);
    assert.equal(byId.daemon.status, "SKIP");
    assert.equal(byId.ollama.status, "WARN");
    assert.match(byId.ollama.hint, /ollama\.com/);
    assert.equal(byId["byo-keys"].status, "WARN");
    assert.equal(byId["model-path"].status, "WARN");
    assert.equal(result.verdict, "FAIL");
    assert.equal(result.exitCode, 1);
  } finally {
    server.close();
  }
});

test("runChecks: impostor health payload and empty Ollama are caught", async () => {
  const { server, base } = await startStub((req, res) => {
    if (req.url === "/winkit/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ hello: "world" })); }
    if (req.url === "/api/tags") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ models: [] })); }
    return healthyStub(req, res);
  });
  try {
    const result = await runChecks(optsFor(base), { env: {} });
    const byId = Object.fromEntries(result.checks.map((c) => [c.id, c]));
    assert.equal(byId.runner.status, "FAIL");
    assert.match(byId.runner.detail, /health shape is wrong/);
    assert.equal(byId.ollama.status, "WARN");
    assert.match(byId.ollama.detail, /no models/);
    assert.equal(result.exitCode, 1);
  } finally {
    server.close();
  }
});

test("runChecks: a hanging endpoint times out instead of hanging the check", async () => {
  const { server, base } = await startStub((req, res) => {
    if (req.url === "/winkit/health") return; // never answer
    return healthyStub(req, res);
  });
  try {
    const result = await runChecks(optsFor(base, { timeoutMs: 150 }), { env: {} });
    const runner = result.checks.find((c) => c.id === "runner");
    assert.equal(runner.status, "FAIL");
    assert.match(runner.detail, /timed out after 150ms/);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test("CLI: --json against the stub exits 0 and parses; bad flag exits 2", async () => {
  const { server, base } = await startStub(healthyStub);
  const run = (args, env = {}) => new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env } },
      (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
  });
  try {
    const okRun = await run([
      "--pages-url", `${base}/apps/winkit/`,
      "--runner-url", `${base}/winkit/health`,
      "--ollama-host", base,
      "--json",
    ], { OPENAI_API_KEY: FAKE_KEY });
    assert.equal(okRun.code, 0, okRun.stderr);
    const parsed = JSON.parse(okRun.stdout);
    assert.equal(parsed.verdict, "PASS");
    assert.ok(!okRun.stdout.includes(FAKE_KEY));

    const bad = await run(["--frobnicate"]);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /unknown option/);
  } finally {
    server.close();
  }
});
