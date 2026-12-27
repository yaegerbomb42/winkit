import test from "node:test";
import assert from "node:assert/strict";
import { cuaAvailability, selectCua, createCuaStore, CUA_DRIVERS } from "../server/winkit/daemon/computer/cua-registry.mjs";
import { RilParser, dispatch, scalePoint } from "../server/winkit/daemon/computer/flashcua-ril.mjs";
import fs from "node:fs";

const none = { platform: "linux", which: () => null };

test("all named drivers present with license/os", () => {
  assert.deepEqual(CUA_DRIVERS.map((d) => d.id),
    ["winkit-desk", "mini-skydive", "flashcua", "freefall", "opensky", "agent-s", "deskdive", "autocua", "claude-cu"]);
  for (const d of CUA_DRIVERS) { assert.ok(d.license); assert.ok(d.os.length); assert.ok(d.note); }
});

test("honest states on linux server, nothing installed, no key", () => {
  const by = Object.fromEntries(cuaAvailability(none).map((d) => [d.id, d]));
  assert.equal(by["mini-skydive"].state, "ready");
  assert.equal(by["winkit-desk"].state, "ready");
  assert.equal(by.flashcua.selectable, false, "a parser with no desktop behind it is not a driver");
  assert.equal(by.freefall.state, "platform-only");
  assert.equal(by.opensky.state, "platform-only");
  assert.equal(by["agent-s"].state, "needs-install");
  assert.equal(by.deskdive.state, "needs-install");
  assert.equal(by.autocua.state, "needs-install");
  assert.equal(by["claude-cu"].state, "needs-key");
});

test("install/key/byoc detection flips only the right driver", () => {
  const env = { platform: "linux", which: (b) => (b === "deskdive" || b === "freefall" ? "/x/" + b : null),
    hasAnthropicKey: true, byocPlatform: "darwin" };
  const by = Object.fromEntries(cuaAvailability(env).map((d) => [d.id, d]));
  assert.equal(by.deskdive.state, "ready");
  assert.equal(by.freefall.state, "ready");
  assert.equal(by.opensky.state, "needs-install");
  assert.equal(by["claude-cu"].state, "ready");
  assert.equal(by["agent-s"].state, "needs-install");
});

test("toggle refuses unselectable/unknown, accepts ready, store per workspace", () => {
  assert.equal(selectCua("mini-skydive", none).ok, true);
  assert.equal(selectCua("flashcua", none).ok, false);
  const bad = selectCua("freefall", none);
  assert.equal(bad.ok, false); assert.match(bad.error, /BYOC/);
  assert.equal(selectCua("nope", none).ok, false);
  const store = createCuaStore();
  assert.equal(store.get("a"), "winkit-desk");
  store.set("a", "mini-skydive");
  assert.equal(store.get("a"), "mini-skydive");
  assert.equal(store.get("b"), "winkit-desk");
});

test("flashcua RIL parses, scales, driver failure is uncertain no retry", async () => {
  const p = new RilParser();
  const acts = p.feed('«click!500,500>type!"hi">key!return»');
  assert.deepEqual(acts.map((a) => a.type), ["click", "type", "key"]);
  assert.deepEqual(scalePoint(999, 0, { width: 1000, height: 800 }), { x: 999, y: 0 });
  let calls = 0;
  const r = await dispatch(acts, { display: { width: 100, height: 100 },
    driver: { click: async () => { calls++; throw new Error("boom"); }, type: async () => {}, key: async () => {} } });
  assert.equal(r.status, "uncertain"); assert.equal(calls, 1);
});

test("stream UI + daemon route wired, disabled reasons shown", () => {
  const html = fs.readFileSync(new URL("../stream/index.html", import.meta.url), "utf8");
  assert.match(html, /id="cuaBtn"/);
  assert.match(html, /\/winkit\/stream\/cua/);
  assert.match(html, /b\.disabled=!d\.selectable/);
  const daemon = fs.readFileSync(new URL("../server/winkit/public/winkit.mjs", import.meta.url), "utf8");
  assert.match(daemon, /sub === "\/stream\/cua"/);
  assert.match(daemon, /selectCua/);
});
