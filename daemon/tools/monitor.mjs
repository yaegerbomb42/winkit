/**
 * Price / news / site watchers with diff evidence, deadline daemon runs,
 * and a kill switch. Alerts fire only on material change. Site fetches
 * reuse the SSRF URL policy. Kill switch pauses ticks without dropping
 * watcher state, so resume continues from the last snapshot.
 */
import crypto from "node:crypto";
import { validateWebUrl, extractWebText } from "../../shared/web-tools.mjs";
import { zonedLocalToUtcMs, canonicalTimeZone } from "./calendar.mjs";

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

export const WATCH_KINDS = Object.freeze(["price", "news", "site"]);

export function snapshotPrice(raw) {
  const price = Number(raw?.price ?? raw);
  if (!Number.isFinite(price)) throw new Error("price snapshot needs a finite price");
  return { kind: "price", price, currency: raw?.currency || "USD", at: raw?.at ?? Date.now() };
}

export function snapshotNews(raw) {
  const headlines = (raw?.headlines || raw || []).map((h) => String(h?.title || h).trim()).filter(Boolean);
  return { kind: "news", headlines, hash: sha256(headlines.join("\n")), at: raw?.at ?? Date.now() };
}

export function snapshotSite(raw) {
  const text = String(raw?.text ?? raw ?? "");
  return { kind: "site", text, hash: sha256(text), bytes: text.length, at: raw?.at ?? Date.now() };
}

/** Diff evidence between two snapshots of the same kind. */
export function diffSnapshots(prev, next) {
  if (!next) throw new Error("next snapshot required");
  if (!prev) return { kind: next.kind, first: true, material: true, evidence: { reason: "initial-snapshot" } };
  if (prev.kind !== next.kind) throw new Error("snapshot kind mismatch");
  if (next.kind === "price") {
    const delta = Math.round((next.price - prev.price) * 1e8) / 1e8;
    const pct = prev.price === 0 ? (delta === 0 ? 0 : Infinity) : Math.round(((delta / prev.price) * 100) * 1e8) / 1e8;
    return { kind: "price", first: false, material: delta !== 0, evidence: { prev: prev.price, next: next.price, delta, pct } };
  }
  if (next.kind === "news") {
    const before = new Set(prev.headlines), after = new Set(next.headlines);
    const added = next.headlines.filter((h) => !before.has(h));
    const removed = prev.headlines.filter((h) => !after.has(h));
    return { kind: "news", first: false, material: added.length + removed.length > 0, evidence: { added, removed } };
  }
  const changed = prev.hash !== next.hash;
  return { kind: "site", first: false, material: changed, evidence: { prevHash: prev.hash, nextHash: next.hash, prevBytes: prev.bytes, nextBytes: next.bytes } };
}

export function isMaterialChange(diff, { priceAbs = 0, pricePct = 0 } = {}) {
  if (!diff || diff.first) return true;
  if (diff.kind === "price") {
    const abs = Math.abs(diff.evidence.delta);
    const pct = Math.abs(diff.evidence.pct);
    if (priceAbs > 0 || pricePct > 0) {
      return (priceAbs > 0 && abs >= priceAbs) || (pricePct > 0 && pct >= pricePct);
    }
    return abs > 0;
  }
  return !!diff.material;
}

export function createMonitorDaemon({
  now = () => Date.now(),
  fetchSite = null,
  fetchPrice = null,
  fetchNews = null,
} = {}) {
  const watchers = new Map();
  const deadlines = new Map();
  const alerts = [];
  const runs = [];
  let killed = false;
  let seq = 0;

  const takeSnapshot = async (w) => {
    if (w.kind === "price") {
      if (typeof fetchPrice !== "function") throw new Error("no price source configured");
      return snapshotPrice(await fetchPrice(w.target));
    }
    if (w.kind === "news") {
      if (typeof fetchNews !== "function") throw new Error("no news source configured");
      return snapshotNews(await fetchNews(w.target));
    }
    const check = validateWebUrl(w.target);
    if (!check.ok) throw new Error("site watch refused " + check.reason);
    if (typeof fetchSite !== "function") throw new Error("no site fetch configured");
    const raw = await fetchSite(check.url);
    const text = raw?.text ?? extractWebText(raw?.contentType || "text/plain", String(raw?.body ?? raw ?? ""));
    return snapshotSite({ text, at: now() });
  };

  return {
    get killed() { return killed; },
    kill() { killed = true; return { killed: true }; },
    resume() { killed = false; return { killed: false }; },
    addWatcher({ kind, target, intervalMs = 60_000, priceAbs = 0, pricePct = 0 } = {}) {
      if (!WATCH_KINDS.includes(kind)) throw new Error("kind must be price|news|site");
      if (!String(target || "").trim()) throw new Error("watcher target required");
      // A NaN interval poisons nextCheckAt to NaN, which is never > nowMs,
      // so the watcher refetched on every tick; NaN thresholds silently
      // suppressed every price alert. Reject non-finite scheduling inputs.
      if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new Error("intervalMs must be a positive finite number");
      if (!Number.isFinite(priceAbs) || priceAbs < 0) throw new Error("priceAbs must be a non-negative finite number");
      if (!Number.isFinite(pricePct) || pricePct < 0) throw new Error("pricePct must be a non-negative finite number");
      if (kind === "site") {
        const check = validateWebUrl(target);
        if (!check.ok) throw new Error("site watch refused " + check.reason);
      }
      const id = `wat-${++seq}`;
      const w = { id, kind, target: String(target), intervalMs, priceAbs, pricePct, lastSnapshot: null, lastDiff: null, lastError: null, lastCheckAt: 0, nextCheckAt: now() };
      watchers.set(id, w);
      return { ...w };
    },
    addDeadline({ id, dueAt = null, local = null, timeZone = "UTC", payload = null } = {}) {
      let due = dueAt;
      if (due == null) {
        const tz = canonicalTimeZone(timeZone);
        if (!tz) throw new Error("timeZone must be an IANA name");
        due = zonedLocalToUtcMs(local, tz);
      }
      if (!Number.isFinite(due)) throw new Error("deadline dueAt required");
      const did = id || `dl-${++seq}`;
      if (deadlines.has(did) && deadlines.get(did).status === "done") throw new Error("deadline already ran");
      const row = { id: did, dueAt: due, payload, status: "pending", ranAt: null };
      deadlines.set(did, row);
      return { ...row };
    },
    listWatchers() { return [...watchers.values()].map((w) => ({ ...w })); },
    listAlerts() { return alerts.map((a) => ({ ...a })); },
    listRuns() { return runs.map((r) => ({ ...r })); },
    async tick(nowMs = now()) {
      if (killed) return { killed: true, alerts: [], runs: [], errors: [], skipped: "kill-switch" };
      const firedAlerts = [];
      const firedRuns = [];
      const errors = [];
      for (const w of watchers.values()) {
        if (w.nextCheckAt > nowMs) continue;
        // Fault isolation: one watcher's fetch failure must not starve
        // every later watcher or the deadlines below, and must back off
        // to its interval instead of retrying (and re-throwing) per tick.
        try {
          const snap = await takeSnapshot(w);
          const diff = diffSnapshots(w.lastSnapshot, snap);
          const material = isMaterialChange(diff, { priceAbs: w.priceAbs, pricePct: w.pricePct });
          w.lastDiff = diff;
          w.lastSnapshot = snap;
          w.lastError = null;
          if (material && !diff.first) {
            const alert = { watcherId: w.id, kind: w.kind, at: nowMs, diff };
            alerts.push(alert);
            firedAlerts.push(alert);
          } // else first snapshot is baseline; no alert
        } catch (e) {
          w.lastError = String(e?.message || e);
          errors.push({ watcherId: w.id, error: w.lastError });
        }
        w.lastCheckAt = nowMs;
        w.nextCheckAt = nowMs + w.intervalMs;
      }
      for (const d of deadlines.values()) {
        if (d.status !== "pending" || d.dueAt > nowMs) continue;
        d.status = "done";
        d.ranAt = nowMs;
        const run = { deadlineId: d.id, at: nowMs, payload: d.payload };
        runs.push(run);
        firedRuns.push(run);
      }
      return { killed: false, alerts: firedAlerts, runs: firedRuns, errors };
    },
  };
}

const obj = (properties, required = []) => ({ type: "object", required, properties });

export function monitorTools({ daemon = null } = {}) {
  const mon = daemon || createMonitorDaemon();
  return [
    {
      id: "monitor.watch", category: "monitoring", status: "implemented", version: "1.0.0",
      description: "Watch a URL, news feed, or price; store diff evidence and alert only on material change.",
      permissions: ["schedule", "net:read"], costCredits: 0, latencyP50Ms: 50, latencyP95Ms: 2000, reliability: 0.93,
      verification: "change diff vs last snapshot",
      input: obj({
        action: { type: "string", enum: ["add", "tick", "alerts", "kill", "resume", "deadline"] },
        kind: { type: "string", enum: ["price", "news", "site"] }, target: { type: "string" },
        intervalMs: { type: "number" }, priceAbs: { type: "number" }, pricePct: { type: "number" },
        dueAt: { type: "number" }, local: { type: "string" }, timeZone: { type: "string" },
        payload: { type: "object" }, id: { type: "string" },
      }, ["action"]),
      output: { type: "object" },
      handler: async (input) => {
        switch (input.action) {
          case "add": return { watcher: mon.addWatcher(input) };
          case "tick": return mon.tick();
          case "alerts": return { alerts: mon.listAlerts(), killed: mon.killed };
          case "kill": return mon.kill();
          case "resume": return mon.resume();
          case "deadline": return { deadline: mon.addDeadline(input) };
          default: throw new Error("unknown monitor action");
        }
      },
    },
  ];
}
