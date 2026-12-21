import { test } from "node:test";
import assert from "node:assert/strict";
import { MultiContextManager, resolveTurnCap, benchmarkMultiContext,
  TURN_CAP } from "../daemon/runs/multi-context.mjs";

const big = (tag, words = 400) => `${tag} ` + "gateway checkpoint token ".repeat(words);

test("turn cap: default 32k, hard ceiling 64k unless explicit override", () => {
  assert.equal(resolveTurnCap(), TURN_CAP.defaultTokens);
  assert.equal(resolveTurnCap(200_000), 64_000);
  assert.equal(resolveTurnCap(200_000, { allowLarge: true }), 200_000);
  assert.equal(resolveTurnCap(10), TURN_CAP.minTokens);
});

test("plug/play: plug, ingest, disable, unplug, duplicate rejected", async () => {
  const m = new MultiContextManager();
  m.plug({ id: "repo", kind: "repo", priority: 9,
    loader: async () => [{ kind: "fact", key: "a", text: "gateway auth code" }] });
  assert.throws(() => m.plug({ id: "repo" }), /already plugged/);
  const r = await m.refresh("repo");
  assert.equal(r.added, 1);
  m.setEnabled("repo", false);
  assert.equal(m.assembleTurn("gateway").tokens, 0);
  m.setEnabled("repo", true);
  assert.ok(m.assembleTurn("gateway").text.includes("gateway auth"));
  assert.equal(m.unplug("repo"), true);
  assert.throws(() => m.ingest("repo", []), /no context plugged/);
});

test("global dedupe: identical content stored once across contexts", () => {
  const m = new MultiContextManager();
  m.plug({ id: "a" }); m.plug({ id: "b" });
  const text = big("shared");
  m.ingest("a", [{ text }]);
  const r = m.ingest("b", [{ text }]);
  assert.equal(r.deduped, 1);
  assert.ok(m.telemetry().stats.dedupedTokens > 0);
});

test("assembleTurn respects cap and protected recall always survives", () => {
  const m = new MultiContextManager({ turnCapTokens: 4_000 });
  for (let c = 0; c < 4; c++) {
    m.plug({ id: `c${c}`, priority: 8 - c, budgetTokens: 64_000 });
    m.ingest(`c${c}`, [
      { kind: "constraint", key: `rule-${c}`, text: `NEVER break rule ${c}` },
      ...Array.from({ length: 30 }, (_, i) =>
        ({ kind: "fact", key: `f${i}`, text: big(`c${c} gateway ${i}`) })),
    ]);
  }
  const turn = m.assembleTurn("gateway");
  assert.ok(turn.tokens <= 4_000, `tokens ${turn.tokens} over cap`);
  for (let c = 0; c < 4; c++)
    assert.ok(turn.text.includes(`NEVER break rule ${c}`), `rule ${c} lost`);
  assert.equal(turn.protectedOverflow, false);
});

test("frequent compaction summarizes cold pages, memoizes, lossless source", () => {
  const m = new MultiContextManager({ compactEveryTurns: 1, compactBatch: 4 });
  m.plug({ id: "docs", budgetTokens: 128_000 });
  m.ingest("docs", Array.from({ length: 6 }, (_, i) =>
    ({ kind: "fact", key: `d${i}`, text: big(`doc${i} gateway`, 600) })));
  const before = m.telemetry().plugs[0].residentTokens;
  const r = m.maybeCompact({ force: true });
  assert.ok(r.compactedPages > 0 && r.savedTokens > 0);
  assert.ok(m.telemetry().plugs[0].residentTokens < before);
  // source still demand-loadable verbatim (swap), summary present
  const plug = m.plugs.get("docs");
  const summary = [...plug.os.pages.values()].find((p) => p.kind === "summary");
  assert.ok(summary);
  assert.ok(plug.os.access("d0#0").text.includes("doc0 gateway"));
  assert.ok(m.telemetry().stats.summaryMemoEntries > 0);
});

test("benchmark: synthetic multi-context saves vs naive, recall kept", () => {
  const b = benchmarkMultiContext();
  assert.equal(b.synthetic, true);
  assert.ok(b.turnTokens <= b.capTokens);
  assert.ok(b.savedPct > 50, `saved ${b.savedPct}%`);
  assert.equal(b.protectedKept, true);
  assert.ok(b.needlesKept >= 1);
});

test("telemetry/view expose plugs, cap meter, savings without bodies", () => {
  const m = new MultiContextManager({ turnCapTokens: 8_000 });
  m.plug({ id: "chat", kind: "chat" });
  m.ingest("chat", [{ kind: "goal", text: "ship the gateway" },
    { text: big("chat gateway") }]);
  m.assembleTurn("gateway");
  const v = m.view();
  assert.equal(v.plugs.length, 1);
  assert.ok(v.capUsedPct <= 100);
  assert.ok(v.turnTokens.max <= 8_000);
  assert.ok(!JSON.stringify(v).includes("gateway checkpoint token gateway"));
});
