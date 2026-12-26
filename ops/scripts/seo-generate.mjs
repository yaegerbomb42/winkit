#!/usr/bin/env node
/* Programmatic SEO generator: builds interlinked static pages from the real
   bundled provider catalog (assets/providers-catalog.json, models.dev MIT).
   Pages are generated at deploy time (see .github/workflows/deploy-vps.yml)
   so 10k+ HTML files never bloat git. Every factual claim on a page comes
   from catalog fields, is freshness-labeled with the catalog fetch date,
   and links back to primary sources (provider docs + models.dev). */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITE = "https://winkit.live";
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "x";
const safeHttps = (u) => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : null; } catch { return null; } };
const money = (v) => v == null ? "not listed" : v === 0 ? "$0 (free tier pricing in catalog)" : `$${Number(v).toFixed(v < 0.1 ? 4 : v < 10 ? 3 : 2)}`;
const ctxFmt = (v) => v ? `${Number(v).toLocaleString("en-US")} tokens` : "not listed";

const GUIDES = [
  ["visible-agent-trajectory", "Visible agent trajectory: why you should see every step", "An agent you cannot audit is an agent you cannot delegate to. A visible trajectory records each plan, tool call, model route, checkpoint and proof artifact in order, so a finished run can be replayed and verified instead of trusted. Winkit shows Plan, Work, Checkpoint and Proof as first-class stages, and replay reconstructs the run from its journal without re-executing anything. When an external action's outcome is unknown, the trajectory says UNCERTAIN rather than guessing — that honesty is what makes walk-away delegation safe."],
  ["agent-checkpoints-resume", "Agent checkpoints and resume without re-spending tokens", "Long agent runs fail in boring ways: tab closed, laptop asleep, provider rate limit. Checkpointing after every completed step — step index, notes, route, tokens spent — lets a run resume exactly where it stopped instead of re-executing (and re-paying for) finished work. The in-flight step at interruption is journaled UNCERTAIN and redone from the last checkpoint note, which keeps exactly-once semantics for external actions."],
  ["multi-context-management", "Multi-context management for token-efficient agents", "Stuffing hundreds of thousands of tokens into every turn is waste. Multi-context management plugs task, repo, docs, chat, tools, memory and web contexts in and out, deduplicates identical content globally, protects pinned recall, and compacts frequently in small steps under a hard per-turn cap. Originals stay lossless in swap; only summaries ride along. The result is the same recall at a fraction of the input tokens."],
  ["bring-your-own-api-key", "Bring your own API key: how BYO-key agents work", "A BYO-key agent runs on models you already pay for — or free tiers you already qualify for. You paste a provider key, the agent probes the provider's model list, and requests go directly to that provider. Keys should stay in your browser or encrypted vault, never ride cleartext HTTP, and never be sent to a host you did not pick. Winkit's picker covers hundreds of providers with honest free/trial/paid labels."],
  ["free-llm-api-providers-honest", "Free LLM APIs, honestly labeled: free vs trial vs no-API", "Not every 'free' tier is free API access. Some free web tiers exclude API usage entirely, some are time-boxed trials, and some free models are rate-limited but genuinely $0 per token. Honest labeling matters before you build a workflow on a tier that disappears. Winkit labels free, trial and paid per provider and model from catalog pricing, and routes around dead or exhausted providers instead of failing the run."],
  ["model-routing-many-providers", "Model routing across many providers in one agent", "One agent, many models: cheap fast models for classification and summaries, frontier models for planning and hard code, local models for private data. Intelligent routing picks per step based on cost, context, capability and availability, with circuit breakers and failover when a provider rate-limits or dies. You enable the providers; the agent manages the choice and shows its route in the trajectory."],
  ["mcp-tools-connectors-skills", "Self-managed tools, MCP servers, connectors and skills", "An agent platform should manage its own capabilities: install MCP servers, connect services, and load skills with explicit permissions, sandboxing, versioning and health checks. Each capability declares what it can touch; consequential actions ask first. Self-management means the agent proposes and maintains its toolset while you keep approval over anything destructive, external or spendy."],
  ["walk-away-agent-work", "Get work done without staying to watch", "The point of an agent is delegation: give it a task, a time budget — ten minutes, an hour, overnight, until done — and walk away. It works unattended, checkpoints as it goes, asks only for consequential actions, recovers from stalls, and delivers verified output or an honest UNCERTAIN. Watching the trajectory is optional, never required."],
  ["token-efficiency-agent-runs", "Token efficiency: why agent turns should not cost 200k tokens", "Harness overhead — giant system prompts, every tool schema, full history every turn — quietly dominates agent bills. Proof-minimal prompts for smoke tasks, preflight compaction under a hard cap, dedupe across contexts and frequent small compaction cut input tokens by multiples without losing recall. Measure provider-reported tokens on real runs; synthetic savings are not proof."],
  ["agent-approvals-safety", "Agent approvals: consequential actions ask first", "Deleting, sending, publishing, uploading, spending and paid inference are consequential: an agent should ask, with the exact action and diff shown, and never auto-retry an uncertain external action. Scoped, expiring approvals plus an auditable trajectory turn 'the agent did something' into 'here is exactly what happened, and here is where you approved it.'"],
  ["local-llm-ollama-agent", "Local LLM agents with Ollama: private, free, yours", "Running models locally with Ollama keeps data on your machine and inference at $0. Force a sane context window, pick a model sized to your hardware, and let the agent route private steps locally while cloud providers handle heavy lifting. Local-first with cloud coordination is the privacy-preserving default for an always-on agent."],
  ["agent-evaluation-cost-per-success", "Agent evaluation: cost per successful task, not benchmark score", "A model that scores 90% on isolated questions but fails halfway through a 100-step operation is less useful than an 85% model that consistently finishes. Winkit evaluates routes on whole tasks from real trajectories: probability of completing the entire task, retries required, ability to recover from errors, correctness of the final verified result, cost per successful task (all spend including failures, divided by verified successes), and time to successful completion. Sample sizes and confidence intervals are shown, small samples are shrunk toward a neutral prior, and routes with too little evidence say insufficient data instead of inventing precision. Benchmarks and catalog data are only a labeled cold-start prior; routing optimizes expected cost per verified success from your own runs."],
  ["choosing-agent-platform", "How to choose an agent platform: a checklist", "Judge an agent platform on: model choice (your providers, not theirs), visible trajectory and replay, checkpoint/resume correctness, context management and measured token efficiency, tool/MCP/connector permissions, approval honesty, and what happens when things fail. If it cannot show you what it did, resume where it stopped, and say UNCERTAIN when it does not know, it is a demo, not a platform."],
];

function layout({ title, desc, path, body, schema }) {
  const url = SITE + path;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | Winkit</title><meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:type" content="article"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}/og.png">
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g,"\\u003c")}</script>
<style>body{font-family:system-ui,sans-serif;background:#0b0b12;color:#e8e8f0;max-width:880px;margin:0 auto;padding:24px;line-height:1.6}a{color:#9db4ff}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #2a2a3a;padding:6px 8px;text-align:left}nav,footer{font-size:14px;color:#a0a0b8}.card{background:#14141f;border:1px solid #2a2a3a;border-radius:12px;padding:16px;margin:16px 0}</style></head>
<body><nav><a href="/">Winkit</a> · <a href="/seo/">Guides &amp; catalog</a> · <a href="/seo/providers/">Providers</a> · <a href="/seo/models/">Models</a> · <a href="/seo/guides/">Agent guides</a> · <a href="/seo/compare/">Comparisons</a> · <a href="/#providers">Add a provider</a></nav>
${body}
<footer><p>Winkit — one agent, many models, visible trajectory, checkpoints. Get work done without staying to watch. <a href="/">Open Winkit</a> · <a href="https://github.com/yaegerbomb42/winkit">Source</a></p></footer></body></html>`;
}
const crumbs = (items) => ({ "@type": "BreadcrumbList", itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + path })) });

/* Step 88: link-graph validation. Internal hrefs only; fragments/queries
   stripped; external links are citations, not graph edges. Orphans are
   known pages (except "/") with no inbound internal link. */
export function validateLinkGraph(linksByPage, knownPaths) {
  const known = new Set(knownPaths); const inbound = new Set();
  const broken = []; const brokenSeen = new Set(); let checked = 0;
  for (const [from, links] of Object.entries(linksByPage || {})) {
    for (const raw of links || []) {
      // Protocol-relative //host is external, not an internal edge.
      if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) continue;
      const to = raw.split("#")[0].split("?")[0] || "/";
      if (brokenSeen.has(`${from}\n${to}`)) continue;
      checked++;
      if (known.has(to)) { if (to !== from) inbound.add(to); }
      else { brokenSeen.add(`${from}\n${to}`); broken.push({ from, to }); }
    }
  }
  const orphans = [...known].filter((x) => x !== "/" && !inbound.has(x)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { checked, broken, orphans };
}
/* Step 88: sitemap submission is an honest dry-run plan. Google/Bing
   sitemap ping endpoints are deprecated; IndexNow needs a key file hosted
   on the domain plus owner go-ahead, so nothing is ever fake-submitted. */
export function submissionPlan({ sitemaps = null } = {}) {
  return { status: "not-submitted", sitemapIndex: `${SITE}/sitemap.xml`, chunks: sitemaps,
    robots: `${SITE}/robots.txt`,
    reason: "IndexNow submission requires a hosted key file and James's go-ahead; legacy sitemap ping endpoints are deprecated. Plan only — no request sent." };
}
const sitemapMeta = (u) => u === "/" ? ["daily", "1.0"]
  : u.startsWith("/legal/") ? ["yearly", "0.3"]
  : u.startsWith("/seo/guides/") ? ["monthly", "0.6"]
  : u.startsWith("/seo/compare/") ? ["weekly", "0.8"]
  : u.startsWith("/seo/providers/") ? ["weekly", "0.8"]
  : u.startsWith("/seo/models/") ? ["weekly", "0.7"] : ["weekly", "0.5"];

export function generate(catalog, outRoot) {
  const fetched = catalog.fetched || "unknown date";
  const providers = (catalog.providers || []).filter((p) => p && p.id && p.name);
  const urls = []; const pages = {}; const linksByPage = {};
  let written = 0, skipped = 0;
  let prev = {};
  try { prev = JSON.parse(readFileSync(join(outRoot, "seo-manifest.json"), "utf8")).pages || {}; } catch { prev = {}; }
  const writeIfChanged = (f, content) => {
    try { if (readFileSync(f, "utf8") === content) return false; } catch { /* absent */ }
    mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, content); return true;
  };
  const write = (path, html) => {
    const f = join(outRoot, path, "index.html");
    const hash = createHash("sha256").update(html).digest("hex");
    pages[path] = hash; urls.push(path);
    linksByPage[path] = [...html.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]);
    if (prev[path] === hash) {
      try {
        const onDisk = createHash("sha256").update(readFileSync(f)).digest("hex");
        if (onDisk === hash) { skipped++; return; }
      } catch { /* absent/corrupt: rewrite below */ }
    }
    mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, html); written++;
  };
  const freshness = `<p><small>Catalog data fetched ${esc(fetched)} from <a href="https://models.dev" rel="noopener">models.dev</a> (MIT). Prices are per 1M tokens as listed there and can change; verify on the provider's own pricing page before relying on them.</small></p>`;
  // Cross-provider model index by normalized model id tail.
  const byModel = new Map();
  for (const p of providers) for (const m of p.models || []) {
    const key = slug(String(m.id).split("/").pop());
    if (!byModel.has(key)) byModel.set(key, []);
    byModel.get(key).push({ p, m });
  }
  const pathMap = new Map(); const used = new Set();
  for (const p of providers) for (const m of p.models || []) {
    let base = `/seo/models/${slug(p.id)}/${slug(m.id)}/`, path = base, n = 2;
    while (used.has(path)) path = base.slice(0, -1) + "-" + (n++) + "/";
    used.add(path); pathMap.set(p.id + "\0" + m.id, path);
  }
  const modelPath = (p, m) => pathMap.get(p.id + "\0" + m.id);
  const provPath = (p) => `/seo/providers/${slug(p.id)}/`;
  const guideLinks = GUIDES.map(([s, t]) => `<li><a href="/seo/guides/${s}/">${esc(t)}</a></li>`).join("");

  for (const p of providers) {
    const models = [...(p.models || [])].sort((a, b) => (a.in ?? 1e9) - (b.in ?? 1e9));
    const free = models.filter((m) => m.in === 0 && m.out === 0);
    const maxCtx = models.reduce((a, m) => Math.max(a, m.ctx || 0), 0);
    const doc = safeHttps(p.doc), api = safeHttps(p.api);
    const rows = models.slice(0, 60).map((m) => `<tr><td><a href="${modelPath(p, m)}">${esc(m.name || m.id)}</a></td><td>${money(m.in)}</td><td>${money(m.out)}</td><td>${ctxFmt(m.ctx)}</td></tr>`).join("");
    const related = providers.filter((q) => q !== p && Math.abs((q.models || []).length - models.length) < 5).slice(0, 6)
      .map((q) => `<li><a href="${provPath(q)}">${esc(q.name)}</a> (${(q.models || []).length} models)</li>`).join("");
    write(provPath(p), layout({
      title: `${p.name} API models, pricing and how to use it in Winkit`,
      desc: `${p.name}: ${models.length} models in the Winkit catalog, ${free.length} listed at $0, largest context ${ctxFmt(maxCtx)}. Pricing, API base, key setup and sources.`,
      path: provPath(p),
      schema: { "@context": "https://schema.org", "@graph": [{ "@type": "Article", headline: `${p.name} in Winkit`, dateModified: fetched }, crumbs([["Winkit", "/"], ["Providers", "/seo/providers/"], [p.name, provPath(p)]])] },
      body: `<h1>${esc(p.name)} — models, pricing, and agent setup</h1>
<p>${esc(p.name)} offers ${models.length} model${models.length === 1 ? "" : "s"} in the Winkit provider catalog${free.length ? `, including ${free.length} listed at $0 per token` : ""}. Largest listed context window: ${ctxFmt(maxCtx)}. In Winkit, ${esc(p.name)} becomes one of the models your single agent can route to — cheap steps to cheap models, hard steps to frontier models, with the route visible in the trajectory.</p>
<div class="card"><h2>Connect ${esc(p.name)} in Winkit</h2><ol>
<li>Open <a href="/#providers">Winkit providers</a> and search “${esc(p.name)}”.</li>
<li>${doc ? `Get a key from the <a href="${doc}" rel="noopener">${esc(p.name)} documentation</a>.` : "Get a key from the provider."}${p.env?.length ? ` Environment variable name: <code>${esc(p.env[0])}</code>.` : ""}</li>
<li>Paste the key (masked), probe the live model list, and save. Keys stay in your browser/vault and go only to ${esc(p.name)}.</li>
${api ? `<li>API base: <code>${esc(api)}</code></li>` : ""}</ol></div>
<h2>${esc(p.name)} models by input price</h2><table><tr><th>Model</th><th>Input /1M</th><th>Output /1M</th><th>Context</th></tr>${rows}</table>
${models.length > 60 ? `<p>Showing the 60 cheapest of ${models.length} models in the table; every model page is linked below so none is orphaned from the link graph.</p><details><summary>All ${models.length} ${esc(p.name)} model pages</summary><ul>${models.slice(60).map((m) => `<li><a href="${modelPath(p, m)}">${esc(m.name || m.id)}</a></li>`).join("")}</ul></details>` : ""}
<h2>Agent evaluation scorecard</h2><p>Public trajectory evidence for ${esc(p.name)}: <b>insufficient data (n=0)</b> — Winkit does not publish invented completion rates. In the app, your own runs build a scorecard per provider/model: whole-task completion with confidence intervals, retries, error recovery, verified correctness, cost per successful task, and time to success. See <a href="/seo/guides/agent-evaluation-cost-per-success/">how Winkit evaluates agents</a>.</p>
<h2>Sources</h2><ul>${doc ? `<li><a href="${doc}" rel="noopener">${esc(p.name)} official documentation</a></li>` : ""}<li><a href="https://models.dev" rel="noopener">models.dev catalog</a> (MIT)</li></ul>${freshness}
<h2>Related providers</h2><ul>${related}</ul><h2>Agent guides</h2><ul>${guideLinks}</ul>`,
    }));
    for (const m of models) {
      const key = slug(String(m.id).split("/").pop());
      const alts = (byModel.get(key) || []).filter((x) => x.p !== p).sort((a, b) => (a.m.in ?? 1e9) - (b.m.in ?? 1e9)).slice(0, 10);
      const altRows = alts.map(({ p: q, m: n }) => `<tr><td><a href="${provPath(q)}">${esc(q.name)}</a></td><td><a href="${modelPath(q, n)}">${esc(n.name || n.id)}</a></td><td>${money(n.in)}</td><td>${money(n.out)}</td><td>${ctxFmt(n.ctx)}</td></tr>`).join("");
      const siblings = models.filter((n) => n !== m).slice(0, 8).map((n) => `<li><a href="${modelPath(p, n)}">${esc(n.name || n.id)}</a> — in ${money(n.in)}, out ${money(n.out)}</li>`).join("");
      const costEx = m.in != null && m.out != null ? `<p>Example cost at listed prices: a step using 10,000 input and 2,000 output tokens costs about $${((10000 * m.in + 2000 * m.out) / 1e6).toFixed(4)}; 100 such steps cost about $${((100 * (10000 * m.in + 2000 * m.out)) / 1e6).toFixed(2)}. Winkit's multi-context management and per-turn caps exist to keep real steps far below naive full-history sizes.</p>` : "";
      write(modelPath(p, m), layout({
        title: `${m.name || m.id} on ${p.name}: pricing, context, agent use`,
        desc: `${m.name || m.id} via ${p.name}: input ${money(m.in)}/1M, output ${money(m.out)}/1M, context ${ctxFmt(m.ctx)}. Compare the same model across providers and use it in Winkit.`,
        path: modelPath(p, m),
        schema: { "@context": "https://schema.org", "@graph": [{ "@type": "Article", headline: `${m.name || m.id} on ${p.name}`, dateModified: fetched }, crumbs([["Winkit", "/"], ["Providers", "/seo/providers/"], [p.name, provPath(p)], [m.name || m.id, modelPath(p, m)]])] },
        body: `<h1>${esc(m.name || m.id)} on ${esc(p.name)}</h1>
<p><code>${esc(m.id)}</code> served by <a href="${provPath(p)}">${esc(p.name)}</a>. Input ${money(m.in)} per 1M tokens, output ${money(m.out)} per 1M tokens, context window ${ctxFmt(m.ctx)}. In Winkit this model is one route your agent can choose per step, with checkpoints and a visible trajectory around every call.</p>${costEx}
<div class="card"><h2>Use it in Winkit</h2><p>Open <a href="/#providers">providers</a>, connect <a href="${provPath(p)}">${esc(p.name)}</a>, pick <code>${esc(m.id)}</code>, then give the agent a task and a time budget. It routes, checkpoints and proves the work; you do not stay to watch.</p></div>
${alts.length ? `<h2>Same model at other providers</h2><table><tr><th>Provider</th><th>Model</th><th>Input /1M</th><th>Output /1M</th><th>Context</th></tr>${altRows}</table><p>Routing across providers protects a run from one provider's rate limits or outage; Winkit fails over instead of failing the task.</p>` : ""}
<h2>Agent evaluation scorecard</h2><p>Public trajectory evidence for ${esc(m.name || m.id)} on ${esc(p.name)}: <b>insufficient data (n=0)</b>. Benchmark scores do not predict finishing a 100-step task; Winkit routes by expected cost per successful task measured on real runs, with sample sizes shown. Methodology: <a href="/seo/guides/agent-evaluation-cost-per-success/">cost per successful task</a>.</p>
<h2>More from ${esc(p.name)}</h2><ul>${siblings}</ul>
<h2>Sources</h2><ul>${doc ? `<li><a href="${doc}" rel="noopener">${esc(p.name)} official documentation</a></li>` : ""}<li><a href="https://models.dev" rel="noopener">models.dev catalog</a> (MIT)</li></ul>${freshness}
<h2>Agent guides</h2><ul>${GUIDES.slice(0,4).map(([s2,t2])=>`<li><a href="/seo/guides/${s2}/">${esc(t2)}</a></li>`).join("")}</ul>`,
      }));
    }
  }

  for (const [s, t, text] of GUIDES) write(`/seo/guides/${s}/`, layout({
    title: t, desc: text.slice(0, 155), path: `/seo/guides/${s}/`,
    schema: { "@context": "https://schema.org", "@graph": [{ "@type": "Article", headline: t }, crumbs([["Winkit", "/"], ["Guides", "/seo/guides/"], [t, `/seo/guides/${s}/`]])] },
    body: `<h1>${esc(t)}</h1><p>${esc(text)}</p><div class="card"><h2>Try it in Winkit</h2><p><a href="/">Open Winkit</a>, <a href="/#providers">connect a provider</a> from ${providers.length} in the catalog, and give the agent real work with a deadline. Browse <a href="/seo/providers/">providers</a>, <a href="/seo/models/">models</a> and <a href="/seo/compare/">comparisons</a>.</p></div><h2>More guides</h2><ul>${guideLinks}</ul>`,
  }));

  const allModels = providers.flatMap((p) => (p.models || []).map((m) => ({ p, m })));
  const compare = (s, t, desc, rows) => write(`/seo/compare/${s}/`, layout({
    title: t, desc, path: `/seo/compare/${s}/`,
    schema: { "@context": "https://schema.org", "@graph": [{ "@type": "Article", headline: t, dateModified: fetched }, crumbs([["Winkit", "/"], ["Comparisons", "/seo/compare/"], [t, `/seo/compare/${s}/`]])] },
    body: `<h1>${esc(t)}</h1><p>${esc(desc)}</p><table><tr><th>Model</th><th>Provider</th><th>Input /1M</th><th>Output /1M</th><th>Context</th></tr>${rows}</table>${freshness}<h2>Agent guides</h2><ul>${guideLinks}</ul>`,
  }));
  const row = ({ p, m }) => `<tr><td><a href="${modelPath(p, m)}">${esc(m.name || m.id)}</a></td><td><a href="${provPath(p)}">${esc(p.name)}</a></td><td>${money(m.in)}</td><td>${money(m.out)}</td><td>${ctxFmt(m.ctx)}</td></tr>`;
  compare("cheapest-llm-apis", "Cheapest LLM APIs by input price", "The lowest listed input prices across the Winkit catalog, for routing cheap agent steps cheaply.", [...allModels].filter((x) => x.m.in != null && x.m.in > 0).sort((a, b) => a.m.in - b.m.in).slice(0, 50).map(row).join(""));
  compare("free-llm-apis", "Free LLM APIs listed at $0 per token", "Models listed at $0 input and output in the catalog. Rate limits and trial terms still apply — verify with the provider.", allModels.filter((x) => x.m.in === 0 && x.m.out === 0).slice(0, 80).map(row).join(""));
  compare("largest-context-models", "Largest context window models", "The biggest listed context windows, for agents that must hold large repos or document sets.", [...allModels].sort((a, b) => (b.m.ctx || 0) - (a.m.ctx || 0)).slice(0, 50).map(row).join(""));
  compare("providers-by-model-count", "LLM providers by model count", "Providers ranked by catalog size.", [...providers].sort((a, b) => (b.models || []).length - (a.models || []).length).slice(0, 50).map((p) => `<tr><td><a href="${provPath(p)}">${esc(p.name)}</a></td><td>${(p.models || []).length} models</td><td colspan="3">${(p.models || []).filter((m) => m.in === 0).length} listed free</td></tr>`).join(""));

  const hub = (path, t, desc, body) => write(path, layout({ title: t, desc, path, schema: { "@context": "https://schema.org", "@type": "CollectionPage", name: t }, body }));
  hub("/seo/", "Winkit catalog and agent guides", `${providers.length} providers, ${allModels.length} models, agent guides and comparisons.`, `<h1>Winkit catalog and agent guides</h1><p>One agent, many models. Browse <a href="/seo/providers/">${providers.length} providers</a>, <a href="/seo/models/">${allModels.length} models</a>, <a href="/seo/compare/">comparisons</a> and guides:</p><ul>${guideLinks}</ul>${freshness}`);
  hub("/seo/providers/", "All LLM providers in Winkit", `All ${providers.length} providers with model counts and pricing.`, `<h1>All providers</h1><ul>${providers.map((p) => `<li><a href="${provPath(p)}">${esc(p.name)}</a> — ${(p.models || []).length} models</li>`).join("")}</ul>${freshness}`);
  hub("/seo/models/", "LLM models in Winkit", `${allModels.length} models across ${providers.length} providers.`, `<h1>Models</h1><p>${allModels.length} models. Start with <a href="/seo/compare/cheapest-llm-apis/">cheapest</a>, <a href="/seo/compare/free-llm-apis/">free</a> or <a href="/seo/compare/largest-context-models/">largest context</a>, or browse by <a href="/seo/providers/">provider</a>.</p>${freshness}`);
  hub("/seo/guides/", "Agent guides", "Guides on trajectories, checkpoints, contexts, routing, tools and approvals.", `<h1>Agent guides</h1><ul>${guideLinks}</ul>`);
  hub("/seo/compare/", "LLM comparisons", "Cheapest, free, largest-context and provider-size comparisons from real catalog data.", `<h1>Comparisons</h1><ul><li><a href="/seo/compare/cheapest-llm-apis/">Cheapest LLM APIs</a></li><li><a href="/seo/compare/free-llm-apis/">Free LLM APIs</a></li><li><a href="/seo/compare/largest-context-models/">Largest context models</a></li><li><a href="/seo/compare/providers-by-model-count/">Providers by model count</a></li></ul>${freshness}`);

  // Prune pages the previous manifest generated that no longer exist.
  // Manifest is untrusted input: only strict /seo/.../ paths may delete.
  let removed = 0;
  for (const old of Object.keys(prev)) {
    if (pages[old] || !/^\/seo\/[a-z0-9/_-]+\/$/.test(old)) continue;
    rmSync(join(outRoot, old, "index.html"), { force: true }); removed++;
  }
  // Sitemap index + chunks (<=5000 URLs each), with honest lastmod
  // (catalog fetch date only when it is a real YYYY-MM-DD date).
  const all = ["/", "/welcome/", "/start/", "/stream/", "/about/", "/pricing/", "/faq/", "/contact/", "/byok/", "/local-agent/", "/security/", "/docs/", "/why/", "/legal/privacy.html", "/legal/terms.html", "/legal/aup.html", "/status.html", ...urls];
  const lastmod = /^\d{4}-\d{2}-\d{2}$/.test(fetched)
    && !Number.isNaN(Date.parse(`${fetched}T00:00:00Z`))
    && new Date(`${fetched}T00:00:00Z`).toISOString().slice(0, 10) === fetched
    ? fetched : null;
  const chunks = [];
  for (let i = 0; i < all.length; i += 5000) chunks.push(all.slice(i, i + 5000));
  mkdirSync(join(outRoot, "sitemaps"), { recursive: true });
  chunks.forEach((c, i) => writeIfChanged(join(outRoot, "sitemaps", `sitemap-${i}.xml`),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${c.map((u) => { const [freq, pri] = sitemapMeta(u); return `  <url><loc>${SITE}${u}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}<changefreq>${freq}</changefreq><priority>${pri}</priority></url>`; }).join("\n")}\n</urlset>\n`));
  // Prune stale chunks from a previously larger sitemap.
  try {
    for (const name of readdirSync(join(outRoot, "sitemaps"))) {
      const m = /^sitemap-(\d+)\.xml$/.exec(name);
      if (m && Number(m[1]) >= chunks.length) {
        rmSync(join(outRoot, "sitemaps", name), { force: true });
      }
    }
  } catch { /* sitemaps dir just created above */ }
  writeIfChanged(join(outRoot, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${chunks.map((_, i) => `  <sitemap><loc>${SITE}/sitemaps/sitemap-${i}.xml</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</sitemap>`).join("\n")}\n</sitemapindex>\n`);
  writeIfChanged(join(outRoot, "seo-manifest.json"),
    JSON.stringify({ version: 1, generatedFrom: fetched, pages }, null, 1) + "\n");
  const linkGraph = validateLinkGraph(linksByPage, all);
  return { pages: urls.length, providers: providers.length, models: allModels.length, sitemaps: chunks.length,
    written, skipped, removed,
    linkGraph: { checked: linkGraph.checked, broken: linkGraph.broken.slice(0, 50), brokenCount: linkGraph.broken.length,
      orphans: linkGraph.orphans.slice(0, 50), orphanCount: linkGraph.orphans.length } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--submit-plan")) { console.log(JSON.stringify(submissionPlan(), null, 1)); }
  else {
    const catalog = JSON.parse(readFileSync(join(ROOT, "assets/providers-catalog.json"), "utf8"));
    console.log(JSON.stringify(generate(catalog, ROOT)));
  }
}
