/* Runs assets/wonder-auth.js in a vm with a fake browser to check the client
 * contract Star Rider depends on: one session request, cached bearer header,
 * refresh after clear, and graceful failure. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.resolve(here, "../../../assets/wonder-auth.js"), "utf8");

function sandbox({ fail = false } = {}) {
  const store = new Map();
  const calls = [];
  let counter = 0;
  const window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      if (fail) throw new Error("offline");
      counter += 1;
      return {
        ok: true,
        status: 201,
        json: async () => ({ token: `token-${counter}`, expiresAtMs: Date.now() + 300_000, sub: "u:1" }),
      };
    },
    console: { warn: () => {} },
  };
  window.window = window;
  const context = vm.createContext({ window, globalThis: window, Date, JSON, Promise, String, setTimeout });
  vm.runInContext(SOURCE, context);
  return { auth: window.WonderAuth, calls, store };
}

describe("WonderAuth browser client", () => {
  it("requests one session and reuses the cached bearer token", async () => {
    const { auth, calls } = sandbox();
    const headers = await auth.headers({ userId: "u:1", username: "Ann" });
    assert.equal(headers.Authorization, "Bearer token-1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/session");
    assert.equal(JSON.parse(calls[0].opts.body).userId, "u:1");

    const again = await auth.headers();
    assert.equal(again.Authorization, "Bearer token-1");
    assert.equal(calls.length, 1, "cached token is reused");
  });

  it("fetches a new token after clear and returns an empty header on failure", async () => {
    const { auth, calls } = sandbox();
    await auth.headers();
    auth.clear();
    await auth.headers();
    assert.equal(calls.length, 2);
    assert.equal(auth.peek().token, "token-2");

    const offline = sandbox({ fail: true });
    const empty = await offline.auth.headers();
    assert.equal(Object.keys(empty).length, 0);
  });
});
