/**
 * Receipt log (SQLite) and the metrics that replace heuristics over time:
 * CPST, pass^k, recovery rate, time-to-success. Sample receipts are refused —
 * calibration only ever learns from real runs.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { CALIBRATION_MIN_SAMPLES } from "./preflight.mjs";

const require = createRequire(import.meta.url);

function openDatabase(file) {
  // Loaded lazily so a Node build without node:sqlite degrades instead of crashing the daemon.
  const { DatabaseSync } = require("node:sqlite");
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return new DatabaseSync(file);
}

const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null);

export function createReceiptStore(file = ":memory:") {
  const db = openDatabase(file);
  db.exec(`CREATE TABLE IF NOT EXISTS receipts(
    run_id TEXT PRIMARY KEY, namespace TEXT NOT NULL, ts INTEGER NOT NULL,
    task_type TEXT NOT NULL, lane TEXT NOT NULL, status TEXT NOT NULL,
    cost_usd REAL, duration_ms INTEGER NOT NULL, rollbacks INTEGER NOT NULL,
    tts_ms INTEGER, body TEXT NOT NULL)`);

  return {
    save(receipt, { namespace = "local", ts = Date.now() } = {}) {
      if (receipt.sample) return false;
      db.prepare("INSERT OR REPLACE INTO receipts VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(
        receipt.runId, namespace, ts, receipt.taskType, receipt.lane, receipt.status,
        receipt.actual.costUsd, receipt.actual.durationMs, receipt.rollbacks, receipt.ttsMs, JSON.stringify(receipt));
      return true;
    },
    get(runId) {
      const row = db.prepare("SELECT body, namespace FROM receipts WHERE run_id=?").get(runId);
      return row ? { receipt: JSON.parse(row.body), namespace: row.namespace } : null;
    },
    metrics({ k = 3, allow = () => true } = {}) {
      const rows = db.prepare("SELECT namespace, task_type, lane, status, cost_usd, rollbacks, tts_ms FROM receipts").all()
        .filter((r) => allow(r.namespace));
      const groups = new Map();
      for (const r of rows) {
        const key = `${r.task_type}:${r.lane}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
      }
      const summarize = (list) => {
        const wins = list.filter((r) => r.status === "verified");
        const known = list.filter((r) => r.cost_usd != null);
        const rolled = list.filter((r) => r.rollbacks > 0);
        const tts = wins.map((r) => r.tts_ms).filter((v) => v != null).sort((a, b) => a - b);
        const costs = known.map((r) => r.cost_usd).sort((a, b) => a - b);
        const passRate = list.length ? wins.length / list.length : null;
        // CPST is only honest when every run in the group reported a cost.
        const cpst = wins.length && known.length === list.length ? known.reduce((n, r) => n + r.cost_usd, 0) / wins.length : null;
        return {
          n: list.length,
          passRate,
          passK: passRate == null ? null : passRate ** k,
          cpst,
          recovery: rolled.length ? rolled.filter((r) => r.status === "verified").length / rolled.length : null,
          ttsP50: quantile(tts, 0.5),
          costP50: quantile(costs, 0.5),
          costP90: quantile(costs, 0.9),
        };
      };
      return { k, total: summarize(rows), groups: Object.fromEntries([...groups].map(([key, list]) => [key, summarize(list)])) };
    },
    calibration() {
      return Object.fromEntries(Object.entries(this.metrics().groups).filter(([, g]) => g.n >= CALIBRATION_MIN_SAMPLES));
    },
    close() { db.close(); },
  };
}
