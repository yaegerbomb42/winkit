import { Router, text, type ErrorRequestHandler, type Request, type Response } from "express";
import { REPORT_LIMITS as MAX } from "@winkit/shared";
import { logFault } from "./faults";

/*
 * Bug reports that players type and errors that their browsers run into. Both are written to the log; reports
 * also go to a phone through ntfy. Senders are only counted: their addresses are neither logged nor passed on.
 */
export interface ReportOptions { /** Address of the ntfy topic, or null to only write to the log. */ ntfyUrl: string | null }
type Fields = Record<string, unknown>;

const MAX_BODY = 8192, MINUTE = 60000, NTFY_TIMEOUT = 5000;
// Anything a terminal or a log viewer could take for a new line or a command
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/** Counts calls per person and in total within a window of time. What it remembers is bounded by the total. */
export function limiter(each: number, total: number, ms: number, now: () => number = Date.now): (who: string) => boolean {
  let until = 0, n = 0; const seen = new Map<string, number>();
  return (who) => {
    if (now() >= until) { until = now() + ms; n = 0; seen.clear(); }
    const mine = seen.get(who) ?? 0; if (mine >= each || n >= total) return false;
    seen.set(who, mine + 1); n++; return true;
  };
}

/** The setting NTFY_URL, or null when it is empty or no web address. */
export function ntfyAddress(setting: string | undefined): string | null {
  if (!setting) return null;
  const u = URL.canParse(setting) ? new URL(setting) : null; if (u && (u.protocol === "https:" || u.protocol === "http:")) return u.href;
  console.error("NTFY_URL is not a web address, so bug reports only go to the log"); return null;
}

const clean = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(CONTROL, " ").trim().slice(0, max) : "");
const reply = (r: Response, status: number, error?: string): void => { r.status(status).json(error ? { success: false, error } : { success: true }); };
function fields(q: Request): Fields {
  try { const v: unknown = JSON.parse(String(q.body)); return v && typeof v === "object" ? (v as Fields) : {}; } catch { return {}; }
}

async function forward(url: string, body: string): Promise<void> {
  try {
    const a = await fetch(url, { method: "POST", headers: { Title: "Winkit bug report", Tags: "bug" }, body, signal: AbortSignal.timeout(NTFY_TIMEOUT) });
    if (!a.ok) throw new Error(`ntfy answered ${a.status}`);
  } catch (e) { logFault("Bug report not forwarded", e); }
}

export function reports(o: ReportOptions): Router {
  const app = Router(), mayReport = limiter(3, 30, 10 * MINUTE), mayFail = limiter(10, 100, 10 * MINUTE);
  // Plain text, because a browser on another address (GitHub Pages) may send that without asking first
  const body = text({ type: () => true, limit: MAX_BODY });
  app.use(["/report", "/client-error"], (_q, r, next) => { r.set("Access-Control-Allow-Origin", "*"); next(); });

  app.post("/report", body, (q, r) => {
    const f = fields(q), said = typeof f.text === "string" ? f.text.trim() : "";
    if (!clean(said, MAX.text)) { reply(r, 400, "Describe what went wrong first"); return; }
    if (said.length > MAX.text) { reply(r, 400, `Please keep it under ${MAX.text} characters`); return; }
    if (!mayReport(caller(q))) { reply(r, 429, "Too many reports right now. Please try again later"); return; }
    const all = `${clean(said, MAX.text)} | from ${clean(f.name, MAX.name) || "unnamed"} | ${clean(f.about, MAX.about)}`;
    console.error(`${new Date().toISOString()} [bug report] ${all}`);
    if (o.ntfyUrl) void forward(o.ntfyUrl, all);
    reply(r, 200);
  });
  app.post("/client-error", body, (q, r) => {
    const f = fields(q), message = clean(f.message, MAX.message); if (!message) { reply(r, 400, "Nothing to report"); return; }
    if (!mayFail(caller(q))) { reply(r, 429, "Too many errors"); return; }
    console.error(`${new Date().toISOString()} [browser error] ${message} | ${clean(f.about, MAX.about)} | ${clean(f.stack, MAX.stack)}`);
    reply(r, 200);
  });
  const refused: ErrorRequestHandler = (e: { status?: number }, _q, r, _next) => { reply(r, e.status === 413 ? 413 : 400, "That could not be read"); };
  app.use(["/report", "/client-error"], refused);
  return app;
}

/** The nearest address outside our own machine and network: what a web server in front of us added, never what the sender claims. */
export function caller(q: Request): string {
  const near = [...String(q.headers["x-forwarded-for"] ?? "").split(",").map((a) => a.trim()).filter(Boolean), q.socket.remoteAddress ?? ""].reverse();
  const at = near.findIndex((a) => !OURS.test(a)); return near[at < 0 ? near.length - 1 : at] ?? "";
}
const OURS = /^(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^(::1$|f[cd])/i;
