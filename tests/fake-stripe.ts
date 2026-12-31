import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/* A stand-in for Stripe on this computer: opens payment pages, takes "payments" and sends signed messages. No real key, no real money. */
export const FAKE = { secretKey: "sk_test_fake", webhookSecret: "whsec_fake" };
export interface Session { id: string; form: Record<string, string>; intent: string }
interface Call { path: string; form: Record<string, string>; headers: IncomingMessage["headers"] }
const read = async (q: IncomingMessage): Promise<string> => { let s = ""; for await (const c of q) s += String(c); return s; };
export const sign = (body: string, secret = FAKE.webhookSecret, t = Math.floor(Date.now() / 1000)): string => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

export class FakeStripe {
  readonly calls: Call[] = []; readonly sessions = new Map<string, Session>(); /** Answer the next calls with this. */ fail: { status: number; error: Record<string, string> } | null = null;
  /** Where messages go. */ hook = ""; private n = 0; private server: Server | null = null; private readonly once = new Map<string, unknown>();
  get url(): string { return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`; }
  async start(): Promise<void> { this.server = createServer((q, r) => { void this.answer(q).then((a) => { r.writeHead(a.status, a.headers); r.end(a.body); }); }); await new Promise<void>((done) => { this.server!.listen(0, "127.0.0.1", done); }); }
  async stop(): Promise<void> { this.server?.closeAllConnections(); await new Promise((done) => { this.server?.close(done); }); }
  private async answer(q: IncomingMessage): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const u = new URL(q.url ?? "/", this.url), json = (status: number, v: unknown) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(v) });
    if (u.pathname === "/favicon.ico") return { status: 204, headers: {}, body: "" }; // Browsers ask by themselves
    if (u.pathname.startsWith("/pay/")) {
      const s = this.sessions.get(u.pathname.slice(5)); if (!s) return json(404, {}); if (q.method === "POST") { await this.pay(s, new URLSearchParams(await read(q)).get("country") ?? "US"); return { status: 303, headers: { Location: s.form.success_url! }, body: "" }; }
      return { status: 200, headers: { "Content-Type": "text/html" }, body: `<h1>Fake payment page</h1><p>${s.form["line_items[0][price_data][product_data][name]"]}: ${Number(s.form["line_items[0][price_data][unit_amount]"]) / 100} ${s.form["line_items[0][price_data][currency]"]}</p><form method="post"><input name="country" value="US"><button>Pay</button></form><a href="${s.form.cancel_url}">Back</a>` };
    }
    const form = Object.fromEntries(new URLSearchParams(await read(q))), key = String(q.headers["idempotency-key"]); this.calls.push({ path: u.pathname, form, headers: q.headers });
    if (q.headers.authorization !== `Bearer ${FAKE.secretKey}`) return json(401, { error: { type: "invalid_request_error" } }); if (this.fail) return json(this.fail.status, { error: this.fail.error });
    const before = this.once.get(key); if (before) return json(200, before); const n = ++this.n;
    const made = u.pathname === "/v1/checkout/sessions" ? { id: `cs_test_${n}`, url: `${this.url}/pay/cs_test_${n}` } : { id: `re_${n}`, status: "succeeded" };
    if (u.pathname === "/v1/checkout/sessions") this.sessions.set(made.id, { id: made.id, form, intent: `pi_${n}` }); this.once.set(key, made); return json(200, made);
  }
  /** What Stripe says of a paid session. */
  paid(s: Session, country = "US", o: Record<string, unknown> = {}): Record<string, unknown> { return { id: s.id, object: "checkout.session", mode: "payment", payment_status: "paid", amount_total: 100, currency: "usd", payment_intent: s.intent, metadata: { order: s.form["metadata[order]"] }, customer_details: { address: { country }, email: "buyer@example.com" }, ...o }; }
  pay(s: Session, country = "US", o: Record<string, unknown> = {}): Promise<Response> { return this.tell("checkout.session.completed", this.paid(s, country, o)); }
  tell(type: string, object: unknown, id = `evt_${++this.n}`, livemode = false): Promise<Response> { const body = JSON.stringify({ id, type, livemode, data: { object } }); return fetch(this.hook, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": sign(body) }, body }); }
}
