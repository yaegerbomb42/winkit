/* Winkit formless agent: task+context in -> worker morph out.
   Pure, deterministic, no network. Browser global + Node export for tests. */
(function (global) {
  "use strict";
  const WORKERS = [
    { id:"browser-operator", persona:"Browser operator", re:/\b(browser|website|web ?site|click|screenshot|navigate|form|checkout pages?|log ?in to)\b/i,
      contexts:["task","web","tools"], tools:["browser","screenshot","approvals"], skills:["web operation","grounding"],
      route:"vision-capable model", verify:"screenshot + state check", budget:"balanced" },
    { id:"validator", persona:"Independent validator", re:/\b(validate|verify|audit the output|test every claim|fact[- ]?check)\b/i,
      contexts:["task","output"], tools:["tests","files"], skills:["verification"],
      route:"strongest reasoning model", verify:"independent-context check", budget:"balanced" },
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
      if (role.id === "validators" && plan.roles.some((r) => r && typeof r.id === "string" && r.id !== "validators" && !done.has(r.id))) continue;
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
  /* Approval classifier: spend, external, destructive, credential, and
     privilege morphs are labeled "ask first". This only labels the morph —
     enforcement (actually asking, and blocking until approved) is the
     caller's job; nothing here stops an action by itself. Verb stems with
     inflections (deleting/paying/deploying/...), conservative on purpose —
     a false ask costs one tap, a missed label costs the action. Noun forms
     (payment, refunds, deployment, merger) stay unflagged. */
  const RISKY = /\b(delet(e|es|ed|ing)|send(s|ing)?|sent|publish(es|ed|ing)?|pay(s|ing)?|paid|buy(s|ing)?|bought|post(s|ed|ing)?|email(s|ed|ing)?|deploy(s|ed|ing)?|drop(s|ped|ping)?|remov(e|es|ed|ing)|wir(e|es|ed|ing)|transfer\w*|charg(e|es|ed|ing)|refund(ed|ing)?|grant(s|ed|ing)?|revok(e|es|ed|ing)|chmod|chown|rm|merg(e|es|ed|ing)|push(es|ed|ing)?|purchas(e|es|ed|ing)|checkout|cancel(s|led|ling|ed|ing)?|exfiltrat(e|es|ed|ing)|leak(s|ed|ing)?|disabl(e|es|ed|ing)|wip(e|es|ed|ing)|eras(e|es|ed|ing)|destroy(s|ed|ing)?|terminat(e|es|ed|ing)|subscrib(e|es|ed|ing)|unsubscrib(e|es|ed|ing)|spend(s|ing)?|spent|truncat(e|es|ed|ing)|overwrit(e|es|ing|ten)|reset\w*|authori[sz]\w*)\b|\b(show|give|reveal|share|rotate|upload|send|post|publish|reset)\b[^.]{0,40}\b(password|token|secret|credential|key)s?\b|\b(give|grant(s|ed|ing)?)\b[^.]{0,40}\b(admin|root|sudo|access|permissions?)\b|\bmake\b[^.]{0,30}\bpublic\b/i;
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
    if (!m || typeof m.persona !== "string" || !Array.isArray(m.contexts) || !Array.isArray(m.tools) ||
        typeof m.route !== "string" || typeof m.verify !== "string" || typeof m.approvals !== "string") return "";
    return `Formless → ${m.persona} · contexts ${m.contexts.join("+")} · tools ${m.tools.join(", ")} · route ${m.route} · verify ${m.verify} · approvals ${m.approvals}`;
  }
  /* Morph transition record: checkpointed at the boundary, reversible to
     the prior form, approval-gated when the new form escalates to
     external/destructive/spend tools or the task itself is risky. The
     record is what daemon journal + studio lanes render; enforcement of
     approvalRequired stays with the approval gate, never the label. */
  const ESCALATING = /^(browser|calendar|connectors|git|shell|approvals)$/;
  function morphTransition(fromTask, toTask, opts) {
    const from = morph(fromTask, opts), to = morph(toTask, opts);
    const added = to.tools.filter((x) => !from.tools.includes(x));
    const removed = from.tools.filter((x) => !to.tools.includes(x));
    const risky = RISKY.test(String(toTask || ""));
    return { from: from.worker, to: to.worker, fromPersona: from.persona, toPersona: to.persona,
      checkpoint: true, reversible: true,
      approvalRequired: risky,
      toolsAdded: added, toolsRemoved: removed,
      contexts: [...to.contexts], skills: [...to.skills], route: to.route, verify: to.verify,
      roles: to.roles };
  }
  /* Role lanes for telemetry: one lane per planned role, state derived
     from checkpointed role state (done/active/wait). Pure + deterministic
     so browser, daemon, and replay render the same lanes. */
  function formLanes(task, state, opts) {
    const plan = rolePlan(task, opts);
    const completed = new Set(state && Array.isArray(state.completed) ? state.completed : []);
    const active = nextRole(plan, state || {});
    return plan.roles.map((r) => ({ id: r.id, label: r.label, routeTier: r.routeTier,
      checkpoint: true, independent: r.independent === true,
      state: completed.has(r.id) && !(r.id === "engineers" && !(state && state.engineerDone === true))
        ? "done" : active && active.id === r.id ? "active" : "wait" }));
  }
  // Brand tools (pure math/text, honest estimates labeled as such)
  const estTokens = (s) => Math.ceil(String(s || "").length / 4);
  function tokenCost({ inputTokens=0, outputTokens=0, inputPerM=0, outputPerM=0 }) {
    const vals = [inputTokens, outputTokens, inputPerM, outputPerM].map(Number);
    /* Fail safe: an unbounded operand (Infinity tokens or price) must
       never read as free — MAX_VALUE trips any budget check. NaN
       (missing/garbage input) and negatives count as 0. */
    if (vals.some((x) => x === Infinity)) return Number.MAX_VALUE;
    const n = (x) => Number.isFinite(x) ? Math.max(0, x) : 0;
    const total = (n(vals[0])/1e6)*n(vals[2]) + (n(vals[1])/1e6)*n(vals[3]);
    return Number.isFinite(total) ? total : Number.MAX_VALUE;
  }
  function compact(text, maxChars=1200) {
    /* null/undefined/non-finite cap -> 1200 default (Number(null) is 0,
       which would silently empty the output); explicit 0 stays 0. */
    const cap = Number(maxChars);
    maxChars = maxChars == null || !Number.isFinite(cap) ? 1200 : Math.max(0, Math.floor(cap));
    const s = String(text || "").replace(/\s+/g, " ").trim();
    if (s.length <= maxChars) return { text:s, saved:0 };
    const sentences = s.match(/[^.!?]+[.!?]+/g) || [s];
    const scored = sentences.map((x,i)=>({x,i,score:(/\d|must|never|always|key|important/i.test(x)?2:0)+Math.min(2,x.length/120)}))
      .sort((a,b)=>b.score-a.score);
    /* Count trimmed sentences plus the join separators between them, so
       the joined output can never exceed maxChars (sentences without a
       space after punctuation have no leading space to absorb the join). */
    let used = 0; const kept = [];
    for (const {x,i} of scored) {
      const t = x.trim();
      const cost = t.length + (kept.length ? 1 : 0);
      if (used + cost > maxChars) continue;
      kept.push({x:t,i}); used += cost;
    }
    kept.sort((a,b)=>a.i-b.i);
    const result = (kept.map(k=>k.x).join(" ") || s.slice(0, maxChars)).slice(0, maxChars);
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
  const api = { WORKERS, ROLES, REVIEW_ROLES, rolePlan, nextRole, rolePrompt, roleLine, morph, morphLine, morphTransition, formLanes, estTokens, tokenCost, compact, improvePrompt, planTask };
  global.WinkitFormless = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
