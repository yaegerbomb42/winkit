import { sql } from "drizzle-orm";
import { db, isDatabaseConfigured } from "@/db";


export async function GET() {
  if (!isDatabaseConfigured || !db) return Response.json({ ok: true, database: "offline" });
  try {
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, database: "online" });
  } catch {
    return Response.json({ ok: false, database: "error" }, { status: 500 });
  }
}
