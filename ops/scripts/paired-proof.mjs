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
const stripSlash = (u) => String(u || "").trim().replace(/\/+$/, "");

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

async function http(deps, url, { method = "GET", token, headers = {}, body, timeoutMs = 10_000 } = {}) {
  const started = deps.now();
  let res;
  try {
    res = await deps.fetchFn(url, {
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
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json, text, ms: deps.now() - started };
}
const brief = (r) => `HTTP ${r.status}${r.json?.error ? ` ${r.json.error}` : ""}`;

/**
 * deps: { fetchFn, execFn, sleepFn, now, env, readFile, exists } — injected in
 * tests so no daemon/Docker/network is needed to prove the verdict logic.
 */
export async function runPairedProof(opts = {}, depsIn = {}) {
  const deps = {
    fetchFn: depsIn.fetchFn || fetch,
    execFn: depsIn.execFn || defaultExec,
    sleepFn: depsIn.sleepFn || sleep,
    now: depsIn.now || Date.now,
    env: depsIn.env || process.env,
    readFile: depsIn.readFile,
    exists: depsIn.exists,
  };
  const daemonUrl = stripSlash(opts.url || opts["daemon-url"] || deps.env.WINKIT_URL || DEFAULT_DAEMON_URL);
  const ollamaUrl = stripSlash(opts["ollama-url"] || deps.env.WINKIT_OLLAMA_URL || DEFAULT_OLLAMA_URL);
  const companionUrl = stripSlash(opts["companion-url"] || COMPANION_URL);
  const origin = stripSlash(opts.origin || DEFAULT_ORIGIN);
  const companionCode = (typeof opts["companion-code"] === "string" && opts["companion-code"]) || deps.env.WINKIT_COMPANION_CODE || null;
  const noStart = flag(opts, "no-start");
  const dryRun = flag(opts, "dry-run");
  const keep = flag(opts, "keep");
  const waitMs = Math.max(1_000, Number(opts["wait-ms"]) || 90_000);
  const checks = [];
  const add = (id, required, verdict, detail, extra = {}) => { const c = { id, required, verdict, detail, ...extra }; checks.push(c); return c; };

  if (dryRun) {
    add("plan", true, VERDICT.UNCERTAIN, `dry-run plan only: detect daemon ${daemonUrl}, companion ${companionUrl}, Ollama ${ollamaUrl}, Claude/Docker binaries, then start+screen+action+delete one computer session. A plan proves nothing.`);
    return finish(opts, checks, { daemonUrl, dryRun: true });
  }

  // --- local binaries / Docker engine ---
  const nodeV = deps.execFn("node", ["--version"]);
  const gitV = deps.execFn("git", ["--version"]);
  const dockerInfo = deps.execFn("docker", ["info", "--format", "{{.NCPU}}|{{.MemTotal}}|{{.Name}}"]);
  if (dockerInfo.status !== 0) {
    add("docker", true, VERDICT.UNCERTAIN, "Docker engine unreachable — start Docker Desktop/Colima/OrbStack, then re-run. Local VM/container powering needs it.", { blocker: "docker-engine-down" });
  } else {
    const [cpus, mem, name] = dockerInfo.stdout.split("|");
    const gib = (Number(mem) || 0) / 1024 ** 3;
    add("docker", true, VERDICT.PASS, `Docker up (${name || "engine"}, ${cpus || "?"} CPU, ${gib.toFixed(1)} GiB)${gib && gib < 8 ? " — undersized for comfortable VM use (want >=8 GiB), continuing" : ""}; node ${nodeV.stdout || "?"}; ${gitV.stdout || "git ?"}`);
  }

  // --- daemon health + pairing auth ---
  let health = null;
  try {
    const r = await http(deps, `${daemonUrl}/health`);
    if (r.ok && r.json?.ok === true) {
      health = r.json;
      add("daemon", true, VERDICT.PASS, `daemon ${daemonUrl} ok, version ${r.json.version || "?"}, commit ${r.json.commit || "unknown"}, mode ${r.json.mode || "?"}, vmAttach=${String(r.json.vmAttach)}${r.json.runner && !r.json.vmAttach ? " — runner mode without VM attach: /vm/start will 403 (set WINKIT_RUNNER_VM_ATTACH=1 on a local daemon)" : ""}`, { evidence: { commit: r.json.commit || null, mode: r.json.mode || null, vmAttach: r.json.vmAttach ?? null } });
    } else {
      add("daemon", true, VERDICT.FAIL, `GET /health answered but not ok: ${brief(r)} — is ${daemonUrl} really a Winkit daemon?`, { blocker: "daemon-not-winkit" });
    }
  } catch (e) {
    add("daemon", true, VERDICT.UNCERTAIN, `daemon unreachable at ${daemonUrl} (${e.message}). Start it: make winkit-local-vm (host daemon :7777 + web :3000), then re-run.`, { blocker: "daemon-down" });
  }

  const tok = resolveToken(opts, deps.env, deps.readFile, deps.exists);
  let authed = false;
  let computerState = null;
  if (!health) {
    add("pairing-auth", true, VERDICT.SKIP, "blocked by daemon");
  } else if (!tok.token) {
    add("pairing-auth", true, VERDICT.UNCERTAIN, tok.error || "no daemon token found (--token/--token-file/WINKIT_TOKEN/~/.winkit/token). Pair first: open the web app and complete pairing, or run make winkit-local-vm for same-host auto-pair.", { blocker: "no-token" });
  } else {
    try {
      const r = await http(deps, `${daemonUrl}/computer/state`, { token: tok.token });
      if (r.ok) { authed = true; computerState = r.json; add("pairing-auth", true, VERDICT.PASS, `daemon token accepted (source ${tok.source}, value never printed); computer enabled=${String(r.json?.enabled)}, feasibility=${r.json?.feasibility?.verdict || "?"}`); }
      else if (r.status === 401) add("pairing-auth", true, VERDICT.FAIL, `daemon rejected the token from ${tok.source} (401) — re-pair; the stored token is stale or for another daemon.`, { blocker: "token-rejected" });
      else if (r.status === 404) {
        const s = await http(deps, `${daemonUrl}/state`, { token: tok.token });
        if (s.ok) { authed = true; add("pairing-auth", true, VERDICT.PASS, `daemon token accepted via /state (source ${tok.source}); computer routes NOT mounted on this daemon (VM/computer disabled or old build) — container start will be UNCERTAIN.`); }
        else add("pairing-auth", true, s.status === 401 ? VERDICT.FAIL : VERDICT.UNCERTAIN, `GET /state ${brief(s)} after /computer/state 404.`, { blocker: "auth-unproven" });
      } else add("pairing-auth", true, VERDICT.UNCERTAIN, `GET /computer/state ${brief(r)} — auth neither proven nor rejected.`, { blocker: "auth-unproven" });
    } catch (e) {
      add("pairing-auth", true, VERDICT.UNCERTAIN, `auth probe failed: ${e.message}`, { blocker: "auth-unproven" });
    }
  }

  // --- companion (separate pairing: Origin + Bearer code on :47832) ---
  try {
    const r = await http(deps, `${companionUrl}/health`, {
      method: "POST", body: {}, timeoutMs: 4_000,
      headers: { origin, ...(companionCode ? { authorization: `Bearer ${companionCode}` } : {}) },
    });
    if (r.ok && r.json?.paired === true) {
      add("companion", true, VERDICT.PASS, `companion paired at ${companionUrl} for origin ${origin} (identity ${String(r.json.identity || "").slice(0, 16)}…)`);
    } else if (r.status === 403 && !companionCode) {
      add("companion", true, VERDICT.UNCERTAIN, `companion is listening at ${companionUrl} but unpaired in this proof: re-run with WINKIT_COMPANION_CODE=<code printed in the companion terminal> (never paste it into chat). If it was started for a different origin, restart: node apps/winkit/public/winkit-companion.mjs ${origin}`, { blocker: "companion-code-needed" });
    } else if (r.status === 403) {
      add("companion", true, VERDICT.FAIL, `companion rejected the supplied code/origin (403). Check the code matches the running companion terminal and it was started for origin ${origin}.`, { blocker: "companion-rejected" });
    } else {
      add("companion", true, VERDICT.UNCERTAIN, `companion probe answered ${brief(r)} — paired state unproven.`, { blocker: "companion-unproven" });
    }
  } catch {
    add("companion", true, VERDICT.UNCERTAIN, `companion not reachable at ${companionUrl}. Start it and leave it open: node apps/winkit/public/winkit-companion.mjs ${origin}  (prints the pairing code; then re-run with WINKIT_COMPANION_CODE set).`, { blocker: "companion-down" });
  }

  // --- power: Ollama OR Claude (detect only, no model call, no spend) ---
  let ollamaOk = false;
  try {
    const r = await http(deps, `${ollamaUrl}/api/tags`, { timeoutMs: 4_000 });
    const models = Array.isArray(r.json?.models) ? r.json.models.map((m) => m?.name).filter(Boolean) : [];
    if (r.ok && models.length) { ollamaOk = true; add("ollama", false, VERDICT.PASS, `Ollama up at ${ollamaUrl} with ${models.length} model(s): ${models.slice(0, 3).join(", ")}`); }
    else if (r.ok) add("ollama", false, VERDICT.UNCERTAIN, `Ollama up at ${ollamaUrl} but no models downloaded — pull one (helper: node server/winkit/scripts/helper.mjs) or rely on Claude/free keys.`, { blocker: "ollama-no-models" });
    else add("ollama", false, VERDICT.UNCERTAIN, `Ollama probe ${brief(r)} at ${ollamaUrl}.`, { blocker: "ollama-down" });
  } catch {
    add("ollama", false, VERDICT.UNCERTAIN, `Ollama not responding at ${ollamaUrl} — start it (ollama serve) or rely on Claude/free keys.`, { blocker: "ollama-down" });
  }
  const claudeBin = deps.env.WINKIT_CLAUDE_BIN || "claude";
  const claudeV = deps.execFn(claudeBin, ["--version"]);
  const claudeOk = claudeV.status === 0 && !!claudeV.stdout;
  add("claude", false, claudeOk ? VERDICT.PASS : VERDICT.UNCERTAIN,
    claudeOk ? `Claude CLI present: ${claudeV.stdout.split("\n")[0]} (version probe only, no paid call made)`
      : `no Claude CLI on PATH (${claudeBin}) — install Claude Code or set WINKIT_CLAUDE_BIN, or rely on Ollama/free keys.`,
    claudeOk ? {} : { blocker: "claude-missing" });
  add("power", true, ollamaOk || claudeOk ? VERDICT.PASS : VERDICT.UNCERTAIN,
    ollamaOk || claudeOk ? `at least one local power source detected (${[ollamaOk && "Ollama", claudeOk && "Claude"].filter(Boolean).join(" + ")})`
      : "no local power source: Ollama has no usable model and no Claude CLI — a paired run would have nothing to think with. Fix one, then re-run.",
    ollamaOk || claudeOk ? {} : { blocker: "no-power" });

  // --- start container + screen + action ---
  if (noStart) {
    add("container-start", true, VERDICT.SKIP, "detect-only (--no-start): nothing was started, so live pairing is unproven");
    add("screen-stream", true, VERDICT.SKIP, "blocked by container-start");
    add("action-verify", true, VERDICT.SKIP, "blocked by container-start");
    return finish(opts, checks, { daemonUrl, detectOnly: true });
  }
  if (!authed) {
    add("container-start", true, VERDICT.SKIP, "blocked by pairing-auth");
    add("screen-stream", true, VERDICT.SKIP, "blocked by container-start");
    add("action-verify", true, VERDICT.SKIP, "blocked by container-start");
    return finish(opts, checks, { daemonUrl });
  }

  let sessionId = null;
  let session = null;
  try {
    const created = await http(deps, `${daemonUrl}/computer/sessions`, { method: "POST", token: tok.token, body: {}, timeoutMs: 30_000 });
    if (created.status === 404) {
      add("container-start", true, VERDICT.UNCERTAIN, "computer routes not mounted on this daemon (VM/computer disabled or pre-computer build). Redeploy/restart a current local daemon (make winkit-local-vm); do not claim VM proof from this daemon.", { blocker: "computer-not-mounted" });
    } else if ([409, 429, 503, 507].includes(created.status)) {
      add("container-start", true, VERDICT.UNCERTAIN, `computer unavailable here: ${brief(created)}${created.json?.error ? ` (${created.json.error})` : ""} — capacity/Docker/image blocker, not a pass. Check Docker engine + computer image, then re-run.`, { blocker: "computer-unavailable" });
    } else if (!created.ok) {
      add("container-start", true, VERDICT.FAIL, `POST /computer/sessions failed: ${brief(created)}`, { blocker: "container-start-failed" });
    } else {
      session = created.json?.session || null;
      sessionId = session?.id || created.json?.sessionId || null;
      if (!sessionId) add("container-start", true, VERDICT.FAIL, "computer create returned no session id", { blocker: "container-start-failed" });
    }
  } catch (e) {
    add("container-start", true, VERDICT.UNCERTAIN, `container start probe failed: ${e.message}`, { blocker: "container-start-unproven" });
  }

  if (sessionId) {
    const deadline = deps.now() + waitMs;
    let state = session?.state || "starting";
    while (!["running", "paused", "failed", "uncertain", "stopped"].includes(state) && deps.now() < deadline) {
      await deps.sleepFn(1_000);
      try {
        const got = await http(deps, `${daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}`, { token: tok.token });
        if (got.ok) { session = got.json?.session || session; state = session?.state || state; }
      } catch { /* transient poll failure; deadline decides */ }
    }
    if (state === "running" || state === "paused") {
      add("container-start", true, VERDICT.PASS, `computer container session ${sessionId} reached state ${state}`, { evidence: { sessionId, state } });
    } else {
      add("container-start", true, state === "failed" ? VERDICT.FAIL : VERDICT.UNCERTAIN,
        `computer session ${sessionId} ended/stuck in state ${state} after up to ${Math.round(waitMs / 1000)}s — check Docker/image logs; not a pass.`,
        { blocker: "container-not-running", evidence: { sessionId, state } });
    }
  }

  const running = checks.find((c) => c.id === "container-start")?.verdict === VERDICT.PASS;
  if (!running || !sessionId) {
    add("screen-stream", true, VERDICT.SKIP, "blocked by container-start");
    add("action-verify", true, VERDICT.SKIP, "blocked by container-start");
  } else {
    // Screen: ticket viewer HTML + noVNC asset through the daemon proxy.
    // This proves the stream path; pixel screenshots are VM-internal only.
    try {
      const got = await http(deps, `${daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}`, { token: tok.token });
      const novncPath = got.json?.session?.screen?.novncPath || session?.screen?.novncPath || null;
      if (!novncPath) {
        add("screen-stream", true, VERDICT.UNCERTAIN, "session running but no screen ticket (screen.novncPath missing) — VM screen would be blank/absent in the UI. This is the exact failure to fix before claiming paired proof.", { blocker: "no-screen-ticket" });
      } else {
        const view = await http(deps, daemonUrl + novncPath, { timeoutMs: 10_000 });
        const assetPath = novncPath.replace(/\/view\?.*$/, "/core/rfb.js");
        const asset = await http(deps, daemonUrl + assetPath, { timeoutMs: 10_000 }).catch(() => null);
        const viewerOk = view.ok && /RFB|rfb\.js|wsUrl/.test(view.text);
        if (viewerOk && asset?.ok) {
          add("screen-stream", true, VERDICT.PASS, "screen stream path verified: ticket viewer HTML 200 with RFB bootstrap + noVNC core/rfb.js asset 200 through daemon proxy (stream path proven; pixel screenshot is VM-internal via computer-mcp observe, not an HTTP endpoint — eyeball the browser screen for pixels)");
        } else if (viewerOk) {
          add("screen-stream", true, VERDICT.UNCERTAIN, `ticket viewer HTML ok but noVNC asset probe ${asset ? brief(asset) : "unreachable"} — stream may still fail in-browser; not a pass.`, { blocker: "screen-asset-unproven" });
        } else {
          add("screen-stream", true, VERDICT.FAIL, `ticket viewer probe ${brief(view)} without RFB bootstrap — screen stream is broken.`, { blocker: "screen-broken" });
        }
      }
    } catch (e) {
      add("screen-stream", true, VERDICT.UNCERTAIN, `screen probe failed: ${e.message}`, { blocker: "screen-unproven" });
    }

    // Action: pause -> paused -> resume -> running on our throwaway session.
    try {
      const paused = await http(deps, `${daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}/pause`, { method: "POST", token: tok.token, body: {}, timeoutMs: 30_000 });
      const pausedState = paused.json?.session?.state;
      if (!paused.ok || pausedState !== "paused") {
        add("action-verify", true, paused.ok ? VERDICT.UNCERTAIN : VERDICT.FAIL, `pause action ${brief(paused)} state=${pausedState || "?"} (want paused) — control action unproven.`, { blocker: "action-unproven" });
      } else {
        const resumed = await http(deps, `${daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}/resume`, { method: "POST", token: tok.token, body: {}, timeoutMs: 30_000 });
        const resumedState = resumed.json?.session?.state;
        if (resumed.ok && resumedState === "running") {
          add("action-verify", true, VERDICT.PASS, "control action verified on throwaway session: pause -> paused -> resume -> running");
        } else {
          add("action-verify", true, resumed.ok ? VERDICT.UNCERTAIN : VERDICT.FAIL, `resume action ${brief(resumed)} state=${resumedState || "?"} (want running) after a proven pause.`, { blocker: "action-unproven" });
        }
      }
    } catch (e) {
      add("action-verify", true, VERDICT.UNCERTAIN, `action probe failed: ${e.message}`, { blocker: "action-unproven" });
    }

    if (!keep) {
      try {
        const del = await http(deps, `${daemonUrl}/computer/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE", token: tok.token, timeoutMs: 30_000 });
        add("cleanup", false, del.ok ? VERDICT.PASS : VERDICT.UNCERTAIN, del.ok ? `throwaway session ${sessionId} deleted` : `cleanup DELETE ${brief(del)} — session ${sessionId} may linger until sweep; delete it in the UI.`);
      } catch (e) {
        add("cleanup", false, VERDICT.UNCERTAIN, `cleanup failed (${e.message}) — session ${sessionId} may linger until sweep.`);
      }
    } else {
      add("cleanup", false, VERDICT.SKIP, `--keep: session ${sessionId} left running for eyeball/screenshot; delete it when done.`);
    }
  }
  return finish(opts, checks, { daemonUrl, sessionId, computerFeasibility: computerState?.feasibility?.verdict || null });
}

function finish(opts, checks, meta) {
  const verdict = aggregate(checks);
  const blockers = checks.filter((c) => c.blocker && c.verdict !== VERDICT.PASS).map((c) => ({ check: c.id, blocker: c.blocker, detail: c.detail }));
  return { verdict, exitCode: EXIT[verdict], checks, blockers, ...meta, at: new Date().toISOString() };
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
    console.log("Usage: node ops/scripts/paired-proof.mjs [--url http://127.0.0.1:7777] [--origin https://winkit.live]\n  [--companion-code CODE | WINKIT_COMPANION_CODE] [--token-file FILE] [--no-start] [--dry-run]\n  [--keep] [--wait-ms 90000] [--json] [--out FILE] [--print-mac-prompt]\nExit: 0 PASS, 1 FAIL, 2 UNCERTAIN. Detect-only/dry-run can never PASS.");
    process.exit(0);
  }
  if (flag(opts, "print-mac-prompt")) { console.log(MAC_OPERATOR_PROMPT); process.exit(0); }
  runPairedProof(opts).then((result) => {
    if (typeof opts.out === "string" && opts.out) fs.writeFileSync(opts.out, JSON.stringify(result, null, 2) + "\n");
    console.log(flag(opts, "json") ? JSON.stringify(result, null, 2) : formatReport(result));
    process.exit(result.exitCode);
  }).catch((e) => { console.error(`paired-proof crashed: ${e?.stack || e}`); process.exit(2); });
}
