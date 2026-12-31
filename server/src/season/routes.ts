import { accountRoutes } from "./accounts";
import { Router, text, type ErrorRequestHandler, type Request, type Response } from "express";
import { isPass, type Profile } from "@winkit/shared";
import { logFault } from "../faults";
import { caller, limiter } from "../reports";
import { keyOf, type Site, type Store } from "./store";

/*
 * Season progress outside a match: the start menu reads it, changes what is worn, and can have everything deleted.
 * The secret comes in the body, never in the address, so that no log along the way holds it.
 */
const MAX_BODY = 1024, WINDOW = 600000, EACH = 120, TOTAL = 6000, TIDY_MS = 86400000;
const SITES: readonly Site[] = ["winkit", "crazygames", "other"];
interface Asked { pass: string; site: Site; look: unknown }

function asked(q: Request): Asked | null {
  try {
    const v = JSON.parse(String(q.body)) as Record<string, unknown> | null; if (!v || !isPass(v.pass)) return null;
    return { pass: v.pass, site: SITES.find((s) => s === v.site) ?? "other", look: v.look };
  } catch { return null; } // Not JSON: the sender is told below
}
const give = (r: Response, data: Profile | null): void => { r.json({ success: true, data, error: null }); };
const refuse = (r: Response, status: number, error: string): void => { r.status(status).json({ success: false, data: null, error }); };

export function profiles(store: Store): Router {
  const app = Router(), may = limiter(EACH, TOTAL, WINDOW), paths = ["/profile", "/profile/wear", "/profile/forget"];
  const tidy = (): void => { try { store.tidy(); } catch (e) { logFault("Old play counts were not cleared away", e); } };
  app.use("/account", accountRoutes(store));
  tidy(); setInterval(tidy, TIDY_MS).unref();
  // Plain text, because a browser on another address may send that without asking first
  app.use(paths, (_q, r, next) => { r.set("Access-Control-Allow-Origin", "*"); r.set("Cache-Control", "no-store"); next(); });
  const on = (path: string, job: (key: string, a: Asked) => Profile | null): void => {
    app.post(path, text({ type: () => true, limit: MAX_BODY }), (q, r) => {
      if (!may(caller(q))) { refuse(r, 429, "Too many requests right now. Please try again later"); return; }
      const a = asked(q); if (!a) { refuse(r, 400, "That could not be read"); return; }
      try { give(r, job(keyOf(a.pass), a)); } catch (e) { logFault("Season progress was not available", e); refuse(r, 503, "Season progress is not available right now"); }
    });
  };
  on("/profile", (key, a) => { store.visit(key, a.site); return store.read(key); });
  on("/profile/wear", (key, a) => store.wear(key, a.look));
  on("/profile/forget", (key) => { store.forget(key); return null; });
  const unreadable: ErrorRequestHandler = (e: { status?: number }, _q, r, _next) => { refuse(r, e.status === 413 ? 413 : 400, "That could not be read"); };
  app.use(paths, unreadable);
  return app;
}
