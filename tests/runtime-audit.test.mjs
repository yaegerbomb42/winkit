import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const adapters = await import("../src/lib/providers/adapters.ts");
const settings = await import("../src/lib/settings.ts");
const agent = await import("../src/lib/agent.ts");

/* ───────── host-fitted compute defaults ───────── */

test("computeRecommendedResources targets the Recommended preset (4 CPU / 4 GB / 20 GB) on macOS hosts", () => {
  const rec = (hostCores, hostMemGb) => daemon.computeRecommendedResources({ platform: "darwin", hostCores, hostMemGb, hostDiskGb: 500 });
  assert.deepEqual([rec(8, 16).cpus, rec(8, 16).memGb, rec(8, 16).diskGb], [4, 4, 20]);
  assert.deepEqual([rec(12, 32).cpus, rec(12, 32).memGb, rec(12, 32).diskGb], [4, 4, 20]);
  // Small hosts scale down instead of starving macOS.
  assert.deepEqual([rec(4, 8).cpus, rec(4, 8).memGb], [2, 4]);
  assert.equal(rec(2, 8).cpus, 2);
  assert.equal(rec(8, 4).memGb, 2);
  for (const [c, m] of [[4, 8], [8, 16], [12, 32], [16, 64]]) {
    const r = rec(c, m);
    assert.ok(r.cpus <= 4 && r.memGb <= 4, "never allocates more than the Recommended preset by default");
    assert.ok(m - r.memGb >= Math.min(2, m - 1), "macOS keeps headroom on " + m + " GiB");
    assert.match(r.reason, /Mac/);
  }
});

test("computeRecommendedResources targets the Recommended preset on Linux hosts and mirrors the client helper", () => {
  const rec = (hostCores, hostMemGb) => daemon.computeRecommendedResources({ platform: "linux", hostCores, hostMemGb, hostDiskGb: 500 });
  assert.deepEqual([rec(8, 16).cpus, rec(8, 16).memGb], [4, 4]);
  assert.deepEqual([rec(12, 32).cpus, rec(12, 32).memGb], [4, 4]);
  assert.deepEqual([rec(4, 8).cpus, rec(4, 8).memGb], [2, 4]);
  assert.equal(rec(2, 4).memGb, 2);
  for (const platform of ["darwin", "linux"]) {
    for (const [hostCores, hostMemGb] of [[2, 4], [4, 8], [8, 16], [12, 32], [32, 128]]) {
      const a = daemon.computeRecommendedResources({ platform, hostCores, hostMemGb, hostDiskGb: 500 });
      const b = settings.computeRecommendedResources({ platform, hostCores, hostMemGb, hostDiskGb: 500 });
      assert.deepEqual([a.cpus, a.memGb, a.diskGb, a.reason], [b.cpus, b.memGb, b.diskGb, b.reason], platform + " " + hostCores + "/" + hostMemGb);
    }
  }
});

test("VM presets expose Light / Recommended / Heavy / Admin and clamp to small hosts and disks", () => {
  assert.deepEqual(Object.values(daemon.VM_PRESETS).map((p) => [p.cpus, p.memGb, p.diskGb]), [[2, 2, 10], [4, 4, 20], [6, 8, 40], [4, 16, 40]]);
  const big = daemon.vmPresetChoices({ platform: "darwin", hostCores: 12, hostMemGb: 32, hostDiskGb: 500 });
  assert.deepEqual(big.map((p) => [p.id, p.cpus, p.memGb, p.diskGb]), [["light", 2, 2, 10], ["recommended", 4, 4, 20], ["heavy", 6, 8, 40]]);
  const small = daemon.vmPresetChoices({ platform: "linux", hostCores: 2, hostMemGb: 4, hostDiskGb: 30 });
  for (const p of small) {
    assert.ok(p.cpus <= 2, "cpu clamped");
    assert.ok(p.memGb <= 2, "memory clamped");
    assert.equal(p.diskGb, Math.min(daemon.VM_PRESETS[p.id].diskGb, 15), "disk clamped to half the free host disk");
  }
  assert.deepEqual(settings.vmPresetChoices({ platform: "darwin", hostCores: 12, hostMemGb: 32, hostDiskGb: 500 }), big);
  assert.equal(daemon.normalizeDiskGb(undefined), 20);
  assert.equal(daemon.normalizeDiskGb(1), 5);
  assert.equal(daemon.normalizeDiskGb(40), 40);
});

test("compute settings default to Auto (fit to my machine)", () => {
  assert.equal(settings.DEFAULTS.computeAuto, true);
  assert.equal(settings.pickComputeSettings(settings.DEFAULTS).auto, true);
  assert.equal(settings.pickComputeSettings({ ...settings.DEFAULTS, computeAuto: false }).auto, false);
});

/* ───────── ensureDockerRunning with fake docker/colima binaries ───────── */

function fakeBin(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
  return file;
}

async function withPath(dir, fn) {
  const prev = process.env.PATH;
  process.env.PATH = dir + path.delimiter + prev;
  try {
    return await fn();
  } finally {
    process.env.PATH = prev;
  }
}

test("ensureDockerRunning returns immediately when docker is already up", async () => {
  const dir = tmp("winkit-docker-up-");
  fakeBin(dir, "docker", 'echo 27.0.0; exit 0');
  fakeBin(dir, "colima", 'echo called >> "' + dir + '/colima.log"; exit 0');
  const r = await withPath(dir, () => daemon.ensureDockerRunning());
  assert.equal(r.ok, true);
  assert.equal(r.alreadyRunning, true);
  assert.equal(fs.existsSync(path.join(dir, "colima.log")), false);
  assert.equal(daemon.dockerRuntimeState().status, "running");
});

test("ensureDockerRunning starts colima once with fitted resources and streams progress", async () => {
  const dir = tmp("winkit-colima-");
  const ready = path.join(dir, "ready");
  fakeBin(dir, "docker", 'if [ -f "' + ready + '" ]; then echo 27.0.0; exit 0; fi; echo "Cannot connect to the Docker daemon" >&2; exit 1');
  fakeBin(dir, "colima", 'echo "$@" >> "' + dir + '/colima.log"; echo "Starting lima"; sleep 0.5; touch "' + ready + '"; exit 0');
  const lines = [];
  const [a, b] = await withPath(dir, () => Promise.all([
    daemon.ensureDockerRunning({ onLog: (l) => lines.push(l), timeoutMs: 15000 }),
    daemon.ensureDockerRunning({ timeoutMs: 15000 }),
  ]));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const calls = fs.readFileSync(path.join(dir, "colima.log"), "utf8").trim().split("\n");
  assert.equal(calls.length, 1, "concurrent callers share one colima start");
  const rec = daemon.computeRecommendedResources();
  assert.equal(calls[0], `start --cpu ${rec.cpus} --memory ${rec.memGb} --disk ${rec.diskGb + 10}`);
  assert.ok(lines.some((l) => l.startsWith("Starting Colima (") && l.includes("fitted to your")), lines.join(" | "));
  assert.ok(lines.some((l) => l.includes("Starting lima")));
  assert.equal(daemon.dockerRuntimeState().provider, "colima");
  assert.equal(daemon.dockerRuntimeState().status, "running");
});

test("ensureDockerRunning honours requested resources and WINKIT_COLIMA_ARGS", async () => {
  const dir = tmp("winkit-colima-args-");
  const ready = path.join(dir, "ready");
  fakeBin(dir, "docker", 'if [ -f "' + ready + '" ]; then echo 27.0.0; exit 0; fi; exit 1');
  fakeBin(dir, "colima", 'echo "$@" >> "' + dir + '/colima.log"; touch "' + ready + '"');
  process.env.WINKIT_COLIMA_ARGS = '--vm-type vz --mount "/Users/me/My Files:w"';
  try {
    const r = await withPath(dir, () => daemon.ensureDockerRunning({ cpus: 3, memGb: 5, timeoutMs: 15000 }));
    assert.equal(r.ok, true);
  } finally {
    delete process.env.WINKIT_COLIMA_ARGS;
  }
  assert.equal(fs.readFileSync(path.join(dir, "colima.log"), "utf8").trim(), "start --cpu 3 --memory 5 --disk " + (daemon.computeRecommendedResources().diskGb + 10) + " --vm-type vz --mount /Users/me/My Files:w");
});

test("ensureDockerRunning reports unavailable when no runtime can be started", async () => {
  const dir = tmp("winkit-nodocker-");
  fakeBin(dir, "docker", 'exit 1');
  const prevPlatform = process.env.WINKIT_HOST_PLATFORM;
  const r = await withPath(dir, () => daemon.ensureDockerRunning({ timeoutMs: 3000 }));
  if (prevPlatform) process.env.WINKIT_HOST_PLATFORM = prevPlatform;
  assert.equal(r.ok, false);
  assert.ok(r.error);
});

/* ───────── A3b read-only rootfs writable mounts ───────── */

test("read-only rootfs has writable tmpfs mounts for desktop, browser and agent caches", () => {
  const args = daemon.hardeningArgs({ seccompFile: "/x/seccomp.json" });
  assert.ok(args.includes("--read-only"));
  const mounts = args.flatMap((a, i) => (a === "--tmpfs" ? [args[i + 1]] : []));
  for (const prefix of ["/tmp:rw,", "/run:rw,", "/var/tmp:rw,"]) assert.ok(mounts.some((m) => m.startsWith(prefix)), prefix);
  assert.ok(mounts.some((m) => m.startsWith("/tmp:") && m.includes("exec") && Number(m.match(/size=(\d+)m/)[1]) >= 512));
  assert.ok(mounts.some((m) => m.startsWith("/run/user/1000:") && m.includes("uid=1000")));
  const src = fs.readFileSync("public/winkit.mjs", "utf8");
  assert.ok(src.includes('"--tmpfs", "/home/winkit/.cache:rw,nosuid,nodev,size=512m,uid=1000,gid=1000"'));
  assert.ok(src.includes('w.homeDir + ":/home/winkit"'), "per-workspace home is a writable bind mount");
});

/* ───────── #10 stdin EPIPE ───────── */

test("writePromptToStdin survives a child that exits before reading", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(3)"], { stdio: ["pipe", "pipe", "pipe"] });
  await new Promise((r) => child.on("close", r));
  const err = await daemon.writePromptToStdin(child, "x".repeat(4 * 1024 * 1024));
  assert.ok(err, "reports a clean error instead of throwing");
});

test("writePromptToStdin delivers large prompts with backpressure", async () => {
  const child = spawn(process.execPath, ["-e", "let n=0;process.stdin.on('data',d=>n+=d.length);process.stdin.on('end',()=>console.log(n))"], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const prompt = "y".repeat(2 * 1024 * 1024);
  assert.equal(await daemon.writePromptToStdin(child, prompt), null);
  await new Promise((r) => child.on("close", r));
  assert.equal(Number(out.trim()), prompt.length);
});

/* ───────── provider translation hardening ───────── */

function sse(parser, frames) {
  let ev = [];
  for (const f of frames) ev = ev.concat(parser.push(typeof f === "string" ? f : JSON.stringify(f)));
  return ev.concat(parser.end());
}

for (const [label, gw, ts] of [
  ["daemon", daemon.gatewayAdapters, null],
  ["typescript", null, adapters],
]) {
  const chatParser = () => (gw ? gw["openai-chat"].parser() : ts.openaiChatAdapter.createStreamParser());
  const encode = (events) => {
    const enc = gw ? gw && daemon.createAnthropicSSEEncoder("m") : ts.createAnthropicSSEEncoder("m");
    return [...enc.push(events), ...enc.end()];
  };

  test(`${label}: HTTP 200 SSE error frames become Anthropic error events without message_stop`, () => {
    const events = sse(chatParser(), [{ choices: [{ delta: { content: "partial" } }] }, { error: { message: "upstream exploded", code: 502 } }]);
    assert.ok(events.some((e) => e.type === "error" && e.message === "upstream exploded"));
    const out = encode(events);
    assert.ok(out.some((e) => e.event === "error" && e.data.error.message === "upstream exploded"));
    assert.ok(!out.some((e) => e.event === "message_stop"));
  });

  test(`${label}: content_filter, cached tokens and reasoning deltas are preserved`, () => {
    const events = sse(chatParser(), [
      { choices: [{ delta: { reasoning_content: "think " } }] },
      { choices: [{ delta: { reasoning: { text: "more" } } }] },
      { choices: [{ delta: { content: "hi" }, finish_reason: "content_filter" }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 64 } } },
    ]);
    assert.equal(events.filter((e) => e.type === "thinking").map((e) => e.text).join(""), "think more");
    const delta = encode(events).find((e) => e.event === "message_delta");
    assert.equal(delta.data.delta.stop_reason, "content_filter");
    assert.equal(delta.data.usage.cache_read_input_tokens, 64);
  });

  test(`${label}: max_completion_tokens is keyed on model capability, not hostname`, () => {
    const base = { model: "", system: "", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], stream: false, maxTokens: 50, temperature: 0.3 };
    const build = (profile, req = base) => (gw ? gw["openai-chat"].buildRequest(req, profile, null) : ts.openaiChatAdapter.buildRequest(req, profile));
    const reasoning = build({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", model: "openai/o4-mini" }).body;
    assert.equal(reasoning.max_completion_tokens, 50);
    assert.equal(reasoning.max_tokens, undefined);
    assert.equal(reasoning.temperature, undefined);
    const plainOpenAI = build({ baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "gpt-4.1" }).body;
    assert.equal(plainOpenAI.max_tokens, 50);
    assert.equal(plainOpenAI.max_completion_tokens, undefined);
    const proxied = build({ baseUrl: "https://proxy.example.com/openai/v1", apiKey: "k", model: "gpt-5" }).body;
    assert.equal(proxied.max_completion_tokens, 50);
  });
}

test("non-stream OpenAI error bodies convert to Anthropic errors", () => {
  const events = daemon.gatewayAdapters["openai-chat"].parseResponse({ error: { message: "bad key" } });
  const msg = daemon.canonicalToAnthropicMessage(events, "m");
  assert.equal(msg.type, "error");
  assert.equal(msg.error.message, "bad key");
});

/* ───────── #11 MCP protocol negotiation ───────── */

function mcpInitialize(file, protocolVersion) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) {
        child.kill();
        resolve(JSON.parse(buf.slice(0, i)));
      }
    });
    child.on("error", reject);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion } }) + "\n");
    setTimeout(() => { child.kill(); reject(new Error("timeout " + file)); }, 5000);
  });
}

test("embedded MCP servers negotiate supported protocol revisions", async () => {
  for (const file of ["vm/browser-mcp.cjs", "vm/computer-mcp.cjs", "vm/plugins-mcp.cjs"]) {
    assert.equal((await mcpInitialize(file, "2025-06-18")).result.protocolVersion, "2025-06-18", file);
    assert.equal((await mcpInitialize(file, "2026-07-28")).result.protocolVersion, "2025-11-25", file);
    assert.equal((await mcpInitialize(file, undefined)).result.protocolVersion, "2025-11-25", file);
  }
});

/* ───────── I1 & I3 client reducer helpers ───────── */

test("lifecycle frames produce explicit status/error entries", () => {
  assert.equal(agent.lifecycleEntry({ type: "winkit", event: "exit", code: 0 }), null, "clean exits stay out of the stream");
  const failed = agent.lifecycleEntry({ type: "winkit", event: "exit", code: 137 });
  assert.equal(failed.kind, "error");
  assert.match(failed.text, /137/);
  assert.equal(agent.lifecycleEntry({ type: "winkit", event: "exit", code: null }).kind, "error");
  assert.equal(agent.lifecycleEntry({ type: "winkit", event: "output", text: "plain line" }).text, "plain line");
  assert.equal(agent.lifecycleEntry({ type: "winkit", event: "run_start_failed", text: "EPIPE" }).kind, "error");
  assert.equal(agent.lifecycleEntry({ type: "assistant" }), null);
});

test("pending tool calls are pruned when their entries are evicted", () => {
  const pending = new Map([["a", { entry: 5 }], ["b", { entry: 120 }], ["c", { entry: 300 }]]);
  const entries = Array.from({ length: 400 }, (_, i) => ({ id: 101 + i }));
  assert.equal(agent.prunePending(pending, entries), 1);
  assert.deepEqual([...pending.keys()], ["b", "c"]);
  assert.equal(agent.prunePending(pending, []), 0);
});

/* ───────── D3 stale hitl.lock recovery ───────── */

test("stale hitl.lock older than 10 minutes with a dead owner is cleared", () => {
  const dir = tmp("winkit-hitl-");
  const w = { runDir: dir };
  const lock = path.join(dir, "hitl.lock");
  const deadPid = 2 ** 22 + 12345;
  fs.writeFileSync(lock, JSON.stringify({ since: new Date(Date.now() - 11 * 60_000).toISOString(), ts: Date.now() - 11 * 60_000, pid: deadPid, pidNs: "host" }));
  assert.equal(daemon.recoverStaleHitlLock(w, { alive: () => false }), null);
  assert.equal(fs.existsSync(lock), false);

  fs.writeFileSync(lock, JSON.stringify({ ts: Date.now() - 11 * 60_000, pid: process.pid, pidNs: "host" }));
  assert.ok(daemon.recoverStaleHitlLock(w), "live owner keeps an old lock");

  fs.writeFileSync(lock, JSON.stringify({ ts: Date.now() - 60_000, pid: deadPid, pidNs: "host" }));
  assert.ok(daemon.recoverStaleHitlLock(w, { alive: () => false }), "fresh locks are never stale");

  fs.unlinkSync(lock);
  const status = daemon.hitlTakeOver(w, "user");
  assert.equal(status.lock.pid, process.pid);
  assert.equal(typeof status.lock.ts, "number");
  assert.equal(status.lock.pidNs, "host");
});

test("in-VM lock checks clear stale locks", async () => {
  const hook = (await import("../vm/pretool-hook.cjs")).default;
  const dir = tmp("winkit-hitl-vm-");
  // Run the hook logic in a subprocess with WINKIT_RUN_DIR pointing at the temp dir.
  const script = `const h = require(${JSON.stringify(path.resolve("vm/pretool-hook.cjs"))}); console.log(JSON.stringify(h.hitlLocked()));`;
  const runHook = () => new Promise((resolve) => {
    const c = spawn(process.execPath, ["-e", script], { env: { ...process.env, WINKIT_RUN_DIR: dir } });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.on("close", () => resolve(JSON.parse(o)));
  });
  void hook;
  const lock = path.join(dir, "hitl.lock");
  fs.writeFileSync(lock, JSON.stringify({ ts: Date.now(), pid: process.pid }));
  assert.equal(await runHook(), true);
  fs.writeFileSync(lock, JSON.stringify({ ts: Date.now() - 11 * 60_000, pid: 2 ** 22 + 999 }));
  assert.equal(await runHook(), false);
  assert.equal(fs.existsSync(lock), false);

  fs.writeFileSync(lock, JSON.stringify({ ts: Date.now() - 11 * 60_000, pid: process.pid, pidNs: "host" }));
  fs.writeFileSync(path.join(dir, "host.alive"), "x");
  const old = (Date.now() - 11 * 60_000) / 1000;
  fs.utimesSync(path.join(dir, "host.alive"), old, old);
  const py = `import sys; sys.path.insert(0, "vm"); import winkit_daemon as d; print(d.hitl_locked())`;
  const pyLocked = () => new Promise((resolve) => {
    const c = spawn("python3", ["-c", py], { env: { ...process.env, WINKIT_HITL_LOCK: lock } });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.on("close", () => resolve(o.trim()));
  });
  assert.equal(await pyLocked(), "False");
  assert.equal(fs.existsSync(lock), false);
});
