import test from "node:test";
import assert from "node:assert/strict";

// Why timeline: Mind drawer "Why" tab renders decision evidence ONLY from
// the GET /dashboard/state view model — routing reason verbatim, receipt
// verdict/marks (UNCERTAIN stays amber, never pass), needs-you, context
// plugs, phase/truncation. Nothing is invented; no run = honest empty.
const w = await import("../src/lib/whyTimeline.ts");

const view = (extra = {}) => ({
  hasRun: true,
  phase: "Proof",
  groups: [{ phase: "Plan", count: 2 }, { phase: "Proof", count: 3 }],
  totalSteps: 42,
  truncatedLabel: "showing last 5 of 42 steps",
  needsYou: [{ kind: "approval", label: "Approval · bash", detail: "needs a tap" }],
  routing: { model: "some-model", line: "picked for tool use", source: "brain" },
  receipt: {
    verdict: "UNCERTAIN",
    marks: [
      { label: "integrity", state: "pass", note: null },
      { label: "verification", state: "UNCERTAIN", note: "no checker ran" },
      { label: "contract", state: "fail", note: "missing artifact" },
    ],
    artifactsCount: 2,
  },
  plugs: {
    available: true, sourceLabel: "live", enabled: 3, total: 5,
    residentTokens: 12000, budgetTokens: 20000, capUsedPct: 60,
  },
  ...extra,
});

test("no-run / null view: empty entries with an honest reason, never invented", () => {
  for (const v of [null, undefined, view({ hasRun: false })]) {
    const out = w.buildWhyEntries(v);
    assert.deepEqual(out.entries, []);
    assert.ok(typeof out.emptyReason === "string" && out.emptyReason.length > 0);
  }
});

test("routing: model + reason line + source verbatim", () => {
  const { entries } = w.buildWhyEntries(view());
  const r = entries.find((e) => e.kind === "routing");
  assert.ok(r);
  assert.match(r.title, /some-model/);
  assert.match(r.detail, /picked for tool use/);
  assert.match(r.detail, /brain/);
});

test("routing: unrecorded model says so, daemon note kept verbatim", () => {
  const { entries } = w.buildWhyEntries(view({
    routing: { model: null, line: "no routing reason recorded", source: null },
  }));
  const r = entries.find((e) => e.kind === "routing");
  assert.match(r.title + r.detail, /not recorded|unrecorded/i);
  assert.match(r.detail, /no routing reason recorded/);
  assert.equal(r.tone, "amber");
});

test("receipt: verdict + each mark, UNCERTAIN is amber never pass", () => {
  const { entries } = w.buildWhyEntries(view());
  const verdict = entries.find((e) => e.kind === "receipt");
  assert.match(verdict.title + verdict.detail, /UNCERTAIN/);
  assert.equal(verdict.tone, "amber");
  const marks = entries.filter((e) => e.kind === "mark");
  assert.equal(marks.length, 3);
  assert.equal(marks.find((m) => /integrity/.test(m.title)).tone, "pass");
  assert.equal(marks.find((m) => /verification/.test(m.title)).tone, "amber");
  assert.equal(marks.find((m) => /contract/.test(m.title)).tone, "fail");
  assert.match(marks.find((m) => /verification/.test(m.title)).detail, /no checker ran/);
});

test("receipt: Verified is pass, Failed is fail", () => {
  const ok = w.buildWhyEntries(view({ receipt: { verdict: "Verified", marks: [], artifactsCount: 0 } }));
  assert.equal(ok.entries.find((e) => e.kind === "receipt").tone, "pass");
  const bad = w.buildWhyEntries(view({ receipt: { verdict: "Failed", marks: [], artifactsCount: 0 } }));
  assert.equal(bad.entries.find((e) => e.kind === "receipt").tone, "fail");
});

test("needs-you items become amber entries with detail", () => {
  const { entries } = w.buildWhyEntries(view());
  const n = entries.filter((e) => e.kind === "needs-you");
  assert.equal(n.length, 1);
  assert.match(n[0].title, /Approval · bash/);
  assert.match(n[0].detail, /needs a tap/);
  assert.equal(n[0].tone, "amber");
});

test("plugs: enabled/total, resident/budget tokens, cap percent", () => {
  const { entries } = w.buildWhyEntries(view());
  const p = entries.find((e) => e.kind === "plugs");
  assert.ok(p);
  assert.match(p.title + p.detail, /3\/5|3 of 5/);
  assert.match(p.detail, /12,?000/);
  assert.match(p.detail, /20,?000/);
  assert.match(p.detail, /60%/);
});

test("phase entry carries total steps and the truncation label verbatim", () => {
  const { entries } = w.buildWhyEntries(view());
  const ph = entries.find((e) => e.kind === "phase");
  assert.match(ph.title + ph.detail, /Proof/);
  assert.match(ph.detail, /42/);
  assert.match(ph.detail, /showing last 5 of 42 steps/);
});

test("missing routing/receipt render nothing invented for them", () => {
  const { entries } = w.buildWhyEntries(view({ routing: null, receipt: null, needsYou: [] }));
  assert.equal(entries.find((e) => e.kind === "routing"), undefined);
  assert.equal(entries.find((e) => e.kind === "receipt"), undefined);
  assert.ok(entries.length > 0); // phase + plugs still real
});

test("filter: case-insensitive over title, detail, kind; blank returns all", () => {
  const { entries } = w.buildWhyEntries(view());
  assert.deepEqual(w.filterWhyEntries(entries, ""), entries);
  assert.deepEqual(w.filterWhyEntries(entries, "  "), entries);
  assert.ok(w.filterWhyEntries(entries, "UNCERTAIN").length >= 2);
  assert.equal(w.filterWhyEntries(entries, "some-model").length, 1);
  assert.ok(w.filterWhyEntries(entries, "routing").length >= 1);
  assert.deepEqual(w.filterWhyEntries(entries, "zzz-no-match"), []);
});
