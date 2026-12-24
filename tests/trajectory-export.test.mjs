/* Trajectory export/share lane: a run's trajectory + checkpoint exports as
   JSON or Markdown, the self-contained replay link carries the same data with
   every secret/key redacted, and an imported link opens in the replay view.
   Failing-first: these helpers did not exist before this lane. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1);
const js = readFileSync(new URL("../trajectory-run-view.js", import.meta.url), "utf8") + "\n" + scripts[0];
new Script(js, { filename: "trajectory-run-view.js + index.html:inline" });

function extract(name) {
  const start = js.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

const names = [
  "normalizeJournalEntry", "normalizeJournal", "runJournal", "tokCount", "runTokens",
  "makeCheckpoint", "resumableCheckpoint", "fmtDuration",
  "shareSecretPatterns", "redactShareText", "shareKeyIsSecret", "redactShareValue", "checkpointExport",
  "buildTrajectoryExport", "trajectoryExportJson", "trajectoryExportMarkdown",
  "encodeReplay", "decodeReplay"
];
const src = names.map(extract).join("\n");
const fns = eval(`(() => {
  const runVerification = (r) => r && r.verification === "verified" ? "verified" : "unverified";
  const settings = { keys: { custom: "bareunknownformatkey0123456789" }, daemonToken: "daemontokenvalue0123456789" };
  ${src};
  return { ${names.join(", ")} };
})()`);

// Fake credentials are concatenated so secret scanners do not flag this file.
const KEY = "sk-ant-" + "testsecret".repeat(3) + "1234";
const BEARER = "abcdefghijklmnop123456";
const GITHUB = "ghp_" + "1234567890abcdefghij";
const run = {
  id: "run-1", task: "Summarize " + KEY + " for /home/owner", status: "done",
  presetLabel: "10m", elapsedMs: 5000, engine: "this tab · Groq", model: "llama-3.3-70b",
  verification: "unverified", startedAt: 1_700_000_000_000, taskId: "task-1",
  output: "Done. Authorization: Bearer " + BEARER + " and saved to /Users/alice/out.md",
  tokens: { prompt: 120, completion: 30, total: 150, calls: 2 },
  checkpoint: {
    v: 1, step: 2, providerId: "groq", model: "llama-3.3-70b",
    notes: ["wrote " + GITHUB, "api_key=plainsecretvalue123"]
  },
  journal: [
    { atMs: 0, kind: "start", text: "go", seq: 1 },
    { atMs: 1000, kind: "step 1", text: "read " + KEY, seq: 2 },
    { atMs: 2000, kind: "error", text: "https://user:hunter2pass@github.com/x/y.git", seq: 3 }
  ]
};

/* ── redaction: text shapes and key names ── */
const redacted = fns.redactShareText(
  "key " + KEY + " bearer Bearer " + BEARER + " git " + GITHUB +
  " home /home/owner /Users/alice /root/run " +
  "https://x.test/?api_key=" + KEY + " hook https://hooks.slack.com/services/T00000000/B00000000/x"
);
for (const leaked of [KEY, BEARER, GITHUB, "/home/owner", "/Users/alice", "/root/run"]) {
  assert.ok(!redacted.includes(leaked), "redactShareText leaked: " + leaked);
}
assert.ok(redacted.includes("[redacted]"));
assert.ok(redacted.includes("~"));

assert.deepEqual(
  fns.redactShareValue({
    apiKey: "v1", accessToken: "v2", password: "v3", clientSecret: "v4",
    maxTokens: 100, tokenCount: 15, tokensUsed: 15, monkey: "banana",
    nested: { authorization: "v5", keep: "z" }
  }),
  {
    apiKey: "[redacted]", accessToken: "[redacted]", password: "[redacted]", clientSecret: "[redacted]",
    maxTokens: 100, tokenCount: 15, tokensUsed: 15, monkey: "banana",
    nested: { authorization: "[redacted]", keep: "z" }
  }
);

/* ── share link: self-contained, redacted, checkpoint included ── */
const code = fns.encodeReplay(run);
for (const leaked of [KEY, BEARER, GITHUB, "plainsecretvalue123", "hunter2pass", "/home/owner", "/Users/alice"]) {
  assert.ok(!code.includes(leaked), "share link leaked: " + leaked);
}
const shared = fns.decodeReplay(code);
assert.equal(shared.shared, true);
assert.equal(shared.task.includes(KEY), false);
assert.equal(shared.output.includes(BEARER), false);
assert.equal(shared.journal.length, 3);
assert.ok(shared.journal.every((e) => !String(e.text).includes(KEY)));
assert.equal(shared.checkpoint.step, 2);
assert.equal(shared.checkpoint.providerId, "groq");
assert.equal(shared.checkpoint.notes.length, 2);
assert.ok(shared.checkpoint.notes.every((n) => !n.includes(GITHUB) && !n.includes("plainsecretvalue123")));
assert.deepEqual(Object.keys(shared.checkpoint).sort(), ["model", "notes", "providerId", "step", "v"]);
assert.equal(shared.tokens.total, 150, "token accounting survives redaction");
assert.equal(fns.resumableCheckpoint(shared), null, "a shared replay never resumes/respends");
assert.equal(fns.resumableCheckpoint({ ...shared, shared: false, imported: true, status: "interrupted" }), null, "an imported share stays read-only");

/* Legacy v2 links still import (no checkpoint), and junk is rejected. */
const toCode = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const legacy = fns.decodeReplay(toCode({ v: 2, task: "old link", journal: [{ atMs: 0, kind: "start", text: "go" }] }));
assert.equal(legacy.shared, true);
assert.equal(legacy.checkpoint, null);
assert.equal(legacy.journal.length, 1);
for (const bad of ["", "%%%", toCode({ v: 99, task: "x" }), toCode({ v: 3 }), toCode(null)]) {
  assert.throws(() => fns.decodeReplay(bad), /replay/i, "rejects: " + String(bad).slice(0, 20));
}

/* Long runs are truncated, labelled, and still import. */
const long = {
  ...run, output: "x".repeat(20000),
  journal: Array.from({ length: 100 }, (_, i) => ({ atMs: i, kind: "step " + i, text: "t".repeat(2000), seq: i + 1 }))
};
const longShared = fns.decodeReplay(fns.encodeReplay(long));
assert.equal(longShared.truncated, true);
assert.ok(longShared.journal.length <= 80);
assert.ok(longShared.output.length <= 12000);

/* ── JSON export: run + checkpoint + trajectory, redacted ── */
const json = JSON.parse(fns.trajectoryExportJson(run));
assert.equal(json.app, "winkit");
assert.equal(json.kind, "trajectory-export");
assert.equal(json.version, 1);
assert.equal(json.run.id, "run-1");
assert.equal(json.run.tokens.total, 150);
assert.equal(json.checkpoint.step, 2);
assert.equal(json.checkpoint.notes.length, 2);
assert.equal(json.trajectory.length, 3);
assert.equal(json.trajectory[1].kind, "step 1");
const jsonRaw = JSON.stringify(json);
for (const leaked of [KEY, BEARER, GITHUB, "plainsecretvalue123", "hunter2pass", "/home/owner", "/Users/alice"]) {
  assert.ok(!jsonRaw.includes(leaked), "JSON export leaked: " + leaked);
}
assert.ok(jsonRaw.includes("[redacted]"));

/* ── Markdown export: human-readable, same redaction ── */
const md = fns.trajectoryExportMarkdown(run);
assert.match(md, /^# Winkit trajectory export/m);
assert.match(md, /## Checkpoint/);
assert.match(md, /Step 2/);
assert.match(md, /## Trajectory/);
assert.match(md, /## Output/);
for (const leaked of [KEY, BEARER, GITHUB, "plainsecretvalue123", "hunter2pass", "/home/owner", "/Users/alice"]) {
  assert.ok(!md.includes(leaked), "Markdown export leaked: " + leaked);
}

/* ── wiring: export buttons, import/replay view, checkpoint display ── */
for (const id of ["output-export-json", "output-export-md", "replay-import", "replay-import-go", "output-checkpoint"]) {
  assert.ok(html.includes('id="' + id + '"'), "missing UI element #" + id);
}
assert.ok(js.includes("function importReplay"), "import/replay entry point exists");
assert.ok(js.includes("#replay="), "replay hash route");
assert.ok(js.includes("replay-import-go"), "import button is wired");
assert.ok(!/function encodeReplay[\s\S]{0,2500}settings\.keys/.test(js), "share payload never includes keys");


/* ── share/export redactor parity with server shared/redact.mjs + exact-key scrub ── */
{
  const shapes = [
    "nvapi-" + "a".repeat(24), "fw_" + "b".repeat(24), "vck_" + "c".repeat(24),
    "csk-" + "d".repeat(24), "pplx-" + "e".repeat(24), "ya29." + "f".repeat(24),
    "glpat-" + "g".repeat(24), "sk-" + "h".repeat(10), "ghp_" + "i".repeat(10),
    "Cookie: session=cookiev0123456789", "https://x.test/f?sig=signedvalue0123456789",
    "https://x.test/f?access_token=tokvalue0123456789",
    "Authorization: ApiKey apikeyvalue0123456789",
    "secret_access_key = awssecretvalue0123456789",
    "-----BEGIN " + "PRIVATE KEY-----\nMIIBfakekeymaterial0123456789",
    "bareunknownformatkey0123456789", "daemontokenvalue0123456789"
  ];
  for (const shape of shapes) {
    const out = fns.redactShareText("leak: " + shape + " end");
    const secret = shape.includes("=") ? shape.split("=").pop().trim().split(" ").pop()
      : shape.includes(": ") ? shape.split(": ").pop().split("=").pop() : shape;
    assert.ok(!out.includes(secret), "share redactor leaked: " + shape + " -> " + out);
  }
  // Benign prose survives.
  assert.equal(fns.redactShareText("maxTokens 4096, tokenCount ok"), "maxTokens 4096, tokenCount ok");
}

console.log("trajectory-export: all assertions passed");
