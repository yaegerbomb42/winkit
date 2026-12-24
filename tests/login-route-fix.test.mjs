// Regression: 2026-12-23 James admin login "not found".
// Dashboard authClient posted /api/auth/login -> hosted /winkit/api/auth/login,
// but the daemon had no /api/auth/* routes: its auth gate 401'd correct
// credentials identically to a nonexistent path. Daemon now aliases
// /api/auth/{login,me,logout,register} onto the admin session (stale cached
// dashboard chunks work), authClient hosted uses /admin/login + /auth/me
// directly, and both service workers bumped + no-store navigations.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

test("static: SW versions bumped, no-store navigations, hosted auth routes", () => {
  const rootSw = read("../../../sw.js");
  assert.match(rootSw, /login-route-fix-2026-12-23/);
  assert.match(rootSw, /fetch\(request, \{ cache: "no-store" \}\)/);
  for (const p of ["../../../apps/winkit/sw.js", "../public/sw.js"]) {
    const sw = read(p);
    assert.match(sw, /v2-login-route-fix-2026-12-23/, p);
    assert.ok(sw.includes('"/winkit/",'), p + " daemon API never cached");
  }
  for (const p of ["../../../apps/winkit/src/lib/authClient.ts", "../src/lib/authClient.ts"]) {
    const c = read(p);
    assert.ok(c.includes("${HOSTED_DAEMON_BASE}/admin/login"), p);
    assert.ok(c.includes("${HOSTED_DAEMON_BASE}/auth/me"), p);
    assert.match(c, /Invalid email or password\./, p);
    assert.match(c, /Sign-in service not found/, p);
    assert.match(c, /trim\(\)\.toLowerCase\(\)/, p + " email normalized");
  }
  for (const p of ["../../../apps/winkit/src/lib/pwa.ts", "../src/lib/pwa.ts"]) {
    assert.match(read(p), /updateViaCache: "none"/, p);
  }
  const daemon = read("../public/winkit.mjs");
  for (const route of ['"/api/auth/login"', '"/api/auth/me"', '"/api/auth/logout"', '"/api/auth/register"'])
    assert.ok(daemon.includes(route), route);
});

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-login-fix-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: {
      ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_RUNNER: "1",
      WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "correct horse battery",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

const post = (p, body, headers = {}) =>
  fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("HTTP: /api/auth/login is a real route (bad=401 invalid, good+case/trim=200 admin)", async () => {
  const bad = await post("/api/auth/login", { email: "admin@example.com", password: "wrong password" });
  assert.equal(bad.status, 401);
  assert.deepEqual(await bad.json(), { error: "invalid email or password" });

  const login = await post("/api/auth/login", { email: "  Admin@Example.COM ", password: "correct horse battery" });
  assert.equal(login.status, 200);
  const body = await login.json();
  assert.equal(body.user.email, "admin@example.com");
  assert.equal(body.user.role, "admin");
  assert.equal(body.isAdmin, true);
  const cookie = login.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  const auth = { cookie: cookie.split(";")[0] };

  const me = await (await fetch(BASE + "/api/auth/me", { headers: auth })).json();
  assert.equal(me.authenticated, true);
  assert.equal(me.user.email, "admin@example.com");
  assert.equal(me.user.role, "admin");
  assert.equal(me.accountsExist, true);
  assert.equal(me.vpsAllowed, true);

  const out = await post("/api/auth/logout", {}, auth);
  assert.equal(out.status, 200);
  const meAfter = await (await fetch(BASE + "/api/auth/me", { headers: auth })).json();
  assert.equal(meAfter.user, null);
});

test("HTTP: /api/auth/me unauthenticated is 200 user:null, register is honest 403", async () => {
  const meRes = await fetch(BASE + "/api/auth/me");
  assert.equal(meRes.status, 200);
  const me = await meRes.json();
  assert.equal(me.user, null);
  assert.equal(me.accountsExist, true);
  assert.equal(me.signupAllowed, false);

  const reg = await post("/api/auth/register", { email: "x@example.com", password: "long enough password" });
  assert.equal(reg.status, 403);
  assert.match((await reg.json()).error, /Sign-up is closed/);
});
