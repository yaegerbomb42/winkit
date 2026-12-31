import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Drop, Record0 } from "../../shared/src/protocol.ts";
import type { Pack } from "../../shared/src/items.ts";
import type { Part } from "../../shared/src/stitch.ts";

/** Raise it when something is saved that an older server cannot read, such as a new kind of part. The first start after that keeps a copy from before. */
export const FORMAT = 2, KEEP = 7;
/** Steps from an older file to the present one, in order. Never change one that has shipped; add another. */
const MIGRATIONS = [
  `CREATE TABLE players(key TEXT PRIMARY KEY, serial TEXT UNIQUE NOT NULL, name TEXT NOT NULL, doc TEXT NOT NULL, seen INTEGER NOT NULL);
   CREATE TABLE parts(id INTEGER PRIMARY KEY, grp INTEGER NOT NULL, doc TEXT NOT NULL);
   CREATE TABLE boxes(id INTEGER PRIMARY KEY, doc TEXT NOT NULL);
   CREATE TABLE drops(id INTEGER PRIMARY KEY, doc TEXT NOT NULL);
   CREATE TABLE spent(id INTEGER PRIMARY KEY, back INTEGER NOT NULL);
   CREATE TABLE places(id INTEGER PRIMARY KEY, name TEXT NOT NULL, by TEXT NOT NULL, since INTEGER NOT NULL, x REAL NOT NULL, z REAL NOT NULL, touched INTEGER NOT NULL);
   CREATE TABLE records(id INTEGER PRIMARY KEY AUTOINCREMENT, grp INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, who TEXT NOT NULL, x REAL NOT NULL, z REAL NOT NULL, text TEXT NOT NULL);
   CREATE INDEX records_grp ON records(grp, id);
   CREATE TABLE wear(i INTEGER NOT NULL, j INTEGER NOT NULL, n REAL NOT NULL, PRIMARY KEY(i, j)) WITHOUT ROWID;
   CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);`,
  `CREATE TABLE reports(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, by TEXT NOT NULL, who TEXT NOT NULL, what TEXT NOT NULL);`,
];
export interface Place { id: number; name: string; by: string; since: number; x: number; z: number; touched: number }
export interface DropRow extends Drop { pack: Pack }

export class Store {
  readonly db: DatabaseSync;
  constructor(file: string | null) {
    if (file) mkdirSync(dirname(file), { recursive: true }); this.db = new DatabaseSync(file ?? ":memory:"); this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON");
    const v = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version; if (v > MIGRATIONS.length) throw new Error(`This save was written by a newer Farwake (${v}). Update the server first.`);
    for (let i = v; i < MIGRATIONS.length; i++) this.all(() => { this.db.exec(MIGRATIONS[i]!); this.db.exec(`PRAGMA user_version=${i + 1}`); });
  }
  /** All of it is written, or none of it. Everything that changed between two saves goes in one of these, so a crash can lose seconds but never make a second copy. */
  all(fn: () => void): void { this.db.exec("BEGIN IMMEDIATE"); try { fn(); this.db.exec("COMMIT"); } catch (e) { this.db.exec("ROLLBACK"); throw e; } }
  meta(k: string): string | null { return (this.db.prepare("SELECT v FROM meta WHERE k=?").get(k) as { v: string } | undefined)?.v ?? null; }
  setMeta(k: string, v: string): void { this.db.prepare("INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, v); }
  player(key: string): { serial: string; name: string; doc: string; seen: number } | null { return (this.db.prepare("SELECT serial,name,doc,seen FROM players WHERE key=?").get(key) as never) ?? null; }
  savePlayer(key: string, serial: string, name: string, doc: string, seen: number): void { this.db.prepare("INSERT INTO players VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name, doc=excluded.doc, seen=excluded.seen").run(key, serial, name, doc, seen); }
  serialTaken(s: string): boolean { return !!this.db.prepare("SELECT 1 FROM players WHERE serial=?").get(s); }
  parts(): Part[] { return (this.db.prepare("SELECT doc FROM parts ORDER BY id").all() as { doc: string }[]).map((r) => JSON.parse(r.doc) as Part); }
  savePart(p: Part): void { this.db.prepare("INSERT INTO parts VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc, grp=excluded.grp").run(p.id, p.group, JSON.stringify(p)); }
  dropPart(id: number): void { this.db.prepare("DELETE FROM parts WHERE id=?").run(id); this.db.prepare("DELETE FROM boxes WHERE id=?").run(id); }
  boxes(): [number, Pack][] { return (this.db.prepare("SELECT id,doc FROM boxes").all() as { id: number; doc: string }[]).map((r) => [r.id, JSON.parse(r.doc) as Pack]); }
  saveBox(id: number, p: Pack): void { this.db.prepare("INSERT INTO boxes VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc").run(id, JSON.stringify(p)); }
  drops(): DropRow[] { return (this.db.prepare("SELECT doc FROM drops").all() as { doc: string }[]).map((r) => JSON.parse(r.doc) as DropRow); }
  saveDrop(d: DropRow): void { this.db.prepare("INSERT INTO drops VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc").run(d.id, JSON.stringify(d)); }
  dropDrop(id: number): void { this.db.prepare("DELETE FROM drops WHERE id=?").run(id); }
  spent(): [number, number][] { return (this.db.prepare("SELECT id,back FROM spent").all() as { id: number; back: number }[]).map((r) => [r.id, r.back]); }
  saveSpent(id: number, back: number | null): void { if (back === null) this.db.prepare("DELETE FROM spent WHERE id=?").run(id); else this.db.prepare("INSERT INTO spent VALUES(?,?) ON CONFLICT(id) DO UPDATE SET back=excluded.back").run(id, back); }
  places(): Place[] { return this.db.prepare("SELECT * FROM places").all() as unknown as Place[]; }
  savePlace(p: Place): void { this.db.prepare("INSERT INTO places VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, by=excluded.by, touched=excluded.touched").run(p.id, p.name, p.by, p.since, p.x, p.z, p.touched); }
  dropPlace(id: number): void { this.db.prepare("DELETE FROM places WHERE id=?").run(id); }
  record(grp: number, r: Record0): void { this.db.prepare("INSERT INTO records(grp,at,kind,who,x,z,text) VALUES(?,?,?,?,?,?,?)").run(grp, r.at, r.kind, r.who, r.x, r.z, r.text); }
  records(grp: number | null, most: number): Record0[] { return (grp === null ? this.db.prepare("SELECT at,kind,who,x,z,text FROM records ORDER BY id DESC LIMIT ?").all(most) : this.db.prepare("SELECT at,kind,who,x,z,text FROM records WHERE grp=? ORDER BY id DESC LIMIT ?").all(grp, most)) as unknown as Record0[]; }
  /** Keeps the first and the latest of each place, so a long history stays small. */
  compact(): void { this.db.exec("DELETE FROM records WHERE id NOT IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY grp ORDER BY id) a, row_number() OVER (PARTITION BY grp ORDER BY id DESC) b FROM records) WHERE a<=8 OR b<=40)"); }
  wear(): [number, number, number][] { return (this.db.prepare("SELECT i,j,n FROM wear").all() as { i: number; j: number; n: number }[]).map((r) => [r.i, r.j, r.n]); }
  saveWear(i: number, j: number, n: number): void { if (n < 0.5) this.db.prepare("DELETE FROM wear WHERE i=? AND j=?").run(i, j); else this.db.prepare("INSERT INTO wear VALUES(?,?,?) ON CONFLICT(i,j) DO UPDATE SET n=excluded.n").run(i, j, n); }
  report(at: number, by: string, who: string, what: string): void { this.db.prepare("INSERT INTO reports(at,by,who,what) VALUES(?,?,?,?)").run(at, by, who, what); }
  /** A whole copy that can be opened on its own. */
  backup(to: string): void { this.db.prepare("VACUUM INTO ?").run(to); }
  /** Copies beside the save: one from before each change of format, which stays, and one a day, of which the last seven stay. Says what it wrote. */
  copies(file: string, now: number): string | null {
    const dir = join(dirname(file), "copies"), was = Number(this.meta("format") ?? 1), fresh = !this.db.prepare("SELECT 1 FROM players LIMIT 1").get(); if (fresh) { this.setMeta("format", String(FORMAT)); return null; } mkdirSync(dir, { recursive: true });
    if (was < FORMAT) { const to = join(dir, `before-format-${FORMAT}.sqlite`); if (!existsSync(to)) this.backup(to); this.setMeta("format", String(FORMAT)); return to; }
    const to = join(dir, `day-${new Date(now).toISOString().slice(0, 10)}.sqlite`); if (existsSync(to)) return null; this.backup(to); for (const f of readdirSync(dir).filter((q) => q.startsWith("day-")).sort().slice(0, -KEEP)) rmSync(join(dir, f)); return to;
  }
  close(): void { this.db.close(); }
}
