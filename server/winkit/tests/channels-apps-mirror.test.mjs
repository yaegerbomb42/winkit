// Apps (local daemon) Telegram channel parity: the apps UI
// (src/components/ConnectorsPanel.tsx, src/lib/connectors.ts) saves a
// conn:telegram bot token into the host vault and apps
// daemon/channels/{adapter,telegram}.mjs are byte-identical to server,
// but apps public/winkit.mjs had no channel long-poll block, no
// /channels/telegram routes, no channelBoot, no SERVICE_CONNECTORS
// telegram entry (so TELEGRAM_* names were not stripped from the agent
// env and verifyServiceConnector had no channel branch) — a local
// install accepted the token and then never polled. The port is
// byte-identical: the channel block, the proactive quiet-hours helpers
// it depends on, the telegram catalog entry, the verify branch, the
// route line, and the channelBoot call in apps public/winkit.mjs must
// match the server character for character. Delta vs the original
// server text: noop catches in the ported surface are logCatch in BOTH
// mirrors (apps catchgate), keeping the blocks identical.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps public/winkit.mjs carries server telegram channel block byte-identical", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");

  const channelBlock = sliceBetween(
    server,
    "/* ───────────────────────── channels: telegram long-poll (additive)",
    "// Exported for tests (operator-token).",
  );
  assert.ok(apps.includes(channelBlock), "apps telegram channel block byte-identical to server");
  assert.ok(!/catch \{\}/.test(channelBlock), "ported channel block carries no noop catch (apps catchgate)");

  const proactiveBlock = sliceBetween(
    server,
    "export const PROACTIVE_DEFAULTS = {",
    "/** Enqueues a proactive agent run;",
  );
  assert.ok(apps.includes(proactiveBlock), "apps proactive quiet-hours helpers byte-identical to server");

  for (const marker of [
    'telegram: { label: "Telegram", connectorIds: ["conn:telegram"], envNames: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ALLOWED_CHATS", "TELEGRAM_OWNER_CHAT_ID", "TELEGRAM_OWNER_USER_ID", "TELEGRAM_REVOKED"], channel: true },',
    "if (SERVICE_CONNECTORS[service].channel) {",
    'const { verifyTelegramToken } = await import("../daemon/channels/telegram.mjs");',
    'if (sub.startsWith("/channels/") && await handleChannelRoute(sub, req, res, w || workspaceFrom(req, url, null, auth), bodyFor)) return;',
    "channelBoot(); // telegram long-poll; no-ops until a vault token is saved",
    'export const PROACTIVE_TIERS = ["pro", "standard", "grunt", "compactor"];',
  ]) {
    assert.ok(server.includes(marker), `server marker present: ${marker.slice(0, 60)}`);
    assert.ok(apps.includes(marker), `apps marker present: ${marker.slice(0, 60)}`);
  }

  // The channel daemon modules the block dynamically imports must exist
  // in the apps tree and match the server byte for byte.
  for (const rel of ["daemon/channels/adapter.mjs", "daemon/channels/telegram.mjs"]) {
    assert.equal(
      fs.readFileSync(path.join(appsRoot, rel), "utf8"),
      fs.readFileSync(path.join(serverRoot, rel), "utf8"),
      `apps ${rel} byte-identical to server`,
    );
  }
});
