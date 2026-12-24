import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(r)=>readFileSync(new URL(`../${r}`,import.meta.url),"utf8");
const sd=read("apps/winkit/src/components/SettingsDrawer.tsx");
assert.ok(!sd.includes('label: "VM"')&&!sd.includes("VM persistence")&&!sd.includes("Reset VM"),"Settings VM labels remain");
assert.ok(sd.includes('label: "Computer"'),"Computer tab missing");
const pp=read("apps/winkit/src/components/ProviderProfilesPanel.tsx");
assert.ok(!pp.includes("text-teal"),"FREE teal remains");
const cm=read("apps/winkit/src/components/ComputeModeToggle.tsx");
assert.ok(!cm.includes("teal-"),"mode teal remains");
assert.ok(!cm.includes('className="truncate text-left'),"mode name truncation remains");
const g=read("apps/winkit/src/components/GauntletPanel.tsx");
assert.ok(g.includes("max-lg:bottom-24"),"Gauntlet mobile overlap fix missing");
const ps=read("apps/winkit/src/components/ProviderSettingsPanel.tsx");
assert.ok(ps.includes("Get a key")&&ps.includes("paste key"),"provider get-key+paste unwired");
for(const rel of ["src/components/SettingsDrawer.tsx","src/components/ProviderProfilesPanel.tsx","src/components/ComputeModeToggle.tsx","src/components/GauntletPanel.tsx"])
  assert.equal(read(`apps/winkit/${rel}`),read(`server/winkit/${rel}`),`mirror ${rel}`);
console.log("s5-accept: all assertions passed");
// Admin login root cause: VPS proxy base must not prefix admin routes.
const psrc=read("apps/winkit/src/lib/providerSettings.ts");
assert.ok(psrc.includes("HOSTED_DAEMON_BASE"),"hosted admin base fix missing");
assert.ok(read("apps/winkit/src/components/ActivityLog.tsx").includes("Architect"),"formless role strip missing");
assert.equal(read("apps/winkit/src/lib/providerSettings.ts"),read("server/winkit/src/lib/providerSettings.ts"));
assert.equal(read("apps/winkit/src/components/ActivityLog.tsx"),read("server/winkit/src/components/ActivityLog.tsx"));
