// Atomic file writes (Astra W02 leaf utility).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/** Write via temp file + rename in the same directory; fsync before rename. */
export function writeFileAtomicSync(file, data, { mode = 0o600 } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, ".tmp-" + process.pid + "-" + crypto.randomBytes(6).toString("hex"));
  const fd = fs.openSync(tmp, "w", mode);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.chmodSync(tmp, mode); } catch {}
  fs.renameSync(tmp, file);
}
