#!/usr/bin/env node
// Proof-run token overhead benchmark (offline, no keys).
//
// A real cloud proof run ("Reply exactly: winkit cloud proof ok") measured
// 19,381 input tokens before token preflight, then 3,158 / 3,233 after
// system+tools were stripped — the harness-injected <system-reminder>
// context block was still riding verbatim in messages. This bench rebuilds
// that harness-shaped first turn, runs the gateway preflight, and asserts
// the proof ask goes out under the 1,000-token target in both block orders.
//
// Run: node evals/proof-token-bench.mjs   (exit 1 if any case misses target)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.WINKIT_HOME ||= fs.mkdtempSync(path.join(os.tmpdir(), "winkit-proof-bench-"));
const { tokenPreflightCompact } = await import("../server/winkit/public/winkit.mjs");

const TARGET = 1_000;
const reminder = "<system-reminder>\n" + "workspace context line\n".repeat(560) + "</system-reminder>";
const ask = "Reply exactly: winkit cloud proof ok";
const harness = (blocks) => ({
  model: "openai.gpt-oss-120b",
  system: "s".repeat(40_000),
  messages: [{ role: "user", content: blocks.map((text) => ({ type: "text", text })) }],
  tools: [{ name: "Bash", description: "t".repeat(20_000), inputSchema: { type: "object" } }],
  toolChoice: { name: "Bash" },
  thinking: { enabled: true, budgetTokens: 4096 },
  stream: false,
  maxTokens: 100,
});

let failed = false;
for (const [name, blocks] of [
  ["reminder-before-ask", [reminder, ask]],
  ["reminder-after-ask", [ask, reminder]],
  ["ask-only", [ask]],
]) {
  const out = tokenPreflightCompact(harness(blocks), { budget: 128_000 });
  const ok = out.preflight.mode === "proof-minimal" && out.after < TARGET;
  failed ||= !ok;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}: ~${out.before} -> ~${out.after} est. input tokens ` +
    `(target <${TARGET}, mode=${out.preflight.mode})`,
  );
}
console.log("Real-provider rerun still required to replace the 3,158/3,233 measurement; no keys used here.");
process.exit(failed ? 1 : 0);
