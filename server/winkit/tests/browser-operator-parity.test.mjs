import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import {
  BrowserOperator, BrowserOperatorError, findChromium, isConsequentialBrowserAction,
} from "../daemon/computer/browser-operator.mjs";

function fakeDriver() {
  const calls = [];
  return {
    calls,
    async navigate(url) { calls.push(["navigate", url]); return { url, title: "Example" }; },
    async dom() { return { url: "https://example.com/", title: "Example", text: "hello", elements: [{ selector: "#go", label: "Go", role: "button" }] }; },
    async screenshot() { return { mime: "image/png", data: Buffer.from("png-bytes").toString("base64") }; },
    async click(selector) { calls.push(["click", selector]); return { url: "https://example.com/", title: "Example", label: selector === "#buy" ? "Buy now" : "Go" }; },
    async labelFor(selector) { return selector === "#buy" ? "Buy now" : "Go"; },
    async type(selector, text) { calls.push(["type", selector, text]); return { url: "https://example.com/", title: "Example" }; },
    async key(key) { calls.push(["key", key]); return { url: "https://example.com/", title: "Example" }; },
    async close() { calls.push(["close"]); },
  };
}

test("browser operator: profile persists across operator instances (daemon restart)", async () => {
  const root = tmp("winkit-browser-");
  const driver = fakeDriver();
  const op = new BrowserOperator({ root, workspaceId: "default", driverFactory: async () => driver });
  assert.equal(op.status().available, true);
  assert.equal(op.status().session, null);
  await op.start();
  const nav = await op.act({ action: "navigate", url: "https://example.com/" });
  assert.equal(nav.title, "Example");
  const profileDir = path.join(root, "default", "profile");
  assert.ok(fs.existsSync(profileDir));
  assert.equal(fs.statSync(profileDir).mode & 0o777, 0o700);
  // Simulate a signed-in cookie file inside the profile, then "restart".
  fs.writeFileSync(path.join(profileDir, "Cookies"), "session-data");
  await op.stop();
  const op2 = new BrowserOperator({ root, workspaceId: "default", driverFactory: async () => fakeDriver() });
  assert.equal(op2.status().profilePersisted, true);
  assert.equal(fs.readFileSync(path.join(profileDir, "Cookies"), "utf8"), "session-data");
  assert.equal(op2.status().lastUrl, "https://example.com/");
});

test("browser operator: SSRF/credential URLs refused, actions validated", async () => {
  const root = tmp("winkit-browser-");
  const op = new BrowserOperator({ root, workspaceId: "default", driverFactory: async () => fakeDriver() });
  await op.start();
  await assert.rejects(() => op.act({ action: "navigate", url: "http://127.0.0.1:7777/state" }), BrowserOperatorError);
  await assert.rejects(() => op.act({ action: "navigate", url: "https://user:pass@example.com/" }), BrowserOperatorError);
  await assert.rejects(() => op.act({ action: "navigate", url: "file:///etc/passwd" }), BrowserOperatorError);
  await assert.rejects(() => op.act({ action: "eval", script: "1" }), BrowserOperatorError);
  await assert.rejects(() => op.act({ action: "type", selector: "#x", text: "y".repeat(5000) }), BrowserOperatorError);
});

test("browser operator: consequential classification", () => {
  assert.equal(isConsequentialBrowserAction({ action: "click" }, "Buy now"), true);
  assert.equal(isConsequentialBrowserAction({ action: "click" }, "Send message"), true);
  assert.equal(isConsequentialBrowserAction({ action: "click" }, "Delete account"), true);
  assert.equal(isConsequentialBrowserAction({ action: "click" }, "Next page"), false);
  assert.equal(isConsequentialBrowserAction({ action: "navigate", url: "https://example.com/" }, ""), false);
  assert.equal(isConsequentialBrowserAction({ action: "click", consequential: true }, "Anything"), true);
  assert.equal(isConsequentialBrowserAction({ action: "key", key: "Enter" }, ""), false);
});

test("findChromium: env override, honest null when absent", () => {
  assert.equal(findChromium({ WINKIT_CHROMIUM_BIN: "/bin/true" }), "/bin/true");
  assert.equal(findChromium({ WINKIT_CHROMIUM_BIN: "/nope/chromium" }, () => false), null);
});

// ── HTTP wiring (no chromium on this host: honest unavailable + approval shape) ──
const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-browser-home-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_CHROMIUM_BIN: "/nonexistent/chromium", OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

test("HTTP browser: status honest when chromium absent, start 503, auth required", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  assert.equal((await fetch(BASE + "/browser/status")).status, 401);
  const status = await (await fetch(BASE + "/browser/status", { headers: auth })).json();
  assert.equal(status.available, false);
  assert.match(status.reason, /chromium/i);
  assert.equal(status.session, null);
  const start = await fetch(BASE + "/browser/session/start", { method: "POST", headers: auth, body: "{}" });
  assert.equal(start.status, 503);
  const act = await fetch(BASE + "/browser/act", {
    method: "POST", headers: auth, body: JSON.stringify({ action: "navigate", url: "https://example.com/" }),
  });
  assert.equal(act.status, 503);
});
