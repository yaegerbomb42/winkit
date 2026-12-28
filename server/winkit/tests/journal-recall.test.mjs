// Journal recall: inverted index + BM25-ish ranking over journal events.
// Core contract: add({id,text,ts}) / search(q) -> [{id,snippet,score}],
// stopwords dropped, contiguous-phrase boost, and a rare fact buried in
// 150 routine entries recalled into the top 3.
import test from "node:test";
import assert from "node:assert/strict";
import {
  JournalRecall,
  createJournalRecall,
  tokenize,
  STOPWORDS,
} from "../daemon/core/journal-recall.mjs";

const ev = (id, text, ts = 0) => ({ id, text, ts });

test("add + search returns id/snippet/score, best first, case-insensitive", () => {
  const jr = new JournalRecall();
  jr.add(ev("a", "The Ember lantern glowed on the porch", 100));
  jr.add(ev("b", "A quiet bicycle leaned against the fence", 200));
  jr.add(ev("c", "Ember embers everywhere, said the lantern keeper", 300));

  const hits = jr.search("EMBER lantern");
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].id, "a", "shorter doc matching both terms (as a phrase) outranks the longer one");
  for (const h of hits) {
    assert.equal(typeof h.id, "string");
    assert.equal(typeof h.snippet, "string");
    assert.ok(h.snippet.length > 0);
    assert.equal(typeof h.score, "number");
    assert.ok(Number.isFinite(h.score) && h.score > 0);
  }
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score);
  assert.ok(hits[0].snippet.toLowerCase().includes("ember"));
});

test("BM25 length normalisation: short focused doc beats long doc with same tf", () => {
  const jr = createJournalRecall([
    ev("short", "quokka", 1),
    ev("long", "quokka " + "filler ".repeat(40), 2),
  ]);
  const hits = jr.search("quokka");
  assert.deepEqual(hits.map((h) => h.id), ["short", "long"]);
  assert.ok(hits[0].score > hits[1].score);
});

test("BM25 term frequency: repeated term beats single occurrence at equal length", () => {
  const jr = createJournalRecall([
    ev("once", "ember alpha beta gamma delta epsilon", 1),
    ev("thrice", "ember ember ember alpha beta gamma", 2),
  ]);
  const hits = jr.search("ember");
  assert.deepEqual(hits.map((h) => h.id), ["thrice", "once"]);
});

test("phrase boost: contiguous phrase beats the same terms scattered", () => {
  const jr = createJournalRecall([
    ev("scattered", "alpha gamma beta delta", 2),
    ev("contiguous", "alpha beta gamma delta", 1),
  ]);
  const hits = jr.search("alpha beta gamma");
  assert.equal(hits.length, 2);
  assert.equal(hits[0].id, "contiguous");
  assert.ok(hits[0].score > hits[1].score, "phrase boost must separate equal-BM25 docs");
  // Same term frequencies and lengths => identical BM25; the gap is pure boost.
  assert.ok(Math.abs(hits[0].score / hits[1].score - 2) < 1e-9);
  // The scattered doc is still recallable, just ranked below the phrase hit.
  assert.equal(hits[1].id, "scattered");
});

test("stopwords: dropped from index and query; stopword-only query matches nothing", () => {
  const jr = createJournalRecall([
    ev("a", "the ember and the lantern", 1),
    ev("b", "the bicycle of the fence", 2),
  ]);
  assert.deepEqual(jr.search("the and of to"), []);
  assert.deepEqual(jr.search(""), []);
  assert.deepEqual(jr.search("   "), []);
  assert.deepEqual(tokenize("the red fox and a hen"), ["red", "fox", "hen"]);
  assert.ok(STOPWORDS.has("the") && STOPWORDS.has("and"));
  const hits = jr.search("the ember");
  assert.deepEqual(hits.map((h) => h.id), ["a"]);
});

test("snippet: excerpt around the match, bounded, windowed on long text", () => {
  const jr = new JournalRecall();
  const body = "padding ".repeat(30) + "the kestrel dove at dawn " + "trailing ".repeat(30);
  jr.add(ev("x", body, 1));
  jr.add(ev("y", "kestrel", 2));
  const x = jr.search("kestrel").find((h) => h.id === "x");
  assert.ok(x);
  assert.ok(x.snippet.toLowerCase().includes("kestrel"));
  assert.ok(x.snippet.length <= 200, `snippet bounded, got ${x.snippet.length}`);
  assert.ok(x.snippet.startsWith("…") && x.snippet.endsWith("…"));
  // Short text is snippeted whole (whitespace-normalised).
  const yHit = jr.search("kestrel").find((h) => h.id === "y");
  assert.equal(yHit.snippet, "kestrel");
});

test("duplicate id replaces the old entry (old terms no longer found)", () => {
  const jr = new JournalRecall();
  jr.add(ev("a", "old unique zebra", 1));
  jr.add(ev("a", "new unique yak", 2));
  assert.equal(jr.size, 1);
  assert.deepEqual(jr.search("zebra"), []);
  assert.deepEqual(jr.search("yak").map((h) => h.id), ["a"]);
  assert.equal(jr.get("a").text, "new unique yak");
  assert.equal(jr.get("a").ts, 2);
});

test("remove / clear / has, and numeric ids round-trip", () => {
  const jr = createJournalRecall([ev(1, "ember one", 1), ev(2, "ember two", 2)]);
  assert.equal(jr.size, 2);
  assert.ok(jr.has(1));
  assert.equal(jr.remove(1), true);
  assert.equal(jr.remove(1), false);
  assert.deepEqual(jr.search("ember").map((h) => h.id), [2]);
  jr.clear();
  assert.equal(jr.size, 0);
  assert.deepEqual(jr.search("ember"), []);
});

test("limit: default 10, object and bare-number forms, zero returns nothing", () => {
  const jr = new JournalRecall();
  for (let i = 0; i < 25; i++) jr.add(ev(`d${i}`, `common entry number${i} ember`, i));
  assert.equal(jr.search("ember").length, 10);
  assert.equal(jr.search("ember", { limit: 3 }).length, 3);
  assert.equal(jr.search("ember", 2).length, 2);
  assert.equal(jr.search("ember", { topK: 4 }).length, 4);
  assert.deepEqual(jr.search("ember", 0), []);
});

test("ties break deterministically: newer ts first", () => {
  const jr = createJournalRecall([
    ev("old", "identical ember text", 100),
    ev("new", "identical ember text", 200),
  ]);
  assert.deepEqual(jr.search("ember").map((h) => h.id), ["new", "old"]);
});

test("incremental add: events added after construction are searchable without a rebuild", () => {
  const jr = new JournalRecall([ev("seed", "routine morning walk", 1)]);
  assert.deepEqual(jr.search("quasar").map((h) => h.id), []);
  jr.add(ev("late", "the quasar lantern was carried home", 2));
  assert.deepEqual(jr.search("quasar lantern").map((h) => h.id), ["late"]);
  jr.addAll([ev("later", "quasar paperwork filed at noon", 3)]);
  assert.deepEqual(
    jr.search("quasar", { limit: 10 }).map((h) => h.id).sort(),
    ["late", "later"],
  );
  // ISO-string ts values also break ties, newer first.
  const byDate = createJournalRecall([
    ev("jan", "identical ember text", "2026-01-01T00:00:00Z"),
    ev("dec", "identical ember text", "2026-12-01T00:00:00Z"),
  ]);
  assert.deepEqual(byDate.search("ember").map((h) => h.id), ["dec", "jan"]);
});

test("validation: bad events and bad queries throw TypeError", () => {
  const jr = new JournalRecall();
  assert.throws(() => jr.add(null), TypeError);
  assert.throws(() => jr.add({ text: "no id" }), TypeError);
  assert.throws(() => jr.add({ id: "", text: "empty id" }), TypeError);
  assert.throws(() => jr.add({ id: "a", text: 42 }), TypeError);
  assert.throws(() => jr.addAll("not-an-array"), TypeError);
  assert.throws(() => jr.search(42), TypeError);
  assert.throws(() => new JournalRecall({ b: 2 }), TypeError);
});

test("fact among 150 routine entries is recalled into the top 3", () => {
  const topics = ["harbor", "orchard", "ledger", "meadow", "workshop", "garden", "archive", "station"];
  const actions = ["inspection", "rotation", "counting", "cleaning", "planning", "review"];
  const jr = new JournalRecall();
  for (let i = 0; i < 150; i++) {
    const topic = topics[i % topics.length];
    const action = actions[(i * 7) % actions.length];
    // Every 10th routine entry even mentions archive+passphrase, so the
    // target has to win on its rare terms, not merely on topic overlap.
    const generic = i % 10 === 0 ? " archive passphrase rotation procedure" : "";
    jr.add(ev(
      `entry-${i}`,
      `routine ${action} of the ${topic} completed entry${i} weekly note${generic}`,
      1_700_000_000_000 + i,
    ));
  }
  const factId = "entry-97";
  jr.add(ev(
    factId,
    "the blue kestrel archive passphrase is marble4721, stored in the hallway drawer",
    1_700_000_000_097,
  ));
  assert.equal(jr.size, 150, "re-adding entry-97 replaces its routine text, not a 151st doc");

  const top3 = jr.search("kestrel archive passphrase marble4721", { limit: 3 });
  assert.equal(top3.length, 3);
  assert.ok(
    top3.map((h) => h.id).includes(factId),
    `fact must be in top3, got ${top3.map((h) => h.id).join(", ")}`,
  );
  assert.equal(top3[0].id, factId, "rare-term fact should rank first");
  assert.ok(top3[0].snippet.toLowerCase().includes("kestrel"));
  assert.ok(top3[0].score > top3[1].score);
});
