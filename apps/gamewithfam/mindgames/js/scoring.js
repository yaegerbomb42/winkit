// Pure scoring math (no DOM) so it can be unit-tested from Node.
import { clamp, normCdf } from './util.js';

// Each game's raw result is normed against approximate adult means/SDs → z → percentile.
// Game points = percentile (0–100). Mind Score = sum over the 10 games (0–1000).
export function evaluate(game, raw) {
  const z = clamp((raw - game.norm.mean) / game.norm.sd, -3, 3);
  const pct = normCdf(z);
  return { id: game.id, raw, z, pct, points: Math.round(pct * 100) };
}

// The mean of k correlated z-scores has SD sqrt((1+(k-1)r)/k), so rescale it back to unit
// variance before mapping to the IQ scale (mean 100, SD 15).
export const INTERCORR = 0.3;
export function estimateIQ(results) {
  const k = results.length;
  const mz = results.reduce((s, r) => s + r.z, 0) / k;
  const cz = mz / Math.sqrt((1 + (k - 1) * INTERCORR) / k);
  return { iq: Math.round(clamp(100 + 15 * cz, 55, 145)), margin: 11 };
}
