// Stranger activation funnel: visit → connect → first_run → second_task.
// Unique anon ids per stage. Empty input yields honest zeros, never placeholders.

export const FUNNEL_STAGES = ["visit", "connect", "first_run", "second_task"];

const ANON_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function sanitizeFunnelEvent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (!FUNNEL_STAGES.includes(input.type) && !FUNNEL_STAGES.includes(input.event)) return null;
  const type = FUNNEL_STAGES.includes(input.type) ? input.type : input.event;
  const anonId = typeof input.anonId === "string" ? input.anonId : "";
  if (!ANON_RE.test(anonId)) return null;
  const event = { type, anonId };
  if (typeof input.experiment === "string" && input.experiment) event.experiment = input.experiment.slice(0, 64);
  if (typeof input.variant === "string" && input.variant) event.variant = input.variant.slice(0, 64);
  return event;
}

function emptyStages() {
  return Object.fromEntries(FUNNEL_STAGES.map((s) => [s, new Set()]));
}

function ingestEvents(list) {
  const byStage = emptyStages();
  const byAnon = new Map();
  for (const raw of list) {
    const e = sanitizeFunnelEvent(raw);
    if (!e) continue;
    byStage[e.type].add(e.anonId);
    const bucket = byAnon.get(e.anonId) || [];
    bucket.push(e);
    byAnon.set(e.anonId, bucket);
  }
  return { byStage, byAnon };
}

function attributeVariants(byAnon) {
  const byVariant = {};
  for (const [anonId, evs] of byAnon) {
    const tagged = evs.find((e) => e.experiment && e.variant);
    if (!tagged) continue;
    const exp = byVariant[tagged.experiment] || {};
    const stages = exp[tagged.variant] || emptyStages();
    const types = new Set(evs.map((e) => e.type));
    for (const stage of FUNNEL_STAGES) {
      if (types.has(stage)) stages[stage].add(anonId);
    }
    exp[tagged.variant] = stages;
    byVariant[tagged.experiment] = exp;
  }
  return byVariant;
}

function countStages(stages) {
  return Object.fromEntries(FUNNEL_STAGES.map((s) => [s, stages[s].size]));
}

export function aggregateFunnel(events = []) {
  const list = Array.isArray(events) ? events : [];
  const { byStage, byAnon } = ingestEvents(list);
  const byVariant = attributeVariants(byAnon);
  const visit = byStage.visit.size;
  const experiments = {};
  for (const [exp, variants] of Object.entries(byVariant)) {
    experiments[exp] = {};
    for (const [variant, stages] of Object.entries(variants)) {
      experiments[exp][variant] = countStages(stages);
    }
  }
  return {
    empty: list.length === 0,
    funnel: FUNNEL_STAGES.map((stage) => ({
      stage,
      users: byStage[stage].size,
      conversionFromVisit: visit > 0 ? Math.round((byStage[stage].size / visit) * 10000) / 10000 : null,
    })),
    experiments,
  };
}
