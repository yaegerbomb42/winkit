// Multi-context manager exposed to the root UI: view(), honest empty state,
// cap meter, token telemetry, compaction savings and per-plug enable/disable.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");

function workspace() {
  return { id: "default", work: tmp("winkit-multi-context-daemon-"), runDir: tmp("winkit-multi-context-run-") };
}

test("multi-context view: honest empty state before any plug is attached", () => {
  const view = daemon.multiContextView(workspace());
  assert.equal(view.available, true);
  assert.deepEqual(view.plugs, []);
  assert.equal(view.turnCap, 32_000, "default hard turn cap");
  assert.equal(view.capUsedPct, 0);
  assert.equal(view.turnTokens, null, "no turn measured yet");
  assert.equal(view.savedVsNaivePct, null, "no savings claim without a measured turn");
  assert.equal(view.stats.compactionSavedTokens, 0);
});

test("multi-context view: plugs, tokens, cap meter and toggle flow through", async () => {
  const w = workspace();
  const mgr = daemon.multiContextFor(w);
  assert.equal(mgr, daemon.multiContextFor(w), "one manager per workspace");
  const items = [
    { kind: "constraint", key: "rule", text: "NEVER drop the gateway rule." },
    ...Array.from({ length: 6 }, (_, i) => ({
      kind: "fact", key: "f" + i,
      text: "gateway checkpoint item " + i + " " + "token ".repeat(180),
    })),
  ];
  mgr.plug({ id: "repo", kind: "repo", priority: 9, budgetTokens: 64_000, loader: async () => items });
  await mgr.refresh("repo");
  const turn = mgr.assembleTurn("gateway checkpoint");

  const view = daemon.multiContextView(w);
  assert.equal(view.plugs.length, 1);
  const plug = view.plugs[0];
  assert.equal(plug.id, "repo");
  assert.equal(plug.kind, "repo");
  assert.equal(plug.enabled, true);
  assert.ok(plug.residentTokens > 0, "resident tokens reported");
  assert.ok(plug.ingestedTokens > 0, "ingested tokens reported");
  assert.equal(typeof plug.dedupedTokens, "number");
  assert.equal(plug.budgetTokens, 64_000);
  assert.equal(typeof plug.pages, "number");
  assert.ok(view.turnTokens);
  assert.equal(view.turnTokens.last, turn.tokens);
  assert.equal(view.capUsedPct, Math.round(1000 * turn.tokens / view.turnCap) / 10);
  assert.ok(!JSON.stringify(view).includes("gateway checkpoint item 0"), "telemetry never carries page bodies");

  const off = daemon.multiContextSetEnabled(w, { id: "repo", enabled: false });
  assert.equal(off.plugs[0].enabled, false);
  assert.equal(off.capUsedPct, view.capUsedPct, "disabling keeps recorded telemetry");
  const on = daemon.multiContextSetEnabled(w, { id: "repo", action: "enable" });
  assert.equal(on.plugs[0].enabled, true);

  assert.throws(() => daemon.multiContextSetEnabled(w, { id: "missing", enabled: true }), (e) => e.status === 404);
  assert.throws(() => daemon.multiContextSetEnabled(w, { id: "repo" }), (e) => e.status === 400);
});

test("multi-context view: dedupe and compaction savings are surfaced", async () => {
  const w = workspace();
  const mgr = daemon.multiContextFor(w);
  const shared = "shared context block " + "gateway token ".repeat(240);
  mgr.plug({ id: "docs", kind: "docs", budgetTokens: 128_000 });
  mgr.plug({ id: "chat", kind: "chat", budgetTokens: 128_000 });
  mgr.ingest("docs", [
    { kind: "fact", key: "s", text: shared },
    ...Array.from({ length: 5 }, (_, i) => ({ kind: "fact", key: "d" + i, text: "doc " + i + " " + "material ".repeat(650) })),
  ]);
  mgr.ingest("chat", [{ kind: "fact", key: "dup", text: shared }]);
  mgr.maybeCompact({ force: true });
  const view = daemon.multiContextView(w);
  assert.equal(view.plugs.length, 2);
  assert.ok(view.stats.deduped >= 1 && view.stats.dedupedTokens > 0, "deduped tokens counted");
  assert.ok(view.plugs.find((p) => p.id === "chat").dedupedTokens > 0);
  assert.ok(view.stats.compactionSavedTokens > 0, "compaction savings counted");
  assert.ok(view.stats.compactions >= 1);
  assert.ok(view.stats.summaryMemoEntries >= 1, "summary memo entries counted");
});

test("multi-context view: WINKIT_CONTEXT_OS=off is explicit, not an empty fake", () => {
  const prev = process.env.WINKIT_CONTEXT_OS;
  process.env.WINKIT_CONTEXT_OS = "off";
  try {
    const view = daemon.multiContextView(workspace());
    assert.equal(view.available, false);
    assert.deepEqual(view.plugs, []);
    assert.match(view.reason, /WINKIT_CONTEXT_OS=off/);
    assert.throws(() => daemon.multiContextSetEnabled(workspace(), { id: "repo", enabled: true }), (e) => e.status === 503);
  } finally {
    if (prev === undefined) delete process.env.WINKIT_CONTEXT_OS;
    else process.env.WINKIT_CONTEXT_OS = prev;
  }
});
