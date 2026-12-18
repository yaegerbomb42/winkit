import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createParticles,
  burst,
  ringBurst,
  updateParticles,
  fitScale,
  cameraTarget,
  stepCamera,
  shade,
} from "../src/render.js";
import { createMatch } from "../src/engine.js";
import { Sfx } from "../src/audio.js";

test("particles burst, decay, and die", () => {
  const ps = createParticles();
  burst(ps, 100, 100, "#38e1ff", 12, 180, 20);
  assert.equal(ps.length, 12);
  updateParticles(ps);
  assert.equal(ps.length, 12);
  for (let i = 0; i < 25; i++) updateParticles(ps);
  assert.equal(ps.length, 0);

  ringBurst(ps, 50, 50, "#ffd166", 8);
  assert.equal(ps.length, 8);
  assert.ok(ps.every((p) => p.life === 20 && p.maxLife === 20));
});

test("camera fit + target + easing are sane", () => {
  assert.equal(fitScale(960, 640), 1);
  assert.ok(Math.abs(fitScale(480, 640) - 0.5) < 1e-9);
  assert.ok(fitScale(1920, 1080) > 1);

  const s = createMatch({ seed: "cam", players: [{ id: "p1", name: "A" }, { id: "p2", name: "B" }] });
  const cam = { x: 480, y: 320 };
  const p1 = s.players[0];
  p1.x = 900; p1.y = 320;
  const target = cameraTarget(s, "p1");
  assert.ok(target.x > 480, "camera biases toward the local player");
  const before = cam.x;
  stepCamera(cam, target, 0.1);
  assert.ok(cam.x > before && cam.x <= target.x);
  // No local player => arena centre.
  assert.deepEqual(cameraTarget(s, "ghost"), { x: 480, y: 320 });
});

test("shade darkens/lightens hex colours and passes junk through", () => {
  assert.equal(shade("#ffffff", 0.5), "rgb(128,128,128)");
  assert.equal(shade("#000000", 2), "rgb(0,0,0)");
  assert.equal(shade("not-a-colour", 0.5), "not-a-colour");
});

test("Sfx persists mute, and no-ops safely without an AudioContext", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };
  const sfx = new Sfx(storage);
  assert.equal(sfx.muted, false);
  assert.equal(sfx.ensure(), null, "no window in Node => null ctx, no throw");
  sfx.dash(); sfx.pickup(true); sfx.hit(); sfx.win(); // must not throw headless
  assert.equal(sfx.toggle(), true);
  assert.equal(store.get("pixel-duel-muted"), "1");

  const sfx2 = new Sfx(storage);
  assert.equal(sfx2.muted, true, "mute restored from storage");
  sfx2.setMuted(false);
  assert.equal(sfx2.muted, false);
});
