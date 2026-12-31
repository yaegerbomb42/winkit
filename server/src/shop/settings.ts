/*
 * The shop as the server's settings have it. Anything missing or odd keeps it closed: a shop that sells by mistake is
 * worse than one that does not open.
 */
export interface ShopSettings {
  secretKey: string; webhookSecret: string; /** Real money. */ live: boolean;
  /** Pages the shop sells on. Stripe sends buyers back to the one they came from. */ pages: readonly URL[];
  /** Countries crates are not sold to, as two capital letters. */ off: readonly string[];
  /** Where buyers can write to, or nothing. */ contact: string;
  /** Another address than Stripe's own. Only for tests: there is no setting for it. */ api?: string;
}
type Env = Record<string, string | undefined>;
const PAGES = "https://winkit.live/", OFF = "BE,NL", NONE = "none";
const KEY = /^(?:sk|rk)_(test|live)_\w+$/, HOOK = /^whsec_\w+$/, COUNTRY = /^[A-Z]{2}$/, CONTACT = /^[^\s<>"']{3,200}$/;
const list = (v: string): string[] => v.split(",").map((s) => s.trim()).filter(Boolean);

/** The settings, or why the shop stays closed; an empty reason when nobody asked for one. Reasons never repeat a key. */
export function shopSettings(env: Env): { settings: ShopSettings } | { settings: null; reason: string } {
  const closed = (reason: string) => ({ settings: null, reason }), secretKey = env.STRIPE_SECRET_KEY?.trim() ?? "", webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  if (!secretKey && !webhookSecret) return closed("");
  if (!secretKey || !webhookSecret) return closed("STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are both needed");
  const mode = KEY.exec(secretKey)?.[1]; if (!mode) return closed("STRIPE_SECRET_KEY is not a secret or restricted key");
  if (!HOOK.test(webhookSecret)) return closed("STRIPE_WEBHOOK_SECRET is not a signing secret");
  const live = mode === "live", contact = env.SHOP_CONTACT?.trim() ?? "", off = (env.SHOP_COUNTRIES_OFF?.trim() || OFF).toUpperCase(), countries = off === NONE.toUpperCase() ? [] : list(off);
  if (live && env.SHOP_LIVE !== "1") return closed("this is a live key, and SHOP_LIVE is not 1");
  if (contact && !CONTACT.test(contact)) return closed("SHOP_CONTACT is not an address"); if (live && !contact) return closed("selling for real money needs SHOP_CONTACT, where buyers can reach you");
  if (!countries.every((c) => COUNTRY.test(c))) return closed("SHOP_COUNTRIES_OFF is not a list like BE,NL");
  const pages = list(env.SHOP_PAGES?.trim() || PAGES); if (!pages.length || !pages.every((p) => URL.canParse(p) && fits(new URL(p), live))) return closed("SHOP_PAGES is not a list of web addresses, which must be https for real money");
  return { settings: { secretKey, webhookSecret, live, pages: pages.map((p) => new URL(p)), off: countries, contact } };
}
const fits = (u: URL, live: boolean): boolean => u.protocol === "https:" || (!live && u.protocol === "http:");
