import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
export const digest = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
export type Frame = {
  schemaVersion: 1; eventId: string; runId: string; seq: number;
  timestamp: string; type: string; prevHash: string; hash: string;
  payload: Record<string, unknown>;
};
// Integrated from uploaded technical-implementation-guide version; backend
// swapped better-sqlite3+drizzle -> node:sqlite, semantics unchanged.
export class RunJournal {
  readonly db: DatabaseSync;
  private depth = 0;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec("PRAGMA synchronous=FULL");
    this.db.exec("CREATE TABLE IF NOT EXISTS frames(run TEXT,seq INTEGER,body TEXT NOT NULL,PRIMARY KEY(run,seq))");
    this.db.exec("CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT)");
    this.db.exec("CREATE TABLE IF NOT EXISTS consumed(token TEXT PRIMARY KEY)");
  }
  atomic<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec("BEGIN IMMEDIATE"); this.depth++;
    try { const out = fn(); this.db.exec("COMMIT"); return out; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
    finally { this.depth--; }
  }
  consume(token: string) {
    return this.db.prepare("INSERT OR IGNORE INTO consumed VALUES(?)").run(token).changes === 1;
  }
  claim(id: string, fingerprint: string) {
    const inserted = this.db.prepare("INSERT OR IGNORE INTO claims VALUES(?,?,NULL)").run(id, fingerprint);
    if (inserted.changes) return undefined;
    const row = this.db.prepare("SELECT * FROM claims WHERE id=?").get(id) as { fingerprint: string; result: string | null };
    if (row.fingerprint !== fingerprint) throw Error("Idempotency key conflict");
    return row.result === null ? null : JSON.parse(row.result);
  }
  finish(id: string, result: unknown) {
    if (!this.db.prepare("UPDATE claims SET result=? WHERE id=? AND result IS NULL").run(JSON.stringify(result), id).changes)
      throw Error("Claim already closed");
  }
  append(runId: string, type: string, payload: Frame["payload"]) {
    return this.atomic(() => {
      const last = this.db.prepare("SELECT body FROM frames WHERE run=? ORDER BY seq DESC LIMIT 1").get(runId) as { body: string } | undefined;
      const prev: Frame | undefined = last && JSON.parse(last.body);
      const frame = { schemaVersion: 1 as const, eventId: randomUUID(), runId, seq: (prev?.seq ?? 0) + 1, timestamp: new Date().toISOString(), type, prevHash: prev?.hash ?? "GENESIS", payload };
      const event = { ...frame, hash: digest(frame) };
      this.db.prepare("INSERT INTO frames VALUES(?,?,?)").run(runId, frame.seq, JSON.stringify(event));
      return event;
    });
  }
  checkpoint(run: string, state: Record<string, unknown>) {
    return this.append(run, "Checkpoint.Created", { state, stateHash: digest(state) });
  }
  replayFrom(run: string, lastSeenSeq = 0) {
    let prev = "GENESIS";
    return (this.db.prepare("SELECT body FROM frames WHERE run=? ORDER BY seq").all(run) as { body: string }[])
      .map(({ body }, i) => {
        const event: Frame = JSON.parse(body);
        const { hash, ...frame } = event;
        if (frame.seq !== i + 1 || frame.runId !== run || frame.prevHash !== prev || digest(frame) !== hash)
          throw Error("Journal integrity failure");
        prev = hash; return event;
      }).slice(lastSeenSeq);
  }
}
