#!/usr/bin/env node
import {readFileSync} from "node:fs";
const corpus=JSON.parse(readFileSync(new URL("./corpus.json",import.meta.url),"utf8"));
const resultsName=(process.argv[2]||"").split(/[\\/]/).pop();
const resultsPath=resultsName&&/^[a-z0-9._-]+$/i.test(resultsName)?new URL(resultsName,import.meta.url):null;
let results=[];
if(resultsPath){results=JSON.parse(readFileSync(resultsPath,"utf8"));}
const byId=new Map(results.map(r=>[r.id,r]));
let pass=0,fail=0,pending=0;
for(const c of corpus.supported){const r=byId.get(c.id);if(!r){pending++;console.log(`PENDING ${c.id} (${c.kind}) expected: ${c.expected}`);}else if(r.success&&corpus.success.every(s=>r.checks?.includes(s))){pass++;console.log(`PASS ${c.id} ${r.durationMs??"?"}ms ranAt=${r.ranAt??"unknown (pre-ranAt result)"}`);}else{fail++;console.log(`FAIL ${c.id} category=${r.failureCategory??"unknown"} ${r.reason??""} ranAt=${r.ranAt??"unknown"}`);}}
for(const c of corpus.unsupported)console.log(`UNSUPPORTED ${c.id}: ${c.reason}`);
console.log(`supported pass=${pass} fail=${fail} pending=${pending} total=${corpus.supported.length}`);
if(fail)process.exitCode=1;
