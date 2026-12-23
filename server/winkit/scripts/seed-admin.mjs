#!/usr/bin/env node
// Idempotent admin seeding: npm run seed:admin
// Reads WINKIT_ADMIN_EMAIL and WINKIT_ADMIN_PASSWORD from the environment or .env.local (gitignored).
// Creates or updates the admin user with role=admin and tier=paid. Never prints the password.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomicSync } from "./lib/atomic-write.mjs";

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

const home = path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));

async function seedFile() {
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

async function seedPostgres() {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query(`create table if not exists users (
      id text primary key, email text not null unique, password_hash text not null,
      role text not null default 'user', tier text not null default 'free', compute_mode text not null default 'local',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
    await pool.query(`create table if not exists auth_sessions (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      token_hash text not null unique,
      expires_at timestamptz not null,
      created_at timestamptz not null default now())`);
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
