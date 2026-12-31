import { Router, raw, text, type ErrorRequestHandler, type Request, type Response } from "express";
import { SKIN_CRATE, isPass, type Holding, type ShopInfo } from "@winkit/shared";
import { logFault } from "../faults";
import { caller, limiter } from "../reports";
import { keyOf, type Store } from "../season/store";
import { handle, readEvent } from "./events";
import type { ShopSettings } from "./settings";
import { signedByStripe, stripe } from "./stripe";

/*
 * Skin crates. Without settings nothing is sold, but what somebody bought before is still theirs to open and wear.
 * Browsers say who they are with the secret in the body, so another site cannot buy or open anything in their name.
 */
const MAX_BODY = 1024, MAX_EVENT = 262144, WINDOW = 600000, HOUR = 3600000, ORDER = /^[0-9a-f-]{36}$/;
const EACH = 120, TOTAL = 6000, BUY_EACH = 10, BUY_TOTAL = 300, NOISE = 5;
type Fields = Record<string, unknown>;
class Refusal extends Error { constructor(readonly status: number, message: string) { super(message); } }

const refuse = (r: Response, status: number, error: string): void => { r.status(status).json({ success: false, data: null, error }); };
const fields = (q: Request): Fields => { try { const v: unknown = JSON.parse(String(q.body)); return v && typeof v === "object" ? (v as Fields) : {}; } catch { return {}; } }; // Not JSON has no pass either
const says = (q: Request): string => (typeof q.headers.origin === "string" ? q.headers.origin : "");

export function shop(store: Store, wanted: ShopSettings | null): Router {
  const app = Router(), s = store.lasting ? wanted : null, may = limiter(EACH, TOTAL, WINDOW), l = store.crates; // Nothing is sold that the next restart would forget
  if (wanted && !s) console.error("The shop stays closed: what is bought could not be saved. Set DATA_DIR to a folder that can be written to");
  app.use("/shop", (_q, r, next) => { r.set("Access-Control-Allow-Origin", "*"); r.set("Cache-Control", "no-store"); next(); });
  app.get("/shop", (q, r) => {
    const from = says(q), open = s !== null && (!from || s.pages.some((p) => p.origin === from));
    r.vary("Origin"); r.json({ success: true, data: { open, test: open && !s!.live, off: open ? s!.off : [], contact: open ? s!.contact : "" } satisfies ShopInfo, error: null });
  });
  const on = <T>(path: string, allowed: (who: string) => boolean, job: (key: string, f: Fields, q: Request) => T | Promise<T>): void => {
    app.post(path, text({ type: () => true, limit: MAX_BODY }), async (q, r) => {
      if (!allowed(caller(q))) { refuse(r, 429, "Too many requests right now. Please try again later"); return; }
      const f = fields(q); if (!isPass(f.pass)) { refuse(r, 400, "That could not be read"); return; }
      try { r.json({ success: true, data: await job(keyOf(f.pass), f, q), error: null }); }
      catch (e) { if (e instanceof Refusal) { refuse(r, e.status, e.message); return; } logFault("The shop could not answer", e); refuse(r, 503, "The shop is not available right now. Nothing was charged"); }
    });
  };
  on<Holding>("/shop/mine", may, (key) => l.holding(key));
  on("/shop/open", may, (key, f) => { const skins = typeof f.crate === "string" && ORDER.test(f.crate) ? l.open(key, f.crate) : null; if (!skins) throw new Refusal(404, "That crate is not here"); return { skins }; });
  if (s) sell(app, s, store, on);
  const unreadable: ErrorRequestHandler = (e: { status?: number }, _q, r, _next) => { refuse(r, e.status === 413 ? 413 : 400, "That could not be read"); };
  app.use("/shop", unreadable);
  return app;
}

type On = <T>(path: string, allowed: (who: string) => boolean, job: (key: string, f: Fields, q: Request) => T | Promise<T>) => void;
function sell(app: Router, s: ShopSettings, store: Store, on: On): void {
  const pay = stripe(s), l = store.crates, noisy = limiter(NOISE, NOISE, HOUR), names = new Intl.DisplayNames("en", { type: "region" });
  on("/shop/buy", limiter(BUY_EACH, BUY_TOTAL, WINDOW), async (key, f, q) => {
    const page = s.pages.find((p) => p.origin === says(q)); if (!page) throw new Refusal(403, "Crates are not sold on this page");
    if (f.agreed !== true) throw new Refusal(400, "Tick the box first");
    const b = l.begin(key); if ("error" in b) throw new Refusal(409, b.error === "all" ? `You have nearly every skin there is: a crate could not hold ${SKIN_CRATE.skins} new ones` : "That is enough crates for one day. Come back tomorrow");
    try { const c = await pay.checkout(b.order, page); l.opened(b.order, c.session); return { url: c.url }; } catch (e) { l.failed(b.order); throw e; }
  });

  let busy = false;
  /** Sends back what should not have been paid. What fails is tried again within the hour. */
  const payBack = async (): Promise<void> => {
    if (busy) return; busy = true;
    try { for (const o of l.owed()) try { await pay.refund(o.order, o.intent); l.repaid(o.order); } catch (e) { logFault(`Order ${o.order} was not refunded yet`, e); } }
    catch (e) { logFault("Refunds could not be looked up", e); } finally { busy = false; }
  };
  const chores = (): void => { try { l.tidy(); } catch (e) { logFault("Old orders were not cleared away", e); } void payBack(); };
  chores(); setInterval(chores, HOUR).unref();

  app.post("/shop/webhook", raw({ type: () => true, limit: MAX_EVENT }), (q, r) => {
    const body: unknown = q.body, sign = q.headers["stripe-signature"];
    if (!Buffer.isBuffer(body) || !signedByStripe(body, typeof sign === "string" ? sign : undefined, s.webhookSecret)) { if (noisy("")) console.error(`${new Date().toISOString()} [shop] A payment message without a good signature was turned away`); refuse(r, 400, "Not signed"); return; }
    const e = readEvent(body); if (!e) { refuse(r, 400, "That could not be read"); return; }
    try {
      const out = handle(e, l, s); if (out === "odd") logFault("A payment message does not fit any order", `${e.type} ${e.id}`);
      r.json({ success: true, data: null, error: null }); if (out === "owed") void payBack();
    } catch (x) { logFault("A payment message was not handled; Stripe sends it again", x); refuse(r, 500, "Please send it again"); }
  });
  console.log(`Shop open with ${s.live ? "REAL MONEY" : "Stripe test mode, no real money"}. Not sold in: ${s.off.map((c) => names.of(c)).join(", ") || "no country excluded"}`);
}
