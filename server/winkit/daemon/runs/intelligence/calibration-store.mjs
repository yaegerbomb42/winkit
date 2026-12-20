// Append-only calibration records for OCEC. Honest nulls stay null;
// never rewrite a prior record into a fabricated success.
import fs from "node:fs";
import path from "node:path";
import { calibrationRecord } from "./strategy-core.mjs";

export function calibrationPath(home) {
  return path.join(home, "calibration", "records.ndjson");
}

export function persistCalibrationRecord(home, raw = {}) {
  if (!home) throw new Error("calibration home required");
  const rec = { ...calibrationRecord(raw), persistedAt: new Date().toISOString(),
    runId: raw.runId ?? null, contractVersion: raw.contractVersion ?? null };
  const file = calibrationPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, JSON.stringify(rec) + "\n", { mode: 0o600 });
  return rec;
}

export function readCalibrationRecords(home, { limit = 200 } = {}) {
  const file = calibrationPath(home);
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return [];
    throw e;
  }
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip torn tail */ }
  }
  return rows.slice(-Math.max(1, limit));
}
