import test from "node:test";
import assert from "node:assert/strict";

const campaigns = await import("../src/lib/campaigns.ts");
const {
  briefFromRepo,
  normalizeBrief,
  generateAngles,
  angleSimilarity,
  anglesAreDistinct,
  buildAnglePrompt,
  parseAngleDrafts,
  mergeAngles,
  generateChannelAsset,
  generateChannelAssets,
  CHANNEL_IDS,
  scoreAgainstRubric,
  rankVariants,
  DEFAULT_QUOTA,
  normalizeQuota,
  emptyUsage,
  estimateTokens,
  checkQuota,
  recordUsage,
  quotaSnapshot,
  createCampaign,
  generateCampaignContent,
  campaignSummary,
  transitionAsset,
  allowedActions,
  markCampaignExported,
  exportBundle,
  exportJson,
  exportMarkdown,
} = campaigns;

/* ───────────────────────── fixtures ───────────────────────── */

const README = `# Megaphone

[![npm](https://img.shields.io/npm/v/megaphone.svg)](https://npmjs.com/package/megaphone)
[![build](https://github.com/acme/megaphone/actions/workflows/ci.yml/badge.svg)](https://github.com/acme/megaphone)

A tiny campaign engine for developers who hate marketing dashboards.

## Features

- Generates channel-native launch copy from a repo README
- Scores every variant against a strict anti-hype rubric
- Keeps a human approval queue before anything leaves the machine
- **Zero config** defaults that fit on one screen

## Install

\`\`\`bash
npm install megaphone
\`\`\`

## License

MIT
`;

const PACKAGE_JSON = JSON.stringify({
  name: "@acme/megaphone",
  description: "A tiny campaign engine for developers who hate marketing dashboards",
  scripts: { dev: "next dev", build: "next build", test: "node --test" },
  dependencies: { next: "16.4.6", react: "19.2.6" },
});

const brief = () =>
  normalizeBrief({
    name: "Winkit",
    tagline: "An agent workspace that runs local models without giving up your keys",
    audience: "developers",
    tone: "technical",
    capabilities: ["Multi-model router with failover", "Local-first secret vault", "Human approval queue for outbound assets"],
  });

/* ───────────────────────── 1. repo brief extraction ───────────────────────── */

test("briefFromRepo grounds name, tagline and capabilities in README + package.json", () => {
  const { brief: b, warnings } = briefFromRepo({ readme: README, packageJson: PACKAGE_JSON });
  assert.equal(b.name, "megaphone", "scoped package name is unwrapped");
  assert.match(b.tagline, /campaign engine/);
  const texts = b.capabilities.map((c) => c.text);
  assert.ok(texts.some((t) => /channel-native launch copy/i.test(t)), "feature bullet kept");
  assert.ok(texts.some((t) => /anti-hype rubric/i.test(t)), "second feature bullet kept");
  assert.ok(texts.some((t) => /npm workflows/i.test(t)), "package scripts become a grounded capability");
  assert.ok(texts.some((t) => /Built with/i.test(t)), "dependencies become a grounded capability");
  assert.ok(!texts.some((t) => /npm install megaphone/i.test(t)), "install commands are not capabilities");
  assert.ok(!texts.some((t) => /shields\.io|badge/i.test(t)), "badges are stripped");
  assert.ok(!texts.some((t) => /\*|`|\[.*\]\(.*\)/.test(t)), "markdown punctuation is cleaned");
  for (const c of b.capabilities) {
    assert.ok(["readme", "package.json", "user"].includes(c.source));
    assert.ok(c.evidence.length > 0);
  }
  assert.deepEqual(warnings, []);
});

test("briefFromRepo never invents capabilities and degrades safely", () => {
  const { brief: b, warnings } = briefFromRepo({ readme: "# Only a title\n\nJust a sentence about the project.\n" });
  assert.equal(b.name, "Only a title");
  assert.ok(b.capabilities.length <= 1, "nothing beyond the tagline is invented");
  assert.ok(b.capabilities.every((c) => /just a sentence|only a title/i.test(c.text)), "only text present in the file: " + JSON.stringify(b.capabilities));
  assert.ok(warnings.some((w) => /package\.json/i.test(w)));
  assert.ok(warnings.some((w) => /Thin brief|No feature bullets/i.test(w)));

  const empty = briefFromRepo({});
  assert.equal(empty.brief.name, "Untitled project");
  assert.deepEqual(empty.brief.capabilities, []);
  assert.ok(empty.warnings.length >= 2);

  const malformed = briefFromRepo({ packageJson: "{not json", readme: README });
  assert.equal(malformed.brief.name, "Megaphone", "README title still wins");
});

test("normalizeBrief trims, dedupes and caps hostile API input", () => {
  const b = normalizeBrief({
    name: "  X ".repeat(200),
    tagline: "t".repeat(1000),
    tone: "shouty",
    capabilities: ["  One  ", "One", "Two", 42, { text: "Three", source: "readme", evidence: "README" }, { text: "x".repeat(500) }],
  });
  assert.ok(b.name.length <= 80);
  assert.equal(b.tagline.length, 240);
  assert.equal(b.tone, "technical", "unknown tone falls back");
  assert.deepEqual(b.capabilities.map((c) => c.text).slice(0, 3), ["One", "Two", "Three"]);
  assert.ok(b.capabilities.every((c) => c.text.length <= 180));
  assert.equal(normalizeBrief(null).name, "Untitled project");
});

/* ───────────────────────── 2. angles & channel assets ───────────────────────── */

test("three positioning angles are genuinely distinct and evidence-backed", () => {
  const b = brief();
  const angles = generateAngles(b);
  assert.deepEqual(angles.map((a) => a.id), ["developer-technical", "speed-roi", "story-problem-first"]);
  assert.equal(new Set(angles.map((a) => a.hook)).size, 3, "hooks are all different");
  assert.equal(new Set(angles.map((a) => a.hook.split(" ")[0])).size >= 2, true, "openings differ");
  assert.ok(anglesAreDistinct(angles), "pairwise token overlap stays under the threshold");
  for (let i = 0; i < angles.length; i++) for (let j = i + 1; j < angles.length; j++) assert.ok(angleSimilarity(angles[i], angles[j]) <= 0.5);
  const known = new Set(b.capabilities.map((c) => c.text));
  for (const a of angles) for (const p of a.proof) assert.ok([...known].some((k) => p.includes(k.slice(0, 24))), "proof comes from the brief: " + p);
});

test("provider angle drafts are grounded, validated and merged with the template", () => {
  const b = brief();
  const prompt = buildAnglePrompt(b);
  assert.match(prompt, /ONLY allowed product facts/);
  assert.match(prompt, /developer-technical/);
  assert.match(prompt, /never invent numbers/i);

  const drafts = JSON.stringify([
    { id: "developer-technical", hook: "Winkit routes your models.", thesis: "Architecture first.", proof: ["Multi-model router with failover", "Made-up quantum backend"] },
    { id: "speed-roi", hook: "Ship the launch, not the spreadsheet.", thesis: "Outcome first.", proof: ["Local-first secret vault"] },
    { id: "story-problem-first", hook: "", thesis: "missing hook" },
    { id: "not-an-angle", hook: "x", thesis: "y", proof: [] },
  ]);
  const parsed = parseAngleDrafts(drafts, b);
  assert.equal(parsed.angles.length, 2);
  assert.deepEqual(parsed.angles[0].proof, ["Multi-model router with failover"], "invented proof is dropped, real proof is snapped to the brief");
  assert.ok(parsed.rejected.some((r) => /story-problem-first/.test(r)));
  assert.ok(parsed.rejected.some((r) => /unknown angle id/.test(r)));

  const merged = mergeAngles(generateAngles(b), parsed.angles);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].hook, "Winkit routes your models.");
  assert.equal(merged[2].id, "story-problem-first");
  assert.ok(merged[2].hook.length > 0, "template fills the rejected slot");

  assert.deepEqual(parseAngleDrafts("sorry, no json here", b).angles, []);
  assert.deepEqual(parseAngleDrafts('{"angles": []}', b).angles, []);
});

test("channel assets respect each channel's native shape", () => {
  const b = brief();
  const angle = generateAngles(b)[0];
  const assets = generateChannelAssets(b, angle);
  assert.deepEqual(assets.map((a) => a.channel), CHANNEL_IDS);
  const by = Object.fromEntries(assets.map((a) => [a.channel, a]));

  const hn = by["show-hn"];
  assert.ok(hn.title.startsWith("Show HN:"));
  assert.ok(hn.title.length <= 80, "HN title fits: " + hn.title.length);
  assert.ok(hn.body.includes("Hi HN,"));

  const thread = by["x-thread"].body.split(/\n\s*---\s*\n/).map((t) => t.trim()).filter(Boolean);
  assert.ok(thread.length >= 5);
  for (const t of thread) assert.ok(t.length <= 280, "tweet too long: " + t.length);

  const ph = by["product-hunt"].body.match(/\*\*Tagline \(≤60\):\*\*\s*(.*)/);
  assert.ok(ph && ph[1].length <= 60, "PH tagline fits");

  const reddit = by["reddit"].body;
  assert.match(reddit, /## How it works/);
  assert.match(reddit, /## Where it stops/);

  const video = by["demo-video"].body;
  assert.match(video, /0:00–0:06/);
  assert.match(video, /VO:/);

  assert.equal(generateChannelAsset(b, angle, "discord").channel, "discord");
});

test("generated assets keep placeholders explicit instead of inventing facts", () => {
  const b = brief();
  const angle = generateAngles(b)[0];
  const all = generateChannelAssets(b, angle).map((a) => a.body).join("\n");
  assert.match(all, /\[link\]|\[repo link\]|\[docs link\]/, "links stay bracketed");
  assert.match(all, /\[Add the real limitation/, "unknown limitations stay human-filled");
  assert.doesNotMatch(all, /\b\d+(?:\.\d+)?x faster\b/i, "no invented multiplier");
  assert.doesNotMatch(all, /\b\d+\s*%/, "no invented percentage");
});

/* ───────────────────────── 3. anti-hype rubric ───────────────────────── */

test("rubric punishes hype and rewards grounded specifics", () => {
  const b = brief();
  const grounded = "Winkit routes across your local models with failover, keeps keys in a local vault, and queues outbound copy for human approval.";
  const hyped = "Meet the revolutionary, game-changing AI-powered platform that will supercharge your workflow and unleash 10x seamless synergy!";
  const good = scoreAgainstRubric(grounded, b);
  const bad = scoreAgainstRubric(hyped, b);
  assert.ok(good.total > bad.total + 20, `expected a wide gap: ${good.total} vs ${bad.total}`);
  assert.ok(bad.issues.some((i) => i.kind === "hype"));
  assert.ok(bad.stats.hypeHits >= 5);
  assert.ok(bad.dimensions.integrity < good.dimensions.integrity);
  assert.equal(bad.pass, false);
  assert.ok(good.dimensions.evidence >= 70);
});

test("unverified numbers are flagged, brief-backed numbers are not", () => {
  const b = normalizeBrief({ name: "Meter", tagline: "Budgets you can see", capabilities: ["Cuts idle spend by 50%"] });
  const unverified = scoreAgainstRubric("Ship 10x faster and cut cost by 87% instantly.", b);
  assert.ok(unverified.stats.unverifiedClaims >= 2);
  assert.ok(unverified.issues.some((i) => i.kind === "unverified-claim" && i.severity === 3));
  const verified = scoreAgainstRubric("Cuts idle spend by 50% on the models you already run.", b);
  assert.equal(verified.stats.unverifiedClaims, 0, JSON.stringify(verified.issues));
});

test("rubric returns concrete hook improvements and dimension scores", () => {
  const b = brief();
  const r = scoreAgainstRubric("Introducing our seamless, world-class solution for everything. 5x faster!", b, { channel: "show-hn" });
  assert.equal(r.grade, "D");
  assert.equal(Object.keys(r.dimensions).length, 6);
  assert.ok(r.hookSuggestions.length >= 2);
  assert.ok(r.hookSuggestions.some((s) => s.includes("Winkit")));
  assert.ok(r.hookSuggestions.some((s) => /number you can defend|delete it/i.test(s)), "claim fix is specific");
  assert.ok(r.issues.length <= 12);
});

test("rankVariants puts the strongest variant first deterministically", () => {
  const b = brief();
  const ranked = rankVariants(
    [
      { id: "hype", text: "Revolutionary 10x magic platform, game-changing!" },
      { id: "grounded", text: "Winkit routes across local models with failover and keeps keys in a local vault." },
      { id: "thin", text: "A tool." },
    ],
    b,
    { channel: "landing-page" },
  );
  assert.equal(ranked[0].id, "grounded");
  assert.deepEqual(ranked.map((v) => v.rank), [1, 2, 3]);
  assert.ok(ranked[0].rubric.total >= ranked[1].rubric.total);
});

/* ───────────────────────── 4. quota ceiling enforcement ───────────────────────── */

test("quota hard-caps tokens and requests, boundary included", () => {
  const config = { maxTokens: 1000, maxRequests: 4, rateLimit: { requests: 10, windowMs: 60_000 } };
  let usage = emptyUsage();
  assert.equal(checkQuota(usage, config, { tokens: 400 }, 1000).allowed, true);
  usage = recordUsage(usage, { tokens: 400 }, 1000);
  assert.equal(checkQuota(usage, config, { tokens: 600 }, 1001).allowed, true, "exactly at the cap is allowed");
  const denied = checkQuota(usage, config, { tokens: 601 }, 1002);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "token-cap");
  assert.equal(denied.remaining.tokens, 600);

  usage = recordUsage(usage, { tokens: 0, requests: 3 }, 1003);
  assert.equal(checkQuota(usage, config, { requests: 1 }, 1004).allowed, false);
  assert.equal(checkQuota(usage, config, { requests: 1 }, 1004).reason, "request-cap");
});

test("quota sliding-window rate limit denies and reports retryAfterMs", () => {
  const config = { maxTokens: 1_000_000, maxRequests: 1000, rateLimit: { requests: 3, windowMs: 10_000 } };
  let usage = emptyUsage();
  for (let i = 0; i < 3; i++) usage = recordUsage(usage, { requests: 1 }, 1_000 + i);
  const limited = checkQuota(usage, config, { requests: 1 }, 5_000);
  assert.equal(limited.allowed, false);
  assert.equal(limited.reason, "rate-limit");
  assert.equal(limited.retryAfterMs, 6_000, "oldest event at 1000 + 10s window");
  assert.equal(checkQuota(usage, config, { requests: 1 }, 11_001).allowed, true, "window slides open");
});

test("recordUsage aggregates lifetime totals, prunes old events, and snapshot reports remaining", () => {
  let usage = emptyUsage();
  usage = recordUsage(usage, { requests: 1, tokens: 120 }, 10);
  usage = recordUsage(usage, { requests: 2, tokens: 80 }, 20);
  assert.equal(usage.requests, 3);
  assert.equal(usage.tokens, 200);
  const later = recordUsage(usage, { requests: 1, tokens: 5 }, 25 * 60 * 60_000);
  assert.equal(later.requests, 4, "lifetime requests are never pruned");
  assert.equal(later.events.length, 1, "day-old events are pruned from the window log");

  const snap = quotaSnapshot(usage, { maxTokens: 500, maxRequests: 10, rateLimit: { requests: 5, windowMs: 60_000 } }, 30);
  assert.equal(snap.tokensRemaining, 300);
  assert.equal(snap.requestsRemaining, 7);
  assert.equal(snap.rateUsed, 3);
  assert.equal(snap.rateRemaining, 2);
});

test("quota config normalizes hostile values and token estimates are monotonic", () => {
  const q = normalizeQuota({ maxTokens: -5, maxRequests: "12", rateLimit: { requests: 0, windowMs: -1 } });
  assert.equal(q.maxTokens, DEFAULT_QUOTA.maxTokens);
  assert.equal(q.maxRequests, 12);
  assert.equal(q.rateLimit, undefined);
  assert.equal(normalizeQuota(undefined).maxTokens, DEFAULT_QUOTA.maxTokens);
  assert.ok(estimateTokens("x".repeat(4000)) >= 1000);
  assert.ok(estimateTokens("a") >= 1);
});

test("campaign creation starts with a clean, configurable usage ledger", () => {
  const c = createCampaign({ brief: brief(), quota: { maxTokens: 1234 }, now: 1000 });
  assert.equal(c.usage.tokens, 0);
  assert.equal(c.usage.requests, 0);
  assert.equal(c.quota.maxTokens, 1234);
  assert.equal(c.quota.maxRequests, DEFAULT_QUOTA.maxRequests);
  assert.equal(c.status, "drafting");
  assert.match(c.id, /^cmp_/);
});

/* ───────────────────────── 5. approval-state transitions ───────────────────────── */

const draftAsset = () => ({
  id: "developer-technical:show-hn",
  channel: "show-hn",
  angleId: "developer-technical",
  title: "Show HN: Winkit",
  body: "Hi HN, I built Winkit.",
  format: "text",
  state: "draft",
  createdAt: 1,
  updatedAt: 1,
  history: [],
});

test("approval state machine is strict: no skipped steps, no re-export", () => {
  let a = draftAsset();
  assert.deepEqual(allowedActions(a.state), ["review", "edit"]);

  const skipped = transitionAsset(a, "approve", { at: 2 });
  assert.equal(skipped.ok, false);
  assert.match(skipped.error, /reviewed/i);
  assert.equal(skipped.asset.state, "draft");

  const reviewed = transitionAsset(a, "review", { at: 3, actor: "yaeger" });
  assert.equal(reviewed.ok, true);
  a = reviewed.asset;
  assert.equal(a.state, "reviewed");
  assert.equal(a.history.at(-1).from, "draft");
  assert.equal(a.history.at(-1).to, "reviewed");

  const earlyExport = transitionAsset(a, "export", { at: 4 });
  assert.equal(earlyExport.ok, false);
  assert.match(earlyExport.error, /approved/i);

  const approved = transitionAsset(a, "approve", { at: 5 });
  assert.equal(approved.ok, true);
  a = approved.asset;
  assert.equal(a.state, "approved");

  const exported = transitionAsset(a, "export", { at: 6 });
  assert.equal(exported.ok, true);
  a = exported.asset;
  assert.equal(a.state, "exported");
  assert.equal(a.history.length, 3);

  for (const action of ["edit", "reject", "export", "approve"]) {
    const locked = transitionAsset(a, action, { at: 7, patch: { body: "new" } });
    assert.equal(locked.ok, false, action + " must be locked after export");
  }
  assert.deepEqual(allowedActions(a.state), []);
});

test("reject returns to draft and edit invalidates prior review", () => {
  let a = transitionAsset(draftAsset(), "review", { at: 2 }).asset;
  a = transitionAsset(a, "approve", { at: 3 }).asset;
  const rejected = transitionAsset(a, "reject", { at: 4, note: "tone is off" });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.asset.state, "draft");
  assert.equal(rejected.asset.history.at(-1).note, "tone is off");

  let b = transitionAsset(draftAsset(), "review", { at: 2 }).asset;
  const noPatch = transitionAsset(b, "edit", { at: 3 });
  assert.equal(noPatch.ok, false);
  const same = transitionAsset(b, "edit", { at: 3, patch: { body: b.body } });
  assert.equal(same.ok, false);
  const edited = transitionAsset(b, "edit", { at: 4, patch: { title: "New title" } });
  assert.equal(edited.ok, true);
  assert.equal(edited.asset.state, "draft");
  assert.equal(edited.asset.title, "New title");
  assert.equal(edited.asset.history.at(-1).from, "reviewed");
});

/* ───────────────────────── 6. generated campaign + export formatting ───────────────────────── */

function generatedCampaign() {
  const c = createCampaign({ brief: brief(), now: 1000 });
  const { angles, assets } = generateCampaignContent(c.brief, { now: 2000 });
  return { ...c, angles, assets, updatedAt: 2000 };
}

test("generateCampaignContent builds 3 scored angles × 7 channels, all draft", () => {
  const c = generatedCampaign();
  assert.equal(c.angles.length, 3);
  assert.equal(c.assets.length, 21);
  assert.ok(c.assets.every((a) => a.state === "draft"));
  assert.deepEqual(c.angles.map((a) => a.rank), [1, 2, 3]);
  assert.equal(new Set(c.assets.map((a) => a.id)).size, 21);
  const summary = campaignSummary(c, 3000);
  assert.equal(summary.assets, 21);
  assert.equal(summary.channels, 7);
  assert.equal(summary.byState.draft, 21);
  assert.equal(summary.approvedOrExported, 0);
  assert.ok(summary.bestAngle.score >= 50);
});

test("export includes only human-approved assets and formats a complete bundle", () => {
  let c = generatedCampaign();
  const target = c.assets[0];
  const reviewed = transitionAsset(target, "review", { at: 3000, actor: "yaeger" });
  const approved = transitionAsset(reviewed.asset, "approve", { at: 3100, actor: "yaeger" });
  c = { ...c, assets: c.assets.map((a) => (a.id === target.id ? { ...approved.asset, rubric: a.rubric } : a)) };

  const md = exportBundle(c, "markdown", { exportedAt: 4000 });
  assert.equal(md.format, "markdown");
  assert.match(md.filename, /^winkit-launch\.md$/);
  assert.equal(md.included.length, 1);
  assert.equal(md.excluded, 20);
  assert.match(md.content, /^# Winkit — Launch Bundle/);
  assert.match(md.content, /human-approved only/);
  assert.match(md.content, /## Brief/);
  assert.match(md.content, /## Positioning angles/);
  assert.match(md.content, /Developer-Technical/);
  assert.match(md.content, /21 assets? left out|20 assets left out/);
  assert.match(md.content, /Nothing is ever posted automatically/);
  assert.doesNotMatch(md.content, /X \/ Twitter ·/, "unapproved channel asset bodies are absent");

  const json = exportBundle(c, "json", { exportedAt: 4000 });
  const parsed = JSON.parse(json.content);
  assert.equal(parsed.format, "winkit.campaign.launch-bundle");
  assert.equal(parsed.version, 1);
  assert.equal(parsed.assets.length, 1);
  assert.equal(parsed.assets[0].state, "approved");
  assert.equal(parsed.excluded.total, 20);
  assert.equal(parsed.safety.autoPosted, false);
  assert.equal(parsed.safety.humanApprovedOnly, true);
  assert.ok(Array.isArray(parsed.angles) && parsed.angles.length === 3);
  assert.ok(parsed.quota.snapshot.maxTokens > 0);

  const all = JSON.parse(exportJson(c, { includeUnapproved: true, exportedAt: 1 }));
  assert.equal(all.assets.length, 21);
  assert.equal(all.safety.humanApprovedOnly, false);
});

test("markCampaignExported locks approved assets and leaves drafts untouched", () => {
  let c = generatedCampaign();
  const target = c.assets[0];
  const approved = transitionAsset(transitionAsset(target, "review", { at: 2 }).asset, "approve", { at: 3 }).asset;
  c = { ...c, assets: c.assets.map((a) => (a.id === target.id ? { ...approved, rubric: a.rubric } : a)) };
  assert.equal(campaignSummary(c).status, "ready");

  const exported = markCampaignExported(c, 5000);
  assert.equal(exported.status, "exported");
  assert.equal(exported.exportedAt, 5000);
  assert.equal(exported.assets.find((a) => a.id === target.id).state, "exported");
  assert.equal(exported.assets.filter((a) => a.state === "draft").length, 20);
  assert.equal(campaignSummary(exported, 6000).byState.exported, 1);

  const md = exportMarkdown(exported, { exportedAt: 6000 });
  assert.match(md, /`exported`/);
  assert.doesNotMatch(md, /_Nothing approved yet/);
});

test("empty campaign export is honest and still well formed", () => {
  const c = createCampaign({ brief: brief(), now: 1 });
  const md = exportMarkdown(c, { exportedAt: 2 });
  assert.match(md, /No angles generated yet/);
  assert.match(md, /Nothing approved yet/);
  const json = JSON.parse(exportJson(c, { exportedAt: 2 }));
  assert.equal(json.assets.length, 0);
  assert.equal(json.excluded.total, 0);
  assert.equal(json.campaign.status, "drafting");
});

/* ───────────────────────── 7. route handlers end-to-end ───────────────────────── */

const rootRoute = await import("../src/app/api/campaigns/route.ts");
const idRoute = await import("../src/app/api/campaigns/[id]/route.ts");
const generateRoute = await import("../src/app/api/campaigns/[id]/generate/route.ts");
const assetRoute = await import("../src/app/api/campaigns/[id]/assets/[assetId]/route.ts");
const exportRoute = await import("../src/app/api/campaigns/[id]/export/route.ts");

// The daemon import in helpers.mjs loads .env.local; force the single-user
// "local" owner so route tests never need a session cookie.
process.env.WINKIT_REQUIRE_LOGIN = "0";

const jsonRequest = (url, method, body) => new Request("http://localhost" + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctxFor = (params) => ({ params: Promise.resolve(params) });
const readResponse = async (res) => ({ status: res.status, body: await res.json() });

test("campaign API: create, generate, approve, export is one auditable flow", async () => {
  const created = await readResponse(await rootRoute.POST(jsonRequest("/api/campaigns", "POST", { name: "Megaphone", audience: "developers", repo: { readme: README, packageJson: PACKAGE_JSON } })));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.campaign.id;
  assert.match(id, /^cmp_/);
  assert.ok(created.body.campaign.brief.capabilities.length >= 2, "repo-grounded brief");

  const generated = await readResponse(await generateRoute.POST(jsonRequest(`/api/campaigns/${id}/generate`, "POST", { mode: "template" }), ctxFor({ id })));
  assert.equal(generated.status, 200, JSON.stringify(generated.body));
  assert.equal(generated.body.engine, "template");
  assert.equal(generated.body.campaign.assets.length, 21);
  assert.equal(generated.body.campaign.usage.requests, 0, "template generation spends no quota");
  assert.equal(generated.body.campaign.assets[0].state, "draft");

  const assetId = generated.body.campaign.assets[0].id;
  const reviewed = await readResponse(await assetRoute.PATCH(jsonRequest(`/api/campaigns/${id}/assets/${assetId}`, "PATCH", { action: "review" }), ctxFor({ id, assetId })));
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  assert.equal(reviewed.body.asset.state, "reviewed");
  const approved = await readResponse(await assetRoute.PATCH(jsonRequest(`/api/campaigns/${id}/assets/${assetId}`, "PATCH", { action: "approve" }), ctxFor({ id, assetId })));
  assert.equal(approved.status, 200);
  assert.equal(approved.body.asset.state, "approved");

  const skipped = await readResponse(await assetRoute.PATCH(jsonRequest(`/api/campaigns/${id}/assets/${assetId}`, "PATCH", { action: "export" }), ctxFor({ id, assetId })));
  assert.equal(skipped.status, 409, "asset route refuses export");

  const preview = await readResponse(await exportRoute.POST(jsonRequest(`/api/campaigns/${id}/export`, "POST", { format: "markdown" }), ctxFor({ id })));
  assert.equal(preview.status, 200);
  assert.equal(preview.body.committed, false);
  assert.equal(preview.body.bundle.included.length, 1);

  const committed = await readResponse(await exportRoute.POST(jsonRequest(`/api/campaigns/${id}/export`, "POST", { format: "json", confirm: true }), ctxFor({ id })));
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  assert.equal(committed.body.committed, true);
  const parsed = JSON.parse(committed.body.bundle.content);
  assert.equal(parsed.assets.length, 1);
  assert.equal(parsed.assets[0].state, "exported");
  assert.equal(parsed.safety.autoPosted, false);
  assert.equal(committed.body.campaign.status, "exported");

  const again = await readResponse(await exportRoute.POST(jsonRequest(`/api/campaigns/${id}/export`, "POST", { format: "markdown", confirm: true }), ctxFor({ id })));
  assert.equal(again.status, 409, "nothing approved remains");

  const fetched = await readResponse(await idRoute.GET(jsonRequest(`/api/campaigns/${id}`, "GET"), ctxFor({ id })));
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.summary.byState.exported, 1);
});

test("campaign API: hard quota cap blocks a provider call before it happens", async () => {
  const created = await readResponse(await rootRoute.POST(jsonRequest("/api/campaigns", "POST", { brief: { name: "Capped", tagline: "Tiny quota", capabilities: ["Does one thing"] }, quota: { maxTokens: 10, maxRequests: 1, rateLimit: { requests: 1, windowMs: 60000 } } })));
  assert.equal(created.status, 201);
  const id = created.body.campaign.id;
  const blocked = await readResponse(await generateRoute.POST(jsonRequest(`/api/campaigns/${id}/generate`, "POST", { mode: "provider" }), ctxFor({ id })));
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /quota|limit/i);
  const fetched = await readResponse(await idRoute.GET(jsonRequest(`/api/campaigns/${id}`, "GET"), ctxFor({ id })));
  assert.equal(fetched.body.campaign.usage.tokens, 0, "blocked call spends nothing");
});

test("campaign API: bad input and missing campaigns return clean errors", async () => {
  const empty = await readResponse(await rootRoute.POST(jsonRequest("/api/campaigns", "POST", {})));
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /brief|README/i);

  const missing = await readResponse(await idRoute.GET(jsonRequest("/api/campaigns/cmp_nope", "GET"), ctxFor({ id: "cmp_nope" })));
  assert.equal(missing.status, 404);

  const malformed = await rootRoute.POST(new Request("http://localhost/api/campaigns", { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" }));
  assert.equal(malformed.status, 400);
});
