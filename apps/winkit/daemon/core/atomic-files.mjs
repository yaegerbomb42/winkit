// Atomic file writes (Astra W02 leaf utility).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Write via temp file + rename in the same directory; fsync temp
 * before rename and the parent directory after it (power-loss durable).
 * On any failure the temp file is removed: a daemon retrying saves on a
 * full disk must not leave a full-size copy behind per attempt.
 */
// Best-effort parent-directory fsync after rename (see public
// atomicWrite): without it a power loss can roll back the directory
// entry and resurrect the previous file despite the temp fsync.
function fsyncDirSync(dir) {
  let fd = null;
  let ok = true;
  try {
    fd = fs.openSync(dir, "r");
    fs.fsyncSync(fd);
  } catch { ok = false; }
  if (fd !== null) { try { fs.closeSync(fd); } catch { ok = false; } }
  return ok;
}

export function writeFileAtomicSync(file, data, { mode = 0o600 } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let tmp = null;
  let fd = null;
  try {
    // Exclusive create: never truncate another writer's in-flight temp.
    for (let attempt = 0; attempt < 8 && fd === null; attempt++) {
      tmp = path.join(dir, ".tmp-" + process.pid + "-" + crypto.randomBytes(6).toString("hex"));
      try { fd = fs.openSync(tmp, "wx", mode); }
      catch (e) { if (e.code !== "EEXIST") throw e; }
    }
    if (fd === null) throw new Error("could not allocate atomic-write temp file");
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); fd = null; }
    try { fs.chmodSync(tmp, mode); } catch {}
    fs.renameSync(tmp, file);
    tmp = null;
    fsyncDirSync(dir); // renamed into place; nothing to clean up
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
    throw e;
  }
}

/**
 * Fail-closed JSON store load. Returns the parsed value, or null when the
 * file does not exist yet (the only "fresh store" case). A corrupt,
 * symlinked, oversized, or unreadable file throws `store_corrupt` and is
 * never reset: silently treating it as empty lets the next write erase the
 * evidence (auth records, revocations, scope grants) with no trace.
 */
export function readJsonStoreSync(file, { maxBytes = 16 * 1024 * 1024, label = "store" } = {}) {
  const corrupt = () => {
    const err = new Error(label + " file is corrupt or unreadable; refusing to reset it (restore or archive it manually)");
    err.code = "store_corrupt";
    return err;
  };
  let raw;
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size > maxBytes) throw corrupt();
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    if (e.code === "store_corrupt") throw e;
    throw corrupt();
  }
  try { return JSON.parse(raw); } catch { throw corrupt(); }
}

export function storeCorruptError(label = "store") {
  const err = new Error(label + " file is corrupt or unreadable; refusing to reset it (restore or archive it manually)");
  err.code = "store_corrupt";
  return err;
}
