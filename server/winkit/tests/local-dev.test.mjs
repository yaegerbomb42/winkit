import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tmp } from "./helpers.mjs";

const auth = await import("../src/lib/server/auth.ts");
const localPair = await import("../src/lib/server/local-pair.ts");
const route = await import("../src/app/api/daemon/local-pair/route.ts");
const clientDaemon = await import("../src/lib/daemon.ts");
const auto = await import("../src/lib/autoCompute.ts");

const PORT = 18600 + Math.floor(Math.random() * 300);
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-localpair-home-");
let child;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/ping")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
}

test.before(async () => {
  process.env.WINKIT_HOME = HOME;
  process.env.WINKIT_DAEMON_PORT = String(PORT);
  process.env.NODE_ENV = "development";
  delete process.env.WINKIT_LOCAL_AUTOPAIR;
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitUp();
});

test.after(() => {
  child?.kill("SIGTERM");
});

const req = (method, headers = {}) =>
  new Request("http://localhost:3000/api/daemon/local-pair", { method, headers: { host: "localhost:3000", ...headers } });

test("daemon writes a private host-only local-pair secret", () => {
  const file = path.join(HOME, "local-pair");
  assert.ok(fs.existsSync(file));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(file, "utf8").trim(), /^[A-Za-z0-9_-]{32,128}$/);
});

test("daemon local-pair exchange rejects wrong secrets and accepts the host secret", async () => {
  const bad = await fetch(BASE + "/auth/local-pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret: "x".repeat(43) }) });
  assert.equal(bad.status, 401);
  const secret = fs.readFileSync(path.join(HOME, "local-pair"), "utf8").trim();
  const ok = await fetch(BASE + "/auth/local-pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret }) });
  assert.equal(ok.status, 200);
  const j = await ok.json();
  assert.ok(j.token);
  const state = await fetch(BASE + "/state", { headers: { authorization: "Bearer " + j.token } });
  assert.equal(state.status, 200);
  // The browser-facing one-time pairing code flow is unchanged and still rejects bogus codes.
  const pair = await fetch(BASE + "/auth/pair", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify({ code: secret }) });
  assert.equal(pair.status, 401);
  // Remote web pages still cannot reach the exchange.
  const remote = await fetch(BASE + "/auth/local-pair", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ secret }) });
  assert.equal(remote.status, 403);
});

test("local-pair route succeeds on loopback when the pairing file exists (no accounts yet)", async () => {
  const res = await route.POST(req("POST", { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }));
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.available, true);
  assert.ok(j.token);
  const state = await fetch(BASE + "/state", { headers: { authorization: "Bearer " + j.token } });
  assert.equal(state.status, 200);
  const probe = await route.GET(req("GET"));
  assert.deepEqual(await probe.json(), { available: true });
});

test("local-pair route rejects non-loopback hosts", async () => {
  for (const host of ["192.168.1.20:3000", "winkit.example:3000", "localhost.evil.example:3000"]) {
    const res = await route.POST(new Request("http://" + host + "/api/daemon/local-pair", { method: "POST", headers: { host } }));
    const j = await res.json();
    assert.equal(j.available, false, host);
    assert.equal(j.token, undefined);
  }
  const fwd = await route.POST(req("POST", { "x-forwarded-for": "203.0.113.9" }));
  assert.equal((await fwd.json()).available, false);
});

test("local-pair route rejects cross-site requests", async () => {
  const evil = await route.POST(req("POST", { origin: "https://evil.example" }));
  assert.equal(evil.status, 403);
  const site = await route.POST(req("POST", { "sec-fetch-site": "cross-site" }));
  assert.equal(site.status, 403);
});

test("local-pair route is unavailable outside local dev", async () => {
  process.env.NODE_ENV = "production";
  try {
    const res = await route.POST(req("POST"));
    const j = await res.json();
    assert.equal(j.available, false);
    assert.equal(j.token, undefined);
  } finally {
    process.env.NODE_ENV = "development";
  }
});

test("local-pair route works in dev without sign-in, and requires sign-in outside dev once accounts exist", async () => {
  await auth.registerUser("admin@example.com", "password123", { role: "admin", tier: "paid", bypassSignupGate: true });
  const dev = await route.POST(req("POST", { origin: "http://localhost:3000" }));
  assert.equal((await dev.json()).available, true);
  process.env.NODE_ENV = "production";
  process.env.WINKIT_LOCAL_AUTOPAIR = "1";
  try {
    const res = await route.POST(req("POST", { origin: "http://localhost:3000" }));
    assert.equal(res.status, 401);
    const j = await res.json();
    assert.equal(j.available, false);
    assert.equal(j.signInRequired, true);
  } finally {
    process.env.NODE_ENV = "development";
    delete process.env.WINKIT_LOCAL_AUTOPAIR;
  }
});

test("local-pair route reports unavailable when the secret file is missing or too open", async () => {
  const file = path.join(HOME, "local-pair");
  const saved = fs.readFileSync(file, "utf8");
  fs.chmodSync(file, 0o644);
  assert.ok("error" in localPair.readLocalPairSecret(HOME));
  fs.chmodSync(file, 0o600);
  fs.rmSync(file);
  assert.ok("error" in localPair.readLocalPairSecret(HOME));
  fs.writeFileSync(file, saved, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
});

test("loopback host header parsing", () => {
  for (const h of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "LOCALHOST", "127.0.0.2"]) assert.equal(localPair.isLoopbackHostHeader(h), true, h);
  for (const h of ["", "example.com", "localhost.example.com", "10.0.0.1:3000", "localhost:3000/evil", "[::2]:3000"]) assert.equal(localPair.isLoopbackHostHeader(h), false, h);
});

test("mode-aware routing: local targets the local daemon, vps targets the same-origin proxy", () => {
  assert.equal(clientDaemon.computeBaseUrl("local", "http://127.0.0.1:7777/", "http://localhost:3000"), "http://127.0.0.1:7777");
  assert.equal(clientDaemon.computeBaseUrl("vps", "http://127.0.0.1:7777", "http://localhost:3000"), "http://localhost:3000/api/compute/vps");
  assert.equal(clientDaemon.getComputeRoute(), "local");
  clientDaemon.setComputeRoute("vps");
  assert.equal(clientDaemon.getComputeRoute(), "vps");
  clientDaemon.setComputeRoute("local");
});

test("auto-boot decision respects running state, in-progress boots and explicit user stops", () => {
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "off", userStopped: false, attempted: false }), "start");
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "paused", userStopped: false, attempted: false }), "start");
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "off", userStopped: true, attempted: false }), "stopped");
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "off", userStopped: false, attempted: true }), "skip");
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "starting", userStopped: false, attempted: false }), "wait");
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "running", userStopped: false, attempted: false }), "ready");
  assert.equal(auto.decideAutoBoot({ link: "unpaired", vm: undefined, userStopped: false, attempted: false }), "wait");
  assert.match(auto.autoBootLabel("local", "starting", { docker: false, dockerRuntime: { provider: "colima" } }), /Starting Colima & booting local VM/);
  assert.match(auto.autoBootLabel("vps", "starting", null), /hosted VPS/);
});

test("dev launcher and daemon parse cleanly", () => {
  for (const f of ["scripts/dev.mjs", "public/winkit.mjs"]) {
    const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
});
