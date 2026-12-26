// Opt-in pre-flight (?preflight=1): honest cards, backend caps when reachable.
// Local fallback shows NO cost/confidence (uncalibrated). Never widens autonomy.
const RULES = [['code', /\b(code|bug|fix|test|build|refactor|repo)/i], ['browser', /\b(browse|website|click|log ?in|sign ?up)/i], ['research', /\b(research|compare|find|summari[sz]e)/i], ['file', /\b(file|folder|csv|pdf|rename)/i]];
export function classify(text) {
  const type = RULES.find(([, r]) => r.test(text))?.[0] ?? 'planning';
  return { type, kind: ['code', 'file'].includes(type) ? 'Verifiable' : 'Opinionated' };
}
export const PATHS = [['Scout', '~1 min', 'Read-only draft'], ['Fast', '1-2 min', 'Quick pass'], ['Balanced', '~3 min', 'Recommended'], ['Thorough', '8-10 min', 'More checking'], ['Max Verified', 'no target yet', 'Deepest review']];
export const modeFor = (name, mode) => (name.startsWith('Scout') ? 'Plan' : mode);
export async function choosePath(text, mode, host, fetchFn = fetch) {
  const { type, kind } = classify(text);
  let backend = null;
  try {
    const r = await fetchFn('/winkit/stream/preflight', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: text }) });
    if (r.ok) backend = await r.json();
  } catch { /* honest local fallback below */ }
  const cards = backend?.paths?.length === 5
    ? backend.paths.map(p => ({ name: p.name, note: `$${p.costUsd[0].toFixed(2)}-$${p.costUsd[1].toFixed(2)} hard cap · ${p.minutes} min · ${p.confidence}% heuristic · ${p.autonomy} · ${p.proof}`, path: p }))
    : PATHS.map(([name, time, note]) => ({ name, note: `${time} target · ${note} · limits not enforced (daemon unreachable)`, path: null }));
  const box = document.createElement('section');
  box.className = 'pf';
  const head = document.createElement('p');
  head.textContent = `${type} task, ${kind.toLowerCase()}. Scout sends Plan mode; other paths keep ${mode} (never widens autonomy).${backend ? ' Caps from daemon, confidence heuristic.' : ''}`;
  box.append(head);
  const style = document.createElement('style');
  style.textContent = '.pf{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:12px 0}.pf p{grid-column:1/-1;margin:0}.pf button{background:rgba(255,255,255,.05);backdrop-filter:blur(16px) saturate(1.4);border:1px solid rgba(255,255,255,.08);border-radius:16px;padding:14px;color:#f5f1e8;text-align:left;cursor:pointer}.pf button:hover,.pf button:focus-visible{border-color:#ffc43d;outline:2px solid #ffc43d}';
  box.append(style);
  return new Promise((done) => {
    for (const c of [...cards, { name: 'Cancel', note: 'Keep my text', path: null }]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${c.name}\n${c.note}`;
      b.onclick = () => { box.remove(); done(c.name === 'Cancel' ? null : { mode: modeFor(c.name, mode), path: c.path }); };
      box.append(b);
    }
    host.append(box);
  });
}
