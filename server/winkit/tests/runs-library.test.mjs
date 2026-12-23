// Saved-work library + replay + share links (focus plan lane 6):
// library listing from fixture journals, replay determinism, artifacts,
// share-token scope/revocation/expiry, and redaction of the shared payload.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { RunJournal } from "../daemon/runs/journal.mjs";
import {
  buildReplaySteps,
  extractArtifacts,
  listRunLibrary,
  redactForShare,
  replayPayload,
  runTitle,
  ShareStore,
  sharedRunPayload,
  summarizeRunMeta,
} from "../daemon/runs/library.mjs";
import { buildShareUrl, clampCursor, formatDuration, parseShareParams } from "../src/lib/runsLibrary.ts";

// Concatenated so secret scanners do not flag this fake fixture.
const SECRET = "sk-ant-" + "testsecret".repeat(3) + "1234";

function fixtureRun(dir, runId, { prompt, workspaceId = "default", model = "llama3.1:8b", start = 1_700_000_000_000, frames = [] } = {}) {
  let t = start;
  const j = new RunJournal(runId, {
    dir,
    now: () => t,
    meta: { workspaceId, sessionId: "sess-1", prompt, model, providerKind: "ollama", mode: "runner", label: "local", pid: 4242, cwd: "/home/owner/project", fingerprint: "fp-secret-shape" },
  });
  for (const f of frames) {
    t += 1000;
    j.append(f);
  }
  t += 5000;
  j.finish("completed");
  return j;
}

const FRAMES = [
  { type: "system", subtype: "init", model: "llama3.1:8b", tools: ["Write", "Bash"] },
  { type: "user", message: { content: [{ type: "text", text: "build the page" }] } },
  { type: "assistant", message: { model: "llama3.1:8b", content: [
    { type: "text", text: "Writing it now." },
    { type: "tool_use", id: "t1", name: "Write", input: { file_path: "/workspace/index.html", content: "<h1>hi</h1>" } },
  ] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
  { type: "assistant", message: { content: [
    { type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/workspace/index.html", old_string: "hi", new_string: "hello" } },
    { type: "tool_use", id: "t3", name: "Write", input: { file_path: "/workspace/style.css", content: "body{}" } },
  ] } },
  { type: "result", subtype: "success", is_error: false, duration_ms: 4200, num_turns: 3, total_cost_usd: 0, result: "Built the page.", usage: { input_tokens: 100, output_tokens: 50 } },
];

test("library lists fixture journals: title, status, duration, model, context; newest first; namespace-scoped", () => {
  const dir = tmp("winkit-library-");
  fixtureRun(dir, "run-old", { prompt: "# Organize my downloads\nplease", start: 1_700_000_000_000, frames: FRAMES });
  fixtureRun(dir, "run-new", { prompt: "Research X and write a brief", start: 1_700_100_000_000, model: "qwen3:32b", frames: FRAMES });
  fixtureRun(dir, "run-other", { prompt: "someone else's run", workspaceId: "other-ws", start: 1_700_200_000_000, frames: FRAMES });

  const all = listRunLibrary({ dir, now: 1_700_300_000_000 });
  assert.deepEqual(all.map((r) => r.runId), ["run-other", "run-new", "run-old"]);

  const mine = listRunLibrary({ dir, allow: (ws) => ws === "default", now: 1_700_300_000_000 });
  assert.deepEqual(mine.map((r) => r.runId), ["run-new", "run-old"]);

  const old = mine[1];
  assert.equal(old.title, "Organize my downloads");
  assert.equal(old.status, "completed");
  assert.equal(old.model, "llama3.1:8b");
  assert.equal(old.context.workspaceId, "default");
  assert.equal(old.context.sessionId, "sess-1");
  assert.equal(old.context.mode, "runner");
  // 6 frames × 1s + 5s to finish.
  assert.equal(old.durationMs, 11_000);
  assert.equal(old.tokensUsed, 150);
  assert.equal(old.inputTokens, 100);
  assert.equal(old.outputTokens, 50);
  assert.equal(old.cacheTokens, 0);
  assert.equal(old.lastSeq, 7); // 6 fixture frames + durable run:finished anchor
  // Allowlist: host internals never reach the library view.
  const raw = JSON.stringify(all);
  assert.ok(!raw.includes("4242") && !raw.includes("/home/owner") && !raw.includes("fp-secret-shape"));

  assert.equal(listRunLibrary({ dir: path.join(dir, "missing") }).length, 0);
  assert.equal(runTitle(""), "Untitled run");
  assert.equal(summarizeRunMeta(null), null);
  assert.equal(summarizeRunMeta({ runId: "../escape" }), null);
});

test("replay is deterministic: same frames → deep-equal steps, order-insensitive, seq-deduped", () => {
  const dir = tmp("winkit-replay-");
  const j = fixtureRun(dir, "run-replay", { prompt: "build the page", frames: FRAMES });
  const frames = j.readDisk(0);

  const a = buildReplaySteps(frames);
  const b = buildReplaySteps(frames);
  assert.deepEqual(a, b);
  assert.deepEqual(buildReplaySteps([...frames].reverse()), a);
  assert.deepEqual(buildReplaySteps([...frames, frames[2]]), a);

  assert.deepEqual(a.map((s) => s.kind), ["system", "user", "assistant", "tool", "tool-result", "tool", "tool", "result"]);
  assert.equal(a[0].offsetMs, 0);
  assert.ok(a.every((s, i) => i === 0 || s.offsetMs >= a[i - 1].offsetMs));
  assert.equal(a[3].title, "Write");
  assert.match(a[3].detail, /index\.html/);

  const payload = replayPayload(j.meta, frames, { now: 1_700_300_000_000 });
  assert.equal(payload.summary.model, "llama3.1:8b");
  assert.equal(payload.integrity, null); // no caller verdict = unverified, never fabricated ok
});

test("artifacts: write-tool files deduped with edit counts + final output", () => {
  const dir = tmp("winkit-artifacts-");
  const j = fixtureRun(dir, "run-art", { prompt: "build", frames: FRAMES });
  const artifacts = extractArtifacts(j.readDisk(0));
  assert.deepEqual(
    artifacts.map((a) => [a.kind, a.path, a.edits]),
    [["file", "/workspace/index.html", 2], ["file", "/workspace/style.css", 1], ["output", null, 1]],
  );
  assert.equal(artifacts[2].text, "Built the page.");
});

test("share tokens: scoped to one run, hashed at rest, revocable, expiring", () => {
  const dir = tmp("winkit-shares-");
  let now = 1_700_000_000_000;
  const store = new ShareStore({ dir, now: () => now });

  const grant = store.create("run-a", { ttlMs: 60 * 60 * 1000 });
  assert.match(grant.token, /^wks_[A-Za-z0-9_-]{32,}$/);
  assert.equal(store.resolve(grant.token).runId, "run-a");
  assert.equal(store.resolve("wks_" + "x".repeat(43)), null);
  assert.equal(store.resolve("not-a-token"), null);
  assert.equal(store.resolve(""), null);

  // Only the hash is on disk; listing exposes no token material.
  const onDisk = fs.readFileSync(path.join(dir, "shares.json"), "utf8");
  assert.ok(!onDisk.includes(grant.token));
  assert.deepEqual(store.list("run-a").map((s) => s.id), [grant.id]);
  assert.ok(!JSON.stringify(store.list("run-a")).includes(grant.token));
  assert.equal(store.list("run-b").length, 0);

  // Scope: revoking under the wrong run is a no-op; under its run it kills the link.
  assert.equal(store.revoke(grant.id, "run-b"), false);
  assert.equal(store.resolve(grant.token).runId, "run-a");
  assert.equal(store.revoke(grant.id, "run-a"), true);
  assert.equal(store.resolve(grant.token), null);

  // Expiry: a fresh grant dies at its TTL (clamped to the 1h floor).
  const short = store.create("run-a", { ttlMs: 1 });
  assert.equal(short.expiresAt - short.createdAt, 60 * 60 * 1000);
  now += 60 * 60 * 1000 + 1;
  assert.equal(store.resolve(short.token), null);
  assert.equal(store.list("run-a").length, 0);
});

test("shared payload redacts secrets/keys/home paths and drops host internals", () => {
  const dir = tmp("winkit-redact-");
  const frames = [
    { type: "system", subtype: "init", model: "m", apiKey: SECRET },
    { type: "assistant", message: { content: [
      { type: "text", text: "using key " + SECRET + " and Bearer abcdefghijklmnop123456" },
      { type: "tool_use", id: "t1", name: "Bash", input: { command: "curl -H 'Authorization: Bearer abcdefghijklmnop123456' https://x.test/?api_key=" + SECRET } },
      { type: "tool_use", id: "t2", name: "Write", input: { file_path: "/home/owner/notes.md", content: "token: ghp_1234567890abcdefghij" } },
    ] } },
    { type: "result", is_error: false, result: "done, jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123", usage: { input_tokens: 10, output_tokens: 5 } },
  ];
  const j = fixtureRun(dir, "run-secret", { prompt: "deploy with " + SECRET, frames });
  const payload = sharedRunPayload(j.meta, j.readDisk(0), { now: 1_700_300_000_000 });
  const raw = JSON.stringify(payload);

  assert.equal(payload.shared, true);
  assert.equal(payload.readOnly, true);
  for (const leaked of [SECRET, "abcdefghijklmnop123456", "ghp_1234567890abcdefghij", "eyJhbGciOiJIUzI1NiJ9", "/home/owner", "fp-secret-shape", "4242", "journalHash"]) {
    assert.ok(!raw.includes(leaked), "shared payload leaked: " + leaked);
  }
  assert.ok(raw.includes("[redacted]"));
  assert.ok(raw.includes("~/notes.md"));
  // Usage accounting survives redaction (token counts are not credentials).
  assert.equal(payload.summary.tokensUsed, 15);

  const redacted = redactForShare({ api_key: "x", max_tokens: 100, nested: { password: "y", keep: "z" } });
  assert.deepEqual(redacted, { api_key: "[redacted]", max_tokens: 100, nested: { password: "[redacted]", keep: "z" } });
});

test("share redaction covers camelCase keys, common secret shapes, and deep nesting", () => {
  // camelCase credential keys (workspace-bundle already treats these as secret).
  const keys = redactForShare({
    accessToken: "v1", clientSecret: "v2", secretKey: "v3", dbPassword: "v4",
    // Accounting / innocuous keys survive: plural tokens and token counts are not credentials.
    maxTokens: 100, inputTokens: 10, tokenCount: 15, tokensUsed: 15, monkey: "banana", keyboard: "us",
  });
  assert.deepEqual(keys, {
    accessToken: "[redacted]", clientSecret: "[redacted]", secretKey: "[redacted]", dbPassword: "[redacted]",
    maxTokens: 100, inputTokens: 10, tokenCount: 15, tokensUsed: 15, monkey: "banana", keyboard: "us",
  });

  // Secret shapes that appear verbatim in tool inputs/outputs (curl lines, env dumps, clone URLs).
  const shapes = [
    "Authorization: Basic " + "dXNlcjpwYXNzd29yZA==",
    "git clone https://user:" + "hunter2pass" + "@github.com/x/y.git",
    "STRIPE=" + "sk_" + "live_" + "x".repeat(24),
    "hook " + "whsec_" + "x".repeat(24),
    "groq " + "gsk_" + "x".repeat(30),
    "google " + "AIza" + "x".repeat(30),
    "hf " + "hf_" + "x".repeat(30),
    "npm " + "npm_" + "x".repeat(30),
    "xai " + "xai-" + "x".repeat(30),
    "export MY_API_KEY=" + "plainsecretvalue123",
    "\"password\": \"" + "hunter2hunter2" + "\"",
    "bot " + "123456789:" + "AA" + "x".repeat(33),
    "https://hooks.slack.com/services/T00000000/B00000000/" + "x".repeat(24),
    "https://discord.com/api/webhooks/123456789/" + "x".repeat(40),
  ];
  for (const shape of shapes) {
    const out = redactForShare({ detail: shape }).detail;
    const secretPart = shape.split(/[\s=:"/]+/).sort((a, b) => b.length - a.length)[0];
    assert.ok(!out.includes(secretPart), "leaked shape: " + shape.slice(0, 24) + "… -> " + out);
    assert.ok(out.includes("[redacted]"), "no redaction marker for: " + shape.slice(0, 24));
  }

  // Nesting past the depth cap must not return the raw subtree.
  let deep = { apiKey: "deepsecretvalue" };
  for (let i = 0; i < 14; i++) deep = { a: deep };
  assert.ok(!JSON.stringify(redactForShare(deep)).includes("deepsecretvalue"), "deep subtree leaked raw");
});

test("client helpers: duration, share url round-trip, param validation, cursor clamp", () => {
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(192_000), "3m 12s");
  assert.equal(formatDuration(null), "—");

  const token = "wks_" + "a".repeat(43);
  const url = buildShareUrl("https://app.example/", "http://127.0.0.1:7777", token);
  assert.deepEqual(parseShareParams(new URL(url).search), { token, daemonOrigin: "http://127.0.0.1:7777" });

  // Crafted links cannot smuggle paths, credentials or non-http schemes.
  assert.equal(parseShareParams("?share=" + token + "&daemon=" + encodeURIComponent("https://evil.test/path")), null);
  assert.equal(parseShareParams("?share=" + token + "&daemon=" + encodeURIComponent("javascript:alert(1)")), null);
  assert.equal(parseShareParams("?share=short&daemon=http://127.0.0.1:7777"), null);
  assert.equal(parseShareParams(""), null);

  assert.equal(clampCursor(-3, 10), 0);
  assert.equal(clampCursor(99, 10), 10);
  assert.equal(clampCursor(4.9, 10), 4);
});

test("daemon routes: library/replay/share/shared/revoke over HTTP, auth boundaries hold", async () => {
  const { spawn } = await import("node:child_process");
  const home = tmp("winkit-library-http-");
  const runsDir = path.join(home, "runs");
  fixtureRun(runsDir, "run-http", { prompt: "build the page with " + SECRET, start: Date.now() - 60_000, frames: FRAMES });
  const port = 18300 + Math.floor(Math.random() * 400);
  const base = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let code = "";
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) code = m[m.length - 1].slice(5);
  });
  try {
    for (let i = 0; i < 80 && !code; i++) {
      try { if ((await fetch(base + "/ping")).ok && code) break; } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(code, "daemon printed a pairing code");
    const origin = { origin: "http://localhost:3000" };

    // Library/replay/share require auth.
    assert.equal((await fetch(base + "/runs/library", { headers: origin })).status, 401);
    assert.equal((await fetch(base + "/runs/run-http/replay", { headers: origin })).status, 401);

    const paired = await fetch(base + "/auth/pair", {
      method: "POST",
      headers: { "content-type": "application/json", ...origin },
      body: JSON.stringify({ code }),
    });
    assert.equal(paired.status, 200);
    const { token } = await paired.json();
    const auth = { ...origin, authorization: "Bearer " + token, "content-type": "application/json" };

    const library = await (await fetch(base + "/runs/library", { headers: auth })).json();
    assert.deepEqual(library.runs.map((r) => r.runId), ["run-http"]);
    assert.equal(library.runs[0].model, "llama3.1:8b");
    assert.ok(!JSON.stringify(library).includes(SECRET));

    const replay = await (await fetch(base + "/runs/run-http/replay", { headers: auth })).json();
    assert.equal(replay.steps.length, 8);
    assert.equal(replay.artifacts.length, 3);
    assert.equal(replay.integrity.ok, true);

    const created = await fetch(base + "/runs/run-http/share", { method: "POST", headers: auth, body: "{}" });
    assert.equal(created.status, 201);
    const grant = await created.json();
    assert.match(grant.token, /^wks_/);

    // Public shared route: no auth header, redacted, read-only.
    const sharedRes = await fetch(base + grant.path, { headers: origin });
    assert.equal(sharedRes.status, 200);
    const shared = await sharedRes.json();
    assert.equal(shared.readOnly, true);
    assert.equal(shared.steps.length, 8);
    assert.ok(!JSON.stringify(shared).includes(SECRET));

    // Unknown token and wrong-run revoke are uniform 404s.
    assert.equal((await fetch(base + "/shared/wks_" + "y".repeat(43), { headers: origin })).status, 404);
    const shares = await (await fetch(base + "/runs/run-http/shares", { headers: auth })).json();
    assert.deepEqual(shares.shares.map((s) => s.id), [grant.shareId]);

    const revoked = await fetch(base + "/runs/run-http/share/" + grant.shareId, { method: "DELETE", headers: auth });
    assert.equal(revoked.status, 200);
    assert.equal((await fetch(base + grant.path, { headers: origin })).status, 404);
  } finally {
    child.kill("SIGTERM");
  }
});

test("share redaction covers Winkit relay/platform tokens, bare credential assignments, host homes", () => {
  // Winkit's own live credentials: relay bearer (wkr_) and platform share
  // token (wkt_) must redact like the run share token (wks_) already does —
  // a tool output echoing either must not ride out through a public link.
  const relay = "wkr_" + "A".repeat(43);
  const platformShare = "wkt_" + "B".repeat(43);
  const shapes = [
    ["relay " + relay, relay],
    ["see /platform/shared/" + platformShare, platformShare],
    ["curl https://x.test -d token=" + "supersecretvalue123", "supersecretvalue123"],
    ["auth=" + "hunter2secretvalue", "hunter2secretvalue"],
    ["cookie: session=" + "abc123secretvalue" + "; theme=dark", "abc123secretvalue"],
    ["session_id=" + "deadbeefsecret123", "deadbeefsecret123"],
    ["wrote C:\\Users\\" + "ownername" + "\\notes.txt", "ownername"],
    ["wrote /root/.ssh/config", "/root/"],
  ];
  for (const [shape, secretPart] of shapes) {
    const out = redactForShare({ detail: shape }).detail;
    assert.ok(!out.includes(secretPart), "leaked shape: " + shape.slice(0, 24) + "… -> " + out);
    assert.ok(out.includes("[redacted]") || out.includes("~"), "no redaction marker for: " + shape.slice(0, 24));
  }
  // The same values inside a shared run payload (tool-result step detail).
  const meta = { runId: "run-share-redact", prompt: "hi", status: "completed", startedAt: new Date(0).toISOString() };
  const frames = [{ seq: 1, t: 0, type: "user", message: { content: [{ type: "tool_result", content: "out " + relay + " token=" + "supersecretvalue123" }] } }];
  const payload = JSON.stringify(sharedRunPayload(meta, frames, { now: 0 }));
  assert.ok(!payload.includes(relay), "shared payload leaked relay token");
  assert.ok(!payload.includes("supersecretvalue123"), "shared payload leaked token= value");
  // Innocuous accounting text survives the wider assignment pattern.
  assert.equal(redactForShare({ detail: "tokensUsed=150 maxTokens=100 token count: 5" }).detail,
    "tokensUsed=150 maxTokens=100 token count: 5");
});

test("trajectory bounds: artifacts seq-deduped like replay steps; share store capped per run; shared payload capped with honest totals", () => {
  // Duplicate seq frames (journal re-append/retry) must not inflate edits:
  // buildReplaySteps dedupes first-wins per seq, artifacts must agree.
  const frame = { seq: 5, t: 1000, type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "/tmp/a.txt" } }] } };
  assert.equal(buildReplaySteps(Array(100).fill(frame)).length, 1);
  assert.equal(extractArtifacts(Array(100).fill(frame))[0].edits, 1, "duplicate seq counted once");

  // Live share links per run are bounded: oldest evicted, other runs untouched.
  const dir = tmp("winkit-sharecap-");
  let now = 1_700_000_000_000;
  const store = new ShareStore({ dir, now: () => now, maxSharesPerRun: 3 });
  const grants = [];
  for (let i = 0; i < 5; i++) { now += 1000; grants.push(store.create("run-a")); }
  const other = store.create("run-b");
  assert.equal(store.list("run-a").length, 3, "per-run live share cap holds");
  assert.equal(store.resolve(grants[0].token), null, "oldest share evicted");
  assert.equal(store.resolve(grants[1].token), null, "second-oldest share evicted");
  assert.equal(store.resolve(grants[4].token).runId, "run-a", "newest share live");
  assert.equal(store.resolve(other.token).runId, "run-b", "other run untouched by cap");
  // Invalid cap options fall back to a sane bound, never unbounded/zero.
  const fallback = new ShareStore({ dir: tmp("winkit-sharecap2-"), now: () => now, maxSharesPerRun: Number.NaN });
  for (let i = 0; i < 60; i++) fallback.create("run-a");
  assert.ok(fallback.list("run-a").length <= 50, "NaN cap falls back to default bound");

  // Public shared payload is size-bounded with honest totals (50k frames
  // previously produced a ~33MB payload).
  const meta = { runId: "run-big", prompt: "hi", status: "completed", startedAt: new Date(0).toISOString() };
  const frames = Array.from({ length: 2500 }, (_, i) => ({ seq: i + 1, t: i, type: "assistant", message: { content: [{ type: "text", text: "x".repeat(600) }] } }));
  const payload = sharedRunPayload(meta, frames, { now: 0 });
  assert.ok(payload.steps.length <= 2000, "shared steps capped, got " + payload.steps.length);
  assert.equal(payload.stepsTotal, 2500, "honest total reported");
  assert.equal(payload.truncated, true);
  const small = sharedRunPayload(meta, frames.slice(0, 3), { now: 0 });
  assert.equal(small.steps.length, 3);
  assert.equal(small.stepsTotal, 3);
  assert.equal(small.truncated, false);
});

test("share redaction: truncated PEM and telegram bot URL never leak", () => {
  // buildReplaySteps truncates detail to 600 chars BEFORE sharedRunPayload
  // redacts, so a real PEM loses its END marker; the pattern must match an
  // unterminated BEGIN block to end-of-string.
  const body = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODk=".repeat(20);
  const pem = "-----BEGIN " + "PRIVATE KEY-----\n" + body + "\n-----END " + "PRIVATE KEY-----"; // concatenated: secret scanners
  const meta = { runId: "run-pem", prompt: "hi", status: "completed", startedAt: new Date(0).toISOString() };
  const frames = [{ seq: 1, t: 0, type: "user", message: { content: [{ type: "tool_result", content: "key:\n" + pem }] } }];
  const payload = JSON.stringify(sharedRunPayload(meta, frames, { now: 0 }));
  assert.ok(!payload.includes("BEGIN PRIVATE KEY"), "shared payload leaked PEM header");
  assert.ok(!payload.includes(body.slice(0, 40)), "shared payload leaked PEM body");
  // Telegram bot token inside its API URL (no word boundary after "bot").
  const tg = "https://api.telegram.org/bot" + "123456789:" + "A".repeat(35) + "/sendMessage";
  assert.ok(!redactForShare({ detail: tg }).detail.includes("123456789"), "telegram bot token leaked");
});
