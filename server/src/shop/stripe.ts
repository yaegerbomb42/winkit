import { createHmac, timingSafeEqual } from "node:crypto";
import { SKIN_CRATE } from "@winkit/shared";
import type { ShopSettings } from "./settings";

/* The two things we ask of Stripe, and how to tell that a message is theirs. https://docs.stripe.com/api */
const API = "https://api.stripe.com", VERSION = "2026-12-16.endive", TIMEOUT_MS = 10000, OPEN_MINUTES = 60;
/** Seconds a signed message may be old, or ahead of our clock. */
const TOLERANCE = 300;

/** What went wrong, without Stripe's own sentence: that can repeat parts of what was sent. */
export class StripeError extends Error { constructor(readonly status: number, readonly code: string) { super(`Stripe answered ${status} (${code})`); } }
export interface Payments { /** Opens a payment page for one crate. */ checkout(order: string, back: URL): Promise<{ session: string; url: string }>; /** Sends all the money of a payment back. Asking twice does it once. */ refund(order: string, intent: string): Promise<void> }

const word = (v: unknown): string => (typeof v === "string" && /^\w{1,64}$/.test(v) ? v : "unknown");
export function stripe(s: ShopSettings): Payments {
  const base = s.api ?? API;
  const post = async (path: string, form: Record<string, string>, once: string): Promise<Record<string, unknown>> => {
    const r = await fetch(`${base}${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${s.secretKey}`, "Content-Type": "application/x-www-form-urlencoded", "Stripe-Version": VERSION, "Idempotency-Key": once },
      body: new URLSearchParams(form).toString(), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const a = (await r.json().catch(() => ({}))) as Record<string, unknown>; if (!r.ok) { const e = a.error as Record<string, unknown> | undefined; throw new StripeError(r.status, word(e?.code ?? e?.type)); }
    return a;
  };
  return {
    checkout: async (order, back) => {
      const to = (how: string): string => { const u = new URL(back); u.searchParams.set("shop", how); u.hash = ""; return u.href; };
      const a = await post("/v1/checkout/sessions", {
        mode: "payment", success_url: to("paid"), cancel_url: to("back"), client_reference_id: order, "metadata[order]": order, "payment_intent_data[metadata][order]": order,
        "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": SKIN_CRATE.currency, "line_items[0][price_data][unit_amount]": String(SKIN_CRATE.cents),
        "line_items[0][price_data][product_data][name]": "Winkit skin crate", "line_items[0][price_data][product_data][description]": `${SKIN_CRATE.skins} random skins, for show only`,
        // Cards and card wallets only: they are paid at once. The address tells us the country, and the price stays the published one everywhere
        "payment_method_types[0]": "card", billing_address_collection: "required", "adaptive_pricing[enabled]": "false", expires_at: String(Math.floor(Date.now() / 1000) + OPEN_MINUTES * 60),
        "custom_text[submit][message]": "What is in a crate is random. The chances are shown in the game. Sales are final, except where the law gives you a right to a refund.",
      }, `crate-${order}`);
      const { id, url } = a; if (typeof id !== "string" || typeof url !== "string" || !URL.canParse(url) || (!s.api && new URL(url).protocol !== "https:")) throw new StripeError(200, "no_page");
      return { session: id, url };
    },
    refund: async (order, intent) => {
      try { await post("/v1/refunds", { payment_intent: intent, reason: "requested_by_customer", "metadata[order]": order }, `refund-${order}`); }
      catch (e) { if (!(e instanceof StripeError && e.code === "charge_already_refunded")) throw e; }
    },
  };
}

/** Whether Stripe signed exactly these bytes, just now. `header` is Stripe-Signature. */
export function signedByStripe(body: Buffer, header: string | undefined, secret: string, now: number = Date.now()): boolean {
  if (!header) return false; const parts = header.split(",").map((p) => { const at = p.indexOf("="); return [p.slice(0, at).trim(), p.slice(at + 1).trim()] as const; });
  const times = parts.filter(([k]) => k === "t").map(([, v]) => v), t = times[0]; if (times.length !== 1 || !t || !/^\d{1,12}$/.test(t)) return false;
  const right = createHmac("sha256", secret).update(`${t}.`).update(body).digest();
  const ours = parts.some(([k, v]) => k === "v1" && /^[0-9a-f]{64}$/.test(v) && timingSafeEqual(Buffer.from(v, "hex"), right));
  return ours && Math.abs(now / 1000 - Number(t)) <= TOLERANCE;
}
