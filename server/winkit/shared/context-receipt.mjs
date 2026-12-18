/**
 * Context receipts (Astra W07): metadata-only proof of what context actually
 * travelled browser-compile → daemon-assembly → gateway-dispatch.
 *
 * A receipt never carries sensitive bodies: each block is identified by the
 * SHA-256 of its exact UTF-8 text. The receipt digest covers block digests
 * in order joined by the same "\n\n" separator the prompt uses, so reordering,
 * trimming, or dropping a block changes the digest. Runtime overhead (system
 * instructions, tool schemas, daemon summaries, image/compaction cost) rides
 * in `runtimeBlocks` with its own digest, separate from the user bubbles:
 * "Sent verified" is earned only when the dispatched bubble digest equals
 * the compiled bubble digest — never by recomputing a preview locally.
 *
 * Pure JS (incl. SHA-256) so browser, daemon, and tests share one contract.
 */

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

/** SHA-256 hex of the exact UTF-8 encoding of `text`. */
export function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text ?? ""));
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, "0")).join("");
}

export const RECEIPT_STAGES = ["compiled", "assembled", "dispatched"];
export const BLOCK_SEPARATOR = "\n\n";

const utf8Bytes = (text) => new TextEncoder().encode(String(text ?? "")).length;
const estimate = (text) => Math.ceil(String(text ?? "").length / 4);

function receiptBlock(raw, index) {
  const text = typeof raw?.text === "string" ? raw.text : null;
  const digest = typeof raw?.digest === "string" && /^[0-9a-f]{64}$/.test(raw.digest)
    ? raw.digest
    : sha256Hex(text ?? "");
  return {
    id: String(raw?.id ?? `block:${index}`).slice(0, 160),
    bucket: String(raw?.bucket ?? "runtime").slice(0, 64),
    source: String(raw?.source ?? raw?.label ?? raw?.bucket ?? "context").slice(0, 160),
    digest,
    bytes: Number.isFinite(raw?.bytes) ? Math.max(0, Math.round(raw.bytes)) : utf8Bytes(text ?? ""),
    estimatedTokens: Number.isFinite(raw?.estimatedTokens)
      ? Math.max(0, Math.round(raw.estimatedTokens))
      : Number.isFinite(raw?.tokens) ? Math.max(0, Math.round(raw.tokens)) : estimate(text ?? ""),
    disposition: ["included", "trimmed", "omitted"].includes(raw?.disposition) ? raw.disposition : "included",
    ...(raw?.reason ? { reason: String(raw.reason).slice(0, 200) } : {}),
  };
}

/** Digest over ordered block digests joined by the prompt separator. */
export function receiptDigest(blocks) {
  return sha256Hex((blocks ?? []).map((b) => `${b.disposition}:${b.digest}`).join(BLOCK_SEPARATOR));
}

/**
 * Builds a v1 receipt. `blocks` are the user-bubble blocks; `runtimeBlocks`
 * are overhead the user did not author (system/tools/summaries/images).
 * `textDigest` (sha256 of the joined bubble text) lets the daemon/gateway
 * prove the text they received is the text that was compiled.
 */
export function buildContextReceipt({ runId = null, requestId = null, stage, blocks = [], runtimeBlocks = [], text = null, textDigest = null } = {}) {
  if (!RECEIPT_STAGES.includes(stage)) throw new Error(`unknown receipt stage: ${stage}`);
  const cleanBlocks = blocks.map(receiptBlock);
  const cleanRuntime = runtimeBlocks.map(receiptBlock);
  return {
    version: 1,
    runId: runId ? String(runId).slice(0, 128) : null,
    requestId: requestId ? String(requestId).slice(0, 128) : null,
    stage,
    blocks: cleanBlocks,
    runtimeBlocks: cleanRuntime,
    digest: receiptDigest(cleanBlocks),
    runtimeDigest: receiptDigest(cleanRuntime),
    textDigest: textDigest && /^[0-9a-f]{64}$/.test(textDigest) ? textDigest : text != null ? sha256Hex(text) : null,
    estimatedTokens: cleanBlocks.reduce((n, b) => n + b.estimatedTokens, 0),
    runtimeEstimatedTokens: cleanRuntime.reduce((n, b) => n + b.estimatedTokens, 0),
  };
}

/** Bounded validation of an untrusted receipt (client → daemon). Null when malformed. */
export function sanitizeContextReceipt(raw, stage) {
  if (!raw || typeof raw !== "object" || raw.version !== 1) return null;
  if (stage && raw.stage !== stage) return null;
  if (!RECEIPT_STAGES.includes(raw.stage)) return null;
  const blocks = Array.isArray(raw.blocks) ? raw.blocks.slice(0, 512) : null;
  if (!blocks || raw.blocks.length > 512 || blocks.some((b) =>
    !/^[0-9a-f]{64}$/.test(b?.digest) || !Number.isSafeInteger(b.bytes) || b.bytes < 0)) return null;
  try {
    const receipt = buildContextReceipt({
      runId: raw.runId, requestId: raw.requestId, stage: raw.stage,
      blocks, runtimeBlocks: Array.isArray(raw.runtimeBlocks) ? raw.runtimeBlocks.slice(0, 64) : [],
      textDigest: raw.textDigest,
    });
    // A receipt whose claimed digest disagrees with its blocks is forged/corrupt.
    if (raw.digest !== receipt.digest) return null;
    return receipt;
  } catch {
    return null;
  }
}

/** Reconstruct boundaries by byte count, never by splitting user text on blank lines. */
export function matchesContextBytes(receipt, text) {
  if (!receipt || typeof text !== "string" || receipt.textDigest !== sha256Hex(text) ||
      receipt.digest !== receiptDigest(receipt.blocks)) return false;
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let pos = 0;
  try {
    for (const [i, block] of receipt.blocks.entries()) {
      if (i && (bytes[pos++] !== 10 || bytes[pos++] !== 10)) return false;
      const end = pos + block.bytes;
      if (end > bytes.length || block.disposition === "omitted" ||
          sha256Hex(decoder.decode(bytes.subarray(pos, end))) !== block.digest) return false;
      pos = end;
    }
    return pos === bytes.length;
  } catch { return false; }
}

/**
 * Badge state for one send. Sent-verified requires a dispatched receipt whose
 * bubble digest equals the compiled digest; anything opaque stays Unknown.
 */
export function receiptBadge({ compiled = null, assembled = null, dispatched = null, sent = false } = {}) {
  if (!compiled) return sent ? "Unknown" : "Draft";
  if (dispatched) return dispatched.digest === compiled.digest && dispatched.textDigest === compiled.textDigest ? "Sent verified" : "Changed";
  if (assembled) return assembled.digest === compiled.digest && assembled.textDigest === compiled.textDigest ? "Assembled" : "Changed";
  return sent ? "Unknown" : "Draft";
}

/** Metadata-only diff between two receipts (no bodies, ever). */
export function diffContextReceipts(prev, next) {
  const before = new Map((prev?.blocks ?? []).map((b) => [b.id, b]));
  const after = new Map((next?.blocks ?? []).map((b) => [b.id, b]));
  const added = [], removed = [], changed = [];
  for (const [id, b] of after) {
    const old = before.get(id);
    if (!old) added.push({ id, bucket: b.bucket, source: b.source, estimatedTokens: b.estimatedTokens });
    else if (old.digest !== b.digest || old.disposition !== b.disposition) {
      changed.push({ id, bucket: b.bucket, source: b.source, from: old.disposition, to: b.disposition, tokenDelta: b.estimatedTokens - old.estimatedTokens });
    }
  }
  for (const [id, b] of before) {
    if (!after.has(id)) removed.push({ id, bucket: b.bucket, source: b.source, estimatedTokens: b.estimatedTokens });
  }
  return {
    added, removed, changed,
    digestChanged: (prev?.digest ?? null) !== (next?.digest ?? null),
    tokenDelta: (next?.estimatedTokens ?? 0) - (prev?.estimatedTokens ?? 0),
    summary: !prev
      ? `${after.size} blocks sent`
      : added.length + removed.length + changed.length === 0
        ? "identical to previous send"
        : `+${added.length} −${removed.length} ~${changed.length} blocks vs previous send`,
  };
}
