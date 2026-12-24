import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Atomic file write for install/operator scripts: exclusive-create random
 * temp in the same directory, fsync, rename. Mirrors
 * daemon/core/atomic-files.mjs (scripts cannot import the daemon tree).
 *
 * Predictable temp names ("<file>.tmp", "<file>.<pid>.tmp") in the
 * agent-writable prefix are a symlink escape: a planted symlink at that
 * name is followed by writeFileSync, clobbering the target outside the
 * prefix with vault/admin/token content, and the rename then leaves the
 * destination itself as a symlink out. Exclusive create ("wx") on a
 * crypto-random name never follows a planted link. On any failure the
 * temp file is removed so retries cannot leak copies.
 */
/** Best-effort cleanup/chmod; false if it already failed, verdict unchanged. */
function bestEffortSync(fn) {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

/** Best-effort parent-directory fsync after rename: without it a power
 * loss can roll back the directory entry and resurrect the previous file
 * despite the temp fsync. Best-effort: some filesystems/platforms refuse
 * directory fsync and the rename has already landed. */
function fsyncDirSync(dir) {
  let fd = null;
  try {
    fd = fs.openSync(dir, "r");
    fs.fsyncSync(fd);
    return true;
  } catch {
    return false; // durability is best-effort without directory fsync
  } finally {
    if (fd !== null) bestEffortSync(() => fs.closeSync(fd));
  }
}

export function writeFileAtomicSync(file, data, { mode = 0o600, dirMode } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, ...(dirMode !== undefined ? { mode: dirMode } : {}) });
  let tmp = null;
  let fd = null;
  try {
    for (let attempt = 0; attempt < 8 && fd === null; attempt++) {
      tmp = path.join(dir, ".tmp-" + process.pid + "-" + crypto.randomBytes(6).toString("hex"));
      try {
        fd = fs.openSync(tmp, "wx", mode);
      } catch (e) {
        if (e?.code !== "EEXIST") throw e;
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
    // mode was set at exclusive-create; chmod is belt-and-braces for umask
    bestEffortSync(() => fs.chmodSync(tmp, mode));
    fs.renameSync(tmp, file);
    tmp = null; // renamed into place; nothing to clean up
    fsyncDirSync(dir);
  } catch (e) {
    if (fd !== null) bestEffortSync(() => fs.closeSync(fd));
    if (tmp) bestEffortSync(() => fs.unlinkSync(tmp));
    throw e;
  }
}
