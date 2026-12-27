import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"));
const api = createHostedApi({ home, fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen:7b", size: 1 }] }) }) });
const call = (method, pathname, body = {}, owner = "alice", query = "") => api.handle({ method, pathname, body, owner, query: new URLSearchParams(query), headers: {} });
const big = { text: "x".repeat(300 * 1024), title: "x".repeat(300 * 1024), slug: "x", skill: { slug: "a-b", name: "x".repeat(300*1024), description: "d", body: "b" }, action: "rotate", pad: "x".repeat(300*1024) };

test("sessions happy+401+cross-owner+oversized", async () => {
  assert.equal((await call("GET","/api/sessions",{},"")).status,401);
  const c=await call("POST","/api/sessions",{id:"s1",title:"Hi"}); assert.equal(c.status,201); assert.equal(c.body.session.title,"Hi");
  assert.equal((await call("GET","/api/sessions")).body.sessions.length,1);
  assert.equal((await call("GET","/api/sessions/s1",{},"bob")).status,404);
  assert.equal((await call("PATCH","/api/sessions/s1",big)).status,413);
  const ev=await call("POST","/api/sessions/s1/events",{runId:"r1",events:[{seq:0,kind:"text",text:"hi"}],checkpoints:[{id:"cp1",preSha:"aaa",postSha:"bbb"}]});
  assert.equal(ev.body.added,1);
  assert.equal((await call("DELETE","/api/sessions/s1")).body.deleted,true);
});
