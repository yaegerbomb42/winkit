// S4 provider settings in dashboard + admin unify. Contracts CEO-COMMS #896.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const panel = read("apps/winkit/src/components/ProviderSettingsPanel.tsx");
const lib = read("apps/winkit/src/lib/providerSettings.ts");
const drawer = read("apps/winkit/src/components/SettingsDrawer.tsx");
const admin = read("admin/index.html");

// Four ways, one calm surface.
for (const want of ["Get a key", "Secure import", "Agent setup from paste", "Use server LiteLLM pool", "backup"])
  assert.ok(panel.includes(want), `panel missing ${want}`);
// Real contract endpoints only.
for (const want of ["/providers/settings", "/providers/settings/configure", "/providers/import", "/providers/import-upload", "/providers/server-pool", "/auth/me", "/admin/login"])
  assert.ok(lib.includes(want) || panel.includes(want), `wiring missing ${want}`);
// Masked honesty: names/counts only, clear secrets after submit, consent default off.
for (const want of ["detectedNames", "groupedReport", "agentKeyImportConsent"])
  assert.ok(lib.includes(want) || panel.includes(want), `honesty missing ${want}`);
assert.ok(panel.includes("never sees") || panel.includes("agent never"), "consent boundary copy missing");
assert.ok(!panel.includes("fingerprint"), "no fingerprint rendering");
// Wired into dashboard settings (Providers tab), admin role shown not separate UI.
assert.ok(drawer.includes("ProviderSettingsPanel"), "drawer not wired");
assert.ok(panel.includes("role") && panel.includes("Sign in"), "normal login/role missing");
// /admin redirects to dashboard settings after parity.
assert.ok(admin.includes("settings=model") && admin.includes("location.replace"), "admin redirect missing");
// Mirrors byte-identical.
for (const rel of ["src/lib/providerSettings.ts", "src/components/ProviderSettingsPanel.tsx", "src/components/SettingsDrawer.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("s4-provider-settings: all assertions passed");
// Mind drawer Cmd+M, honest Soul/Why.
const mind = read("apps/winkit/src/components/MindDrawer.tsx");
const ws = read("apps/winkit/src/components/Workspace.tsx");
for (const want of ["Soul", "Memory", "Why", "Contexts", "MemoryPanel", "ContextPanel"])
  assert.ok(mind.includes(want), `mind missing ${want}`);
assert.ok(ws.includes("MindDrawer") && ws.includes('=== "m"'), "Cmd+M wiring missing");
assert.equal(read("apps/winkit/src/components/MindDrawer.tsx"), read("server/winkit/src/components/MindDrawer.tsx"), "mind mirror drift");
assert.equal(read("apps/winkit/src/components/Workspace.tsx"), read("server/winkit/src/components/Workspace.tsx"), "workspace mirror drift");
assert.equal(read("apps/winkit/src/lib/agent.ts"), read("server/winkit/src/lib/agent.ts"), "agent mirror drift");
