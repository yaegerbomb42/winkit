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
  const index=read("landing/index.html"), studio=read("assets/studio.js"), seo=read("ops/scripts/seo-generate.mjs");
  assert.match(index,/eval-scorecards\.js/); assert.match(index,/WinkitEval\.rankCandidates/);
  assert.match(studio,/Agent evaluation scorecards/); assert.match(studio,/insufficient data/i);
  assert.match(seo,/cost per successful task/i); assert.match(seo,/insufficient data/i);
});

test("CPST: pass^k, full cost components, fallback routing, gates",()=>{
  // 2 tasks x4 trials: task A 3/4 verified, task B 4/4 -> pass^3 = mean(C3,3/C4,3=1/4, 1)=0.625
  assert.ok(Math.abs(E.passHatK([[1,1,1,0],[1,1,1,1]],3)-0.625)<1e-9);
  assert.equal(E.passHatK([[1,1]],3),null); // insufficient trials, no fake number
  const fb=E.fallbackRouteCpst({pLocal:0.5,costLocal:0.01,pFrontier:0.9,costFrontier:0.20,verifierCost:0.02,humanCost:1});
  assert.ok(Math.abs(fb.successProbability-0.95)<1e-9);
  assert.ok(Math.abs(fb.cpst-(0.01+0.5*0.22+0.05)/0.95)<1e-9);
  const exp=E.expectedCpst({successRate:0.5,attemptCost:0.1,verifierCost:0.02,humanCost:2,maxAttempts:2});
  assert.ok(Math.abs(exp.successProbability-0.75)<1e-9);
  assert.ok(Math.abs(exp.expectedAttempts-1.5)<1e-9);
  assert.ok(Math.abs(exp.cpst-(1.5*0.12+0.25*2)/0.75)<1e-9);
  assert.ok(Math.abs(E.horizonReliability(0.95,20)-Math.pow(0.95,20))<1e-12);
  assert.ok(Math.abs(E.zeroFailureUpperBound(100)-0.0295)<0.001);
  const g=E.evaluateGates({cpstFull:1,passHat3:0.6,ttsP90Ms:100000,recoveryRate:0.7},
    {cpstFull:1.2,passHat3:0.5,ttsP90Ms:100000,recoveryRate:0.7});
  assert.equal(g.pass,false); assert.ok(g.failures.some(f=>/cpst/i.test(f))); assert.ok(g.failures.some(f=>/pass/i.test(f)));
});
test("CPST: ledger, full-cost scorecard, KM censoring, bootstrap",()=>{
  const mk=(task,i,ok,ms,extra={})=>({id:task+"-"+i,taskId:task,providerId:"a",model:"m",status:ok?"done":"failed",
    verification:ok?"verified":"unverified",elapsedMs:ms,costUsd:0.10,verifierCostUsd:0.01,humanCostUsd:ok?0:0.5,
    computeCostUsd:0.02,tokens:{prompt:1000,cached:400,completion:100},journal:ok?[{kind:"tool-error"}]:[],...extra});
  const rs=[mk("t1",1,1,10000),mk("t1",2,1,20000),mk("t1",3,1,30000),mk("t1",4,0,40000),
            mk("t2",1,1,15000),mk("t2",2,1,15000),mk("t2",3,1,15000),mk("t2",4,1,15000)];
  const card=E.buildScorecards(rs)[0];
  assert.ok(Math.abs(card.passHat3-0.625)<1e-9);
  // full spend: 8*(.10+.01+.02)+0.5 human = 1.54 over 7 verified
  assert.ok(Math.abs(card.cpstFullUsd-1.54/7)<1e-9);
  assert.equal(card.recoveryRate,1); // tool-error then verified
  assert.ok(card.cpstCI && card.cpstCI.low<=card.cpstFullUsd && card.cpstCI.high>=card.cpstFullUsd);
  assert.ok(card.tts && card.tts.censored===1 && card.tts.p50Ms!=null);
  const ledger=E.buildAttemptLedger(rs);
  assert.equal(ledger.length,8);
  assert.equal(ledger[0].outcome,"auto_ok"); assert.equal(ledger[3].outcome,"fail");
  assert.equal(ledger[0].tokens_cached,400); assert.equal(ledger[0].had_error,true);
  const km=E.kaplanMeierTTS([{ms:10000,event:1},{ms:20000,event:1},{ms:30000,event:0},{ms:40000,event:0}]);
  assert.equal(km.p50Ms,20000); assert.equal(km.p90Ms,null); assert.equal(km.p90Reached,false);
  // cached-token pricing: prompt excludes cached; cached billed at cachedIn
  const c=E.buildScorecards([{providerId:"x",model:"y",status:"done",verification:"verified",elapsedMs:1,
    tokens:{prompt:1000000,cached:500000,completion:0},journal:[]}],{pricing:{"x/y":{in:2,out:4,cachedIn:0.2}}})[0];
  assert.ok(Math.abs(c.costUsd-(0.5*2+0.5*0.2))<1e-9);
});
