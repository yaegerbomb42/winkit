import test from "node:test";
import assert from "node:assert/strict";

const capture = await import("../src/lib/procedureCapture.ts");
const playbooks = await import("../src/lib/playbooks.ts");
const launch = await import("../src/lib/playbookLaunch.ts");

const RUN = [
  { kind: "user", text: "Deploy the docs site and verify it loads" },
  { kind: "thought", text: "planning" },
  { kind: "bash", tag: "bash", text: "npm run build in /home/user/docs-site" },
  { kind: "bash", tag: "bash", text: "npm run build in /home/user/docs-site" },
  { kind: "bash", tag: "bash", text: "curl https://docs.example.com/health", err: true },
  { kind: "browser", tag: "browser", text: "open https://docs.example.com and check title" },
  { kind: "bash", tag: "bash", text: "node server.js --port :8080" },
  { kind: "assistant", text: "Done, site is live." },
];

test("distill: keeps successful tool steps, folds dupes, drops errors/thoughts", () => {
  const proc = capture.distillProcedure(RUN, { now: 1_700_000_000_000 });
  assert.ok(proc);
  assert.equal(proc.steps.length, 3);
  assert.match(proc.title, /Deploy the docs site/);
  assert.ok(!proc.steps.some((s) => s.includes("curl")), "errored step not recorded");
});

test("distill: parameterizes urls, paths and ports into typed fields with defaults", () => {
  const proc = capture.distillProcedure(RUN, { now: 1_700_000_000_000 });
  const types = proc.fields.map((f) => f.type).sort();
  assert.deepEqual(types, ["number", "text", "url"]);
  for (const field of proc.fields) {
    assert.ok(field.default !== undefined, `${field.key} keeps observed default`);
    assert.ok(proc.steps.some((s) => s.includes(`{{${field.key}}}`)), `${field.key} bound in a step`);
  }
  assert.ok(!proc.steps.join(" ").includes("docs.example.com"), "literal URL replaced by placeholder");
});

test("distill: secret-shaped strings are redacted before storage", () => {
  const proc = capture.distillProcedure(
    [
      { kind: "user", text: "call the api" },
      { kind: "bash", tag: "bash", text: "curl -H 'Authorization: Bearer abcdefghijklmnop' https://api.example.com" },
      { kind: "bash", tag: "bash", text: "export api_key=supersecretvalue && npm test" },
    ],
    { now: 1_700_000_000_000 },
  );
  const blob = JSON.stringify(proc);
  assert.ok(!blob.includes("abcdefghijklmnop") && !blob.includes("supersecretvalue"), "no secret material stored");
  assert.match(blob, /redacted-secret/);
});

test("distill: too little tool work returns null", () => {
  assert.equal(capture.distillProcedure([{ kind: "user", text: "hi" }, { kind: "assistant", text: "hello" }]), null);
  assert.equal(capture.distillProcedure([{ kind: "bash", tag: "bash", text: "ls" }]), null);
});

test("replay: captured procedure lists, validates and compiles via playbook path", () => {
  const proc = capture.distillProcedure(RUN, { now: 1_700_000_000_001 });
  const storage = {
    map: new Map(),
    getItem(k) { return this.map.get(k) ?? null; },
    setItem(k, v) { this.map.set(k, v); },
  };
  capture.saveCapturedProcedure(proc, storage);
  assert.ok(playbooks.listPlaybooks().some((p) => p.id === proc.id), "listed alongside catalog");
  assert.equal(capture.loadCapturedProcedures(storage).length, 1, "persisted");
  assert.equal(capture.registerStoredProcedures(storage), 1);

  const request = launch.prepareProcedureLaunch(proc, {});
  assert.equal(request.playbookId, proc.id);
  assert.match(request.prompt, /docs\.example\.com/, "defaults substituted into brief");
  assert.match(request.prompt, /not as pre-approved commands/, "replay safety framing present");
  assert.equal(request.authority, "workspace-auto");

  const rebound = launch.prepareProcedureLaunch(proc, { [proc.fields.find((f) => f.type === "url").key]: "https://staging.example.com" });
  assert.match(rebound.prompt, /staging\.example\.com/, "rebound values substitute");
  assert.throws(() => launch.prepareProcedureLaunch(proc, { [proc.fields.find((f) => f.type === "url").key]: "not a url" }), /Invalid values/);
});

test("registry: captured procedure cannot shadow a catalog playbook", () => {
  const catalog = playbooks.PLAYBOOKS[0];
  const added = playbooks.registerCapturedPlaybooks([{ ...catalog, title: "Shadow attempt" }]);
  assert.equal(added, 0);
  assert.equal(playbooks.findPlaybook(catalog.id).title, catalog.title);
});

test("storage: corrupt payloads load as empty", () => {
  const storage = { getItem: () => "{ not json", setItem() {} };
  assert.deepEqual(capture.loadCapturedProcedures(storage), []);
  const storage2 = { getItem: () => JSON.stringify([{ id: "nope" }, null]), setItem() {} };
  assert.deepEqual(capture.loadCapturedProcedures(storage2), []);
});
