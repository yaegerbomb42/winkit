/** Multi-context benchmark (synthetic): managed turn vs naive dump.
 *  node scripts/bench-multi-context.mjs [contexts] [itemsPerContext] [cap]
 *  Synthetic only — real savings need real-run telemetry. */
import { benchmarkMultiContext } from "../daemon/runs/multi-context.mjs";
const [contexts, items, cap] = process.argv.slice(2).map(Number);
const b = benchmarkMultiContext({
  contexts: contexts || 6, itemsPerContext: items || 60,
  capTokens: cap || 32_000 });
console.log(`multi-context bench (synthetic) · ${b.contexts} contexts · ` +
  `${b.itemsPerContext} items each`);
console.log(`naive ${b.naiveTokens} tok -> turn ${b.turnTokens} tok ` +
  `(cap ${b.capTokens}) · saved ${b.savedPct}% · ` +
  `protected kept ${b.protectedKept} · needles ${b.needlesKept}/${b.contexts}`);
console.log(JSON.stringify(b.telemetry.stats));
