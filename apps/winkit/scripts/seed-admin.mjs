#!/usr/bin/env node
// Idempotent admin seeding: npm run seed:admin
// Reads WINKIT_ADMIN_EMAIL and WINKIT_ADMIN_PASSWORD from the environment or .env.local (gitignored).
// Creates or updates the admin user with role=admin and tier=paid. Never prints the password.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomicSync } from "./lib/atomic-write.mjs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

// Batch-3 (builder-62): minimal local logCatch (logging-only; Batch-1 daemon semantics).
function logCatch(tag, err) {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:seed-admin:${tag}] ${err && err.code ? err.code + " " : ""}${msg}`);
}


function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}
if (IS_MAIN) {
  loadEnvFile(path.resolve(".env.local"));
  loadEnvFile(path.resolve(".env"));

  const email = String(process.env.WINKIT_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.WINKIT_ADMIN_PASSWORD || "");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error("seed:admin: set WINKIT_ADMIN_EMAIL in .env.local");
    process.exit(1);
  }
  if (password.length < 8) {
    console.error("seed:admin: set WINKIT_ADMIN_PASSWORD (at least 8 characters) in .env.local");
    process.exit(1);
  }

  const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
  function hashPassword(pw) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(pw, salt, 64, { ...SCRYPT, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2 });
    return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
  }

  function verifyPassword(pw, stored) {
    const parts = String(stored || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const [, n, r, p, salt, hash] = parts;
    const expected = Buffer.from(hash, "base64");
    try {
      const actual = crypto.scryptSync(pw, Buffer.from(salt, "base64"), expected.length, {
        N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2,
      });
      return expected.length > 0 && crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }
  const epochOf = (u) => (Number.isInteger(u?.sessionEpoch) && u.sessionEpoch > 0 ? u.sessionEpoch : 0);

  const authFile = (home) => path.join(home, "auth.json");
  const lockError = (e) => new Error("seed:admin: auth store lock unavailable (" + String(e?.code || e?.message || "error") + "); refusing unlocked write");
  const lockTimeoutError = () => new Error("seed:admin: auth store is locked by another process; refusing unlocked write (retry, or remove a stale auth.json.lock)");

  /* ───────────── auth.json cross-process RMW lock ─────────────
   * Three processes write auth.json (daemon admin-auth, Next
   * FileAuthBackend, seed-admin script). Every read-modify-write holds
   * auth.json.lock, created O_EXCL ("wx"), across load->mutate->save.
   * Contention waits a bounded time, then fails closed — an unlocked
   * write is never the fallback. A lock is stolen only when provably
   * stale: same-host owner pid dead, or lock older than the stale bound
   * (critical sections are load+save, milliseconds; a holder older than
   * that crashed or wedged). Steal is rename-verify-restore so a fresh
   * lock that replaced the stale one in the race window is put back,
   * never displaced. Release unlinks only our own token. Reads stay
   * unlocked: saves are atomic renames, so readers see a complete old
   * or new file. The protocol is duplicated in each writer (daemon,
   * Next auth.ts both mirrors, seed-admin both mirrors) because they
   * cannot import each other; tests/auth-rmw-lock.test.mjs guards parity.
   * Not a network-filesystem lock: same-host processes only.
   */
  const heldAuthLocks = new Set();
  
  /** Best-effort cleanup; false if it already failed, verdict unchanged. */
  function bestEffortSync(fn) {
    try {
      fn();
      return true;
    } catch {
      return false;
    }
  }

  function authLockTiming() {
    const clamp = (v, dflt, lo, hi) => {
      const n = Number(v);
      return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(hi, Math.max(lo, n)) : dflt;
    };
    return {
      timeoutMs: clamp(process.env.WINKIT_AUTH_LOCK_TIMEOUT_MS, 10_000, 0, 60_000),
      staleMs: clamp(process.env.WINKIT_AUTH_LOCK_STALE_MS, 30_000, 100, 600_000),
    };
  }

  function sleepSync(ms) {
    if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }

  function pidAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return !!e && e.code === "EPERM";
    }
  }

  function acquireAuthLock(home) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const lock = authFile(home) + ".lock";
    if (heldAuthLocks.has(lock)) return null; // re-entrant: same call stack, sync code cannot interleave
    const { timeoutMs, staleMs } = authLockTiming();
    const token = crypto.randomBytes(12).toString("hex");
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const fd = fs.openSync(lock, "wx", 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, hostname: os.hostname(), token, createdAt: new Date().toISOString() }));
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        heldAuthLocks.add(lock);
        return { lock, token };
      } catch (e) {
        if (!e || e.code !== "EEXIST") throw lockError(e);
      }
      // Someone else holds it. Inspect before deciding to wait or steal.
      let stat = null;
      let raw = null;
      try {
        stat = fs.statSync(lock);
        raw = fs.readFileSync(lock, "utf8");
      } catch {
        // Holder released between create and inspect; retry at once.
        if (Date.now() >= deadline) throw lockTimeoutError();
        continue;
      }
      let owner = null;
      try { owner = JSON.parse(raw); } catch { owner = null; }
      const ageMs = Date.now() - stat.mtimeMs;
      const deadSameHost = !!owner && owner.hostname === os.hostname()
        && Number.isInteger(owner.pid) && owner.pid > 0 && !pidAlive(owner.pid);
      if (ageMs > staleMs || (deadSameHost && ageMs > 1_000)) {
        // Steal by rename: exactly one stealer wins the rename. If the
        // renamed content is not the stale lock we inspected, a fresh
        // holder replaced it in the race window — restore it untouched.
        const renamed = lock + ".stale." + process.pid + "." + crypto.randomBytes(6).toString("hex");
        try {
          fs.renameSync(lock, renamed);
        } catch {
          if (Date.now() >= deadline) throw lockTimeoutError();
          continue;
        }
        let displaced = null;
        try { displaced = fs.readFileSync(renamed, "utf8"); } catch { displaced = null; }
        if (displaced !== raw) {
          bestEffortSync(() => fs.linkSync(renamed, lock)); // slot may already be retaken
        }
        bestEffortSync(() => fs.unlinkSync(renamed));
        if (Date.now() >= deadline) throw lockTimeoutError();
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw lockTimeoutError();
      sleepSync(Math.min(remaining, 10 + Math.floor(Math.random() * 15)));
    }
  }

  function releaseAuthLock(handle) {
    if (!handle) return;
    heldAuthLocks.delete(handle.lock);
    // Already stolen/removed is fine: nothing of ours to release.
    bestEffortSync(() => {
      const owner = JSON.parse(fs.readFileSync(handle.lock, "utf8"));
      if (owner && owner.token === handle.token) fs.unlinkSync(handle.lock);
    });
  }

  function withAuthStoreLock(home, fn) {
    const handle = acquireAuthLock(home);
    try {
      return fn();
    } finally {
      releaseAuthLock(handle);
    }
  }

  const home = path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));

  function seedFileLocked() {
    const file = path.join(home, "auth.json");
    let data = { v: 1, users: [], sessions: [] };
    // Absent auth.json is the only empty store. A corrupt one must stop
    // the seed, never be overwritten (that would wipe every user/session).
    let raw = null;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (!e || e.code !== "ENOENT") throw new Error("seed:admin: auth store is corrupt or unreadable; refusing to overwrite it (fix or remove auth.json)");
    }
    if (raw !== null) {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { throw new Error("seed:admin: auth store is corrupt (invalid JSON); refusing to overwrite it (fix or remove auth.json)"); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || (parsed.users !== undefined && !Array.isArray(parsed.users))
        || (parsed.sessions !== undefined && !Array.isArray(parsed.sessions))) {
        throw new Error("seed:admin: auth store is corrupt (unexpected shape); refusing to overwrite it (fix or remove auth.json)");
      }
      data = { v: 1, users: [], sessions: [], ...parsed };
    }
    const now = new Date().toISOString();
    let user = data.users.find((u) => u.email === email);
    let action = "updated";
    if (!user) {
      user = { id: "usr_" + crypto.randomBytes(10).toString("hex"), email, createdAt: now, computeMode: "local" };
      data.users.push(user);
      action = "created";
    }
    // Same password + already admin: keep hash and sessionEpoch so re-running
    // the seed does not revoke live admin sessions. Any real credential or
    // role change bumps the epoch, revoking them (daemon authenticate()).
    const unchanged = action === "updated" && user.role === "admin" && verifyPassword(password, user.passwordHash);
    Object.assign(user, {
      passwordHash: unchanged ? user.passwordHash : hashPassword(password),
      role: "admin", tier: "paid", computeMode: user.computeMode === "vps" ? "vps" : "local", updatedAt: now,
      sessionEpoch: unchanged || action === "created" ? epochOf(user) : epochOf(user) + 1,
    });
    writeFileAtomicSync(file, JSON.stringify(data, null, 2), { mode: 0o600, dirMode: 0o700 });
    return { action, store: "file" };
  }

  async function seedFile() {
    // Whole load->mutate->save under the shared auth.json lock: a daemon
    // upsert or Next session insert landing mid-seed must not be wiped.
    return withAuthStoreLock(home, seedFileLocked);
  }

  async function seedPostgres() {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await pool.query(`create table if not exists users (
        id text primary key, email text not null unique, password_hash text not null,
        role text not null default 'user', tier text not null default 'free', compute_mode text not null default 'local',
        created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
      const existing = (await pool.query("select id, password_hash, role from users where email = $1", [email])).rows[0];
      if (existing && existing.role === "admin" && verifyPassword(password, existing.password_hash)) {
        return { action: "updated", store: "postgres" };
      }
      const r = await pool.query(
        `insert into users (id, email, password_hash, role, tier) values ($1, $2, $3, 'admin', 'paid')
         on conflict (email) do update set password_hash = excluded.password_hash, role = 'admin', tier = 'paid', updated_at = now()
         returning id, (xmax = 0) as inserted`,
        ["usr_" + crypto.randomBytes(10).toString("hex"), email, hashPassword(password)],
      );
      // Credential/role change revokes outstanding sessions (Next store;
      // the daemon file store revokes via sessionEpoch instead).
      await pool.query("delete from auth_sessions where user_id = $1", [r.rows[0].id]);
      return { action: r.rows[0]?.inserted ? "created" : "updated", store: "postgres" };
    } finally {
      await pool.end();
    }
  }

  const result = process.env.DATABASE_URL ? await seedPostgres() : await seedFile();
  console.log("seed:admin: " + result.action + " admin " + email + " (role=admin, tier=paid, store=" + result.store + ")");

}
