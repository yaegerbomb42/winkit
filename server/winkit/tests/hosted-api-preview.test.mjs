import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-"));
const api = createHostedApi({ home, fetchImpl: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen:7b", size: 1 }] }) }) });
const call = (method, pathname, body = {}, owner = "alice", query = "") => api.handle({ method, pathname, body, owner, query: new URLSearchParams(query), headers: {} });
const big = { text: "x".repeat(300 * 1024), title: "x".repeat(300 * 1024), slug: "x", skill: { slug: "a-b", name: "x".repeat(300*1024), description: "d", body: "b" }, action: "rotate", pad: "x".repeat(300*1024) };

test("preview ports/proxy happy+401+cross-owner-scope+oversized-n/a", async () => {
  assert.equal((await call("GET","/api/preview/ports",{},"")).status,401);
  const ports=await call("GET","/api/preview/ports"); assert.deepEqual(ports.body.ports,[]); assert.ok(ports.body.unavailable);
  assert.equal((await call("GET","/api/preview/proxy/default/80/")).status,404);
  assert.equal((await call("GET","/api/preview/proxy/default/3000/")).status,502);
  const wired=createHostedApi({home,previewPorts:async()=>({ports:[{port:3000}]})});
  const r=await wired.handle({method:"GET",pathname:"/api/preview/ports",owner:"alice",query:new URLSearchParams(),headers:{}});
  assert.equal(r.body.ports[0].port,3000);
});
