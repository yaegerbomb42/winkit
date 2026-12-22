// Step 72 — migration backend: chunked/resumable import intake,
// content-hash dedupe, redaction scan, provenance ledger.
// Failing-first against origin/main: no daemon import service existed;
// the browser importer hard-rejects >2MB whole-file, dedupes on
// kind|title|url (same title/different detail dropped, same content/
// different title duplicated), and records no per-item provenance.
//
// Review-fix regressions pinned here: finish() parses items from the
// hash-verified NDJSON payload itself (caller-supplied items refused,
// totalBytes+sha256 required), declaredSource is labeled unverified,
// kind/url/name secrets are scanned and never retained, dedupe hash
// is structured + title-inclusive + per-source, memory is bounded on
// every axis (empty/chunk caps, global retained bytes, terminal
// eviction, ledger ring, dedupe FIFO), failed finishes do not poison
// dedupe, and partial parse limits fail closed to defaults.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createImportService, parseNdjsonItems, IMPORT_LIMITS,
} from "../server/winkit/daemon/platform/import-service.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const ndjson = (items) => items.map((i) => JSON.stringify(i)).join("\n") + "\n";
let t = 1_700_000_000_000;
const svc = createImportService({ now: () => t });

// Helper: declare + upload + finish an NDJSON payload in one chunk.
function importPayload(service, source, payload, name = "export.ndjson") {
  const b = service.begin({ source, name, totalBytes: Buffer.byteLength(payload), expectedSha256: sha(payload) });
  assert.equal(b.ok, true, `begin ${source}`);
  assert.equal(service.append(b.id, b.resumeToken, 0, payload).ok, true, "append");
  return { b, fin: service.finish(b.id, b.resumeToken) };
}
const importItems = (service, source, items) => importPayload(service, source, ndjson(items));

// --- begin validation: hostile/incomplete declarations refused ---
assert.equal(svc.begin(null).ok, false);
assert.equal(svc.begin({ source: "../evil", name: "x" }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: Number.NaN, expectedSha256: sha("x") }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: -1, expectedSha256: sha("x") }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: IMPORT_LIMITS.maxSessionBytes + 1, expectedSha256: sha("x") }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: 1, expectedSha256: "zz" }).ok, false);
// provenance binding: totalBytes and sha256 are required, zero refused
assert.equal(svc.begin({ source: "chatgpt", expectedSha256: sha("x") }).error, "missing_total_bytes");
assert.equal(svc.begin({ source: "chatgpt", totalBytes: 1 }).error, "missing_expected_sha256");
assert.equal(svc.begin({ source: "chatgpt", totalBytes: 0, expectedSha256: sha("") }).error, "invalid_total");
// credential-shaped source would pass the charset allowlist; refused
assert.equal(svc.begin({ source: "sk-ant-abcdefgh12345678", totalBytes: 1, expectedSha256: sha("x") }).error, "invalid_source");

// --- chunked intake beyond the 2MB browser cap, resumable ---
const bigItems = Array.from({ length: 4500 }, (_, i) => ({
  kind: "conversation", title: `Chat ${i}`, detail: "x".repeat(700),
}));
const payload = ndjson(bigItems);
assert.ok(payload.length > 3_000_000, "payload exceeds browser 2MB cap");
const b = svc.begin({ source: "chatgpt", name: "conversations.ndjson", totalBytes: payload.length, expectedSha256: sha(payload) });
assert.equal(b.ok, true);
const { id, resumeToken } = b;
assert.equal(b.nextSeq, 0);
assert.equal(svc.append(id, "wrong-token", 0, payload.slice(0, 10)).ok, false, "token gates append");
assert.equal(svc.append(id, resumeToken, 1, "gap").error, "out_of_order", "gap refused with resume point");
let ack = svc.append(id, resumeToken, 0, payload.slice(0, 1_000_000));
assert.equal(ack.ok, true); assert.equal(ack.nextSeq, 1); assert.equal(ack.receivedBytes, 1_000_000);
// duplicate seq, identical bytes: idempotent ack (resume after lost ack)
ack = svc.append(id, resumeToken, 0, payload.slice(0, 1_000_000));
assert.equal(ack.ok, true); assert.equal(ack.duplicate, true); assert.equal(ack.receivedBytes, 1_000_000);
// duplicate seq, different bytes: conflict, state unchanged
assert.equal(svc.append(id, resumeToken, 0, "y".repeat(1_000_000)).error, "chunk_conflict");
// oversized chunk refused; empty chunks refused (flood cannot grow state)
assert.equal(svc.append(id, resumeToken, 1, "z".repeat(IMPORT_LIMITS.maxChunkBytes + 1)).error, "chunk_too_large");
for (let i = 0; i < 100; i++) assert.equal(svc.append(id, resumeToken, 1, "").error, "empty_chunk");
const st = svc.status(id, resumeToken);
assert.equal(st.ok, true); assert.equal(st.nextSeq, 1); assert.equal(st.receivedBytes, 1_000_000);
assert.equal(st.provenance.declaredSource, "chatgpt");
assert.equal(st.provenance.source, undefined, "source labeled declared, not verified");
// finish before complete: refused, session stays resumable
assert.equal(svc.finish(id, resumeToken).error, "incomplete");
for (let off = 1_000_000, seq = 1; off < payload.length; off += 1_000_000, seq++) {
  assert.equal(svc.append(id, resumeToken, seq, payload.slice(off, off + 1_000_000)).ok, true);
}
// caller-supplied items are refused unread — even a throwing getter —
// and the retry without them succeeds (no dedupe poisoning).
const evil = {};
Object.defineProperty(evil, "kind", { get() { throw new Error("boom"); } });
assert.equal(svc.finish(id, resumeToken, [evil]).error, "raw_items_not_accepted");
const bigFin = svc.finish(id, resumeToken);
assert.equal(bigFin.ok, true, "retry after refused rawItems succeeds");
assert.equal(bigFin.sha256, sha(payload), "assembled payload hash verified");
assert.equal(bigFin.accepted.length, 4500);
assert.equal(bigFin.provenance.declaredSource, "chatgpt");
// finished session is closed
assert.equal(svc.append(id, resumeToken, 99, "late").ok, false);
assert.equal(svc.finish(id, resumeToken).ok, false);

// --- finish semantics: dedupe, redaction, provenance from payload ---
const { fin } = importItems(svc, "chatgpt", [
  { kind: "conversation", title: "Trip", detail: "Plan Kyoto" },
  { kind: "conversation", title: "Trip", detail: "Plan Kyoto" },        // exact duplicate
  { kind: "conversation", title: "Trip (copy)", detail: "Plan Kyoto" }, // diff title: distinct
  { kind: "conversation", title: "Trip", detail: "Plan Osaka" },        // same title, diff content
  { kind: "note", title: "Keys", detail: "use sk-ant-abcdefgh12345678 please" },
  { kind: "bookmark", title: "Evil", detail: "x", url: "javascript:alert(1)" },
  { kind: "note", title: "", detail: "" },
]);
assert.equal(fin.ok, true);
assert.equal(fin.accepted.length, 5, "exact dup dropped; title/content variants kept");
assert.equal(fin.duplicates, 1);
assert.equal(fin.rejected.length, 1, "empty item rejected with reason");
const keys = fin.accepted.find((i) => i.title === "Keys");
assert.ok(!keys.detail.includes("sk-ant-"), "secret redacted before store");
assert.ok(fin.redaction.redactedItems >= 1 && fin.redaction.shapesFound >= 1, "scan report counts, never echoes");
assert.ok(!JSON.stringify(fin).includes("sk-ant-abcdefgh"), "no secret anywhere in result");
for (const it of fin.accepted) {
  assert.equal(it.provenance.declaredSource, "chatgpt");
  assert.match(it.provenance.contentHash, /^[0-9a-f]{64}$/);
}
assert.ok(!fin.accepted.some((i) => i.url && i.url.startsWith("javascript:")), "non-https url dropped");

// --- secret in kind / url / name: scanned, counted, never retained ---
const secretFin = importItems(svc, "notes", [{
  kind: "sk-ant-abcdefgh12345678", // matches kind charset; must not leak
  title: "Link", detail: "clean",
  name: "token ghp_abcdefgh12345678",
  url: "https://example.com/?token=supersecretvalue123",
}]).fin;
assert.equal(secretFin.ok, true);
assert.equal(secretFin.accepted[0].kind, "note", "credential-shaped kind normalized away");
assert.ok(!JSON.stringify(secretFin).includes("sk-ant-abcdefgh"), "kind secret not retained");
assert.ok(!JSON.stringify(secretFin).includes("ghp_abcdefgh"), "name secret not retained");
assert.ok(!JSON.stringify(secretFin).includes("supersecretvalue123"), "url secret not retained");
assert.ok(secretFin.redaction.shapesFound >= 3, "kind+name+url redactions all counted");
assert.equal(secretFin.redaction.redactedItems, 1);
// invalid kind charset also normalizes; valid kind lowercases
const kindFin = importItems(svc, "notes", [
  { kind: "Conversation", title: "A", detail: "1" },
  { kind: "bad kind!!", title: "B", detail: "2" },
]).fin;
assert.deepEqual(kindFin.accepted.map((i) => i.kind), ["conversation", "note"]);

// --- title-only distinct items both kept; hash ambiguity pair kept ---
const titleFin = importItems(svc, "notes", [
  { kind: "note", title: "Only A", detail: "" },
  { kind: "note", title: "Only B", detail: "" },
  // Separator-join hashing collided this pair (detail/url boundary);
  // structured JSON hashing keeps both.
  { kind: "note", title: "Amb", detail: "x\nhttps://e.example", url: "https://f.example" },
  { kind: "note", title: "Amb", detail: "x", url: "https://e.example\nhttps://f.example" },
]).fin;
assert.equal(titleFin.accepted.length, 4, "title-only + ambiguity pair all distinct");
assert.equal(titleFin.duplicates, 0);

// --- dedupe scoped per declaredSource; same-source re-import no-op ---
const crossFin = importItems(svc, "claude", [
  { kind: "conversation", title: "Trip", detail: "Plan Kyoto" }, // seen under chatgpt only
]).fin;
assert.equal(crossFin.accepted.length, 1, "cross-source identical content not suppressed");
assert.equal(crossFin.duplicates, 0);
const againFin = importItems(svc, "chatgpt", [
  { kind: "conversation", title: "Trip", detail: "Plan Kyoto" },
  { kind: "conversation", title: "New", detail: "Plan Rome" },
]).fin;
assert.equal(againFin.accepted.length, 1); assert.equal(againFin.duplicates, 1);

// --- mismatched / non-NDJSON payloads fail; failure poisons nothing ---
const badHash = svc.begin({ source: "notes", name: "n.ndjson", totalBytes: 3, expectedSha256: sha("abc") });
svc.append(badHash.id, badHash.resumeToken, 0, "xyz");
assert.equal(svc.finish(badHash.id, badHash.resumeToken).error, "hash_mismatch");
assert.equal(svc.abort(badHash.id, badHash.resumeToken).ok, true);
assert.equal(svc.status(badHash.id, badHash.resumeToken).ok, false);

const notNdjson = importPayload(svc, "notes", '{"kind":"note","title":"Solo","detail":"d"}\nnot json\n');
assert.equal(notNdjson.fin.error, "invalid_payload", "malformed line fails finish honestly");
assert.equal(notNdjson.fin.parse.malformed, 1);
svc.abort(notNdjson.b.id, notNdjson.b.resumeToken);
// the valid item from the failed finish was not dedupe-poisoned
const retryFin = importItems(svc, "notes", [{ kind: "note", title: "Solo", detail: "d" }]).fin;
assert.equal(retryFin.accepted.length, 1, "retry after failed finish succeeds");
assert.equal(retryFin.duplicates, 0);
// zero-item payload (blank lines only) fails, accepts nothing
assert.equal(importPayload(svc, "notes", "\n\n").fin.error, "invalid_payload");

// --- expiry: stale sessions swept, resume after TTL refused ---
const b4payload = ndjson([{ kind: "note", title: "old", detail: "x" }]);
const b4 = svc.begin({ source: "notes", name: "old.ndjson", totalBytes: b4payload.length, expectedSha256: sha(b4payload) });
t += IMPORT_LIMITS.ttlMs + 1;
assert.equal(svc.append(b4.id, b4.resumeToken, 0, b4payload).error, "expired");

// --- session cap ---
const svc2 = createImportService({ now: () => t, limits: { maxSessions: 2 } });
const decl = { totalBytes: 1, expectedSha256: sha("x") };
assert.equal(svc2.begin({ source: "a", ...decl }).ok, true);
assert.equal(svc2.begin({ source: "b", ...decl }).ok, true);
assert.equal(svc2.begin({ source: "c", ...decl }).error, "too_many_sessions");

// --- chunk-count cap (1-byte chunk flood bounded) ---
const svcChunks = createImportService({ now: () => t, limits: { maxChunksPerSession: 2 } });
const cb = svcChunks.begin({ source: "notes", totalBytes: 10, expectedSha256: sha("0123456789") });
assert.equal(svcChunks.append(cb.id, cb.resumeToken, 0, "0").ok, true);
assert.equal(svcChunks.append(cb.id, cb.resumeToken, 1, "1").ok, true);
assert.equal(svcChunks.append(cb.id, cb.resumeToken, 2, "2").error, "too_many_chunks");

// --- global retained-bytes budget across sessions ---
const svcBytes = createImportService({ now: () => t, limits: { maxRetainedBytes: 100 } });
const p60 = "x".repeat(60);
const bb1 = svcBytes.begin({ source: "a", totalBytes: 60, expectedSha256: sha(p60) });
const bb2 = svcBytes.begin({ source: "b", totalBytes: 60, expectedSha256: sha(p60) });
assert.equal(svcBytes.append(bb1.id, bb1.resumeToken, 0, p60).ok, true);
assert.equal(svcBytes.append(bb2.id, bb2.resumeToken, 0, p60).error, "retained_budget_exceeded");
assert.equal(svcBytes.abort(bb1.id, bb1.resumeToken).ok, true);
assert.equal(svcBytes.append(bb2.id, bb2.resumeToken, 0, p60).ok, true, "budget freed on abort");

// --- terminal sessions evicted after retention window ---
const svcEvict = createImportService({ now: () => t, limits: { terminalRetentionMs: 1000 } });
const ev = importItems(svcEvict, "notes", [{ kind: "note", title: "gone", detail: "x" }]);
assert.equal(ev.fin.ok, true);
assert.equal(svcEvict.status(ev.b.id, ev.b.resumeToken).error, "closed", "retained briefly as closed");
t += 1001;
svcEvict.begin({ source: "notes", ...decl }); // any op sweeps
assert.equal(svcEvict.status(ev.b.id, ev.b.resumeToken).error, "not_found", "terminal session evicted");

// --- ledger ring + dedupe FIFO stay bounded and verifiable ---
const svcRing = createImportService({ now: () => t, limits: { maxLedgerEntries: 5, maxSeenContent: 2 } });
for (let i = 0; i < 4; i++) {
  const rb = svcRing.begin({ source: "notes", ...decl });
  svcRing.abort(rb.id, rb.resumeToken);
}
assert.equal(svcRing.ledger().length, 5, "ledger ring-capped");
assert.equal(svcRing.verifyLedger().ok, true, "hash chain verifies from ring anchor");
const ringItems = [1, 2, 3].map((i) => ({ kind: "note", title: `R${i}`, detail: `d${i}` }));
assert.equal(importItems(svcRing, "notes", ringItems).fin.accepted.length, 3);
const reFirst = importItems(svcRing, "notes", [ringItems[0]]).fin;
assert.equal(reFirst.accepted.length, 1, "oldest dedupe entry FIFO-evicted, re-import accepted");
const reLast = importItems(svcRing, "notes", [ringItems[2]]).fin;
assert.equal(reLast.duplicates, 1, "recent dedupe entry still suppresses");

// --- NDJSON parser: bounded lines, malformed counted, limits fail closed ---
const nd = parseNdjsonItems([
  '{"kind":"note","title":"a","detail":"1"}',
  "not json",
  '{"kind":"note","title":"b","detail":"2"}',
  "",
  `{"kind":"note","title":"${"q".repeat(IMPORT_LIMITS.maxItemChars + 10)}","detail":"x"}`,
].join("\n"));
assert.equal(nd.items.length, 2);
assert.equal(nd.malformed, 1);
assert.equal(nd.oversized, 1);
// partial limits: omitted cap still binds at the default
const longLine = `{"kind":"note","title":"${"q".repeat(IMPORT_LIMITS.maxItemChars + 10)}","detail":"x"}`;
assert.equal(parseNdjsonItems(longLine, { maxItemsPerImport: 1 }).oversized, 1, "partial limits keep default line cap");
assert.equal(parseNdjsonItems(longLine, { maxItemChars: Number.NaN }).oversized, 1, "NaN limit falls back to default");
assert.equal(parseNdjsonItems(longLine, { maxItemChars: -5 }).oversized, 1, "negative limit falls back to default");
assert.equal(parseNdjsonItems(longLine, { maxItemChars: Infinity }).oversized, 1, "Infinity limit falls back to default");
assert.equal(parseNdjsonItems('{"kind":"note","title":"a","detail":"1"}\n{"kind":"note","title":"b","detail":"2"}', { maxItemsPerImport: 1 }).oversized, 1);

// --- provenance ledger is hash-chained and verifiable ---
assert.equal(svc.verifyLedger().ok, true);
assert.ok(svc.ledger().length >= 4, "begin/finish/abort/expire events recorded");
assert.ok(!JSON.stringify(svc.ledger()).includes(resumeToken), "tokens never ledgered");
assert.ok(svc.ledger().every((e) => e.source === undefined), "ledger labels declaredSource only");

console.log("import-service: all assertions passed");
