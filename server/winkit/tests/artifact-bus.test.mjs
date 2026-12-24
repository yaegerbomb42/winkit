// ArtifactBus: content-addressed refs, dedupe, strict ref validation,
// copy isolation, and optional atomic on-disk persistence.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  ArtifactBus,
  createArtifactBus,
  formatRef,
  isValidRef,
  parseRef,
  refFor,
  sha256Hex,
} from "../daemon/core/artifact-bus.mjs";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const ABC_HASH = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"; // sha256("abc")
const ABC_URI = `artifact://sha256/${ABC_HASH}`;

function tmpDir(t, prefix = "winkit-artifact-bus-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("artifact-bus: put returns artifact://sha256/<hash> for known vectors", () => {
  const bus = new ArtifactBus();
  assert.equal(bus.put("abc"), ABC_URI);
  assert.equal(bus.put(Buffer.from("abc")), ABC_URI);
  assert.equal(bus.put(new Uint8Array([97, 98, 99])), ABC_URI);
  assert.equal(
    bus.put(""),
    "artifact://sha256/e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "empty content hashes to the well-known empty sha256",
  );
  const allBytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  assert.equal(bus.put(allBytes), `artifact://sha256/${sha256(allBytes)}`);
  assert.deepEqual(bus.get(bus.put(allBytes)), allBytes);
});

test("artifact-bus: ref() is <100 chars and matches put() for the same bytes", () => {
  const bus = new ArtifactBus();
  const payload = Buffer.from("hello artifact bus");
  for (const ref of [bus.ref(payload), bus.ref("hello artifact bus"), refFor(payload), ArtifactBus.ref(payload)]) {
    assert.equal(ref, `artifact://sha256/${sha256(payload)}`);
    assert.equal(ref.length, 82);
    assert.ok(ref.length < 100);
  }
  // ref() is pure addressing: it must not store anything.
  assert.equal(bus.has(bus.ref(payload)), false);
  assert.equal(bus.put(payload), bus.ref(payload));
  assert.equal(bus.has(bus.ref(payload)), true);
  // ref() normalizes addresses and bare hashes.
  assert.equal(bus.ref(ABC_HASH), ABC_URI);
  assert.equal(bus.ref(ABC_URI), ABC_URI);
});

test("artifact-bus: dedupe — same bytes, same ref, stored once, refCount grows", () => {
  const bus = new ArtifactBus();
  const first = bus.putEntry(Buffer.from("dup me"));
  assert.equal(first.deduplicated, false);
  assert.equal(first.refCount, 1);
  const second = bus.putEntry(Buffer.from("dup me"));
  assert.equal(second.ref, first.ref);
  assert.equal(second.deduplicated, true);
  assert.equal(second.refCount, 2);
  assert.equal(bus.put("dup me"), first.ref, "put() returns the same ref");
  assert.equal(bus.stat(first.ref).refCount, 3);
  assert.equal(bus.stats().count, 1, "one unique blob");
  assert.equal(bus.stats().bytes, 6, "unique bytes counted once, not per put");
  bus.put("other");
  assert.equal(bus.stats().count, 2);
  assert.deepEqual(bus.list().sort(), [first.ref, bus.ref("other")].sort());
});

test("artifact-bus: get/has/stat round-trip; absent well-formed refs are null/false/null", () => {
  const bus = new ArtifactBus();
  const data = Buffer.from([0, 1, 2, 250, 251, 252]);
  const ref = bus.put(data);
  assert.deepEqual(bus.get(ref), data);
  assert.deepEqual(bus.get(ref.slice("artifact://sha256/".length)), data, "bare hash accepted as shorthand");
  assert.equal(bus.has(ref), true);
  const st = bus.stat(ref);
  assert.equal(st.ref, ref);
  assert.equal(st.uri, ref);
  assert.equal(st.hash, sha256(data));
  assert.equal(st.sha256, st.hash);
  assert.equal(st.size, data.length);
  assert.equal(st.bytes, data.length);
  assert.equal(st.refCount, 1);
  assert.equal(st.persistent, false);

  const missing = `artifact://sha256/${"0".repeat(64)}`;
  assert.equal(bus.get(missing), null);
  assert.equal(bus.has(missing), false);
  assert.equal(bus.stat(missing), null);

  // stat returns a fresh object: mutating it must not corrupt the store.
  st.size = 999999;
  st.refCount = 999;
  assert.equal(bus.stat(ref).size, data.length);
  assert.equal(bus.stat(ref).refCount, 1);
});

test("artifact-bus: stored and returned bytes are copies (caller mutation cannot corrupt)", () => {
  const bus = new ArtifactBus();
  const src = Buffer.from("mutable");
  const ref = bus.put(src);
  src.write("XXXXXXX");
  assert.deepEqual(bus.get(ref), Buffer.from("mutable"), "mutating the source after put must not leak in");
  const out = bus.get(ref);
  out.write("YYYYYYY");
  assert.deepEqual(bus.get(ref), Buffer.from("mutable"), "mutating a returned buffer must not leak back");
  // A Uint8Array view with an offset puts only the viewed bytes.
  const view = new Uint8Array([9, 9, 97, 98, 99, 9]).subarray(2, 5);
  assert.equal(bus.put(view), ABC_URI);
});

test("artifact-bus: bad URIs and traversal are rejected by get/has/stat/ref/parseRef", () => {
  const bus = new ArtifactBus();
  const ref = bus.put("abc");
  const hash = ABC_HASH;
  const bad = [
    "",
    " ",
    `artifact://sha256/${hash} `,
    ` artifact://sha256/${hash}`,
    "artifact://sha256/",
    `artifact://sha256/${hash.slice(0, 63)}`,
    `artifact://sha256/${hash}0`,
    `artifact://sha256/${hash.toUpperCase()}`,
    `artifact://SHA256/${hash}`,
    `Artifact://sha256/${hash}`,
    `artifact://md5/${hash}`,
    `file:///${hash}`,
    `https://example.com/${hash}`,
    `artifact:sha256/${hash}`,
    `artifact://${hash}`,
    `artifact://sha256/${hash}/extra`,
    `artifact://sha256/${hash}/`,
    `artifact://sha256/${hash}?download=1`,
    `artifact://sha256/${hash}#frag`,
    `artifact://sha256/${hash}%00`,
    "artifact://sha256/../etc/passwd",
    `artifact://sha256/${"../".repeat(10)}etc/passwd`,
    "artifact://sha256/%2e%2e%2f%2e%2e%2fetc%2fpasswd",
    `artifact://sha256/${"g".repeat(64)}`,
    `artifact://sha256/${"z".repeat(64)}`,
    `../${hash}`,
    `..\\${hash}`,
    `/${hash}`,
    `${hash}/extra`,
    `${hash.toUpperCase()}`,
    "not-a-ref",
    "a".repeat(63),
    "a".repeat(65),
  ];
  for (const input of bad) {
    for (const fn of [
      () => bus.get(input),
      () => bus.has(input),
      () => bus.stat(input),
    ]) {
      assert.throws(fn, (e) => e instanceof TypeError && e.code === "ERR_INVALID_ARTIFACT_URI",
        `must reject ${JSON.stringify(input)}`);
    }
    assert.equal(isValidRef(input), false, `isValidRef(${JSON.stringify(input)})`);
    assert.throws(() => parseRef(input), /invalid artifact ref/);
  }
  for (const input of [null, undefined, 42, {}, [], Buffer.from(hash), true]) {
    assert.throws(() => bus.get(input), (e) => e.code === "ERR_INVALID_ARTIFACT_URI");
    assert.equal(isValidRef(input), false);
  }
  // The one legitimate address still works after all that.
  assert.deepEqual(bus.get(ref), Buffer.from("abc"));
  assert.deepEqual(parseRef(ref), { hash, uri: ABC_URI, ref: ABC_URI });
  assert.deepEqual(parseRef(hash), { hash, uri: ABC_URI, ref: ABC_URI });
  assert.equal(formatRef(hash), ABC_URI);
  assert.equal(sha256Hex("abc"), ABC_HASH);
  assert.throws(() => formatRef("../etc/passwd"), /invalid artifact ref/);
});

test("artifact-bus: traversal attempts against a persistent dir write nothing outside it", (t) => {
  const dir = tmpDir(t);
  const bus = new ArtifactBus({ dir });
  const before = fs.readdirSync(path.dirname(dir)).filter((n) => n.includes("escaped"));
  for (const evil of [
    `artifact://sha256/${"../".repeat(3)}escaped`,
    "artifact://sha256/..%2f..%2fescaped",
    `artifact://sha256/${"a".repeat(64)}/../escaped`,
    "../escaped",
  ]) {
    assert.throws(() => bus.get(evil), /invalid artifact ref/);
    assert.throws(() => bus.has(evil), /invalid artifact ref/);
  }
  const after = fs.readdirSync(path.dirname(dir)).filter((n) => n.includes("escaped"));
  assert.deepEqual(after, before, "nothing escaped the artifact dir");
  assert.equal(fs.readdirSync(dir).length, 0, "rejected reads wrote nothing either");
});

test("artifact-bus: invalid payloads and oversize artifacts are rejected", () => {
  const bus = new ArtifactBus({ maxBytes: 3 });
  assert.equal(bus.put("abc"), ABC_URI, "exactly at the cap is allowed");
  assert.throws(() => bus.put("abcd"),
    (e) => e instanceof RangeError && e.code === "ERR_ARTIFACT_TOO_LARGE");
  assert.throws(() => bus.put(Buffer.alloc(4)),
    (e) => e instanceof RangeError && e.code === "ERR_ARTIFACT_TOO_LARGE");
  for (const bad of [null, undefined, 42, 3.14, {}, { length: 3 }, [97, 98, 99], true]) {
    assert.throws(() => bus.put(bad),
      (e) => e instanceof TypeError && e.code === "ERR_INVALID_ARTIFACT_DATA",
      `put(${String(bad)})`);
  }
  assert.equal(bus.has(ABC_URI), true, "rejected puts did not disturb the store");
  assert.equal(bus.stats().count, 1);
});

test("artifact-bus: in-memory default shares nothing between instances and writes no files", (t) => {
  const cwd = tmpDir(t);
  const prev = process.cwd();
  process.chdir(cwd);
  try {
    const a = new ArtifactBus();
    const b = createArtifactBus();
    const ref = a.put("only in a");
    assert.equal(a.has(ref), true);
    assert.equal(b.has(ref), false, "instances do not share an in-memory bus");
    assert.equal(b.get(ref), null);
    assert.equal(a.persistent, false);
    assert.equal(a.dir, null);
    assert.deepEqual(a.stats(), { count: 1, entries: 1, bytes: 9, totalBytes: 9, persistent: false, dir: null });
    assert.deepEqual(fs.readdirSync(cwd), [], "in-memory bus touched no files");
  } finally {
    process.chdir(prev);
  }
});

test("artifact-bus: persistent dir — blobs survive a restart, dedupe holds across it", (t) => {
  const dir = tmpDir(t);
  const payload = Buffer.from([10, 20, 30, 40, 50]);
  const bus1 = new ArtifactBus({ dir });
  const ref = bus1.put(payload);
  const hash = sha256(payload);
  assert.equal(ref, `artifact://sha256/${hash}`);

  const blob = path.join(dir, `${hash}.bin`);
  assert.ok(fs.existsSync(blob), "blob persisted as <hash>.bin");
  assert.deepEqual(fs.readFileSync(blob), payload);
  assert.deepEqual(fs.readdirSync(dir), [`${hash}.bin`], "atomic write left no temp files behind");
  assert.equal(bus1.stat(ref).persistent, true);

  const bus2 = new ArtifactBus({ dir }); // simulated restart
  assert.equal(bus2.has(ref), true);
  assert.deepEqual(bus2.get(ref), payload);
  assert.equal(bus2.stat(ref).size, payload.length);
  assert.equal(bus2.stat(ref).refCount, 1, "refCount is in-process state; a reloaded blob starts at 1");
  const again = bus2.putEntry(payload);
  assert.equal(again.deduplicated, true, "re-put after restart dedupes against disk");
  assert.equal(again.refCount, 2);
  assert.equal(bus2.stats().count, 1);
  assert.deepEqual(fs.readdirSync(dir), [`${hash}.bin`], "still exactly one blob file");

  // String-dir constructor form works too.
  const bus3 = new ArtifactBus(dir);
  assert.equal(bus3.has(ref), true);
});

test("artifact-bus: persistent bus heals a blob deleted behind its back", (t) => {
  const dir = tmpDir(t);
  const bus = new ArtifactBus({ dir });
  const ref = bus.put("heal me");
  fs.unlinkSync(path.join(dir, `${sha256("heal me")}.bin`));
  assert.equal(bus.has(ref), false, "externally deleted blob is no longer reported present");
  assert.equal(bus.get(ref), null);
  assert.equal(bus.stat(ref), null);
  const healed = bus.putEntry("heal me");
  assert.equal(healed.deduplicated, false, "missing blob is rewritten, not falsely deduped");
  assert.deepEqual(bus.get(ref), Buffer.from("heal me"));
});

test("artifact-bus: tampered or symlinked persistent blobs are never served", (t) => {
  const dir = tmpDir(t);
  const bus = new ArtifactBus({ dir });
  const payload = Buffer.from("genuine bytes");
  const ref = bus.put(payload);
  const blob = path.join(dir, `${sha256(payload)}.bin`);

  fs.writeFileSync(blob, Buffer.from("forged bytes!")); // same length, wrong content
  assert.throws(() => bus.get(ref),
    (e) => e.code === "ERR_ARTIFACT_CORRUPT", "bytes that no longer hash to their ref are refused");
  assert.equal(bus.has(ref), false, "corrupt entry is evicted");
  const healed = bus.putEntry(payload);
  assert.equal(healed.deduplicated, false);
  assert.deepEqual(bus.get(ref), payload, "re-put heals the store");

  // A symlink swapped in for the blob must not leak the target's bytes.
  const outside = path.join(dir, "outside.txt");
  fs.writeFileSync(outside, "secret outside content");
  fs.unlinkSync(blob);
  fs.symlinkSync(outside, blob);
  assert.equal(bus.get(ref), null, "symlinked blob is not followed");
  assert.equal(bus.has(ref), false);
  assert.deepEqual(bus.putEntry(payload).ref, ref, "put replaces the symlink rather than following it");
  assert.equal(fs.lstatSync(blob).isSymbolicLink(), false);
  assert.deepEqual(bus.get(ref), payload);
  assert.equal(fs.readFileSync(outside, "utf8"), "secret outside content", "symlink target untouched");
});

test("artifact-bus: constructor rejects unusable dirs and options", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "a-file");
  fs.writeFileSync(file, "x");
  assert.throws(() => new ArtifactBus({ dir: file }), /not a directory/);
  assert.throws(() => new ArtifactBus({ dir: "" }), (e) => e.code === "ERR_INVALID_ARTIFACT_DIR");
  assert.throws(() => new ArtifactBus({ dir: 42 }), (e) => e.code === "ERR_INVALID_ARTIFACT_DIR");
  assert.throws(() => new ArtifactBus({ maxBytes: -1 }), (e) => e instanceof RangeError);
  assert.throws(() => new ArtifactBus({ maxBytes: 1.5 }), (e) => e instanceof RangeError);
  assert.throws(() => new ArtifactBus([]), (e) => e.code === "ERR_INVALID_ARTIFACT_OPTIONS");
  // A nested not-yet-existing dir is created.
  const nested = path.join(dir, "deep", "store");
  const bus = new ArtifactBus({ dir: nested });
  bus.put("nested");
  assert.equal(createArtifactBus({ dir: nested }).has(bus.ref("nested")), true);
});

test("artifact-bus: list/entries/stats stay consistent across mixed puts", () => {
  const bus = createArtifactBus();
  assert.deepEqual(bus.list(), []);
  assert.deepEqual(bus.entries(), []);
  assert.deepEqual(bus.stats(), { count: 0, entries: 0, bytes: 0, totalBytes: 0, persistent: false, dir: null });
  const r1 = bus.put("one");
  const r2 = bus.put("two two");
  bus.put("one");
  assert.deepEqual(bus.list(), [r1, r2].sort());
  assert.deepEqual(bus.entries().map((e) => e.ref), [r1, r2].sort());
  assert.equal(bus.entries().find((e) => e.ref === r1).refCount, 2);
  assert.equal(bus.stats().count, 2);
  assert.equal(bus.stats().bytes, 3 + 7, "unique bytes only");
});
