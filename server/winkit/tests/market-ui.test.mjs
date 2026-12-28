import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectEvents, withPrompts } from "../src/lib/trajectory.ts";
import { groupStream } from "../src/lib/runTrace.ts";
import { about, customFrom, money, strongerLane, whoPays } from "../src/lib/market.ts";
import { parseSettlement } from "../src/lib/settlement.ts";
import { parseLimits, pathForRun } from "../src/lib/runLimits.ts";

const settlement = { quoteId: "q", outcome: "verified", outcomeLabel: "Verified Pass", chargedUsd: 0, returnedUsd: 0, predicted: {}, actual: {} };

test("a reopened task shows what was asked, what was added mid-run, and the receipt, in order", () => {
  const runs = [{ id: "r1", prompt: "first", startedAt: "2026-12-27T10:00:00Z" }, { id: "r2", prompt: "second", startedAt: null }];
  const ev = (runId, seq, payload) => ({ runId, seq, payload: { seq, ...payload } });
  const p = projectEvents(runs, [
    ev("r1", 1, { type: "winkit", event: "message:queued", text: "make it blue" }),
    ev("r1", 2, { type: "winkit", event: "market:settled", settlement }),
    ev("r2", 1, { type: "assistant", message: { id: "m", content: [{ type: "text", text: "done" }] } }),
  ], {});
  const h = withPrompts(runs, p.entries);
  assert.deepEqual(h.map((e) => [e.text, !!e.aside]), [["first", false], ["make it blue", true], ["Verified Pass", false], ["second", false], ["done", false]]);
  assert.equal(h[0].at, Date.parse(runs[0].startedAt));
  assert.equal("at" in h[3], false, "an unknown time stays unknown");
  assert.deepEqual(groupStream(h).map((b) => b.type), ["entry", "entry", "entry", "entry", "entry"]);
});

test("a malformed receipt is ignored, not drawn", () => {
  for (const v of [null, 1, {}, { outcomeLabel: "x" }]) assert.equal(parseSettlement(v), null);
  assert.equal(parseSettlement(settlement), settlement);
});

test("each option says who pays", () => {
  const o = { mode: "byok", available: true, free: false, title: "Claude", providerCostUsd: 0.65, reason: null, quota: null };
  assert.match(whoPays(o), /Your key\. Claude bills you about \$0\.65/);
  assert.match(whoPays({ ...o, providerCostUsd: null }), /no price we can cite/);
  assert.match(whoPays({ ...o, mode: "local", free: true }), /Your machine/);
  assert.equal(whoPays({ ...o, mode: "hosted", available: false, reason: "Not open yet" }), "Not open yet");
  assert.deepEqual([money(0), money(0.004), money(1.5), about(30), about(1350)], ["$0", "$0.0040", "$1.50", "~1 min", "~23 min"]);
  assert.deepEqual(["balanced", "max"].map(strongerLane), ["thorough", "max"]);
});

test("the dials seed the offer, and control stays unset until someone chooses it", () => {
  assert.deepEqual(customFrom(parseLimits(null)), { minutes: 30 });
  assert.deepEqual(customFrom(parseLimits('{"usd":5,"autonomy":"full"}')), { minutes: 30, capUsd: 5, autonomy: "full" });
  assert.equal(pathForRun(parseLimits('{"autonomy":"root"}')).autonomy, "external-ask");
});

test("the receipt table has a column header for every column", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/components/app/Quotes.tsx"), "utf8");
  const table = src.slice(src.indexOf("<table>"), src.indexOf("</table>"));
  const head = table.slice(table.indexOf("<thead>"), table.indexOf("</thead>"));
  assert.match(head, /<th scope="col">[\s\S]*Item[\s\S]*<\/th>/);
  assert.match(head, /<th scope="col">Predicted<\/th>/);
  assert.match(head, /<th scope="col">Actual<\/th>/);
  assert.doesNotMatch(head, /<td[\s/>]/);
});
