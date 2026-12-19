#!/usr/bin/env node
// Winkit live-check: is my Winkit actually operational, end to end?
//
//   npm run check:live                      # public Pages app + runner + Ollama + BYO keys
//   npm run check:live -- --json            # machine-readable, for scripting/CI
//   npm run check:live -- --daemon-url http://127.0.0.1:7777
//
// Zero dependencies, read-only (GET only, every fetch timed out), and it never
// prints a secret: BYO keys are reported by env-var NAME only, and any detail
// string is scrubbed against present key values before it is shown.
//
// This complements scripts/doctor.mjs (local install health: prefix, ports,
// disk, vault). Live-check answers the stranger/first-task question instead:
// can I open the app, is the runner answering, and do I have a model path
// (local Ollama or my own key)? See docs/notes/18-live-check.md.

import { fileURLToPath } from "node:url";

export const DEFAULT_PAGES_URL = "https://yaegerbomb42.github.io/apps/winkit/";
export const DEFAULT_RUNNER_URL = "https://147-224-158-118.sslip.io/winkit/health";
export const DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434";
export const DEFAULT_TIMEOUT_MS = 5000;

/** Env vars whose mere presence means "bring your own key" is set up. Names only, never values. */
export const BYO_KEY_ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
];

export const CHECK_IDS = ["pages", "version", "runner", "daemon", "ollama", "byo-keys", "model-path"];

/* ───────────────────────── args ───────────────────────── */

export function parseArgs(argv = [], env = process.env) {
  const out = {
    pagesUrl: env.WINKIT_PAGES_URL || DEFAULT_PAGES_URL,
    runnerUrl: env.WINKIT_RUNNER_URL || DEFAULT_RUNNER_URL,
    daemonUrl: env.WINKIT_DAEMON_URL || null,
    ollamaHost: env.OLLAMA_HOST || DEFAULT_OLLAMA_HOST,
    timeoutMs: Number(env.WINKIT_LIVECHECK_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
    json: false,
    strict: false,
    skip: new Set(),
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--pages-url") out.pagesUrl = val();
    else if (a === "--runner-url") out.runnerUrl = val();
    else if (a === "--daemon-url") out.daemonUrl = val();
    else if (a === "--ollama-host") out.ollamaHost = val();
    else if (a === "--timeout-ms") out.timeoutMs = Number(val());
    else if (a === "--skip") for (const id of val().split(",")) out.skip.add(id.trim());
    else if (a === "--json") out.json = true;
    else if (a === "--strict") out.strict = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown option ${a} (try --help)`);
  }
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs <= 0) throw new Error("--timeout-ms must be a positive number");
  for (const id of out.skip) {
    if (!CHECK_IDS.includes(id)) throw new Error(`--skip: unknown check "${id}" (known: ${CHECK_IDS.join(", ")})`);
  }
  return out;
}

export const HELP = `winkit live-check — verify your Winkit is operational (read-only, no secrets printed)

Usage: npm run check:live -- [options]

  --pages-url URL     web app to probe        (env WINKIT_PAGES_URL, default ${DEFAULT_PAGES_URL})
  --runner-url URL    runner base or /health  (env WINKIT_RUNNER_URL, default ${DEFAULT_RUNNER_URL})
  --daemon-url URL    local daemon base       (env WINKIT_DAEMON_URL; unset = skipped)
  --ollama-host HOST  Ollama host             (env OLLAMA_HOST, default ${DEFAULT_OLLAMA_HOST})
  --timeout-ms N      per-probe timeout       (default ${DEFAULT_TIMEOUT_MS})
  --skip a,b          skip checks (${CHECK_IDS.join(", ")})
  --strict            exit non-zero on WARN too, not just FAIL
  --json              machine-readable output
  -h, --help          this help

Exit code: 0 when nothing FAILs (and, with --strict, nothing WARNs).`;

/* ───────────────────────── pure helpers ───────────────────────── */

/** Join a base URL and a path segment without doubling or dropping slashes. */
export function joinUrl(base, segment) {
  const b = String(base).replace(/\/+$/, "");
  const s = String(segment).replace(/^\/+/, "");
  return `${b}/${s}`;
}

/** Health endpoint for a runner/daemon base URL (or an already-complete /health URL). */
export function healthUrlFor(base) {
  const trimmed = String(base).replace(/\/+$/, "");
  return trimmed.endsWith("/health") ? trimmed : `${trimmed}/health`;
}

/**
 * Normalize an Ollama host the way Ollama itself writes it: OLLAMA_HOST is
 * often scheme-less ("127.0.0.1:11434") and Winkit profiles store the
 * OpenAI-compatible base ("http://host:11434/v1"). Both mean the native API
 * root, where /api/tags lives.
 */
export function ollamaTagsUrl(host) {
  let h = String(host || DEFAULT_OLLAMA_HOST).trim().replace(/\/+$/, "");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(h)) h = `http://${h}`;
  h = h.replace(/\/v1$/, "");
  return `${h}/api/tags`;
}

/** Parse the Pages export VERSION stamp ("key: value" lines). Null when no semver version line. */
export function parseVersionStamp(text) {
  if (typeof text !== "string") return null;
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w-]*):\s*(.+?)\s*$/);
    if (m) fields[m[1].toLowerCase()] = m[2];
  }
  const version = fields.version;
  if (!version || !/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(version)) return null;
  return {
    version: version.replace(/^v/, ""),
    source: fields.source || null,
    exportBuilt: fields["export-built"] || null,
    basePath: fields.basepath || null,
  };
}

/**
 * Validate a Winkit /health payload: { ok, version, mode, runner?, vmAttach? }.
 * Returns { valid, problems[] } — problems are human one-liners.
 */
export function validateHealth(json) {
  const problems = [];
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return { valid: false, problems: ["response is not a JSON object"] };
  }
  if (json.ok !== true) problems.push(`ok is ${JSON.stringify(json.ok ?? null)}, expected true`);
  if (typeof json.version !== "string" || !/^v?\d+\.\d+\.\d+/.test(json.version)) {
    problems.push(`version is ${JSON.stringify(json.version ?? null)}, expected a semver string`);
  }
  if (typeof json.mode !== "string" || json.mode.length === 0) {
    problems.push(`mode is ${JSON.stringify(json.mode ?? null)}, expected a non-empty string (e.g. "runner")`);
  }
  if ("runner" in json && typeof json.runner !== "boolean") problems.push("runner is present but not a boolean");
  if ("vmAttach" in json && typeof json.vmAttach !== "boolean") problems.push("vmAttach is present but not a boolean");
  return { valid: problems.length === 0, problems };
}

/** Model names from an Ollama /api/tags payload. [] for anything unrecognized. */
export function parseOllamaTags(json) {
  if (!json || !Array.isArray(json.models)) return [];
  return json.models
    .map((m) => (m && typeof m.name === "string" ? m.name : m && typeof m.model === "string" ? m.model : null))
    .filter(Boolean);
}

/** Which BYO-key env vars are present (non-empty). Returns NAMES only. */
export function checkByoKeys(env = process.env) {
  return BYO_KEY_ENV_VARS.filter((name) => typeof env[name] === "string" && env[name].trim().length > 0);
}

/** Strip credentials and secret-looking query params from a URL before display. */
export function redactUrl(raw) {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    for (const key of [...u.searchParams.keys()]) {
      if (/token|key|secret|password|auth/i.test(key)) u.searchParams.set(key, "redacted");
    }
    return u.toString();
  } catch {
    return String(raw);
  }
}

/** Scrub literal secret values out of a string. Defense in depth: details are built value-free. */
export function redactSecrets(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 8) out = out.split(s).join("[redacted]");
  }
  return out;
}

/** Aggregate check results into counts, an overall verdict, and an exit code. */
export function summarize(checks, { strict = false } = {}) {
  const counts = { PASS: 0, WARN: 0, FAIL: 0, SKIP: 0 };
  for (const c of checks) if (c.status in counts) counts[c.status]++;
  const verdict = counts.FAIL > 0 ? "FAIL" : counts.WARN > 0 ? "WARN" : "PASS";
  const exitCode = counts.FAIL > 0 || (strict && counts.WARN > 0) ? 1 : 0;
  return { counts, verdict, exitCode };
}

/* ───────────────────────── probes ───────────────────────── */

async function probe(fetchFn, url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal,
      headers: { accept: "application/json, text/plain, text/html;q=0.8", "user-agent": "winkit-live-check" },
    });
    const text = (await res.text()).slice(0, 262_144);
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON; callers decide if that matters */ }
    return { ok: res.ok, status: res.status, text, json, error: null };
  } catch (err) {
    const timedOut = err && (err.name === "AbortError" || err.name === "TimeoutError");
    return { ok: false, status: null, text: "", json: null, error: timedOut ? `timed out after ${timeoutMs}ms` : String(err?.cause?.code || err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

const check = (id, label, status, detail, hint = null) => ({ id, label, status, detail, hint });

async function pagesChecks(opts, fetchFn) {
  const [page, stamp] = await Promise.all([
    probe(fetchFn, opts.pagesUrl, opts.timeoutMs),
    probe(fetchFn, joinUrl(opts.pagesUrl, "VERSION"), opts.timeoutMs),
  ]);
  const out = [];
  if (!page.ok) {
    out.push(check("pages", "web app", "FAIL",
      `${redactUrl(opts.pagesUrl)} ${page.error ? `unreachable (${page.error})` : `returned HTTP ${page.status}`}`,
      "check the URL / your connection; if this is the public app, the Pages deploy may be down"));
  } else if (!/winkit/i.test(page.text)) {
    out.push(check("pages", "web app", "WARN",
      `${redactUrl(opts.pagesUrl)} answered HTTP ${page.status} but the page does not mention Winkit`,
      "you may be probing the wrong URL or a placeholder page"));
  } else {
    out.push(check("pages", "web app", "PASS", `${redactUrl(opts.pagesUrl)} answered HTTP ${page.status}`));
  }

  const parsed = stamp.ok ? parseVersionStamp(stamp.text) : null;
  if (parsed) {
    out.push(check("version", "export VERSION", "PASS",
      `v${parsed.version}${parsed.exportBuilt ? `, export-built ${parsed.exportBuilt}` : ""}${parsed.source ? ` (${parsed.source})` : ""}`));
  } else {
    out.push(check("version", "export VERSION", "WARN",
      stamp.ok ? "VERSION stamp missing or unparseable" : `VERSION not readable (${stamp.error || `HTTP ${stamp.status}`})`,
      "older or hand-copied export; rebuild with `npm run export:pages` and redeploy"));
  }
  return { checks: out, version: parsed?.version ?? null };
}

async function healthCheck(id, label, baseUrl, opts, fetchFn, hint) {
  const url = healthUrlFor(baseUrl);
  const r = await probe(fetchFn, url, opts.timeoutMs);
  if (!r.ok) {
    return check(id, label, "FAIL",
      `${redactUrl(url)} ${r.error ? `unreachable (${r.error})` : `returned HTTP ${r.status}`}`, hint);
  }
  const { valid, problems } = validateHealth(r.json);
  if (!valid) {
    return check(id, label, "FAIL", `${redactUrl(url)} answered but the health shape is wrong: ${problems.join("; ")}`,
      "something is answering there, but it does not look like a Winkit daemon/runner — check the URL and deploy");
  }
  const bits = [`v${r.json.version.replace(/^v/, "")}`, `mode ${r.json.mode}`];
  if (typeof r.json.vmAttach === "boolean") bits.push(`vmAttach ${r.json.vmAttach}`);
  return check(id, label, "PASS", `${redactUrl(url)} ok (${bits.join(", ")})`);
}

/**
 * Run every probe. Injectable fetch/env for tests; never throws on a dead
 * endpoint — a dead endpoint is a FAIL/WARN row, not a crash.
 */
export async function runChecks(opts, { fetchFn = globalThis.fetch, env = process.env } = {}) {
  const skip = opts.skip instanceof Set ? opts.skip : new Set(opts.skip || []);
  const byId = new Map();
  const jobs = [];

  if (!skip.has("pages") || !skip.has("version")) {
    jobs.push(pagesChecks(opts, fetchFn).then(({ checks }) => {
      for (const c of checks) if (!skip.has(c.id)) byId.set(c.id, c);
    }));
  }
  if (!skip.has("runner")) {
    jobs.push(healthCheck("runner", "runner", opts.runnerUrl, opts, fetchFn,
      "is the runner deployed and the proxy route up? (operator: check the daemon container, then the /winkit/ route)")
      .then((c) => byId.set(c.id, c)));
  }
  if (!skip.has("daemon")) {
    if (opts.daemonUrl) {
      jobs.push(healthCheck("daemon", "local daemon", opts.daemonUrl, opts, fetchFn,
        "start it with `npm run local` (or the helper installer), then re-run")
        .then((c) => byId.set(c.id, c)));
    } else {
      byId.set("daemon", check("daemon", "local daemon", "SKIP",
        "no local daemon URL given", "pass --daemon-url http://127.0.0.1:7777 to probe your local daemon too"));
    }
  }

  let ollamaModels = null; // null = not probed/unreachable, [] = up but empty
  if (!skip.has("ollama")) {
    jobs.push((async () => {
      const url = ollamaTagsUrl(opts.ollamaHost);
      const r = await probe(fetchFn, url, opts.timeoutMs);
      if (!r.ok) {
        byId.set("ollama", check("ollama", "Ollama (local models)", "WARN",
          `not reachable at ${redactUrl(url.replace(/\/api\/tags$/, ""))} (${r.error || `HTTP ${r.status}`})`,
          "install from https://ollama.com, run `ollama serve`, then pull a model — or bring your own key instead"));
        return;
      }
      ollamaModels = parseOllamaTags(r.json);
      if (ollamaModels.length === 0) {
        byId.set("ollama", check("ollama", "Ollama (local models)", "WARN",
          "Ollama is up but no models are installed",
          "pull one, e.g. `ollama pull llama3.1:8b` (Winkit recommends a size for your hardware in the app)"));
      } else {
        const shown = ollamaModels.slice(0, 6).join(", ");
        byId.set("ollama", check("ollama", "Ollama (local models)", "PASS",
          `${ollamaModels.length} model${ollamaModels.length === 1 ? "" : "s"} installed: ${shown}${ollamaModels.length > 6 ? ", …" : ""}`));
      }
    })());
  }

  const presentKeys = checkByoKeys(env);
  if (!skip.has("byo-keys")) {
    byId.set("byo-keys", presentKeys.length > 0
      ? check("byo-keys", "bring-your-own key", "PASS", `present in environment: ${presentKeys.join(", ")} (values never shown)`)
      : check("byo-keys", "bring-your-own key", "WARN",
          `none of ${BYO_KEY_ENV_VARS.join(", ")} is set`,
          "fine if you run local Ollama models; otherwise export one key or add it in the app's vault"));
  }

  await Promise.all(jobs);

  if (!skip.has("model-path")) {
    const hasLocal = Array.isArray(ollamaModels) && ollamaModels.length > 0;
    const hasKey = presentKeys.length > 0;
    byId.set("model-path", hasLocal || hasKey
      ? check("model-path", "model path", "PASS",
          [hasLocal ? "local Ollama model" : null, hasKey ? "your own API key" : null].filter(Boolean).join(" + ") + " available — you can run a task")
      : check("model-path", "model path", "WARN",
          "no usable model path detected (no Ollama model, no BYO key in this environment)",
          "install Ollama + pull a model, or bring your own key — Winkit needs one of the two to run a task"));
  }

  const checks = CHECK_IDS.filter((id) => byId.has(id)).map((id) => byId.get(id));
  // Defense in depth: no present key value may appear in any output string.
  const secretValues = presentKeys.map((name) => env[name]);
  for (const c of checks) {
    c.detail = redactSecrets(c.detail, secretValues);
    if (c.hint) c.hint = redactSecrets(c.hint, secretValues);
  }
  return { checks, ...summarize(checks, { strict: opts.strict }) };
}

/* ───────────────────────── output ───────────────────────── */

export function formatHuman(result) {
  const lines = ["Winkit live-check", ""];
  for (const c of result.checks) {
    lines.push(`  ${c.status.padEnd(4)} ${c.label.padEnd(22)} ${c.detail}`);
    if (c.hint && c.status !== "PASS") lines.push(`       ${" ".repeat(22)} ↳ ${c.hint}`);
  }
  const { counts, verdict } = result;
  lines.push("", `Verdict: ${verdict} — ${counts.PASS} pass, ${counts.WARN} warn, ${counts.FAIL} fail, ${counts.SKIP} skipped`);
  if (verdict === "PASS") lines.push("Your Winkit is operational. Open the web app and run a first task.");
  else if (verdict === "WARN") lines.push("Core Winkit is up; fix the warnings above for a complete first-task path.");
  else lines.push("Something core is down — start with the FAIL hints above.");
  return lines.join("\n");
}

export function formatJson(result) {
  return JSON.stringify({
    ok: result.exitCode === 0,
    verdict: result.verdict,
    counts: result.counts,
    checks: result.checks,
  }, null, 2);
}

/* ───────────────────────── main ───────────────────────── */

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`live-check: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const result = await runChecks(opts);
  console.log(opts.json ? formatJson(result) : formatHuman(result));
  process.exitCode = result.exitCode;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`live-check: unexpected failure: ${err?.message || err}`);
    process.exitCode = 2;
  });
}
