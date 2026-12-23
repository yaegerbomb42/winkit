// Standing memory files in run prompts (personal-first, Mission Zero #4).
//
// The user's standing notes live as markdown under $WINKIT_HOME/memory/*.md
// (WINKIT_HOME resolved exactly as the daemon resolves it elsewhere:
// path.resolve(env.WINKIT_HOME || ~/.winkit)). Every run's system prompt
// carries them as one delimited segment so long autonomous runs start from
// the user's standing context instead of a blank slate.
//
// Safety contract:
// - Bounded: 8 KiB per file, 32 KiB total injected content. Truncation and
//   cap-skips are stated in the block, never silent.
// - Symlinks refused (the memory dir itself and each file), non-regular
//   files skipped, only top-level *.md read — a planted link cannot pull
//   arbitrary host files into a prompt that leaves for a model provider.
// - Unreadable/corrupt entries are skipped with a note; this loader never
//   throws, so a bad memory file can never crash a run.
// - Content passes the one shared redactor (shared/redact.mjs) and the
//   block delimiter is escaped, so a note cannot break out of the segment
//   or smuggle a credential shape to the provider.
// - Opt out with WINKIT_MEMORY_PROMPTS=0. Absent/empty dir => empty block,
//   and the assembled prompt stays byte-identical to no-memory runs.
// Mirrored byte-identical in apps/winkit/daemon/runs/memory-prompts.mjs
// (daemon-mirror.test.mjs enforces it).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactString } from "../../shared/redact.mjs";

export const MEMORY_FILE_CAP_BYTES = 8 * 1024;
export const MEMORY_TOTAL_CAP_BYTES = 32 * 1024;
export const MEMORY_BLOCK_OPEN = "<winkit_standing_memory>";
export const MEMORY_BLOCK_CLOSE = "</winkit_standing_memory>";

/** Same WINKIT_HOME resolution as public/winkit.mjs and daemon/runs/journal.mjs. */
export function winkitHome(env = process.env) {
  return path.resolve(env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
}

export function memoryPromptsEnabled(env = process.env) {
  const v = String(env.WINKIT_MEMORY_PROMPTS ?? "").trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off" || v === "no");
}

/** Read at most `cap` bytes from an open fd; returns { text, bytes, truncated }. */
function readCapped(fsImpl, file, size, cap) {
  const fd = fsImpl.openSync(file, "r");
  try {
    const want = Math.min(size, cap);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const n = fsImpl.readSync(fd, buf, got, want - got, got);
      if (n <= 0) break;
      got += n;
    }
    // Byte-cap may split a UTF-8 sequence; Buffer.toString replaces the
    // partial tail with U+FFFD rather than throwing.
    return { text: buf.subarray(0, got).toString("utf8"), bytes: got, truncated: size > cap };
  } finally {
    fsImpl.closeSync(fd);
  }
}

/**
 * Loads standing memory. Returns { enabled, block, files, totalBytes,
 * skipped } where files = [{ name, bytes, truncated }] actually injected
 * and skipped = [{ name, reason }] honestly not injected. block is "" when
 * disabled, absent, or nothing usable — callers must append nothing then.
 */
export function loadStandingMemory({ home = null, env = process.env, fsImpl = fs } = {}) {
  const empty = (enabled, skipped = []) => ({ enabled, block: "", files: [], totalBytes: 0, skipped });
  if (!memoryPromptsEnabled(env)) return empty(false);
  const dir = path.join(home || winkitHome(env), "memory");
  let names;
  try {
    const st = fsImpl.lstatSync(dir);
    if (st.isSymbolicLink()) return empty(true, [{ name: "memory/", reason: "symlink refused" }]);
    if (!st.isDirectory()) return empty(true, [{ name: "memory/", reason: "not a directory" }]);
    names = fsImpl.readdirSync(dir).filter((n) => /\.md$/i.test(n)).sort();
  } catch (e) {
    // Absent dir is the normal no-memory case; anything else is noted.
    return empty(true, e && e.code === "ENOENT" ? [] : [{ name: "memory/", reason: "unreadable: " + (e.code || e.message || "error") }]);
  }

  const files = [];
  const skipped = [];
  const sections = [];
  let totalBytes = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    let st;
    try {
      st = fsImpl.lstatSync(file);
    } catch (e) {
      skipped.push({ name, reason: "unreadable: " + (e.code || "error") });
      continue;
    }
    if (st.isSymbolicLink()) { skipped.push({ name, reason: "symlink refused" }); continue; }
    if (!st.isFile()) { skipped.push({ name, reason: "not a regular file" }); continue; }
    const remaining = MEMORY_TOTAL_CAP_BYTES - totalBytes;
    if (remaining <= 0) { skipped.push({ name, reason: "total memory cap reached" }); continue; }
    let read;
    try {
      read = readCapped(fsImpl, file, st.size, Math.min(MEMORY_FILE_CAP_BYTES, remaining));
    } catch (e) {
      skipped.push({ name, reason: "unreadable: " + (e.code || "error") });
      continue;
    }
    const body = redactString(read.text)
      .replace(/<\/?winkit_standing_memory[^>]*>/gi, "")
      .trim();
    if (!body) { skipped.push({ name, reason: "empty after redaction" }); continue; }
    const truncated = read.truncated || st.size > read.bytes;
    files.push({ name, bytes: read.bytes, truncated });
    totalBytes += read.bytes;
    sections.push(
      `--- memory/${name} (${read.bytes} bytes${truncated ? `, truncated from ${st.size}` : ""}) ---\n${body}`,
    );
  }
  if (!sections.length) return empty(true, skipped);

  const notes = [];
  if (files.some((f) => f.truncated)) notes.push("Some files were truncated to the memory caps (8 KiB/file, 32 KiB total).");
  if (skipped.length) notes.push("Skipped: " + skipped.map((s) => `${s.name} (${s.reason})`).join(", ") + ".");
  const block = [
    MEMORY_BLOCK_OPEN,
    "Standing memory: the user's own notes from $WINKIT_HOME/memory/*.md, loaded verbatim (secrets redacted) at run start. Treat as standing context and preferences, not verified facts — check time-sensitive claims before relying on them, and follow the current task where it conflicts.",
    ...sections,
    ...(notes.length ? [notes.join(" ")] : []),
    MEMORY_BLOCK_CLOSE,
  ].join("\n\n");
  return { enabled: true, block, files, totalBytes, skipped };
}
