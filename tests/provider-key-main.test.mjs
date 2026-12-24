import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(r)=>readFileSync(new URL(`../${r}`,import.meta.url),"utf8");
const daemon=read("server/winkit/public/winkit.mjs");
const panel=read("apps/winkit/src/components/ProviderSettingsPanel.tsx");
const lib=read("apps/winkit/src/lib/providerSettings.ts");
// owner must survive listDaemonProfiles or settings filter empties configured
assert.match(daemon,/return \{ id: p\.id, owner: p\.owner,/,"listDaemonProfiles drops owner");
// settings catalog carries main model truth
for(const w of ["mainModel","isMain","mainProfileId"]) assert.ok(daemon.includes(w),`daemon missing ${w}`);
// routing panel profiles alias on daemon (hosted has no Next /api)
assert.ok(daemon.includes('"/api/providers/profiles"'),"daemon profiles alias missing");
// UI: main badge + model + priority control wired
for(const w of ["main model","make main","priority"]) assert.ok(panel.toLowerCase().includes(w),`panel missing ${w}`);
assert.ok(lib.includes("activateProvider"),"activateProvider missing");
for(const rel of ["src/lib/providerSettings.ts","src/components/ProviderSettingsPanel.tsx"])
  assert.equal(read(`apps/winkit/${rel}`),read(`server/winkit/${rel}`),`mirror ${rel}`);
console.log("provider-key-main ok");
