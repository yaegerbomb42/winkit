import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-http-home-");
const BUILD_SHA = "0123456789abcdef0123456789abcdef01234567";
let child;

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE + "/ping");
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
}

test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_BUILD_SHA: BUILD_SHA, OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) codeFromLog = m[m.length - 1].slice(5);
  });
  await waitUp();
});

test.after(() => {
  child?.kill("SIGTERM");
});

function latestCode() {
  // Pairing codes are printed to daemon stdout; read them from the operator log file instead is not possible,
  // so capture stdout.
  return codeFromLog;
}
let codeFromLog = "";

/** Pairing output is asynchronous: poll for the printed code instead of racing a fixed sleep. */
async function waitForCode(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (latestCode()) return latestCode();
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("daemon did not print a pairing code");
}

const pair = (code, headers = {}) =>
  fetch(BASE + "/auth/pair", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers }, body: JSON.stringify({ code }) });

function upgrade(pathname, headers = {}) {
  return new Promise((resolve) => {
    const s = net.connect(PORT, "127.0.0.1", () => {
      const h = { Host: "127.0.0.1:" + PORT, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers };
      s.write("GET " + pathname + " HTTP/1.1\r\n" + Object.entries(h).map(([k, v]) => k + ": " + v).join("\r\n") + "\r\n\r\n");
    });
    let buf = "";
    const done = () => {
      resolve(buf.split("\r\n")[0] || "closed");
      s.destroy();
    };
    s.on("data", (d) => {
      buf += d;
      if (buf.includes("\r\n")) done();
    });
    s.on("close", () => resolve(buf.split("\r\n")[0] || "closed"));
    setTimeout(done, 2000);
  });
}

let session = "";

test("HTTP: host/origin policy, pairing, sessions", async () => {
  assert.equal((await fetch(BASE + "/ping")).status, 200);
  const health = await (await fetch(BASE + "/health")).json();
  assert.equal(health.ok, true);
  assert.equal(health.commit, BUILD_SHA, "/health reports the deployed commit");
  assert.equal(typeof health.version, "string");
  const badHost = await new Promise((resolve) => {
    http.get({ host: "127.0.0.1", port: PORT, path: "/ping", headers: { host: "evil.example:" + PORT } }, (r) => {
      resolve(r.statusCode);
      r.resume();
    });
  });
  assert.equal(badHost, 421);
  const badOrigin = await fetch(BASE + "/state", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-private-network": "true" } });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers.get("access-control-allow-origin"), null);
  const good = await fetch(BASE + "/state", { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-private-network": "true" } });
  assert.equal(good.status, 204);
  assert.equal(good.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.equal(good.headers.get("access-control-allow-private-network"), "true");

  assert.equal((await fetch(BASE + "/state")).status, 401);
  const code = await waitForCode();
  assert.ok(code, "pairing code printed");
  assert.equal((await pair("wrong-code-that-is-long-enough")).status, 401);
  const ok = await pair(code);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  session = body.token;
  assert.equal(body.scope, "workspace");
  assert.match(ok.headers.get("set-cookie") || "", /winkit_session=.*HttpOnly.*SameSite=Strict/);
  assert.equal((await pair(code)).status, 401, "pairing code is one-time");

  const auth = { authorization: "Bearer " + session };
  const state = await fetch(BASE + "/state", { headers: auth });
  assert.equal(state.status, 200);
  const st = await state.json();
  assert.equal(st.commit, BUILD_SHA, "/state reports the deployed commit");
  assert.equal(st.workspaceId, "default");
  assert.equal(st.screen, null);
  assert.equal(st.vnc.ticketEndpoint, "/workspaces/default/vnc/ticket");
  assert.ok(st.compute.capabilities.safeCpus >= 1);
  assert.equal((await fetch(BASE + "/state", { headers: { cookie: "winkit_session=" + session } })).status, 200);
  assert.equal((await fetch(BASE + "/state?workspace=../x", { headers: auth })).status, 400);
  assert.equal((await fetch(BASE + "/workspaces/proj-2/state", { headers: auth })).status, 200);
  assert.equal(fs.statSync(path.join(HOME, "workspaces", "proj-2")).mode & 0o777, 0o700);
});

test("HTTP: operator token still works for manual pairing", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  assert.equal((await fetch(BASE + "/state", { headers: { authorization: "Bearer " + token } })).status, 200);
  const r = await pair(token);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).method, "operator-token");
});

test("HTTP: workspace namespaces isolate sessions and runs", async () => {
  const secret = fs.readFileSync(path.join(HOME, "local-pair"), "utf8").trim();
  const bind = (id) =>
    fetch(BASE + "/auth/local-pair", { method: "POST", headers: { "content-type": "application/json", "x-winkit-workspace": id }, body: JSON.stringify({ secret }) });
  const paired = await bind("proj-a");
  assert.equal(paired.status, 200);
  const authA = { authorization: "Bearer " + (await paired.json()).token };
  assert.equal((await fetch(BASE + "/workspaces/proj-a/state", { headers: authA })).status, 200);
  assert.equal((await fetch(BASE + "/workspaces/proj-b/state", { headers: authA })).status, 403);
  assert.equal((await fetch(BASE + "/state?workspace=proj-b", { headers: authA })).status, 403);
  assert.equal((await fetch(BASE + "/workspaces/proj-a/vnc/ticket", { method: "POST", headers: authA })).status, 200);
  assert.equal((await fetch(BASE + "/workspaces/proj-b/vnc/ticket", { method: "POST", headers: authA })).status, 403);

  fs.mkdirSync(path.join(HOME, "runs"), { recursive: true });
  const meta = (id, wsId) =>
    fs.writeFileSync(path.join(HOME, "runs", id + ".meta.json"), JSON.stringify({ runId: id, workspaceId: wsId, status: "completed", startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:01:00.000Z", lastSeq: 0 }));
  meta("run-a", "proj-a");
  meta("run-b", "proj-b");
  const listed = await (await fetch(BASE + "/runs", { headers: authA })).json();
  assert.deepEqual(listed.runs.map((r) => r.runId), ["run-a"]);
  assert.equal((await fetch(BASE + "/runs/run-a/status", { headers: authA })).status, 200);
  assert.equal((await fetch(BASE + "/runs/run-b/status", { headers: authA })).status, 404);
  assert.equal((await fetch(BASE + "/runs/run-b/stream", { headers: authA })).status, 404);
  assert.equal((await fetch(BASE + "/runs/run-b/stop", { method: "POST", headers: authA })).status, 404);
  // Operator sessions stay unrestricted.
  const operator = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  assert.equal((await fetch(BASE + "/runs/run-b/status", { headers: { authorization: "Bearer " + operator } })).status, 200);
  assert.equal((await fetch(BASE + "/workspaces/proj-b/state", { headers: { authorization: "Bearer " + operator } })).status, 200);
});

test("HTTP: pairing is rate limited", async () => {
  let limited = false;
  for (let i = 0; i < 15; i++) {
    const r = await pair("bad-" + i);
    if (r.status === 429) limited = true;
  }
  assert.equal(limited, true);
});

async function ensureSession() {
  if (!session) session = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
}

test("HTTP: VNC ticket proxy rejects missing, reused, foreign tickets", async () => {
  await ensureSession();
  const auth = { authorization: "Bearer " + session };
  // A per-test workspace keeps this deterministic: the default container name is
  // global to the host, so a sibling agent's live VM would turn the expected
  // "display unavailable" 503 into a successful 101 upgrade.
  const WS = "vnc-test-" + process.pid;
  const vnc = (suffix = "") => `/workspaces/${WS}/vnc` + suffix;
  assert.equal((await fetch(BASE + vnc("/ticket"), { method: "POST" })).status, 401);
  const issue = async () => (await (await fetch(BASE + vnc("/ticket"), { method: "POST", headers: auth })).json()).ticket;
  assert.match(await upgrade(vnc()), /401/);
  const t = await issue();
  assert.match(await upgrade(vnc("?ticket=" + t), { Origin: "https://evil.example" }), /403/);
  assert.match(await upgrade(vnc("?ticket=" + t), { Host: "evil.example:" + PORT }), /421/);
  // This workspace's VM is not running, so a valid ticket reaches the "display
  // unavailable" branch and is consumed.
  assert.match(await upgrade(vnc("?ticket=" + t), { Origin: "http://localhost:3000" }), /503/);
  assert.match(await upgrade(vnc("?ticket=" + t), { Origin: "http://localhost:3000" }), /401/);
  // The daemon's own origin (the viewer page) is Host-gated and must not be rejected with 403.
  const t3 = await issue();
  assert.match(await upgrade(vnc("?ticket=" + t3), { Origin: BASE }), /503/);
  assert.equal((await fetch(BASE + vnc("/view?ticket=nope"))).status, 401);
  const t2 = await issue();
  const view = await fetch(BASE + vnc("/view?ticket=" + t2));
  assert.equal(view.status, 200);
  const viewerHtml = await view.text();
  assert.match(viewerHtml, /RFB/);
  assert.match(viewerHtml, /location\.pathname/, "viewer base is derived from the page URL");
});

test("HTTP: checkpoints via daemon routes", async () => {
  await ensureSession();
  const auth = { authorization: "Bearer " + session, "content-type": "application/json" };
  const work = fs.existsSync(path.join(HOME, "workspace")) ? path.join(HOME, "workspace") : path.join(HOME, "workspaces", "default");
  const snap = async () => (await (await fetch(BASE + "/workspace/checkpoint", { method: "POST", headers: auth })).json()).sha;
  const a = await snap();
  fs.writeFileSync(path.join(work, "hello.txt"), "hello\n");
  const b = await snap();
  assert.notEqual(a, b);
  const diff = await (await fetch(BASE + "/workspace/diff?from=" + a + "&to=" + b, { headers: auth })).json();
  assert.equal(diff.stats.filesChanged, 1);
  assert.equal(diff.files[0].path, "hello.txt");
  assert.equal(diff.files[0].status, "A");
  const rb = await fetch(BASE + "/workspace/rollback", { method: "POST", headers: auth, body: JSON.stringify({ targetSha: a }) });
  assert.equal(rb.status, 200);
  const r = await rb.json();
  assert.equal(r.event, "rollback");
  assert.ok(r.backupSha);
  assert.equal(fs.existsSync(path.join(work, "hello.txt")), false);
  const undo = await fetch(BASE + "/workspace/rollback", { method: "POST", headers: auth, body: JSON.stringify({ targetSha: r.backupSha }) });
  assert.equal(undo.status, 200);
  assert.equal(fs.readFileSync(path.join(work, "hello.txt"), "utf8"), "hello\n");
  assert.equal((await fetch(BASE + "/workspace/rollback", { method: "POST", headers: auth, body: JSON.stringify({ targetSha: "zz" }) })).status, 400);
  assert.equal((await fetch(BASE + "/workspace/diff?from=" + a + "&to=" + b)).status, 401);
});

test("HTTP: doomed run is rejected 422 before 202/reserve, slot stays free", async () => {
  await ensureSession();
  const auth = { authorization: "Bearer " + session, "content-type": "application/json" };
  const post = (body) => fetch(BASE + "/runs", { method: "POST", headers: auth, body: JSON.stringify(body) });
  // No provider/key/model at all: used to answer 202, reserve the slot and
  // create a journal, then die in-stream. Now: honest 422 up front.
  const r1 = await post({ prompt: "do a thing" });
  assert.equal(r1.status, 422);
  const b1 = await r1.json();
  assert.equal(b1.code, "provider_key_missing");
  assert.match(b1.error, /add a provider key/i);
  assert.equal(b1.runId, undefined);
  // Legacy shape naming a key-required provider without a key: also doomed.
  const r2 = await post({ task: "do a thing", provider: "openrouter", model: "some/model:free" });
  assert.equal(r2.status, 422);
  assert.equal((await r2.json()).code, "provider_key_missing");
  // Missing vault profile: 422, not a stderr frame after 202.
  const r3 = await post({ prompt: "do a thing", provider: { profileId: "no-such-profile" } });
  assert.equal(r3.status, 422);
  assert.equal((await r3.json()).code, "provider_profile_not_found");
  // Slot/journal untouched: a repeat is another 422 (never 409 wedged),
  // and no run was listed for the rejected attempts.
  assert.equal((await post({ prompt: "do a thing" })).status, 422);
  const listed = await (await fetch(BASE + "/runs", { headers: auth })).json();
  assert.ok(!listed.runs.some((r) => r.status === "running"), "no doomed run left running");
});
