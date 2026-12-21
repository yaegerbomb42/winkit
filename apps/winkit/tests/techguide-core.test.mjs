import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { RunJournal } from "../src/techguide/persistence/journal";
import {
  CapabilityBroker,
  sanitizeProxyPath,
  assertSafeEgressUrl,
  redactSecrets,
} from "../src/techguide/security/broker";
import { detectExecutionRecipe, githubSlug } from "../src/techguide/recipes/repoRecipe";
import {
  defaults,
  resolveModelRoute,
  selectOllamaTierModel,
  localOrigin,
} from "../src/techguide/router/modelRouter";
const folder = mkdtempSync("/tmp/winkit-");
test.after(() => rmSync(folder, { recursive: true, force: true }));
test("path confinement including symlinks", () => {
  symlinkSync("/tmp", folder + "/link");
  for (const p of ["../etc", "link/a", "a/../../b", "%2e%2e", "..\\foo"])
    assert.throws(() => sanitizeProxyPath(folder, p));
  assert.equal(sanitizeProxyPath(folder, "ok"), folder + "/ok");
});
test("private, alternate, credentialed and off-list targets rejected", () => {
  for (const host of [
    "127.1",
    "10.0.0.1",
    "localhost",
    "0x7f000001",
    "[::1]",
    "[fc00::1]",
    "169.254.169.254",
    "192.168.1.1",
    "172.16.1.2",
  ])
    assert.throws(() => assertSafeEgressUrl("https://" + host, [host]));
  assert.throws(() => assertSafeEgressUrl("https://api.github.com"));
  assert.throws(() =>
    assertSafeEgressUrl("https://a@api.github.com", ["api.github.com"]),
  );
  assert.throws(() => localOrigin("https://example.com"));
  assert.throws(() => githubSlug("https://github.com/a/b?key=foo"));
  assert(
    !redactSecrets("Bearer testsecret sk-secret ghp_secret").includes("secret"),
  );
});
const request = {
  id: "test",
  idempotencyKey: "cmd",
  capability: "exec.run",
  riskTier: "T2",
  target: "launch",
  payload: {},
};
test("approval is scoped and single-use across restarts, disabled tools never run", async () => {
  const db = new RunJournal(folder + "/a"),
    key = randomBytes(32),
    broker = new CapabilityBroker(db, key, folder);
  const t = broker.issueApproval(request);
  assert(!broker.verifyApproval({ ...request, target: "other" }, t));
  assert(!broker.verifyApproval(request, { ...t, signature: "broken" }));
  assert(broker.verifyApproval(request, t));
  assert(
    !new CapabilityBroker(
      new RunJournal(folder + "/a"),
      key,
      folder,
    ).verifyApproval(request, t),
  );
  const runner = async () => {
    throw Error();
  };
  assert.equal(
    (await broker.execute(request, { toolsDisabled: true, runner })).outcome,
    "FAILED",
  );
  await assert.rejects(broker.execute(request, { runner }), /Approval/);
});
test("durable idempotency and hash chain, interrupted calls not retried", async () => {
  const db = new RunJournal(folder + "/b"),
    key = randomBytes(32),
    broker = new CapabilityBroker(db, key, folder);
  let calls = 0;
  const runner = async () => {
    calls++;
    throw Error("interruption");
  };
  const opts = { runner, approval: broker.issueApproval(request) };
  const [one, two] = await Promise.all([
    broker.execute(request, opts),
    broker.execute(request, opts),
  ]);
  assert.equal(one.outcome, "UNCERTAIN");
  assert.equal(two.outcome, "UNCERTAIN");
  const reopened = new RunJournal(folder + "/b");
  assert.deepEqual(
    one,
    await new CapabilityBroker(reopened, key, folder).execute(request, opts),
  );
  assert.equal(calls, 1);
  assert.equal(reopened.replayFrom("test", 1)[0].seq, 2);
  assert(
    reopened.replayFrom("test").some((f) => f.type === "Checkpoint.Created"),
  );
  reopened.db.exec("DELETE FROM frames WHERE seq=2");
  assert.throws(() => reopened.replayFrom("test"), /integrity/);
});
test("eight recipes and actionable exclusions", () => {
  for (const [id, deps] of Object.entries({
    nextjs: ["next"],
    "vite-react": ["react", "vite"],
    vue: ["vue", "vite"],
    svelte: ["svelte", "vite"],
    astro: ["astro"],
    express: ["express"],
    static: [],
    flask: [],
  })) {
    const r = detectExecutionRecipe({
      files:
        id === "static"
          ? ["index.html"]
          : id === "flask"
            ? ["app.py"]
            : ["server.js"],
      packageJson: {
        dependencies: Object.fromEntries(deps.map((k) => [k, "1"])),
      },
      requirements: "Flask==3",
    });
    assert(r.supported);
    assert.equal(r.recipeId, id);
    assert(r.defaultPort > 0);
  }
  for (const file of ["Cargo.toml", "x.sln", "app.py"])
    assert(!detectExecutionRecipe({ files: [file] }).supported);
});
test("no silent paid route, local hardware tiers and budget gates", () => {
  const cfg = {
      power: "Local Ollama",
      localVm: "",
      effort: "",
      oversight: "",
      context: "",
      permissions: "",
    },
    limits = { ram: 16, task: 1, daily: 1, provider: "OpenAI" },
    keys = { ...defaults, Ollama: "", OpenAI: "key" };
  assert.equal(resolveModelRoute(cfg, keys, limits, 0), null);
  cfg.power = "Free remote";
  assert.equal(resolveModelRoute(cfg, keys, limits, 0), null);
  assert.equal(
    resolveModelRoute(cfg, { ...keys, OpenRouter: "x" }, limits, 0)?.isPaid,
    false,
  );
  cfg.power = "Paid BYOK";
  assert(!resolveModelRoute(cfg, keys, limits, 1));
  assert(!resolveModelRoute(cfg, keys, { ...limits, task: 0 }, 0));
  assert(resolveModelRoute(cfg, keys, limits, 0)?.isPaid);
  assert.deepEqual(
    [6, 12, 24, 32, 64].map((n) => selectOllamaTierModel(n).contextWindow),
    [8192, 16384, 16384, 24576, 32768],
  );
});
