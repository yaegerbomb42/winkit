/* Winkit formless agent: task+context in -> worker morph out.
   Pure, deterministic, no network. Browser global + Node export for tests. */
(function (global) {
  "use strict";
  const WORKERS = [
    { id:"coder", persona:"Senior software engineer", re:/\b(code|bug|fix|build|app|api|repo|github|refactor|test|deploy|script|function|website)\b/i,
      contexts:["task","repo","docs"], tools:["shell","files","git","tests"], skills:["coding","debugging"],
      route:"strongest coding model", verify:"tests + diff review", budget:"balanced" },
    { id:"researcher", persona:"Research analyst", re:/\b(research|compare|report|sources|market|investigate|explain|study|survey)\b/i,
      contexts:["task","web","docs","memory"], tools:["web search","fetch","notes"], skills:["research","citation"],
      route:"long-context model", verify:"source check", budget:"balanced" },
    { id:"analyst", persona:"Data analyst", re:/\b(data|csv|chart|analyze|analyse|metrics|spreadsheet|numbers|trend)\b/i,
      contexts:["task","files","docs"], tools:["files","python","charts"], skills:["data analysis"],
      route:"reasoning model", verify:"recompute totals", budget:"balanced" },
    { id:"writer", persona:"Writer/editor", re:/\b(write|draft|blog|email|copy|story|edit|rewrite|summarize|summarise)\b/i,
      contexts:["task","docs","memory"], tools:["files","notes"], skills:["writing","editing"],
      route:"fast quality model", verify:"read-back pass", budget:"cheap" },
    { id:"operator", persona:"Operations agent", re:/\b(schedule|monitor|watch|daily|every|remind|check|sync|backup|organize|organise)\b/i,
      contexts:["task","memory","tools"], tools:["calendar","connectors","approvals"], skills:["operations"],
      route:"cheap reliable model", verify:"state diff", budget:"cheap" },
    { id:"generalist", persona:"General agent", re:/./,
      contexts:["task","memory"], tools:["files","web search"], skills:["planning"],
      route:"auto (many models)", verify:"separate-context verify", budget:"balanced" },
  ];
  function morph(task) {
    const t = String(task || "").trim();
    const w = WORKERS.find((x) => x.re.test(t)) || WORKERS[WORKERS.length - 1];
    const risky = /\b(delete|send|publish|pay|buy|post|email|deploy|drop|remove)\b/i.test(t);
    return { worker:w.id, persona:w.persona, contexts:[...w.contexts], tools:[...w.tools],
      skills:[...w.skills], route:w.route, verify:w.verify, budget:w.budget,
      approvals: risky ? "ask before external/destructive step" : "auto within budget",
      checkpoint:"every completed step", reversible:true };
  }
  function morphLine(m) {
    return `Formless → ${m.persona} · contexts ${m.contexts.join("+")} · tools ${m.tools.join(", ")} · route ${m.route} · verify ${m.verify} · approvals ${m.approvals}`;
  }
  // Brand tools (pure math/text, honest estimates labeled as such)
  const estTokens = (s) => Math.ceil(String(s || "").length / 4);
  function tokenCost({ inputTokens=0, outputTokens=0, inputPerM=0, outputPerM=0 }) {
    const n = (v) => Math.max(0, Number(v) || 0);
    return (n(inputTokens)/1e6)*n(inputPerM) + (n(outputTokens)/1e6)*n(outputPerM);
  }
  function compact(text, maxChars=1200) {
    const s = String(text || "").replace(/\s+/g, " ").trim();
    if (s.length <= maxChars) return { text:s, saved:0 };
    const sentences = s.match(/[^.!?]+[.!?]+/g) || [s];
    const scored = sentences.map((x,i)=>({x,i,score:(/\d|must|never|always|key|important/i.test(x)?2:0)+Math.min(2,x.length/120)}))
      .sort((a,b)=>b.score-a.score);
    let out = ""; const kept = [];
    for (const {x,i} of scored) { if (out.length + x.length > maxChars) continue; kept.push({x,i}); out += x; }
    kept.sort((a,b)=>a.i-b.i);
    const result = kept.map(k=>k.x.trim()).join(" ") || s.slice(0, maxChars);
    return { text:result, saved: Math.max(0, s.length - result.length) };
  }
  function improvePrompt(task) {
    const t = String(task || "").trim(); if (!t) return "";
    const m = morph(t);
    return `Goal: ${t}\nRole: ${m.persona}.\nConstraints: state assumptions; no invented facts; ask before external/destructive steps.\nOutput: the finished result first, then evidence of verification (${m.verify}).\nDone when: the goal is met and verified, or UNCERTAIN with the exact blocker named.`;
  }
  function planTask(task) {
    const m = morph(task);
    return ["Clarify goal + done condition", `Morph: ${m.persona} (${m.contexts.join("+")} contexts)`,
      "Gather context, dedupe, compact", "Execute in checkpointed steps",
      `Verify: ${m.verify}`, "Deliver result + replay link"];
  }
  const api = { WORKERS, morph, morphLine, estTokens, tokenCost, compact, improvePrompt, planTask };
  global.WinkitFormless = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
