// HTTP route smoke test for the runtime pill / snapshot / resume endpoints.
// Mocks Docker/Ollama by pointing WINKIT_HOME at a temp dir with a helper.json
// and WINKIT_OLLAMA_HOST at an unreachable loopback port (pill must say setup,
// never fake ready).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-runtime-http-");
let child;
let codeFromLog = "";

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
  fs.writeFileSync(path.join(HOME, "helper.json"), JSON.stringify({
    format: "winkit-helper", version: 1, installedAt: "2026-12-20T00:00:00Z",
    model: "qwen3:8b", ollamaHost: "http://127.0.0.1:9",
    hardware: { platform: "linux", arch: "x64", cores: 8, ramGb: 16, diskFreeGb: 100 },
    vm: { id: "medium", cpus: 4, memGb: 4, diskGb: 20 },
  }));
  child = spawn(process.execPath, ["public/winkit.mjs", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_OLLAMA_HOST: "http://127.0.0.1:9" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) codeFromLog = m[m.length - 1].slice(5);
  });
  await waitUp();
});

test.after(() => { child?.kill("SIGTERM"); });

async function waitForCode(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (codeFromLog) return codeFromLog;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("daemon did not print a pairing code");
}

test("HTTP: /runtime/status + snapshot require auth and return honest pill state", async () => {
  assert.equal((await fetch(BASE + "/runtime/status")).status, 401);
  const code = await waitForCode();
  const pair = await fetch(BASE + "/auth/pair", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ code }),
  });
  assert.equal(pair.status, 200);
  const session = (await pair.json()).token;
  const auth = { authorization: "Bearer " + session, origin: "http://localhost:3000" };

  const statusRes = await fetch(BASE + "/runtime/status", { headers: auth });
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  assert.equal(status.ok, true);
  assert.ok(["setup", "blocked", "ready", "offline"].includes(status.pill.state));
  assert.notEqual(status.pill.state, "ready", "unreachable Ollama must never report ready");
  assert.equal(status.ollama.online, false);
  assert.equal(status.ollama.model, "qwen3:8b");
  assert.ok(status.caps.cpus >= 1 && status.caps.memGb >= 1);
  assert.ok(Array.isArray(status.recovery));

  const snapRes = await fetch(BASE + "/runtime/snapshot", {
    method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}",
  });
  assert.equal(snapRes.status, 200);
  const snap = await snapRes.json();
  assert.equal(snap.ok, true);
  assert.equal(snap.snapshot.format, "winkit-runtime-snapshot");
  assert.equal(snap.snapshot.model, "qwen3:8b");
  assert.equal(fs.existsSync(path.join(HOME, "runtime", "snapshot.json")), true);
});
