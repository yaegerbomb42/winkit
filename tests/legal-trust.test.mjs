// Trust/legal surface guards: pages exist, footer links them, copy matches
// actual behavior (server waitlist, opt-in metrics, BYO keys), no fake claims.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const idx = read("landing/index.html");
for (const href of ["/legal/terms.html","/legal/privacy.html","/legal/aup.html","/legal/dmca.html","/legal/report.html"])
  assert.ok(idx.includes(`href="${href}"`), `footer missing ${href}`);
const dmca = read("legal/dmca.html"), report = read("legal/report.html");
const privacy = read("legal/privacy.html"), terms = read("legal/terms.html"), aup = read("legal/aup.html");
for (const want of ["takedown","Counter-notice","registered DMCA agent designation is pending","no safe-harbor claim"])
  assert.ok(dmca.includes(want), `dmca missing: ${want}`);
for (const want of ["Stop the run","Revoke sharing","rotate or revoke the key","UNCERTAIN","Never post API keys","operator queue"])
  assert.ok(report.includes(want), `report missing: ${want}`);
for (const want of ["export","deletion token","opt in","No sale of personal data","no third-party tracker"])
  assert.ok(privacy.includes(want), `privacy missing: ${want}`);
assert.ok(terms.includes("waitlist-only") && terms.includes("bring your own"), "terms BYO/waitlist honesty");
assert.ok(aup.includes("evade provider rate limits"), "aup quota evasion");
for (const [name, html] of [["dmca",dmca],["report",report],["privacy",privacy],["terms",terms],["aup",aup]]) {
  assert.ok(!/browser-only|stored only in your browser today/i.test(html), `${name}: stale browser-only claim`);
  assert.ok(!/unlimited (free|cloud)|guaranteed/i.test(html), `${name}: implied quota/guarantee`);
}
console.log("legal-trust: all assertions passed");
