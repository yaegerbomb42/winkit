// Workspace disk quota for computer sessions.
//
// The session workspace is the only rw mount, so quota = bytes under
// that dir. Measured by bounded recursive walk (symlinks not followed,
// entry cap so a fork-bomb of files can't make measurement itself the
// DoS). Enforcement points: before start (refuse), on heartbeat/sweep
// (stop session, keep workspace for inspection/export — never delete
// user work as punishment).
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_QUOTA_BYTES = 2 * 1024 ** 3; // 2 GiB
export const MAX_QUOTA_BYTES = 20 * 1024 ** 3;

export function quotaBytes(env = process.env) {
  const n = Number(env.WINKIT_COMPUTER_DISK_GIB);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_QUOTA_BYTES;
  return Math.min(MAX_QUOTA_BYTES, Math.floor(n * 1024 ** 3));
}

export function measureDir(dir, { maxEntries = 200_000, fsImpl = fs } = {}) {
  let bytes = 0, entries = 0, truncated = false;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let list;
    try { list = fsImpl.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      if (++entries > maxEntries) { truncated = true; stack.length = 0; break; }
      const p = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue; // never follow out of the workspace
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { bytes += fsImpl.statSync(p).size; } catch {} }
    }
  }
  return { bytes, entries, truncated };
}

export function quotaStatus(dir, limitBytes, opts) {
  const m = measureDir(dir, opts);
  return { ...m, limitBytes, over: m.bytes > limitBytes, remainingBytes: Math.max(0, limitBytes - m.bytes) };
}
