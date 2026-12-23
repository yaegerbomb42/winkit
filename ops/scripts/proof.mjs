#!/usr/bin/env node
// Winkit live-proof harness — end-to-end evidence against a real daemon.
//
//   node ops/scripts/proof.mjs run [--target local|vps|<url>] [options]
//   node ops/scripts/proof.mjs keyless [--json] [--out DIR]
//   node ops/scripts/proof.mjs recover [--input FILE | --target ...] [options]
//   node ops/scripts/proof.mjs quota --headers FILE [--ledger FILE] [options]
//
// `run` submits one real task, follows it to a terminal state under a hard
// deadline (default 10 minutes), optionally drives a computer session, then
// verifies the run replay and reconciles any provider quota headers it saw.
// Every check is isolated: one failing check never hides the others, and a
// check that could not run is UNCERTAIN, never PASS. Exit codes: 0 PASS,
// 1 FAIL, 2 UNCERTAIN (so "could not tell" can never look green in CI).
//
// Nothing here is required for the daemon to work: it is read-only evidence
// plus one throwaway run and (with --computer) one throwaway session.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  VERDICT, PROOF_DEADLINE_MS, DEFAULT_STALE_RUN_MS,
  createDeadline, runChecksIsolated, formatCheckTable,
  isTerminalRunStatus, isAmbiguousRunStatus, parseQuotaHeaders,
  reconcileQuota, reconcileRecovery, formatRecoveryReport,
  evaluateReplayEvidence, evaluateTokenBudget, resolveTokenBudgetGrading,
  evaluateResumeExactlyOnce, evaluateFamousJobEvidence,
} from "./lib/proof-core.mjs";
import { runKeylessProof } from "./lib/keyless-proof.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const LOCAL_DEFAULT_URL = "http://127.0.0.1:7777";
const EXIT = Object.freeze({ PASS: 0, FAIL: 1, UNCERTAIN: 2 });

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { opts._.push(arg); continue; }
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq >= 0) { opts[body.slice(0, eq)] = body.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) { opts[body] = true; continue; }
    opts[body] = next;
    i++;
  }
  return opts;
}

const flag = (opts, name) => opts[name] === true || opts[name] === "true";

function readJsonFile(file, what) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { throw new Error(`cannot read ${what} ${file}: ${e.message}`); }
}

function normalizeBase(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function resolveTarget(opts) {
  const explicit = opts.url
    || (typeof opts.target === "string" && opts.target !== "local" && opts.target !== "vps" ? opts.target : null);
  if (explicit) return { label: "url", baseUrl: normalizeBase(explicit) };
  if (opts.target === "vps") {
    const registry = readJsonFile(path.join(REPO_ROOT, "ops", "services.json"), "service registry");
    const winkit = (registry.services || []).find((s) => s.id === "winkit");
    if (!winkit?.healthUrl) throw new Error("ops/services.json has no winkit healthUrl");
    return { label: "vps", baseUrl: normalizeBase(winkit.healthUrl.replace(/\/health$/, "")) };
  }
  return { label: "local", baseUrl: normalizeBase(process.env.WINKIT_URL || LOCAL_DEFAULT_URL) };
}

function resolveToken(opts, target) {
  if (typeof opts.token === "string" && opts.token) return { token: opts.token, source: "--token" };
  if (opts["token-file"]) {
    const file = String(opts["token-file"]);
    if (!fs.existsSync(file)) return { token: null, source: null, error: `token file not found: ${file}` };
    return { token: fs.readFileSync(file, "utf8").trim(), source: file };
  }
  if (process.env.WINKIT_TOKEN) return { token: process.env.WINKIT_TOKEN.trim(), source: "WINKIT_TOKEN" };
  if (target.label === "local") {
    const home = process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit");
    const file = path.join(home, "token");
    if (fs.existsSync(file)) return { token: fs.readFileSync(file, "utf8").trim(), source: file };
  }
  return { token: null, source: null };
}

/**
 * One JSON HTTP call. Returns { status, ok, headers, json, text, ms, url }.
 * Only transport failures throw (code UNREACHABLE) so a check can decide
 * whether that is FAIL or UNCERTAIN instead of the harness deciding for it.
 */
async function httpJson(baseUrl, pathname, { method = "GET", token, body, timeoutMs = 15_000 } = {}) {
  const url = baseUrl + pathname;
  const started = Date.now();
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    });
  } catch (e) {
    const err = new Error(`${method} ${pathname} unreachable: ${e?.cause?.code || e?.message || e}`);
    err.code = "UNREACHABLE";
    throw err;
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return {
    url, method, status: res.status, ok: res.ok,
    headers: Object.fromEntries(res.headers.entries()),
    json, text: text.slice(0, 4000), ms: Date.now() - started,
  };
}

const brief = (r, max = 240) => {
  const body = r?.json ? JSON.stringify(r.json) : String(r?.text || "");
  return `HTTP ${r?.status ?? "?"} ${body.slice(0, max)}`;
};

/* ───────────────────────── `run` checks ───────────────────────── */

function buildRunChecks(ctx) {
  const { baseUrl, token, tokenState, opts, deadline, nonce } = ctx;
  const timeout = () => Math.min(15_000, Math.max(1000, deadline.remaining()));

  const health = {
    id: "health",
    run: async () => {
      let r;
      try { r = await httpJson(baseUrl, "/health", { timeoutMs: timeout() }); }
      catch (e) {
        if (e.code !== "UNREACHABLE") throw e;
        ctx.blocked = "health (target unreachable)";
        return { verdict: VERDICT.UNCERTAIN, detail: `${e.message} — start the daemon or pass --target vps/--url` };
      }
      ctx.captured.push(r);
      if (r.status !== 200 || r.json?.ok !== true) {
        ctx.blocked = "health";
        return { verdict: VERDICT.FAIL, detail: `daemon health is not ok: ${brief(r)}` };
      }
      return {
        verdict: VERDICT.PASS,
        detail: `winkit ${r.json.version ?? "?"} healthy in ${r.json.mode ?? "?"} mode (${r.ms}ms)`,
        evidence: { status: r.status, mode: r.json.mode, version: r.json.version },
      };
    },
  };

  const auth = {
    id: "auth",
    run: async () => {
      if (ctx.blocked) return { verdict: VERDICT.SKIP, detail: `blocked by ${ctx.blocked}` };
      if (!token) {
        ctx.blocked = "auth (no token)";
        return { verdict: VERDICT.UNCERTAIN, detail: "no token: pass --token/--token-file or set WINKIT_TOKEN (local default reads ~/.winkit/token)" };
      }
      const r = await httpJson(baseUrl, "/runs?limit=1", { token, timeoutMs: timeout() });
      ctx.captured.push(r);
      if (r.status === 401 || r.status === 403) {
        ctx.blocked = "auth";
        return { verdict: VERDICT.FAIL, detail: `token rejected (${r.status}); source: ${tokenState.source || "unknown"}` };
      }
      if (!r.ok) {
        ctx.blocked = "auth";
        return { verdict: VERDICT.FAIL, detail: `GET /runs failed: ${brief(r)}` };
      }
      return { verdict: VERDICT.PASS, detail: `authenticated via ${tokenState.source || "token"}` };
    },
  };

  const task = {
    id: "real-task",
    run: async () => {
      if (ctx.blocked) return { verdict: VERDICT.SKIP, detail: `blocked by ${ctx.blocked}` };
      const prompt = typeof opts.task === "string" && opts.task.trim()
        ? `${opts.task.trim()}${opts.task.includes(nonce) ? "" : `\n\nProof token: ${nonce}`}`
        : `Automated proof run ${nonce}. Compute 37*3 and reply with exactly: PROOF ${nonce} 111`;
      const body = { prompt };
      if (opts.model) body.model = String(opts.model);
      if (opts.provider) {
        try { body.provider = JSON.parse(String(opts.provider)); }
        catch (e) { return { verdict: VERDICT.FAIL, detail: `--provider is not valid JSON: ${e.message}` }; }
      }
      ctx.prompt = prompt;
      const created = await httpJson(baseUrl, "/runs", { method: "POST", token, body, timeoutMs: timeout() });
      ctx.captured.push(created);
      if (created.status === 409) {
        return { verdict: VERDICT.UNCERTAIN, detail: `workspace busy; proof could not start a run: ${brief(created)}` };
      }
      if (!created.ok || !created.json?.runId) {
        return { verdict: VERDICT.FAIL, detail: `POST /runs failed: ${brief(created)}` };
      }
      const runId = String(created.json.runId);
      ctx.runId = runId;
      const submittedAt = Date.now();
      let last = null;
      for (;;) {
        if (deadline.expired()) {
          let stopped = false;
          if (!flag(opts, "keep-running")) {
            try {
              const stop = await httpJson(baseUrl, `/runs/${encodeURIComponent(runId)}/stop`, { method: "POST", token, timeoutMs: 5000 });
              stopped = stop.ok;
            } catch { /* best effort */ }
          }
          return {
            verdict: VERDICT.FAIL,
            detail: `10-minute proof deadline exceeded after ${Math.round((Date.now() - submittedAt) / 1000)}s; run ${runId} status ${last?.status ?? "unknown"}${stopped ? " (stop requested)" : ""}`,
            evidence: { runId, lastStatus: last?.status ?? null, stopped },
          };
        }
        const status = await httpJson(baseUrl, `/runs/${encodeURIComponent(runId)}/status`, { token, timeoutMs: timeout() });
        ctx.captured.push(status);
        if (status.status === 404) return { verdict: VERDICT.UNCERTAIN, detail: `run ${runId} disappeared from the daemon status endpoint` };
        if (!status.ok) return { verdict: VERDICT.FAIL, detail: `GET /runs/${runId}/status failed: ${brief(status)}` };
        last = status.json || {};
        const state = String(last.status || "").toLowerCase();
        if (isTerminalRunStatus(state) || last.done === true || last.finishedAt || last.endedAt) {
          ctx.runStatus = last;
          if (["done", "completed"].includes(state)) {
            return { verdict: VERDICT.PASS, detail: `run ${runId} completed in ${Math.round((Date.now() - submittedAt) / 1000)}s`, evidence: { runId, status: state } };
          }
          if (["error", "failed"].includes(state)) {
            return { verdict: VERDICT.FAIL, detail: `run ${runId} failed: ${String(last.error || state).slice(0, 400)}`, evidence: { runId, status: state } };
          }
          if (isAmbiguousRunStatus(state)) {
            return { verdict: VERDICT.UNCERTAIN, detail: `run ${runId} ended ${state}; outcome is not trustworthy`, evidence: { runId, status: state } };
          }
          return { verdict: VERDICT.UNCERTAIN, detail: `run ${runId} ended in unrecognized state ${JSON.stringify(state)}`, evidence: { runId, status: state } };
        }
        await sleep(Math.min(Number(opts["poll-ms"]) || 2000, Math.max(0, deadline.remaining())));
      }
    },
  };

  const replay = {
    id: "replay",
    run: async () => {
      if (!ctx.runId) return { verdict: VERDICT.SKIP, detail: "no run id (real-task did not start)" };
      const r = await httpJson(baseUrl, `/runs/${encodeURIComponent(ctx.runId)}/replay`, { token, timeoutMs: timeout() });
      ctx.captured.push(r);
      if (r.status === 404) return { verdict: VERDICT.UNCERTAIN, detail: "replay endpoint missing or run pruned; the proof cannot be re-read" };
      if (!r.ok) return { verdict: VERDICT.FAIL, detail: `GET replay failed: ${brief(r)}` };
      const payload = r.json || {};
      ctx.replayPayload = payload;
      ctx.replaySummary = payload.summary || null;
      // Default task has a fixed answer; a custom --task only proves the
      // nonce came back in model output unless --expect pins an answer.
      const expected = typeof opts.expect === "string" ? opts.expect
        : (typeof opts.task === "string" && opts.task.trim() ? null : "111");
      const graded = evaluateReplayEvidence(payload, { nonce, expected });
      if (graded.verdict !== VERDICT.PASS) return graded;
      const replayStatus = String(payload.summary?.status || "").toLowerCase();
      if (ctx.runStatus?.status && replayStatus && replayStatus !== String(ctx.runStatus.status).toLowerCase() && !isTerminalRunStatus(replayStatus)) {
        return { verdict: VERDICT.UNCERTAIN, detail: `replay summary status (${replayStatus}) disagrees with live status (${ctx.runStatus.status})` };
      }
      return graded;
    },
  };

  const tokenBudget = {
    id: "token-budget",
    required: false,
    run: async () => {
      if (!ctx.runId) return { verdict: VERDICT.SKIP, detail: "no run id (real-task did not start)" };
      const maxInput = Number(opts["max-input-tokens"]);
      const grading = resolveTokenBudgetGrading({
        tinyProof: flag(opts, "tiny-proof"),
        maxInputTokens: Number.isFinite(maxInput) && maxInput >= 0 ? maxInput : null,
        requireTokens: flag(opts, "require-tokens"),
      });
      const graded = evaluateTokenBudget(ctx.replaySummary, grading);
      if (grading.preset && graded.verdict === VERDICT.SKIP) {
        return { verdict: VERDICT.UNCERTAIN, detail: `--tiny-proof: ${graded.detail}` };
      }
      ctx.tokens = graded.evidence?.tokens ?? null;
      return graded;
    },
  };

  // Opt-in legs stay visible as SKIP-with-reason so a default PASS never
  // silently claims the whole proof chain (resume, famous job, tiny-proof).
  const resumeCheck = {
    id: "resume-exactly-once",
    required: false,
    run: async () => {
      if (!flag(opts, "resume-check")) {
        return { verdict: VERDICT.SKIP, detail: "not requested (--resume-check attempts terminal resume; default proof does not prove exactly-once)" };
      }
      if (!ctx.runId) return { verdict: VERDICT.UNCERTAIN, detail: "--resume-check requested but no run id (real-task did not start)" };
      const state = String(ctx.runStatus?.status || "").toLowerCase();
      if (!["done", "completed"].includes(state)) {
        return { verdict: VERDICT.UNCERTAIN, detail: `--resume-check needs a completed run; this run ended ${state || "unknown"}` };
      }
      const before = ctx.replayPayload || null;
      const resumed = await httpJson(baseUrl, `/runs/${encodeURIComponent(ctx.runId)}/resume`, { method: "POST", token, body: {}, timeoutMs: timeout() });
      ctx.captured.push(resumed);
      if ((resumed.status === 200 || resumed.status === 201) && resumed.json?.runId) {
        // Resurrection is a FAIL; still stop the spawned run so the proof
        // never leaves a duplicate execution running behind it.
        try { await httpJson(baseUrl, `/runs/${encodeURIComponent(resumed.json.runId)}/stop`, { method: "POST", token, timeoutMs: 5000 }); }
        catch { /* best effort cleanup; verdict already FAIL */ }
      }
      let after = null;
      const replayAfter = await httpJson(baseUrl, `/runs/${encodeURIComponent(ctx.runId)}/replay`, { token, timeoutMs: timeout() });
      ctx.captured.push(replayAfter);
      if (replayAfter.ok) after = replayAfter.json || null;
      return evaluateResumeExactlyOnce({ resumeStatus: resumed.status, resumeBody: resumed.json, before, after, nonce });
    },
  };

  const famousJob = {
    id: "famous-job",
    required: false,
    run: async () => {
      const file = typeof opts["famous-job-evidence"] === "string" ? opts["famous-job-evidence"] : null;
      if (!file) {
        return { verdict: VERDICT.SKIP, detail: "not evidenced (--famous-job-evidence FILE grades a recorded GitHub-link job; default proof does not prove it)" };
      }
      let evidence;
      try { evidence = readJsonFile(file, "famous-job evidence"); }
      catch (e) { return { verdict: VERDICT.UNCERTAIN, detail: e.message }; }
      return evaluateFamousJobEvidence(evidence, { now: Date.now() });
    },
  };

  const computer = {
    id: "computer-session",
    required: false,
    run: async () => {
      if (!flag(opts, "computer")) return { verdict: VERDICT.SKIP, detail: "not requested (--computer)" };
      if (ctx.blocked) return { verdict: VERDICT.SKIP, detail: `blocked by ${ctx.blocked}` };
      const created = await httpJson(baseUrl, "/computer/sessions", { method: "POST", token, body: {}, timeoutMs: timeout() });
      ctx.captured.push(created);
      if (created.status === 404) return { verdict: VERDICT.UNCERTAIN, detail: "computer routes are not mounted on this daemon (VM/computer disabled)" };
      if ([409, 429, 503, 507].includes(created.status)) {
        return { verdict: VERDICT.UNCERTAIN, detail: `computer unavailable in this environment: ${brief(created)}` };
      }
      if (!created.ok) return { verdict: VERDICT.FAIL, detail: `POST /computer/sessions failed: ${brief(created)}` };
      const sessionId = created.json?.session?.id || created.json?.sessionId;
      if (!sessionId) return { verdict: VERDICT.FAIL, detail: `computer create returned no session id: ${brief(created)}` };
      try {
        const until = Date.now() + Math.min(deadline.remaining(), 60_000);
        let state = created.json?.session?.state || "starting";
        while (!["running", "paused", "failed", "uncertain", "stopped"].includes(state) && Date.now() < until) {
          await sleep(Math.min(1000, Math.max(0, until - Date.now())));
          const got = await httpJson(baseUrl, `/computer/sessions/${encodeURIComponent(sessionId)}`, { token, timeoutMs: timeout() });
          ctx.captured.push(got);
          if (got.status === 404) return { verdict: VERDICT.UNCERTAIN, detail: "computer session vanished before it became usable" };
          if (!got.ok) return { verdict: VERDICT.FAIL, detail: `GET computer session failed: ${brief(got)}` };
          state = got.json?.session?.state || state;
        }
        if (state !== "running" && state !== "paused") {
          return { verdict: state === "failed" ? VERDICT.FAIL : VERDICT.UNCERTAIN, detail: `computer session ended in state ${state}` };
        }
        const snapshot = await httpJson(baseUrl, `/computer/sessions/${encodeURIComponent(sessionId)}/snapshot`, { method: "POST", token, body: {}, timeoutMs: timeout() });
        ctx.captured.push(snapshot);
        if ([503, 507].includes(snapshot.status)) return { verdict: VERDICT.UNCERTAIN, detail: `computer snapshot unavailable: ${brief(snapshot)}` };
        if (!snapshot.ok) return { verdict: VERDICT.FAIL, detail: `computer snapshot failed: ${brief(snapshot)}` };
        return {
          verdict: VERDICT.PASS,
          detail: `computer session ${sessionId} ran and snapshot ${snapshot.json?.snapshot?.snapshotId || "recorded"}`,
          evidence: { sessionId, state, snapshot: snapshot.json?.snapshot || null },
        };
      } finally {
        try { await httpJson(baseUrl, `/computer/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE", token, timeoutMs: 10_000 }); }
        catch { /* cleanup is best effort; the session also has its own sweep */ }
      }
    },
  };

  const quota = {
    id: "quota-headers",
    required: false,
    run: async () => {
      const merged = {};
      for (const r of ctx.captured) for (const [k, v] of Object.entries(r.headers || {})) merged[k.toLowerCase()] = v;
      const parsed = parseQuotaHeaders(merged);
      if (!parsed.recognized && parsed.retryAfterMs == null) {
        return flag(opts, "require-quota")
          ? { verdict: VERDICT.UNCERTAIN, detail: "no provider rate-limit headers were observed (--require-quota)" }
          : { verdict: VERDICT.SKIP, detail: "no rate-limit headers exposed by this daemon" };
      }
      if (typeof opts.ledger !== "string" || !opts.ledger) {
        return { verdict: VERDICT.UNCERTAIN, detail: `rate-limit headers seen (${parsed.recognized} windows) but no local ledger to compare; pass --ledger` };
      }
      const ledger = readJsonFile(opts.ledger, "ledger");
      const report = reconcileQuota({ headers: parsed, ledger, now: Date.now() });
      const drift = report.entries.filter((e) => e.status === "drift");
      if (drift.length) {
        return { verdict: VERDICT.FAIL, detail: `quota drift: ${drift.map((d) => `${d.dimension} header=${d.headerRemaining} local=${d.localRemaining}`).join("; ")}`, evidence: report };
      }
      if (report.verdict === VERDICT.PASS) return { verdict: VERDICT.PASS, detail: `quota reconciled on ${report.summary.matched} dimension(s)`, evidence: report };
      return { verdict: VERDICT.UNCERTAIN, detail: report.entries.map((e) => `${e.dimension}: ${e.reason}`).join("; "), evidence: report };
    },
  };

  const deadlineCheck = {
    id: "deadline",
    run: async () => {
      const over = deadline.elapsed() > deadline.budgetMs;
      return {
        verdict: over ? VERDICT.FAIL : VERDICT.PASS,
        detail: `${(deadline.elapsed() / 1000).toFixed(1)}s elapsed of ${(deadline.budgetMs / 1000).toFixed(0)}s budget`,
      };
    },
  };

  // The unused helper keeps `blocked()` honest for future checks; it is not
  // a check itself. (No-op reference avoids exporting dead code.)
  return [health, auth, task, replay, tokenBudget, resumeCheck, famousJob, computer, quota, deadlineCheck];
}

function proofArtifact({ ctx, result, deadline }) {
  const count = (v) => result.checks.filter((c) => c.verdict === v).length;
  return {
    kind: "winkit-live-proof",
    version: 1,
    generatedAt: new Date().toISOString(),
    target: { label: ctx.target.label, baseUrl: ctx.target.baseUrl },
    deadline: { budgetMs: deadline.budgetMs, elapsedMs: deadline.elapsed() },
    verdict: result.verdict,
    nonce: ctx.nonce,
    prompt: ctx.prompt ?? null,
    run: { runId: ctx.runId, status: ctx.runStatus?.status ?? null, tokens: ctx.tokens ?? null },
    summary: {
      pass: count(VERDICT.PASS),
      fail: count(VERDICT.FAIL),
      uncertain: count(VERDICT.UNCERTAIN),
      skip: count(VERDICT.SKIP),
    },
    checks: result.checks,
  };
}

function formatProofMarkdown(artifact) {
  const lines = [
    "# Winkit live proof",
    "",
    `- Target: ${artifact.target.label} (${artifact.target.baseUrl})`,
    `- Verdict: **${artifact.verdict}**`,
    `- Deadline: ${(artifact.deadline.elapsedMs / 1000).toFixed(1)}s of ${(artifact.deadline.budgetMs / 1000).toFixed(0)}s`,
    `- Run: ${artifact.run.runId ?? "none"}${artifact.run.status ? ` (${artifact.run.status})` : ""}`,
    `- Counts: ${artifact.summary.pass} pass · ${artifact.summary.fail} fail · ${artifact.summary.uncertain} uncertain · ${artifact.summary.skip} skip`,
    "",
    "| Check | Verdict | Time | Detail |",
    "|---|---|---:|---|",
    ...artifact.checks.map((c) => `| ${c.id} | ${c.verdict} | ${c.ran ? `${c.ms}ms` : "—"} | ${String(c.detail || "").replace(/\|/g, "\\|")} |`),
    "",
    "_A PASS requires positive evidence. UNCERTAIN means the harness could not tell; it is never treated as success._",
    "",
  ];
  return lines.join("\n");
}

function writeArtifact(dir, stem, json, markdown) {
  fs.mkdirSync(dir, { recursive: true });
  const jsonFile = path.join(dir, `${stem}.json`);
  const mdFile = path.join(dir, `${stem}.md`);
  fs.writeFileSync(jsonFile, JSON.stringify(json, null, 2) + "\n");
  fs.writeFileSync(mdFile, markdown.endsWith("\n") ? markdown : markdown + "\n");
  return { jsonFile, mdFile };
}

const timestamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function cmdRun(opts) {
  const target = resolveTarget(opts);
  const tokenState = resolveToken(opts, target);
  const deadlineMin = Number(opts["deadline-min"]);
  const deadline = createDeadline({
    deadlineMs: Number.isFinite(deadlineMin) && deadlineMin > 0 ? deadlineMin * 60_000 : PROOF_DEADLINE_MS,
  });
  // Unpredictable enough that a stale replay can never collide with this
  // run's evidence; crypto keeps Sonar's weak-PRNG rule honest too.
  const nonce = `proof-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const ctx = {
    opts, deadline, nonce, target,
    baseUrl: target.baseUrl,
    token: tokenState.token,
    tokenState,
    captured: [],
    runId: null,
    runStatus: null,
    prompt: null,
    blocked: null,
  };

  if (flag(opts, "dry-run")) {
    const plan = {
      kind: "winkit-live-proof-plan",
      target,
      token: { present: !!tokenState.token, source: tokenState.source },
      deadlineMs: deadline.budgetMs,
      nonce,
      checks: ["health", "auth", "real-task", "replay", "token-budget", "resume-exactly-once", "famous-job", ...(flag(opts, "computer") ? ["computer-session"] : []), "quota-headers", "deadline"],
    };
    console.log(JSON.stringify(plan, null, 2));
    process.exitCode = EXIT.UNCERTAIN; // a plan proves nothing
    return;
  }

  const result = await runChecksIsolated(buildRunChecks(ctx), { deadline });
  const artifact = proofArtifact({ ctx, result, deadline });
  const markdown = formatProofMarkdown(artifact);
  let files = null;
  if (typeof opts.out === "string" && opts.out) files = writeArtifact(opts.out, `proof-${timestamp()}`, artifact, markdown);

  if (flag(opts, "json")) console.log(JSON.stringify(artifact, null, 2));
  else {
    console.log(`\nWinkit live proof → ${target.label} (${target.baseUrl})\n`);
    console.log(formatCheckTable(result));
    if (files) console.log(`\nartifacts: ${files.jsonFile} · ${files.mdFile}`);
    console.log("");
  }
  process.exitCode = EXIT[result.verdict] ?? EXIT.UNCERTAIN;
}

/* ───────────────────────── `keyless` ───────────────────────── */

async function cmdKeyless(opts) {
  const nonce = `proof-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const result = await runKeylessProof({ nonce });
  const artifact = { ...result, generatedAt: new Date().toISOString() };
  let files = null;
  const usageLine = artifact.usage
    ? "input " + artifact.usage.inputTokens + ", output " + artifact.usage.outputTokens + ", reported=" + artifact.usage.reported
    : "none";
  // Provider-controlled strings (model/tier/detail) must not forge log lines.
  const logSafe = (v) => String(v ?? "").replaceAll(/[\r\n\u0000-\u001f\u007f]/g, " ");
  if (typeof opts.out === "string" && opts.out) {
    const md = [
      "# Winkit keyless self-test proof", "",
      `- Verdict: **${artifact.verdict}** (anonymous free tier, no key — not a real-key proof)`,
      `- Model: ${artifact.model ?? "none"} (${artifact.tier ?? "anonymous"}), ${artifact.ms ?? "?"}ms`,
      `- Usage: ${usageLine}`,
      `- Output: ${JSON.stringify(artifact.output ?? null)}`, "",
      ...artifact.checks.map((c) => `- ${c.id}: ${c.verdict} — ${c.detail}`), "",
    ].join("\n");
    files = writeArtifact(opts.out, `keyless-proof-${timestamp()}`, artifact, md);
  }
  if (flag(opts, "json")) console.log(JSON.stringify(artifact, null, 2));
  else {
    console.log(`\nWinkit keyless self-test (anonymous tier, no key)\n`);
    for (const c of artifact.checks) console.log(`  ${c.verdict.padEnd(9)} ${c.id} — ${logSafe(c.detail)}`);
    console.log(`\nverdict: ${artifact.verdict} · model ${logSafe(artifact.model ?? "none")} · ${artifact.ms ?? "?"}ms`);
    if (files) console.log(`artifacts: ${files.jsonFile} · ${files.mdFile}`);
    console.log("");
  }
  process.exitCode = EXIT[artifact.verdict] ?? EXIT.UNCERTAIN;
}

/* ───────────────────────── `recover` ───────────────────────── */

async function collectRecoveryInput(opts, target, tokenState) {
  if (!tokenState.token) throw new Error("recover from a daemon needs a token: --token/--token-file or WINKIT_TOKEN");
  const limit = Math.max(1, Math.min(200, Number(opts.limit) || 20));
  const listed = await httpJson(target.baseUrl, `/runs?limit=${limit}`, { token: tokenState.token, timeoutMs: 15_000 });
  if (!listed.ok) throw new Error(`GET /runs failed: ${brief(listed)}`);
  const runs = Array.isArray(listed.json?.runs) ? listed.json.runs.slice(0, limit) : [];
  const items = [];
  for (const run of runs) {
    const runId = run.runId || run.id;
    if (!runId) continue;
    const status = String(run.status || "").toLowerCase();
    const startedAt = Date.parse(run.startedAt || "");
    const item = {
      id: String(runId),
      runId: String(runId),
      queueStatus: status || null,
      attempts: 0,
      repeatSafe: true,
      keyed: false,
      phase: "running",
      journal: {
        status: status || null,
        lastSeq: Number.isFinite(Number(run.lastSeq)) ? Number(run.lastSeq) : null,
        heartbeatAt: Number.isFinite(startedAt) ? startedAt : null,
      },
    };
    if (!isTerminalRunStatus(status)) {
      try {
        const replay = await httpJson(target.baseUrl, `/runs/${encodeURIComponent(runId)}/replay`, { token: tokenState.token, timeoutMs: 10_000 });
        if (replay.ok && replay.json?.integrity) item.journal.integrity = replay.json.integrity;
        else if (replay.status === 404) item.journal.integrity = { ok: false, gaps: [], corrupt: 0, truncatedTail: false, invalidAt: "replay-missing" };
      } catch { /* leave unknown; stale/contradiction rules still apply */ }
    }
    items.push(item);
  }
  return { now: Date.now(), items };
}

async function cmdRecover(opts) {
  let input;
  if (typeof opts.input === "string" && opts.input) {
    const raw = readJsonFile(opts.input, "recovery input");
    input = Array.isArray(raw) ? { items: raw } : raw;
  } else {
    const target = resolveTarget(opts);
    const tokenState = resolveToken(opts, target);
    input = await collectRecoveryInput(opts, target, tokenState);
  }
  const now = opts.now != null && Number.isFinite(Number(opts.now)) ? Number(opts.now) : undefined;
  const staleMin = Number(opts["stale-min"]);
  const report = reconcileRecovery(input, {
    ...(now !== undefined ? { now } : {}),
    ...(Number.isFinite(staleMin) && staleMin > 0 ? { staleMs: staleMin * 60_000 } : {}),
  });
  const artifact = { kind: "winkit-recovery-report", version: 1, generatedAt: new Date().toISOString(), staleMs: Number.isFinite(staleMin) && staleMin > 0 ? staleMin * 60_000 : DEFAULT_STALE_RUN_MS, ...report };
  let files = null;
  if (typeof opts.out === "string" && opts.out) files = writeArtifact(opts.out, `recovery-${timestamp()}`, artifact, formatRecoveryReport(report));
  if (flag(opts, "json")) console.log(JSON.stringify(artifact, null, 2));
  else {
    console.log(formatRecoveryReport(report));
    if (files) console.log(`\nartifacts: ${files.jsonFile} · ${files.mdFile}`);
  }
  process.exitCode = EXIT[report.verdict] ?? EXIT.UNCERTAIN;
}

/* ───────────────────────── `quota` ───────────────────────── */

async function cmdQuota(opts) {
  if (typeof opts.headers !== "string" || !opts.headers) throw new Error("quota needs --headers FILE (JSON object/array of provider response headers)");
  const raw = readJsonFile(opts.headers, "headers");
  const headers = raw && typeof raw === "object" && raw.headers ? raw.headers : raw;
  const ledger = typeof opts.ledger === "string" && opts.ledger ? readJsonFile(opts.ledger, "ledger") : null;
  const now = opts.now != null && Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const report = reconcileQuota({ headers, ledger, now });
  const artifact = { kind: "winkit-quota-reconciliation", version: 1, generatedAt: new Date().toISOString(), now, ledgerProvided: !!ledger, ...report };
  if (flag(opts, "json")) console.log(JSON.stringify(artifact, null, 2));
  else {
    console.log(`quota verdict: ${report.verdict}`);
    for (const e of report.entries) {
      console.log(`  ${String(e.status).padEnd(15)} ${String(e.dimension).padEnd(13)} header=${e.headerRemaining ?? "?"} local=${e.localRemaining ?? "?"} ${e.reason || ""}`);
    }
    console.log(`  matched=${report.summary.matched} drifted=${report.summary.drifted} unknown=${report.summary.unknown}`);
  }
  process.exitCode = EXIT[report.verdict] ?? EXIT.UNCERTAIN;
}

/* ───────────────────────── CLI ───────────────────────── */

const USAGE = `Winkit live-proof harness

  node ops/scripts/proof.mjs run [--target local|vps|<url>] [--url URL]
      [--token T | --token-file F] [--deadline-min 10] [--task TEXT]
      [--model M] [--provider JSON] [--computer] [--ledger FILE]
      [--require-quota] [--max-input-tokens N] [--require-tokens] [--expect TEXT]
      [--poll-ms N] [--keep-running] [--json]
      [--out DIR] [--dry-run]

  node ops/scripts/proof.mjs keyless [--json] [--out DIR]
      Anonymous free-tier tiny proof, no key, no daemon: one real model
      call graded by the harness. Self-test only — never a real-key proof.

  node ops/scripts/proof.mjs recover [--input FILE | --target ... [--token ...]]
      [--limit 20] [--stale-min 30] [--now MS] [--json] [--out DIR]

  node ops/scripts/proof.mjs quota --headers FILE [--ledger FILE]
      [--now MS] [--json]

Exit codes: 0 PASS, 1 FAIL, 2 UNCERTAIN (never green by accident).`;

async function main(argv) {
  const opts = parseArgs(argv);
  const command = opts._[0] || (opts.help ? "help" : "");
  if (!command || command === "help" || opts.help) { console.log(USAGE); process.exitCode = EXIT.PASS; return; }
  if (command === "run") return cmdRun(opts);
  if (command === "keyless") return cmdKeyless(opts);
  if (command === "recover") return cmdRecover(opts);
  if (command === "quota") return cmdQuota(opts);
  throw new Error(`unknown command: ${command}\n\n${USAGE}`);
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`error: ${e?.message || e}`);
    process.exitCode = EXIT.FAIL;
  });
}
