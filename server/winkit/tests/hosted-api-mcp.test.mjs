import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"));
const api = createHostedApi({ home, fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen:7b", size: 1 }] }) }) });
const call = (method, pathname, body = {}, owner = "alice", query = "") => api.handle({ method, pathname, body, owner, query: new URLSearchParams(query), headers: {} });
const big = { text: "x".repeat(300 * 1024), title: "x".repeat(300 * 1024), slug: "x", skill: { slug: "a-b", name: "x".repeat(300*1024), description: "d", body: "b" }, action: "rotate", pad: "x".repeat(300*1024) };

test("mcp config hosted local_only, no token, 401, oversized", async () => {
  assert.equal((await call("GET","/api/mcp/config",{},"")).status,401);
  const r=await call("GET","/api/mcp/config"); assert.equal(r.status,403); assert.equal(r.body.code,"local_only");
  assert.ok(!JSON.stringify(r.body).includes("token"));
  assert.equal((await call("POST","/api/mcp/config",big)).status,413);
});
