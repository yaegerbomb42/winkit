// Token-economy benchmark (deterministic, offline).
// Simulates a 30-turn session resent in full every turn (the gateway
// shape): a 6k-token file re-read 5x, a 12k-token log-spam result with
// planted protected lines, a 5k-token medium result, plus unique small
// results. The user query changes every turn, as in production.
// Reports tokens actually sent after sliceRequestToolResults, protected
// recall, duplicate elision, and prefix byte-stability across turns.
//   node scripts/bench-token-economy.mjs
import { sliceRequestToolResults } from "../daemon/runs/wiring.mjs";
import { ToolEconomy, estimateTokens } from "../daemon/runs/pillar2.mjs";

const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
// ~6k tokens, distinct lines (a file read).
const fileRead = lines(600, (i) => `export const handler${i} = route("/api/resource/${i}", guard${i});`);
// ~12k tokens: 90% exact-duplicate log spam + planted protected lines.
const logSpam = lines(2400, () => "routine heartbeat ok status nominal shard 3")
  + "\nerror_code: EEXIST index: 1024 is_last_page: false\nexit_code: 1 tests: 40 passed 2 failed\n"
  + lines(2400, () => "routine heartbeat ok status nominal shard 3")
  + "\n" + lines(800, (i) => `event${i} processed queue depth ${i % 31} latency bucket ${i % 7}`);
// ~5k tokens, distinct (below the old 8k slice threshold).
const medium = lines(500, (i) => `module${i} compiled in ${i % 97}ms with ${i % 13} warnings noted`);
const protectedLines = ["error_code: EEXIST index: 1024 is_last_page: false",
  "exit_code: 1 tests: 40 passed 2 failed"];

const history = [];
const push = (text) => history.push({ role: "user",
  content: [{ type: "tool_result", text }] });
push(fileRead); push(logSpam); push(medium);
for (let k = 0; k < 4; k++) push(fileRead); // re-reads of the same file

const economy = new ToolEconomy();
let rawTotal = 0, sentTotal = 0, deduped = 0, sliced = 0;
let firstLogText = null, stable = true, recallOk = true;
const TURNS = 30;
for (let turn = 0; turn < TURNS; turn++) {
  const req = { messages: [...history,
    { role: "user", content: [{ type: "text", text: `turn ${turn}: check shard ${turn} handler${turn}` }] }] };
  rawTotal += req.messages.reduce((s, m) => s + m.content
    .reduce((a, b) => a + estimateTokens(b.text || ""), 0), 0);
  const out = sliceRequestToolResults(req,
    { economy, query: `event${turn * 17} error tests` });
  sliced += out.sliced; deduped += out.deduped ?? 0;
  sentTotal += out.req.messages.reduce((s, m) => s + m.content
    .reduce((a, b) => a + estimateTokens(b.text || ""), 0), 0);
  const logText = out.req.messages[1].content[0].text;
  if (firstLogText === null) firstLogText = logText;
  else if (logText !== firstLogText) stable = false;
  if (!protectedLines.every((p) => logText.includes(p))) recallOk = false;
}
const pct = (100 * (1 - sentTotal / rawTotal)).toFixed(1);
console.log(`token-economy bench · ${TURNS} turns · history resent each turn`);
console.log(`raw tokens sent (no economy): ${rawTotal}`);
console.log(`tokens sent (pillar2 wiring): ${sentTotal}  saved ${rawTotal - sentTotal} (${pct}%)`);
console.log(`sliced blocks: ${sliced} · duplicate blocks elided: ${deduped}`);
console.log(`protected recall: ${recallOk ? "100%" : "REGRESSION"} · sliced bytes stable across changing queries: ${stable}`);
if (!recallOk) process.exit(1);
