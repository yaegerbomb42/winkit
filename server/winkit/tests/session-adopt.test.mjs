import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { WinkitPersistenceClient } from "../src/lib/storage.ts";

test("a session begun before signing in is adopted by the server on the first save, once", async () => {
  const calls = [], known = new Set();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url), body = init.body ? JSON.parse(init.body) : null;
    calls.push((init.method || "GET") + " " + path);
    const reply = (status, b) => ({ ok: status < 300, status, json: async () => b });
    if (path === "/api/sessions" && init.method === "POST") { known.add(body.id); return reply(201, { session: body }); }
    const id = path.split("/")[3];
    return known.has(id) ? reply(200, { ok: true }) : reply(404, { error: "session not found" });
  };
  try {
    const c = new WinkitPersistenceClient();
    c.local = { getSession: async (id) => (id === "sess_1" ? { id, title: "Timer", workspaceId: "default", providerProfileId: null } : null), putSession: async () => {} };
    await c.updateSession("sess_1", { title: "Timer page" });
    assert.deepEqual(calls, ["PATCH /api/sessions/sess_1", "POST /api/sessions", "PATCH /api/sessions/sess_1"]);
    known.delete("sess_1"); calls.length = 0;
    const fresh = new WinkitPersistenceClient(); fresh.local = c.local;
    await Promise.all([fresh.updateSession("sess_1", { title: "a" }), fresh.updateSession("sess_1", { title: "b" })]);
    assert.deepEqual(calls.toSorted(), ["PATCH /api/sessions/sess_1", "PATCH /api/sessions/sess_1", "PATCH /api/sessions/sess_1", "PATCH /api/sessions/sess_1", "POST /api/sessions"], "two saves that fail together are both sent again after one creation");
    calls.length = 0;
    await c.updateSession("sess_other", { title: "x" });
    assert.deepEqual(calls, ["PATCH /api/sessions/sess_other"], "nothing is created for a session this browser does not hold");
  } finally { globalThis.fetch = realFetch; }
});
