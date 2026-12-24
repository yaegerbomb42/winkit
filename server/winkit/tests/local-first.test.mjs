import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pickModelTier, ollamaClaudeEnv, ollamaVersionOk, containerPlan,
  classifyRisk, signApproval, verifyApproval, egressAllowed, mcpNegotiate,
  CheckpointStore } from "../daemon/runs/local-first.mjs";

test("model tiers + 64K + ollama env", () => {
  // Catalog-real, native tools, >=64K only (32K coder models excluded).
  assert.equal(pickModelTier({ ramGiB: 32, vramGiB: 24 }).model, "qwen3-coder:30b");
  assert.equal(pickModelTier({ ramGiB: 16 }).model, "qwen3:8b");
  assert.equal(pickModelTier({ ramGiB: 16, installed: ["qwen3:4b", "qwen3:8b"] }).installed, true);
  assert.equal(pickModelTier({ ramGiB: 16, installed: ["qwen3:4b"] }).model, "qwen3:4b", "installed beats download");
  assert.equal(pickModelTier({ ramGiB: 4 }).model, null);
  assert.ok(pickModelTier({ ramGiB: 4 }).warn);
  assert.equal(ollamaVersionOk("0.14.0"), true);
  assert.equal(ollamaVersionOk("0.13.9"), false);
  const env = ollamaClaudeEnv({ model: "qwen3:8b", version: "0.40.0" });
  assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:11434");
  assert.equal(env.OLLAMA_CONTEXT_LENGTH, "65536");
  assert.throws(() => ollamaClaudeEnv({ model: "x", version: "0.10.0" }));
});
test("container license traps", () => {
  assert.equal(containerPlan({ platform: "linux", available: ["podman"] }).runtime, "podman");
  assert.equal(containerPlan({ platform: "darwin", available: ["orbstack"] }).runtime, "native-sandbox");
  assert.ok(containerPlan({ platform: "win32", available: ["docker-desktop"] }).warnings.length);
});
test("HITL tiers + Ed25519 approval + egress + MCP", () => {
  assert.equal(classifyRisk({ kind: "read" }), "T0");
  assert.equal(classifyRisk({ kind: "write file" }), "T1");
  assert.equal(classifyRisk({ kind: "send email" }), "T2");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const tok = signApproval({ scope: "send:1", expiresAt: Date.now() + 60000 }, privateKey);
  assert.equal(verifyApproval(tok, publicKey, { scope: "send:1" }), true);
  assert.equal(verifyApproval(tok, publicKey, { scope: "send:2" }), false);
  assert.equal(egressAllowed("https://example.com", []), false);
  assert.equal(egressAllowed("https://api.example.com", ["example.com"]), true);
  assert.equal(egressAllowed("http://127.0.0.1/admin", ["127.0.0.1"]), false);
  assert.equal(mcpNegotiate(["2025-11-25", "2026-07-28"]), "2026-07-28");
});
test("SQLite WAL checkpoints idempotent resume", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-"));
  const s = new CheckpointStore(path.join(dir, "cp.db"));
  assert.equal(s.append("r1", "k1", { a: 1 }).seq, 1);
  assert.equal(s.append("r1", "k1", { a: 1 }).duplicate, true);
  s.append("r1", "k2", { b: 2 });
  assert.deepEqual(s.resume("r1", 1).map((r) => r.idem), ["k2"]);
  s.close();
});
