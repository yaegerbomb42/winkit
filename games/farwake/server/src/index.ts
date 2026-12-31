import { serve } from "./main.ts";
const env = process.env, s = await serve({ port: Number(env.PORT ?? 2568), data: env.FARWAKE_DATA === "memory" ? null : env.FARWAKE_DATA ?? "data/alder.sqlite", site: env.STATIC_DIR ?? null, origins: env.ORIGINS?.split(",").filter(Boolean) ?? [], most: Number(env.MOST ?? 32), log: true, ...(env.QUIET ? { quiet: Number(env.QUIET) } : {}) });
let going = false; const end = (): void => { if (going) return; going = true; void s.stop().then(() => process.exit(0)); }; process.on("SIGTERM", end); process.on("SIGINT", end);
