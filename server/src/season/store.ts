import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DARES_A_DAY, FREE, dayOf, packLook, unpackLook, wear, type MatchFacts, type Profile, type Progress } from "@winkit/shared";
import { logFault } from "../faults";
import { current, fresh, settle } from "./progress";

/*
 * Season progress and play counts, in one file that every game process may write to. People are known only by a
 * scrambled secret their browser made up: no names, no addresses.
 */
export type Site = "winkit" | "crazygames" | "other";
export interface DayCount { day: string; visitors: number; /** Never seen before that day. */ fresh: number; players: number; joins: number; finished: number; minutes: number; /** New ones who came again the day after. */ back: number }
export interface Store {
  read(key: string): Profile;
  /** Adds a finished match. */
  settle(key: string, facts: MatchFacts): Progress;
  wear(key: string, wanted: unknown): Profile;
  forget(key: string): void;
  /** For the counts: opened the page, joined a match, spent this many seconds in one. */
  visit(key: string, site: Site): void; join(key: string): void; stay(key: string, seconds: number): void;
  /** Latest day first. */
  counts(days: number): DayCount[];
  /** Forgets old days, and visitors who never played. */
  tidy(): void;
  close(): void;
}
const FILE = "winkit.db", DAY_MS = 86400000, KEEP_DAYS = 120;
/** How long a process waits for another one's write. Short: a match is running meanwhile. */
const PATIENCE_MS = 200;
const TABLES = `
  CREATE TABLE IF NOT EXISTS profiles (key TEXT PRIMARY KEY, first TEXT NOT NULL, last TEXT NOT NULL, data TEXT) STRICT;
  CREATE TABLE IF NOT EXISTS days (key TEXT NOT NULL, day TEXT NOT NULL, site TEXT NOT NULL DEFAULT 'winkit', joins INTEGER NOT NULL DEFAULT 0, finished INTEGER NOT NULL DEFAULT 0, seconds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, day)) STRICT;
  CREATE INDEX IF NOT EXISTS days_by_day ON days (day);`;
const COUNTS = `
  SELECT d.day AS day, COUNT(*) AS visitors, SUM(p.first = d.day) AS fresh, SUM(d.joins > 0) AS players, SUM(d.joins) AS joins, SUM(d.finished) AS finished, CAST(ROUND(SUM(d.seconds) / 60.0) AS INTEGER) AS minutes,
    SUM(p.first = d.day AND EXISTS (SELECT 1 FROM days n WHERE n.key = d.key AND n.day = date(d.day, '+1 day'))) AS back
  FROM days d JOIN profiles p ON p.key = d.key WHERE d.day >= ? GROUP BY d.day ORDER BY d.day DESC`;

/** What a secret is saved under. It cannot be turned back. */
export const keyOf = (pass: string): string => createHash("sha256").update(`winkit:${pass}`).digest("hex");

const count = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
function decode(text: string, now: number): Profile {
  const v = JSON.parse(text) as Record<string, unknown>;
  return {
    season: Number.isInteger(v.season) ? (v.season as number) : -1, stars: count(v.stars), finished: count(v.finished), wins: count(v.wins), best: count(v.best), owned: [...new Set([...FREE, ...texts(v.owned)])],
    look: unpackLook(count(v.look)), day: typeof v.day === "string" ? v.day : dayOf(now), dares: Array.from({ length: DARES_A_DAY }, (_, i) => count((v.dares as unknown[] | undefined)?.[i])),
  };
}
const encode = (p: Profile): string => JSON.stringify({ ...p, look: packLook(p.look) });

function connect(dir: string | null): DatabaseSync {
  const at = (path: string): DatabaseSync => { const db = new DatabaseSync(path, { timeout: PATIENCE_MS }); db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;"); db.exec(TABLES); return db; };
  if (dir === null) return at(":memory:");
  try { mkdirSync(dir, { recursive: true }); return at(join(dir, FILE)); }
  catch (e) { logFault("Season progress cannot be saved here, so it lasts only until the next restart", e); return at(":memory:"); }
}

/** `dir` null keeps everything in memory. */
export function openStore(dir: string | null, now: () => number = Date.now): Store {
  const db = connect(dir), today = (): string => dayOf(now());
  const find = db.prepare("SELECT data FROM profiles WHERE key = ?"), counts = db.prepare(COUNTS);
  const meet = db.prepare("INSERT INTO profiles (key, first, last) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET last = excluded.last"), save = db.prepare("UPDATE profiles SET data = ? WHERE key = ?");
  const day = db.prepare("INSERT INTO days (key, day, joins, finished, seconds) VALUES (?, ?, ?, ?, ?) ON CONFLICT (key, day) DO UPDATE SET joins = joins + excluded.joins, finished = finished + excluded.finished, seconds = seconds + excluded.seconds"), from = db.prepare("UPDATE days SET site = ? WHERE key = ? AND day = ?");
  const all = <T>(job: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const r = job(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  const mark = (key: string, joins = 0, finished = 0, seconds = 0): void => { meet.run(key, today(), today()); day.run(key, today(), joins, finished, seconds); };
  const read = (key: string): Profile => {
    const row = find.get(key) as { data: string | null } | undefined; if (!row?.data) return fresh(now());
    try { return current(decode(row.data, now()), now()); } catch (e) { logFault("A saved profile cannot be read and starts again", e); return fresh(now()); }
  };
  return {
    read,
    settle: (key, facts) => all(() => { const r = settle(read(key), facts, now()); mark(key, 0, 1); save.run(encode(r.profile), key); return r; }),
    wear: (key, wanted) => all(() => { const p = read(key), next = { ...p, look: wear(p.look, wanted, p.owned) }; if (!p.finished) return next; meet.run(key, today(), today()); save.run(encode(next), key); return next; }),
    forget: (key) => { all(() => { db.prepare("DELETE FROM days WHERE key = ?").run(key); db.prepare("DELETE FROM profiles WHERE key = ?").run(key); }); },
    visit: (key, site) => { all(() => { mark(key); from.run(site, key, today()); }); },
    join: (key) => { all(() => mark(key, 1)); },
    stay: (key, seconds) => { all(() => mark(key, 0, 0, Math.max(0, Math.round(seconds)))); },
    counts: (days) => (counts.all(dayOf(now() - (days - 1) * DAY_MS)) as unknown as DayCount[]).map((d) => ({ ...d })),
    tidy: () => { const old = dayOf(now() - KEEP_DAYS * DAY_MS); all(() => { db.prepare("DELETE FROM days WHERE day < ?").run(old); db.prepare("DELETE FROM profiles WHERE last < ? AND data IS NULL").run(old); }); },
    close: () => { db.close(); },
  };
}
