import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"));
const api = createHostedApi({ home, fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen:7b", size: 1 }] }) }) });
const call = (method, pathname, body = {}, owner = "alice", query = "") => api.handle({ method, pathname, body, owner, query: new URLSearchParams(query), headers: {} });
const big = { text: "x".repeat(300 * 1024), title: "x".repeat(300 * 1024), slug: "x", skill: { slug: "a-b", name: "x".repeat(300*1024), description: "d", body: "b" }, action: "rotate", pad: "x".repeat(300*1024) };

test("checkpoints happy+401+cross-owner+oversized", async () => {
  assert.equal((await call("GET","/api/checkpoints",{},"","sessionId=s1")).status,401);
  await call("POST","/api/sessions",{id:"s1"});
  await call("POST","/api/sessions/s1/events",{runId:"r1",events:[],checkpoints:[{id:"cp1",preSha:"aaa",postSha:"bbb",filesChanged:2}]});
  const list=await call("GET","/api/checkpoints",{},"alice","sessionId=s1"); assert.equal(list.body.checkpoints.length,1);
  assert.equal((await call("GET","/api/checkpoints/cp1",{},"bob","sessionId=s1")).status,404);
  assert.equal((await call("GET","/api/checkpoints/cp1/diff",{},"alice","sessionId=s1")).body.range.to,"bbb");
  assert.equal((await call("POST","/api/checkpoints/cp1/rollback",{sessionId:"s1",confirm:true,pad:big.pad})).status,413);
  assert.equal((await call("POST","/api/checkpoints/cp1/rollback",{sessionId:"s1",confirm:true})).body.targetSha,"aaa");
});
