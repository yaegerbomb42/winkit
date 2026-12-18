#!/usr/bin/env node
/**
 * P0 gate probe: measure what can be measured on this machine right now
 * (Ollama detect, daemon health) and report the rest as unverified.
 *   node scripts/p0-gate.mjs [--json] [--ollama-url URL] [--daemon-url URL]
 * Exit 0 only on a live pass; fixture/unverified steps exit 1 honestly.
 */
import { evaluateP0Gate, formatP0Gate } from "../shared/p0-gate.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const json = args.includes("--json");
const ollamaUrl = opt("--ollama-url", "http://127.0.0.1:11434");
const daemonUrl = opt("--daemon-url", "http://127.0.0.1:7777");

async function timed(id, fn) {
  const t0 = performance.now();
  try { const detail = await fn(); return { id, ms: Math.round(performance.now() - t0), source: "live", detail }; }
  catch (e) { return { id, ms: null, error: String(e?.message || e) }; }
}
const probe = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r;
};

const timings = [];
const detect = await timed("detect", async () => {
  const r = await probe(`${ollamaUrl.replace(/\/$/, "")}/api/tags`);
  const j = await r.json().catch(() => ({}));
  const models = Array.isArray(j.models) ? j.models.length : 0;
  if (!models) throw new Error("Ollama reachable but no models installed");
  return `${models} model(s) installed`;
});
if (detect.ms != null) timings.push(detect);
const boot = await timed("boot", async () => { await probe(`${daemonUrl.replace(/\/$/, "")}/health`); return "daemon healthy"; });
if (boot.ms != null) timings.push(boot);

const result = evaluateP0Gate(timings);
const probes = [detect, boot].map(({ id, ms, detail, error }) => ({ id, ms, detail: detail ?? null, error: error ?? null }));
if (json) console.log(JSON.stringify({ ...result, probes }, null, 2));
else {
  console.log(formatP0Gate(result));
  for (const p of probes) console.log(`  probe ${p.id}: ${p.error ? "FAILED — " + p.error : p.detail}`);
  console.log("  landing/model/size/first-task need a real clean-machine browser run; not faked here.");
}
process.exit(result.livePass ? 0 : 1);
