// Probes every configured provider profile with a 4-token request and prints only the status.
// Usage: node scripts/probe-profiles.mjs (never prints API keys)
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as d from "../public/winkit.mjs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const home = process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit");
  const data = JSON.parse(fs.readFileSync(path.join(home, "providers.json"), "utf8"));
  const body = { model: "claude-sonnet-4-5", max_tokens: 4, messages: [{ role: "user", content: "Reply with the single word: ok" }] };
  const canonical = d.fromAnthropicRequest(body, 4);

  for (const id of Object.keys(data.profiles || {})) {
    const up = d.resolveProfileUpstream(id);
    if (!up) { console.log(id, "unresolved"); continue; }
    const adapter = d.gatewayAdapters[up.protocol] || d.gatewayAdapters["openai-chat"];
    let status = "ERR";
    let note = "";
    try {
      const spec = adapter.buildRequest({ ...canonical, model: d.resolveModelAlias(canonical.model, up, null) }, up, null);
      const r = await fetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body), signal: AbortSignal.timeout(30000) });
      status = r.status;
      if (!r.ok) note = (await r.text()).replace(/\s+/g, " ").slice(0, 160);
    } catch (e) {
      note = String(e.message || e).slice(0, 160);
    }
    console.log(String(status).padEnd(5), up.protocol.padEnd(18), (up.profileId || id).padEnd(24), up.model, note ? "| " + note : "");
  }

}
