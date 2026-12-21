// Paired VM/companion proof: verdict logic on fixtures (no daemon, Docker,
// or network) + real companion subprocess wiring on 127.0.0.1:47832.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPairedProof, aggregate, resolveTargets, VERDICT, MAC_OPERATOR_PROMPT } from "../../ops/scripts/paired-proof.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPANION = path.join(ROOT, "apps/winkit/public/winkit-companion.mjs");

const jsonRes = (status, obj) => ({ status, text: async () => JSON.stringify(obj) });
const textRes = (status, text) => ({ status, text: async () => text });

// A fully-healthy fake world; overrides break one seam at a time.
function fakeDeps(overrides = {}) {
  const state = { sessionState: "running", deleted: false };
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    if (overrides.fetchFn) { const r = await overrides.fetchFn(u, method, init, state); if (r) return r; }
    if (u.endsWith("/health") && u.includes("7777")) return jsonRes(200, { ok: true, version: "0.3.0", commit: "515b5976", mode: "vm", runner: false, vmAttach: true });
    if (u.endsWith("/computer/state")) return jsonRes(200, { ok: true, enabled: true, feasibility: { verdict: "container" }, session: null });
    if (u.includes("47832/health")) {
      return init.headers?.authorization === "Bearer test-code"
        ? jsonRes(200, { paired: true, identity: "abc123identity" })
        : jsonRes(403, {});
    }
    if (u.endsWith("/api/tags")) return jsonRes(200, { models: [{ name: "qwen3:8b" }] });
    if (u.endsWith("/computer/sessions") && method === "POST") return jsonRes(201, { session: { id: "sess1", state: "running", screen: { novncPath: "/computer/sessions/sess1/screen/view?ticket=t1" } } });
    if (u.endsWith("/computer/sessions/sess1") && method === "GET") return jsonRes(200, { session: { id: "sess1", state: state.sessionState, screen: { novncPath: "/computer/sessions/sess1/screen/view?ticket=t1" } } });
    if (u.includes("/screen/view")) return textRes(200, "<script>import RFB from \"./core/rfb.js\"; const wsUrl=1;</script>");
    if (u.includes("/screen/core/rfb.js")) return textRes(200, "export default class RFB {}");
    if (u.endsWith("/pause")) { state.sessionState = "paused"; return jsonRes(200, { session: { id: "sess1", state: "paused" } }); }
    if (u.endsWith("/resume")) { state.sessionState = "running"; return jsonRes(200, { session: { id: "sess1", state: "running" } }); }
    if (u.endsWith("/computer/sessions/sess1") && method === "DELETE") { state.deleted = true; return jsonRes(200, { ok: true }); }
    return jsonRes(404, { error: "not found" });
  };
  const execFn = (cmd, args) => {
    if (overrides.execFn) { const r = overrides.execFn(cmd, args); if (r) return r; }
    if (cmd === "docker") return { status: 0, stdout: "6|17179869184|colima", stderr: "" };
    if (cmd === "node") return { status: 0, stdout: "v22.0.0", stderr: "" };
    if (cmd === "git") return { status: 0, stdout: "git version 2.40.0", stderr: "" };
    if (cmd === "claude") return { status: 0, stdout: "2.0.0 (Claude Code)", stderr: "" };
    return { status: 1, stdout: "", stderr: "not found" };
  };
  return {
    fetchFn, execFn, state,
    sleepFn: async () => {},
    env: { WINKIT_TOKEN: "daemon-token", WINKIT_COMPANION_CODE: "test-code" },
  };
}
const byId = (r, id) => r.checks.find((c) => c.id === id);

test("healthy world: PASS, exit 0, session cleaned up, secrets never printed", async () => {
  const deps = fakeDeps();
  const r = await runPairedProof({}, deps);
  assert.equal(r.verdict, "PASS");
  assert.equal(r.exitCode, 0);
  assert.equal(deps.state.deleted, true);
  const blob = JSON.stringify(r);
  assert.ok(!blob.includes("daemon-token") && !blob.includes("test-code"), "token/code leaked into report");
  for (const id of ["docker", "daemon", "pairing-auth", "companion", "power", "container-start", "screen-stream", "action-verify"]) {
    assert.equal(byId(r, id).verdict, "PASS", id);
  }
});

test("daemon down: UNCERTAIN with exact start blocker, never PASS", async () => {
  const deps = fakeDeps({ fetchFn: async (u) => { if (u.includes("7777")) throw Object.assign(new Error("unreachable: ECONNREFUSED"), { code: "UNREACHABLE" }); } });
  const r = await runPairedProof({}, deps);
  assert.equal(r.verdict, "UNCERTAIN");
  assert.equal(r.exitCode, 2);
  assert.equal(byId(r, "daemon").blocker, "daemon-down");
  assert.match(byId(r, "daemon").detail, /make winkit-local-vm/);
  assert.equal(byId(r, "container-start").verdict, "SKIP");
});

test("companion listening but no code: UNCERTAIN companion-code-needed", async () => {
  const deps = fakeDeps();
  deps.env = { WINKIT_TOKEN: "daemon-token" };
  const r = await runPairedProof({}, deps);
  assert.equal(r.verdict, "UNCERTAIN");
  assert.equal(byId(r, "companion").blocker, "companion-code-needed");
  assert.match(byId(r, "companion").detail, /WINKIT_COMPANION_CODE/);
});

test("wrong companion code: FAIL companion-rejected", async () => {
  const deps = fakeDeps();
  deps.env = { WINKIT_TOKEN: "daemon-token", WINKIT_COMPANION_CODE: "wrong" };
  const r = await runPairedProof({}, deps);
  assert.equal(r.verdict, "FAIL");
  assert.equal(r.exitCode, 1);
  assert.equal(byId(r, "companion").blocker, "companion-rejected");
});

test("no Ollama model and no Claude: power UNCERTAIN, verdict capped", async () => {
  const deps = fakeDeps({
    fetchFn: async (u) => { if (u.endsWith("/api/tags")) return jsonRes(200, { models: [] }); },
    execFn: (cmd) => { if (cmd === "claude") return { status: 1, stdout: "", stderr: "" }; },
  });
  const r = await runPairedProof({}, deps);
  assert.equal(byId(r, "power").verdict, "UNCERTAIN");
  assert.equal(r.verdict, "UNCERTAIN");
});

test("computer routes not mounted (404): UNCERTAIN, no VM claim", async () => {
  const deps = fakeDeps({
    fetchFn: async (u, method) => {
      if (u.endsWith("/computer/state")) return jsonRes(404, { error: "not found" });
      if (u.endsWith("/state")) return jsonRes(200, { vm: "off" });
      if (u.endsWith("/computer/sessions") && method === "POST") return jsonRes(404, { error: "not found" });
    },
  });
  const r = await runPairedProof({}, deps);
  assert.equal(r.verdict, "UNCERTAIN");
  assert.equal(byId(r, "container-start").blocker, "computer-not-mounted");
});

test("running session without screen ticket: UNCERTAIN no-screen-ticket (blank-screen bug surfaced)", async () => {
  const deps = fakeDeps({
    fetchFn: async (u, method) => {
      if (u.endsWith("/computer/sessions") && method === "POST") return jsonRes(201, { session: { id: "sess1", state: "running", screen: null } });
      if (u.endsWith("/computer/sessions/sess1") && method === "GET") return jsonRes(200, { session: { id: "sess1", state: "running", screen: null } });
    },
  });
  const r = await runPairedProof({}, deps);
  assert.equal(byId(r, "screen-stream").verdict, "UNCERTAIN");
  assert.equal(byId(r, "screen-stream").blocker, "no-screen-ticket");
  assert.equal(r.verdict, "UNCERTAIN");
});

test("daemon-supplied evil novncPath is never fetched: UNCERTAIN screen", async () => {
  let fetchedEvil = false;
  const deps = fakeDeps({
    fetchFn: async (u, method) => {
      if (String(u).includes("evil")) fetchedEvil = true;
      if (u.endsWith("/computer/sessions") && method === "POST") return jsonRes(201, { session: { id: "sess1", state: "running", screen: { novncPath: "https://evil.example/steal?ticket=x" } } });
      if (u.endsWith("/computer/sessions/sess1") && method === "GET") return jsonRes(200, { session: { id: "sess1", state: "running", screen: { novncPath: "//evil.example/steal" } } });
    },
  });
  const r = await runPairedProof({}, deps);
  assert.equal(fetchedEvil, false);
  assert.equal(byId(r, "screen-stream").verdict, "UNCERTAIN");
});

test("detect-only and dry-run can never PASS", async () => {
  const r1 = await runPairedProof({ "no-start": true }, fakeDeps());
  assert.equal(r1.verdict, "UNCERTAIN");
  assert.equal(byId(r1, "container-start").verdict, "SKIP");
  const r2 = await runPairedProof({ "dry-run": true }, fakeDeps());
  assert.equal(r2.verdict, "UNCERTAIN");
  assert.equal(r2.exitCode, 2);
});

test("aggregate: FAIL beats UNCERTAIN beats PASS; info checks do not gate", () => {
  assert.equal(aggregate([{ required: true, verdict: "PASS" }, { required: false, verdict: "FAIL" }]), VERDICT.PASS);
  assert.equal(aggregate([{ required: true, verdict: "UNCERTAIN" }, { required: true, verdict: "FAIL" }]), VERDICT.FAIL);
  assert.equal(aggregate([{ required: true, verdict: "SKIP" }]), VERDICT.UNCERTAIN);
});

test("probe targets are literal: loopback or api.winkit.live, no free-form URL", () => {
  assert.equal(resolveTargets({}, {}).daemonUrl, "http://127.0.0.1:7777");
  assert.equal(resolveTargets({ target: "api" }, {}).daemonUrl, "https://api.winkit.live");
  assert.equal(resolveTargets({ url: "http://169.254.169.254/latest" }, {}).daemonUrl, "http://127.0.0.1:7777");
  assert.equal(resolveTargets({ "daemon-port": "99999" }, {}).daemonUrl, "http://127.0.0.1:7777");
  assert.equal(resolveTargets({ "daemon-port": "7778" }, {}).daemonUrl, "http://127.0.0.1:7778");
  assert.equal(resolveTargets({}, {}).companionUrl, "http://127.0.0.1:47832");
});

test("Mac operator prompt is exact, safe, and self-contained", () => {
  for (const needle of ["~/Desktop/Winkit", "make winkit-local-vm", "winkit-companion.mjs https://winkit.live", "WINKIT_COMPANION_CODE", "make paired-proof", "55.conf", "do not deploy", "screenshot"]) {
    assert.ok(MAC_OPERATOR_PROMPT.includes(needle), needle);
  }
});

// --- real companion wiring ---
test("companion: missing/invalid origin is usage exit 2, not a stack trace", () => {
  for (const args of [[], ["not-a-url"], ["ftp://example.com"]]) {
    const r = spawnSync("node", [COMPANION, ...args], { encoding: "utf8", timeout: 10_000 });
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.match(r.stderr, /Usage: node winkit-companion\.mjs/);
    assert.ok(!r.stderr.includes("TypeError"), "stack trace leaked");
  }
  const help = spawnSync("node", [COMPANION, "--help"], { encoding: "utf8", timeout: 10_000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /47832/);
});

test("companion: real Origin+Bearer pairing health, wrong code/origin rejected", async () => {
  const child = spawn("node", [COMPANION, "https://winkit.live"], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const code = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`companion did not print code; got: ${buf}`)), 10_000);
      child.stdout.on("data", (d) => {
        buf += d;
        const m = buf.match(/using code:\s*([0-9a-f]+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      child.on("exit", (c) => { clearTimeout(timer); reject(new Error(`companion exited early (${c}) — port 47832 already in use?`)); });
    });
    const probe = (headers) => fetch("http://127.0.0.1:47832/health", {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}",
      signal: AbortSignal.timeout(5_000),
    });
    const ok = await probe({ origin: "https://winkit.live", authorization: `Bearer ${code}` });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).paired, true);
    assert.equal((await probe({ origin: "https://winkit.live", authorization: "Bearer wrong" })).status, 403);
    assert.equal((await probe({ origin: "https://evil.example", authorization: `Bearer ${code}` })).status, 403);
    // Second instance on the fixed port: friendly error, exit 1.
    const dupe = spawnSync("node", [COMPANION, "https://winkit.live"], { encoding: "utf8", timeout: 10_000 });
    assert.equal(dupe.status, 1);
    assert.match(dupe.stderr, /already in use/);
  } finally {
    child.kill("SIGINT");
  }
});
