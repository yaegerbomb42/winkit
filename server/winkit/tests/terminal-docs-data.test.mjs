import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TerminalSandbox, jailPath } from "../daemon/tools/index.mjs";
import { extractDoc, generateDoc, parsePdf, buildPdf } from "../daemon/tools/docs.mjs";
import { loadTable, reconcileTables, renderChart } from "../daemon/tools/data.mjs";
import { createToolRegistry } from "../daemon/tools/index.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-tdd-"));

// The mount jail needs Linux unshare (see canUnshare in daemon/tools/terminal.mjs);
// skip — don't fail — on platforms without it (e.g. macOS).
const sandboxSkip = spawnSync("unshare", ["--mount", "--map-root-user", "true"], { encoding: "utf8" }).status === 0
  ? false : "unshare mount jail unavailable on this platform";

test("terminal: wall-clock limit kills a long sleep", { skip: sandboxSkip }, async () => {
  const root = tmp();
  const box = new TerminalSandbox({ jailRoot: root, limits: { timeoutMs: 400, cpuSeconds: 4 } });
  const r = await box.run({ argv: ["/bin/sleep", "8"], timeoutMs: 400 });
  assert.equal(r.timedOut, true);
  assert.ok(r.durationMs < 4000);
  await box.close();
});

test("terminal: CPU limit stops a busy loop", { skip: sandboxSkip }, async () => {
  const root = tmp();
  const box = new TerminalSandbox({ jailRoot: root, limits: { cpuSeconds: 1, timeoutMs: 8000, memBytes: 256 * 1024 * 1024 } });
  const r = await box.run({ argv: ["python3", "-c", "x=0\nwhile True: x+=1"] });
  assert.notEqual(r.exitCode, 0);
  assert.ok(r.killed || r.signal === "SIGXCPU" || r.signal === "SIGKILL" || r.exitCode !== 0);
  await box.close();
});

test("terminal: memory limit fails a large allocation", { skip: sandboxSkip }, async () => {
  const root = tmp();
  const box = new TerminalSandbox({ jailRoot: root, limits: { memBytes: 32 * 1024 * 1024, timeoutMs: 8000, cpuSeconds: 6 } });
  const r = await box.run({ argv: ["python3", "-c", "x='a'*(80*1024*1024); print(len(x))"] });
  assert.notEqual(r.exitCode, 0);
  await box.close();
});

test("terminal: fs jail blocks host path escape and symlink escape", { skip: sandboxSkip }, async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "ok.txt"), "inside\n");
  const outside = tmp();
  fs.writeFileSync(path.join(outside, "secret.txt"), "leaked\n");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "link.txt"));
  const box = new TerminalSandbox({ jailRoot: root, limits: { timeoutMs: 5000 } });
  const inside = await box.run({ argv: ["/bin/cat", "/workspace/ok.txt"] });
  assert.equal(inside.exitCode, 0);
  assert.match(inside.stdout, /inside/);
  const host = await box.run({ argv: ["/bin/cat", "/etc/passwd"] });
  assert.notEqual(host.exitCode, 0);
  assert.doesNotMatch(host.stdout, /root:/);
  const escaped = await box.run({ command: "cat /workspace/../etc/passwd || cat /workspace/link.txt" });
  assert.doesNotMatch(escaped.stdout, /root:|leaked/);
  assert.throws(() => jailPath(root, "../escape"), /escapes/);
  await box.close();
});

test("terminal: network none denies URL fetch; allowlist refuses foreign host", async () => {
  const root = tmp();
  const none = new TerminalSandbox({ jailRoot: root, network: "none", limits: { timeoutMs: 4000 } });
  await assert.rejects(() => none.run({ command: "python3 -c \"import urllib.request; urllib.request.urlopen('http://example.com')\"" }), /network denied/);
  await none.close();
  const allow = new TerminalSandbox({ jailRoot: tmp(), network: "allowlist", allowlist: ["registry.npmjs.org"], limits: { timeoutMs: 4000 } });
  await assert.rejects(() => allow.run({ command: "echo https://evil.example/x" }), /allowlist/);
  await allow.close();
});

test("terminal: checkpoint restore brings mutated files back", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "note.txt"), "v1\n");
  const box = new TerminalSandbox({ jailRoot: root });
  const ckpt = box.checkpoint("before");
  fs.writeFileSync(path.join(root, "note.txt"), "v2\n");
  fs.writeFileSync(path.join(root, "extra.txt"), "gone\n");
  const restored = box.restore(ckpt.id);
  assert.equal(restored.verified, true);
  assert.equal(fs.readFileSync(path.join(root, "note.txt"), "utf8"), "v1\n");
  assert.equal(fs.existsSync(path.join(root, "extra.txt")), false);
  await box.close();
});

test("terminal: journaled local install + long job log stream", { skip: sandboxSkip }, async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "pkg.marker"), "ok\n");
  const box = new TerminalSandbox({ jailRoot: root, limits: { timeoutMs: 8000 } });
  const inst = await box.install({ ecosystem: "local", packages: ["pkg.marker"] });
  assert.equal(inst.ok, true);
  const journal = fs.readFileSync(path.join(root, ".winkit-sandbox", "journal.ndjson"), "utf8");
  assert.match(journal, /install.planned/);
  assert.match(journal, /install.ok/);
  const job = box.startJob({ argv: ["python3", "-c", "import time,sys; print('one', flush=True); time.sleep(0.3); print('two', flush=True)"] });
  await new Promise((r) => setTimeout(r, 150));
  const mid = box.readJobLog(job.id, { after: 0 });
  const done = await box.waitJob(job.id);
  const all = box.readJobLog(job.id, { after: 0 });
  assert.equal(done.status, "ok");
  assert.ok(all.events.some((e) => /one/.test(e.line)));
  assert.ok(all.events.some((e) => /two/.test(e.line)));
  assert.ok(mid.events.length <= all.events.length);
  await box.close();
});

test("docs: pdf/xlsx/pptx/docx/csv parse-transform and generate reopen", () => {
  const root = tmp();
  const pdf = buildPdf("Hello Winkit PDF");
  fs.writeFileSync(path.join(root, "a.pdf"), pdf);
  const extracted = extractDoc(root, { file: "a.pdf" });
  assert.equal(extracted.kind, "pdf");
  assert.match(extracted.text, /Hello Winkit PDF/);
  assert.ok(extracted.pages >= 1);
  generateDoc(root, { file: "sheet.xlsx", rows: [["name", "n"], ["alpha", "2"], ["beta", "3"]] });
  const x = extractDoc(root, { file: "sheet.xlsx" });
  assert.equal(x.kind, "xlsx");
  assert.match(x.text, /alpha/);
  generateDoc(root, { file: "deck.pptx", slides: ["Intro slide", "Close slide"] });
  const p = extractDoc(root, { file: "deck.pptx" });
  assert.equal(p.pages, 2);
  assert.match(p.text, /Intro slide/);
  generateDoc(root, { file: "memo.docx", content: "Paragraph one\nParagraph two" });
  const d = extractDoc(root, { file: "memo.docx" });
  assert.match(d.text, /Paragraph one/);
  generateDoc(root, { file: "out.pdf", kind: "pdf", content: "Roundtrip" });
  assert.match(parsePdf(fs.readFileSync(path.join(root, "out.pdf"))).text, /Roundtrip/);
  fs.writeFileSync(path.join(root, "t.csv"), "a,b\n1,2\n");
  assert.match(extractDoc(root, { file: "t.csv" }).markdown, /\| a \| b \|/);
});

test("data: query, chart artifact, reconciliation mismatch fails closed", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "left.csv"), "id,val\na,1\nb,2\n");
  fs.writeFileSync(path.join(root, "right.csv"), "id,val\na,1\nb,9\n");
  fs.writeFileSync(path.join(root, "same.csv"), "id,val\nb,2\na,1\n");
  const left = loadTable(root, "left.csv");
  assert.equal(left.rowCount, 2);
  const chart = renderChart({ rows: left.rows, x: "id", y: "val", title: "vals", source: "left.csv" });
  assert.equal(chart.width, 640);
  assert.match(chart.svg, /source: left.csv/);
  const mismatch = reconcileTables(loadTable(root, "left.csv"), loadTable(root, "right.csv"), { key: "id" });
  assert.equal(mismatch.verdict, "FAILED");
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.changed.length, 1);
  assert.equal(mismatch.changed[0].key, "b");
  const match = reconcileTables(loadTable(root, "left.csv"), loadTable(root, "same.csv"), { key: "id" });
  assert.equal(match.verdict, "VERIFIED");
});

test("registry: docs/data/terminal implemented; remaining planned still refuse", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "n.csv"), "id,val\nx,4\n");
  const reg = createToolRegistry({ root });
  assert.equal(reg.get("docs.extract").status, "implemented");
  assert.equal(reg.get("data.reconcile").status, "implemented");
  assert.equal(reg.get("terminal.sandbox").status, "implemented");
  const q = await reg.invoke("data.query", { file: "n.csv" }, { granted: ["fs:read"] });
  assert.equal(q.outcome, "ok");
  assert.equal(q.result.rowCount, 1);
  const planned = reg.list({ status: "planned" })[0] || { id: "test.planned_probe", permissions: ["fs:read"] };
  if (!reg.get(planned.id)) reg.register({
    id: planned.id, category: "data", description: "Synthetic planned probe: must refuse honestly.",
    permissions: ["fs:read"], status: "planned", version: "1.0.0",
    input: { type: "object", properties: {} }, output: { type: "object" },
    costCredits: 0, latencyP50Ms: 1, latencyP95Ms: 1, reliability: 0.5, verification: "refusal only",
  });
  const env = await reg.invoke(planned.id, {}, { granted: planned.permissions });
  assert.equal(env.outcome, "error");
  assert.match(env.error, /planned/);
});
