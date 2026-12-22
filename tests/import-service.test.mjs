// Step 72 — migration backend: chunked/resumable import intake,
// content-hash dedupe, redaction scan, provenance ledger.
// Failing-first against origin/main: no daemon import service existed;
// the browser importer hard-rejects >2MB whole-file, dedupes on
// kind|title|url (same title/different detail dropped, same content/
// different title duplicated), and records no per-item provenance.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createImportService, parseNdjsonItems, IMPORT_LIMITS,
} from "../server/winkit/daemon/platform/import-service.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
let t = 1_700_000_000_000;
const svc = createImportService({ now: () => t });

// --- begin validation: hostile declarations refused, never throw ---
assert.equal(svc.begin(null).ok, false);
assert.equal(svc.begin({ source: "../evil", name: "x" }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: Number.NaN }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: -1 }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", totalBytes: IMPORT_LIMITS.maxSessionBytes + 1 }).ok, false);
assert.equal(svc.begin({ source: "chatgpt", expectedSha256: "zz" }).ok, false);

// --- chunked intake beyond the 2MB browser cap, resumable ---
const payload = "x".repeat(3_000_000); // > browser MAX_TEXT 2,000,000
const b = svc.begin({ source: "chatgpt", name: "conversations.json", totalBytes: payload.length, expectedSha256: sha(payload) });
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
// oversized chunk + over-declared total refused
assert.equal(svc.append(id, resumeToken, 1, "z".repeat(IMPORT_LIMITS.maxChunkBytes + 1)).error, "chunk_too_large");
const st = svc.status(id, resumeToken);
assert.equal(st.ok, true); assert.equal(st.nextSeq, 1); assert.equal(st.receivedBytes, 1_000_000);
assert.equal(st.provenance.source, "chatgpt");
// finish before complete: refused, session stays resumable
assert.equal(svc.finish(id, resumeToken, []).error, "incomplete");
svc.append(id, resumeToken, 1, payload.slice(1_000_000, 2_000_000));
svc.append(id, resumeToken, 2, payload.slice(2_000_000));

// --- finish: dedupe by content, redaction scan, provenance ---
const fin = svc.finish(id, resumeToken, [
  { kind: "conversation", title: "Trip", detail: "Plan Kyoto" },
  { kind: "conversation", title: "Trip (copy)", detail: "Plan Kyoto" }, // same content, diff title
  { kind: "conversation", title: "Trip", detail: "Plan Osaka" },        // same title, diff content
  { kind: "note", title: "Keys", detail: "use sk-ant-abcdefgh12345678 please" },
  { kind: "bookmark", title: "Evil", detail: "x", url: "javascript:alert(1)" },
  { kind: "note", title: "", detail: "" },
  "garbage",
]);
assert.equal(fin.ok, true);
assert.equal(fin.sha256, sha(payload), "assembled payload hash verified");
assert.equal(fin.accepted.length, 4, "content dedupe: copy dropped, same-title kept");
assert.equal(fin.duplicates, 1);
assert.equal(fin.rejected.length, 2, "empty + garbage rejected with reasons");
const keys = fin.accepted.find((i) => i.title === "Keys");
assert.ok(!keys.detail.includes("sk-ant-"), "secret redacted before store");
assert.ok(fin.redaction.redactedItems >= 1 && fin.redaction.shapesFound >= 1, "scan report counts, never echoes");
assert.ok(!JSON.stringify(fin).includes("sk-ant-abcdefgh"), "no secret anywhere in result");
for (const it of fin.accepted) {
  assert.equal(it.provenance.source, "chatgpt");
  assert.equal(it.provenance.sessionId, id);
  assert.match(it.provenance.contentHash, /^[0-9a-f]{64}$/);
}
assert.ok(!fin.accepted.some((i) => i.url && i.url.startsWith("javascript:")), "non-https url dropped");
// finished session is closed
assert.equal(svc.append(id, resumeToken, 3, "late").ok, false);
assert.equal(svc.finish(id, resumeToken, []).ok, false);

// --- dedupe persists across imports (re-import is a no-op) ---
const b2 = svc.begin({ source: "claude", name: "conversations.json", totalBytes: 2 });
svc.append(b2.id, b2.resumeToken, 0, "{}");
const fin2 = svc.finish(b2.id, b2.resumeToken, [
  { kind: "conversation", title: "Trip again", detail: "Plan Kyoto" },
  { kind: "conversation", title: "New", detail: "Plan Rome" },
]);
assert.equal(fin2.accepted.length, 1); assert.equal(fin2.duplicates, 1);

// --- hash mismatch: finish refused, nothing accepted ---
const b3 = svc.begin({ source: "notes", name: "n.txt", totalBytes: 3, expectedSha256: sha("abc") });
svc.append(b3.id, b3.resumeToken, 0, "xyz");
assert.equal(svc.finish(b3.id, b3.resumeToken, [{ kind: "note", title: "t", detail: "d" }]).error, "hash_mismatch");
assert.equal(svc.abort(b3.id, b3.resumeToken).ok, true);
assert.equal(svc.status(b3.id, b3.resumeToken).ok, false);

// --- expiry: stale sessions swept, resume after TTL refused ---
const b4 = svc.begin({ source: "notes", name: "old.txt", totalBytes: 1 });
t += IMPORT_LIMITS.ttlMs + 1;
assert.equal(svc.append(b4.id, b4.resumeToken, 0, "a").error, "expired");

// --- session cap ---
const svc2 = createImportService({ now: () => t, limits: { maxSessions: 2 } });
assert.equal(svc2.begin({ source: "a" }).ok, true);
assert.equal(svc2.begin({ source: "b" }).ok, true);
assert.equal(svc2.begin({ source: "c" }).error, "too_many_sessions");

// --- NDJSON streaming parser: bounded lines, malformed counted ---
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

// --- provenance ledger is hash-chained and verifiable ---
assert.equal(svc.verifyLedger().ok, true);
assert.ok(svc.ledger().length >= 4, "begin/finish/abort/expire events recorded");
assert.ok(!JSON.stringify(svc.ledger()).includes(resumeToken), "tokens never ledgered");

console.log("import-service: all assertions passed");
