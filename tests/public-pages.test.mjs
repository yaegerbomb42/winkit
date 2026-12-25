import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read=(p)=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
const PAGES=["faq","about","pricing","contact","byok","local-agent","security"];
test("public compliance pages exist with canonical/OG/JSON-LD meta",()=>{
  for(const slug of PAGES){
    const h=read(`${slug}/index.html`);
    assert.ok(h.length>1500,slug+" has real content");
    assert.ok(h.includes(`<link rel="canonical" href="https://winkit.live/${slug}/">`),slug+" canonical");
    assert.match(h,/property="og:title"/,slug+" og:title");
    assert.match(h,/property="og:image" content="https:\/\/winkit\.live\/assets\/og-card\.png"/,slug+" og:image");
    assert.match(h,/name="description" content="[^"]{40,}"/,slug+" description");
    const ld=h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ld,slug+" json-ld present");
    const parsed=JSON.parse(ld[1]);
    assert.equal(parsed["@context"],"https://schema.org",slug+" json-ld context");
  }
});
test("faq structured data matches visible questions",()=>{
  const h=read("faq/index.html");
  const ld=JSON.parse(h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(ld["@type"],"FAQPage");
  assert.ok(ld.mainEntity.length>=8);
  for(const q of ld.mainEntity) assert.ok(h.includes(`<h2>${q.name}</h2>`),q.name);
});
test("pricing is honest: free core, Pro waitlist-only, nothing charged",()=>{
  const h=read("pricing/index.html");
  assert.match(h,/\$12\/month test price/); assert.match(h,/waitlist/i);
  assert.match(h,/nothing .* charges you today|nothing is charged/i);
  assert.doesNotMatch(h,/checkout now|subscribe now|buy now/i);
});
test("company email published; GitHub routes kept; no other addresses",()=>{
  const h=read("contact/index.html");
  assert.match(h,/href="mailto:winkit@zoho\.com"/);
  const addrs=[...h.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)].map((m)=>m[0].toLowerCase());
  assert.ok(addrs.length>=2 && addrs.every((a)=>a==="winkit@zoho.com"),"only company email: "+addrs);
  assert.match(h,/github\.com\/yaegerbomb42\/winkit\/issues/);
  assert.match(h,/security\/advisories/);
  assert.match(h,/Never email provider keys/);
  assert.match(read("index.html"),/href="mailto:winkit@zoho\.com"/,"footer company email");
  assert.match(read("humans.txt"),/winkit@zoho\.com/,"humans company email");
});
test("no fake social proof on public pages",()=>{
  for(const slug of PAGES){
    const h=read(`${slug}/index.html`);
    assert.doesNotMatch(h,/testimonial|trusted by \d|[\d,]+ (users|customers|teams)/i,slug);
  }
});
test("landing footer links public pages; privacy/terms stubs resolve",()=>{
  const i=read("index.html");
  for(const href of ["/about/","/pricing/","/faq/","/byok/","/local-agent/","/contact/","/security/","/legal/privacy.html","/legal/terms.html"])
    assert.ok(i.includes(`href="${href}"`),href);
  assert.match(read("privacy/index.html"),/\/legal\/privacy\.html/);
  assert.match(read("terms/index.html"),/\/legal\/terms\.html/);
});
test("robots allows crawl and points at sitemap; sitemap generator lists public pages",()=>{
  const r=read("robots.txt");
  assert.match(r,/User-agent: \*\nAllow: \//);
  assert.match(r,/Sitemap: https:\/\/winkit\.live\/sitemap\.xml/);
  const seo=read("ops/scripts/seo-generate.mjs");
  for(const slug of PAGES) assert.ok(seo.includes(`"/${slug}/"`),"sitemap core "+slug);
  assert.match(read("sitemap.xml"),/sitemapindex/);
});

test("deploy SITE_PATHS allowlist ships public pages (missing entry = live 404)",()=>{
  const vps=read("ops/scripts/vps.mjs");
  for(const slug of PAGES){
    assert.ok(vps.includes(`"${slug}"`),"SITE_PATHS "+slug);
    assert.ok(vps.includes(`"${slug}/index.html"`),"SITE_PUBLIC_PATHS "+slug);
  }
});
test("founder is named honestly; no fake team/funding/revenue",()=>{
  for(const slug of ["about","contact","faq"]){
    const h=read(`${slug}/index.html`);
    assert.match(h,/James Yaeger/,slug+" names founder");
    assert.match(h,/solo founder/i,slug+" solo founder");
    assert.doesNotMatch(h,/our team|funded by|raised \$|series [a-z]\b/i,slug+" no fake org");
  }
  const i=read("index.html");
  assert.match(i,/Built by James Yaeger, solo founder/);
  const ld=JSON.parse(i.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const app=ld["@graph"].find((n)=>n["@type"]==="SoftwareApplication");
  assert.equal(app.author.name,"James Yaeger");
  assert.match(read("about/index.html"),/Who it is for/);
});
test("legal pages name operator and cross-link public pages; llms lists them",()=>{
  for(const p of ["legal/privacy.html","legal/terms.html"]){
    const h=read(p);
    assert.match(h,/operated by James Yaeger/,p+" operator");
    for(const href of ["/about/","/pricing/","/faq/","/contact/"]) assert.ok(h.includes(href),p+" "+href);
    assert.match(h,/Last updated 2026-12-25/,p+" date");
    assert.match(h,/href="mailto:winkit@zoho\.com"/,p+" company email");
  }
  assert.match(read("legal/terms.html"),/no checkout/);
  const llms=read("llms.txt");
  for(const u of ["/about/","/pricing/","/faq/","/contact/","/byok/","/local-agent/","/security/"])
    assert.ok(llms.includes("https://winkit.live"+u),"llms "+u);
  assert.match(llms,/James Yaeger, solo founder/);
  assert.match(read("humans.txt"),/James Yaeger \(solo founder/);
});

