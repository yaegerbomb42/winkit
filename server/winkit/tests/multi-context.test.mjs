import { test } from "node:test";
import assert from "node:assert/strict";
import { MultiContextManager, resolveTurnCap, benchmarkMultiContext,
  TURN_CAP } from "../daemon/runs/multi-context.mjs";
import { estimateTokens } from "../daemon/runs/context-os.mjs";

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

test("turn tokens count headers+separators: protected overflow is loud, never silent", () => {
  // Regression: assembleTurn counted body tokens only, ignoring the
  // "[context <plug> <kind> <key>]" header + "\n\n" separator per part.
  // Measured pre-fix on this fixture: reported 570/1000, overflow=false,
  // while estimateTokens(assembled text) = 1177 — a silent cap breach and
  // capUsedPct 57% vs a real 117.7%.
  const m = new MultiContextManager({ turnCapTokens: 1_000 });
  for (let c = 0; c < 5; c++) {
    const id = `context-source-${c}`;
    m.plug({ id, kind: "repo", priority: 5 });
    m.ingest(id, Array.from({ length: 6 }, (_, i) => ({
      kind: "constraint",
      key: `gateway-checkpoint-token-budget-rule-${c}-${i}`,
      text: `NEVER break gateway rule ${c}-${i}: ` +
        "alpha beta gamma delta ".repeat(2),
    })));
  }
  const turn = m.assembleTurn("gateway");
  assert.equal(turn.tokens, estimateTokens(turn.text),
    "reported tokens must equal the estimate of the exact assembled text");
  assert.equal(turn.protectedTokens, turn.tokens);
  assert.ok(turn.tokens > turn.capTokens, "fixture must actually exceed cap");
  assert.equal(turn.protectedOverflow, true,
    "protected recall over cap must be reported, not hidden by undercounting");
  assert.equal(
    Object.values(turn.perPlug).reduce((s, p) => s + p.tokens, 0),
    turn.tokens, "per-plug attribution must sum to the turn total");
  assert.equal(m.telemetry().turnTokens.last, turn.tokens);
  assert.ok(m.view().capUsedPct > 100);
});

test("water-filled turn: reported tokens equal assembled-text estimate, within cap", () => {
  const m = new MultiContextManager({ turnCapTokens: 1_000 });
  for (let c = 0; c < 4; c++) {
    const id = `context-source-${c}`;
    m.plug({ id, kind: "repo", priority: 5, budgetTokens: 64_000 });
    m.ingest(id, Array.from({ length: 24 }, (_, i) => ({
      kind: "fact",
      key: `gateway-checkpoint-token-budget-key-${c}-${i}`,
      text: `gateway checkpoint token fact ${c} ${i} ` +
        "alpha beta gamma delta ".repeat(8),
    })));
  }
  const turn = m.assembleTurn("gateway checkpoint token");
  assert.ok(turn.text.length > 0, "fixture must assemble something");
  assert.equal(turn.tokens, estimateTokens(turn.text));
  assert.ok(turn.tokens <= turn.capTokens,
    `actual assembled estimate ${turn.tokens} over cap ${turn.capTokens}`);
  assert.equal(
    Object.values(turn.perPlug).reduce((s, p) => s + p.tokens, 0),
    turn.tokens);
});

test("unplug releases dedupe ownership: replugged content is not lost", () => {
  const m = new MultiContextManager();
  const text = "gateway checkpoint needle content here";
  m.plug({ id: "a" });
  assert.equal(m.ingest("a", [{ kind: "fact", text }]).added, 1);
  assert.equal(m.unplug("a"), true);
  m.plug({ id: "b" });
  const r = m.ingest("b", [{ kind: "fact", text }]);
  assert.equal(r.added, 1, "content held only by the unplugged plug must re-ingest");
  assert.equal(r.deduped, 0);
  assert.ok(m.assembleTurn("gateway checkpoint needle").text.includes("needle content"));
  // Content still held by a surviving plug (constraint copies bypass dedupe)
  // stays deduped after the recorded owner unplugs.
  const shared = "shared constraint body for ownership transfer";
  m.plug({ id: "c" });
  m.ingest("b", [{ kind: "fact", text: shared }]);
  m.ingest("c", [{ kind: "constraint", text: shared }]);
  m.unplug("c");
  m.plug({ id: "d" });
  assert.equal(m.ingest("d", [{ kind: "fact", text: shared }]).deduped, 1,
    "surviving plug still holds the content, dedupe must survive owner unplug");
});

test("step66: unused priority share redistributes; omissions are counted, not silent", () => {
  const m = new MultiContextManager({ turnCapTokens: 4_000 });
  m.plug({ id: "hi", priority: 10 });
  const lo = m.plug({ id: "lo", priority: 0 });
  assert.equal(lo.priority, 0, "priority 0 must not coerce to the default 5");
  m.ingest("hi", [{ kind: "fact", key: "hi1", text: "gateway tiny note." }]);
  const needle = "needleword gateway checkpoint budget " + "filler ".repeat(800);
  m.ingest("lo", [{ kind: "fact", key: "needle", text: needle }]);
  const turn = m.assembleTurn("needleword gateway checkpoint budget");
  assert.ok(turn.text.includes("needleword"),
    "relevant needle must use cap the high-priority plug left unused");
  assert.ok(turn.tokens <= 4_000);
  assert.equal(turn.omittedRelevant, 0);
  assert.equal(turn.capUnusedTokens, turn.capTokens - turn.tokens);
  // When the cap genuinely binds, relevant pages left out are reported.
  const m2 = new MultiContextManager({ turnCapTokens: 1_000 });
  m2.plug({ id: "a", priority: 5, budgetTokens: 64_000 });
  m2.ingest("a", Array.from({ length: 20 }, (_, i) => ({
    kind: "fact", key: `n${i}`,
    text: `gateway checkpoint item${i} ` + "word ".repeat(150),
  })));
  const t2 = m2.assembleTurn("gateway checkpoint");
  assert.ok(t2.tokens <= 1_000);
  assert.ok(t2.omittedRelevant > 0, "cap-bound omissions must be loud");
  assert.ok(t2.omittedTokens > 0);
  assert.equal(t2.perPlug.a.omitted, t2.omittedRelevant);
});

test("step66: protected recall survives owner disable; same-plug re-ingest dedupes", () => {
  const m = new MultiContextManager({ turnCapTokens: 8_000 });
  m.plug({ id: "a" }); m.plug({ id: "b" });
  const pinned = { kind: "fact", key: "pin", pinned: true,
    text: "PINNED-NEEDLE keep this exact recall." };
  assert.equal(m.ingest("a", [pinned]).added, 1);
  assert.equal(m.ingest("b", [pinned]).added, 1,
    "pinned content gets a copy per plug, not single-owner dedupe");
  m.setEnabled("a", false);
  assert.ok(m.assembleTurn("recall").text.includes("PINNED-NEEDLE"),
    "disabling the first owner must not lose protected recall");
  // Refresh-style re-ingest of the same constraint into the same plug
  // must dedupe instead of stacking protected copies forever.
  const m2 = new MultiContextManager({ turnCapTokens: 8_000 });
  m2.plug({ id: "a" });
  const rule = { kind: "constraint", key: "rule", text: "NEVER break the rule." };
  let added = 0, deduped = 0;
  for (let i = 0; i < 50; i++) {
    const r = m2.ingest("a", [rule]); added += r.added; deduped += r.deduped;
  }
  assert.equal(added, 1); assert.equal(deduped, 49);
  assert.equal(m2.telemetry().plugs[0].pages, 1);
  // A fact copy upgraded to a constraint in the same plug gains protection.
  const m3 = new MultiContextManager({ turnCapTokens: 8_000 });
  m3.plug({ id: "a" }); m3.plug({ id: "b" });
  const body = "UPGRADE-NEEDLE shared body text.";
  m3.ingest("a", [{ kind: "fact", text: body }]);
  m3.ingest("b", [{ kind: "constraint", text: body }]);
  assert.equal(m3.ingest("a", [{ kind: "constraint", text: body }]).added, 1);
  m3.setEnabled("b", false);
  const t3 = m3.assembleTurn("unrelated task words");
  assert.ok(t3.text.includes("UPGRADE-NEEDLE"),
    "upgraded constraint copy is protected recall in plug a");
});

test("step66: ingest batch validation is atomic; cap resolution stays finite", () => {
  const m = new MultiContextManager({});
  m.plug({ id: "a" });
  assert.throws(() => m.ingest("a", [
    { kind: "fact", text: "good gateway text" },
    { kind: "bogus-kind", text: "poison gateway text" },
  ]), /unknown page kind/);
  assert.equal(m.telemetry().plugs[0].pages, 0,
    "a rejected batch ingests nothing");
  assert.equal(m.stats.ingested, 0);
  const r = m.ingest("a", [
    { kind: "fact", text: "good gateway text" },
    { kind: "fact", text: "poison gateway text" },
  ]);
  assert.equal(r.added, 2, "rejected content must not poison dedupe ownership");
  assert.throws(() => m.ingest("a", "not-an-array"), /items/);
  assert.ok(Number.isFinite(resolveTurnCap(Infinity, { allowLarge: true })));
  assert.ok(Number.isFinite(resolveTurnCap(-Infinity, { allowLarge: true })));
});
