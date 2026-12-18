// Notes Vault CRUD, bucket, files/storage, universal KV store, cal objects.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers/server.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv.stop(); });

// --- Notes Vault -----------------------------------------------------------

test("GET /api/notes returns a bare array seeded with the welcome note", async () => {
  const r = await srv.req("/api/notes");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json));
  const seed = r.json.find((n) => n.id === "n-boot-1");
  assert.ok(seed, "seed note n-boot-1 present");
  assert.equal(seed.workspace, "regular");
  assert.match(seed.content, /Notes Vault/);
});

test("POST /api/notes creates and returns the note directly (201, note-* id)", async () => {
  const r = await srv.req("/api/notes", {
    method: "POST",
    body: { content: "hello vault", workspace: "regular" },
  });
  assert.equal(r.status, 201);
  assert.match(r.json.id, /^note-/);
  assert.equal(r.json.content, "hello vault");
  assert.equal(r.json.workspace, "regular");
  assert.ok(!Number.isNaN(Date.parse(r.json.createdAt)));
  assert.ok(!Number.isNaN(Date.parse(r.json.updatedAt)));

  // Visible in the default workspace listing, newest first.
  const list = await srv.req("/api/notes");
  assert.equal(list.json[0].id, r.json.id);

  // And hidden from other workspaces; workspace filter is exact.
  const other = await srv.req("/api/notes?workspace=experiments");
  assert.ok(Array.isArray(other.json));
  assert.ok(!other.json.some((n) => n.id === r.json.id));

  const created = await srv.req("/api/notes", {
    method: "POST",
    body: { content: "lab note", workspace: "experiments" },
  });
  assert.equal(created.status, 201);
  const filtered = await srv.req("/api/notes?workspace=experiments");
  assert.deepEqual(filtered.json.map((n) => n.id), [created.json.id]);
});

test("POST /api/notes defaults content='' and workspace='regular'", async () => {
  const r = await srv.req("/api/notes", { method: "POST", body: {} });
  assert.equal(r.status, 201);
  assert.equal(r.json.content, "");
  assert.equal(r.json.workspace, "regular");
});

test("PATCH /api/notes/:id merges the body, bumps updatedAt and preserves id", async () => {
  const created = await srv.req("/api/notes", { method: "POST", body: { content: "before" } });
  assert.equal(created.status, 201);
  const patched = await srv.req(`/api/notes/${created.json.id}`, {
    method: "PATCH",
    body: { content: "after", id: "must-not-stick" },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.id, created.json.id);
  assert.equal(patched.json.content, "after");
  assert.ok(Date.parse(patched.json.updatedAt) >= Date.parse(created.json.updatedAt));

  const missing = await srv.req("/api/notes/note-does-not-exist", {
    method: "PATCH",
    body: { content: "x" },
  });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.json, { error: "Not found" });
});

test("DELETE /api/notes/:id removes the note and always answers {ok:true}", async () => {
  const created = await srv.req("/api/notes", { method: "POST", body: { content: "ephemeral" } });
  const del = await srv.req(`/api/notes/${created.json.id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { ok: true });

  const list = await srv.req("/api/notes");
  assert.ok(!list.json.some((n) => n.id === created.json.id));

  // Deleting an unknown id is still a 200 (filter-based delete, no lookup).
  const delAgain = await srv.req(`/api/notes/${created.json.id}`, { method: "DELETE" });
  assert.equal(delAgain.status, 200);
  assert.deepEqual(delAgain.json, { ok: true });
});

test("GET /api/notes/:id is not a route (only PATCH/DELETE exist on the item path)", async () => {
  const r = await srv.req("/api/notes/n-boot-1");
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { error: "Not found" });
});

// --- Bucket ----------------------------------------------------------------

test("bucket starts empty; POST creates an item and returns {item, items} (201)", async () => {
  const empty = await srv.req("/api/bucket");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { items: [] });

  const r = await srv.req("/api/bucket", {
    method: "POST",
    body: { title: "See aurora", done: false },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.item.title, "See aurora");
  assert.equal(r.json.item.done, false);
  assert.ok(r.json.item.id.length >= 8);
  assert.ok(!Number.isNaN(Date.parse(r.json.item.createdAt)));
  assert.equal(r.json.items[0].id, r.json.item.id);

  const list = await srv.req("/api/bucket");
  assert.equal(list.json.items.length, 1);
});

test("bucket PATCH merges (404 on unknown id) and DELETE removes ({ok:true})", async () => {
  const created = await srv.req("/api/bucket", { method: "POST", body: { title: "orig" } });
  const id = created.json.item.id;

  const patched = await srv.req(`/api/bucket/${id}`, {
    method: "PATCH",
    body: { done: true, id: "must-not-stick" },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.item.id, id);
  assert.equal(patched.json.item.done, true);
  assert.equal(patched.json.item.title, "orig");

  const missing = await srv.req("/api/bucket/no-such-id", { method: "PATCH", body: { done: true } });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.json, { error: "Not found" });

  const del = await srv.req(`/api/bucket/${id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { ok: true });
  const delAgain = await srv.req(`/api/bucket/${id}`, { method: "DELETE" });
  assert.equal(delAgain.status, 200);
  assert.deepEqual(delAgain.json, { ok: true });
});

// --- Files & storage --------------------------------------------------------

test("GET /api/storage reports a fixed 10 GiB quota envelope", async () => {
  const r = await srv.req("/api/storage");
  assert.equal(r.status, 200);
  assert.equal(r.json.totalBytes, 10 * 1024 * 1024 * 1024);
  assert.ok(r.json.usedBytes > 0);
  assert.equal(r.json.availableBytes, r.json.totalBytes - r.json.usedBytes);
  assert.equal(r.json.percent, 1);
});

test("files: GET starts empty per workspace; POST registers a file record (201)", async () => {
  const empty = await srv.req("/api/files");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, []);

  const r = await srv.req("/api/files", {
    method: "POST",
    body: { name: "notes.txt", size: 42, type: "text/plain" },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.success, true);
  assert.match(r.json.file.id, /^file-/);
  assert.equal(r.json.file.name, "notes.txt");
  assert.equal(r.json.file.size, 42);
  assert.equal(r.json.file.workspace, "regular");

  const defaults = await srv.req("/api/files", { method: "POST", body: {} });
  assert.equal(defaults.json.file.name, "attachment");
  assert.equal(defaults.json.file.size, 0);
  assert.equal(defaults.json.file.type, "text/plain");

  const list = await srv.req("/api/files");
  assert.equal(list.json.length, 2);
  const otherWs = await srv.req("/api/files?workspace=experiments");
  assert.deepEqual(otherWs.json, []);
});

// --- Universal KV store -----------------------------------------------------

test("KV: namespaces start empty; POST stores body.value unwrapped, GET reads it back", async () => {
  const empty = await srv.req("/api/kv/probe");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { namespace: "probe", items: {} });

  const missing = await srv.req("/api/kv/probe/absent");
  assert.deepEqual(missing.json, { key: "absent", value: null });

  const set = await srv.req("/api/kv/probe", { method: "POST", body: { key: "k1", value: { a: 1 } } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.json, { ok: true, namespace: "probe", key: "k1", value: { a: 1 } });

  const got = await srv.req("/api/kv/probe/k1");
  assert.deepEqual(got.json, { key: "k1", value: { a: 1 } });

  const list = await srv.req("/api/kv/probe");
  assert.deepEqual(list.json.items, { k1: { a: 1 } });
});

test("KV: writing through /api/kv/:ns/:key stores the whole body; DELETE removes key or namespace", async () => {
  const set = await srv.req("/api/kv/probe/k2", { method: "PUT", body: { hello: 2 } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.json.value, { hello: 2 });
  const got = await srv.req("/api/kv/probe/k2");
  assert.deepEqual(got.json, { key: "k2", value: { hello: 2 } });

  // POST without `value` stores the whole body as the value — including the
  // echoed `key` field itself (body.value is only unwrapped when present).
  const setWhole = await srv.req("/api/kv/probe", { method: "POST", body: { key: "k3", plain: true } });
  assert.deepEqual(setWhole.json.value, { key: "k3", plain: true });

  const delKey = await srv.req("/api/kv/probe/k1", { method: "DELETE" });
  assert.equal(delKey.status, 200);
  assert.deepEqual(delKey.json, { ok: true });
  assert.deepEqual((await srv.req("/api/kv/probe/k1")).json, { key: "k1", value: null });

  const delNs = await srv.req("/api/kv/probe", { method: "DELETE" });
  assert.deepEqual(delNs.json, { ok: true });
  assert.deepEqual((await srv.req("/api/kv/probe")).json, { namespace: "probe", items: {} });
});

test("KV: /api/kv/ with no namespace is a 400; /api/apps lists namespaces", async () => {
  const bad = await srv.req("/api/kv/");
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { error: "Namespace must be 1-32 lowercase letters, digits, _ or -" });

  const apps = await srv.req("/api/apps");
  assert.equal(apps.status, 200);
  assert.equal(apps.json.ok, true);
  assert.ok(Array.isArray(apps.json.namespaces));
  assert.ok(apps.json.tiers.includes("smart-fast"));
});

test("cal objects: POST adds an obj-* record, GET lists objects", async () => {
  const beforeList = await srv.req("/api/objects");
  assert.equal(beforeList.status, 200);
  assert.ok(Array.isArray(beforeList.json.objects));

  const r = await srv.req("/api/objects", { method: "POST", body: { title: "Widget", kind: "event" } });
  assert.equal(r.status, 201);
  assert.equal(r.json.ok, true);
  assert.match(r.json.object.id, /^obj-/);
  assert.equal(r.json.object.title, "Widget");
  assert.ok(r.json.objects.some((o) => o.id === r.json.object.id));
});
