/* Delivery receipt: signature final report, honest states, redacted export. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../assets/delivery-receipt.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const sandbox = {};
vm.runInNewContext(src, sandbox);
const R = sandbox.WinkitReceipt;
assert.ok(R && R.buildReceipt && R.renderReceiptHtml && R.receiptMarkdown, "receipt API");

const verified = R.buildReceipt({
  id: "run-1", task: "Compare runtimes, key sk-secretsecretsecretsecret", status: "done",
  verification: "verified", verificationDetail: { checks: [{ name: "sources cited", ok: true, evidence: "3 links" }] },
  engine: "browser", providerId: "groq", model: "openai/gpt-oss-120b",
  elapsedMs: 125000, startedAt: 1700000000000,
  tokens: { prompt: 900, completion: 300, total: 1200, calls: 4 }, costUsd: 0,
  output: "Brief done. Sources: https://example.com/a and https://example.org/b",
  checkpoint: { v: 1, step: 7, providerId: "groq", model: "openai/gpt-oss-120b", notes: ["n"] },
  journal: [
    { atMs: 0, kind: "step", text: "planned" },
    { atMs: 1000, kind: "file", text: "Wrote brief.md" },
    { atMs: 2000, kind: "verification", text: "checks passed" },
    { atMs: 3000, kind: "checkpoint", text: "checkpoint saved" },
  ],
}, { replayUrl: "https://winkit.live/#replay=abc" });
assert.equal(verified.finalState, "Verified");
assert.equal(verified.tokens.total, 1200);
assert.equal(verified.checkpoints.step, 7);
assert.ok(verified.sources.length >= 2, "sources extracted");
assert.ok(verified.deliverables.some((d) => /brief\.md/.test(d)), "deliverable file listed");
assert.ok(verified.checks.length >= 1, "checks listed");
assert.equal(verified.replayUrl, "https://winkit.live/#replay=abc");
const md = R.receiptMarkdown(verified);
assert.ok(!md.includes("sk-secretsecretsecretsecret"), "export redacts secrets");
assert.ok(/Verified/.test(md) && /1200/.test(md), "markdown carries state+tokens");

const uncertain = R.buildReceipt({
  id: "run-2", task: "Send the email", status: "uncertain", verification: "unverified",
  engine: "browser", model: "", elapsedMs: 0, output: "", journal: [
    { atMs: 0, kind: "error", text: "connection lost after send" },
  ],
});
assert.equal(uncertain.finalState, "UNCERTAIN");
assert.ok(uncertain.uncertainItems.length >= 2, "uncertain items explicit");
assert.equal(uncertain.costUsd, null, "missing cost is null, never $0");
assert.ok(/do not repeat/i.test(uncertain.nextAction), "next safe action warns");
const html = R.renderReceiptHtml(uncertain);
assert.ok(/UNCERTAIN/.test(html) && !/receipt-verified/.test(html), "no green treatment for uncertain");
assert.ok(/not recorded|unknown/i.test(html), "missing data named honestly");

const failed = R.buildReceipt({ task: "x", status: "failed", verification: "unverified", journal: [] });
assert.equal(failed.finalState, "Failed");
const stopped = R.buildReceipt({ task: "x", status: "stopped", verification: "unverified", journal: [] });
assert.equal(stopped.finalState, "Stopped");
const unverified = R.buildReceipt({ task: "x", status: "done", verification: "unverified", output: "hi", journal: [] });
assert.equal(unverified.finalState, "Unverified");

/* Wiring: output view renders receipt + copy/download, script loaded, sw bumped. */
for (const marker of ['id="delivery-receipt"', 'id="output-receipt-copy"', 'id="output-receipt-download"',
  "assets/delivery-receipt.js", "WinkitReceipt"])
  assert.ok(page.includes(marker), marker);
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
assert.ok(sw.includes("delivery-receipt"), "service worker version bumped");
console.log("delivery-receipt ok");
