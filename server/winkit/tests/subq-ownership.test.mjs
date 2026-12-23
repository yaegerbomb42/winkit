import test from "node:test";
import assert from "node:assert/strict";
import * as daemon from "../public/winkit.mjs";
import { sharedRunPayload } from "../daemon/runs/library.mjs";

const data = {
  profiles: {
    "free-groq": { id: "free-groq", owner: "local", providerId: "groq", protocol: "openai-chat", baseUrl: "https://api.groq.com/openai/v1", model: "m-local", models: ["m-local"], enabled: true },
    "tenant-a": { id: "tenant-a", owner: "uaaaa-", providerId: "groq", protocol: "openai-chat", baseUrl: "https://api.groq.com/openai/v1", model: "m-a", models: ["m-a"], enabled: true },
    "tenant-b": { id: "tenant-b", owner: "ubbbb-", providerId: "groq", protocol: "openai-chat", baseUrl: "https://api.groq.com/openai/v1", model: "m-b", models: ["m-b"], enabled: true },
  },
  active: { local: "free-groq", "uaaaa-": "tenant-a", "ubbbb-": "tenant-b" },
};
const secrets = {
  "local:profile:free-groq": { value: "local-key" },
  "uaaaa-:profile:tenant-a": { value: "a-key" },
  "ubbbb-:profile:tenant-b": { value: "b-key" },
};

test("effective namespace: proxy-shaped operator token is bound to header account", () => {
  const ns = daemon.effectiveNamespace({ namespace: null }, { "x-winkit-workspace": "uaaaa-default" });
  assert.equal(daemon.namespaceAllows(ns, "uaaaa-default"), true);
  assert.equal(daemon.namespaceAllows(ns, "ubbbb-default"), false);
  // legitimate operator paths preserved
  assert.equal(daemon.effectiveNamespace({ namespace: null }, {}), null);
  assert.equal(daemon.effectiveNamespace({ namespace: null }, { "x-winkit-workspace": "default" }), null);
  assert.equal(daemon.effectiveNamespace({ namespace: "uaaaa-default" }, { "x-winkit-workspace": "ubbbb-default" }), "uaaaa-default");
});

test("profile resolution: tenant cannot spend operator or other tenant key", () => {
  assert.equal(daemon.resolveProfileUpstream("free-groq", { data, secrets, callerOwner: "uaaaa-" }), null);
  assert.equal(daemon.resolveProfileUpstream("tenant-b", { data, secrets, callerOwner: "uaaaa-" }), null);
  assert.equal(daemon.resolveProfileUpstream("tenant-a", { data, secrets, callerOwner: "uaaaa-" }).apiKey, "a-key");
  // useActiveProfile resolves caller's own active, never local/other
  assert.equal(daemon.resolveProfileUpstream(null, { data, secrets, callerOwner: "uaaaa-" }).profileId, "tenant-a");
  const noOwn = { profiles: { "free-groq": data.profiles["free-groq"], "tenant-b": data.profiles["tenant-b"] }, active: { local: "free-groq", "ubbbb-": "tenant-b" } };
  assert.equal(daemon.resolveProfileUpstream(null, { data: noOwn, secrets, callerOwner: "uaaaa-" }), null);
  // operator/local preserved
  assert.equal(daemon.resolveProfileUpstream("free-groq", { data, secrets, callerOwner: "local" }).apiKey, "local-key");
  assert.equal(daemon.resolveProfileUpstream(null, { data, secrets, callerOwner: "local" }).profileId, "free-groq");
});

test("preflight: cross-owner profile is doomed, own profile passes", () => {
  const resolveProfile = (id, opts) => daemon.resolveProfileUpstream(id, { data, secrets, ...(opts || {}) });
  const bad = daemon.runProviderPreflight({ profileId: "free-groq" }, { callerOwner: "uaaaa-", resolveProfile });
  assert.ok(bad && bad.status === 422);
  const good = daemon.runProviderPreflight({ profileId: "tenant-a" }, { callerOwner: "uaaaa-", resolveProfile });
  assert.equal(good, null);
});

test("routing plan: candidates filtered to caller owner", () => {
  const plan = daemon.resolveRoutingPlan({ strategy: "priority" }, { callerOwner: "uaaaa-", data, secrets });
  assert.deepEqual(plan.candidates.map((c) => c.profileId), ["tenant-a"]);
});

test("caller owner derives from workspace scope", () => {
  assert.equal(daemon.callerOwnerForWorkspace("uaaaa-default"), "uaaaa-");
  assert.equal(daemon.callerOwnerForWorkspace("default"), "local");
});

test("share payload carries no runId or workspace/session ids", () => {
  const meta = { runId: "123e4567-e89b-12d3-a456-426614174000", workspaceId: "ubbbb-default", sessionId: "sess-b", prompt: "hi", status: "done", startedAt: "2026-12-22T00:00:00Z", endedAt: "2026-12-22T00:01:00Z", model: "m", accounting: {} };
  const payload = sharedRunPayload(meta, [], { now: 0 });
  const text = JSON.stringify(payload);
  assert.ok(!text.includes(meta.runId));
  assert.ok(!text.includes("ubbbb-default"));
  assert.ok(!text.includes("sess-b"));
});
