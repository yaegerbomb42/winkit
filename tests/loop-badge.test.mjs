import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const daemon = await import("../public/winkit.mjs");
const agent = await import("../src/lib/agent.ts");

const fail = (d, tool = "Bash", input = { command: "make test" }, errorText = "exit 1") =>
  d.observe({ tool, input, failed: true, errorText });

test("failing-loop detector trips on the 3rd identical failure, not before", () => {
  const d = new daemon.FailingLoopDetector();
  assert.equal(fail(d).tripped, false);
  assert.equal(fail(d).tripped, false);
  const third = fail(d);
  assert.equal(third.tripped, true);
  assert.equal(third.streak, 3);
  assert.equal(third.tool, "Bash");
  assert.match(third.nudge, /Bash/);
  assert.match(third.nudge, /3 times in a row/);
  assert.match(third.nudge, /exit 1/);
  assert.match(third.nudge, /Do not repeat that exact call/);
});

test("success or a different call resets the failing streak", () => {
  const d = new daemon.FailingLoopDetector();
  fail(d);
  fail(d);
  d.observe({ tool: "Bash", input: { command: "make test" }, failed: false });
  assert.equal(fail(d).tripped, false);
  assert.equal(fail(d).tripped, false);

  const d2 = new daemon.FailingLoopDetector();
  fail(d2);
  fail(d2);
  fail(d2, "Bash", { command: "make build" }); // different input breaks the streak
  assert.equal(fail(d2).tripped, false);
  assert.equal(fail(d2).tripped, false);
  assert.equal(fail(d2).tripped, true);
});

test("each distinct loop signature is nudged at most once per run", () => {
  const d = new daemon.FailingLoopDetector();
  fail(d);
  fail(d);
  assert.equal(fail(d).tripped, true);
  // Same call keeps failing after the nudge: no second nudge for this signature.
  fail(d);
  fail(d);
  assert.equal(fail(d).tripped, false);
  // A different stuck call still gets its own nudge.
  fail(d, "Read", { path: "/nope" });
  fail(d, "Read", { path: "/nope" });
  assert.equal(fail(d, "Read", { path: "/nope" }).tripped, true);
  // reset() (new run) re-arms nudges.
  d.reset();
  fail(d);
  fail(d);
  assert.equal(fail(d).tripped, true);
});

test("tool call signature is stable under key reordering and sensitive to input changes", () => {
  const a = daemon.toolCallSignature("Bash", { command: "ls", timeout: 5, opts: { x: 1, y: [1, 2] } });
  const b = daemon.toolCallSignature("Bash", { opts: { y: [1, 2], x: 1 }, timeout: 5, command: "ls" });
  assert.equal(a, b);
  assert.notEqual(a, daemon.toolCallSignature("Bash", { command: "ls -la", timeout: 5, opts: { x: 1, y: [1, 2] } }));
  assert.notEqual(a, daemon.toolCallSignature("Read", { command: "ls", timeout: 5, opts: { x: 1, y: [1, 2] } }));
  assert.equal(daemon.stableStringify({ b: 1, a: { d: 4, c: 3 } }), '{"a":{"c":3,"d":4},"b":1}');
});

test("nudge injection appends to the last user message without mutating the body", () => {
  const body = {
    model: "m",
    messages: [
      { role: "user", content: "do it" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "err", is_error: true }] },
    ],
  };
  const out = daemon.injectNudgesIntoMessages(body, ["[winkit loop guard] stop repeating"]);
  assert.equal(out.messages.length, 3, "tool_result pairing kept: no extra message");
  assert.deepEqual(out.messages[2].content[0], body.messages[2].content[0]);
  assert.deepEqual(out.messages[2].content[1], { type: "text", text: "[winkit loop guard] stop repeating" });
  assert.equal(body.messages[2].content.length, 1, "input body untouched");

  const strBody = { messages: [{ role: "user", content: "hi" }] };
  assert.equal(daemon.injectNudgesIntoMessages(strBody, ["note"]).messages[0].content, "hi\n\nnote");
  assert.equal(daemon.injectNudgesIntoMessages(strBody, []), strBody, "no nudges -> same body");
  const empty = daemon.injectNudgesIntoMessages({ messages: [] }, ["note"]);
  assert.deepEqual(empty.messages, [{ role: "user", content: [{ type: "text", text: "note" }] }]);
});

test("turn badge stamps the actually-served route and token count", () => {
  const ev = { type: "assistant", message: { model: "gpt-oss-120b", usage: { input_tokens: 3000, cache_read_input_tokens: 1000, output_tokens: 200 } } };
  // Gateway activeRoute (vision/fallback winner) supplies the provider.
  assert.deepEqual(daemon.turnBadgeForEvent(ev, { provider: "groq", model: "gpt-oss-120b" }), {
    provider: "groq",
    model: "gpt-oss-120b",
    tokens: 4200,
    inputTokens: 4000,
    outputTokens: 200,
  });
  // Direct Anthropic: fallback provider, model from the message itself.
  assert.equal(daemon.turnBadgeForEvent(ev, null, "anthropic").provider, "anthropic");
  // Unknown model -> no badge rather than a wrong one.
  assert.equal(daemon.turnBadgeForEvent({ type: "assistant", message: {} }, null), null);
  assert.equal(daemon.providerLabelFromBaseUrl("https://api.groq.com/openai/v1"), "groq");
  assert.equal(daemon.providerLabelFromBaseUrl("not a url"), null);
});

test("client badge parsing/formatting round-trips the daemon stamp", () => {
  const badge = agent.turnBadgeFromEvent({ winkit_turn: { provider: "groq", model: "gpt-oss-120b", tokens: 4200 } });
  assert.deepEqual(badge, { provider: "groq", model: "gpt-oss-120b", tokens: 4200 });
  assert.equal(agent.formatTurnBadge(badge), "groq/gpt-oss-120b · 4.2k tok");
  // Model ids that already carry the provider prefix are not doubled.
  assert.equal(agent.formatTurnBadge({ provider: "groq", model: "groq/gpt-oss-120b", tokens: 900 }), "groq/gpt-oss-120b · 900 tok");
  assert.equal(agent.formatTurnBadge({ provider: null, model: "claude-sonnet-4-5", tokens: 0 }), "claude-sonnet-4-5");
  // Missing/malformed stamps (older or hydrated entries) yield no pill.
  assert.equal(agent.turnBadgeFromEvent({}), null);
  assert.equal(agent.turnBadgeFromEvent({ winkit_turn: { provider: "groq", tokens: 10 } }), null);
  assert.equal(agent.turnBadgeFromEvent(null), null);
});

test("resetRunScopedState clears loop detection and queued nudges", () => {
  const w = { loopGuard: new daemon.LoopGuard(), failingLoop: new daemon.FailingLoopDetector(), pendingNudges: ["x"], pendingTools: {}, seenApprovals: new Set() };
  const prev = w.failingLoop;
  daemon.resetRunScopedState(w);
  assert.notEqual(w.failingLoop, prev);
  assert.deepEqual(w.pendingNudges, []);
});
