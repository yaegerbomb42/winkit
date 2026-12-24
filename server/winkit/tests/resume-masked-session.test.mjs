import assert from "node:assert/strict";
import { redactRunEventForJournal } from "../daemon/provider-onboarding.mjs";
import { createClaudeCodeAdapter } from "../daemon/runs/claude-engine-adapters.mjs";

const uuid = "123e4567-e89b-12d3-a456-426614174000";
// Journal redaction must not mask Claude session_id into bullets.
const ev = redactRunEventForJournal({ type: "system", subtype: "init", session_id: uuid, apiKey: "sk-ant-secretsecret" });
assert.equal(ev.session_id, uuid);
assert.equal(ev.apiKey, "••••••••");
// Non-UUID session ids still masked.
assert.notEqual(redactRunEventForJournal({ session_id: "s3cr3t-value" }).session_id, "s3cr3t-value");
// Adapter never passes masked/invalid resume ids; valid ids pass.
const a = createClaudeCodeAdapter();
for (const bad of ["••••••••", "[redacted]", "has space", "", null, 42]) {
  assert.ok(!a.buildInvocation({ prompt: "hi", sessionId: bad, env: {} }).args.includes("--resume"), String(bad));
}
assert.deepEqual(a.buildInvocation({ prompt: "hi", sessionId: uuid, env: {} }).args.slice(-2), ["--resume", uuid]);
console.log("resume-masked-session ok");
