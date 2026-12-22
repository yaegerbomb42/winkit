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

  /* Nine intelligence roles: one agent morphing through phases inside a
     single trajectory/context, not nine separate agents. Each role gets
     its own model-routing tier, context plugs, and a checkpoint at its
     boundary. Validators run in an independent context (task + output
     only) so they cannot rubber-stamp the work. */
  const ROLES = [
    { id:"architect", label:"Architect", responsibility:"develop the overall solution, decompose the task, name done conditions and risks",
      routeTier:"strong", contexts:["task","memory","docs"], checkpoint:true },
    { id:"researchers", label:"Researchers", responsibility:"investigate independent approaches and evidence in parallel contexts",
      routeTier:"fast", contexts:["task","web","docs"], checkpoint:true },
    { id:"engineers", label:"Engineers", responsibility:"implement the components and make concrete progress",
      routeTier:"strong", contexts:["task","repo","files","tools"], checkpoint:true },
    { id:"critics", label:"Critics", responsibility:"find weaknesses, contradictions, and missing requirements",
      routeTier:"reasoning", contexts:["task","work"], checkpoint:true },
    { id:"mathematicians", label:"Mathematicians", responsibility:"verify calculations, algorithms, and quantitative claims",
      routeTier:"reasoning", contexts:["task","work","files"], checkpoint:true },
    { id:"security", label:"Security specialists", responsibility:"search for vulnerabilities, unsafe actions, and credential leakage",
      routeTier:"reasoning", contexts:["task","work","repo"], checkpoint:true },
    { id:"economists", label:"Economists", responsibility:"evaluate cost, token spend, and viability against alternatives",
      routeTier:"fast", contexts:["task","work"], checkpoint:true },
    { id:"synthesizers", label:"Synthesizers", responsibility:"combine the strongest findings into the final output",
      routeTier:"strong", contexts:["task","work"], checkpoint:true },
    { id:"validators", label:"Validators", responsibility:"independently test the final output against the task",
      routeTier:"strong", contexts:["task","output"], checkpoint:true, independent:true },
  ];
  const REVIEW_ROLES = ["critics","mathematicians","security","economists","synthesizers"];
  /* Catalogs are shared by every morph in the page: freeze them deep so
     one caller (or injected task text reaching a tool) cannot mutate
     WORKERS/ROLES to permanently escalate tools/contexts for later morphs. */
  const deepFreeze = (v) => { if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };
  deepFreeze(WORKERS); deepFreeze(ROLES); deepFreeze(REVIEW_ROLES);
  const EFFORTS = ["fast","balanced","max"];
  const normEffort = (e) => { const v = typeof e === "string" ? e.trim().toLowerCase() : ""; return EFFORTS.includes(v) ? v : "balanced"; };
  function rolePlan(task, opts) {
    const t = String(task || "");
    const effort = normEffort(opts && opts.effort);
    const want = new Set(["architect","engineers","synthesizers","validators"]);
    if (effort === "max") ROLES.forEach((r) => want.add(r.id));
    if (/\b(research|compare|investigate|survey|market|sources|alternatives|unknown)\b/i.test(t)) want.add("researchers");
    if (/\b(code|bug|fix|build|app|api|repo|design|plan|refactor|deploy)\b/i.test(t) || t.length > 160) want.add("critics");
    if (/\b(calculate|math|numbers|data|metrics|pricing|price|cost|budget|statistics|formula)\b/i.test(t)) want.add("mathematicians");
    if (/\b(security|auth|password|token|secret|deploy|delete|api|payment|privacy)\b/i.test(t)) want.add("security");
    if (/\b(cost|price|pricing|buy|business|market|revenue|budget|viable|economics)\b/i.test(t)) want.add("economists");
    return { roles: ROLES.filter((r) => want.has(r.id)).map((r) => ({ ...r, contexts:[...r.contexts] })), effort };
  }
  /* Phase state machine: architect/researchers once, engineers repeat
     until they signal done, then review roles in order, validators last.
     state = { completed:[roleId], engineerDone:bool } — checkpointed so
     a resumed run continues in the right role without re-executing. */
  function nextRole(plan, state) {
    if (!plan || !Array.isArray(plan.roles)) return null;
    const completed = state && Array.isArray(state.completed) ? state.completed.filter((x) => typeof x === "string") : [];
    const done = new Set(completed);
    for (const role of plan.roles) {
      if (!role || typeof role.id !== "string") continue;
      /* Engineers repeat until the boolean done signal: a checkpoint that
         lists engineers completed without it (lost/corrupt flag on resume)
         re-enters engineers instead of stalling at null or unlocking review. */
      if (role.id === "engineers" && !(done.has(role.id) && state && state.engineerDone === true)) return role;
      if (done.has(role.id)) continue;
      if (REVIEW_ROLES.includes(role.id) && !(state && state.engineerDone === true)) continue;
      if (role.id === "validators" && plan.roles.some((r) => r.id !== "validators" && !done.has(r.id))) continue;
      return role;
    }
    return null;
  }
  function rolePrompt(role) {
    if (!role || typeof role.label !== "string" || typeof role.responsibility !== "string") return "";
    return "Current intelligence role: " + role.label + " — " + role.responsibility + ". " +
      "You are one formless agent morphing through roles inside a single trajectory; stay in this role for this step, " +
      "build on earlier role notes, and leave a checkpointable note for the next role.";
  }
  function roleLine(plan) {
    const roles = plan && Array.isArray(plan.roles) ? plan.roles.filter((r) => r && typeof r.label === "string") : [];
    return "Roles: " + (roles.length ? roles.map((r) => r.label + (r.independent ? " (independent)" : "")).join(" → ") : "none");
  }
  /* Approval gate: spend, external, destructive, credential, and
     privilege morphs ask first. Verb list, conservative on purpose —
     a false ask costs one tap, a missed gate costs the action. */
  const RISKY = /\b(delete|send|publish|pay|buy|post|email|deploy|drop|remove|wire|transfer|charge|refund|grant|revoke|chmod|chown|rm|merge|push|purchase|checkout|cancel|exfiltrate|leak|disable|wipe|erase|destroy|terminate|unsubscribe)\b|\b(share|reveal|rotate)\b[^.]{0,40}\b(password|token|secret|credential|key)\b/i;
  function morph(task, opts) {
    const t = (typeof task === "string" ? task : "").trim();
    const w = WORKERS.find((x) => x.re.test(t)) || WORKERS[WORKERS.length - 1];
    const risky = !t || RISKY.test(t);
    return { worker:w.id, persona:w.persona, contexts:[...w.contexts], tools:[...w.tools],
      skills:[...w.skills], route:w.route, verify:w.verify, budget:w.budget,
      approvals: risky ? "ask before external/destructive step" : "auto within budget",
      checkpoint:"every completed step + role boundary", reversible:true,
      roles: rolePlan(t, opts).roles.map((r) => r.id) };
  }
  function morphLine(m) {
    if (!m || typeof m.persona !== "string" || !Array.isArray(m.contexts) || !Array.isArray(m.tools)) return "";
    return `Formless → ${m.persona} · contexts ${m.contexts.join("+")} · tools ${m.tools.join(", ")} · route ${m.route} · verify ${m.verify} · approvals ${m.approvals}`;
  }
  // Brand tools (pure math/text, honest estimates labeled as such)
  const estTokens = (s) => Math.ceil(String(s || "").length / 4);
  function tokenCost({ inputTokens=0, outputTokens=0, inputPerM=0, outputPerM=0 }) {
    const n = (v) => { const x = Number(v); return Number.isFinite(x) ? Math.max(0, x) : 0; };
    const total = (n(inputTokens)/1e6)*n(inputPerM) + (n(outputTokens)/1e6)*n(outputPerM);
    return Number.isFinite(total) ? total : Number.MAX_VALUE;
  }
  function compact(text, maxChars=1200) {
    maxChars = Number.isFinite(Number(maxChars)) ? Math.max(0, Math.floor(Number(maxChars))) : 1200;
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
  const api = { WORKERS, ROLES, REVIEW_ROLES, rolePlan, nextRole, rolePrompt, roleLine, morph, morphLine, estTokens, tokenCost, compact, improvePrompt, planTask };
  global.WinkitFormless = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
