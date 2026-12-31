import { SKIN_CRATE } from "@winkit/shared";
import type { Ledger } from "./ledger";
import type { ShopSettings } from "./settings";

/* What Stripe tells us about payments. It may say things twice and in any order. */
type Fields = Record<string, unknown>;
export interface PaymentEvent { id: string; type: string; live: boolean; about: Fields }
/** `odd` is worth a line in the log; the rest is everyday. */
export type Outcome = "done" | "again" | "owed" | "odd";

const record = (v: unknown): Fields => (v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");
/** Stripe gives either the id of a thing or the thing itself. */
const idOf = (v: unknown): string => text(v) || text(record(v).id);

export function readEvent(body: Buffer): PaymentEvent | null {
  try { const e = record(JSON.parse(body.toString("utf8"))), id = text(e.id), type = text(e.type); return id && type ? { id, type, live: e.livemode === true, about: record(record(e.data).object) } : null; }
  catch { return null; } // Not JSON: the sender is told
}

/** Whether this is the whole price, in the right money, from a country we sell to. */
function fair(o: Fields, off: readonly string[]): boolean {
  const country = text(record(record(o.customer_details).address).country);
  return o.mode === "payment" && o.amount_total === SKIN_CRATE.cents && o.currency === SKIN_CRATE.currency && (!off.length || (country !== "" && !off.includes(country)));
}
function pay(o: Fields, l: Ledger, s: ShopSettings): Outcome {
  if (o.payment_status !== "paid") return "done"; // Some ways to pay take days: another event says when the money is there
  const order = text(record(o.metadata).order), session = text(o.id), intent = idOf(o.payment_intent); if (!order) return "done"; // Something else sold through the same account
  if (!intent) return "odd"; const r = l.pay({ order, session, intent, allowed: fair(o, s.off) });
  return r === "refuse" ? "owed" : r === "unknown" ? "odd" : "done";
}
function argue(o: Fields, l: Ledger, over: boolean): void {
  const intent = idOf(o.payment_intent), status = text(o.status); if (!intent || status.startsWith("warning_")) return; // A question from the bank, no money has moved
  if (!over) l.hold(intent, "hold"); else if (status === "won") l.hold(intent, "clear"); else if (status === "lost") l.hold(intent, "void");
}

/** Does what an event asks for, once. */
export function handle(e: PaymentEvent, l: Ledger, s: ShopSettings): Outcome {
  if (e.live !== s.live) return "odd"; let out: Outcome = "done"; const o = e.about;
  const first = l.once(e.id, () => {
    switch (e.type) {
      case "checkout.session.completed": case "checkout.session.async_payment_succeeded": out = pay(o, l, s); break;
      case "checkout.session.async_payment_failed": case "checkout.session.expired": l.expire(text(record(o.metadata).order)); break;
      case "charge.refunded": if (o.refunded === true && idOf(o.payment_intent)) l.hold(idOf(o.payment_intent), "void"); break; // Partly refunded keeps the skins
      case "charge.dispute.created": argue(o, l, false); break; case "charge.dispute.closed": argue(o, l, true); break;
    }
  });
  return first ? out : "again";
}
