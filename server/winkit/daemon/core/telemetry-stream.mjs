// Telemetry stream surface (flag): verb-first plain lines from journal frames.
// Pure + dependency-free so UI, daemon SSE, and tests share one contract.
import crypto from "node:crypto";

export const TELEMETRY_VERBS = ["thinking","browsing","tooling","connecting","checkpointing","verifying","working","done","error","note"];
const clean = (s, n=240) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,n);

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null);
const shortSha = (v) => { const m = String(v ?? "").match(/^[0-9a-f]{7,64}$/i); return m ? m[0].slice(0, 7).toLowerCase() : null; };
const gitignoredNote = (frame) => {
  const n = Array.isArray(frame.gitignored) ? frame.gitignored.length : num(frame.gitignored);
  if (!n) return "";
  return ` · ${n} gitignored file${n === 1 ? "" : "s"} not included${frame.gitignoredTruncated ? " (list truncated)" : ""}`;
};
// Shadow checkpoint reply for /checkpoint: real snapshot fields only,
// short sha, created vs no-changes, gitignored-not-included named honestly.
export function checkpointLine(snap) {
  const sha = snap && shortSha(snap.sha);
  if (!sha) return "error: checkpoint failed — daemon returned no checkpoint sha";
  const head = snap.created === false
    ? `checkpointing: no changes since last checkpoint ${sha}`
    : `checkpointing: checkpoint saved ${sha}`;
  return clean(`${head}${gitignoredNote(snap)} — revert in workspace with /revert2checkpoint ${sha}`);
}
// Loop-breaker journal frames {toolId,count,fingerprint,requiresApproval?}:
// name real fields only, short fingerprint, next step honest about approval.
function loopBreakerDetail(frame, blocked) {
  const tool = clean(frame.toolId, 80);
  const count = Number.isInteger(frame.count) && frame.count >= 1 ? frame.count : null;
  const fp = typeof frame.fingerprint === "string" && /^[0-9a-f]{8,64}$/i.test(frame.fingerprint)
    ? frame.fingerprint.slice(0, 8).toLowerCase() : null;
  if (!tool && count === null && !fp)
    return (blocked ? "identical call blocked" : "loop breaker tripped") + " — details not reported; next: workspace trajectory";
  const who = tool || "tool";
  const head = blocked
    ? `identical call blocked — ${who}${count !== null ? ` already failed ${count}× with the same error` : " blocked after identical failures"}`
    : `loop breaker tripped — ${who}${count !== null ? ` failed ${count}× identically` : " tripped on identical failures"}`;
  const next = blocked
    ? (frame.requiresApproval === true
      ? "next: change the input or approve one retry in workspace"
      : "next: change the input before retrying")
    : "the next identical retry will be blocked unless approved in workspace";
  return clean(`${head}${fp ? ` · fingerprint ${fp}` : ""} · ${next}`);
}
export function telemetryLine(frame = {}) {
  const raw = clean(frame.event || frame.type || frame.kind || "note", 80).toLowerCase();
  let verb = "note";
  const loopBlocked = raw === "tool.loop_breaker";
  const loopTripped = raw === "tool.loop_breaker_tripped";
  if (loopBlocked || loopTripped) verb = "error";
  else if (raw === "checkpoint-error") verb = "error";
  else if (/think|plan|reason/.test(raw)) verb = "thinking";
  else if (/brows|web|fetch|search/.test(raw)) verb = "browsing";
  else if (/tool|exec|bash|edit|write|read/.test(raw)) verb = "tooling";
  else if (/connect|provider|model|session:start|run:start/.test(raw)) verb = "connecting";
  else if (/checkpoint|snapshot/.test(raw)) verb = "checkpointing";
  else if (/verif|test|check|receipt/.test(raw)) verb = "verifying";
  else if (/done|complete|finish|run:end/.test(raw)) verb = "done";
  else if (/error|fail/.test(raw)) verb = "error";
  else if (frame.type === "assistant" || frame.type === "user") verb = "working";
  let detail = clean(frame.summary || frame.message || frame.text || frame.detail || raw.replace(/[:_-]/g," "));
  if (loopBlocked || loopTripped) detail = loopBreakerDetail(frame, loopBlocked);
  if (verb === "checkpointing") {
    // Checkpoint journal frame {filesChanged,insertions,deletions,postSha,
    // gitignored?,gitignoredTruncated?}: name real fields, invent nothing.
    const files = num(frame.filesChanged), ins = num(frame.insertions), del = num(frame.deletions);
    const sha = shortSha(frame.postSha || frame.sha);
    const parts = [];
    if (files !== null) parts.push(`${files} file${files === 1 ? "" : "s"} changed`);
    if (ins !== null && del !== null) parts.push(`+${ins}/-${del}`);
    if (sha) parts.push(sha);
    detail = parts.length ? clean(parts.join(" ") + gitignoredNote(frame))
      : (frame.summary || frame.message ? detail : "checkpoint recorded — details not reported");
  }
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
    const settle = (r) => ({ ok:(r || {}).ok !== false, name:parsed.name, arg:parsed.arg,
      line:(r || {}).line || `working: ${parsed.name}`, ...(r || {}) });
    const fail = (e) => ({ ok:false, name:parsed.name, arg:parsed.arg,
      error:clean(e && e.message ? e.message : e, 160) || "handler failed",
      line:`error: /${parsed.name} failed — ${clean(e && e.message ? e.message : e, 160) || "handler failed"}` });
    try {
      const r = handler(parsed.arg, ctx);
      // Async handlers (e.g. /checkpoint snapshot) settle to the same shape;
      // sync handlers keep returning synchronously for existing callers.
      return r && typeof r.then === "function" ? r.then(settle, fail) : settle(r);
    } catch (e) { return fail(e); }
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

// First-10 trial: ONE server LiteLLM pool key, server-side only, budgeted.
// NOT fleet rotation/pooling to evade provider limits. ToS flag: trial use
// must comply with upstream providers' terms; pool key owner bears cost/abuse.
export const TRIAL = Object.freeze({ commands:10, maxInputChars:8000, maxEstTokensPerCommand:20000,
  maxEstTokensTotal:100000, minIntervalMs:5000, windowMs:7*24*3600e3, model:"pool",
  endpoint:"https://litellm.winkit.live/v1" });
export function createTrialLedger({ now=()=>Date.now(), limits=TRIAL }={}) {
  const users=new Map();
  return {
    status(userId){ const u=users.get(userId); const used=u?.used||0;
      return { userId, used, remaining:Math.max(0,limits.commands-used), estTokens:u?.estTokens||0,
        exhausted:used>=limits.commands, next:used>=limits.commands?"paste your keys — agent sets config, then your compute/keys":"server pool trial" }; },
    claim(userId, input=""){
      if(!userId) return {ok:false,error:"sign in required"};
      const text=String(input); if(text.length>limits.maxInputChars) return {ok:false,error:`command too long (max ${limits.maxInputChars} chars)`};
      const estTokens=Math.ceil(text.length/4)+4000;
      if(estTokens>limits.maxEstTokensPerCommand) return {ok:false,error:"command over trial token cap"};
      const t=now(); let u=users.get(userId);
      if(!u||t-u.firstAt>limits.windowMs){u={used:0,estTokens:0,firstAt:t,lastAt:-1e15};users.set(userId,u);}
      if(u.used>=limits.commands) return {ok:false,exhausted:true,remaining:0,error:"Trial done — paste your keys, agent sets config, then your compute/keys"};
      if(u.estTokens+estTokens>limits.maxEstTokensTotal) return {ok:false,exhausted:true,remaining:limits.commands-u.used,error:"Trial token budget exhausted — paste your keys"};
      if(t-u.lastAt<limits.minIntervalMs) return {ok:false,error:"Slow down — trial rate limit",retryAfterMs:limits.minIntervalMs-(t-u.lastAt)};
      u.used++; u.estTokens+=estTokens; u.lastAt=t;
      return {ok:true,used:u.used,remaining:limits.commands-u.used,estTokens,model:limits.model,
        container:`telemetry-${userId}-${u.used}`,line:`connecting: server pool trial ${u.used}/${limits.commands}`};
    } };
}
