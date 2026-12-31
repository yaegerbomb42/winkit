import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Router, text, type ErrorRequestHandler } from "express";
import { isPass } from "@winkit/shared";
import { caller, limiter } from "../reports";
import { keyOf, type Store } from "./store";

// Wrap the existing recovery code so matches, purchases and guest saves keep
// the same identity. Neither the password nor the code is stored in plaintext.
const derive = (password: string, salt: Uint8Array) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
    (err, key) => err ? reject(err) : resolve(key)));
const fields = ["xp", "kills", "headshots", "matches", "wins", "bestStreak"] as const;
type Career = Record<typeof fields[number], number>;
function career(value: unknown): Career {
  const result = {} as Career;
  for (const field of fields) {
    const n = (value as Partial<Career> | null)?.[field];
    result[field] = typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 2147483647 ? n : 0;
  }
  return result;
}

export function accounts(db: DatabaseSync) {
  db.exec("CREATE TABLE IF NOT EXISTS accounts (name TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, salt BLOB NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL, wrapped BLOB NOT NULL, stats TEXT NOT NULL) STRICT");
  const byName = db.prepare("SELECT * FROM accounts WHERE name=?");
  const byKey = db.prepare("SELECT name, stats FROM accounts WHERE key=?");
  const insert = db.prepare("INSERT INTO accounts VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING");
  // Cosmetic client counters only. Atomic high-water marks make retries and
  // delayed uploads harmless. These values never determine rewards or skins.
  const update = db.prepare("UPDATE accounts SET stats=json_object(" + fields.map(k =>
    "'"+k+"',max(json_extract(stats,'$."+k+"'),?)").join(",") + ") WHERE key=?");
  const dummy = randomBytes(16);
  function lookup(pass: string, stats?: unknown) {
    const key = keyOf(pass);
    if (stats) { const c = career(stats); update.run(...fields.map(k => c[k]), key); }
    const row = byKey.get(key) as { name: string; stats: string } | undefined;
    return row ? { name: row.name, career: career(JSON.parse(row.stats)) } : null;
  }
  return {
    lookup,
    forget(key: string) { db.prepare("DELETE FROM accounts WHERE key=?").run(key); },
    async register(name: string, password: string, pass: string, stats: unknown) {
      const salt = randomBytes(16), iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", await derive(password, salt), iv);
      cipher.setAAD(Buffer.from(name));
      const wrapped = Buffer.concat([cipher.update(pass), cipher.final()]);
      return insert.run(name, keyOf(pass), salt, iv, cipher.getAuthTag(), wrapped, JSON.stringify(career(stats))).changes === 1;
    },
    async login(name: string, password: string) {
      const row = byName.get(name) as Record<string, Uint8Array> | undefined;
      const key = await derive(password, row?.salt ?? dummy);
      if (!row) return null;
      try {
        const cipher = createDecipheriv("aes-256-gcm", key, row.iv);
        cipher.setAAD(Buffer.from(name)); cipher.setAuthTag(row.tag);
        const pass = Buffer.concat([cipher.update(row.wrapped), cipher.final()]).toString();
        return isPass(pass) && lookup(pass)?.name === name ? pass : null;
      } catch { return null; }
    },
  };
}

export function accountRoutes(store: Store): Router {
  const router = Router(), allow = limiter(15, 300, 60000), sync = limiter(120, 6000, 60000);
  let running = 0;
  router.use((_q, r, next) => { r.set("Cache-Control", "no-store"); next(); });
  router.post(["/signup", "/login", "/sync"], text({ type: "text/plain", limit: 2048 }), async (q, r) => {
    const fail = (status: number, error: string) => { r.status(status).json({ error }); };
    if (!store.lasting) return fail(503, "Persistent saves are unavailable. You can still play as a guest.");
    const syncing = q.path === "/sync";
    if (!(syncing ? sync : allow)(caller(q)) || (!syncing && running >= 2)) return fail(429, "Please try again in a minute.");
    let data;
    try { data = JSON.parse(q.body); } catch { return fail(400, "Invalid request."); }
    const { pass, name, password, career: stats } = data ?? {};
    if (!syncing) running++;
    try {
      if (syncing) {
        if (!isPass(pass)) return fail(400, "Invalid profile.");
        r.json(store.accounts.lookup(pass, stats)); return;
      }
      if (typeof name !== "string" || !/^[A-Za-z0-9_]{3,24}$/.test(name) || typeof password !== "string" || password.length < 12 || password.length > 128)
        return fail(400, "Use 3–24 letters, numbers or underscores and a 12–128 character password.");
      const id = name.toLowerCase();
      if (q.path === "/signup") {
        if (!isPass(pass)) return fail(400, "Invalid profile.");
        if (!await store.accounts.register(id, password, pass, stats)) return fail(409, "That username or save is already registered.");
      }
      const code = q.path === "/signup" ? pass : await store.accounts.login(id, password);
      if (!code) return fail(401, "Incorrect username or password.");
      r.json({ pass: code, ...store.accounts.lookup(code) });
    } catch { fail(503, "Could not reach your save. Try again."); }
    finally { if (!syncing) running--; }
  });
  const invalid: ErrorRequestHandler = (_e, _q, r, _next) => { r.status(400).json({ error: "Invalid request." }); };
  router.use(invalid);
  return router;
}
