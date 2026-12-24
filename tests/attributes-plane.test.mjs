import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";

const { compileAgentConfig, ATTRIBUTE_NAMES } = await import("../src/lib/agentConfigCompiler.ts");
const plane = await import("../src/lib/attributePlane.ts");
const daemon = await import("../public/winkit.mjs");

const ids = (p) => p.directives.map((d) => d.id);

/* ───────── 1. runtime parameter mapping ───────── */

test("Speed: slow produces a materially longer, deeper trajectory than fast", () => {
  const slow = compileAgentConfig({ Speed: 0 });
  const fast = compileAgentConfig({ Speed: 100 });
  assert.ok(slow.limits.maxTurns >= fast.limits.maxTurns * 2, `slow ${slow.limits.maxTurns} vs fast ${fast.limits.maxTurns}`);
  assert.ok(slow.reasoning.budgetTokens > fast.reasoning.budgetTokens);
  const rank = { low: 0, medium: 1, high: 2 };
  assert.ok(rank[slow.reasoning.effort] > rank[fast.reasoning.effort], `${slow.reasoning.effort} vs ${fast.reasoning.effort}`);
  assert.equal(slow.reasoning.effort, "high");
  assert.equal(fast.reasoning.effort, "low");
  assert.equal(slow.trajectory.style, "deliberate");
  assert.equal(fast.trajectory.style, "direct");
  assert.ok(slow.trajectory.verificationPasses > fast.trajectory.verificationPasses);
  assert.ok(ids(slow).includes("speed_deliberate"));
  assert.ok(ids(slow).includes("verify_multi_pass"));
  assert.ok(ids(fast).includes("speed_direct"));
  assert.ok(!ids(fast).includes("speed_deliberate"));
  assert.match(fast.runtimePolicy, /shortest trajectory/);
  assert.match(slow.runtimePolicy, /long, thorough trajectory/);
  // monotonic in maxTurns across the range
  let prev = Infinity;
  for (let s = 0; s <= 100; s += 10) {
    const t = compileAgentConfig({ Speed: s }).limits.maxTurns;
    assert.ok(t <= prev, `maxTurns should not increase with speed at ${s}`);
    prev = t;
  }
});

test("Quality: raises verification rigor, thinking budget and the quality bar", () => {
  const draft = compileAgentConfig({ Quality: 5 });
  const perfect = compileAgentConfig({ Quality: 100 });
  assert.ok(perfect.reasoning.budgetTokens > draft.reasoning.budgetTokens);
  assert.ok(perfect.trajectory.verificationPasses > draft.trajectory.verificationPasses);
  assert.equal(draft.trajectory.qualityBar, "draft");
  assert.equal(perfect.trajectory.qualityBar, "perfectionist");
  assert.ok(ids(draft).includes("quality_bar_draft"));
  assert.ok(ids(perfect).includes("quality_bar_high"));
  assert.equal(perfect.hitl.checkpointBeforeWrite, true);
});

test("Creativity: maps to temperature and ideation vs strict-adherence directives", () => {
  const strict = compileAgentConfig({ Creativity: 0 });
  const wild = compileAgentConfig({ Creativity: 100 });
  assert.ok(wild.sampling.temperature - strict.sampling.temperature >= 0.5);
  assert.ok(strict.sampling.temperature < 0.2 && wild.sampling.temperature > 0.7);
  assert.ok(wild.sampling.topP > strict.sampling.topP);
  assert.ok(ids(wild).includes("creative_explore"));
  assert.ok(ids(strict).includes("creative_strict"));
  const det = compileAgentConfig({ Determinism: 100, Creativity: 20 });
  assert.ok(det.sampling.temperature < compileAgentConfig({ Determinism: 0, Creativity: 20 }).sampling.temperature);
  assert.equal(compileAgentConfig({ Determinism: 100 }).sampling.seed, 42);
});

test("every attribute changes the compiled role card or runtime parameters", () => {
  const base = compileAgentConfig(null);
  const strip = (p) => JSON.stringify({ ...p, attributes: null, fingerprint: null });
  for (const name of ATTRIBUTE_NAMES) {
    const lo = compileAgentConfig({ [name]: 0 });
    const hi = compileAgentConfig({ [name]: 100 });
    assert.notEqual(strip(lo), strip(hi), `${name} has no runtime effect`);
    assert.notEqual(lo.runtimePolicy, hi.runtimePolicy, `${name} does not change role-card directives`);
    void base;
  }
});

test("other attributes: throughput/tool depth parallelism, autonomy approvals, context breadth, conciseness", () => {
  assert.ok(compileAgentConfig({ Throughput: 100 }).limits.maxParallelToolCalls > compileAgentConfig({ Throughput: 0 }).limits.maxParallelToolCalls);
  assert.ok(compileAgentConfig({ "Tool Depth": 100 }).limits.maxParallelToolCalls > compileAgentConfig({ "Tool Depth": 0 }).limits.maxParallelToolCalls);
  assert.ok(ids(compileAgentConfig({ Throughput: 100 })).includes("throughput_batch"));
  assert.ok(ids(compileAgentConfig({ "Tool Depth": 0 })).includes("tool_depth_minimal"));
  const careful = compileAgentConfig({ Autonomy: 0 });
  const bold = compileAgentConfig({ Autonomy: 100 });
  assert.equal(careful.hitl.mode, "strict");
  assert.ok(bold.hitl.approvalRequiredFor.includes("destructive_or_external"));
  assert.ok(ids(bold).includes("execute_end_to_end"));
  assert.ok(ids(careful).includes("autonomy_check_in"));
  assert.ok(compileAgentConfig({ "Context Breadth": 100 }).memory.effectiveContextCap > compileAgentConfig({ "Context Breadth": 0 }).memory.effectiveContextCap);
  assert.ok(ids(compileAgentConfig({ Conciseness: 100 })).includes("terse_output"));
  assert.ok(ids(compileAgentConfig({ Conciseness: 0 })).includes("deep_rationale"));
  assert.ok(ids(compileAgentConfig({ Effort: 100 })).includes("effort_deep_plan"));
  assert.ok(ids(compileAgentConfig({ Effort: 0 })).includes("effort_light_plan"));
  assert.ok(ids(compileAgentConfig({ Rigor: 0 })).includes("rigor_pragmatic"));
  assert.ok(ids(compileAgentConfig({ Verification: 0 })).includes("verify_skip_optional") || compileAgentConfig({ Verification: 0 }).trajectory.verificationPasses <= 1);
});

test("presets keep their documented character", () => {
  const flash = compileAgentConfig(plane.PLANE_ANCHORS.find((a) => a.id === "flash").values);
  const architect = compileAgentConfig(plane.PLANE_ANCHORS.find((a) => a.id === "architect").values);
  assert.equal(flash.reasoning.enabled, false);
  assert.equal(flash.tier.model, "fast");
  assert.equal(architect.tier.model, "frontier");
  assert.ok(architect.limits.maxTurns > flash.limits.maxTurns * 3);
  assert.equal(compileAgentConfig(null).fingerprint, compileAgentConfig(null).fingerprint);
});

/* ───────── 2. plane math ───────── */

test("plane forward mapping reproduces every preset anchor and stays within slider bounds", () => {
  for (const a of plane.PLANE_ANCHORS) {
    const v = plane.planeToSliderValues({ x: a.x, y: a.y });
    v.forEach((x, i) => assert.ok(Math.abs(x - a.values[i]) <= 1, `${a.id} ${ATTRIBUTE_NAMES[i]} ${x} vs ${a.values[i]}`));
  }
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
    for (const v of plane.planeToSliderValues({ x: i / 10, y: j / 10 })) assert.ok(v >= 0 && v <= 100 && Number.isInteger(v));
  }
});

test("plane axes are intuitive: right is faster, top is more creative", () => {
  const left = plane.planeToAttributes({ x: 0.1, y: 0.5 });
  const right = plane.planeToAttributes({ x: 0.9, y: 0.5 });
  assert.ok(right.Speed > left.Speed + 40);
  assert.ok(left.Effort > right.Effort);
  const bottom = plane.planeToAttributes({ x: 0.5, y: 0.1 });
  const top = plane.planeToAttributes({ x: 0.5, y: 0.9 });
  assert.ok(top.Creativity > bottom.Creativity + 40);
  assert.ok(bottom.Determinism > top.Determinism);
  // moving right on the plane shortens the compiled trajectory
  assert.ok(compileAgentConfig(plane.planeToSliderValues({ x: 0.1, y: 0.5 })).limits.maxTurns > compileAgentConfig(plane.planeToSliderValues({ x: 0.9, y: 0.5 })).limits.maxTurns);
});

test("inverse projection recovers the cursor after a drag (forward -> inverse round trip)", () => {
  let worst = 0;
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const p = { x: i / 20, y: j / 20 };
    const inv = plane.attributesToPlane(plane.planeToSliderValues(p), p);
    worst = Math.max(worst, Math.hypot(inv.x - p.x, inv.y - p.y));
  }
  assert.ok(worst < 0.03, `worst round-trip drift ${worst}`);
});

test("manual slider edits move the plane cursor in the expected direction", () => {
  const start = { x: 0.5, y: 0.5 };
  const vals = plane.planeToSliderValues(start);
  const idx = (n) => ATTRIBUTE_NAMES.indexOf(n);
  const faster = [...vals];
  faster[idx("Speed")] = 98;
  assert.ok(plane.attributesToPlane(faster, start).x > start.x + 0.1);
  const slower = [...vals];
  slower[idx("Speed")] = 22;
  assert.ok(plane.attributesToPlane(slower, start).x < start.x - 0.1);
  const creative = [...vals];
  creative[idx("Creativity")] = 98;
  assert.ok(plane.attributesToPlane(creative, start).y > start.y + 0.1);
  const strict = [...vals];
  strict[idx("Creativity")] = 16;
  assert.ok(plane.attributesToPlane(strict, start).y < start.y - 0.1);
  // preset anchors are recovered from their attribute vectors
  for (const a of plane.PLANE_ANCHORS) {
    const inv = plane.attributesToPlane(a.values);
    assert.ok(Math.hypot(inv.x - a.x, inv.y - a.y) < 0.01, a.id);
  }
  // out-of-range / missing input is safe
  const safe = plane.attributesToPlane(null);
  assert.ok(safe.x >= 0 && safe.x <= 1 && safe.y >= 0 && safe.y <= 1);
});

test("UI wires the plane with two-way sync and keeps manual sliders", () => {
  const src = fs.readFileSync(new URL("../src/components/TopographicField.tsx", import.meta.url), "utf8");
  assert.match(src, /onPointerDown=\{onPlanePointerDown\}/);
  assert.match(src, /setValues\(planeToSliderValues\(clamped\)\)/);
  assert.match(src, /attributesToPlane\(next, planePos\.current\)/);
  assert.match(src, /type="range"/);
});

/* ───────── 3. forwarding through the daemon / adapters ───────── */

test("daemon sanitizer preserves compiled limits, reasoning and trajectory", () => {
  for (const speed of [0, 100]) {
    const p = compileAgentConfig({ Speed: speed });
    const s = daemon.sanitizeRuntimePlan(JSON.parse(JSON.stringify(p)));
    assert.equal(s.limits.maxTurns, p.limits.maxTurns);
    assert.equal(s.reasoning.effort, p.reasoning.effort);
    assert.equal(s.reasoning.budgetTokens, p.reasoning.budgetTokens);
    assert.equal(s.sampling.temperature, p.sampling.temperature);
    assert.equal(s.trajectory.style, p.trajectory.style);
    assert.equal(s.runtimePolicy, p.runtimePolicy);
  }
});

test("samplingFromPlan carries temperature when thinking is off and thinking budget when on", () => {
  const creative = daemon.samplingFromPlan(daemon.sanitizeRuntimePlan(compileAgentConfig({ Creativity: 100, Speed: 100, Effort: 0 })));
  const plan = compileAgentConfig({ Creativity: 100, Speed: 100, Effort: 0 });
  if (!plan.reasoning.enabled) {
    assert.equal(creative.temperature, plan.sampling.temperature);
    assert.equal(creative.thinking.enabled, false);
  }
  const deep = compileAgentConfig({ Speed: 0 });
  const s = daemon.samplingFromPlan(daemon.sanitizeRuntimePlan(deep));
  assert.equal(s.thinking.enabled, true);
  assert.equal(s.thinking.budgetTokens, deep.reasoning.budgetTokens);
  assert.equal(s.thinking.effort, "high");
});

test("direct Anthropic body rewrite applies temperature, top_p and thinking rules", () => {
  const off = daemon.applySamplingToAnthropicBody({ max_tokens: 1000, temperature: 1 }, { temperature: 0.2, topP: 0.8, thinking: { enabled: false } });
  assert.equal(off.temperature, 0.2);
  assert.equal(off.top_p, 0.8);
  const removed = daemon.applySamplingToAnthropicBody({ max_tokens: 1000, thinking: { type: "enabled", budget_tokens: 5000 } }, { temperature: 0.3, thinking: { enabled: false } });
  assert.equal(removed.thinking, undefined);
  assert.equal(removed.temperature, 0.3);
  const on = daemon.applySamplingToAnthropicBody({ max_tokens: 1000, temperature: 0.4 }, { thinking: { enabled: true, budgetTokens: 8192 } });
  assert.deepEqual(on.thinking, { type: "enabled", budget_tokens: 8192 });
  assert.equal(on.temperature, undefined);
  assert.ok(on.max_tokens >= 8192 + 1024);
});

test("gateway adapters receive the plan sampling for translated providers (temperature + reasoning effort)", () => {
  const mk = (model) => daemon.fromAnthropicRequest({ model, max_tokens: 100, messages: [{ role: "user", content: "hi" }] });
  const req = mk("gpt-4o");
  const strict = compileAgentConfig({ Creativity: 0, Speed: 100, Effort: 0 });
  const sampling = daemon.samplingFromPlan(daemon.sanitizeRuntimePlan(strict));
  if (!strict.reasoning.enabled) {
    const chat = daemon.gatewayAdapters["openai-chat"].buildRequest(req, { baseUrl: "https://example.com/v1", model: "gpt-4o" }, sampling);
    assert.equal(chat.body.temperature, strict.sampling.temperature);
    const reason = daemon.gatewayAdapters["openai-chat"].buildRequest(mk("gpt-5"), { baseUrl: "https://example.com/v1", model: "gpt-5" }, sampling);
    assert.equal(reason.body.temperature, undefined, "reasoning models must not receive temperature");
  }
  const deep = compileAgentConfig({ Speed: 0 });
  const ds = daemon.samplingFromPlan(daemon.sanitizeRuntimePlan(deep));
  const r = daemon.gatewayAdapters["openai-chat"].buildRequest(mk("gpt-5"), { baseUrl: "https://example.com/v1", model: "gpt-5" }, ds);
  assert.equal(r.body.reasoning_effort, "high");
  assert.equal(r.body.temperature, undefined);
});

test("secret proxy injects compiled sampling into direct Anthropic requests end to end", async () => {
  const received = [];
  const upstream = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      received.push({ url: req.url, key: req.headers["x-api-key"], body: JSON.parse(b || "{}") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const original = daemon.SECRET_SERVICES.anthropic.upstreamOrigin;
  daemon.SECRET_SERVICES.anthropic.upstreamOrigin = "http://127.0.0.1:" + upstream.address().port;
  const plan = compileAgentConfig({ Creativity: 0, Speed: 100, Effort: 0 });
  const sampling = daemon.samplingFromPlan(daemon.sanitizeRuntimePlan(plan));
  const proxy = http.createServer(daemon.createSecretProxyHandler({ getSecrets: () => ({ proxyToken: "tok", anthropic: "sk-test", sampling }) }));
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  try {
    const res = await fetch("http://127.0.0.1:" + proxy.address().port + "/anthropic/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-winkit-proxy-token": "tok" },
      body: JSON.stringify({ model: "claude", max_tokens: 100, messages: [] }),
    });
    assert.equal(res.status, 200);
    assert.equal(received.length, 1);
    assert.equal(received[0].key, "sk-test");
    if (!plan.reasoning.enabled) assert.equal(received[0].body.temperature, plan.sampling.temperature);
    else assert.equal(received[0].body.thinking.budget_tokens, plan.reasoning.budgetTokens);
  } finally {
    daemon.SECRET_SERVICES.anthropic.upstreamOrigin = original;
    proxy.close();
    upstream.close();
  }
});

test("startRun forwards max turns, thinking budget and the role-card policy to Claude Code", () => {
  const src = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  assert.match(src, /claudeArgs\.push\("--max-turns", String\(plan\.limits\.maxTurns\)\)/);
  assert.match(src, /env\.MAX_THINKING_TOKENS = String\(plan\.reasoning\.budgetTokens\)/);
  assert.match(src, /systemPrompt \+= "\\n\\n" \+ plan\.runtimePolicy/);
  assert.match(src, /secrets\.sampling = secrets\.translator \? null : sampling/);
});
