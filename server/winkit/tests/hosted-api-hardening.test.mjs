import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { createHostedApi } from "../daemon/hosted-api/index.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hosted-hard-"));
const api = createHostedApi({ home });
const call = (method, pathname, body = {}, owner = "alice") => api.handle({ method, pathname, body, owner, headers: {} });
const skill = (slug) => ({ slug, name: "n", description: "d", body: "b" });

test("request names never reach the global Object", async () => {
  const keys = Object.keys;
  for (const slug of ["keys", "assign", "entries"]) {
    const r = await call("POST", "/api/skills", { workspaceId: "constructor", skill: skill(slug) });
    assert.equal(r.status, 200);
  }
  assert.equal(Object.keys, keys);
  assert.equal((await call("DELETE", "/api/skills", { workspaceId: "constructor", slug: "keys" })).body.removed, true);
  assert.equal(Object.keys, keys);
  for (const p of ["/api/sessions/constructor", "/api/memory/__proto__", "/api/timeline/constructor"])
    assert.equal((await call(p.includes("memory") ? "DELETE" : "GET", p)).status, 404, p);
});

test("deleting a skill that is not there reports so", async () => {
  assert.equal((await call("DELETE", "/api/skills", { slug: "nope" })).body.removed, false);
});

test("a damaged store is an error and is not overwritten", async () => {
  await call("POST", "/api/sessions", { id: "s1", title: "keep" }, "bob");
  const dir = path.join(home, "hosted-api");
  const file = fs.readdirSync(dir).map((f) => path.join(dir, f)).find((f) => fs.readFileSync(f, "utf8").includes("keep"));
  fs.writeFileSync(file, "{ damaged");
  await assert.rejects(call("POST", "/api/sessions", { id: "s2" }, "bob"));
  assert.equal(fs.readFileSync(file, "utf8"), "{ damaged");
});

test("a malformed escape in a path is a 404, not a crash", async () => {
  assert.equal((await call("GET", "/api/sessions/%E0%A4%A")).status, 404);
});
