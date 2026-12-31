import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CRATE_SKIN_COUNT, SKIN_CRATE, type Holding } from "@winkit/shared";
import { draw, type Dice } from "./draw";
import { GOOD } from "./tables";

/*
 * Who bought what. An order is `new` when somebody goes to pay, `paid` when Stripe says so, `refused` when its money has
 * to go back, `refunded` when it has, and `failed` when nothing came of it. Only a paid order is a crate.
 */
export interface Paid { order: string; session: string; intent: string; /** Whether the buyer may have it. */ allowed: boolean }
export type Hold = "hold" | "void" | "clear";
export interface Ledger {
  holding(key: string): Holding;
  /** A new order, or why there cannot be one. */
  begin(key: string): { order: string } | { error: "often" | "all" };
  /** Stripe opened a page for it, or did not. */
  opened(order: string, session: string): void; failed(order: string): void;
  /** Runs `job` once for each event, all of it or nothing. False when the event was handled before. */
  once(event: string, job: () => void): boolean;
  /** Turns an order into a crate, or into money to send back. Says what happened. Only inside `once`. */
  pay(p: Paid): "crate" | "refuse" | "before" | "unknown";
  /** Ends an order that was not paid. */ expire(order: string): void;
  hold(intent: string, state: Hold): void;
  /** Money that still has to go back. */ owed(): { order: string; intent: string }[]; repaid(order: string): void;
  /** What was in it, for its owner; the same again when it is asked for again. Null when it is not theirs. */
  open(key: string, order: string): number[] | null;
  tidy(): void;
}
const DAY_MS = 86400000, KEEP_EVENTS = 60 * DAY_MS, KEEP_UNPAID = 35 * DAY_MS, SHOW_REFUSED = 7 * DAY_MS;
/** Orders one browser may start in a day. */
export const MOST_A_DAY = 20;
interface Row { id: string; key: string; state: string; session: string | null; intent: string | null; opened: number | null }

export function openLedger(db: DatabaseSync, dice?: Dice, now: () => number = Date.now): Ledger {
  const q = {
    owned: db.prepare(`SELECT DISTINCT s.skin AS skin FROM crate_skins s JOIN crate_orders o ON o.id = s.order_id WHERE s.key = ? AND ${GOOD} ORDER BY s.skin`),
    taken: db.prepare("SELECT s.skin AS skin FROM crate_skins s JOIN crate_orders o ON o.id = s.order_id WHERE s.key = ? AND NOT EXISTS (SELECT 1 FROM payment_holds h WHERE h.intent = o.intent AND h.state = 'void')"),
    shut: db.prepare(`SELECT o.id AS id FROM crate_orders o WHERE o.key = ? AND o.state = 'paid' AND o.opened IS NULL AND ${GOOD} ORDER BY o.made, o.id`),
    coming: db.prepare("SELECT COUNT(*) AS n FROM crate_orders WHERE key = ? AND opened IS NULL AND (state = 'paid' OR (state = 'new' AND made > ?))"),
    lately: db.prepare("SELECT COUNT(*) AS n FROM crate_orders WHERE key = ? AND state <> 'failed' AND made > ?"),
    refused: db.prepare("SELECT 1 FROM crate_orders WHERE key = ? AND state IN ('refused', 'refunded') AND made > ? LIMIT 1"),
    add: db.prepare("INSERT INTO crate_orders (id, key, state, made) VALUES (?, ?, 'new', ?)"), find: db.prepare("SELECT id, key, state, session, intent, opened FROM crate_orders WHERE id = ?"),
    session: db.prepare("UPDATE crate_orders SET session = ? WHERE id = ?"), end: db.prepare("UPDATE crate_orders SET state = 'failed' WHERE id = ? AND state = 'new'"),
    paid: db.prepare("UPDATE crate_orders SET state = ?, intent = ? WHERE id = ? AND state IN ('new', 'failed')"), event: db.prepare("INSERT INTO payment_events (id, at) VALUES (?, ?) ON CONFLICT DO NOTHING"),
    holdOn: db.prepare("INSERT INTO payment_holds (intent, state) VALUES (?, 'hold') ON CONFLICT DO NOTHING"), holdTo: db.prepare("INSERT INTO payment_holds (intent, state) VALUES (?, ?) ON CONFLICT (intent) DO UPDATE SET state = excluded.state WHERE state <> 'void'"),
    owed: db.prepare("SELECT id AS 'order', intent FROM crate_orders WHERE state = 'refused' AND intent IS NOT NULL ORDER BY made LIMIT 50"), repaid: db.prepare("UPDATE crate_orders SET state = 'refunded' WHERE id = ? AND state = 'refused'"),
    put: db.prepare("INSERT INTO crate_skins (order_id, key, skin) VALUES (?, ?, ?)"), unpack: db.prepare("UPDATE crate_orders SET opened = ? WHERE id = ?"), inside: db.prepare("SELECT skin FROM crate_skins WHERE order_id = ? ORDER BY rowid"), good: db.prepare(`SELECT 1 FROM crate_orders o WHERE o.id = ? AND ${GOOD}`),
  };
  // Written through to the disk before anybody is told, as Stripe does not say it again
  const all = <T>(job: () => T): T => { db.exec("PRAGMA synchronous = FULL"); try { db.exec("BEGIN IMMEDIATE"); try { const r = job(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } } finally { db.exec("PRAGMA synchronous = NORMAL"); } };
  const skins = (rows: unknown[]): number[] => (rows as { skin: number }[]).map((r) => r.skin), many = (row: unknown): number => (row as { n: number }).n, find = (id: string): Row | undefined => q.find.get(id) as Row | undefined;
  return {
    holding: (key) => ({ owned: skins(q.owned.all(key)), crates: (q.shut.all(key) as { id: string }[]).map((r) => r.id), refused: q.refused.get(key, now() - SHOW_REFUSED) !== undefined }),
    begin: (key) => all(() => {
      const since = now() - DAY_MS; if (many(q.lately.get(key, since)) >= MOST_A_DAY) return { error: "often" };
      // Every crate that is sold can be filled with skins its buyer does not have
      if (new Set(skins(q.taken.all(key))).size + (many(q.coming.get(key, since)) + 1) * SKIN_CRATE.skins > CRATE_SKIN_COUNT) return { error: "all" };
      const order = randomUUID(); q.add.run(order, key, now()); return { order };
    }),
    opened: (order, session) => { q.session.run(session, order); }, failed: (order) => { q.end.run(order); }, expire: (order) => { q.end.run(order); },
    once: (event, job) => all(() => { if (!q.event.run(event, now()).changes) return false; job(); return true; }),
    pay: (p) => {
      const o = find(p.order); if (!o || o.session !== p.session) return "unknown"; if (o.state !== "new" && o.state !== "failed") return "before";
      const fine = p.allowed && o.key !== ""; q.paid.run(fine ? "paid" : "refused", p.intent, p.order); return fine ? "crate" : "refuse"; // Without a key the buyer has had everything about them deleted
    },
    hold: (intent, state) => { if (state === "hold") q.holdOn.run(intent); else q.holdTo.run(intent, state); },
    owed: () => (q.owed.all() as { order: string; intent: string }[]).map((r) => ({ ...r })), repaid: (order) => { q.repaid.run(order); },
    open: (key, order) => all(() => {
      const o = find(order); if (!o || o.key !== key || o.state !== "paid" || !q.good.get(order)) return null; if (o.opened !== null) return skins(q.inside.all(order));
      const got = draw(new Set(skins(q.taken.all(key))), dice); for (const n of got) q.put.run(order, key, n); q.unpack.run(now(), order); return got;
    }),
    tidy: () => { all(() => { db.prepare("DELETE FROM payment_events WHERE at < ?").run(now() - KEEP_EVENTS); db.prepare("DELETE FROM crate_orders WHERE state IN ('new', 'failed') AND made < ?").run(now() - KEEP_UNPAID); }); },
  };
}
