// Telemetry stream surface (flag): verb-first plain lines from journal frames.
// Pure + dependency-free so UI, daemon SSE, and tests share one contract.
import crypto from "node:crypto";

export const TELEMETRY_VERBS = ["thinking","browsing","tooling","connecting","checkpointing","verifying","working","done","error","note"];
const clean = (s, n=240) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,n);

export function telemetryLine(frame = {}) {
  const raw = clean(frame.event || frame.type || frame.kind || "note", 80).toLowerCase();
  let verb = "note";
  if (/think|plan|reason/.test(raw)) verb = "thinking";
  else if (/brows|web|fetch|search/.test(raw)) verb = "browsing";
  else if (/tool|exec|bash|edit|write|read/.test(raw)) verb = "tooling";
  else if (/connect|provider|model|session:start|run:start/.test(raw)) verb = "connecting";
  else if (/checkpoint|snapshot/.test(raw)) verb = "checkpointing";
  else if (/verif|test|check|receipt/.test(raw)) verb = "verifying";
  else if (/done|complete|finish|run:end/.test(raw)) verb = "done";
  else if (/error|fail/.test(raw)) verb = "error";
  else if (frame.type === "assistant" || frame.type === "user") verb = "working";
  const detail = clean(frame.summary || frame.message || frame.text || frame.detail || raw.replace(/[:_-]/g," "));
  return { seq: Number(frame.seq) || 0, verb, line: `${verb}: ${detail || verb}`, at: frame.at || frame.ts || null };
}
export function sseFrame(event, data, id) {
  return `${id != null ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// Slash registry: name -> {usage, description, dangerous}
export const SLASH_COMMANDS = Object.freeze({
  compact:{usage:"/compact",description:"Compact context, keep goal + decisions"},
  summarize:{usage:"/summarize",description:"Summarize run so far"},
  goal:{usage:"/goal <text>",description:"Set or show goal"},
  autonomous:{usage:"/autonomous [time]",description:"Run autonomously, e.g. /autonomous 2h"},
  revert2checkpoint:{usage:"/revert2checkpoint [id]",description:"Revert to checkpoint",dangerous:true},
  start:{usage:"/start",description:"Start / resume run"},
  stop:{usage:"/stop",description:"Stop run",dangerous:true},
  model:{usage:"/model [provider/model]",description:"Show or switch model"},
  keys:{usage:"/keys",description:"Provider keys status (masked)"},
  vm:{usage:"/vm",description:"VM status"},
  contexts:{usage:"/contexts",description:"Visible contexts + token meters"},
  checkpoint:{usage:"/checkpoint",description:"Create checkpoint"},
  receipt:{usage:"/receipt",description:"Verified / uncertain / failed receipt"},
  help:{usage:"/help",description:"List commands"},
  clear:{usage:"/clear",description:"Clear stream view"},
});
export function parseSlash(input) {
  const text = String(input ?? "").trim();
  if (!text.startsWith("/")) return null;
  const [head, ...rest] = text.slice(1).split(/\s+/);
  const name = head.toLowerCase();
  if (!SLASH_COMMANDS[name]) return { ok:false, error:`Unknown command /${name}. Try /help`, name };
  const arg = rest.join(" ").trim();
  if (name === "autonomous" && arg && !/^\d+\s*(m|min|h|hr|hours?)$/i.test(arg))
    return { ok:false, error:"Usage: /autonomous [time] e.g. /autonomous 2h", name };
  return { ok:true, name, arg, ...SLASH_COMMANDS[name] };
}
export function executeSlash(input, ctx = {}) {
  const parsed = parseSlash(input);
  if (!parsed) return { ok:false, error:"Not a slash command" };
  if (!parsed.ok) return parsed;
  if (parsed.dangerous && ctx.confirm !== true)
    return { ok:false, needsConfirm:true, name:parsed.name, line:`note: ${parsed.usage} needs confirm` };
  if (parsed.name === "help")
    return { ok:true, name:"help", line:"note: " + Object.values(SLASH_COMMANDS).map(c=>c.usage).join("  "),
      commands:Object.entries(SLASH_COMMANDS).map(([name,c])=>({name,...c})) };
  const handler = ctx.handlers?.[parsed.name];
  if (typeof handler === "function") {
    const r = handler(parsed.arg, ctx) || {};
    return { ok:r.ok !== false, name:parsed.name, arg:parsed.arg, line:r.line || `working: ${parsed.name}`, ...r };
  }
  // No handler wired: honest queued note, never fake execution.
  return { ok:true, queued:true, name:parsed.name, arg:parsed.arg,
    line:`note: /${parsed.name}${parsed.arg ? " " + clean(parsed.arg,80) : ""} queued for agent` };
}

// Groq validation: own key only, validate against models endpoint, return
// masked fingerprint + model count. Value never stored/logged/returned.
export async function validateGroqKey(key, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const value = String(key ?? "").trim();
  if (!/^gsk_[A-Za-z0-9_-]{16,}$/.test(value))
    return { ok:false, error:"That does not look like a Groq key (gsk_…)" };
  const fingerprint = crypto.createHash("sha256").update(value).digest("hex").slice(0,8);
  const masked = `gsk_••••${value.slice(-4)}`;
  try {
    const res = await fetchImpl("https://api.groq.com/openai/v1/models", {
      headers:{ authorization:`Bearer ${value}` }, signal:AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 || res.status === 403)
      return { ok:false, error:"Groq rejected that key", masked, fingerprint };
    if (!res.ok) return { ok:false, error:`Groq check failed (${res.status}) — retry`, masked, fingerprint };
    const body = await res.json().catch(()=>({}));
    const models = Array.isArray(body.data) ? body.data.map(m=>m.id).filter(Boolean).slice(0,50) : [];
    return { ok:true, provider:"groq", masked, fingerprint, modelCount:models.length, models,
      note:"Model list proves key accepted, not remaining quota" };
  } catch { return { ok:false, error:"Could not reach Groq — retry", masked, fingerprint }; }
}
