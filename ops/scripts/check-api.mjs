#!/usr/bin/env node
/* Deploy/readiness smoke gate for yaeger-api.
 *
 * Usage:
 *   node ops/scripts/check-api.mjs [baseUrl] [--token=…] [--json]
 *   API_URL=https://147-224-158-118.sslip.io make check-api
 *
 * It only performs read-only checks plus one validation check and (when a
 * session is available) one small KV write under the "check-api" namespace.
 */
const DEFAULT_BASE = process.env.API_URL || "http://127.0.0.1:3099";

function withTimeout(fetchImpl, ms) {
  return async (url, opts = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await fetchImpl(url, { ...opts, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function runChecks({ base = DEFAULT_BASE, token = "", fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  const results = [];
  const request = withTimeout(fetchImpl, timeoutMs);
  const add = (name, status, detail = "") => results.push({ name, status, detail });
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  const hits = (name) => results.some((r) => r.name === name && r.status === "PASS");

  try {
    const res = await request(`${base}/ping`);
    const text = await res.text();
    add("ping", res.status === 200 && text.trim() === "pong" ? "PASS" : "FAIL", `${res.status} ${text.trim()}`);
  } catch (err) {
    add("ping", "FAIL", String(err?.message || err));
  }

  try {
    const res = await request(`${base}/healthz`);
    const body = await res.json();
    add("healthz", res.status === 200 && body.ok === true ? "PASS" : "FAIL", JSON.stringify(body));
  } catch (err) {
    add("healthz", "FAIL", String(err?.message || err));
  }

  try {
    const res = await request(`${base}/readyz`);
    const body = await res.json().catch(() => ({}));
    add("readyz", res.status === 200 && body.ok === true ? "PASS" : "FAIL", JSON.stringify(body.checks || body));
  } catch (err) {
    add("readyz", "FAIL", String(err?.message || err));
  }

  try {
    const res = await request(`${base}/api/system/metrics`, { headers: auth });
    const text = await res.text();
    const ok = res.status === 200 && text.includes("http_requests_total") && text.includes("process_uptime_seconds");
    add("metrics", ok ? "PASS" : "FAIL", res.status === 401 ? "401 (set --token)" : `status ${res.status}`);
  } catch (err) {
    add("metrics", "FAIL", String(err?.message || err));
  }

  try {
    const res = await request(`${base}/api/v1/status`);
    const body = await res.json();
    add("gateway-status", res.status === 200 && body.ok === true && Array.isArray(body.tiers) ? "PASS" : "FAIL", `tiers=${body.tiers?.length ?? "?"} totalKeys=${body.totalKeys ?? "?"}`);
  } catch (err) {
    add("gateway-status", "FAIL", String(err?.message || err));
  }

  let session = null;
  try {
    const res = await request(`${base}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "check-api", username: "check-api" }),
    });
    const body = await res.json().catch(() => ({}));
    session = body.token || null;
    add("session", res.status === 201 && session ? "PASS" : res.status === 404 ? "WARN" : "FAIL", `status ${res.status}`);
  } catch (err) {
    add("session", "WARN", String(err?.message || err));
  }

  const writeHeaders = { "Content-Type": "application/json", ...(session ? { Authorization: `Bearer ${session}` } : {}) };
  try {
    const res = await request(`${base}/api/kv/Bad%20NS/probe`, {
      method: "PUT",
      headers: writeHeaders,
      body: JSON.stringify({ ok: true }),
    });
    add("kv-validation", res.status === 400 || res.status === 401 ? "PASS" : "FAIL", `rejected with ${res.status}`);
  } catch (err) {
    add("kv-validation", "FAIL", String(err?.message || err));
  }

  try {
    const res = await request(`${base}/api/kv/check-api/probe`, {
      method: "PUT",
      headers: writeHeaders,
      body: JSON.stringify({ ok: true, at: new Date().toISOString() }),
    });
    add("kv-write", res.status === 200 ? "PASS" : res.status === 401 ? "WARN" : "FAIL", `status ${res.status}`);
  } catch (err) {
    add("kv-write", "FAIL", String(err?.message || err));
  }

  try {
    const res = await request(`${base}/ping`, { headers: { "x-request-id": "check-api-123" } });
    const echoed = res.headers?.get?.("x-request-id");
    add("request-id", echoed === "check-api-123" ? "PASS" : "FAIL", echoed || "missing header");
  } catch (err) {
    add("request-id", "FAIL", String(err?.message || err));
  }

  return results;
}

export function summarize(results) {
  const counts = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const result of results) counts[result.status] += 1;
  return { ...counts, ok: counts.FAIL === 0 };
}

async function main() {
  const args = process.argv.slice(2);
  const flags = args.filter((arg) => arg.startsWith("--"));
  const positional = args.filter((arg) => !arg.startsWith("--"));
  const tokenFlag = flags.find((flag) => flag.startsWith("--token="));
  const token = tokenFlag ? tokenFlag.slice("--token=".length) : process.env.METRICS_TOKEN || "";
  const base = positional[0] || DEFAULT_BASE;
  const results = await runChecks({ base, token });
  if (flags.includes("--json")) {
    console.log(JSON.stringify({ base, results, summary: summarize(results) }, null, 2));
  } else {
    for (const result of results) {
      console.log(`${result.status.padEnd(4)} ${result.name.padEnd(17)} ${result.detail}`);
    }
    const summary = summarize(results);
    console.log(`\n${summary.PASS} pass, ${summary.WARN} warn, ${summary.FAIL} fail — ${summary.ok ? "PASS" : "FAIL"}`);
  }
  process.exitCode = summarize(results).ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main();
