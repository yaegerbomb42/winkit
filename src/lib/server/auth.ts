/**
 * Dead-simple email + password accounts.
 *
 * - Passwords: Node crypto.scrypt (N=2^15, r=8, p=1) with a per-user random salt.
 * - Sessions: random 256-bit tokens; only their SHA-256 is stored. The cookie carries
 *   "<token>.<hmac>" signed with a server secret, is HttpOnly, SameSite=Lax and Secure on HTTPS.
 * - Storage: PostgreSQL (users / auth_sessions) when DATABASE_URL is set, otherwise a private
 *   JSON file ~/.winkit/auth.json (0600), so accounts work with zero database setup.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { winkitHome, writePrivateFile } from "./vault";

export type Role = "admin" | "user";
export type Tier = "free" | "paid";
export type ComputeMode = "local" | "vps";

export type UserRecord = {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  tier: Tier;
  computeMode: ComputeMode;
  /** Bumped on password rotation / role change; sessions minted at an older epoch are revoked. */
  sessionEpoch?: number;
  createdAt: string;
  updatedAt: string;
};

export type PublicUser = Omit<UserRecord, "passwordHash" | "sessionEpoch">;

export type SessionRecord = { id: string; userId: string; tokenHash: string; expiresAt: string; createdAt: string; epoch?: number };

export const SESSION_COOKIE = "winkit_auth";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64 };

export const normalizeEmail = (email: string) => String(email ?? "").trim().toLowerCase();
export const isValidEmail = (email: string) => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2 });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = String(stored || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64");
  try {
    const actual = crypto.scryptSync(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2 });
    return expected.length > 0 && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 8) return "password must be at least 8 characters";
  if (password.length > 256) return "password is too long";
  return null;
}

export const toPublicUser = (u: UserRecord): PublicUser => {
  const { passwordHash: _h, sessionEpoch: _e, ...rest } = u;
  void _h;
  void _e;
  return rest;
};

const epochOf = (u: Pick<UserRecord, "sessionEpoch"> | null | undefined) =>
  Number.isInteger(u?.sessionEpoch) && (u?.sessionEpoch as number) > 0 ? (u?.sessionEpoch as number) : 0;

/* ───────────── storage backends ───────────── */

interface AuthBackend {
  kind: "postgres" | "file";
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  insertUser(u: UserRecord): Promise<void>;
  updateUser(id: string, patch: Partial<UserRecord>): Promise<UserRecord | null>;
  countUsers(): Promise<number>;
  insertSession(s: SessionRecord): Promise<void>;
  findSession(tokenHash: string): Promise<SessionRecord | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;
}

const authFile = (home: string) => path.join(home, "auth.json");
const lockError = (e: unknown) => new Error("auth store lock unavailable (" + String((e as NodeJS.ErrnoException)?.code || (e as Error)?.message || "error") + "); refusing unlocked write");
const lockTimeoutError = () => new Error("auth store is locked by another process; refusing unlocked write (retry, or remove a stale auth.json.lock)");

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
const heldAuthLocks = new Set<string>();

/** Best-effort cleanup; false if it already failed, verdict unchanged. */
function bestEffortSync(fn: () => void) {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

function authLockTiming(): { timeoutMs: number; staleMs: number } {
  const clamp = (v: string | undefined, dflt: number, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  return {
    timeoutMs: clamp(process.env.WINKIT_AUTH_LOCK_TIMEOUT_MS, 10_000, 0, 60_000),
    staleMs: clamp(process.env.WINKIT_AUTH_LOCK_STALE_MS, 30_000, 100, 600_000),
  };
}

function sleepSync(ms: number) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!(e as NodeJS.ErrnoException)?.code && (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function acquireAuthLock(home: string): { lock: string; token: string } | null {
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
      if (!(e as NodeJS.ErrnoException) || (e as NodeJS.ErrnoException).code !== "EEXIST") throw lockError(e);
    }
    // Someone else holds it. Inspect before deciding to wait or steal.
    let stat: fs.Stats | null = null;
    let raw: string | null = null;
    try {
      stat = fs.statSync(lock);
      raw = fs.readFileSync(lock, "utf8");
    } catch {
      // Holder released between create and inspect; retry at once.
      if (Date.now() >= deadline) throw lockTimeoutError();
      continue;
    }
    let owner: { pid?: unknown; hostname?: unknown; token?: unknown } | null = null;
    try { owner = JSON.parse(raw); } catch { owner = null; }
    const ageMs = Date.now() - (stat as fs.Stats).mtimeMs;
    const deadSameHost = !!owner && owner.hostname === os.hostname()
      && Number.isInteger(owner.pid) && (owner.pid as number) > 0 && !pidAlive(owner.pid as number);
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
      let displaced: string | null = null;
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

function releaseAuthLock(handle: { lock: string; token: string } | null) {
  if (!handle) return;
  heldAuthLocks.delete(handle.lock);
  // Already stolen/removed is fine: nothing of ours to release.
  bestEffortSync(() => {
    const owner = JSON.parse(fs.readFileSync(handle.lock, "utf8"));
    if (owner && owner.token === handle.token) fs.unlinkSync(handle.lock);
  });
}

export function withAuthStoreLock<T>(home: string, fn: () => T): T {
  const handle = acquireAuthLock(home);
  try {
    return fn();
  } finally {
    releaseAuthLock(handle);
  }
}

type FileShape = { v: 1; users: UserRecord[]; sessions: SessionRecord[] };

class FileAuthBackend implements AuthBackend {
  kind = "file" as const;
  private get file() {
    return path.join(winkitHome(), "auth.json");
  }
  private load(): FileShape {
    // Absent auth.json is the only empty store (first run). A present
    // but unreadable/misshapen file fails closed: reading it as empty
    // would let the next insert/update overwrite it, wiping every
    // user and session (daemon admin-auth.mjs enforces the same rule).
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { v: 1, users: [], sessions: [] };
      throw new Error("auth store is corrupt or unreadable; refusing to treat it as empty (fix or remove auth.json)");
    }
    let j: FileShape;
    try {
      j = JSON.parse(raw) as FileShape;
    } catch {
      throw new Error("auth store is corrupt (invalid JSON); refusing to treat it as empty (fix or remove auth.json)");
    }
    if (!j || typeof j !== "object" || Array.isArray(j)
      || (j.users !== undefined && !Array.isArray(j.users))
      || (j.sessions !== undefined && !Array.isArray(j.sessions))) {
      throw new Error("auth store is corrupt (unexpected shape); refusing to treat it as empty (fix or remove auth.json)");
    }
    return { v: 1, users: j.users ?? [], sessions: j.sessions ?? [] };
  }
  private save(d: FileShape) {
    const now = Date.now();
    d.sessions = d.sessions.filter((s) => Date.parse(s.expiresAt) > now);
    writePrivateFile(this.file, JSON.stringify(d, null, 2));
  }
  async findUserByEmail(email: string) {
    return this.load().users.find((u) => u.email === email) ?? null;
  }
  async findUserById(id: string) {
    return this.load().users.find((u) => u.id === id) ?? null;
  }
  // Every mutation is one locked load->mutate->save (see lock protocol
  // above); reads stay unlocked because saves are atomic renames.
  private mutate<T>(fn: (d: FileShape) => T): T {
    return withAuthStoreLock(winkitHome(), () => {
      const d = this.load();
      const result = fn(d);
      this.save(d);
      return result;
    });
  }
  async insertUser(u: UserRecord) {
    this.mutate((d) => {
      if (d.users.some((x) => x.email === u.email)) throw new Error("email already registered");
      d.users.push(u);
    });
  }
  async updateUser(id: string, patch: Partial<UserRecord>) {
    return this.mutate((d) => {
      const u = d.users.find((x) => x.id === id);
      if (!u) return null;
      Object.assign(u, patch, { id: u.id, updatedAt: new Date().toISOString() });
      return u;
    });
  }
  async countUsers() {
    return this.load().users.length;
  }
  async insertSession(s: SessionRecord) {
    this.mutate((d) => {
      d.sessions.push(s);
    });
  }
  async findSession(tokenHash: string) {
    return this.load().sessions.find((s) => s.tokenHash === tokenHash) ?? null;
  }
  async deleteSession(tokenHash: string) {
    this.mutate((d) => {
      d.sessions = d.sessions.filter((s) => s.tokenHash !== tokenHash);
    });
  }
  async deleteUserSessions(userId: string) {
    this.mutate((d) => {
      d.sessions = d.sessions.filter((s) => s.userId !== userId);
    });
  }
}

class PgAuthBackend implements AuthBackend {
  kind = "postgres" as const;
  private ready: Promise<void> | null = null;
  private async pool() {
    const { pool } = await import("../../db");
    if (!pool) throw new Error("database not configured");
    if (!this.ready) this.ready = ensureAuthTables(pool);
    await this.ready;
    return pool;
  }
  private map(r: Record<string, unknown>): UserRecord {
    return {
      id: String(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      role: r.role === "admin" ? "admin" : "user",
      tier: r.tier === "paid" ? "paid" : "free",
      computeMode: r.compute_mode === "vps" ? "vps" : "local",
      createdAt: new Date(r.created_at as string).toISOString(),
      updatedAt: new Date(r.updated_at as string).toISOString(),
    };
  }
  async findUserByEmail(email: string) {
    const r = await (await this.pool()).query("select * from users where email = $1", [email]);
    return r.rows[0] ? this.map(r.rows[0]) : null;
  }
  async findUserById(id: string) {
    const r = await (await this.pool()).query("select * from users where id = $1", [id]);
    return r.rows[0] ? this.map(r.rows[0]) : null;
  }
  async insertUser(u: UserRecord) {
    await (await this.pool()).query(
      "insert into users (id, email, password_hash, role, tier, compute_mode, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8)",
      [u.id, u.email, u.passwordHash, u.role, u.tier, u.computeMode, u.createdAt, u.updatedAt],
    );
  }
  async updateUser(id: string, patch: Partial<UserRecord>) {
    const cur = await this.findUserById(id);
    if (!cur) return null;
    const next = { ...cur, ...patch, id, updatedAt: new Date().toISOString() };
    await (await this.pool()).query("update users set email=$2, password_hash=$3, role=$4, tier=$5, compute_mode=$6, updated_at=$7 where id=$1", [
      id,
      next.email,
      next.passwordHash,
      next.role,
      next.tier,
      next.computeMode,
      next.updatedAt,
    ]);
    return next;
  }
  async countUsers() {
    const r = await (await this.pool()).query("select count(*)::int as n from users");
    return Number(r.rows[0]?.n ?? 0);
  }
  async insertSession(s: SessionRecord) {
    await (await this.pool()).query("insert into auth_sessions (id, user_id, token_hash, expires_at, created_at) values ($1,$2,$3,$4,$5)", [s.id, s.userId, s.tokenHash, s.expiresAt, s.createdAt]);
  }
  async findSession(tokenHash: string) {
    const r = await (await this.pool()).query("select * from auth_sessions where token_hash = $1 and expires_at > now()", [tokenHash]);
    const s = r.rows[0];
    return s ? { id: String(s.id), userId: String(s.user_id), tokenHash: String(s.token_hash), expiresAt: new Date(s.expires_at).toISOString(), createdAt: new Date(s.created_at).toISOString() } : null;
  }
  async deleteSession(tokenHash: string) {
    await (await this.pool()).query("delete from auth_sessions where token_hash = $1", [tokenHash]);
  }
  async deleteUserSessions(userId: string) {
    await (await this.pool()).query("delete from auth_sessions where user_id = $1", [userId]);
  }
}

/** Creates the auth tables if a migration has not been run (idempotent, matches src/db/schema.ts). */
export async function ensureAuthTables(pool: { query: (sql: string) => Promise<unknown> }) {
  await pool.query(`create table if not exists users (
    id text primary key,
    email text not null unique,
    password_hash text not null,
    role text not null default 'user',
    tier text not null default 'free',
    compute_mode text not null default 'local',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`);
  await pool.query(`create table if not exists auth_sessions (
    id text primary key,
    user_id text not null references users(id) on delete cascade,
    token_hash text not null unique,
    expires_at timestamptz not null,
    created_at timestamptz not null default now()
  )`);
}

const authBackends: { postgres: AuthBackend | null; file: AuthBackend | null } = { postgres: null, file: null };

/**
 * One backend instance per storage kind, so the Postgres DDL promise (`ready`) is created once
 * per process instead of on every login, and file reads share a single instance too.
 */
export function authBackend(): AuthBackend {
  const kind = process.env.DATABASE_URL ? "postgres" : "file";
  if (!authBackends[kind]) authBackends[kind] = kind === "postgres" ? new PgAuthBackend() : new FileAuthBackend();
  return authBackends[kind] as AuthBackend;
}

/* ───────────── cookie signing ───────────── */

function cookieSecret(): Buffer {
  if (process.env.WINKIT_AUTH_SECRET) return crypto.createHash("sha256").update(process.env.WINKIT_AUTH_SECRET).digest();
  const file = path.join(winkitHome(), "auth.secret");
  try {
    const b = fs.readFileSync(file);
    if (b.length >= 32) return b;
  } catch {}
  const b = crypto.randomBytes(32);
  writePrivateFile(file, b);
  return b;
}

const hmac = (token: string) => crypto.createHmac("sha256", cookieSecret()).update(token).digest("base64url");
const tokenHash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export function signSessionToken(token: string): string {
  return token + "." + hmac(token);
}

/** Returns the token if the signature is valid, otherwise null. */
export function unsignSessionToken(value: string | undefined | null): string | null {
  if (!value) return null;
  const i = value.lastIndexOf(".");
  if (i <= 0) return null;
  const token = value.slice(0, i);
  const sig = Buffer.from(value.slice(i + 1));
  const expected = Buffer.from(hmac(token));
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  return token;
}

export function sessionCookieHeader(value: string, opts: { secure: boolean; maxAgeSec?: number }): string {
  const maxAge = opts.maxAgeSec ?? Math.floor(SESSION_TTL_MS / 1000);
  return SESSION_COOKIE + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAge + (opts.secure ? "; Secure" : "");
}

export function parseCookieHeader(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const raw = part.slice(i + 1).trim();
    let value = raw;
    // A malformed percent-escape must not throw: keep the raw value so the
    // caller can still treat it as an invalid (unsigned) token.
    try {
      value = decodeURIComponent(raw);
    } catch {}
    out[part.slice(0, i).trim()] = value;
  }
  return out;
}

/* ───────────── operations ───────────── */

export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function signupAllowed(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.ALLOW_SIGNUP || "");
}

export async function registerUser(emailRaw: string, password: string, opts: { role?: Role; tier?: Tier; bypassSignupGate?: boolean } = {}): Promise<UserRecord> {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) throw new AuthError(400, "enter a valid email");
  const problem = passwordProblem(password);
  if (problem) throw new AuthError(400, problem);
  const backend = authBackend();
  if (!opts.bypassSignupGate && !signupAllowed()) throw new AuthError(403, "sign-up is disabled");
  if (await backend.findUserByEmail(email)) throw new AuthError(409, "email already registered");
  const now = new Date().toISOString();
  const user: UserRecord = {
    id: "usr_" + crypto.randomBytes(10).toString("hex"),
    email,
    passwordHash: hashPassword(password),
    role: opts.role ?? "user",
    tier: opts.tier ?? "free",
    computeMode: "local",
    sessionEpoch: 0,
    createdAt: now,
    updatedAt: now,
  };
  await backend.insertUser(user);
  return user;
}

export async function authenticateUser(emailRaw: string, password: string): Promise<UserRecord | null> {
  const user = await authBackend().findUserByEmail(normalizeEmail(emailRaw));
  // Always run scrypt so unknown emails take the same time as wrong passwords.
  const ok = verifyPassword(String(password ?? ""), user?.passwordHash ?? DUMMY_HASH);
  return user && ok ? user : null;
}
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString("hex"));

export async function createSession(userId: string): Promise<{ cookieValue: string; session: SessionRecord }> {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const user = await authBackend().findUserById(userId);
  const session: SessionRecord = { id: "ses_" + crypto.randomBytes(8).toString("hex"), userId, tokenHash: tokenHash(token), expiresAt: new Date(now + SESSION_TTL_MS).toISOString(), createdAt: new Date(now).toISOString(), epoch: epochOf(user) };
  await authBackend().insertSession(session);
  return { cookieValue: signSessionToken(token), session };
}

export async function userFromCookieHeader(header: string | null | undefined): Promise<UserRecord | null> {
  const token = unsignSessionToken(parseCookieHeader(header)[SESSION_COOKIE]);
  if (!token) return null;
  const backend = authBackend();
  const s = await backend.findSession(tokenHash(token));
  if (!s || Date.parse(s.expiresAt) <= Date.now()) return null;
  const user = await backend.findUserById(s.userId);
  if (!user) return null;
  // Password rotation / role change bumps sessionEpoch (updateUser,
  // seed-admin, daemon admin-auth share auth.json): a session minted at
  // an older epoch is revoked now, not at its 30d expiry. Sessions
  // minted before epochs existed read as 0. Postgres rows carry no
  // epoch column, so there rotation revokes by deleting session rows.
  if ((Number.isInteger(s.epoch) && (s.epoch as number) > 0 ? (s.epoch as number) : 0) !== epochOf(user)) {
    await backend.deleteSession(s.tokenHash);
    return null;
  }
  return user;
}

export async function destroySession(header: string | null | undefined): Promise<void> {
  const token = unsignSessionToken(parseCookieHeader(header)[SESSION_COOKIE]);
  if (token) await authBackend().deleteSession(tokenHash(token));
}

export async function updateUser(id: string, patch: Partial<Pick<UserRecord, "role" | "tier" | "computeMode" | "passwordHash">>): Promise<UserRecord | null> {
  const backend = authBackend();
  const current = await backend.findUserById(id);
  if (!current) return null;
  const credentialChanged =
    (patch.passwordHash !== undefined && patch.passwordHash !== current.passwordHash) ||
    (patch.role !== undefined && patch.role !== current.role);
  if (!credentialChanged) return backend.updateUser(id, patch);
  // Rotation/demotion revokes every outstanding session: bump the epoch
  // (file store + daemon admin sessions sharing auth.json) and delete
  // this store's session rows (covers Postgres, which has no epoch).
  const updated = await backend.updateUser(id, { ...patch, sessionEpoch: epochOf(current) + 1 });
  if (updated) await backend.deleteUserSessions(id);
  return updated;
}

export async function findUserByEmail(email: string): Promise<UserRecord | null> {
  return authBackend().findUserByEmail(normalizeEmail(email));
}

export async function countUsers(): Promise<number> {
  return authBackend().countUsers();
}

export async function revokeUserSessions(userId: string): Promise<void> {
  await authBackend().deleteUserSessions(userId);
}

/** Owner key for per-user host data (vault, profiles, sessions). */
export const ownerFor = (user: UserRecord | null) => (user ? user.id : "local");

/**
 * Future paid-tier hook for hosted compute. Hosted compute is admin-only
 * today, so this grants nothing; if paid hosted tiers launch, the plan/env
 * check lands here and canUseVps picks it up without call-site changes.
 */
export const hostedPaidTierAllowsVps = (
  _user: Pick<UserRecord, "role" | "tier"> | null,
  _env: NodeJS.ProcessEnv = process.env,
): boolean => false;

/** Hosted VPS compute is admin-only; everyone else brings their own compute. */
export const canUseVps = (user: Pick<UserRecord, "role" | "tier"> | null) =>
  !!user && (user.role === "admin" || hostedPaidTierAllowsVps(user));
