#!/usr/bin/env node
// Funnel readout: visit -> connect -> first_run -> second_task, with honest
// drop-off. Reads raw events from a file or the daemon's authenticated
// /metrics/summary, and reuses the same aggregation the dashboard uses.
//
//   node ops/scripts/funnel.mjs --file metrics.json [--json]
//   node ops/scripts/funnel.mjs --url https://api.winkit.live --token T [--json]
//
// Exit 0 when events were measured, 2 when the store is empty/disabled
// (never a green "0 users" that looks like success).
import fs from "node:fs";
import { aggregateMetrics, sanitizeMetricBatch } from "../../server/winkit/shared/metrics.mjs";

const STAGES = [
  { id: "visit", label: "visit" },
  { id: "connect", label: "connect" },
  { id: "first_run", label: "first task" },
  { id: "second_task", label: "second task" },
];

function argValue(argv, name) {
  const eq = argv.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
}

function stripTrailingSlashes(s) {
  let out = String(s);
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out;
}
// Remote/file summaries are untrusted: counts must be numbers and labels
// must not smuggle newlines/control chars into the printed table.
const asCount = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const asRate = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const cleanLabel = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");

async function load(argv) {
  const file = argValue(argv, "--file");
  if (file) {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(raw) || Array.isArray(raw.events)) {
      // Same allowlist sanitizer the daemon uses: a raw file must not count
      // poisoned events (bad anon ids, unknown types, absurd timestamps).
      const { accepted, rejected } = sanitizeMetricBatch(Array.isArray(raw) ? raw : raw.events);
      return { events: accepted, rejected, source: file };
    }
    if (raw.funnel) return { summary: raw, source: file };
    throw new Error(`${file}: expected an event array, {events}, or a summary with .funnel`);
  }
  const url = stripTrailingSlashes(argValue(argv, "--url") || "http://127.0.0.1:7777");
  const token = argValue(argv, "--token") || process.env.WINKIT_TOKEN;
  if (!token) throw new Error("--url needs a token: pass --token or set WINKIT_TOKEN");
  const res = await fetch(`${url}/metrics/summary`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`GET ${url}/metrics/summary -> HTTP ${res.status}`);
  const raw = await res.json();
  if (raw.funnel) return { summary: raw, source: `${url}/metrics/summary` };
  return { events: raw.events || [], source: `${url}/metrics/summary` };
}

function table(summary, source) {
  const byStage = Object.fromEntries((summary.funnel || []).map((f) => [f.stage, asCount(f.users)]));
  const visit = byStage.visit || 0;
  const lines = [
    `funnel (${cleanLabel(source)})${summary.empty ? " [empty]" : ""}`,
    `  ${"stage".padEnd(12)} ${"users".padStart(6)}  ${"of visit".padStart(8)}  drop-off`,
  ];
  let prev = null;
  for (const s of STAGES) {
    const n = byStage[s.id] || 0;
    const pct = visit ? `${Math.round((n / visit) * 100)}%` : "n/a";
    let drop = "";
    if (prev != null && prev > 0) drop = `-${prev - n}`;
    lines.push(`  ${s.label.padEnd(12)} ${String(n).padStart(6)}  ${pct.padStart(8)}  ${drop}`);
    prev = n;
  }
  const ns = summary.northStar || {};
  lines.push(`  north star: second_task ${asCount(ns.users)} (${Math.round(asRate(ns.rateFromVisit) * 100)}% of visits, ${Math.round(asRate(ns.rateFromFirstRun) * 100)}% of first tasks)`);
  const st7 = summary.st7 || {};
  lines.push(st7.rate == null
    ? `  ST7: n/a yet (${asCount(st7.immatureFirstTaskUsers)} first-task user(s) still inside 7d window, 0 eligible)`
    : `  ST7: ${asCount(st7.secondTask7dUsers)}/${asCount(st7.eligibleFirstTaskUsers)} = ${Math.round(asRate(st7.rate) * 100)}% (target >=30%, <15% mature = reconsider wedge)`);
  if (st7.qualifiedRate != null) lines.push(`  ST7 qualified: ${asCount(st7.qualifiedSecondTask7dUsers)}/${asCount(st7.qualifiedEligibleFirstTaskUsers ?? st7.eligibleFirstTaskUsers)} = ${Math.round(asRate(st7.qualifiedRate) * 100)}% (2nd qualified task within 7d; quotable ST7)`);
  const ce = summary.clientErrors || {};
  lines.push(`  client errors: ${asCount(ce.total)} from ${asCount(ce.users)} users (${ce.rateFromVisit == null ? "n/a" : Math.round(asRate(ce.rateFromVisit) * 100) + "% of visits"}) script ${asCount(ce.categories?.script_error)} / unhandled ${asCount(ce.categories?.unhandled_rejection)} / resource ${asCount(ce.categories?.resource_error)}`);
  if (summary.empty) lines.push("  no events measured yet: the funnel is empty, not zero-converting");
  return lines.join("\n");
}

try {
  const { events, summary, source, rejected } = await load(process.argv.slice(2));
  const computed = summary || aggregateMetrics(events);
  if (process.argv.includes("--json")) {
    const out = { source: cleanLabel(source), rejected: asCount(rejected), funnel: STAGES.map((s) => ({ stage: s.id, users: asCount((computed.funnel || []).find((f) => f.stage === s.id)?.users) })), northStar: computed.northStar ? { users: asCount(computed.northStar.users), rateFromVisit: asRate(computed.northStar.rateFromVisit), rateFromFirstRun: asRate(computed.northStar.rateFromFirstRun) } : null, clientErrors: computed.clientErrors ? { total: asCount(computed.clientErrors.total), users: asCount(computed.clientErrors.users), categories: { script_error: asCount(computed.clientErrors.categories?.script_error), unhandled_rejection: asCount(computed.clientErrors.categories?.unhandled_rejection), resource_error: asCount(computed.clientErrors.categories?.resource_error) }, rateFromVisit: computed.clientErrors.rateFromVisit == null ? null : asRate(computed.clientErrors.rateFromVisit) } : null, st7: computed.st7 ? { eligibleFirstTaskUsers: asCount(computed.st7.eligibleFirstTaskUsers), secondTask7dUsers: asCount(computed.st7.secondTask7dUsers), qualifiedEligibleFirstTaskUsers: asCount(computed.st7.qualifiedEligibleFirstTaskUsers), qualifiedSecondTask7dUsers: asCount(computed.st7.qualifiedSecondTask7dUsers), immatureFirstTaskUsers: asCount(computed.st7.immatureFirstTaskUsers), qualifiedImmatureFirstTaskUsers: asCount(computed.st7.qualifiedImmatureFirstTaskUsers), rate: computed.st7.rate == null ? null : asRate(computed.st7.rate), qualifiedRate: computed.st7.qualifiedRate == null ? null : asRate(computed.st7.qualifiedRate) } : null, empty: !!computed.empty };
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(table(computed, source) + (rejected ? `\n  ${asCount(rejected)} event(s) rejected by the allowlist sanitizer` : ""));
  }
  process.exitCode = computed.empty ? 2 : 0;
} catch (e) {
  console.error(`funnel: ${cleanLabel(e.message)}`);
  process.exitCode = 1;
}
