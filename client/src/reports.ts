import { REPORT_LIMITS as MAX } from "@winkit/shared";
import { SERVER_URL } from "./net";

/* Bug reports and errors on their way to the server. */
const MOST_ERRORS = 5, TIMEOUT = 8000, OFFLINE = "The report could not be sent. Check your connection and try again.";
// Plain text needs no permission from a server on another address
const send = (path: string, body: object, keepalive = false): Promise<Response> => fetch(SERVER_URL + path, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body), keepalive, signal: AbortSignal.timeout(TIMEOUT) });

/** Null when the report arrived, otherwise what to tell the player. */
export async function sendReport(text: string, name: string, about: string): Promise<string | null> {
  try {
    const r = await send("/report", { text, name, about: about.slice(0, MAX.about) }); if (r.ok) return null;
    const a: unknown = await r.json(); const why = a && typeof a === "object" ? (a as { error?: unknown }).error : null; return typeof why === "string" ? why : OFFLINE;
  } catch { return OFFLINE; }
}

const seen = new Set<string>(); let where: () => string = () => "";
/** Tells the server about an error, each one once and only the first few: a broken frame repeats 60 times a second. */
export function reportError(e: unknown): void {
  const message = (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, MAX.message); if (!message || seen.has(message) || seen.size >= MOST_ERRORS) return;
  seen.add(message); let about = ""; try { about = where().slice(0, MAX.about); } catch { /* Too early or too broken to say */ }
  send("/client-error", { message, stack: e instanceof Error ? (e.stack ?? "").slice(0, MAX.stack) : "", about }, true).catch(() => { /* The server is out of reach; the browser's own console still has it */ });
}
export function watchErrors(about: () => string): void {
  where = about;
  addEventListener("error", (e) => reportError(e.error ?? e.message)); addEventListener("unhandledrejection", (e) => reportError(e.reason));
}
