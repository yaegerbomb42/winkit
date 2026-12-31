/*
 * What is kept about crates. Buyers are known only by the scrambled secret of their browser: no name, no address, no card.
 * Times are milliseconds. A hold is what a payment's refund or dispute did to it, kept apart from the order because
 * Stripe may tell of it before it tells of the payment.
 */
export const SHOP_TABLES = `
  CREATE TABLE IF NOT EXISTS crate_orders (id TEXT PRIMARY KEY, key TEXT NOT NULL, state TEXT NOT NULL, made INTEGER NOT NULL, session TEXT UNIQUE, intent TEXT, opened INTEGER) STRICT;
  CREATE INDEX IF NOT EXISTS crate_orders_by_key ON crate_orders (key);
  CREATE TABLE IF NOT EXISTS crate_skins (order_id TEXT NOT NULL, key TEXT NOT NULL, skin INTEGER NOT NULL, PRIMARY KEY (order_id, skin)) STRICT;
  CREATE INDEX IF NOT EXISTS crate_skins_by_key ON crate_skins (key, skin);
  CREATE TABLE IF NOT EXISTS payment_events (id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS payment_holds (intent TEXT PRIMARY KEY, state TEXT NOT NULL) STRICT;`;
/** Orders whose money is neither back with the buyer nor being argued about. */
export const GOOD = "NOT EXISTS (SELECT 1 FROM payment_holds h WHERE h.intent = o.intent AND h.state <> 'clear')";
/** Whether somebody has this skin right now. */
export const HAS_SKIN = `SELECT 1 FROM crate_skins s JOIN crate_orders o ON o.id = s.order_id WHERE s.key = ? AND s.skin = ? AND ${GOOD} LIMIT 1`;
