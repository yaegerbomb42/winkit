import test from "node:test";
import assert from "node:assert/strict";

// Loop-breaker UI model: daemon registry (#932) journals
// tool.loop_breaker_tripped at 3 identical failures and tool.loop_breaker
// when the next identical retry is denied (requiresApproval). The card must
// show tool, verbatim count and short fingerprint — nothing invented.
const model = await import("../src/lib/loopBreaker.ts");

const FP = "0123456789abcdef";

test("tripped journal event parses verbatim", () => {
  const meta = model.parseLoopBreakerEvent({
    type: "tool.loop_breaker_tripped", toolId: "bash.run", runId: "r1", fingerprint: FP, count: 3,
  });
  assert.deepEqual(meta, {
    state: "tripped", toolId: "bash.run", count: 3, fingerprint: FP,
    requiresApproval: false, source: "journal",
  });
});

test("denied journal event parses with requiresApproval", () => {
  const meta = model.parseLoopBreakerEvent({
    type: "tool.loop_breaker", toolId: "file.write", runId: "r1", fingerprint: FP, count: 3, requiresApproval: true,
  });
  assert.equal(meta.state, "blocked");
  assert.equal(meta.requiresApproval, true);
  assert.equal(meta.count, 3);
});

test("winkit-wrapped event frame also parses", () => {
  const meta = model.parseLoopBreakerEvent({
    type: "winkit", event: "tool.loop_breaker_tripped", toolId: "bash.run", fingerprint: FP, count: 3,
  });
  assert.equal(meta?.state, "tripped");
});

test("malformed or unrelated frames never render a card", () => {
  for (const ev of [
    null, undefined, {}, { type: "tool.invoked", toolId: "x", count: 3, fingerprint: FP },
    { type: "tool.loop_breaker_tripped", count: 3, fingerprint: FP },
    { type: "tool.loop_breaker_tripped", toolId: "x", count: 0, fingerprint: FP },
    { type: "tool.loop_breaker_tripped", toolId: "x", count: 2.5, fingerprint: FP },
    { type: "tool.loop_breaker_tripped", toolId: "x", count: "3", fingerprint: FP },
    { type: "tool.loop_breaker", toolId: "x", count: 3 },
    { type: "tool.loop_breaker", toolId: "x", count: 3, fingerprint: "not a fingerprint!" },
  ]) assert.equal(model.parseLoopBreakerEvent(ev), null, JSON.stringify(ev));
});

test("denied tool-result text parses count verbatim, fingerprint stays null", () => {
  const meta = model.loopBreakerFromDeniedText(
    "loop-breaker: identical call already failed 3× with the same error; approval required to retry (change the input or approve)",
    "bash.run",
  );
  assert.deepEqual(meta, {
    state: "blocked", toolId: "bash.run", count: 3, fingerprint: null,
    requiresApproval: true, source: "denied-result",
  });
  assert.equal(model.loopBreakerFromDeniedText("some other error", "bash.run"), null);
  assert.equal(model.loopBreakerFromDeniedText("", "bash.run"), null);
});

test("card copy: blocked asks change-or-approve, tripped warns next retry blocks", () => {
  const blocked = model.loopBreakerCard(model.parseLoopBreakerEvent({
    type: "tool.loop_breaker", toolId: "bash.run", fingerprint: FP, count: 4, requiresApproval: true,
  }));
  assert.match(blocked.headline, /Identical call blocked/);
  assert.match(blocked.headline, /bash\.run/);
  assert.match(blocked.headline, /4×/);
  assert.equal(blocked.guidance, "Change the input or approve one retry.");
  assert.equal(blocked.fingerprintShort, "01234567");

  const tripped = model.loopBreakerCard(model.parseLoopBreakerEvent({
    type: "tool.loop_breaker_tripped", toolId: "bash.run", fingerprint: FP, count: 3,
  }));
  assert.match(tripped.headline, /Loop breaker tripped/);
  assert.match(tripped.headline, /3×/);
  assert.match(tripped.guidance, /next identical retry/i);
  assert.doesNotMatch(tripped.guidance, /approve one retry/);
  for (const card of [blocked, tripped]) {
    assert.doesNotMatch(card.headline + card.guidance, /\bVM\b|cleared|retry approved|succeeded/i);
  }
});

test("inline denied card hides when the journal card already says it", () => {
  const journal = model.parseLoopBreakerEvent({
    type: "tool.loop_breaker", toolId: "bash.run", fingerprint: FP, count: 3, requiresApproval: true,
  });
  const inline = model.loopBreakerFromDeniedText(
    "loop-breaker: identical call already failed 3× with the same error; approval required to retry (change the input or approve)",
    "bash.run",
  );
  assert.equal(model.shouldHideInlineLoopBreaker(inline, [journal]), true);
  assert.equal(model.shouldHideInlineLoopBreaker(inline, []), false);
  assert.equal(model.shouldHideInlineLoopBreaker(journal, [journal]), false);
  const otherTool = { ...inline, toolId: "file.write" };
  assert.equal(model.shouldHideInlineLoopBreaker(otherTool, [journal]), false);
});
