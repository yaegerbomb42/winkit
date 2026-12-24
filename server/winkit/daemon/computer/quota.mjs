// Workspace disk quota for computer sessions.
//
// The session workspace is the only rw mount, so quota = bytes under
// that dir. Measured by bounded recursive walk (symlinks not followed,
// entry cap so a fork-bomb of files can't make measurement itself the
// DoS). Enforcement points: before start (refuse), on heartbeat/sweep
// (stop session, keep workspace for inspection/export — never delete
// user work as punishment).
//
// Fail closed: a measurement that could not see the whole workspace
// (entry cap hit, unreadable subdir, stat failure) is a lower bound,
// not a total — reporting it as "under quota with N bytes remaining"
// let a session blow past the limit by hiding bytes where the walk
// stopped or could not read. quotaStatus therefore reports
// complete:false + over:true + reason for such walks; enforcement
// stops/refuses and the workspace stays on disk for cleanup. A missing
// root dir is the one empty case (session not started yet), not an
// error. Hardlinks are counted once per inode: links share storage,
// so per-link counting false-flagged workspaces under quota.
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_QUOTA_BYTES = 2 * 1024 ** 3; // 2 GiB
export const MAX_QUOTA_BYTES = 5 * 1024 ** 3; // James 2026-12-23: 20 GiB too much; env clamped to 5

export function quotaBytes(env = process.env) {
  const n = Number(env.WINKIT_COMPUTER_DISK_GIB);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_QUOTA_BYTES;
  return Math.min(MAX_QUOTA_BYTES, Math.floor(n * 1024 ** 3));
}

export function measureDir(dir, { maxEntries = 200_000, fsImpl = fs } = {}) {
  let bytes = 0, entries = 0, truncated = false, errors = 0;
  const seenInodes = new Set(); // dev:ino of multiply-linked files already counted
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let list;
    try { list = fsImpl.readdirSync(cur, { withFileTypes: true }); } catch (e) {
      if (!(cur === dir && e?.code === "ENOENT")) errors++;
      continue;
    }
    for (const e of list) {
      if (++entries > maxEntries) { truncated = true; stack.length = 0; break; }
      const p = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue; // never follow out of the workspace
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          const st = fsImpl.statSync(p);
          if (st.nlink > 1) {
            const id = `${st.dev}:${st.ino}`;
            if (seenInodes.has(id)) continue;
            seenInodes.add(id);
          }
          bytes += st.size;
        } catch { errors++; }
      }
    }
  }
  return { bytes, entries, truncated, errors };
}

export function quotaStatus(dir, limitBytes, opts) {
  const m = measureDir(dir, opts);
  const complete = !m.truncated && m.errors === 0;
  const reason = m.bytes > limitBytes ? "bytes"
    : m.truncated ? "truncated"
    : m.errors > 0 ? "unreadable"
    : null;
  return {
    ...m,
    limitBytes,
    complete,
    reason,
    over: reason !== null,
    // Unknown when the walk was incomplete — 0, never a fabricated remainder.
    remainingBytes: complete ? Math.max(0, limitBytes - m.bytes) : 0,
  };
}
