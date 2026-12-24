import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TerminalSandbox, jailPath, terminalTools } from "../daemon/tools/index.mjs";
import { executeApprovalAction } from "../daemon/platform/executor.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-rel2231-"));

// 1. A per-call network override must never upgrade an operator-configured
//    "none" sandbox to allowlist (host netns), and must not stick.
test("terminal: run() refuses network upgrade none->allowlist, no sticky mutation", async () => {
  const box = new TerminalSandbox({ jailRoot: tmp(), network: "none" });
  await assert.rejects(
    () => box.run({ argv: ["/bin/true"], network: "allowlist" }),
    /network.*(upgrade|denied|not permitted)/i,
  );
  assert.equal(box.network, "none");
  await box.close();
});

test("terminal: run() refuses unknown network mode", async () => {
  const box = new TerminalSandbox({ jailRoot: tmp(), network: "none" });
  await assert.rejects(() => box.run({ argv: ["/bin/true"], network: "host" }), /network/i);
  assert.equal(box.network, "none");
  await box.close();
});

// The model-facing handler must not forward undeclared fields (network/env)
// into run(): schema declares neither, so both are operator-only. In "none"
// mode the proxy env is the dead 127.0.0.1:9 sink; an allowlist upgrade
// would swap in a live proxy port.
import { spawnSync } from "node:child_process";
const sandboxSkip = spawnSync("unshare", ["--mount", "--map-root-user", "true"], { encoding: "utf8" }).status === 0
  ? false : "unshare mount jail unavailable on this platform";
test("terminal: handler does not forward model-supplied network/env", { skip: sandboxSkip }, async () => {
  const [tool] = terminalTools(tmp(), { network: "none" });
  assert.equal(tool.input.additionalProperties, false);
  const r = await tool.handler({
    action: "run",
    argv: ["/bin/sh", "-c", "printenv https_proxy; printenv WINKIT_INJECTED || true"],
    network: "allowlist",
    env: { WINKIT_INJECTED: "1" },
  });
  assert.match(r.stdout, /127\.0\.0\.1:9/);
  assert.doesNotMatch(r.stdout, /^1$/m);
});

// 2. jailPath: a not-yet-existing file under a symlinked directory must not
//    resolve outside the jail (write would follow the link).
test("jailPath: new file under symlinked dir escaping root throws", () => {
  const root = tmp();
  const outside = tmp();
  fs.symlinkSync(outside, path.join(root, "link"));
  assert.throws(() => jailPath(root, "link/evil.txt"), /escapes/);
  assert.throws(() => jailPath(root, "link/deep/evil.txt"), /escapes/);
});

test("jailPath: dangling symlink as final component throws", () => {
  const root = tmp();
  const outside = tmp();
  fs.symlinkSync(path.join(outside, "target.txt"), path.join(root, "dangling.txt"));
  assert.throws(() => jailPath(root, "dangling.txt"), /escapes/);
});

test("jailPath: new file under real subdir still resolves inside", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "sub"));
  const p = jailPath(root, "sub/new.txt");
  assert.ok(p.startsWith(fs.realpathSync(root) + path.sep));
  const p2 = jailPath(root, "fresh/deep/new.txt");
  assert.ok(p2.startsWith(fs.realpathSync(root) + path.sep));
});

// 3. Slack dispatch: a post-send transport failure (fetch failed / reset)
//    is UNCERTAIN, never a clean failure inviting a duplicate resend.
test("slack: fetch reset after send is UNCERTAIN", async () => {
  const fetchImpl = async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  };
  await assert.rejects(
    () => executeApprovalAction({
      approval: { action: "slack.post", args: { channel: "C1", text: "hi" } },
      secrets: { slack: "xoxb-test" },
      fetchImpl,
    }),
    (e) => e.code === "UNCERTAIN",
  );
});

// 4. Recovered journal probes are writer-less snapshots: resume/finish/append
//    through two probes must not double-append at the same seq (exactly-once
//    resume). Redispatch creates a new run; probes never write.
import { RunJournal, journalFor, pruneRunJournals, runJournals } from "../daemon/runs/journal.mjs";

test("journal: writer-less probes cannot resume/finish/append", () => {
  const dir = tmp();
  const j = new RunJournal("run-probe", { dir });
  j.append({ type: "a" });
  j.pause({ reason: "sleep" });
  runJournals.delete("run-probe"); // simulate daemon restart
  const p1 = journalFor("run-probe", dir);
  const p2 = journalFor("run-probe", dir);
  assert.equal(p1.meta.status, "paused");
  assert.equal(p1.resume(), false);
  assert.equal(p2.resume(), false);
  assert.equal(p1.finish("completed"), false);
  assert.throws(() => p1.append({ type: "x" }), /writer|recovered|read-only/i);
  const frames = p1.readDisk(0);
  assert.equal(frames.filter((f) => f.event === "run:resumed").length, 0);
  assert.equal(frames.filter((f) => f.event === "run:finished").length, 0);
});

// 5. Prune must not immediately delete a fresh journal whose meta is
//    corrupt-shaped ({}) or dateless: retention is judged from last write,
//    never from epoch 0.
test("journal: prune keeps fresh corrupt-shaped / dateless meta", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "run-corrupt.meta.json"), "{}");
  fs.writeFileSync(path.join(dir, "run-corrupt.ndjson"), '{"type":"x","seq":1,"t":1}\n');
  fs.writeFileSync(path.join(dir, "run-dateless.meta.json"), JSON.stringify({ runId: "run-dateless", status: "completed" }));
  fs.writeFileSync(path.join(dir, "run-dateless.ndjson"), '{"type":"x","seq":1,"t":1}\n');
  pruneRunJournals({ dir, now: Date.now() });
  assert.ok(fs.existsSync(path.join(dir, "run-corrupt.meta.json")), "corrupt-shaped meta kept while fresh");
  assert.ok(fs.existsSync(path.join(dir, "run-corrupt.ndjson")));
  assert.ok(fs.existsSync(path.join(dir, "run-dateless.meta.json")), "dateless meta kept while fresh");
  assert.ok(fs.existsSync(path.join(dir, "run-dateless.ndjson")));
});
