// Host-global routes must not be reachable by a namespace-bound (tenant)
// session: minting a pairing code is privilege escalation to an unbound
// session, /providers/configure overwrites the operator's vault slot,
// pause-all/resume-all and docker/start are host-wide, and recurring tasks
// belong to one workspace. Unbound local sessions and the operator token
// (the single-user host owner) keep working.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import { isHostOperator, MAX_REQUEST_BODY_BYTES } from "../public/winkit.mjs";

test("isHostOperator: only unbound/operator auth is host-global", () => {
  assert.equal(isHostOperator({ kind: "operator", scope: "workspace", namespace: null }), true);
  assert.equal(isHostOperator({ kind: "session", scope: "workspace", namespace: null }), true, "unbound local owner");
  assert.equal(isHostOperator({ kind: "session", scope: "workspace", namespace: "proj-a" }), false);
  assert.equal(isHostOperator({ kind: "session", scope: "admin", namespace: "proj-a" }), false, "bound admin is still a tenant");
  assert.equal(isHostOperator({ kind: "session", scope: "admin", namespace: null }), true);
  assert.equal(isHostOperator(null), false);
  assert.equal(isHostOperator(undefined), false);
});

test("request body cap is bounded well below the old 512MiB buffer", () => {
  assert.ok(Number.isInteger(MAX_REQUEST_BODY_BYTES));
  assert.ok(MAX_REQUEST_BODY_BYTES <= 64 * 1024 * 1024, "cap " + MAX_REQUEST_BODY_BYTES);
  assert.ok(MAX_REQUEST_BODY_BYTES >= 1024 * 1024, "still fits attachment-bearing run bodies");
});

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-hostgate-home-");
let child;

test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

async function boundSession(wsId) {
  const secret = fs.readFileSync(path.join(HOME, "local-pair"), "utf8").trim();
  const r = await fetch(BASE + "/auth/local-pair", {
    method: "POST",
    headers: { "content-type": "application/json", "x-winkit-workspace": wsId },
    body: JSON.stringify({ secret }),
  });
  assert.equal(r.status, 200);
  return { authorization: "Bearer " + (await r.json()).token, "content-type": "application/json" };
}
const operator = () => ({
  authorization: "Bearer " + fs.readFileSync(path.join(HOME, "token"), "utf8").trim(),
  "content-type": "application/json",
});
const post = (p, headers, body = {}) =>
  fetch(BASE + p, { method: "POST", headers, body: JSON.stringify(body) });

test("HTTP: bound session cannot reach host-global mutations; operator can", async () => {
  const tenant = await boundSession("proj-a");
  const host = operator();

  // Pairing-code mint = escalation to an unbound session.
  assert.equal((await post("/auth/pair/new", tenant)).status, 403);
  assert.equal((await post("/auth/pair/new", host)).status, 200);

  // Provider configure overwrites the operator vault slot; validate:false
  // must not be a tenant's way in. Gate fires before any validation/write.
  const cfg = { providerId: "groq", apiKey: "tenant-key", validate: false };
  assert.equal((await post("/providers/configure", tenant, cfg)).status, 403);
  assert.equal(fs.existsSync(path.join(HOME, "providers.json")), false, "tenant configure wrote nothing");

  // Queue pause/resume is host-wide.
  assert.equal((await post("/runner/pause-all", tenant)).status, 403);
  assert.equal((await post("/runner/resume-all", tenant)).status, 403);
  assert.equal((await post("/runner/pause-all", host)).status, 200);
  assert.equal((await post("/runner/resume-all", host)).status, 200);

  const tenantProfiles = await (await fetch(BASE + "/providers", { headers: tenant })).json();
  assert.deepEqual(tenantProfiles.profiles, [], "tenant sees no operator profile metadata");

  for (const p of ["/metrics/summary", "/metrics/export", "/experiments", "/feedback/summary"]) {
    assert.equal((await fetch(BASE + p, { headers: tenant })).status, 403, p);
    assert.equal((await fetch(BASE + p, { headers: host })).status, 200, p + " operator");
  }

  // Docker runtime control is host-wide (gate before any docker attempt).
  assert.equal((await post("/docker/start", tenant)).status, 403);
});

test("HTTP: recurring tasks are workspace-scoped for bound sessions", async () => {
  const a = await boundSession("proj-a");
  const b = await boundSession("proj-b");
  const host = operator();
  const created = await post("/recurring", a, {
    id: "rec-gate-1", workspaceId: "proj-a", title: "t", prompt: "p", schedule: { kind: "interval", intervalMs: 3600000 },
  });
  assert.equal(created.status, 201, await created.clone().text());

  // Foreign tenant: read/pause/resume/delete all look like not-found.
  assert.equal((await fetch(BASE + "/recurring/rec-gate-1", { headers: b })).status, 404);
  assert.equal((await post("/recurring/rec-gate-1/pause", b)).status, 404);
  assert.equal((await post("/recurring/rec-gate-1/resume", b)).status, 404);
  assert.equal((await fetch(BASE + "/recurring/rec-gate-1", { method: "DELETE", headers: b })).status, 404);
  const listB = await (await fetch(BASE + "/recurring?workspace=proj-b", { headers: b })).json();
  assert.equal(listB.tasks.some((t) => t.id === "rec-gate-1"), false);

  // Owner workspace and operator keep full access; task survived foreign DELETE.
  assert.equal((await fetch(BASE + "/recurring/rec-gate-1", { headers: a })).status, 200);
  assert.equal((await post("/recurring/rec-gate-1/pause", a)).status, 200);
  assert.equal((await fetch(BASE + "/recurring/rec-gate-1", { headers: host })).status, 200);
  assert.equal((await fetch(BASE + "/recurring/rec-gate-1", { method: "DELETE", headers: a })).status, 200);
});
