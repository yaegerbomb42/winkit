import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL;

/** False when DATABASE_URL is absent; callers then use the local fallback stores. */
export const isDatabaseConfigured = !!databaseUrl;

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool: Pool | null = databaseUrl ? (globalForDb.__arenaNextJsPostgresqlPool ?? new Pool({ connectionString: databaseUrl })) : null;

// Idle clients can emit errors (server restart, network reset). Without a listener Node exits.
if (pool && !pool.listenerCount("error")) {
  pool.on("error", (err) => {
    console.error("[db] idle postgres client error:", err instanceof Error ? err.message : String(err));
  });
}

if (pool && process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

/** Drizzle client, or null when DATABASE_URL is not configured (never throws at import). */
export const db: NodePgDatabase<typeof schema> | null = pool ? drizzle(pool, { schema }) : null;
