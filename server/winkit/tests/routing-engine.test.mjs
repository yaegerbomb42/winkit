import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { daemon, tmp } from './helpers.mjs';
import { ProviderHealth, quotaOverrides, retryDelay } from '../shared/provider-health.mjs';
import { tasks, models, replay, settings } from './routing-workload.mjs';
import * as mr from '../src/lib/modelRouter.ts';
import { resolveBrainRoute } from '../src/lib/agent.ts';
import { PROVIDER_DEFAULTS, validateCatalog } from '../src/lib/providers/detect.ts';

// Offline proxy: threshold satisfaction, not model accuracy. Latencies are
// fixed scenario assumptions (header overhead + generated tokens / throughput).
const lanes = {
  pro: { level: 3, header: 900, tps: 40 },
  active: { level: 2, header: 500, tps: 65 },
  local: { level: 1, header: 100, tps: 30 },
};
function evaluate(rows) {
  let usd = 0, labels = 0, adequate = 0, ms = 0;
  for (const [i, task] of tasks.entries()) {
    const [tier, id] = rows[i];
    const lane = lanes[id];
    labels += Number(tier === task.label);
    adequate += Number(lane.level >= ({ pro: 3, standard: 2, grunt: 1, compactor: 1 })[task.label]);
    if (id !== 'local') usd += mr.costForTokens(task, mr.listPriceForModel(models[id]));
    ms += lane.header + 1000 * task.outputTokens / lane.tps;
  }
  return { usd: +usd.toFixed(5), labels, adequate, meanMs: Math.round(ms / rows.length) };
}

test('60 task replay: frozen fe7d0cf vs all-pro vs live resolver', () => {
  const baseline = JSON.parse(readFileSync(new URL('routing-baseline.json', import.meta.url)));
  const allPro = evaluate(tasks.map(() => ['pro', 'pro']));
  const original = evaluate(baseline);
  const rows = replay(resolveBrainRoute);
  const engine = evaluate(rows);
  console.table({ allPro, original, engine });
  assert.equal(tasks.length, 60);
  assert.equal(original.labels, 52);
  assert.ok(engine.labels >= 57 && engine.labels > original.labels);
  assert.equal(engine.adequate, allPro.adequate);
  // Pillar-2 target restored 2026-12-22: quality saturates above the tier
  // floor in selectRoleModel, so standard work stays on the adequate
  // mid-tier lane instead of drifting to pro (was 28 pro / 2 active,
  // usd 5.57812 = 66% of allPro 8.49285). Labels/adequate must not drop.
  assert.equal(engine.labels, 60);
  assert.ok(engine.usd < 0.6 * allPro.usd,
    `engine usd ${engine.usd} must be <60% of allPro ${allPro.usd}`);
  assert.equal(rows.filter(([, id]) => id === 'local').length, 30);
});

test('cost and retry probability, confidence, tier floors and pins', () => {
  const ref = { profileId: 'active', model: models.active };
  const e = mr.routeEstimate(ref, settings.profiles.active, 'standard', { contextTokens: 1000, outputTokens: 200, success: 0.5 });
  assert.equal(e.expected, 0.012);
  const start = mr.newEscalationState('grunt');
  const one = mr.escalationStep(start, 'test-fail', 0.9);
  assert.equal(one.moved, false);
  const two = mr.escalationStep(one.state, 'test-fail', 0.9);
  assert.equal(two.state.tier, 'standard');
  assert.match(two.reason, /test-fail.*grunt→standard/);
  assert.equal(mr.escalationStep(start, 'test-fail', 0.4).moved, true);
  const opts = { prompt: 'Run the tests', escalationTier: two.state.tier };
  const next = resolveBrainRoute(settings, opts);
  assert.equal(next.primary.profileId, 'active');
  assert.doesNotMatch(mr.routingDecisionLine(next.decision), /router:|escalated|tier/); // internals hidden, reasons stay in log
  assert.match(next.decision.reasons.join(' '), /escalated floor/);
  const pinned = resolveBrainRoute({ ...settings, routing: { strategy: 'priority', priority: [], fallback: [], tiers: { worker: { profileId: 'local', model: models.local } } } }, opts);
  assert.equal(pinned.primary.profileId, 'local');
  assert.ok(mr.isFreeModel({ model: 'openrouter/free' }));
  assert.equal(mr.isFreeModel({ model: 'not-free' }, { baseUrl: 'https://localhost.example' }), false);
});

test('rolling RPM, UTC RPD, failed attempts, HTTP-date and single half-open probe', () => {
  let now = 0;
  const lane = { baseUrl: 'https://openrouter.ai/api/v1', profileId: 'a' };
  const controller = new ProviderHealth(new Map(), () => now);
  const take = () => controller.reserve(lane, 'openrouter/free');
  for (let i = 0; i < 50; i++) {
    if (i && i % 20 === 0) {
      assert.equal(controller.reserve({ ...lane, profileId: 'b' }, 'other:free'), null);
      now += 60_000;
    }
    take()(400);
  }
  now += 60_000;
  assert.equal(take(), null);
  now = 86_400_000;
  const delay = retryDelay(new Date(now + 120000).toUTCString(), now);
  assert.equal(delay, 120000);
  take()(429, delay);
  now += delay - 1;
  assert.equal(take(), null);
  now++;
  const probe = take();
  assert.equal(take(), null);
  probe(200);
  take()(402);
  assert.equal(take(), null);
  assert.equal(quotaOverrides('{"h":{"rpm":1,"rpd":2},"bad":{"rpm":-1}}').size, 1);
});

const candidate = (profileId, model) => ({ profileId, model, protocol: 'openai-chat', baseUrl: `https://${profileId}.example/v1` });
async function storm(status, n, fallback = true) {
  const first = candidate('limited', 'bad-model');
  const candidates = [first, candidate('limited', 'bad-model-2'), ...(fallback ? [candidate('healthy', 'working')] : [])];
  const w = { id: 'quota', work: tmp('wk-storm-') };
  const real = globalThis.fetch;
  let blocked = 0, healthy = 0;
  globalThis.fetch = async (url, opts) => {
    assert.equal(opts.redirect, 'manual');
    if (url.includes('limited.example')) {
      blocked++;
      return new Response('model_not_found PRIVATE_PROVIDER_BODY', { status, headers: { 'retry-after': '90' } });
    }
    healthy++;
    return Response.json({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] });
  };
  try {
    for (let i = 0; i < n; i++) {
      const res = { on() {}, writeHead(s) { this.status = s; }, end(b) { this.body = String(b); } };
      const routing = { strategy: 'fallback', candidates, health: {}, maxAttempts: 3 };
      await daemon.gatewayMessages({}, res, { model: 'claude-sonnet-4', messages: [{ role: 'user', content: 'test' }], max_tokens: 100 }, { ...first, routing }, w);
      assert.equal(res.status, fallback ? 200 : status);
      assert.doesNotMatch(res.body + JSON.stringify(w.routeOutcomes), /PRIVATE_PROVIDER_BODY/);
    }
  } finally { globalThis.fetch = real; }
  return [blocked, healthy];
}
test('real gateway: 100 requests, one 429; no 402 storm, body leaks or redirect follow', async () => {
  assert.deepEqual(await storm(429, 100), [1, 100]);
  assert.deepEqual(await storm(402, 10), [1, 10]);
  assert.deepEqual(await storm(429, 10, false), [1, 0]);
  assert.deepEqual(await storm(307, 5), [1, 5]);
});
test('catalog rejects retired IDs; dead model failures quarantine only that ID', async () => {
  const old = { ...PROVIDER_DEFAULTS.find(p => p.id === 'cerebras'), models: ['llama-3.3-70b'], model: 'llama-3.3-70b' };
  assert.throws(() => validateCatalog([old]), /Invalid provider/);
  assert.deepEqual(await storm(404, 5), [2, 5]);
});

test('single recorder: duplicates in a batch, concurrent commits, eviction, unknown economics and cache', async () => {
  mr.clearUsageTurns();
  const usage = { id: 'same', model: models.active, inputTokens: 1000, cacheReadTokens: 500, outputTokens: 200 };
  const snap = mr.snapshotTurnEconomics(usage, models.pro);
  assert.equal(snap.costUsd, mr.turnCost(usage));
  mr.recordUsageTurn(Array(100).fill(snap));
  assert.equal(mr.getUsageTurns().length, 1);
  const results = await Promise.all(Array.from({ length: 100 }, () => mr.commitUsage({ ...snap, id: 'race' })));
  assert.equal(results.filter(Boolean).length, 1);
  const unknown = mr.snapshotTurnEconomics({ ...usage, model: 'unknown', id: 'unknown' }, models.pro);
  const report = mr.summarizeSavings([unknown, snap, snap]);
  assert.equal(report.excluded, 1);
  assert.equal(report.turns, 2); // unknown turns count as turns, excluded from $ totals
  assert.equal(mr.savingsForTurn(unknown).saved, null);
  mr.recordUsageTurn(Array.from({ length: mr.USAGE_LEDGER_MAX }, (_, i) => ({ ...snap, id: `new-${i}` })));
  assert.equal(await mr.commitUsage(snap), false);
  assert.equal(mr.getUsageTurns().some(t => t.id === 'same'), false);
});

test('measured routing requires eligible user evidence, opt-in and actual dispatch order', () => {
  mr.clearRouteOutcomes();
  const opts = { prompt: 'Fix a typo', contextTokens: 1000 };
  const enabled = { ...settings, routing: { strategy: 'priority', priority: [], fallback: [], learnedOptIn: true } };
  const { taskKind } = resolveBrainRoute(settings, opts);
  for (let i = 0; i < 10; i++) {
    const attemptId = `rating-${i}`;
    mr.recordRouteOutcomes([{ attemptId, model: models.active, profileId: 'active', taskKind, capabilityTier: 'vision-native',
      runId: 'rated', terminalStream: 'completed', attribution: 'known', outcome: 'unknown' }]);
    assert.equal(mr.rateCompletedAttempt(attemptId, true), true);
    assert.equal(mr.rateCompletedAttempt(attemptId, false), false);
    if (i < 9) assert.equal(resolveBrainRoute(enabled, opts).primary.profileId, 'local');
  }
  assert.equal(resolveBrainRoute(settings, opts).primary.profileId, 'local');
  const route = resolveBrainRoute(enabled, opts);
  assert.equal(route.primary.profileId, 'active');
  assert.deepEqual(route.routing.priority[0], route.primary);
  assert.equal(resolveBrainRoute({ ...enabled, routing: { ...enabled.routing, reliabilityFloor: 0.99 } }, opts).primary.profileId, 'local');
  mr.clearRouteOutcomes();
});

test('step56: auth/timeout failures open the circuit; request errors and client aborts do not', () => {
  const cand = { baseUrl: 'https://api.example.com/v1', profileId: 'a' };
  for (const [status, cooldown] of [[401, 60_000], [403, 60_000], [408, 5_000], [425, 5_000]]) {
    let now = 0;
    const h = new ProviderHealth(new Map(), () => now);
    h.reserve(cand, 'm')(status);
    assert.equal(h.reserve(cand, 'm'), null, `${status} must open the circuit`);
    now += cooldown - 1;
    assert.equal(h.reserve(cand, 'm'), null, `${status} cooldown not yet elapsed`);
    now += 1;
    const probe = h.reserve(cand, 'm');
    assert.ok(probe, `${status} half-open probe after cooldown`);
    assert.equal(h.reserve(cand, 'm'), null, 'single half-open probe');
    probe(200);
    assert.ok(h.reserve(cand, 'm'), 'probe success closes the circuit');
  }
  // Request-shaped errors are not provider-health evidence: no lane circuit
  // (a rejected model id is quarantined per-model via the dead map instead).
  for (const status of [400, 404, 422, 499]) {
    const h = new ProviderHealth(new Map(), () => 0);
    h.reserve(cand, 'm')(status);
    assert.ok(h.reserve(cand, 'm'), `${status} must not open the lane circuit`);
  }
  // An unknown/non-finite status is an UNCERTAIN transport outcome, never a
  // silent pass that re-hammers the provider on the next request.
  for (const status of [undefined, NaN, null]) {
    let now = 0;
    const h = new ProviderHealth(new Map(), () => now);
    h.reserve(cand, 'm')(status);
    assert.equal(h.reserve(cand, 'm'), null, `status ${String(status)} must open the circuit`);
    now += 5_000;
    assert.ok(h.reserve(cand, 'm'), 'probe after unknown-status cooldown');
  }
});

test('step56: an unsettled half-open probe lease expires instead of wedging the lane', () => {
  const cand = { baseUrl: 'https://api.example.com/v1', profileId: 'a' };
  let now = 0;
  const h = new ProviderHealth(new Map(), () => now);
  h.reserve(cand, 'm')(500);
  now += 5_000;
  const stale = h.reserve(cand, 'm');
  assert.ok(stale, 'half-open probe taken');
  assert.equal(h.reserve(cand, 'm'), null, 'probe is single-flight while its lease is live');
  now += 180_000;
  const probe = h.reserve(cand, 'm');
  assert.ok(probe, 'expired probe lease admits a fresh probe');
  assert.equal(h.reserve(cand, 'm'), null, 'fresh probe is single-flight');
  stale(200); // late settle from the superseded probe must not clear the live lease
  assert.equal(h.reserve(cand, 'm'), null, 'stale settle does not release the live probe');
  probe(200);
  assert.ok(h.reserve(cand, 'm'), 'live probe success closes the circuit');
});

test('step56: real gateway auth storm hits the dead key once, then fails over', async () => {
  assert.deepEqual(await storm(401, 10), [1, 10]);
  assert.deepEqual(await storm(403, 10), [1, 10]);
  assert.deepEqual(await storm(408, 10), [1, 10]);
});
