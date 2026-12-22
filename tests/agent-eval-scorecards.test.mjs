import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
const require = createRequire(import.meta.url);
const E = require("../assets/eval-scorecards.js");
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const runs = [
  {providerId:"a",model:"finisher",status:"done",verification:"verified",elapsedMs:60000,costUsd:0.10,journal:[{kind:"retry"},{kind:"fallback"}]},
  {providerId:"a",model:"finisher",status:"done",verification:"unverified",elapsedMs:120000,costUsd:0.20,journal:[]},
  {providerId:"a",model:"finisher",status:"failed",verification:"unverified",elapsedMs:30000,costUsd:0.30,journal:[{kind:"retry"}]},
  {providerId:"b",model:"flashy",status:"failed",verification:"unverified",elapsedMs:10000,costUsd:0.01,journal:[]},
  {providerId:"b",model:"flashy",status:"running",verification:"unverified",elapsedMs:1000,costUsd:0.01,journal:[]},
  {checkpoint:{providerId:"c",model:"legacy"},status:"done",verification:"verified",elapsedMs:30000,tokens:{prompt:1000000,completion:0},journal:[{kind:"resumed"}]},
];
test("scorecards measure whole-task outcomes, not benchmark scores",()=>{
  const cards=E.buildScorecards(runs,{pricing:{"c/legacy":{in:2,out:4}}});
  const a=cards.find(x=>x.key==="a/finisher"), b=cards.find(x=>x.key==="b/flashy"), c=cards.find(x=>x.key==="c/legacy");
  assert.equal(a.n,3); assert.equal(a.completed,2); assert.equal(a.verified,1);
  assert.ok(Math.abs(a.completionRate-2/3)<1e-9);
  assert.ok(a.completionCI.low<a.completionRate && a.completionCI.high>a.completionRate);
  assert.equal(a.retries,3); assert.equal(a.recoveryRuns,2); assert.equal(a.recovered,1);
  assert.ok(Math.abs(a.costPerSuccessUsd-0.60)<1e-9); // all spend / verified successes
  assert.equal(a.medianTimeToSuccessMs,60000);
  assert.equal(b.n,1); assert.equal(b.insufficientData,true); assert.equal(b.costPerSuccessUsd,null);
  assert.equal(c.costUsd,2); assert.equal(c.costPerSuccessUsd,2); assert.equal(c.recoveryRate,1);
});
test("shrinkage prevents tiny samples beating proven finishers; router uses expected cost",()=>{
  const many=Array.from({length:40},(_,i)=>({providerId:"a",model:"proven",status:i<34?"done":"failed",verification:i<34?"verified":"unverified",elapsedMs:60000,costUsd:0.05,journal:[]}));
  const cards=E.buildScorecards([...many,{providerId:"b",model:"one-hit",status:"done",verification:"verified",elapsedMs:1000,costUsd:0.01,journal:[]}]);
  const ranked=E.rankCandidates(cards.map(c=>({providerId:c.providerId,model:c.model,scorecard:c,expectedAttemptCostUsd:0.05})));
  assert.ok(cards.find(c=>c.model==="one-hit").shrunkSuccessRate < cards.find(c=>c.model==="proven").shrunkSuccessRate);
  assert.equal(ranked[0].model,"proven");
  assert.ok(ranked[0].expectedCostPerSuccessUsd>0);
});
test("cold start is labeled prior and exploration is bounded",()=>{
  const ranked=E.rankCandidates([
    {providerId:"a",model:"known",scorecard:E.buildScorecards(runs)[0],expectedAttemptCostUsd:.1},
    {providerId:"z",model:"new",expectedAttemptCostUsd:.1,priorSuccessRate:.9},
  ],{exploreEvery:10,runOrdinal:10});
  assert.equal(ranked[0].model,"new"); assert.equal(ranked[0].exploration,true); assert.equal(ranked[0].evidence,"catalog-prior");
});
test("UI, routing, and SEO surfaces are wired honestly",()=>{
  const index=read("index.html"), studio=read("assets/studio.js"), seo=read("ops/scripts/seo-generate.mjs");
  assert.match(index,/eval-scorecards\.js/); assert.match(index,/WinkitEval\.rankCandidates/);
  assert.match(studio,/Agent evaluation scorecards/); assert.match(studio,/insufficient data/i);
  assert.match(seo,/cost per successful task/i); assert.match(seo,/insufficient data/i);
});
