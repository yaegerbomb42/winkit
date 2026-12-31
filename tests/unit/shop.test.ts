import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRATE_SKINS, ODDS_TOTAL, SKIN_CRATE, crateSkin, type Holding } from "@winkit/shared";
import { keyOf, openStore, type Store } from "../../server/src/season/store";
import { draw, rarityOf } from "../../server/src/shop/draw";
import { MOST_A_DAY } from "../../server/src/shop/ledger";
import { shop } from "../../server/src/shop/routes";
import { shopSettings, type ShopSettings } from "../../server/src/shop/settings";
import { signedByStripe } from "../../server/src/shop/stripe";
import { FAKE, FakeStripe, sign, type Session } from "../fake-stripe";
import { until } from "./online";

const ADA = "a".repeat(32), BEA = "b".repeat(32), PAGE = "https://winkit.live";
const KEYS = { STRIPE_SECRET_KEY: FAKE.secretKey, STRIPE_WEBHOOK_SECRET: FAKE.webhookSecret }, LIVE = { ...KEYS, STRIPE_SECRET_KEY: "sk_live_fake" };
const why = (env: Record<string, string>): string => { const r = shopSettings(env); return r.settings ? "open" : r.reason; };

describe("the settings of the shop", () => {
  it("keep it closed without both secrets", () => { expect(why({})).toBe(""); expect(why({ STRIPE_SECRET_KEY: FAKE.secretKey })).toContain("both"); expect(why({ STRIPE_WEBHOOK_SECRET: FAKE.webhookSecret })).toContain("both"); });
  it("open it in test mode, not selling to Belgium and the Netherlands", () => { expect(shopSettings(KEYS).settings).toMatchObject({ live: false, off: ["BE", "NL"], contact: "", pages: [new URL("https://winkit.live/")] }); });
  it("refuse live keys unless that is said a second time, with somebody to write to", () => {
    expect(why(LIVE)).toContain("SHOP_LIVE"); expect(why({ ...LIVE, STRIPE_SECRET_KEY: "rk_live_x" })).toContain("SHOP_LIVE"); expect(why({ ...LIVE, SHOP_LIVE: "true" })).toContain("SHOP_LIVE"); expect(why({ ...LIVE, SHOP_LIVE: "1" })).toContain("SHOP_CONTACT");
    expect(shopSettings({ ...LIVE, SHOP_LIVE: "1", SHOP_CONTACT: "help@winkit.live" }).settings).toMatchObject({ live: true }); expect(why({ ...LIVE, SHOP_LIVE: "1", SHOP_CONTACT: "help@winkit.live", SHOP_PAGES: "http://winkit.live" })).toContain("SHOP_PAGES");
  });
  it("never repeat a key when something is wrong", () => { for (const env of [{ ...KEYS, STRIPE_SECRET_KEY: "pk_test_mistake" }, { ...KEYS, STRIPE_WEBHOOK_SECRET: "mistake" }, LIVE]) { const r = why(env); expect(r).not.toBe("open"); for (const v of Object.values(env)) expect(r).not.toContain(v); } });
  it("read lists of countries and pages", () => { expect(shopSettings({ ...KEYS, SHOP_COUNTRIES_OFF: "be, at" }).settings?.off).toEqual(["BE", "AT"]); expect(shopSettings({ ...KEYS, SHOP_COUNTRIES_OFF: "none" }).settings?.off).toEqual([]); expect(why({ ...KEYS, SHOP_COUNTRIES_OFF: "Belgium" })).toContain("SHOP_COUNTRIES_OFF"); expect(why({ ...KEYS, SHOP_PAGES: "winkit" })).toContain("SHOP_PAGES"); expect(why({ ...KEYS, SHOP_CONTACT: "<b>" })).toContain("SHOP_CONTACT"); });
});

describe("the signature of a message", () => {
  const now = 1.8e12, t = now / 1000, body = Buffer.from('{"a":1}'), mac = (s: string, at = t): string => createHmac("sha256", s).update(`${at}.`).update(body).digest("hex"), ok = (h: string | undefined, b = body): boolean => signedByStripe(b, h, "whsec_x", now);
  it("is good for exactly these bytes, also among others", () => { expect(ok(`t=${t},v1=${mac("whsec_x")}`)).toBe(true); expect(ok(`t=${t},v1=${"0".repeat(64)},v1=${mac("whsec_x")},v0=abc`)).toBe(true); expect(ok(`t=${t},v1=${mac("whsec_x")}`, Buffer.from('{"a":2}'))).toBe(false); });
  it("is bad with another secret, scheme or time", () => {
    expect(ok(`t=${t},v1=${mac("whsec_y")}`)).toBe(false); expect(ok(`t=${t},v0=${mac("whsec_x")}`)).toBe(false); expect(ok(`t=${t + 1},v1=${mac("whsec_x")}`)).toBe(false);
    for (const off of [-301, 301]) expect(ok(`t=${t + off},v1=${mac("whsec_x", t + off)}`)).toBe(false); for (const off of [-299, 299]) expect(ok(`t=${t + off},v1=${mac("whsec_x", t + off)}`)).toBe(true);
  });
  it("is bad when it is none", () => { for (const h of [undefined, "", "t=,v1=", "v1=abc", `t=${t}`, `t=${t},t=${t},v1=${mac("whsec_x")}`, `t=${t},v1=${"z".repeat(64)}`, `t=1e9,v1=${mac("whsec_x")}`]) expect(ok(h)).toBe(false); });
});

describe("what is in a crate", () => {
  it("follows the published odds exactly", () => { const n = SKIN_CRATE.odds.map(() => 0); for (let i = 0; i < ODDS_TOTAL; i++) n[rarityOf(i)]!++; expect(n).toEqual(SKIN_CRATE.odds); });
  it("is three different skins, none owned already", () => { const owned = new Set(CRATE_SKINS[0]!.slice(3)); for (let i = 0; i < 50; i++) { const got = draw(owned); expect(new Set(got).size).toBe(3); expect(got.some((x) => owned.has(x))).toBe(false); } });
  it("comes from every skin of a rarity", () => { expect(draw(new Set(), () => 0)).toEqual(CRATE_SKINS[0]!.slice(0, 3)); const top = CRATE_SKINS[4]!; expect(draw(new Set(), (n) => n - 1)).toEqual([top.at(-1), top.at(-2), top.at(-3)]); });
  it("goes up a rarity when one is complete, and down from the top", () => { expect(draw(new Set(CRATE_SKINS[0]), () => 0).map((n) => crateSkin(n)!.rarity)).toEqual([1, 1, 1]); expect(draw(new Set(CRATE_SKINS[4]), (n) => n - 1).map((n) => crateSkin(n)!.rarity)).toEqual([3, 3, 3]); expect(() => draw(new Set(CRATE_SKINS.flat()))).toThrow(); });
});

describe("the shop", () => {
  const bank = new FakeStripe(); let dir = "", web: Server | null = null, url = "", store: Store, logs: string[] = [];
  const serve = async (o: Partial<ShopSettings> | null = {}, at: string | null = dir): Promise<void> => {
    store = openStore(at); const app = express(); app.use(shop(store, o && { ...shopSettings(KEYS).settings!, api: bank.url, ...o })); web = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => { r(s); }); });
    url = `http://127.0.0.1:${(web!.address() as AddressInfo).port}`; bank.hook = `${url}/shop/webhook`;
  };
  const close = (): void => { web?.closeAllConnections(); web?.close(); store.close(); };
  beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "winkit-shop-")); logs = []; for (const m of ["error", "log"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join(" ")); }); bank.fail = null; bank.calls.length = 0; bank.sessions.clear(); await bank.start(); await serve(); });
  afterEach(async () => { close(); await bank.stop(); rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });
  const post = (path: string, body: unknown, o: { origin?: string; ip?: string } = {}): Promise<Response> => fetch(url + path, { method: "POST", headers: { "Content-Type": "text/plain", Origin: o.origin ?? PAGE, "X-Forwarded-For": o.ip ?? "203.0.113.5" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const buy = async (pass = ADA): Promise<Session> => { const r = await post("/shop/buy", { pass, agreed: true }); expect(r.status).toBe(200); return bank.sessions.get(((await r.json()) as { data: { url: string } }).data.url.split("/").pop()!)!; };
  const mine = async (pass = ADA): Promise<Holding> => ((await (await post("/shop/mine", { pass })).json()) as { data: Holding }).data;
  const open = async (crate: string, pass = ADA): Promise<number[] | null> => ((await (await post("/shop/open", { pass, crate })).json()) as { data: { skins: number[] } | null }).data?.skins ?? null;
  const own = async (): Promise<{ s: Session; skins: number[] }> => { const s = await buy(); await bank.pay(s); return { s, skins: (await open((await mine()).crates[0]!))! }; };

  it("sells nothing without settings, but still opens and shows what was bought", async () => {
    const s = await buy(); await bank.pay(s); close(); await serve(null); expect(await (await fetch(`${url}/shop`)).json()).toMatchObject({ data: { open: false } });
    expect((await post("/shop/buy", { pass: ADA, agreed: true })).status).toBe(404); expect((await bank.pay(s)).status).toBe(404); const { crates } = await mine(); expect(crates).toHaveLength(1); expect(await open(crates[0]!)).toHaveLength(3);
  });
  it("sells nothing that the next restart would forget", async () => { close(); await serve({}, null); expect(await (await fetch(`${url}/shop`)).json()).toMatchObject({ data: { open: false } }); expect((await post("/shop/buy", { pass: ADA, agreed: true })).status).toBe(404); });
  it("is open only for its own pages", async () => {
    const at = async (h: Record<string, string>) => ((await (await fetch(`${url}/shop`, { headers: h })).json()) as { data: unknown }).data; expect(await at({})).toEqual({ open: true, test: true, off: ["BE", "NL"], contact: "" }); expect(await at({ Origin: "https://evil.example" })).toMatchObject({ open: false });
    for (const origin of ["https://evil.example", "null", "https://winkit.live.evil.example"]) expect((await post("/shop/buy", { pass: ADA, agreed: true }, { origin })).status).toBe(403); expect(bank.calls).toHaveLength(0);
  });
  it("asks Stripe for one crate at the published price, and tells it nothing about the buyer", async () => {
    await buy(); const c = bank.calls[0]!; expect(c.form).toMatchObject({ mode: "payment", "line_items[0][quantity]": "1", "line_items[0][price_data][unit_amount]": "100", "line_items[0][price_data][currency]": "usd", billing_address_collection: "required", success_url: "https://winkit.live/?shop=paid", cancel_url: "https://winkit.live/?shop=back" });
    expect(c.headers["idempotency-key"]).toContain(c.form["metadata[order]"]); expect(JSON.stringify(c)).not.toContain(ADA); expect(JSON.stringify(c)).not.toContain(keyOf(ADA));
  });
  it("wants the box ticked and a real pass", async () => { for (const b of [{ pass: ADA }, { pass: ADA, agreed: "true" }, { pass: "x", agreed: true }, "{", "null"]) expect((await post("/shop/buy", b)).status).toBe(400); expect(bank.calls).toHaveLength(0); });
  it("gives a crate once the money is there, and three skins once it is opened", async () => {
    const s = await buy(); expect(await mine()).toEqual({ owned: [], crates: [], refused: false }); expect((await bank.pay(s)).status).toBe(200); const { crates } = await mine(); expect(crates).toHaveLength(1);
    const got = (await open(crates[0]!))!; expect(new Set(got).size).toBe(3); expect(got.every((n) => crateSkin(n))).toBe(true); expect(await open(crates[0]!)).toEqual(got); expect(await mine()).toEqual({ owned: [...got].sort((a, b) => a - b), crates: [], refused: false });
  });
  it("gives it once however often Stripe says so, also under another event", async () => { const s = await buy(); for (const id of ["evt_x", "evt_x", "evt_y"]) expect((await bank.tell("checkout.session.completed", bank.paid(s), id)).status).toBe(200); await bank.tell("checkout.session.async_payment_succeeded", bank.paid(s)); expect((await mine()).crates).toHaveLength(1); });
  it("keeps it for the buyer alone", async () => { await bank.pay(await buy()); const [crate] = (await mine()).crates; expect(await open(crate!, BEA)).toBeNull(); expect((await mine(BEA)).crates).toEqual([]); for (const c of ["", "x", "' OR 1=1 --", 7, null]) expect((await post("/shop/open", { pass: ADA, crate: c })).status).toBe(404); });
  it("believes nobody but Stripe", async () => {
    const s = await buy(), body = JSON.stringify({ id: "evt_f", type: "checkout.session.completed", livemode: false, data: { object: bank.paid(s) } }), send = (h: Record<string, string>, b = body) => fetch(bank.hook, { method: "POST", headers: h, body: b });
    for (const h of [{}, { "Stripe-Signature": sign(body, "whsec_other") }, { "Stripe-Signature": sign(body, FAKE.webhookSecret, Math.floor(Date.now() / 1000) - 400) }]) expect((await send(h as Record<string, string>)).status).toBe(400); expect((await send({ "Stripe-Signature": sign(body) }, `${body} `)).status).toBe(400);
    expect((await send({ "Stripe-Signature": sign("x") }, "x")).status).toBe(400); expect((await mine()).crates).toEqual([]);
  });
  it("gives nothing for what is not paid, not ours, or of the other mode", async () => {
    const s = await buy(); await bank.pay(s, "US", { payment_status: "unpaid" }); await bank.pay(s, "US", { id: "cs_other" }); await bank.pay(s, "US", { metadata: {} }); await bank.pay(s, "US", { metadata: { order: "nope" } }); await bank.tell("checkout.session.completed", bank.paid(s), "evt_live", true); expect((await mine()).crates).toEqual([]);
    await bank.tell("checkout.session.async_payment_succeeded", bank.paid(s)); expect((await mine()).crates).toHaveLength(1);
  });
  it.each([["the wrong amount", "US", { amount_total: 1 }], ["the wrong currency", "US", { currency: "jpy" }], ["a country it does not sell to", "BE", {}], ["no country", "", {}]])("sends the money back for %s", async (_n, country, o) => {
    const s = await buy(); await bank.pay(s, country, o); await until(() => bank.calls.find((c) => c.path === "/v1/refunds")); expect(bank.calls.at(-1)!.form.payment_intent).toBe(s.intent); expect(await mine()).toEqual({ owned: [], crates: [], refused: true });
  });
  it("tries a refund again until it works, and then no more", async () => {
    const s = await buy(); bank.fail = { status: 500, error: { type: "api_error", message: "do not log me" } }; await bank.pay(s, "NL"); await until(() => logs.some((x) => x.includes("not refunded yet"))); expect(store.crates.owed()).toHaveLength(1); expect(logs.join()).not.toContain("do not log me");
    bank.fail = null; close(); await serve(); await until(() => store.crates.owed().length === 0); const n = bank.calls.length; close(); await serve(); await new Promise((r) => setTimeout(r, 50)); expect(bank.calls).toHaveLength(n);
  });
  it("takes skins back with the money, whichever message comes first", async () => {
    const { s, skins } = await own(); expect(store.wear(keyOf(ADA), { skin: skins[0] }).look.skin).toBe(skins[0]); expect(store.read(keyOf(ADA)).look.skin).toBe(skins[0]);
    await bank.tell("charge.refunded", { payment_intent: s.intent, refunded: false }); expect((await mine()).owned).toHaveLength(3); await bank.tell("charge.refunded", { payment_intent: s.intent, refunded: true }); expect((await mine()).owned).toEqual([]); expect(store.read(keyOf(ADA)).look.skin).toBe(0); expect(store.wear(keyOf(ADA), { skin: skins[0] }).look.skin).toBe(0);
    const t = await buy(); await bank.tell("charge.refunded", { payment_intent: t.intent, refunded: true }); await bank.pay(t); expect((await mine()).crates).toEqual([]);
  });
  it("holds skins while a payment is disputed", async () => {
    const { s, skins } = await own(), at = (type: string, status: string) => bank.tell(`charge.dispute.${type}`, { payment_intent: s.intent, status }), n = async () => (await mine()).owned.length;
    await at("created", "warning_needs_response"); expect(await n()).toBe(3); await at("created", "needs_response"); expect(await n()).toBe(0); expect(store.wear(keyOf(ADA), { skin: skins[0] }).look.skin).toBe(0);
    await at("closed", "won"); expect(await n()).toBe(3); await at("created", "needs_response"); expect(await n()).toBe(3); await at("closed", "lost"); expect(await n()).toBe(0); await at("closed", "won"); expect(await n()).toBe(0);
  });
  it("says it is busy when Stripe does not answer, and shows nobody why", async () => { bank.fail = { status: 402, error: { code: "secret_detail", message: `key ${FAKE.secretKey}` } }; const r = await post("/shop/buy", { pass: ADA, agreed: true }); expect(r.status).toBe(503); expect(await r.text()).not.toContain("secret"); expect(logs.join()).not.toContain(FAKE.secretKey); expect(logs.join()).not.toContain(ADA); });
  it("stops at twenty orders a day and at many clicks", async () => {
    for (let i = 0; i < MOST_A_DAY; i++) expect((await post("/shop/buy", { pass: ADA, agreed: true }, { ip: `203.0.113.${i}` })).status).toBe(200); expect((await post("/shop/buy", { pass: ADA, agreed: true }, { ip: "203.0.113.99" })).status).toBe(409);
    let last = 0; for (let i = 0; i < 11; i++) last = (await post("/shop/buy", { pass: BEA, agreed: true }, { ip: "203.0.113.100" })).status; expect(last).toBe(429);
  });
  it("never sells a crate it could not fill with new skins", async () => {
    await own(); const db = new DatabaseSync(join(dir, "winkit.db")), { id } = db.prepare("SELECT id FROM crate_orders").get() as { id: string }, add = db.prepare("INSERT OR IGNORE INTO crate_skins (order_id, key, skin) VALUES (?, ?, ?)");
    db.exec("BEGIN"); for (const n of CRATE_SKINS.flat().slice(0, -6)) add.run(id, keyOf(ADA), n); db.prepare("DELETE FROM crate_skins WHERE skin IN (SELECT value FROM json_each(?))").run(JSON.stringify(CRATE_SKINS.flat().slice(-6))); db.exec("COMMIT"); db.close();
    const last = [await buy(), await buy()], r = await post("/shop/buy", { pass: ADA, agreed: true }); expect(r.status).toBe(409); expect(await r.text()).toContain("nearly every skin");
    for (const s of last) await bank.pay(s); for (const c of (await mine()).crates) expect(await open(c)).toHaveLength(3); expect((await mine()).owned).toEqual(CRATE_SKINS.flat().sort((a, b) => a - b));
  });
  it("asks Stripe to say it again when it could not be saved", async () => { const s = await buy(), pay = vi.spyOn(store.crates, "once").mockImplementationOnce(() => { throw new Error("busy"); }); expect((await bank.tell("checkout.session.completed", bank.paid(s), "evt_again")).status).toBe(500); pay.mockRestore(); expect((await bank.tell("checkout.session.completed", bank.paid(s), "evt_again")).status).toBe(200); expect((await mine()).crates).toHaveLength(1); });
  it("forgets a buyer who asks for it, and sends back what they pay later", async () => { await own(); const late = await buy(); store.forget(keyOf(ADA)); expect(await mine()).toEqual({ owned: [], crates: [], refused: false }); await bank.pay(late); await until(() => bank.calls.some((c) => c.path === "/v1/refunds")); });
  it("refuses far too long messages", async () => { expect((await post("/shop/mine", "x".repeat(5000))).status).toBe(413); });
});
