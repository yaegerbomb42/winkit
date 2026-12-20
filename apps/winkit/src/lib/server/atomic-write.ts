import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Atomic file write: exclusive-create random temp in the same directory,
 * fsync, rename. Mirrors daemon/core/atomic-files.mjs.
 *
 * Predictable temp names ("<file>.tmp-<pid>") in agent-writable workspace
 * dirs are a symlink jail-escape: a planted symlink at that name is followed
 * by writeFileSync, clobbering the target outside the workspace, and the
 * rename then leaves the destination itself as a symlink out. Exclusive
 * create ("wx") on a crypto-random name never follows a planted link.
 * On any failure the temp file is removed so retries cannot leak copies.
 */
export function writeFileAtomicSync(
  file: string,
  data: string | Buffer,
  { mode = 0o600, dirMode }: { mode?: number; dirMode?: number } = {},
): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, ...(dirMode !== undefined ? { mode: dirMode } : {}) });
  let tmp: string | null = null;
  let fd: number | null = null;
  try {
    for (let attempt = 0; attempt < 8 && fd === null; attempt++) {
      tmp = path.join(dir, ".tmp-" + process.pid + "-" + crypto.randomBytes(6).toString("hex"));
      try {
        fd = fs.openSync(tmp, "wx", mode);
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
      }
    }
    if (fd === null || tmp === null) throw new Error("could not allocate atomic-write temp file");
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
      fd = null;
    }
    try {
      fs.chmodSync(tmp, mode);
    } catch {
      // mode was set at exclusive-create; chmod is belt-and-braces for umask
    }
    fs.renameSync(tmp, file);
    tmp = null; // renamed into place; nothing to clean up
  } catch (e) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
    if (tmp) {
      try { fs.unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    }
    throw e;
  }
}
