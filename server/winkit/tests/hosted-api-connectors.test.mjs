import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"));
const api = createHostedApi({ home, fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen:7b", size: 1 }] }) }) });
const call = (method, pathname, body = {}, owner = "alice", query = "") => api.handle({ method, pathname, body, owner, query: new URLSearchParams(query), headers: {} });
const big = { text: "x".repeat(300 * 1024), title: "x".repeat(300 * 1024), slug: "x", skill: { slug: "a-b", name: "x".repeat(300*1024), description: "d", body: "b" }, action: "rotate", pad: "x".repeat(300*1024) };

test("connectors ollama+slack happy+401+cross-owner+oversized", async () => {
  assert.equal((await call("GET","/api/connectors/ollama",{},"")).status,401);
  const d=await call("GET","/api/connectors/ollama"); assert.equal(d.body.online,true); assert.equal(d.body.models[0].id,"qwen:7b");
  assert.equal((await call("GET","/api/connectors/ollama",{},"alice","host=http://169.254.169.254")).status,400);
  const p=await call("POST","/api/connectors/ollama",{}); assert.deepEqual(p.body.registered,["qwen:7b"]);
  assert.equal((await call("DELETE","/api/connectors/ollama",{},"bob")).body.removed,0);
  assert.equal((await call("POST","/api/connectors/ollama",big)).status,413);
  assert.equal((await call("GET","/api/connectors/slack")).body.configured,false);
  assert.equal((await call("POST","/api/connectors/slack",{})).status,503);
});
