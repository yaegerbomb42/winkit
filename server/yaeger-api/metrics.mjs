/* Minimal in-process metrics registry + Prometheus text rendering.
 *
 * No dependency and no background work: counters are plain numbers and gauges
 * are callbacks sampled when `/api/system/metrics` is scraped. The endpoint is
 * public by default (no secrets are exposed) and can be locked with
 * METRICS_TOKEN.
 */
import { logEvent } from "./log.mjs";

const counters = new Map();
const gauges = new Map();
const startedAt = Date.now();

function labelKey(name, labels) {
  const entries = Object.entries(labels || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return name;
  const body = entries.map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, "")}"`).join(",");
  return `${name}{${body}}`;
}

export function note(name, labels = {}, amount = 1) {
  const key = labelKey(name, labels);
  counters.set(key, (counters.get(key) || 0) + amount);
}

export function gauge(name, read, labels = {}) {
  gauges.set(labelKey(name, labels), read);
}

export function counterValue(name, labels = {}) {
  return counters.get(labelKey(name, labels)) || 0;
}

export function reset() {
  counters.clear();
  gauges.clear();
}

function escapeHelp(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
}

export function renderPrometheus(extraGauges = {}) {
  const lines = [];
  const groups = new Map();
  for (const [key, value] of counters) {
    const name = key.split("{")[0];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push([key, value]);
  }
  for (const [name, entries] of groups) {
    lines.push(`# HELP ${name} ${escapeHelp("yaeger-api counter")}`);
    lines.push(`# TYPE ${name} counter`);
    for (const [key, value] of entries) lines.push(`${key} ${value}`);
  }
  const allGauges = {
    ...Object.fromEntries([...gauges].map(([k, read]) => [k, safeRead(k, read)])),
    ...extraGauges,
  };
  for (const [key, value] of Object.entries(allGauges)) {
    const name = key.split("{")[0];
    lines.push(`# TYPE ${name} gauge`);
    lines.push(`${key} ${Number.isFinite(Number(value)) ? Number(value) : 0}`);
  }
  lines.push("# TYPE process_uptime_seconds gauge");
  lines.push(`process_uptime_seconds ${Math.round((Date.now() - startedAt) / 1000)}`);
  const mem = process.memoryUsage();
  lines.push("# TYPE process_resident_memory_bytes gauge");
  lines.push(`process_resident_memory_bytes ${mem.rss}`);
  lines.push("# TYPE nodejs_heap_used_bytes gauge");
  lines.push(`nodejs_heap_used_bytes ${mem.heapUsed}`);
  return `${lines.join("\n")}\n`;
}

function safeRead(name, read) {
  try {
    return typeof read === "function" ? read() : read;
  } catch (err) {
    logEvent("warn", "metrics.gauge_failed", { name, message: String(err?.message || err).slice(0, 120) });
    return 0;
  }
}

/** Convenience wrapper used by modules that only need to bump a counter. */
export const metrics = { note, gauge, counterValue, renderPrometheus, reset };
