import { test } from "node:test";
import assert from "node:assert/strict";
import { createMatch, stepMatch } from "../src/engine.js";
import { createRng } from "../src/rng.js";
import { botInput, chooseTargetGem, createBrain, profileFor } from "../src/ai.js";

function matchWith(seed = "ai-test") {
  const s = createMatch({
    seed,
    players: [
      { id: "p1", name: "You" },
      { id: "p2", name: "BYTE", isBot: true },
    ],
  });
  s.phase = "playing";
  return s;
}
const byId = (s, id) => s.players.find((p) => p.id === id);

test("chooseTargetGem picks the nearest gem", () => {
  const s = matchWith();
  const bot = byId(s, "p2");
  bot.x = 300; bot.y = 300;
  s.gems = [
    { id: "far", x: 850, y: 300, value: 1, golden: false, bornTick: 0 },
    { id: "near", x: 360, y: 310, value: 1, golden: false, bornTick: 0 },
  ];
  s.hazards = [];
  s.ringR = 640;
  assert.equal(chooseTargetGem(s, "p2", "normal").id, "near");
});

test("chooseTargetGem values a golden gem over a slightly nearer normal", () => {
  const s = matchWith();
  const bot = byId(s, "p2");
  bot.x = 300; bot.y = 300;
  s.gems = [
    { id: "norm", x: 360, y: 300, value: 1, golden: false, bornTick: 0 },
    { id: "gold", x: 420, y: 300, value: 3, golden: true, bornTick: 0 },
  ];
  s.hazards = [];
  s.ringR = 640;
  // Hard bots discount golden distance heavily (130px per extra point).
  assert.equal(chooseTargetGem(s, "p2", "hard").id, "gold");
});

test("chooseTargetGem avoids gems sitting in the ring burn zone", () => {
  const s = matchWith();
  const bot = byId(s, "p2");
  bot.x = 480; bot.y = 320;
  s.tick = 3000;
  s.ringR = 220;
  s.gems = [
    { id: "edge", x: 100, y: 320, value: 1, golden: false, bornTick: 0 },
    { id: "core", x: 560, y: 320, value: 1, golden: false, bornTick: 0 },
  ];
  s.hazards = [];
  assert.equal(chooseTargetGem(s, "p2", "hard").id, "core");
});

test("bot steers toward its target gem", () => {
  const s = matchWith();
  const bot = byId(s, "p2");
  bot.x = 200; bot.y = 320; bot.dashCd = 999;
  s.hazards = [];
  s.ringR = 640;
  s.gems = [{ id: "g1", x: 700, y: 320, value: 1, golden: false, bornTick: 0 }];
  const input = botInput(s, "p2", "normal", createRng("steer"), createBrain("normal"));
  assert.ok(input.mx > 0.5, `mx=${input.mx}`);
  assert.ok(Math.abs(input.my) < 0.4, `my=${input.my}`);
  assert.equal(input.dash, false, "no dash while on cooldown");
});

test("bot avoids a hazard sitting between it and the gem", () => {
  const clean = matchWith("avoid-clean");
  const dirty = matchWith("avoid-dirty");
  for (const s of [clean, dirty]) {
    const bot = byId(s, "p2");
    bot.x = 300; bot.y = 320; bot.dashCd = 999;
    s.ringR = 640;
    s.gems = [{ id: "g1", x: 700, y: 320, value: 1, golden: false, bornTick: 0 }];
    s.hazards = [];
  }
  byId(dirty, "p2").x = 300; byId(dirty, "p2").y = 320;
  dirty.hazards = [{ id: "h1", x: 390, y: 320, vx: 0, vy: 0, r: 15, angle: 0 }];
  byId(clean, "p2").x = 300; byId(clean, "p2").y = 320;

  // Hard bot with a hazard ahead must veer off-axis.
  const brain = createBrain("hard");
  const withHaz = botInput(dirty, "p2", "hard", createRng("haz"), brain);
  assert.ok(Math.abs(withHaz.my) > 0.25, `veers: my=${withHaz.my} mx=${withHaz.mx}`);
});

test("bot dashes at a gem in the sweet spot when ready", () => {
  const s = matchWith();
  const bot = byId(s, "p2");
  bot.x = 300; bot.y = 320; bot.dashCd = 0; bot.stunTicks = 0;
  s.hazards = [];
  s.ringR = 640;
  s.gems = [{ id: "g1", x: 455, y: 320, value: 1, golden: false, bornTick: 0 }]; // 155px ahead
  const input = botInput(s, "p2", "hard", createRng("dash-ai"), createBrain("hard"));
  assert.equal(input.dash, true);
});

test("bot inputs are deterministic for a given seed and state", () => {
  const run = () => {
    const s = matchWith("deterministic-bots");
    const rng = createRng("bot-seed");
    const brain = createBrain("normal");
    const seq = [];
    for (let i = 0; i < 120; i++) {
      const input = botInput(s, "p2", "normal", rng, brain);
      seq.push([Math.round(input.mx * 1000) / 1000, Math.round(input.my * 1000) / 1000, input.dash]);
      stepMatch(s, { p2: input, p1: { mx: 0.3, my: 0.2 } });
    }
    const bot = byId(s, "p2");
    return { seq, x: Math.round(bot.x * 10) / 10, y: Math.round(bot.y * 10) / 10, score: bot.score };
  };
  assert.deepEqual(run(), run());
});

test("hard bots out-collect easy bots over a full round (same seed)", () => {
  const collect = (difficulty) => {
    const s = matchWith("balance-check");
    const rng = createRng("balance-rng");
    const brain = createBrain(difficulty);
    // Park the human far away, give the bot a level playing field.
    const human = byId(s, "p1");
    human.x = 480; human.y = 320;
    for (let i = 0; i < 60 * 30; i++) {
      const input = botInput(s, "p2", difficulty, rng, brain);
      stepMatch(s, { p2: input, p1: { mx: 0, my: 0 } });
      human.x = 480; human.y = 320; human.vx = 0; human.vy = 0; // pin the dummy
    }
    return byId(s, "p2").matchScore;
  };
  const easy = collect("easy");
  const hard = collect("hard");
  assert.ok(hard >= easy, `hard (${hard}) should collect at least easy (${easy})`);
  assert.ok(easy + hard > 0, "bots actually collected gems");
});

test("profiles differ sensibly", () => {
  assert.ok(profileFor("easy").reactTicks > profileFor("hard").reactTicks);
  assert.ok(profileFor("easy").aimNoise > profileFor("hard").aimNoise);
  assert.ok(profileFor("easy").speedScale < profileFor("hard").speedScale);
  assert.equal(profileFor("bogus"), profileFor("normal"));
});
