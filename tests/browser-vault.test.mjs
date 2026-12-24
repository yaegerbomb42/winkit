import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const V = require("../assets/browser-vault.js");
const FAST = { iterations: 100000 }; // test-only KDF cost; production default asserted separately
const SECRET = "sk-live-TESTSECRET-0123456789abcdef";

test("production KDF defaults are strong", () => {
  assert.ok(V.DEFAULTS.iterations >= 600000, "PBKDF2-HMAC-SHA256 >=600k (OWASP)");
  assert.equal(V.DEFAULTS.kdf, "PBKDF2-SHA256");
});

test("create+unlock roundtrip; blob contains no plaintext secret", async () => {
  const blob = await V.createVault("correct horse battery", { "provider:gemini": SECRET }, FAST);
  assert.ok(!JSON.stringify(blob).includes(SECRET));
  assert.ok(!JSON.stringify(blob).includes("correct horse"));
  const s = await V.unlockVault(blob, "correct horse battery");
  assert.equal(s.get("provider:gemini"), SECRET);
  await assert.rejects(() => V.unlockVault(blob, "wrong passphrase"), /unlock failed/);
});

test("tamper fails closed: flipped ciphertext, swapped entry, downgraded KDF", async () => {
  const blob = await V.createVault("pw-long-enough", { a: SECRET, b: "other-secret-value" }, FAST);
  const flip = structuredClone(blob);
  flip.entries.a.ct = (flip.entries.a.ct[0] === "A" ? "B" : "A") + flip.entries.a.ct.slice(1);
  await assert.rejects(() => V.unlockVault(flip, "pw-long-enough"));
  const swap = structuredClone(blob);
  [swap.entries.a, swap.entries.b] = [swap.entries.b, swap.entries.a]; // AAD binds name
  await assert.rejects(() => V.unlockVault(swap, "pw-long-enough"));
  const weak = structuredClone(blob); weak.kdf.iterations = 1;
  await assert.rejects(() => V.unlockVault(weak, "pw-long-enough"), /kdf|iterations/i);
});

test("set/delete/rotate passphrase; old passphrase dead; audit has no secrets", async () => {
  const s = await V.unlockVault(await V.createVault("old-passphrase-1", { a: SECRET }, FAST), "old-passphrase-1");
  await s.set("provider:groq", "gsk-TESTSECRET-xyz");
  await s.delete("a");
  const rotated = await s.rotatePassphrase("new-passphrase-2");
  assert.ok(!JSON.stringify(rotated).includes(SECRET));
  await assert.rejects(() => V.unlockVault(rotated, "old-passphrase-1"));
  const s2 = await V.unlockVault(rotated, "new-passphrase-2");
  assert.equal(s2.get("provider:groq"), "gsk-TESTSECRET-xyz");
  assert.equal(s2.get("a"), undefined);
  const audit = JSON.stringify(s2.audit());
  assert.ok(!audit.includes("TESTSECRET"));
  assert.ok(s2.audit().some((e) => e.action === "rotate"));
});

test("migration scrubs plaintext settings; sync payload ciphertext-only", async () => {
  const settings = { providerId: "gemini", keys: { gemini: SECRET, groq: "gsk-TESTSECRET-xyz" }, daemonToken: "daemon-TESTSECRET-tok", model: "m" };
  const { blob, scrubbed } = await V.migrateSettings(settings, "migrate-passphrase", FAST);
  const persisted = JSON.stringify({ blob, scrubbed });
  assert.ok(!persisted.includes("TESTSECRET"), "no plaintext anywhere persisted");
  assert.deepEqual(scrubbed.keys, {}); assert.equal(scrubbed.daemonToken, "");
  assert.equal(scrubbed.providerId, "gemini");
  const sync = V.syncPayload(blob);
  assert.ok(!JSON.stringify(sync).includes("TESTSECRET"));
  assert.equal(sync.kind, "winkit.browser-vault.sync.v1");
  const s = await V.unlockVault(V.fromSyncPayload(sync), "migrate-passphrase");
  assert.equal(s.get("provider:gemini"), SECRET);
  assert.equal(s.get("daemon:token"), "daemon-TESTSECRET-tok");
  assert.throws(() => V.fromSyncPayload({ kind: "nope" }), /sync payload/);
});

test("locked session refuses reads/writes", async () => {
  const s = await V.unlockVault(await V.createVault("lock-passphrase", { a: SECRET }, FAST), "lock-passphrase");
  s.lock();
  assert.throws(() => s.get("a"), /locked/);
  await assert.rejects(() => s.set("b", "x"), /locked/);
});

test("audit log bounded at 200 entries in persisted blob", async () => {
  const blob = await V.createVault("correct horse battery", { "provider:a": "TESTSECRET-a" }, { iterations: 100000 });
  const s = await V.unlockVault(blob, "correct horse battery");
  for (let i = 0; i < 250; i++) await s.set("provider:a", "TESTSECRET-" + i);
  assert.ok(s.audit().length <= 200, "audit capped, got " + s.audit().length);
  assert.equal(s.get("provider:a"), "TESTSECRET-249");
});

test("parseSyncImport: bounded, shape-checked, hostile blobs refused", async () => {
  const blob = await V.createVault("import-passphrase", { "provider:gemini": SECRET }, FAST);
  const text = JSON.stringify(V.syncPayload(blob));
  const parsed = V.parseSyncImport(text);
  assert.equal(parsed.version, 1);
  const s = await V.unlockVault(parsed, "import-passphrase");
  assert.equal(s.get("provider:gemini"), SECRET);
  assert.throws(() => V.parseSyncImport("not json"), /import/i);
  assert.throws(() => V.parseSyncImport(JSON.stringify({ kind: "nope", blob })), /import/i);
  assert.throws(() => V.parseSyncImport("x".repeat(1024 * 1024 + 1)), /too large|import/i);
  const dos = structuredClone(blob); dos.kdf.iterations = 999999999;
  assert.throws(() => V.parseSyncImport(JSON.stringify(V.syncPayload(dos))), /iterations|import/i);
  const many = structuredClone(blob);
  for (let i = 0; i < 600; i++) many.entries["provider:p" + i] = blob.entries["provider:gemini"];
  assert.throws(() => V.parseSyncImport(JSON.stringify(V.syncPayload(many))), /entries|import/i);
  const badEntry = structuredClone(blob); badEntry.entries["provider:gemini"] = { iv: "!!", ct: "x", wrapIv: "x", wrappedDek: "x" };
  assert.throws(() => V.parseSyncImport(JSON.stringify(V.syncPayload(badEntry))), /import/i);
  const proto = JSON.parse(text); proto.blob.entries = JSON.parse('{"__proto__":' + JSON.stringify(blob.entries["provider:gemini"]) + '}');
  assert.throws(() => V.parseSyncImport(JSON.stringify(proto)), /import/i);
});

test("unlockVault refuses absurd KDF iterations instead of hanging", async () => {
  const blob = await V.createVault("import-passphrase", { a: SECRET }, FAST);
  blob.kdf.iterations = 999999999;
  await assert.rejects(() => V.unlockVault(blob, "import-passphrase"), /iterations/i);
});

test("vault export/import UI is wired, verify-before-replace", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
  assert.match(html, /id="vault-export"/);
  assert.match(html, /id="vault-import"/);
  assert.match(html, /parseSyncImport/);
  assert.match(html, /unlockVault\(imported/);
});
