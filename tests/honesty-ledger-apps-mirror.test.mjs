// Apps (local daemon) HonestyLedger / pillar-1 parity (queued after
// #840 connector-action, #842 notifications): server approval-gated
// connector mutations go through a per-workspace HonestyLedger
// (daemon/runs/pillar1.mjs + wiring.mjs ledger helpers) — fsync
// reservation before wire, dedupe on stepId, UNCERTAIN on ambiguous
// failure. Apps connectorLedgerFor() returned null and a supplied
// ledger failed closed, so local mutations dispatched direct with no
// reservation/dedupe. Port: pillar1.mjs byte-identical into apps
// daemon/runs (standalone: node:fs/path/crypto only; daemon-mirror
// strict tree guards it), the five wiring ledger helpers
// (pillarEnabled, connectorReceipt, connectorVerifyReceipt,
// classifyConnectorError, executeViaLedger) byte-identical into apps
// public/winkit.mjs (wiring.mjs itself NOT ported — it drags
// pillar2/context-os/multi-context, CEO2 token lanes), and
// connectorLedgerFor + executeConnectorAction byte-identical to
// server public. DELTA: noop catch in connectorLedgerFor -> logCatch
// in BOTH mirrors (apps catchgate).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ledger-apps-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");
const TOKEN = "ghp_testtoken_testtoken_testtoken_1234";

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps daemon/runs/pillar1.mjs byte-identical to server, no noop catch", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const serverFile = path.join(serverRoot, "daemon/runs/pillar1.mjs");
  const appsFile = path.join(appsRoot, "daemon/runs/pillar1.mjs");
  assert.ok(fs.existsSync(appsFile), "apps pillar1.mjs present");
  assert.ok(fs.readFileSync(serverFile).equals(fs.readFileSync(appsFile)), "pillar1.mjs byte-identical");
  assert.ok(!/catch \{\}/.test(fs.readFileSync(appsFile, "utf8")), "pillar1 carries no noop catch (apps catchgate)");
});

test("apps ledger helper blocks byte-identical to wiring.mjs source", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const wiring = fs.readFileSync(path.join(serverRoot, "daemon/runs/wiring.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const block = sliceBetween(wiring, "export const pillarEnabled", "// ---------- 2. Pillar 2");
  assert.ok(apps.includes(block), "apps pillarEnabled..executeViaLedger block byte-identical to wiring.mjs");
  assert.ok(!/catch \{\}/.test(block), "ledger helpers carry no noop catch (apps catchgate)");
  for (const name of ["pillarEnabled", "connectorReceipt", "connectorVerifyReceipt", "classifyConnectorError", "executeViaLedger"])
    assert.ok(block.includes(name), `helper present: ${name}`);
  // Import expanded by lane/persistent-apps-1452 (BarrierGovernor/
  // StallDetector/ActiveClock for the persistent engine).
  assert.ok(/import \{[^}]*HonestyLedger[^}]*\} from "\.\.\/daemon\/runs\/pillar1\.mjs"/.test(apps), "apps imports HonestyLedger from pillar1");
  assert.ok(/export \{[^}]*HonestyLedger[^}]*\};/.test(apps), "apps re-exports HonestyLedger like server");
});

test("apps connectorLedgerFor + executeConnectorAction byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const ledgerBlock = sliceBetween(server, "const connectorLedgers = new Map();", "export async function executeConnectorAction");
  assert.ok(apps.includes(ledgerBlock), "apps connectorLedgerFor byte-identical to server");
  assert.ok(!/catch \{\}/.test(ledgerBlock), "connectorLedgerFor carries no noop catch (apps catchgate)");
  const execBlock = sliceBetween(server, "export async function executeConnectorAction", "/**\n * Rewrites MCP server configs");
  assert.ok(apps.includes(execBlock), "apps executeConnectorAction byte-identical to server");
  assert.ok(execBlock.includes("executeViaLedger({ ledger, service, action, args,"), "approval actions route through ledger");
  assert.ok(!apps.includes("connector ledger is not available on the local daemon yet"), "fail-closed delta removed");
});

test("apps connectorLedgerFor builds cached per-workspace HonestyLedger, pillar gate honored", () => {
  assert.equal(typeof daemon.HonestyLedger, "function", "HonestyLedger exported");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ledger-ws-"));
  const ledger = daemon.connectorLedgerFor(work);
  assert.ok(ledger instanceof daemon.HonestyLedger, "real HonestyLedger, not null");
  assert.equal(daemon.connectorLedgerFor(work), ledger, "cached per workspace");
  assert.equal(daemon.connectorLedgerFor(""), null, "no workDir, no ledger");
  assert.equal(daemon.connectorLedgerFor(null), null);
  const offWork = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ledger-off-"));
  process.env.WINKIT_PILLAR1 = "off";
  try {
    assert.equal(daemon.connectorLedgerFor(offWork), null, "WINKIT_PILLAR1=off disables ledger");
  } finally {
    delete process.env.WINKIT_PILLAR1;
  }
});

test("apps approval mutation goes through ledger: commit, dedupe, UNCERTAIN", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ledger-exec-"));
  const ledger = daemon.connectorLedgerFor(work);
  assert.ok(ledger, "ledger available");
  let fetches = 0;
  const fetchImpl = async (url, opts = {}) => {
    fetches++;
    assert.match(String(opts.headers && opts.headers.authorization), /^Bearer /, "Bearer token injected host-side");
    assert.ok(!String(url).includes(TOKEN), "token never in GitHub URL");
    const json = { number: 7, html_url: "https://github.com/yaegerbomb42/winkit/issues/7", state: "open" };
    return { ok: true, status: 201, json: async () => json, text: async () => JSON.stringify(json), headers: {} };
  };
  const call = (stepId) => daemon.executeConnectorAction({
    secrets: { github: TOKEN }, connector: "github", action: "issue.create",
    args: { owner: "yaegerbomb42", repo: "winkit", title: "ledger proof" },
    fetchImpl, ledger, stepId, runId: "ledger-mirror-run",
  });
  const first = await call("step-1");
  assert.equal(first.number, 7, "fresh commit returns live result");
  assert.equal(fetches, 1);
  const repeat = await call("step-1");
  assert.equal(repeat.deduped, true, "same stepId+payload deduped by ledger");
  assert.equal(repeat.ledgerState, "COMMITTED");
  assert.equal(fetches, 1, "deduped repeat never re-invokes the wire");
  const ledgerFile = path.join(work, ".winkit", "honesty", "honesty-ledger.jsonl");
  assert.ok(fs.existsSync(ledgerFile), "ledger persisted under workspace .winkit/honesty");
  assert.ok(!fs.readFileSync(ledgerFile, "utf8").includes(TOKEN), "ledger file carries no credential");
  // Ambiguous failure (network loss) -> UNCERTAIN, never silent retry.
  const boom = async () => { throw new Error("socket hang up"); };
  await assert.rejects(
    () => daemon.executeConnectorAction({
      secrets: { github: TOKEN }, connector: "github", action: "issue.create",
      args: { owner: "yaegerbomb42", repo: "winkit", title: "ambiguous" },
      fetchImpl: boom, ledger, stepId: "step-2", runId: "ledger-mirror-run",
    }),
    (e) => e.code === "LEDGER_UNCERTAIN" && e.ledgerState === "UNCERTAIN" && !!e.ledgerKey);
  // Reads stay direct even with a ledger supplied.
  const read = await daemon.executeConnectorAction({
    secrets: { github: TOKEN }, connector: "github", action: "repo.search",
    args: { query: "winkit", limit: 1 },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [] }), text: async () => "{}", headers: {} }),
    ledger, stepId: "step-read", runId: "ledger-mirror-run",
  });
  assert.deepEqual(read.repos, [], "read dispatch direct, unledgered");
});
