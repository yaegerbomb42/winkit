import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read=(p)=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("clean legal/docs routes exist and resolve",()=>{
  assert.match(read("privacy/index.html"),/\/legal\/privacy\.html/);
  assert.match(read("terms/index.html"),/\/legal\/terms\.html/);
  for(const p of ["security/index.html","docs/index.html","why/index.html"]) assert.ok(read(p).length>800,p);
});
test("security page is honest about modes, no browser-only claim",()=>{
  const s=read("security/index.html");
  assert.match(s,/Paired daemon/); assert.match(s,/Hosted winkit\.live/);
  assert.match(s,/closing the tab/); assert.doesNotMatch(s,/server never receives/i);
});
test("footer links security docs why",()=>{
  const i=read("landing/index.html");
  for(const href of ["/security/","/docs/","/why/","/legal/privacy.html","/legal/terms.html","/legal/aup.html"]) assert.ok(i.includes(`href="${href}"`),href);
});
test("privacy discloses daemon mode",()=>{
  assert.match(read("legal/privacy.html"),/daemon/i);
});
