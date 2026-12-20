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
  const url = (argValue(argv, "--url") || "http://127.0.0.1:7777").replace(/\/+$/, "");
  const token = argValue(argv, "--token") || process.env.WINKIT_TOKEN;
  if (!token) throw new Error("--url needs a token: pass --token or set WINKIT_TOKEN");
  const res = await fetch(`${url}/metrics/summary`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`GET ${url}/metrics/summary -> HTTP ${res.status}`);
  const raw = await res.json();
  if (raw.funnel) return { summary: raw, source: `${url}/metrics/summary` };
  return { events: raw.events || [], source: `${url}/metrics/summary` };
}

function table(summary, source) {
  const byStage = Object.fromEntries((summary.funnel || []).map((f) => [f.stage, f.users]));
  const visit = byStage.visit || 0;
  const lines = [
    `funnel (${source})${summary.empty ? " [empty]" : ""}`,
    `  ${"stage".padEnd(12)} ${"users".padStart(6)}  ${"of visit".padStart(8)}  drop-off`,
  ];
  let prev = null;
  for (const s of STAGES) {
    const n = byStage[s.id] || 0;
    const pct = visit ? `${Math.round((n / visit) * 100)}%` : "n/a";
    const drop = prev == null ? "" : prev > 0 ? `-${prev - n}` : "";
    lines.push(`  ${s.label.padEnd(12)} ${String(n).padStart(6)}  ${pct.padStart(8)}  ${drop}`);
    prev = n;
  }
  const ns = summary.northStar || {};
  lines.push(`  north star: second_task ${ns.users ?? 0} (${Math.round((ns.rateFromVisit ?? 0) * 100)}% of visits, ${Math.round((ns.rateFromFirstRun ?? 0) * 100)}% of first tasks)`);
  if (summary.empty) lines.push("  no events measured yet: the funnel is empty, not zero-converting");
  return lines.join("\n");
}

try {
  const { events, summary, source, rejected } = await load(process.argv.slice(2));
  const computed = summary || aggregateMetrics(events);
  if (process.argv.includes("--json")) {
    const out = { source, rejected: rejected || 0, funnel: STAGES.map((s) => ({ stage: s.id, users: (computed.funnel || []).find((f) => f.stage === s.id)?.users ?? 0 })), northStar: computed.northStar || null, empty: !!computed.empty };
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(table(computed, source) + (rejected ? `\n  ${rejected} event(s) rejected by the allowlist sanitizer` : ""));
  }
  process.exitCode = computed.empty ? 2 : 0;
} catch (e) {
  console.error(`funnel: ${e.message}`);
  process.exitCode = 1;
}
