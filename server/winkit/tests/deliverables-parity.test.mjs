import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import { DeliverableStore, DeliverableError, runOutputText } from "../daemon/runs/deliverables.mjs";
import { parseDocument } from "../daemon/tools/docs.mjs";

test("deliverables: brief/doc/deck/sheet/site/pdf generated, receipt-linked, reopen-verified", () => {
  const work = tmp("winkit-deliv-");
  const store = new DeliverableStore(work);
  const sections = [{ heading: "Summary", body: "All systems nominal." }, { heading: "Risks", body: "None open." }];
  const brief = store.create({ kind: "brief", title: "Morning Brief", sections, runId: "run-123" });
  assert.match(brief.id, /^dv-[0-9a-f]{16}$/);
  assert.equal(brief.runId, "run-123");
  assert.equal(brief.verified, true);
  assert.ok(brief.bytes > 0 && /^[0-9a-f]{64}$/.test(brief.sha256));
  assert.match(fs.readFileSync(path.join(work, "deliverables", brief.fileName), "utf8"), /Morning Brief/);

  const doc = store.create({ kind: "doc", title: "Report", sections });
  const docParsed = parseDocument(fs.readFileSync(path.join(work, "deliverables", doc.fileName)), doc.fileName);
  assert.match(docParsed.text, /All systems nominal/);

  const deck = store.create({ kind: "deck", title: "Deck", sections });
  assert.ok(deck.fileName.endsWith(".pptx") && deck.verified);
  const sheet = store.create({ kind: "sheet", title: "Costs", rows: [["item", "usd"], ["compute", "3"]] });
  const sheetParsed = parseDocument(fs.readFileSync(path.join(work, "deliverables", sheet.fileName)), sheet.fileName);
  assert.match(sheetParsed.text, /compute/);
  const pdf = store.create({ kind: "pdf", title: "Note", content: "hello pdf" });
  assert.ok(pdf.fileName.endsWith(".pdf") && pdf.verified);

  const site = store.create({ kind: "site", title: "<script>alert(1)</script>", content: "Welcome <b>friend</b>" });
  const html = fs.readFileSync(path.join(work, "deliverables", site.fileName), "utf8");
  assert.equal(html.includes("<script>alert(1)</script>"), false, "site title escaped");
  assert.match(html, /&lt;script&gt;/);

  const listed = store.list();
  assert.equal(listed.length, 6);
  assert.equal(listed[0].downloadUrl, "/deliverables/" + listed[0].id + "/download");
  const got = store.get(brief.id);
  assert.equal(got.fileName, brief.fileName);
  assert.equal(store.get("dv-0000000000000000"), null);
  // Index survives restart.
  assert.equal(new DeliverableStore(work).list().length, 6);
});

test("deliverables: validation + path safety", () => {
  const work = tmp("winkit-deliv-");
  const store = new DeliverableStore(work);
  assert.throws(() => store.create({ kind: "video", title: "x", content: "y" }), DeliverableError);
  assert.throws(() => store.create({ kind: "brief", title: "", content: "y" }), DeliverableError);
  assert.throws(() => store.create({ kind: "brief", title: "x" }), DeliverableError, "no content/sections/rows");
  assert.throws(() => store.create({ kind: "sheet", title: "x", rows: "nope" }), DeliverableError);
  const evil = store.create({ kind: "brief", title: "../../etc/passwd", content: "hi" });
  assert.equal(evil.fileName.includes("/"), false);
  assert.ok(fs.existsSync(path.join(work, "deliverables", evil.fileName)));
});

test("runOutputText: result frame wins, else last assistant text", () => {
  assert.equal(runOutputText([
    { type: "assistant", message: { content: [{ type: "text", text: "draft" }] } },
    { type: "result", result: "final answer" },
  ]), "final answer");
  assert.equal(runOutputText([
    { type: "assistant", message: { content: [{ type: "text", text: "one" }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "x" }, { type: "text", text: "two" }] } },
  ]), "two");
  assert.equal(runOutputText([]), "");
  assert.equal(runOutputText(null), "");
});

// ── HTTP wiring ──
const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-deliv-home-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

test("HTTP deliverables: create/list/download auth-scoped, unknown runId honest 404", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  assert.equal((await fetch(BASE + "/deliverables")).status, 401);
  const created = await fetch(BASE + "/deliverables", {
    method: "POST", headers: auth,
    body: JSON.stringify({ kind: "brief", title: "Status Brief", sections: [{ heading: "Now", body: "Shipping." }] }),
  });
  assert.equal(created.status, 201);
  const { deliverable } = await created.json();
  assert.equal(deliverable.verified, true);

  const list = await (await fetch(BASE + "/deliverables", { headers: auth })).json();
  assert.equal(list.deliverables.length, 1);

  const dl = await fetch(BASE + deliverable.downloadUrl, { headers: auth });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get("content-disposition") || "", /attachment/);
  assert.match(await dl.text(), /Shipping\./);
  assert.equal((await fetch(BASE + deliverable.downloadUrl)).status, 401);

  const fromRun = await fetch(BASE + "/deliverables", {
    method: "POST", headers: auth,
    body: JSON.stringify({ kind: "brief", title: "From Run", runId: "run-does-not-exist" }),
  });
  assert.equal(fromRun.status, 404, "unknown run never fabricates a deliverable");
});
