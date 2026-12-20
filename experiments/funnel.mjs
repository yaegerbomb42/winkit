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

export function aggregateFunnel(events = []) {
  const byStage = Object.fromEntries(FUNNEL_STAGES.map((s) => [s, new Set()]));
  const byAnon = new Map();
  const list = Array.isArray(events) ? events : [];
  for (const raw of list) {
    const e = sanitizeFunnelEvent(raw);
    if (!e) continue;
    byStage[e.type].add(e.anonId);
    if (!byAnon.has(e.anonId)) byAnon.set(e.anonId, []);
    byAnon.get(e.anonId).push(e);
  }
  const byVariant = {};
  for (const [anonId, evs] of byAnon) {
    const tagged = evs.find((e) => e.experiment && e.variant);
    if (!tagged) continue;
    byVariant[tagged.experiment] ??= {};
    byVariant[tagged.experiment][tagged.variant] ??= Object.fromEntries(FUNNEL_STAGES.map((s) => [s, new Set()]));
    const bucket = byVariant[tagged.experiment][tagged.variant];
    const types = new Set(evs.map((e) => e.type));
    for (const stage of FUNNEL_STAGES) if (types.has(stage)) bucket[stage].add(anonId);
  }
  const visit = byStage.visit.size;
  const funnel = FUNNEL_STAGES.map((stage) => ({
    stage,
    users: byStage[stage].size,
    conversionFromVisit: visit > 0 ? Math.round((byStage[stage].size / visit) * 10000) / 10000 : null,
  }));
  const experiments = {};
  for (const [exp, variants] of Object.entries(byVariant)) {
    experiments[exp] = {};
    for (const [variant, stages] of Object.entries(variants)) {
      experiments[exp][variant] = Object.fromEntries(FUNNEL_STAGES.map((s) => [s, stages[s].size]));
    }
  }
  return {
    empty: list.length === 0,
    funnel,
    experiments,
  };
}
