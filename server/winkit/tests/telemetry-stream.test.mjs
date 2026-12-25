import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { telemetryLine, sseFrame, parseSlash, executeSlash, validateGroqKey, SLASH_COMMANDS } from "../daemon/core/telemetry-stream.mjs";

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
