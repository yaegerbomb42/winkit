import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const h = await import("../src/lib/healthStatus.ts");

const onlineDaemon = (over = {}) => ({
  vm: "running",
  docker: true,
  image: true,
  version: "1.2.3",
  hostModel: "Mac mini",
  hostPlatform: "darwin",
  cores: 10,
  runner: {
    mode: "runner",
    runnerEnabled: true,
    pausedAll: false,
    queueDepth: 0,
    activeJobs: 0,
    maxConcurrentJobs: 3,
    capsExceeded: null,
  },
  ...over,
});
const provider = { label: "OpenRouter", model: "some/model" };
const rows = (input) => h.deriveHealth(input);
const byId = (input, id) => rows(input).find((r) => r.id === id);

test("all healthy: four rows in glance order, summary Ready", () => {
  const input = { link: "online", daemon: onlineDaemon(), provider };
  assert.deepEqual(rows(input).map((r) => r.id), ["runner", "vm", "provider", "queue"]);
  assert.equal(byId(input, "runner").value, "Online");
  assert.match(byId(input, "runner").detail, /Mac mini · 10 cores · daemon 1\.2\.3 · runner mode/);
  assert.equal(byId(input, "vm").tone, "ok");
  assert.equal(byId(input, "provider").value, "OpenRouter");
  assert.equal(byId(input, "queue").value, "Idle");
  assert.equal(h.healthSummary(rows(input)), "Ready");
});

test("unpaired: runner idle, vm/queue honestly unknown, never green", () => {
  const input = { link: "unpaired", daemon: null, provider };
  assert.equal(byId(input, "runner").value, "Not paired");
  assert.equal(byId(input, "vm").tone, "unknown");
  assert.equal(byId(input, "queue").tone, "unknown");
  assert.ok(rows(input).every((r) => r.id === "provider" || r.tone !== "ok"));
  assert.equal(h.healthSummary(rows(input)), "Not set up yet");
});

test("offline: runner bad, vm/queue unknown rather than stale claims", () => {
  const input = { link: "offline", daemon: null, provider };
  assert.equal(byId(input, "runner").tone, "bad");
  assert.equal(byId(input, "vm").value, "Unknown");
  assert.equal(byId(input, "queue").value, "Unknown");
  assert.equal(h.healthSummary(rows(input)), "Daemon offline");
});

test("auth: token rejected is named, summary points at pairing", () => {
  const input = { link: "auth", daemon: null, provider };
  assert.equal(byId(input, "runner").value, "Token rejected");
  assert.equal(h.healthSummary(rows(input)), "Pairing needs attention");
});

test("vm states: starting/building/paused warn, off explains itself", () => {
  const at = (daemon) => byId({ link: "online", daemon, provider }, "vm");
  assert.equal(at(onlineDaemon({ vm: "starting" })).tone, "warn");
  assert.equal(at(onlineDaemon({ vm: "building" })).value, "Building image");
  assert.equal(at(onlineDaemon({ vm: "paused" })).tone, "warn");
  assert.match(at(onlineDaemon({ vm: "off", docker: false })).detail, /Docker is not running/);
  assert.match(at(onlineDaemon({ vm: "off", image: false })).detail, /not built yet/);
  assert.equal(at(onlineDaemon({ vm: "off" })).tone, "idle");
  // Running without Docker is degraded, not ok.
  assert.equal(at(onlineDaemon({ docker: false })).tone, "warn");
});

test("provider: missing or switched off warns and blocks Ready", () => {
  const none = { link: "online", daemon: onlineDaemon(), provider: null };
  assert.equal(byId(none, "provider").value, "Not configured");
  assert.equal(h.healthSummary(rows(none)), "No model connected");
  const off = { link: "online", daemon: onlineDaemon(), provider: { ...provider, enabled: false } };
  assert.equal(byId(off, "provider").value, "Switched off");
  assert.equal(h.healthSummary(rows(off)), "No model connected");
});

test("queue: working/queued/paused/capped/runner-off from real runner state", () => {
  const at = (runner) => byId({ link: "online", daemon: onlineDaemon({ runner }), provider }, "queue");
  const base = onlineDaemon().runner;
  const working = at({ ...base, activeJobs: 2, queueDepth: 1 });
  assert.equal(working.value, "Working");
  assert.equal(working.detail, "2 running of 3 · 1 queued");
  assert.equal(at({ ...base, queueDepth: 2 }).value, "Queued");
  assert.equal(at({ ...base, pausedAll: true }).value, "Paused");
  assert.equal(at({ ...base, runnerEnabled: false }).value, "Runner off");
  const capped = at({ ...base, capsExceeded: "Daily spend cap reached" });
  assert.equal(capped.value, "Capped");
  assert.equal(capped.detail, "Daily spend cap reached");
});

test("queue: older daemon without runner status is unavailable, not idle", () => {
  const input = { link: "online", daemon: onlineDaemon({ runner: null }), provider };
  assert.equal(byId(input, "queue").value, "Unavailable");
  assert.equal(byId(input, "queue").tone, "unknown");
  assert.equal(h.healthSummary(rows(input)), "Checking…");
});

test("summary: a warn row is named instead of a generic warning", () => {
  const input = { link: "online", daemon: onlineDaemon({ vm: "paused" }), provider };
  assert.equal(h.healthSummary(rows(input)), "VM: paused");
});

test("formatCheckedAgo: clamps skew, scales units, null without a timestamp", () => {
  const now = 1_000_000_000;
  assert.equal(h.formatCheckedAgo(now, null), null);
  assert.equal(h.formatCheckedAgo(now, undefined), null);
  assert.equal(h.formatCheckedAgo(now, now + 30_000), "just now");
  assert.equal(h.formatCheckedAgo(now, now - 2_000), "just now");
  assert.equal(h.formatCheckedAgo(now, now - 12_000), "12s ago");
  assert.equal(h.formatCheckedAgo(now, now - 3 * 60_000), "3m ago");
  assert.equal(h.formatCheckedAgo(now, now - 2 * 3_600_000), "2h ago");
});
