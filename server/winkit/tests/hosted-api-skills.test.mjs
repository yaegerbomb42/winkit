import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"));
const api = createHostedApi({ home, fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen:7b", size: 1 }] }) }) });
const call = (method, pathname, body = {}, owner = "alice", query = "") => api.handle({ method, pathname, body, owner, query: new URLSearchParams(query), headers: {} });
const big = { text: "x".repeat(300 * 1024), title: "x".repeat(300 * 1024), slug: "x", skill: { slug: "a-b", name: "x".repeat(300*1024), description: "d", body: "b" }, action: "rotate", pad: "x".repeat(300*1024) };

test("skills happy+401+cross-owner+oversized", async () => {
  assert.equal((await call("GET","/api/skills",{},"")).status,401);
  const c=await call("POST","/api/skills",{workspaceId:"default",skill:{slug:"my-skill",name:"My",description:"d",body:"do it"}});
  assert.equal(c.status,200); assert.equal(c.body.custom.length,1);
  assert.equal((await call("GET","/api/skills",{},"bob")).body.custom.length,0);
  assert.equal((await call("POST","/api/skills",big)).status,413);
  assert.equal((await call("DELETE","/api/skills",{slug:"my-skill"})).body.removed,true);
});
