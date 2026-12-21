#!/usr/bin/env node
// Winkit PAIRED VM/COMPANION proof — one command, honest verdict.
//
//   make paired-proof
//   node ops/scripts/paired-proof.mjs [--json] [--out FILE]
//   node ops/scripts/paired-proof.mjs --no-start        # detect only (UNCERTAIN cap)
//   node ops/scripts/paired-proof.mjs --print-mac-prompt
//
// Detects daemon / companion / Ollama / Claude / Docker, starts ONE throwaway
// computer container session, verifies the screen stream (ticket viewer +
// noVNC asset through the daemon proxy) and a real control action
// (pause -> paused -> resume -> running), then deletes the session.
// A missing signal is never a PASS: exit 0 PASS, 1 FAIL, 2 UNCERTAIN.
//
// Honest limits (see docs/PAIRED-VM-PROOF.md): the daemon exposes no pixel
// screenshot HTTP endpoint (screenshots live inside the VM via computer-mcp
// `observe`), so "screen" here proves the live stream path, not pixels.
// The companion guest (127.0.0.1:47832) is a separate pairing from the
// daemon token; both are checked and reported separately. Containers are
// hardened GUI containers, never claimed as microVMs. No deploy, no spend:
// Claude is only `--version`-probed, Ollama only `/api/tags`-probed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const VERDICT = Object.freeze({ PASS: "PASS", FAIL: "FAIL", UNCERTAIN: "UNCERTAIN", SKIP: "SKIP" });
const EXIT = Object.freeze({ PASS: 0, FAIL: 1, UNCERTAIN: 2 });
export const COMPANION_URL = "http://127.0.0.1:47832";
export const DEFAULT_DAEMON_URL = "http://127.0.0.1:7777";
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const DEFAULT_ORIGIN = "https://winkit.live";

export const MAC_OPERATOR_PROMPT = `You are the Mac operator for Winkit paired VM/companion proof. Repo: ~/Desktop/Winkit (verify HEAD is current origin/main first: git fetch origin && git log --oneline -1 origin/main; do not deploy, do not touch the VPS or NPM sslip 55.conf, do not post or spend).
1. Start Docker (Docker Desktop/Colima/OrbStack) and confirm: docker info
2. Start the local stack in a terminal you leave open: make winkit-local-vm   (daemon :7777 + web :3000, auto-pair on)
3. In a second terminal start the companion and leave it open: node apps/winkit/public/winkit-companion.mjs https://winkit.live   (it prints a pairing code — do not paste that code into chat)
4. In a third terminal run the one-command proof, passing the companion code only via env: WINKIT_COMPANION_CODE=<code-from-step-3> make paired-proof ARGS="--out /tmp/paired-proof.json"
5. Open http://127.0.0.1:3000, confirm the VM/computer screen is visible beside the agent activity, and screenshot that window yourself.
Report back exactly: proof verdict + exit code, every check line (PASS/FAIL/UNCERTAIN/SKIP), daemon commit from /health, whether the screen was visible in the browser, and your screenshot. If any check is UNCERTAIN/FAIL, paste its blocker line verbatim — do not retry with different flags, do not deploy, and do not claim PASS from a detect-only (--no-start/--dry-run) run.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { opts._.push(arg); continue; }
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq >= 0) { opts[body.slice(0, eq)] = body.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) { opts[body] = true; continue; }
    opts[body] = next; i++;
  }
  return opts;
}
const flag = (opts, name) => opts[name] === true || opts[name] === "true";

// Probe targets are literal, never free-form URLs: paired-local proof means
// loopback daemon/companion/Ollama (numeric port override only), or the one
// remote daemon https://api.winkit.live via --target api. Nothing
// user-supplied reaches fetch as a URL (SSRF guard by construction).
export function resolveTargets(opts = {}, env = process.env) {
  const port = (raw, fallback) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
  };
  return {
    daemonUrl: opts.target === "api" ? "https://api.winkit.live" : `http://127.0.0.1:${port(opts["daemon-port"] || env.WINKIT_DAEMON_PORT, 7777)}`,
    ollamaUrl: `http://127.0.0.1:${port(opts["ollama-port"] || env.WINKIT_OLLAMA_PORT, 11434)}`,
    companionUrl: COMPANION_URL,
    origin: opts.origin === "http://127.0.0.1:3000" ? "http://127.0.0.1:3000" : DEFAULT_ORIGIN,
  };
}

export function aggregate(checks) {
  const required = checks.filter((c) => c.required);
  if (required.some((c) => c.verdict === VERDICT.FAIL)) return VERDICT.FAIL;
  if (required.some((c) => c.verdict !== VERDICT.PASS)) return VERDICT.UNCERTAIN;
  return VERDICT.PASS;
}

function defaultExec(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15_000 });
  return { status: r.status, stdout: String(r.stdout || "").trim(), stderr: String(r.stderr || "").trim(), error: r.error?.code || null };
}

export function resolveToken(opts, env = process.env, readFile = (f) => fs.readFileSync(f, "utf8"), exists = fs.existsSync) {
  if (typeof opts.token === "string" && opts.token) return { token: opts.token, source: "--token" };
  if (typeof opts["token-file"] === "string" && opts["token-file"]) {
    if (!exists(opts["token-file"])) return { token: null, source: null, error: `token file not found: ${opts["token-file"]}` };
    return { token: readFile(opts["token-file"]).trim(), source: opts["token-file"] };
  }
  if (env.WINKIT_TOKEN) return { token: env.WINKIT_TOKEN.trim(), source: "WINKIT_TOKEN" };
  const file = path.join(env.WINKIT_HOME || path.join(os.homedir(), ".winkit"), "token");
  if (exists(file)) return { token: readFile(file).trim(), source: file };
  return { token: null, source: null };
}

// Last-line SSRF guard at the fetch sink: only loopback or the one remote
// Winkit daemon may ever be probed, whatever a caller/daemon supplied.
function assertProbeUrl(url) {
  const u = new URL(url);
  const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname);
  const winkitRemote = u.protocol === "https:" && u.hostname === "api.winkit.live";
  if ((!loopback && !winkitRemote) || u.username || u.password) {
    throw new Error(`refusing to probe non-allowlisted URL host: ${u.hostname}`);
  }
  return u.href;
}

async function http(ctx, url, { method = "GET", token, headers = {}, body, timeoutMs = 10_000 } = {}) {
  const safeUrl = assertProbeUrl(url);
  const started = ctx.deps.now();
  let res;
  try {
    res = await ctx.deps.fetchFn(safeUrl, { // NOSONAR S8476: safeUrl passed assertProbeUrl host allowlist (loopback/api.winkit.live) above; targets are literal, daemon paths shape-validated
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      redirect: "manual",
    });
  } catch (e) {
    const err = new Error(`unreachable: ${e?.cause?.code || e?.message || e}`);
    err.code = "UNREACHABLE";
    throw err;
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON (viewer HTML) */ }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json, text, ms: ctx.deps.now() - started };
}
function brief(r) {
  const err = r.json?.error ? " " + r.json.error : "";
  return "HTTP " + r.status + err;
}
const skipBlocked = (ctx, id, by) => ctx.add(id, true, VERDICT.SKIP, `blocked by ${by}`);

function checkDocker(ctx) {
  const { execFn } = ctx.deps;
  const info = execFn("docker", ["info", "--format", "{{.NCPU}}|{{.MemTotal}}|{{.Name}}"]);
  if (info.status !== 0) {
    ctx.add("docker", true, VERDICT.UNCERTAIN, "Docker engine unreachable — start Docker Desktop/Colima/OrbStack, then re-run. Local VM/container powering needs it.", { blocker: "docker-engine-down" });
    return;
  }
  const [cpus, mem, name] = info.stdout.split("|");
  const gib = (Number(mem) || 0) / 1024 ** 3;
  const warn = gib && gib < 8 ? " — undersized for comfortable VM use (want >=8 GiB), continuing" : "";
  const nodeV = execFn("node", ["--version"]).stdout || "?";
  const gitV = execFn("git", ["--version"]).stdout || "git ?";
  ctx.add("docker", true, VERDICT.PASS, `Docker up (${name || "engine"}, ${cpus || "?"} CPU, ${gib.toFixed(1)} GiB)${warn}; node ${nodeV}; ${gitV}`);
}

async function checkDaemon(ctx) {
  try {
    const r = await http(ctx, `${ctx.daemonUrl}/health`);
    if (!r.ok || r.json?.ok !== true) {
      ctx.add("daemon", true, VERDICT.FAIL, `GET /health answered but not ok: ${brief(r)} — is ${ctx.daemonUrl} really a Winkit daemon?`, { blocker: "daemon-not-winkit" });
      return null;
    }
    const j = r.json;
    const runnerWarn = j.runner && !j.vmAttach ? " — runner mode without VM attach: /vm/start will 403 (set WINKIT_RUNNER_VM_ATTACH=1 on a local daemon)" : "";
    ctx.add("daemon", true, VERDICT.PASS,
      `daemon ${ctx.daemonUrl} ok, version ${j.version || "?"}, commit ${j.commit || "unknown"}, mode ${j.mode || "?"}, vmAttach=${String(j.vmAttach)}${runnerWarn}`,
      { evidence: { commit: j.commit || null, mode: j.mode || null, vmAttach: j.vmAttach ?? null } });
    return j;
  } catch (e) {
    ctx.add("daemon", true, VERDICT.UNCERTAIN, `daemon unreachable at ${ctx.daemonUrl} (${e.message}). Start it: make winkit-local-vm (host daemon :7777 + web :3000), then re-run.`, { blocker: "daemon-down" });
    return null;
  }
}

async function checkAuth(ctx, health) {
  if (!health) { skipBlocked(ctx, "pairing-auth", "daemon"); return false; }
  if (!ctx.tok.token) {
    ctx.add("pairing-auth", true, VERDICT.UNCERTAIN, ctx.tok.error || "no daemon token found (--token/--token-file/WINKIT_TOKEN/~/.winkit/token). Pair first: open the web app and complete pairing, or run make winkit-local-vm for same-host auto-pair.", { blocker: "no-token" });
    return false;
  }
  try {
    const r = await http(ctx, `${ctx.daemonUrl}/computer/state`, { token: ctx.tok.token });
    if (r.ok) {
      ctx.computerState = r.json;
      ctx.add("pairing-auth", true, VERDICT.PASS, `daemon token accepted (source ${ctx.tok.source}, value never printed); computer enabled=${String(r.json?.enabled)}, feasibility=${r.json?.feasibility?.verdict || "?"}`);
      return true;
    }
    if (r.status === 401) {
      ctx.add("pairing-auth", true, VERDICT.FAIL, `daemon rejected the token from ${ctx.tok.source} (401) — re-pair; the stored token is stale or for another daemon.`, { blocker: "token-rejected" });
      return false;
    }
    if (r.status === 404) return checkAuthStateFallback(ctx);
    ctx.add("pairing-auth", true, VERDICT.UNCERTAIN, `GET /computer/state ${brief(r)} — auth neither proven nor rejected.`, { blocker: "auth-unproven" });
    return false;
  } catch (e) {
    ctx.add("pairing-auth", true, VERDICT.UNCERTAIN, `auth probe failed: ${e.message}`, { blocker: "auth-unproven" });
    return false;
  }
}

async function checkAuthStateFallback(ctx) {
  const s = await http(ctx, `${ctx.daemonUrl}/state`, { token: ctx.tok.token });
  if (s.ok) {
    ctx.add("pairing-auth", true, VERDICT.PASS, `daemon token accepted via /state (source ${ctx.tok.source}); computer routes NOT mounted on this daemon (VM/computer disabled or old build) — container start will be UNCERTAIN.`);
    return true;
  }
  ctx.add("pairing-auth", true, s.status === 401 ? VERDICT.FAIL : VERDICT.UNCERTAIN, `GET /state ${brief(s)} after /computer/state 404.`, { blocker: "auth-unproven" });
  return false;
}

async function checkCompanion(ctx) {
  const startHint = `node apps/winkit/public/winkit-companion.mjs ${ctx.origin}`;
  try {
    const headers = { origin: ctx.origin };
    if (ctx.companionCode) headers.authorization = `Bearer ${ctx.companionCode}`;
    const r = await http(ctx, `${ctx.companionUrl}/health`, { method: "POST", body: {}, timeoutMs: 4_000, headers });
    if (r.ok && r.json?.paired === true) {
      ctx.add("companion", true, VERDICT.PASS, `companion paired at ${ctx.companionUrl} for origin ${ctx.origin} (identity ${String(r.json.identity || "").slice(0, 16)}…)`);
    } else if (r.status === 403 && !ctx.companionCode) {
      ctx.add("companion", true, VERDICT.UNCERTAIN, `companion is listening at ${ctx.companionUrl} but unpaired in this proof: re-run with WINKIT_COMPANION_CODE=<code printed in the companion terminal> (never paste it into chat). If it was started for a different origin, restart: ${startHint}`, { blocker: "companion-code-needed" });
    } else if (r.status === 403) {
      ctx.add("companion", true, VERDICT.FAIL, `companion rejected the supplied code/origin (403). Check the code matches the running companion terminal and it was started for origin ${ctx.origin}.`, { blocker: "companion-rejected" });
    } else {
      ctx.add("companion", true, VERDICT.UNCERTAIN, `companion probe answered ${brief(r)} — paired state unproven.`, { blocker: "companion-unproven" });
    }
  } catch {
    ctx.add("companion", true, VERDICT.UNCERTAIN, `companion not reachable at ${ctx.companionUrl}. Start it and leave it open: ${startHint}  (prints the pairing code; then re-run with WINKIT_COMPANION_CODE set).`, { blocker: "companion-down" });
  }
}

async function checkOllama(ctx) {
  try {
    const r = await http(ctx, `${ctx.ollamaUrl}/api/tags`, { timeoutMs: 4_000 });
    const models = Array.isArray(r.json?.models) ? r.json.models.map((m) => m?.name).filter(Boolean) : [];
    if (r.ok && models.length) {
      ctx.add("ollama", false, VERDICT.PASS, `Ollama up at ${ctx.ollamaUrl} with ${models.length} model(s): ${models.slice(0, 3).join(", ")}`);
      return true;
    }
    if (r.ok) ctx.add("ollama", false, VERDICT.UNCERTAIN, `Ollama up at ${ctx.ollamaUrl} but no models downloaded — pull one (helper: node server/winkit/scripts/helper.mjs) or rely on Claude/free keys.`, { blocker: "ollama-no-models" });
    else ctx.add("ollama", false, VERDICT.UNCERTAIN, `Ollama probe ${brief(r)} at ${ctx.ollamaUrl}.`, { blocker: "ollama-down" });
  } catch {
    ctx.add("ollama", false, VERDICT.UNCERTAIN, `Ollama not responding at ${ctx.ollamaUrl} — start it (ollama serve) or rely on Claude/free keys.`, { blocker: "ollama-down" });
  }
  return false;
}

function checkClaude(ctx) {
  const bin = ctx.deps.env.WINKIT_CLAUDE_BIN || "claude";
  const v = ctx.deps.execFn(bin, ["--version"]);
  const ok = v.status === 0 && !!v.stdout;
  if (ok) ctx.add("claude", false, VERDICT.PASS, `Claude CLI present: ${v.stdout.split("\n")[0]} (version probe only, no paid call made)`);
  else ctx.add("claude", false, VERDICT.UNCERTAIN, `no Claude CLI on PATH (${bin}) — install Claude Code or set WINKIT_CLAUDE_BIN, or rely on Ollama/free keys.`, { blocker: "claude-missing" });
  return ok;
}

async function checkPower(ctx) {
  const ollamaOk = await checkOllama(ctx);
  const claudeOk = checkClaude(ctx);
  if (ollamaOk || claudeOk) {
    const sources = [ollamaOk && "Ollama", claudeOk && "Claude"].filter(Boolean).join(" + ");
    ctx.add("power", true, VERDICT.PASS, `at least one local power source detected (${sources})`);
  } else {
    ctx.add("power", true, VERDICT.UNCERTAIN, "no local power source: Ollama has no usable model and no Claude CLI — a paired run would have nothing to think with. Fix one, then re-run.", { blocker: "no-power" });
  }
}

async function createSession(ctx) {
  try {
    const created = await http(ctx, `${ctx.daemonUrl}/computer/sessions`, { method: "POST", token: ctx.tok.token, body: {}, timeoutMs: 30_000 });
    if (created.status === 404) {
      ctx.add("container-start", true, VERDICT.UNCERTAIN, "computer routes not mounted on this daemon (VM/computer disabled or pre-computer build). Redeploy/restart a current local daemon (make winkit-local-vm); do not claim VM proof from this daemon.", { blocker: "computer-not-mounted" });
      return null;
    }
    if ([409, 429, 503, 507].includes(created.status)) {
      const err = created.json?.error ? " (" + created.json.error + ")" : "";
      ctx.add("container-start", true, VERDICT.UNCERTAIN, `computer unavailable here: ${brief(created)}${err} — capacity/Docker/image blocker, not a pass. Check Docker engine + computer image, then re-run.`, { blocker: "computer-unavailable" });
      return null;
    }
    if (!created.ok) {
      ctx.add("container-start", true, VERDICT.FAIL, `POST /computer/sessions failed: ${brief(created)}`, { blocker: "container-start-failed" });
      return null;
    }
    const session = created.json?.session || null;
    const sessionId = session?.id || created.json?.sessionId || null;
    if (!sessionId) {
      ctx.add("container-start", true, VERDICT.FAIL, "computer create returned no session id", { blocker: "container-start-failed" });
      return null;
    }
    return { sessionId, session };
  } catch (e) {
    ctx.add("container-start", true, VERDICT.UNCERTAIN, `container start probe failed: ${e.message}`, { blocker: "container-start-unproven" });
    return null;
  }
}

async function waitRunning(ctx, created) {
  const { sessionId } = created;
  let session = created.session;
  let state = session?.state || "starting";
  const deadline = ctx.deps.now() + ctx.waitMs;
  const settled = new Set(["running", "paused", "failed", "uncertain", "stopped"]);
  while (!settled.has(state) && ctx.deps.now() < deadline) {
    await ctx.deps.sleepFn(1_000);
    try {
      const got = await http(ctx, `${ctx.daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}`, { token: ctx.tok.token });
      if (got.ok) { session = got.json?.session || session; state = session?.state || state; }
    } catch { /* transient poll failure; deadline decides */ }
  }
  if (state === "running" || state === "paused") {
    ctx.add("container-start", true, VERDICT.PASS, `computer container session ${sessionId} reached state ${state}`, { evidence: { sessionId, state } });
    return { sessionId, session, running: true };
  }
  ctx.add("container-start", true, state === "failed" ? VERDICT.FAIL : VERDICT.UNCERTAIN,
    `computer session ${sessionId} ended/stuck in state ${state} after up to ${Math.round(ctx.waitMs / 1000)}s — check Docker/image logs; not a pass.`,
    { blocker: "container-not-running", evidence: { sessionId, state } });
  return { sessionId, session, running: false };
}

async function checkScreen(ctx, live) {
  try {
    const got = await http(ctx, `${ctx.daemonUrl}/computer/sessions/${encodeURIComponent(live.sessionId)}`, { token: ctx.tok.token });
    const rawPath = got.json?.session?.screen?.novncPath || live.session?.screen?.novncPath || null;
    // Daemon-supplied path: accept only the exact screen-view shape for
    // this session; anything else is untrusted and never fetched.
    const expectedPrefix = `/computer/sessions/${live.sessionId}/screen/view?ticket=`;
    const novncPath = typeof rawPath === "string" && rawPath.startsWith(expectedPrefix)
      && /^[\w-]+$/.test(rawPath.slice(expectedPrefix.length)) ? rawPath : null;
    if (!novncPath) {
      ctx.add("screen-stream", true, VERDICT.UNCERTAIN, "session running but no screen ticket (screen.novncPath missing) — VM screen would be blank/absent in the UI. This is the exact failure to fix before claiming paired proof.", { blocker: "no-screen-ticket" });
      return;
    }
    const view = await http(ctx, ctx.daemonUrl + novncPath, { timeoutMs: 10_000 });
    const assetPath = novncPath.replace(/\/view\?.*$/, "/core/rfb.js");
    const asset = await http(ctx, ctx.daemonUrl + assetPath, { timeoutMs: 10_000 }).catch(() => null);
    const viewerOk = view.ok && /RFB|rfb\.js|wsUrl/.test(view.text);
    if (viewerOk && asset?.ok) {
      ctx.add("screen-stream", true, VERDICT.PASS, "screen stream path verified: ticket viewer HTML 200 with RFB bootstrap + noVNC core/rfb.js asset 200 through daemon proxy (stream path proven; pixel screenshot is VM-internal via computer-mcp observe, not an HTTP endpoint — eyeball the browser screen for pixels)");
    } else if (viewerOk) {
      const assetBrief = asset ? brief(asset) : "unreachable";
      ctx.add("screen-stream", true, VERDICT.UNCERTAIN, `ticket viewer HTML ok but noVNC asset probe ${assetBrief} — stream may still fail in-browser; not a pass.`, { blocker: "screen-asset-unproven" });
    } else {
      ctx.add("screen-stream", true, VERDICT.FAIL, `ticket viewer probe ${brief(view)} without RFB bootstrap — screen stream is broken.`, { blocker: "screen-broken" });
    }
  } catch (e) {
    ctx.add("screen-stream", true, VERDICT.UNCERTAIN, `screen probe failed: ${e.message}`, { blocker: "screen-unproven" });
  }
}

async function sessionAction(ctx, sessionId, action) {
  return http(ctx, `${ctx.daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}/${action}`,
    { method: "POST", token: ctx.tok.token, body: {}, timeoutMs: 30_000 });
}

async function checkAction(ctx, live) {
  try {
    const paused = await sessionAction(ctx, live.sessionId, "pause");
    const pausedState = paused.json?.session?.state;
    if (!paused.ok || pausedState !== "paused") {
      ctx.add("action-verify", true, paused.ok ? VERDICT.UNCERTAIN : VERDICT.FAIL,
        `pause action ${brief(paused)} state=${pausedState || "?"} (want paused) — control action unproven.`, { blocker: "action-unproven" });
      return;
    }
    const resumed = await sessionAction(ctx, live.sessionId, "resume");
    const resumedState = resumed.json?.session?.state;
    if (resumed.ok && resumedState === "running") {
      ctx.add("action-verify", true, VERDICT.PASS, "control action verified on throwaway session: pause -> paused -> resume -> running");
    } else {
      ctx.add("action-verify", true, resumed.ok ? VERDICT.UNCERTAIN : VERDICT.FAIL,
        `resume action ${brief(resumed)} state=${resumedState || "?"} (want running) after a proven pause.`, { blocker: "action-unproven" });
    }
  } catch (e) {
    ctx.add("action-verify", true, VERDICT.UNCERTAIN, `action probe failed: ${e.message}`, { blocker: "action-unproven" });
  }
}

async function cleanup(ctx, live) {
  if (ctx.keep) {
    ctx.add("cleanup", false, VERDICT.SKIP, `--keep: session ${live.sessionId} left running for eyeball/screenshot; delete it when done.`);
    return;
  }
  try {
    const del = await http(ctx, `${ctx.daemonUrl}/computer/sessions/${encodeURIComponent(live.sessionId)}`,
      { method: "DELETE", token: ctx.tok.token, timeoutMs: 30_000 });
    if (del.ok) ctx.add("cleanup", false, VERDICT.PASS, `throwaway session ${live.sessionId} deleted`);
    else ctx.add("cleanup", false, VERDICT.UNCERTAIN, `cleanup DELETE ${brief(del)} — session ${live.sessionId} may linger until sweep; delete it in the UI.`);
  } catch (e) {
    ctx.add("cleanup", false, VERDICT.UNCERTAIN, `cleanup failed (${e.message}) — session ${live.sessionId} may linger until sweep.`);
  }
}

async function checkContainer(ctx, authed) {
  if (ctx.noStart) {
    ctx.add("container-start", true, VERDICT.SKIP, "detect-only (--no-start): nothing was started, so live pairing is unproven");
    skipBlocked(ctx, "screen-stream", "container-start");
    skipBlocked(ctx, "action-verify", "container-start");
    return null;
  }
  if (!authed) {
    skipBlocked(ctx, "container-start", "pairing-auth");
    skipBlocked(ctx, "screen-stream", "container-start");
    skipBlocked(ctx, "action-verify", "container-start");
    return null;
  }
  const created = await createSession(ctx);
  if (!created) {
    skipBlocked(ctx, "screen-stream", "container-start");
    skipBlocked(ctx, "action-verify", "container-start");
    return null;
  }
  const live = await waitRunning(ctx, created);
  if (!live.running) {
    skipBlocked(ctx, "screen-stream", "container-start");
    skipBlocked(ctx, "action-verify", "container-start");
    return live;
  }
  await checkScreen(ctx, live);
  await checkAction(ctx, live);
  await cleanup(ctx, live);
  return live;
}

function makeContext(opts, depsIn) {
  const deps = {
    fetchFn: depsIn.fetchFn || fetch,
    execFn: depsIn.execFn || defaultExec,
    sleepFn: depsIn.sleepFn || sleep,
    now: depsIn.now || Date.now,
    env: depsIn.env || process.env,
    readFile: depsIn.readFile,
    exists: depsIn.exists,
  };
  const checks = [];
  return {
    deps,
    checks,
    add: (id, required, verdict, detail, extra = {}) => { const c = { id, required, verdict, detail, ...extra }; checks.push(c); return c; },
    ...resolveTargets(opts, deps.env),
    companionCode: (typeof opts["companion-code"] === "string" && opts["companion-code"]) || deps.env.WINKIT_COMPANION_CODE || null,
    tok: resolveToken(opts, deps.env, deps.readFile, deps.exists),
    noStart: flag(opts, "no-start"),
    keep: flag(opts, "keep"),
    waitMs: Math.max(1_000, Number(opts["wait-ms"]) || 90_000),
    computerState: null,
  };
}

function finish(ctx, meta) {
  const verdict = aggregate(ctx.checks);
  const blockers = ctx.checks
    .filter((c) => c.blocker && c.verdict !== VERDICT.PASS)
    .map((c) => ({ check: c.id, blocker: c.blocker, detail: c.detail }));
  return { verdict, exitCode: EXIT[verdict], checks: ctx.checks, blockers, daemonUrl: ctx.daemonUrl, ...meta, at: new Date().toISOString() };
}

/**
 * deps: { fetchFn, execFn, sleepFn, now, env, readFile, exists } — injected in
 * tests so no daemon/Docker/network is needed to prove the verdict logic.
 */
export async function runPairedProof(opts = {}, depsIn = {}) {
  const ctx = makeContext(opts, depsIn);
  if (flag(opts, "dry-run")) {
    ctx.add("plan", true, VERDICT.UNCERTAIN, `dry-run plan only: detect daemon ${ctx.daemonUrl}, companion ${ctx.companionUrl}, Ollama ${ctx.ollamaUrl}, Claude/Docker binaries, then start+screen+action+delete one computer session. A plan proves nothing.`);
    return finish(ctx, { dryRun: true });
  }
  checkDocker(ctx);
  const health = await checkDaemon(ctx);
  const authed = await checkAuth(ctx, health);
  await checkCompanion(ctx);
  await checkPower(ctx);
  const live = await checkContainer(ctx, authed);
  return finish(ctx, {
    detectOnly: ctx.noStart || undefined,
    sessionId: live?.sessionId || null,
    computerFeasibility: ctx.computerState?.feasibility?.verdict || null,
  });
}

export function formatReport(result) {
  const lines = [`Paired VM/companion proof: ${result.verdict} (exit ${result.exitCode})  daemon=${result.daemonUrl}`];
  for (const c of result.checks) lines.push(`  [${c.verdict}] ${c.id}${c.required ? "" : " (info)"} — ${c.detail}`);
  if (result.verdict !== VERDICT.PASS) {
    lines.push("Blockers (fix in order, then re-run the same command):");
    for (const b of result.blockers) lines.push(`  - ${b.check}: ${b.blocker}`);
    if (!result.blockers.length) lines.push("  - (see SKIP/UNCERTAIN lines above)");
    lines.push("Mac operator prompt: node ops/scripts/paired-proof.mjs --print-mac-prompt");
  }
  return lines.join("\n");
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
})();

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (flag(opts, "help") || flag(opts, "h")) {
    console.log("Usage: node ops/scripts/paired-proof.mjs [--target local|api] [--daemon-port 7777] [--origin https://winkit.live|http://127.0.0.1:3000]\n  [--companion-code CODE | WINKIT_COMPANION_CODE] [--token-file FILE] [--no-start] [--dry-run]\n  [--keep] [--wait-ms 90000] [--json] [--out FILE] [--print-mac-prompt]\nExit: 0 PASS, 1 FAIL, 2 UNCERTAIN. Detect-only/dry-run can never PASS.");
    process.exit(0);
  }
  if (flag(opts, "print-mac-prompt")) { console.log(MAC_OPERATOR_PROMPT); process.exit(0); }
  try {
    const result = await runPairedProof(opts);
    if (typeof opts.out === "string" && opts.out) fs.writeFileSync(opts.out, JSON.stringify(result, null, 2) + "\n");
    console.log(flag(opts, "json") ? JSON.stringify(result, null, 2) : formatReport(result));
    process.exit(result.exitCode);
  } catch (e) {
    console.error(`paired-proof crashed: ${e?.stack || e}`);
    process.exit(2);
  }
}
