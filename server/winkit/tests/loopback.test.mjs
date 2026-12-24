import test from "node:test";
import assert from "node:assert/strict";

// Loopback surface: where work runs (this machine via loopback daemon vs
// hosted vs paired remote machine), pairing state, daemon host, and the
// last MEASURED daemon-check round-trip — derived only from real route /
// link / settings / daemon-state inputs. No fake probe, no invented
// latency, own machine never called a VM.
const m = await import("../src/lib/loopback.ts");

const base = {
  route: "local",
  link: "online",
  daemonUrl: "http://127.0.0.1:7777",
  hostedPage: false,
  paired: true,
  state: { version: "0.3.0", host: { platform: "darwin", cores: 10 } },
  lastRttMs: 4.2,
};

test("local loopback online: this machine, host + measured rtt rows", () => {
  const v = m.buildLoopbackView(base);
  assert.equal(v.where, "this-machine");
  assert.match(v.chipLabel, /This machine/);
  assert.equal(v.tone, "on");
  const text = v.rows.map((r) => `${r.label}: ${r.value}`).join("\n");
  assert.match(text, /127\.0\.0\.1:7777/);
  assert.match(text, /loopback/i);
  assert.match(text, /Mac · 10 cores/);
  assert.match(text, /0\.3\.0/);
  assert.match(text, /4 ms/);
  assert.match(text, /measured/i);
  assert.ok(!/\bVM\b/.test(JSON.stringify(v)), "own machine never a VM");
});

test("no recorded rtt: latency said unmeasured, never invented", () => {
  for (const lastRttMs of [undefined, null, 0, -1, Number.NaN]) {
    const v = m.buildLoopbackView({ ...base, lastRttMs });
    const text = v.rows.map((r) => r.value).join(" ");
    assert.match(text, /not measured yet/i);
    assert.ok(!/\d+\s*ms/.test(text), `invented latency for ${lastRttMs}`);
  }
});

test("unpaired loopback: honest next step, no online claim", () => {
  const v = m.buildLoopbackView({ ...base, link: "unpaired", paired: false, state: null, lastRttMs: undefined });
  assert.equal(v.where, "this-machine");
  assert.equal(v.tone, "off");
  assert.match(v.chipLabel, /not paired/i);
  assert.match(v.nextStep, /pair/i);
  assert.ok(!/Mac ·/.test(JSON.stringify(v)), "no host facts without daemon state");
});

test("hosted page + unpaired loopback: says it will not probe unpaired", () => {
  const v = m.buildLoopbackView({ ...base, link: "unpaired", paired: false, hostedPage: true, state: null, lastRttMs: undefined });
  assert.match(v.nextStep, /hosted page/i);
  assert.match(v.nextStep, /pair/i);
});

test("auth + offline loopback: distinct honest states", () => {
  const auth = m.buildLoopbackView({ ...base, link: "auth", state: null, lastRttMs: undefined });
  assert.equal(auth.tone, "warn");
  assert.match(auth.nextStep, /re-pair/i);
  const off = m.buildLoopbackView({ ...base, link: "offline", state: null, lastRttMs: undefined });
  assert.equal(off.tone, "off");
  assert.match(off.nextStep, /127\.0\.0\.1:7777/);
  assert.match(off.nextStep, /start/i);
});

test("hosted route: hosted computer, no loopback claim, account pairing", () => {
  const v = m.buildLoopbackView({ ...base, route: "vps", hostedPage: true });
  assert.equal(v.where, "hosted");
  assert.match(v.chipLabel, /Hosted/);
  const text = JSON.stringify(v);
  assert.ok(!/loopback/i.test(text), "hosted must not claim loopback");
  assert.match(text, /account/i);
  assert.ok(!/\bVM\b/.test(text));
});

test("remote daemon url: paired machine, host shown, not loopback", () => {
  const v = m.buildLoopbackView({ ...base, daemonUrl: "https://box.example.com:7777" });
  assert.equal(v.where, "paired-machine");
  assert.match(v.chipLabel, /Paired machine/);
  assert.match(JSON.stringify(v), /box\.example\.com:7777/);
  assert.ok(!/loopback/i.test(JSON.stringify(v)));
});

test("garbage daemon url: no crash, no invented host", () => {
  const v = m.buildLoopbackView({ ...base, daemonUrl: "not a url", state: null, lastRttMs: undefined });
  assert.equal(v.where, "paired-machine");
  assert.match(v.nextStep, /compute settings/i);
});
