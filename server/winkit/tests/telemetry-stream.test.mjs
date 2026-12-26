import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { telemetryLine, sseFrame, parseSlash, executeSlash, validateGroqKey, SLASH_COMMANDS, checkpointLine } from "../daemon/core/telemetry-stream.mjs";

test("telemetry verb lines plain", () => {
  assert.equal(telemetryLine({event:"tool:exec",summary:"npm test"}).line, "tooling: npm test");
  assert.equal(telemetryLine({event:"checkpoint:created"}).verb, "checkpointing");
  assert.equal(telemetryLine({event:"run:error",message:"boom"}).line, "error: boom");
  assert.match(sseFrame("telemetry",{line:"thinking: x"},7), /^id: 7\nevent: telemetry\n/);
});
test("slash registry required commands + parse", () => {
  for (const n of ["compact","summarize","goal","autonomous","revert2checkpoint","start","stop"]) assert.ok(SLASH_COMMANDS[n], n);
  assert.deepEqual(parseSlash("/autonomous 2h").arg, "2h");
  assert.equal(parseSlash("/autonomous banana").ok, false);
  assert.equal(parseSlash("hello"), null);
  assert.equal(executeSlash("/stop").needsConfirm, true);
  assert.equal(executeSlash("/stop",{confirm:true,handlers:{stop:()=>({line:"done: stopped"})}}).line, "done: stopped");
  assert.match(executeSlash("/help").line, /\/compact/);
  assert.equal(executeSlash("/goal ship it").queued, true);
});
test("groq validation masked, no value returned", async () => {
  const fake = "gsk_" + "a".repeat(32);
  const ok = await validateGroqKey(fake, { fetchImpl: async (url, opts) => {
    assert.equal(url, "https://api.groq.com/openai/v1/models");
    assert.equal(opts.headers.authorization, `Bearer ${fake}`);
    return { ok:true, status:200, json: async()=>({data:[{id:"llama"}]}) };
  }});
  assert.equal(ok.ok, true); assert.equal(ok.modelCount, 1);
  assert.ok(!JSON.stringify(ok).includes(fake));
  assert.equal((await validateGroqKey("nope")).ok, false);
  const bad = await validateGroqKey(fake, { fetchImpl: async()=>({ok:false,status:401}) });
  assert.equal(bad.ok, false); assert.ok(!JSON.stringify(bad).includes(fake));
});
test("route wiring + flag surface", () => {
  const daemon = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  for (const r of ["/stream/telemetry","/stream/command","/stream/groq-validate"]) assert.ok(daemon.includes(`sub === "${r}"`), r);
  const page = fs.readFileSync(new URL("../../../stream/index.html", import.meta.url), "utf8");
  for (const s of ["mode","model","attach","/compact","thinking:"]) assert.ok(page.toLowerCase().includes(s), s);
  const vps = fs.readFileSync(new URL("../../../ops/scripts/vps.mjs", import.meta.url), "utf8");
  assert.match(vps, /"stream"/);
});
import { createTrialLedger, TRIAL } from "../daemon/core/telemetry-stream.mjs";
test("trial 10 commands budget/rate/exhaust", () => {
  let t=0; const led=createTrialLedger({now:()=>t});
  assert.equal(led.claim("u1","hi").remaining,9);
  assert.equal(led.claim("u1","hi").ok,false); // rate
  for(let i=0;i<9;i++){t+=6000;assert.equal(led.claim("u1","hi").ok,true);}
  t+=6000; const done=led.claim("u1","hi"); assert.equal(done.exhausted,true); assert.match(done.error,/paste your keys/);
  assert.equal(TRIAL.commands,10); assert.equal(led.status("u2").remaining,10);
});

test("checkpoint telemetry line names files, +ins/-del, short sha, gitignored", () => {
  const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4";
  const t = telemetryLine({ event:"checkpoint", turnId:"t1", preSha:"0".repeat(40), postSha:sha,
    filesChanged:3, insertions:42, deletions:7, gitignored:[".env.local","dist/x"], gitignoredTruncated:true });
  assert.equal(t.verb, "checkpointing");
  assert.match(t.line, /3 files changed/);
  assert.match(t.line, /\+42\/-7/);
  assert.match(t.line, /a1b2c3d/);
  assert.ok(!t.line.includes(sha), "full sha never leaks into the line");
  assert.match(t.line, /2 gitignored files not included/);
  assert.match(t.line, /truncated/);
  const one = telemetryLine({ event:"checkpoint", postSha:sha, filesChanged:1, insertions:0, deletions:0 });
  assert.match(one.line, /1 file changed \+0\/-0/);
  assert.doesNotMatch(one.line, /gitignored/);
});
test("checkpoint telemetry degrades honestly, never invents counts", () => {
  const bare = telemetryLine({ event:"checkpoint" });
  assert.equal(bare.verb, "checkpointing");
  assert.doesNotMatch(bare.line, /\d+ files? changed|\+\d+\/-\d+/, "no invented counts");
  assert.match(bare.line, /not reported|checkpoint/);
  const partial = telemetryLine({ event:"checkpoint", filesChanged:2 });
  assert.match(partial.line, /2 files changed/);
  assert.doesNotMatch(partial.line, /\+\d+\/-\d+/, "missing ins/del not invented");
  const err = telemetryLine({ event:"checkpoint-error", message:"git failed" });
  assert.equal(err.line, "error: git failed");
});
test("checkpointLine reply: saved / no-changes / gitignored / missing sha", () => {
  const sha = "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5";
  const saved = checkpointLine({ sha, created:true, gitignored:["a","b","c"], gitignoredTruncated:false });
  assert.match(saved, /checkpoint saved b2c3d4e/);
  assert.match(saved, /3 gitignored files not included/);
  assert.match(saved, /revert in workspace with \/revert2checkpoint b2c3d4e/);
  assert.ok(!saved.includes(sha), "short sha only");
  const same = checkpointLine({ sha, created:false, gitignored:[], gitignoredTruncated:false });
  assert.match(same, /no changes since last checkpoint b2c3d4e/);
  assert.doesNotMatch(same, /gitignored/);
  const trunc = checkpointLine({ sha, created:true, gitignored:["a"], gitignoredTruncated:true });
  assert.match(trunc, /1 gitignored file not included/);
  assert.match(trunc, /truncated/);
  assert.match(checkpointLine({}), /error: checkpoint failed/);
  assert.match(checkpointLine(null), /error: checkpoint failed/);
});
test("executeSlash awaits async handlers, rejection is an error line, sync unchanged", async () => {
  const ok = await executeSlash("/checkpoint", { handlers:{ checkpoint: async () => ({ line:"checkpointing: checkpoint saved abc1234" }) } });
  assert.equal(ok.ok, true); assert.match(ok.line, /saved abc1234/);
  const bad = await executeSlash("/checkpoint", { handlers:{ checkpoint: async () => { throw new Error("git exploded"); } } });
  assert.equal(bad.ok, false); assert.match(bad.line, /^error: .*git exploded/);
  const syncBad = await executeSlash("/checkpoint", { handlers:{ checkpoint: () => { throw new Error("sync boom"); } } });
  assert.equal(syncBad.ok, false); assert.match(syncBad.line, /sync boom/);
  assert.equal(executeSlash("/stop",{confirm:true,handlers:{stop:()=>({line:"done: stopped"})}}).line, "done: stopped");
  assert.equal(executeSlash("/revert2checkpoint abc",{confirm:true}).queued, true, "revert stays unwired/queued, never faked");
});
test("daemon wires /checkpoint to shadow snapshot; revert is confirm-gated and limited to path checkpoints", () => {
  const daemon = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  assert.match(daemon, /await executeSlash\(/, "command route awaits async handlers");
  assert.match(daemon, /checkpoint:\s*async/, "checkpoint handler wired");
  assert.match(daemon, /checkpoints\.snapshot\(/, "handler snapshots caller workspace shadow engine");
  assert.match(daemon, /checkpointLine\(/, "reply uses shared formatter");
  // Restore is destructive: the handler only touches this run's own shadow refs,
  // refuses while a run is live, and executeSlash still demands confirm first.
  const revert = daemon.slice(daemon.indexOf("revert2checkpoint: async"), daemon.indexOf("contexts: () =>", daemon.indexOf("revert2checkpoint: async")));
  assert.match(revert, /loopShadows\.get\(runId\)/);
  assert.match(revert, /stop the run before reverting/);
  assert.equal(executeSlash("/revert2checkpoint", {}).needsConfirm, true);
  assert.ok(!/git[^\n]*\bclean\b/.test(revert));
});

test("loop-breaker telemetry: tripped/blocked name tool, count, short fingerprint, next step", () => {
  const fp = "0123456789abcdef0123456789abcdef01234567";
  const tripped = telemetryLine({ type:"tool.loop_breaker_tripped", toolId:"shell.exec", runId:"r1", fingerprint:fp, count:3 });
  assert.equal(tripped.verb, "error");
  assert.match(tripped.line, /loop breaker tripped/);
  assert.match(tripped.line, /shell\.exec failed 3× identically/);
  assert.match(tripped.line, /fingerprint 01234567/);
  assert.ok(!tripped.line.includes(fp), "full fingerprint never leaks into the line");
  assert.match(tripped.line, /next identical retry will be blocked/);
  const blocked = telemetryLine({ type:"tool.loop_breaker", toolId:"shell.exec", fingerprint:fp, count:3, requiresApproval:true });
  assert.equal(blocked.verb, "error");
  assert.match(blocked.line, /identical call blocked/);
  assert.match(blocked.line, /already failed 3× with the same error/);
  assert.match(blocked.line, /change the input or approve one retry in workspace/);
  const noApproval = telemetryLine({ event:"tool.loop_breaker", toolId:"fs.write", fingerprint:fp, count:4, requiresApproval:false });
  assert.match(noApproval.line, /change the input before retrying/);
  assert.doesNotMatch(noApproval.line, /approve one retry/);
});
test("loop-breaker telemetry degrades honestly, never invents tool/count/fingerprint", () => {
  const bare = telemetryLine({ type:"tool.loop_breaker_tripped" });
  assert.equal(bare.verb, "error");
  assert.match(bare.line, /loop breaker tripped/);
  assert.match(bare.line, /details not reported/);
  assert.doesNotMatch(bare.line, /failed \d+×|fingerprint [0-9a-f]{8}/, "no invented count/fingerprint");
  const badFp = telemetryLine({ type:"tool.loop_breaker", toolId:"shell.exec", count:3, fingerprint:"not-hex!!", requiresApproval:true });
  assert.match(badFp.line, /shell\.exec/);
  assert.doesNotMatch(badFp.line, /fingerprint/, "malformed fingerprint omitted, not echoed");
  const badCount = telemetryLine({ type:"tool.loop_breaker_tripped", toolId:"shell.exec", count:0, fingerprint:"0123456789abcdef" });
  assert.doesNotMatch(badCount.line, /failed 0×/, "zero count never claimed as failures");
});
