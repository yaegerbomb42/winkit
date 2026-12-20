// Atomic file writes (Astra W02 leaf utility).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Write via temp file + rename in the same directory; fsync before rename.
 * On any failure the temp file is removed: a daemon retrying saves on a
 * full disk must not leave a full-size copy behind per attempt.
 */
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
    tmp = null; // renamed into place; nothing to clean up
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
    throw e;
  }
}
