import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import fast from "../vm/browser-fast.cjs";

const {
  compactSnapshotExpression,
  structuredContentExpression,
  formatCompactSnapshot,
  buildCompactDomSnapshot,
  buildRefMap,
  normalizeRef,
  resolveTarget,
  formatStructuredContent,
  extractStructuredContent,
  runBatchSteps,
  createDomPageAdapter,
} = fast;

function fakePage(overrides = {}) {
  const calls = [];
  const page = {
    calls,
    async click(selector, step) { calls.push(["click", selector, step]); },
    async fill(selector, text) { calls.push(["fill", selector, text]); },
    async press(key, selector) { calls.push(["press", key, selector]); },
    async select(selector, values) { calls.push(["select", selector, values]); },
    async waitForSelector(selector, opts) { calls.push(["waitForSelector", selector, opts]); },
    async waitMs(ms) { calls.push(["waitMs", ms]); },
  };
  return Object.assign(page, overrides);
}

test("in-page expressions are syntactically valid and embed options", () => {
  const compact = compactSnapshotExpression({ maxElements: 5, maxLabel: 20, note: 'a "quoted" value' });
  assert.doesNotThrow(() => new Function("return (" + compact + ")"));
  assert.match(compact, /maxElements/);
  assert.match(compact, /\\"quoted\\"/);
  const structured = structuredContentExpression({ maxChars: 123 });
  assert.doesNotThrow(() => new Function("return (" + structured + ")"));
  assert.match(structured, /maxChars/);
});

test("in-page compact collector runs self-contained against a fake DOM", () => {
  const rect = (x, y, w, h) => ({ x, y, width: w, height: h, top: y, left: x, right: x + w, bottom: y + h });
  const all = [];
  function makeEl({ tag = "div", attrs = {}, text = "", box = rect(0, 0, 10, 10), value, checked, disabled, id = "" }) {
    const attributes = Object.assign({}, attrs);
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value,
      checked,
      disabled,
      innerText: text,
      isContentEditable: attrs.contenteditable === "true",
      getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null),
      setAttribute: (name, v) => { attributes[name] = String(v); },
      removeAttribute: (name) => { delete attributes[name]; },
      hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attributes, name),
      getBoundingClientRect: () => box,
      closest: () => null,
    };
    all.push(el);
    return el;
  }
  const save = makeEl({ tag: "button", attrs: { "aria-label": "Save" }, box: rect(10, 10, 100, 30) });
  const email = makeEl({ tag: "input", attrs: { type: "text", placeholder: "Email" }, value: "abc", box: rect(0, 50, 200, 20) });
  const docs = makeEl({ tag: "a", attrs: { href: "/docs" }, text: "Docs", box: rect(0, 80, 40, 18) });
  const custom = makeEl({ tag: "div", attrs: { role: "button", tabindex: "0" }, text: "Custom", box: rect(0, 110, 60, 24) });
  makeEl({ tag: "div", text: "not interactive" });
  makeEl({ tag: "button", attrs: { "aria-label": "Hidden" }, box: rect(0, 0, 0, 0) });
  makeEl({ tag: "input", attrs: { type: "hidden" }, box: rect(0, 0, 10, 10) });
  const stale = makeEl({ tag: "div", attrs: { "data-winkit-ref": "e99" } });
  const candidates = [save, email, docs, custom, all[4], all[5], all[6]];
  const doc = {
    title: "Fake page",
    location: { href: "https://fake.test/" },
    activeElement: email,
    querySelectorAll: (selector) => selector === "[data-winkit-ref]" ? all.filter((el) => el.hasAttribute("data-winkit-ref")) : selector === "canvas" ? [] : candidates,
    querySelector: () => null,
    getElementById: () => null,
  };
  const win = {
    innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1,
    CSS: { escape: (s) => s },
    getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }),
  };
  // JSON round-trip normalizes cross-realm arrays/objects from the vm sandbox.
  const raw = JSON.parse(JSON.stringify(vm.runInNewContext(compactSnapshotExpression({ maxElements: 10 }), { document: doc, window: win })));
  assert.equal(raw.total, 4);
  assert.deepEqual(raw.elements.map((e) => [e.ref, e.role, e.name]), [
    ["e1", "button", "Save"],
    ["e2", "textbox", "Email"],
    ["e3", "link", "Docs"],
    ["e4", "button", "Custom"],
  ]);
  assert.equal(raw.elements[1].value, "abc");
  assert.equal(raw.elements[1].state.focused, true);
  assert.deepEqual(raw.elements[0].rect, { x: 10, y: 10, w: 100, h: 30 });
  assert.equal(stale.hasAttribute("data-winkit-ref"), false, "stale refs are cleared before reassignment");
  assert.equal(save.getAttribute("data-winkit-ref"), "e1");
});

test("compact snapshot renders refs, roles, labels, values, state and rounded rects", () => {
  const raw = {
    url: "https://example.test/dashboard",
    title: "Dashboard",
    viewport: { width: 1280, height: 720, dpr: 1 },
    canvas: 2,
    total: 3,
    elements: [
      { ref: "e1", tag: "button", role: "button", name: "Sign in", rect: { x: 10.4, y: 20.6, w: 100.2, h: 32.5 } },
      { ref: "e2", tag: "input", role: "textbox", name: "Email", value: "a@b.com", state: { required: true, focused: true }, rect: { x: 5, y: 60, w: 200, h: 30 } },
      { tag: "a", role: "link", name: "Docs", rect: { x: 0, y: 0, w: 40, h: 20 } },
    ],
  };
  const snap = formatCompactSnapshot(raw);
  assert.equal(snap.count, 3);
  assert.equal(snap.total, 3);
  assert.equal(snap.canvas, 2);
  assert.match(snap.text, /^url: https:\/\/example\.test\/dashboard/m);
  assert.match(snap.text, /title: Dashboard/);
  assert.match(snap.text, /viewport: 1280x720/);
  assert.match(snap.text, /canvas: 2/);
  assert.ok(snap.text.includes('@e1 button "Sign in" @10,21 100x33'), snap.text);
  assert.ok(snap.text.includes('@e2 textbox "Email" = "a@b.com" required focused @5,60 200x30'), snap.text);
  assert.ok(snap.text.includes('@e3 link "Docs" @0,0 40x20'), snap.text);
  assert.equal(snap.elements[2].ref, "@e3", "missing refs are assigned by position");
  assert.equal(snap.refMap["@e1"].selector, '[data-winkit-ref="e1"]');
  assert.equal(snap.refMap["@e3"].role, "link");
  assert.ok(!snap.text.includes("<button"), "no raw HTML leaks into the compact snapshot");
});

test("compact snapshot state tokens stay compact and unambiguous", () => {
  const raw = {
    elements: [
      { ref: "e1", tag: "input", role: "checkbox", name: "Remember", state: { checked: false } },
      { ref: "e2", tag: "button", role: "button", name: "Menu", state: { expanded: false, pressed: false } },
      { ref: "e3", tag: "input", role: "checkbox", name: "Mixed", state: { checked: "mixed" } },
      { ref: "e4", tag: "input", role: "checkbox", name: "On", state: { checked: true, disabled: true } },
      { ref: "e5", tag: "input", role: "textbox", name: "Password", sensitive: true },
    ],
  };
  const snap = formatCompactSnapshot(raw);
  assert.ok(snap.text.includes('@e1 checkbox "Remember" unchecked'), snap.text);
  assert.ok(snap.text.includes('@e2 button "Menu" collapsed not-pressed'), snap.text);
  assert.ok(snap.text.includes('@e3 checkbox "Mixed" mixed'), snap.text);
  assert.ok(snap.text.includes('@e4 checkbox "On" checked disabled'), snap.text);
  assert.ok(snap.text.includes('@e5 textbox "Password"'), snap.text);
});

test("multi-select values render as an array", () => {
  const snap = formatCompactSnapshot({
    elements: [{ ref: "e1", tag: "select", role: "listbox", name: "Country", value: ["us", "ca"], state: { multiple: true } }],
  });
  assert.ok(snap.text.includes('@e1 listbox "Country" = ["us", "ca"] multiple'), snap.text);
});

test("element cap keeps the token budget bounded and marks truncation", () => {
  const elements = Array.from({ length: 10 }, (_, i) => ({
    ref: "e" + (i + 1), tag: "button", role: "button", name: "Action " + i, rect: { x: i, y: i, w: 10, h: 10 },
  }));
  const snap = formatCompactSnapshot({ url: "https://x.test", total: 10, elements }, { maxElements: 3 });
  assert.equal(snap.count, 3);
  assert.equal(snap.total, 10);
  assert.match(snap.text, /elements: 3 of 10/);
  assert.ok(snap.text.includes("\u2026[+7 more elements]"), snap.text);
  assert.deepEqual(Object.keys(snap.refMap).sort(), ["@e1", "@e2", "@e3"]);
});

test("compact snapshot is several times smaller than raw HTML", () => {
  const elements = Array.from({ length: 12 }, (_, i) => ({
    ref: "e" + (i + 1), tag: "button", role: "button", name: "Action " + i, rect: { x: i * 10, y: i * 5, w: 80, h: 24 },
  }));
  const html = '<!doctype html><html><body><form id="checkout">' + elements.map((e, i) =>
    `<button type="submit" class="btn btn-primary rounded-lg shadow-md hover:bg-blue-700 focus:outline-none" data-testid="action-${i}" aria-label="${e.name}" style="padding: 12px 24px; margin: 8px; border-radius: 6px;">${e.name}</button>`
  ).join("") + "</form><script>window.__data = {huge: true};</script></body></html>";
  const snap = formatCompactSnapshot({ url: "https://x.test", title: "Demo", viewport: { width: 1280, height: 720 }, elements, total: elements.length });
  assert.ok(snap.text.length * 4 < html.length, `snapshot ${snap.text.length} chars vs html ${html.length}`);
});

test("normalizeRef and resolveTarget handle @refs, bare refs and CSS", () => {
  assert.equal(normalizeRef("e12"), "@e12");
  assert.equal(normalizeRef("@E3"), "@e3");
  assert.throws(() => normalizeRef("x1"), /ref must look like @e12/);
  assert.throws(() => normalizeRef("@e12345"), /ref must look like @e12/);

  const map = { "@e2": { selector: '[data-winkit-ref="e2"]' } };
  assert.equal(resolveTarget("@e2", map), '[data-winkit-ref="e2"]');
  assert.equal(resolveTarget("e2", map), '[data-winkit-ref="e2"]');
  assert.equal(resolveTarget("#main .row", map), "#main .row");
  assert.throws(() => resolveTarget("@e9", map), /unknown ref @e9/);
  assert.equal(resolveTarget("@e9", null), '[data-winkit-ref="e9"]');
  assert.throws(() => resolveTarget("", map), /target is required/);
});

test("buildRefMap is position-safe when refs are absent", () => {
  const map = buildRefMap([{ tag: "button", role: "button", name: "Go" }, { ref: "@e7", tag: "a", role: "link" }]);
  assert.deepEqual(Object.keys(map).sort(), ["@e1", "@e7"]);
  assert.equal(map["@e1"].selector, '[data-winkit-ref="e1"]');
});

test("buildCompactDomSnapshot injects the collector through page.evaluate", async () => {
  const raw = { url: "https://x.test", title: "T", viewport: { width: 800, height: 600 }, elements: [{ ref: "e1", tag: "button", role: "button", name: "Go" }], total: 1 };
  const seen = [];
  const page = { async evaluate(expr) { seen.push(expr); return raw; } };
  const snap = await buildCompactDomSnapshot(page, { maxElements: 5 });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /collectCompactDom/);
  assert.equal(snap.count, 1);
  assert.equal(snap.refMap["@e1"].name, "Go");
  await assert.rejects(() => buildCompactDomSnapshot({}, {}), /page\.evaluate is required/);
});

test("runBatchSteps executes every action in order and reports per-step results", async () => {
  const page = fakePage();
  const refMap = { "@e1": { selector: '[data-winkit-ref="e1"]' } };
  const result = await runBatchSteps([
    { action: "fill", target: "@e1", text: "hello" },
    { action: "click", target: "#go" },
    { action: "press", key: "Enter" },
    { action: "select", target: "select#country", values: ["us", "ca"] },
    { action: "wait_for_selector", target: ".modal", timeoutMs: 1500, state: "attached" },
    { action: "wait_ms", ms: 25 },
  ], page, { refMap });
  assert.equal(result.ok, true);
  assert.equal(result.aborted, false);
  assert.equal(result.executed, 6);
  assert.equal(result.total, 6);
  assert.ok(result.results.every((r) => r.ok));
  assert.deepEqual(page.calls, [
    ["fill", '[data-winkit-ref="e1"]', "hello"],
    ["click", "#go", { action: "click", target: "#go" }],
    ["press", "Enter", null],
    ["select", "select#country", ["us", "ca"]],
    ["waitForSelector", ".modal", { timeoutMs: 1500, state: "attached" }],
    ["waitMs", 25],
  ]);
});

test("runBatchSteps aborts on the first error and marks the rest skipped", async () => {
  const page = fakePage({ async click() { throw new Error("boom"); } });
  const result = await runBatchSteps([
    { action: "click", target: "#a" },
    { action: "fill", target: "#b", text: "never" },
    { action: "click", target: "#c" },
  ], page);
  assert.equal(result.ok, false);
  assert.equal(result.aborted, true);
  assert.equal(result.executed, 0);
  assert.equal(result.results[0].error, "boom");
  assert.equal(result.results[1].skipped, true);
  assert.equal(result.results[2].skipped, true);
  assert.equal(page.calls.length, 0);
});

test("abortOnError:false continues after a failure", async () => {
  const page = fakePage({ async click() { throw new Error("nope"); } });
  const result = await runBatchSteps([
    { action: "click", target: "#a" },
    { action: "fill", target: "#b", text: "kept going" },
  ], page, { abortOnError: false });
  assert.equal(result.ok, false);
  assert.equal(result.aborted, false);
  assert.equal(result.executed, 1);
  assert.equal(result.results[0].ok, false);
  assert.equal(result.results[1].ok, true);
  assert.deepEqual(page.calls, [["fill", "#b", "kept going"]]);
});

test("runBatchSteps validates input and reports step-level errors", async () => {
  const page = fakePage();
  await assert.rejects(() => runBatchSteps("nope", page), /steps must be an array/);
  await assert.rejects(() => runBatchSteps([], page), /steps must not be empty/);
  await assert.rejects(() => runBatchSteps([{ action: "click", target: "#a" }, { action: "click", target: "#b" }, { action: "click", target: "#c" }], page, { maxSteps: 2 }), /at most 2 steps/);

  const cases = [
    [{ action: "hover", target: "#a" }, /unknown action "hover"/],
    [{ action: "fill", target: "#a" }, /fill needs text/],
    [{ action: "select", target: "#a" }, /select needs value or values/],
    [{ action: "press" }, /press needs a key/],
    [{ action: "wait_ms", ms: -1 }, /non-negative ms/],
    [{ action: "wait_ms", ms: 500 }, /exceeds 10/, { maxWaitMs: 10 }],
    [{ action: "click", target: "#a" }, /missing click\(\)/, {}],
  ];
  for (const [step, pattern, opts] of cases) {
    const target = opts && Object.keys(opts).length === 0 && pattern.source.includes("missing") ? {} : page;
    const result = await runBatchSteps([step], target, opts || {});
    assert.equal(result.ok, false, JSON.stringify(step));
    assert.match(result.results[0].error, pattern, JSON.stringify(step));
  }
});

test("DOM page adapter builds safe expressions and surfaces misses", async () => {
  const seen = [];
  let next = { ok: true };
  const evaluate = async (expr) => { seen.push(expr); return next; };
  const adapter = createDomPageAdapter(evaluate, { delay: async () => {}, now: () => 0 });

  await adapter.click("#go");
  assert.match(seen[0], /document\.querySelector\("#go"\)/);
  assert.match(seen[0], /el\.click\(\)/);

  const tricky = 'he said "hi"\nline2';
  await adapter.fill("#name", tricky);
  assert.ok(seen[1].includes(JSON.stringify(tricky)), "fill text is JSON-escaped");
  assert.match(seen[1], /dispatchEvent\(new Event\('input'/);

  await adapter.select("#country", ["us", "ca"]);
  assert.match(seen[2], /\["us","ca"\]/);
  assert.match(seen[2], /opt\.selected/);

  await adapter.press("Enter", "#name");
  assert.match(seen[3], /querySelector\("#name"\)/);
  assert.match(seen[3], /requestSubmit/);

  await adapter.press("Escape", null);
  assert.match(seen[4], /document\.activeElement/);

  next = { miss: true };
  await assert.rejects(() => adapter.click("#missing"), /no element matches #missing/);
  assert.throws(() => createDomPageAdapter(null), /evaluate is required/);
});

test("waitForSelector polls deterministically and times out with the right delay schedule", async () => {
  const responses = [{ found: true, visible: false }, { found: true, visible: true }];
  let polls = 0;
  const delays = [];
  const adapter = createDomPageAdapter(async () => responses[Math.min(polls++, responses.length - 1)], {
    delay: async (ms) => { delays.push(ms); }, now: () => 0, pollMs: 50,
  });
  assert.deepEqual(await adapter.waitForSelector("#late", { timeoutMs: 1000 }), { ok: true, state: "visible" });
  assert.deepEqual(delays, [50]);

  let clock = 0;
  const timeouts = [];
  const slow = createDomPageAdapter(async () => ({ found: false, visible: false }), {
    delay: async (ms) => { timeouts.push(ms); clock += ms; }, now: () => clock, pollMs: 50,
  });
  await assert.rejects(() => slow.waitForSelector("#never", { timeoutMs: 120 }), /timed out after 120ms waiting for #never \(visible\)/);
  assert.deepEqual(timeouts, [50, 50, 20]);

  const hidden = createDomPageAdapter(async () => ({ found: false, visible: false }), { delay: async () => {}, now: () => 0 });
  assert.deepEqual(await hidden.waitForSelector("#gone", { timeoutMs: 0, state: "hidden" }), { ok: true, state: "hidden" });

  const waits = [];
  const waiter = createDomPageAdapter(async () => ({ ok: true }), { delay: async (ms) => { waits.push(ms); } });
  await waiter.waitMs(30);
  assert.deepEqual(waits, [30]);
});

test("structured content keeps everything when the budget is ample", () => {
  const raw = {
    url: "https://x.test/docs",
    title: "Docs",
    text: "Hello world\n\nSecond paragraph",
    tables: [{ caption: "Scores", headers: ["A", "B"], rows: [["1", "2"], ["3", "4"]] }],
    links: [{ text: "Docs", href: "https://x.test/docs" }],
  };
  const out = formatStructuredContent(raw, { maxChars: 10000 });
  assert.equal(out.text, raw.text);
  assert.equal(out.tables.length, 1);
  assert.deepEqual(out.tables[0].rows, [["1", "2"], ["3", "4"]]);
  assert.equal(out.links.length, 1);
  assert.deepEqual(out.truncated, { text: false, tables: false, links: false });
  assert.deepEqual(out.markers, []);
  assert.ok(out.budget.used <= out.budget.limit);
});

test("text-only content can use the whole budget", () => {
  const text = "y".repeat(100);
  const out = formatStructuredContent({ text }, { maxChars: 100 });
  assert.equal(out.text, text);
  assert.equal(out.truncated.text, false);
  assert.equal(out.budget.used, 100);
  const invalid = formatStructuredContent({ text: "short" }, { maxChars: "not-a-number" });
  assert.equal(invalid.budget.limit, 8000);
});

test("structured content enforces a strict total budget with truncation markers", () => {
  const raw = {
    url: "https://x.test/big",
    title: "Big",
    text: "x".repeat(500),
    tables: [{ caption: "cap", headers: ["h1", "h2"], rows: [["aaaa", "bbbb"], ["aaaa", "bbbb"], ["aaaa", "bbbb"]] }],
    links: [{ text: "Link", href: "https://example.test/very/long" }],
  };
  const out = formatStructuredContent(raw, { maxChars: 120 });
  assert.equal(out.budget.limit, 120);
  assert.equal(out.budget.used, 120);
  assert.equal(out.budget.remaining, 0);
  assert.equal(out.truncated.text, true);
  assert.equal(out.truncated.tables, true);
  assert.equal(out.truncated.links, true);
  assert.ok(out.text.endsWith("\u2026[truncated]"), out.text);
  assert.equal(out.text.length, 72);
  assert.equal(out.tables[0].rows.length, 2);
  assert.equal(out.tables[0].truncated, true);
  assert.equal(out.links[0].truncated, true);
  assert.equal(out.markers.length, 3);
  assert.match(out.markers[0], /440 chars omitted/);
});

test("structured content with a zero budget stays within budget", () => {
  const out = formatStructuredContent({
    text: "abc",
    tables: [{ headers: ["h"], rows: [["v"]] }],
    links: [{ text: "L", href: "https://x.test" }],
  }, { maxChars: 0 });
  assert.equal(out.budget.used, 0);
  assert.equal(out.budget.limit, 0);
  assert.equal(out.text, "");
  assert.deepEqual(out.tables, []);
  assert.deepEqual(out.links, []);
  assert.deepEqual(out.truncated, { text: true, tables: true, links: true });
});

test("extractStructuredContent runs the collector through page.evaluate", async () => {
  const raw = {
    url: "https://x.test", title: "T", text: "Readable body",
    tables: [{ caption: "", headers: ["H"], rows: [["v"]] }],
    links: [{ text: "Home", href: "https://x.test/" }],
  };
  const seen = [];
  const page = { async evaluate(expr) { seen.push(expr); return raw; } };
  const out = await extractStructuredContent(page, { maxChars: 500 });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /collectStructuredContent/);
  assert.equal(out.text, "Readable body");
  assert.equal(out.tables[0].rows.length, 1);
  assert.equal(out.links[0].href, "https://x.test/");
  await assert.rejects(() => extractStructuredContent(null, {}), /page\.evaluate is required/);
});

test("tracked VM sources contain no forbidden product names", () => {
  const forbidden = ["swarm" + "connect", "swarm" + "agents"];
  const files = ["browser-fast.cjs", "browser-mcp.cjs"].map((name) => path.resolve(import.meta.dirname, "..", "vm", name));
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8").toLowerCase();
    for (const term of forbidden) assert.equal(source.includes(term), false, path.basename(file) + " contains a forbidden term");
  }
});

/* ── snapshot diffing: re-snapshot after an action sends only the delta ── */
function fixturePage(mutate) {
  const els = [];
  const roles = ["link", "button", "textbox", "checkbox", "combobox"];
  for (let i = 0; i < 120; i++) {
    els.push({ ref: "e" + (i + 1), tag: "a", role: roles[i % 5], name: "Item " + i + " navigation entry",
      value: i % 5 === 2 ? "value-" + i : null, state: {}, rect: { x: 10 + i, y: 20 + i * 3, w: 180, h: 32 } });
  }
  if (mutate) mutate(els);
  return { url: "https://example.com/app", title: "App", viewport: { width: 1280, height: 800 }, total: els.length, elements: els };
}

test("diffCompactSnapshots: unchanged page diffs to a stub", () => {
  const a = formatCompactSnapshot(fixturePage());
  const b = formatCompactSnapshot(fixturePage());
  const d = fast.diffCompactSnapshots(a, b);
  assert.equal(d.changed, 0);
  assert.ok(d.text.length < a.text.length * 0.05, d.text.length + " vs " + a.text.length);
});

test("diffCompactSnapshots: one value change + one add + one remove", () => {
  const a = formatCompactSnapshot(fixturePage());
  const b = formatCompactSnapshot(fixturePage((els) => {
    els[2].value = "typed text";
    els.splice(10, 1);
    els.push({ ref: "e121", tag: "button", role: "button", name: "Submit order", value: null, state: {}, rect: { x: 5, y: 5, w: 120, h: 40 } });
  }));
  const d = fast.diffCompactSnapshots(a, b);
  assert.match(d.text, /~ .*typed text/);
  assert.match(d.text, /\+ .*Submit order/);
  assert.match(d.text, /- .*Item 10/);
  assert.ok(d.text.length < b.text.length * 0.15, d.text.length + " vs " + b.text.length);
});

test("diffCompactSnapshots: different URL refuses to diff", () => {
  const a = formatCompactSnapshot(fixturePage());
  const raw = fixturePage(); raw.url = "https://example.com/other";
  const d = fast.diffCompactSnapshots(a, formatCompactSnapshot(raw));
  assert.equal(d.diffable, false);
});

test("benchmark: 10-action session, full vs diff tokens (chars/4 estimate)", () => {
  let prev = formatCompactSnapshot(fixturePage());
  let fullChars = prev.text.length, diffChars = prev.text.length;
  for (let step = 1; step <= 10; step++) {
    const next = formatCompactSnapshot(fixturePage((els) => { els[2].value = "step " + step; els[7].state = { expanded: step % 2 === 0 }; }));
    fullChars += next.text.length;
    diffChars += fast.diffCompactSnapshots(prev, next).text.length;
    prev = next;
  }
  console.log("BENCH full=" + fullChars + "ch (~" + Math.round(fullChars / 4) + " tok) diff=" + diffChars + "ch (~" + Math.round(diffChars / 4) + " tok) saved=" + Math.round((1 - diffChars / fullChars) * 100) + "%");
  assert.ok(diffChars < fullChars * 0.25);
});
