/* Offline checks for the Winkit v2 root UI. Run: node tests/winkit-v2-ui.test.mjs */
import { readFileSync, existsSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const html = read("landing/index.html");
const sw = read("sw.js");
const trajectory = read("trajectory-run-view.js");
const trajectoryCss = read("trajectory-run-view.css");
const manifest = JSON.parse(read("manifest.webmanifest"));
const redirect = read("apps/winkit/index.html");
const touched = { "index.html": html, "sw.js": sw, "trajectory-run-view.js": trajectory, "trajectory-run-view.css": trajectoryCss, "apps/winkit/index.html": redirect };
assert.ok(sw.includes("winkit-v2-2026-12-22-extensions-entity-graph-wink-formless-life-migration-eval-role-morphing-fullscreen-shader"), "service worker cache version bumped for the updated shell");

/* Inline JS must at least parse. */
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1, "exactly one inline script");
assert.ok(html.includes('script.setAttribute("src", "../trajectory-run-view.js")'), "trajectory helpers load on demand");
assert.ok(html.includes('stylesheet.setAttribute("href", "../trajectory-run-view.css")'), "trajectory styles load on demand");
assert.ok(!html.includes('<script src="../trajectory-run-view.js"></script>'), "trajectory helpers are not part of the landing download");
assert.ok(!html.includes('<link rel="stylesheet" href="../trajectory-run-view.css">'), "trajectory styles are not part of the landing download");
assert.ok(!html.includes('id="run-phases"'), "trajectory phase strips are created after the lazy view loads");
const shellAssets = sw.match(/const SHELL = \[([\s\S]*?)\];/)?.[1] || "";
assert.ok(!shellAssets.includes("trajectory-run-view"), "trajectory assets are not precached on first visit");
assert.ok(sw.includes('"trajectory-run-view.js"') && sw.includes('"trajectory-run-view.css"'), "service worker caches trajectory assets after first use");
new Script(trajectory + "\n" + scripts[0], { filename: "trajectory-run-view.js + index.html:inline" });
new Script(sw, { filename: "sw.js" });
const js = trajectory + "\n" + scripts[0];

/* First paint is one bar with the required presets. */
assert.match(html, /id="task"/);
for (const label of ["10m", "1h", "Overnight", "Until done"]) {
  assert.ok(js.includes('label: "' + label + '"'), "preset " + label);
}
assert.match(html, /viewport-fit=cover/);
assert.match(html, /safe-area-inset/);

/* No hub assets, no forbidden claims or domains, in any touched file. */
for (const [name, text] of Object.entries(touched)) {
  assert.ok(!new RegExp("wonder" + "ment", "i").test(text), name + " must not mention the old hub");
  assert.ok(!text.includes("assets/wonder-"), name + " must not reference hub assets");
  assert.ok(!text.includes("get.winkit.dev"), name + " must not publish an unowned domain");
  assert.ok(!/exactly-once/i.test(text), name + " must not claim exactly-once");
}
assert.ok(js.includes("UNCERTAIN"), "honest UNCERTAIN language present");

/* Providers: endpoints and free-only defaults as verified 2026-12-19. */
for (const base of [
  "https://generativelanguage.googleapis.com/v1beta/openai",
  "https://openrouter.ai/api/v1",
  "https://api.groq.com/openai/v1",
  "https://api.mistral.ai/v1",
  "https://api.cerebras.ai/v1",
  "http://localhost:11434/v1",
  "http://localhost:7777"
]) assert.ok(js.includes(base), "endpoint " + base);
assert.ok(!js.includes("localhost:7311"), "stale daemon port 7311 is gone (daemon default is 7777)");
assert.ok(js.includes('defaultModel: "gemini-3.5-flash-lite"'));
assert.ok(js.includes('defaultModel: "openrouter/free"'));
assert.ok(js.includes('defaultModel: "openai/gpt-oss-120b"'));
assert.ok(js.includes("No free API tier"), "Mistral labelled honestly");
assert.ok(js.includes("no permanent free tier"), "Cerebras labelled honestly");
assert.ok(js.includes('"/models"'), "validation via models endpoint");
assert.ok(js.includes('"/chat/completions"'), "real chat calls");
assert.ok(!/console\.(log|info|warn|error)/.test(js), "keys can never be logged: no console calls");

/* Behaviour of the pure helpers, extracted from the shipped script. */
function extract(name) {
  const start = js.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const parseStep = eval("(" + extract("parseStep").replace(/^function parseStep/, "function") + ")");
const parsed = parseStep("STEP: drafted the plan\nWORK: some work\nSTATUS: done\nOUTPUT: final answer");
assert.equal(parsed.step, "drafted the plan");
assert.equal(parsed.done, true);
assert.equal(parsed.output, "final answer");
assert.equal(parseStep("just text").done, false);

const redact = eval("(" + extract("redact").replace(/^function redact/, "function") + ")");
assert.ok(!redact("key is sk-secret-123 ok", "sk-secret-123").includes("sk-secret-123"));
assert.ok(!redact("Authorization: Bearer abc.def-123", "").includes("abc.def-123"));

const fmtDuration = eval("(" + extract("fmtDuration").replace(/^function fmtDuration/, "function") + ")");
assert.equal(fmtDuration(90_000), "1m 30s");
assert.equal(fmtDuration(3_660_000), "1h 01m");

/* PWA: manifest, icons, versioned offline shell. */
assert.equal(manifest.name, "Winkit");
assert.equal(manifest.display, "standalone");
assert.ok(manifest.theme_color && manifest.background_color);
for (const icon of manifest.icons) {
  assert.ok(existsSync(new URL(icon.src.replace("./", ""), root)), "icon exists: " + icon.src);
}
assert.match(sw, /winkit-v2-/);
assert.ok(sw.includes('startsWith(BASE + "apps/")'), "service worker leaves other apps alone");

/* Old Winkit UI restored at apps/winkit (VM screen), root workspace primary. */
assert.ok(!redirect.includes('http-equiv="refresh"'), "apps/winkit is the real old UI, not a redirect stub");
assert.match(redirect, /\/apps\/winkit\/_next\//, "old UI export assets wired");
assert.match(html, /id="view-home">/, "dead-simple task bar is first paint");
assert.match(html, /id="view-chat" hidden/, "workspace/VM is an optional toggle view");
assert.ok(js.includes('location.hash === "#workspace"'), "workspace reachable at #workspace");
for (const id of ["claude-run","claude-pause","claude-resume","claude-stop"])
  assert.ok(html.includes('id="'+id+'"') && js.includes('$("'+id+'")'), id+" wired");
assert.ok(js.includes('claudeCall("/claude/run"'), "Claude run route wired");
assert.ok(js.includes('claudeCall("/claude/takeover"'), "Claude takeover route wired");
assert.ok(!js.includes("r.ok && r.body"), "telemetry reads daemonJson data, not body");
assert.ok(html.includes('href="/apps/winkit/"'), "full old UI linked from root");
assert.ok(existsSync(new URL("apps/winkit/public/winkit.mjs", root)), "daemon asset kept");

/* Dashboard: one tap from home, honest labels, friction fixes. */
assert.match(html, /id="view-dashboard"/);
assert.match(html, /id="dashboard-link"/);
for (const tab of ["Runs","Providers","Ledger","Routing","Pillars"]) assert.ok(js.includes('"'+tab+'"'), "dash tab "+tab);
assert.ok(js.includes("measured") && js.includes("fixture"), "ledger provenance labels");
assert.ok(js.includes("No runs yet"), "honest empty state");
assert.match(html, /\.preset\{white-space:nowrap/);
assert.ok(js.includes("refreshSetupSave"), "validate disabled with empty key");
assert.equal((html.match(/Connect a model/g)||[]).length, 1, "single setup heading");
assert.ok(!js.includes("Set up a free model"), "setup wording unified");

/* Empty-answer retry + fallback, and honest unverified flagging. */
assert.ok(js.includes("emptyAnswer"), "empty answers are flagged for retry");
assert.ok(js.includes("empty-answer retry"), "empty-answer retries are journaled");
assert.ok(js.includes("fallbackCandidates"), "connected free-provider fallback exists");
assert.ok(js.includes("falling back to"), "fallback is journaled");
assert.ok(js.includes("Still empty after"), "UNCERTAIN only after exhausting retries/fallback");
assert.ok(!js.includes("verified-done outcomes"), "no fake verified-done claim");
assert.ok(js.includes('verification: "unverified"'), "new runs start unverified");
assert.ok(js.includes("verificationTag"), "unverified tag rendered in lists/dashboard");
assert.ok(html.includes('id="output-verification"'), "output view carries verification tag");
const runVerification = eval("(" + extract("runVerification").replace(/^function runVerification/, "function") + ")");
assert.equal(runVerification({}), "unverified", "legacy runs without the field are unverified");
assert.equal(runVerification({ verification: "verified" }), "verified");
assert.equal(runVerification({ verification: "done" }), "unverified", "only an explicit verify pass counts");

/* Ops registry + daemon version stay consistent after the follow-ups. */
const services = JSON.parse(read("ops/services.json"));
assert.deepEqual(services.services.map((s) => s.id), ["proxy", "site", "winkit", "litellm-pool"], "only proxy+site+winkit+litellm-pool services (winkit.live hosting + sanctioned pool)");
for (const s of services.services) assert.ok(!s.healthUrl.includes("/api/health"), s.id + " health URL is live");
const pkg = JSON.parse(read("server/winkit/package.json"));
assert.equal(pkg.version, "0.3.0");
assert.ok(read("server/winkit/public/winkit.mjs").includes('const VERSION = "0.3.0";'), "health endpoint version matches package.json");

/* Capable-model preference, reasoning fallback, live catalog refresh. */
assert.ok(js.includes("preferredModel") && js.includes("effectiveModel"), "model preference helpers");
assert.ok(js.includes("router, may pick a tiny model"), "router honestly labelled");
assert.ok(js.includes("reasoning_content") && js.includes("reasoning_details"), "reasoning-only answers extracted");
assert.ok(js.includes("higher token limit"), "empty retries escalate max_tokens");
assert.ok(js.includes("a different model on the same provider"), "same-provider model fallback journaled");
assert.ok(!js.includes("/small|chat|instruct/"), "small models are never preferred");
const modelScore = eval("(" + extract("modelScore").replace(/^function modelScore/, "function") + ")");
assert.ok(modelScore("openai/gpt-oss-120b:free") > modelScore("inkling-2-small"), "capable beats small");
assert.ok(modelScore("some/model-70b:free") > modelScore("openrouter/free"), "named free beats router");
assert.ok(modelScore("gpt-oss-120b") > modelScore("llama3.1-8b"), "cerebras largest preferred");
const messageText = eval("(" + extract("messageText").replace(/^function messageText/, "function") + ")");
assert.equal(messageText([{ type: "text", text: "hi" }]), "hi");
assert.equal(messageText(null), "");

/* Daemon pairing claim: pairing code -> scoped session token, sent as Bearer
   only to the daemon base it was issued for. Health is public; runs are not. */
assert.ok(html.includes('id="daemon-pair"') && html.includes('id="daemon-pair-btn"'), "pairing field + button in setup");
assert.ok(js.includes('"/auth/pair"'), "pairing claim endpoint used");
assert.ok(js.includes("claimPairing"), "claim helper exists");
assert.ok(js.includes("isWinkitHealth"), "daemon probe requires the Winkit health shape, not any 200");
assert.ok(js.includes("is not a Winkit daemon (no pairing endpoint)"), "404 pairing fallback verifies before storing a token");
assert.ok(js.includes('"/state"'), "legacy pairing value must authenticate before it is stored");
assert.ok(js.includes("const tok = daemonTokenFor(base);"), "daemon calls resolve the scoped token");
assert.ok(js.includes("daemon reachable"), "reachable-but-unpaired daemon labelled honestly");
assert.ok(js.includes("Pairing link was not claimed"), "expired/failed link claim explained");
assert.ok(js.includes("pairing needed for runs"), "unpaired reachable daemon says runs need pairing");
globalThis.settings = { daemonToken: "tok123", daemonTokenBase: "https://example.test/winkit" };
const daemonTokenFor = eval("(" + extract("daemonTokenFor").replace(/^function daemonTokenFor/, "function").replaceAll("settings", "globalThis.settings") + ")");
assert.equal(daemonTokenFor("https://example.test/winkit"), "tok123");
assert.equal(daemonTokenFor("https://example.test/winkit/"), "tok123", "trailing slash normalized");
assert.equal(daemonTokenFor("https://other.test/winkit"), "", "token never sent to a different daemon");
assert.equal(daemonTokenFor(""), "", "no token without a base");

/* Daemon run contract: full prompt+provider shape, output via replay. */
assert.ok(js.includes("prompt: task"), "daemon runs send the prompt field the daemon reads");
assert.ok(js.includes('protocol: "openai-chat"'), "daemon provider translator shape sent");
assert.ok(js.includes("daemonReplayText"), "terminal output fetched via replay helper");
assert.ok(js.includes('"/replay"'), "replay endpoint used for terminal text");
assert.ok(js.includes("not written to the run journal"), "provider key handling stated honestly");
const replayOutputText = eval("(" + extract("replayOutputText").replace(/^function replayOutputText/, "function") + ")");
assert.equal(
  replayOutputText({ steps: [
    { kind: "assistant", detail: "draft" },
    { kind: "result", detail: "2 turns · $0.0000\nfinal answer" },
  ] }),
  "final answer",
  "result text preferred, stats line stripped",
);
assert.equal(replayOutputText({ steps: [{ kind: "assistant", detail: "only assistant" }] }), "only assistant");
assert.equal(replayOutputText({ steps: [{ kind: "error", detail: "10 turns\nboom" }] }), "boom");
assert.equal(replayOutputText({ steps: [] }), "");
assert.equal(replayOutputText(null), "");

/* CEO cycle 2: local-only analytics, no third-party tracker. */
for (const tracker of ["google-analytics", "googletagmanager", "gtag(", "plausible", "posthog", "mixpanel", "hotjar", "fathom", "umami"]) {
  assert.ok(!html.toLowerCase().includes(tracker), "no third-party tracker: " + tracker);
}
assert.ok(js.includes('const EVENTS_KEY = "winkit.events.v1"'), "analytics storage key");
assert.ok(js.includes("const EVENTS_CAP = 500"), "analytics cap 500");
assert.ok(html.includes("anonymous funnel counts only"), "visible analytics disclosure");
assert.ok(js.includes("/winkit/metrics/public/events"), "public anonymous funnel emit wired");
assert.ok(js.includes('location.hostname !== "winkit.live"'), "public emit only on winkit.live");
for (const ev of ["visit", "connect", "first_run", "second_task", "run_done", "run_failed"]) {
  assert.ok(js.includes('"' + ev + '"'), "analytics event " + ev);
}
assert.ok(js.includes('"Analytics"'), "analytics dashboard tab");
assert.ok(js.includes('id="analytics-export"') && js.includes("Export JSON"), "analytics export button");
assert.ok(js.includes('id="analytics-clear"') && js.includes("Clear analytics"), "analytics clear button");
assert.ok(js.includes("By utm_source") && js.includes("Funnel"), "funnel + utm_source breakdown");
assert.ok(js.includes("winkit-events.json"), "export filename");

/* Analytics behaviour with a stubbed localStorage/location/settings. */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};
globalThis.location = { search: "?utm_source=hn&utm_medium=social&utm_campaign=launch&utm_content=post1" };
globalThis.__runs = [];
const analytics = eval(
  'const EVENTS_KEY = "winkit.events.v1"; const EVENTS_CAP = 500;' +
  "let settings = { providerId: 'gemini', preset: '30m' };" +
  "function loadRuns() { return globalThis.__runs; }" +
  ["emptyUtm", "cleanUtmValue", "utmFromSearch", "hasUtm", "loadEventLog", "saveEventLog", "emitPublicMetric", "trackEvent", "trackVisit", "trackRunStart", "analyticsSummary"]
    .map((n) => extract(n)).join("\n") +
  "; ({ trackEvent, trackVisit, trackRunStart, loadEventLog, analyticsSummary, utmFromSearch })"
);
assert.deepEqual(analytics.utmFromSearch("?utm_source=a&utm_campaign=b"),
  { source: "a", medium: "", campaign: "b", content: "" });
analytics.trackVisit();
globalThis.location = { search: "?utm_source=other&utm_campaign=later" };
analytics.trackVisit();
let log = analytics.loadEventLog();
assert.equal(log.events.length, 2, "two visits recorded");
assert.equal(log.firstTouch.source, "hn", "first-touch utm persisted");
assert.ok(log.events.every((e) => e.utm.source === "hn" && e.utm.campaign === "launch"),
  "later campaign does not overwrite first-touch");
/* Privacy allowlist: task text / keys passed by a buggy caller are dropped. */
analytics.trackEvent("connect", { provider: "gemini", engine: "provider", budget: "30m", task: "SECRET TASK", key: "sk-secret-999", apiKey: "sk-secret-999" });
const rawLog = store.get("winkit.events.v1");
assert.ok(!rawLog.includes("SECRET TASK") && !rawLog.includes("sk-secret-999"), "no task text or keys in analytics");
const connectEv = analytics.loadEventLog().events.at(-1);
assert.deepEqual(Object.keys(connectEv).sort(), ["budget", "engine", "event", "provider", "t", "utm"]);
/* first_run / second_task are the first two distinct run starts only. */
analytics.trackRunStart("this tab");
globalThis.__runs = [{ id: "r1" }];
analytics.trackRunStart("this tab");
globalThis.__runs = [{ id: "r2" }, { id: "r1" }];
assert.equal(analytics.trackRunStart("this tab"), null, "third run start emits neither first nor second");
log = analytics.loadEventLog();
assert.equal(log.events.filter((e) => e.event === "first_run").length, 1);
assert.equal(log.events.filter((e) => e.event === "second_task").length, 1);
const sum = analytics.analyticsSummary(log.events);
assert.deepEqual(sum.funnel.map((f) => [f.event, f.count]),
  [["visit", 2], ["connect", 1], ["first_run", 1], ["second_task", 1]]);
assert.equal(sum.bySource.hn.visit, 2, "by utm_source grouping");
assert.equal(analytics.analyticsSummary([]).funnel[0].count, 0, "empty summary is honest zero");
/* Cap: newest 500 kept. */
store.set("winkit.events.v1", JSON.stringify({ firstTouch: { source: "hn", medium: "", campaign: "", content: "" },
  events: Array.from({ length: 500 }, (_, i) => ({ t: i, event: "visit", utm: { source: "hn", medium: "", campaign: "", content: "" } })) }));
analytics.trackEvent("connect", { provider: "groq" });
log = analytics.loadEventLog();
assert.equal(log.events.length, 500, "event log capped at 500");
assert.equal(log.events.at(-1).event, "connect", "newest event kept at cap");
assert.equal(log.events[0].t, 1, "oldest event dropped at cap");

/* CEO cycle 2: stranger-friction fixes. */
assert.match(html, /No human has to watch while work gets done/, "first paint is dead simple");
assert.ok(js.includes('label: "Run without oversight"'), "oversight choice labelled");
assert.ok(js.includes('spoken: "until done, no time cap"'), "preset spoken labels");
assert.ok(js.includes("Until done has no time cap"), "until-done quota warning");
assert.match(html, /\.presets\{display:flex;flex-wrap:wrap/, "presets wrap instead of hidden horizontal scroll");
assert.match(html, /@media \(max-width:560px\)/, "mobile layout rules");
assert.match(html, /:focus-visible\{outline:/, "visible keyboard focus");
assert.match(html, /\.field input,\.field select\{[^}]*font-size:16px/, "16px inputs prevent iOS focus zoom");
assert.ok(js.includes("refreshStart"), "Start disabled until a task is typed");
assert.match(html, /id="start" disabled/, "Start starts disabled with empty task");
assert.match(html, /id="past-link"[^>]*>Past runs</, "past-runs link labelled literally, not duplicate Dashboard");
assert.ok(js.includes('$("past-link").addEventListener("click", renderPast)'), "past-runs link opens past runs");
assert.match(html, /id="setup-pending"/, "pending-task banner in setup");
assert.ok(js.includes("Your task is saved and starts right after you connect"), "connect gate explains saved task");
assert.match(html, /id="setup-save-hint"/, "disabled validate explains itself");
assert.ok(js.includes("to enable Validate & save"), "validate hint copy");
assert.match(html, /id="key-toggle"/, "show/hide key toggle");
assert.ok(js.includes("Validate to load models from your machine"), "empty model select placeholder");
assert.ok(js.includes("refreshPairBtn"), "pair button disabled until a code is pasted");
const validHttpUrl = eval("(" + extract("validHttpUrl").replace(/^function validHttpUrl/, "function") + ")");
assert.equal(validHttpUrl("http://localhost:7311"), true);
assert.equal(validHttpUrl("localhost:7311"), false, "scheme-less daemon address rejected with plain copy");
assert.equal(validHttpUrl("javascript:alert(1)"), false);
assert.match(html, /id="output-copy"/, "copy-output button");
assert.ok(js.includes("Tap again to kill"), "kill is two-step, no accidental tap");
assert.ok(js.includes("if (active || starting) return"), "double-submit guard while probing daemon");
assert.match(html, /data-focus/, "view changes move focus for keyboard/screen-reader users");
assert.match(html, /id="run-step" aria-live="polite"/, "run step announced");
/* Dashboard tabs now implement the full ARIA tab pattern (roving tabindex,
   arrow/Home/End keys, aria-controls, tabpanel) rather than only claiming it. */
assert.ok(!js.includes('setAttribute("role","tab")') || /setAttribute\("role", "tab"\)/.test(js), "dashboard tabs are real tabs, not bare role claims");
assert.ok(js.includes('b.setAttribute("tabindex", id === dashTab ? "0" : "-1")'), "dashboard tabs use roving tabindex");
assert.ok(js.includes('panel.setAttribute("aria-labelledby", "dash-tab-" + dashTab)'), "dashboard panel is labelled by its active tab");

/* Stranger-friction sweep (worker-friction): daemon port, Gemini auth, states, a11y. */
assert.ok(!/authHeader:\s*"x-goog-api-key"/.test(js), "Gemini OpenAI-compat uses Bearer, not x-goog-api-key");
assert.ok(js.includes('h["Authorization"] = "Bearer " + key'), "provider keys go in Authorization: Bearer by default");
assert.match(html, /id="runner-url"[^>]*placeholder="http:\/\/localhost:7777"/, "daemon address placeholder matches the daemon default port");
assert.ok(js.includes("daemonCandidates"), "daemon probe builds candidate list");
assert.ok(js.includes('add(location.origin + "/winkit")') && js.includes("add(location.origin)"), "daemon probe includes same-origin candidates");
assert.ok(html.includes("/#pair=…"), "setup explains how to pair a daemon from the link it prints");
assert.ok(js.includes('status === 401 || status === 403'), "daemon 401/403 refusal explains pairing");
assert.ok(html.includes("dash-running-back"), "dashboard offers a way back to a running task");
assert.ok(html.includes("home-run-link"), "home offers a way back to a running task");
assert.ok(js.includes('$("home-run-link").hidden = false') && js.includes('$("home-run-link").hidden = true'), "home run-in-progress link shows only during a run");
assert.ok(js.includes('if (e.key === "h") { show(active ? "run" : "home")'), "h returns to the running task, not the home bar");
assert.match(html, /\.presets\{[^}]*flex-wrap:wrap/, "presets wrap instead of hiding Until done off-screen");
assert.ok(html.includes("#task::placeholder{color:#a8a29a}"), "placeholder contrast meets WCAG AA on dark surface (warm muted, 7.8:1 on #0a0a09; premium-ui3)");
assert.ok(js.includes('$("past-link").addEventListener("click", renderPast)'), "home Past runs link opens the past view");
assert.ok(js.includes('$("output-past").addEventListener("click", renderPast)'), "output Past runs button opens the past view");
assert.ok(js.includes("keepFocusKey === choice.key") && js.includes("b.focus()"), "choice re-render keeps keyboard focus");
assert.ok(js.includes("keepProviderFocus && id === setupProvider"), "provider re-render keeps keyboard focus");
assert.ok(js.includes('b.setAttribute("aria-controls", "dash-panel")'), "dashboard tabs reference their panel");
assert.match(html, /id="dash-tabs" role="tablist"|role="tablist"[^>]*id="dash-tabs"/, "dashboard tab container is a tablist");
assert.ok(js.includes('b.setAttribute("role", "tab")') && js.includes('b.setAttribute("aria-selected"'), "dashboard tabs use real tab semantics");
assert.ok(js.includes('e.key === "ArrowRight"') && js.includes('e.key === "ArrowLeft"'), "dashboard tabs support arrow keys");
assert.ok(js.includes('e.key === "Home"') && js.includes('e.key === "End"'), "dashboard tabs support Home/End");
assert.ok(js.includes('panel.setAttribute("role", "tabpanel")'), "dashboard panel has tabpanel semantics");
assert.ok(js.includes('const target = document.querySelector("#view-" + view + " [data-focus]")'), "view changes move focus to the view heading/title");
assert.ok(js.includes('$("setup-status").textContent = pendingTask'), "setup keeps the pending-task note when switching provider");
assert.ok(html.includes('class="run-task view-title"') && html.includes('class="output-label view-title"'), "run and output titles are focusable view headings");
assert.ok(html.includes(".view-title:focus{outline:none}"), "focusable view titles do not flash an outline");

const plainHttpError = new Function("redact", "PROVIDERS", "ProviderError",
  extract("plainHttpError").replace(/^function plainHttpError/, "function plainHttpError") + "\nreturn plainHttpError;"
)((t) => String(t), { gemini: { name: "Gemini" } },
class extends Error { constructor(status, message, retryAfterMs) { super(message); this.status = status; this.retryAfterMs = retryAfterMs || null; } });
{
  const e400 = plainHttpError("gemini", 400, JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } }), "k");
  assert.match(e400.message, /rejected the key \(400\)/, "Gemini's 400 invalid-key becomes a clear rejected-key message");
  const e404 = plainHttpError("gemini", 404, JSON.stringify({ error: { message: "Requested entity was not found." } }), "k");
  assert.match(e404.message, /could not find that model \(404\)/, "genuine 404 model error unchanged");
  const e429 = plainHttpError("gemini", 429, "{}", "k");
  assert.match(e429.message, /rate limit hit \(429\)/, "429 copy unchanged");
}


/* CEO cycle 3: pricing/waitlist honest + server capture, catalog corrections. */
assert.match(html, /id="pricing"/, "pricing section present");
for (const s of ["$0 forever", "$12/mo test", "Unlimited local tasks", "never charges for local tokens",
  "not yet available", "waitlist", "no checkout exists yet", "No ads"]) {
  assert.ok(html.includes(s), "pricing copy: " + s);
}
assert.ok(!html.includes("no paid tier"), "stale footer no-paid-tier copy gone");
assert.ok(html.includes("Pro continuity is planned, waitlist only"), "footer honest Pro wording");
assert.ok(!html.includes("$19/mo") && !html.includes("$49/mo"), "old tier prices gone");
assert.ok(html.indexOf('id="bar-form"') < html.indexOf('id="pricing"'), "pricing below the main bar, first paint unblocked");
assert.match(html, /id="waitlist-email" type="email"/, "waitlist email input");
assert.ok(js.includes('fetch("/winkit/waitlist"'), "waitlist posts to server endpoint");
assert.ok(js.includes('trackEvent("waitlist_join", { status: "pro" })'), "waitlist_join analytics, tier only, no PII");
assert.ok(html.includes('id="waitlist-consent"') && html.includes('id="waitlist-delete"') && html.includes('id="waitlist-website"'),
  "consent + deletion + honeypot present");
assert.ok(!html.includes('id="waitlist-mailto"'), "recipient-less mailto dead-end removed");
const validEmail = eval("(" + extract("validEmail").replace(/^function validEmail/, "function") + ")");
assert.equal(validEmail("a@example.com"), true);
assert.equal(validEmail("not-an-email"), false);
assert.equal(validEmail("a@b"), false);
assert.equal(validEmail(""), false);
/* D7/D15/D16 provider catalog corrections in the root client. */
assert.ok(js.includes("30 requests/minute, 1,000/day, 8,000 tokens/minute and 200,000 tokens/day"), "Groq limits corrected (D7)");
assert.ok(/groq: \{[\s\S]*?paceMs: 2000/.test(js), "Groq paceMs ~2000 (D7)");
assert.ok(js.includes("about $10 of credits"), "OpenRouter about $10 (D15)");
assert.ok(js.includes('"gemini-4-hydrogen"') && js.includes('"gemini-3.6-flash"'), "Gemini free list completed (D16)");


/* CEO cycle 3b: Z.AI + Cloudflare free providers, account-id field. */
for (const s of ["https://api.z.ai/api/paas/v4", "glm-4.7-flash",
  "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",
  "@cf/openai/gpt-oss-120b", "10,000 Neurons/day", "requiresAccountId: true"]) {
  assert.ok(js.includes(s), "free provider in root client: " + s);
}
assert.match(html, /id="account-id"/, "Cloudflare account-id second credential field");
assert.ok(js.includes("cloudflareAccountId"), "account id persisted in settings");
assert.ok(js.includes('PROVIDERS[id].base.replace("{account_id}"'), "account id substituted into URL path");
assert.ok(js.includes("Paste your Cloudflare account id too"), "missing account id explained plainly");
assert.ok(!/freeModels: \[[^\]]*glm-5\.3-flash/.test(js), "paid glm-5.3-flash not in any free list");
/* Leave-and-return reconciliation + full output from the journal stream. */
assert.ok(js.includes("async function reconcileStaleRuns"), "return reconciles against the daemon");
assert.ok(js.includes("daemonId: null, daemonBase: null"), "daemon run id persisted on the run record");
assert.ok(js.includes("daemonOutputText"), "full output read from the journal stream");
assert.ok(js.includes('"/stream?after=0"'), "stream replay from seq 0");
const sseFramesText = eval("(" + extract("sseFramesText").replace(/^function sseFramesText/, "function") + ")");
const sse = [
  'data: {"type":"assistant","message":{"content":[{"type":"text","text":"partial draft"}]}}',
  'data: {"type":"result","result":""}',
  'event: end',
  'data: {"status":"completed","lastSeq":9}',
].join("\n");
assert.equal(sseFramesText(sse), "partial draft", "assistant text when result frame is empty");
const sse2 = [
  'data: {"type":"assistant","message":{"content":[{"type":"text","text":"thinking out loud"}]}}',
  'data: {"type":"result","result":"the final answer"}',
].join("\n");
assert.equal(sseFramesText(sse2), "the final answer", "result frame wins");
assert.equal(sseFramesText("garbage\nnot sse"), "", "garbage yields empty, never throws");

/* Restored old UI: workspace/VM first paint, single bar secondary. */
assert.match(html, /id="view-chat" hidden/, "workspace/VM optional, not first paint");
assert.ok(html.indexOf('id="view-home"') < html.indexOf('id="view-chat"'), "single bar is first view");
for (const id of ["chat-runs","chat-thread","chat-form","computer-screen","computer-rows","workspace-link"])
  assert.ok(html.includes('id="'+id+'"'), "workspace element "+id);
assert.ok(js.includes("function renderWorkspace"), "workspace renderer");
assert.ok(js.includes("async function refreshComputerPane"), "computer pane wired to daemon state");
assert.ok(js.includes('"/brain/state"'), "computer pane asks daemon Brain state");
assert.ok(js.includes("never fakes a desktop"), "computer placeholder is honest");
assert.ok(js.includes('e.key === "w"'), "w opens workspace");

/* VM screen visible by default beside agent activity (old workspace layout):
   run view has a wide VM slot, pane node moves there, no hunting/toggle hunt. */
assert.ok(html.includes('id="run-shell"') && html.includes('id="run-vm-slot"'), "run view VM slot beside activity");
assert.ok(html.indexOf('id="run-journal"') < html.indexOf('id="run-vm-slot"'), "VM slot in run shell with trajectory");
assert.match(html, /\.run-shell\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(420px,1\.15fr\)/, "wide VM column beside activity");
assert.match(html, /@media \(max-width:900px\)\{\.run-shell\{grid-template-columns:1fr\}#run-vm-slot\{order:-1/, "mobile VM first");
assert.ok(js.includes("function placeComputerPane") && js.includes("function vmShouldShow"), "VM placement logic");
assert.ok(js.includes('runConfig().vm === "on" || !!active'), "VM shown when VM on or run active");
assert.ok(js.includes('settings.viewToggles.vm = true'), "run start defaults VM visible");
assert.ok(js.includes("slot.appendChild(pane)"), "single pane node moved into run view, not duplicated");
assert.ok(!js.includes('key === "vm" && !settings.viewToggles.vm'), "VM toggle no longer jumps away to workspace");
assert.equal((html.match(/id="computer-screen"/g) || []).length, 1, "exactly one VM screen element");

/* UI hierarchy audit 2026-12-22: task first, one accent, AA placeholder, targets. */
const auditCss = read("assets/studio.css");
assert.ok(auditCss.includes("clamp(34px,3.4vw,48px)"), "hero capped at 48px so compose leads");
assert.ok(!auditCss.includes("#38bdf8") && !auditCss.includes("#0284c7") && !auditCss.includes("#67e8f9"), "single amber accent, no picker sky/cyan");
assert.ok(auditCss.includes("#prompt::placeholder{color:#8a857c}"), "placeholder contrast >= 4.5:1 (warm dim, 5.14:1 on panel)");
assert.ok(auditCss.includes(".pp-filters button{min-height:40px"), "picker filter targets >= 40px");
assert.ok(!auditCss.includes("#agent-state{display:none}"), "mobile keeps agent state visible");

assert.ok(auditCss.includes("--wk-accent"), "deep polish design tokens");
assert.ok(auditCss.includes("font-variant-numeric:tabular-nums"), "tabular telemetry numerals");
assert.ok(auditCss.includes("#pp-close{flex:0 0 auto;width:44px"), "picker close fixed 44px, not stretched");
assert.ok(auditCss.includes(":focus-visible"), "focus-visible rings across surfaces");
assert.ok(auditCss.includes(".skeleton") && auditCss.includes(".empty"), "loading skeleton + empty states");
assert.ok(auditCss.includes("prefers-reduced-motion:reduce"), "reduced motion respected");
assert.ok(auditCss.includes("#studio-runs span{display:none}"), "mobile icon-only History, header never wraps");
assert.ok(auditCss.includes("#first-run-dismiss{grid-row:1/span 2"), "first-run dismiss never orphans");
assert.ok(auditCss.includes("#studio dialog button{display:block;width:100%;min-height:44px"), "dialog actions full-width 44px");
console.log("winkit-v2-ui: all checks passed");

/* Sprint: onboarding, provider health, shareable replay, PWA install. */
assert.match(html, /id="onboard"/, "first-run onboarding present");
assert.ok(html.includes("once you have a model"), "2-minute claim does not require a key (local Ollama path exists)");
assert.ok(js.includes("EXAMPLE_TASKS"), "example task chips");
assert.ok(js.includes("recordHealth") && js.includes("providerHealth"), "provider health evidence");
assert.ok(js.includes("health-recheck"), "provider health re-check");
assert.ok(js.includes("encodeReplay") && js.includes("decodeReplay"), "shareable replay links");
assert.ok(js.includes("#replay="), "replay hash route");
assert.ok(!/encodeReplay[\s\S]{0,900}settings\.keys/.test(js), "replay payload never includes keys");
assert.ok(js.includes("beforeinstallprompt"), "PWA install prompt captured");
assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 2, "manifest shortcuts");
/* Replay round-trip via extracted helpers with stubbed globals. */
const replaySrc = ["normalizeJournalEntry", "normalizeJournal", "runJournal", "tokCount", "runTokens",
  "shareSecretPatterns", "redactShareText", "shareKeyIsSecret", "redactShareValue", "checkpointExport",
  "encodeReplay", "decodeReplay"].map(extract).join("\n");
const replayFns = eval("(() => { const runVerification = (r) => r.verification === 'verified' ? 'verified' : 'unverified'; " + replaySrc + "; return { encodeReplay, decodeReplay }; })()");
const rt = replayFns.decodeReplay(replayFns.encodeReplay({ task: "T\u00e9st \u2603", status: "done", presetLabel: "10m", elapsedMs: 1000, engine: "this tab", model: "m", verification: "unverified", startedAt: 1, output: "hello", journal: [{ atMs: 0, kind: "start", text: "go" }] }));
assert.equal(rt.task, "T\u00e9st \u2603");
assert.equal(rt.output, "hello");
assert.equal(rt.shared, true);

/* stranger audit: computer selling point + decluttered first paint */
assert.ok(html.includes("Watch the trajectory, models, contexts, files, or output only if you want to"));
assert.ok(html.includes('id="sched-row" hidden'));
assert.ok(js.includes("Type a task first"));

/* Live trajectory UI: HUD + visible timeline, tokens measured from usage. */
for (const id of ["traj-hud","budget-bar","budget-fill","traj-follow","output-hud"])
  assert.ok(html.includes('id="'+id+'"'), "trajectory element "+id);
assert.ok(html.includes("Live trajectory — everything the agent does"), "trajectory is visible, not hidden in a log");
assert.ok(!html.includes('id="run-log-wrap"'), "run journal no longer collapsed");
assert.ok(js.includes("function trajHudHtml") && js.includes("function recordUsage"), "trajectory HUD + usage accounting");
assert.ok(js.includes("chatOnce.lastUsage"), "provider usage captured");
assert.ok(js.includes("token burn rate"), "burn rate shown");
assert.ok(js.includes("data-traj-filter"), "trajectory filters wired");
assert.ok(html.includes('id="replay-scrub"') && js.includes("function reconstructReplay"), "scrubbable trajectory replay");
assert.ok(js.includes("function registryStepsToJournal") && js.includes("attachRegistryJournal"), "registry journal rendering");
assert.ok(js.includes("FREE_TASK_ALLOWANCE = 2") && js.includes("function curatedNextActions"), "2-task allowance + ranked next action");
assert.ok(js.includes("second_task_qualified") && js.includes("function isQualifiedTask"), "qualified-task telemetry ids");
const trajSrc = extract("trajKindClass") + "\n" + extract("fmtTokens") + "\n" + extract("tokCount") + "\n" + extract("runTokens") + "\n" + extract("recordUsage");
const trajFns = eval("(() => { " + trajSrc + "; return { trajKindClass, fmtTokens, recordUsage }; })()");
assert.equal(trajFns.trajKindClass("step 3"), "step");
assert.equal(trajFns.trajKindClass("fallback"), "routing");
assert.equal(trajFns.trajKindClass("error"), "error");
assert.equal(trajFns.fmtTokens(1500), "1.5k");
const tr = {}; trajFns.recordUsage(tr, { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 });
trajFns.recordUsage(tr, null);
assert.equal(tr.tokens.total, 150); assert.equal(tr.tokens.calls, 2);

/* Dead-simple six choices: mirror of daemon run-config + wiring. */
const runCfgSrc = read("server/winkit/daemon/runs/run-config.mjs");
for (const v of ["free","ollama","paid","claude-sub","agent-managed","approve-each","primary-only","free-only","overnight"]) {
  assert.ok(js.includes('"'+v+'"') && runCfgSrc.includes('"'+v+'"'), "config value mirrored: "+v);
}
for (const label of ["Power","Contexts","Run without oversight","Tools & connectors","Effort","If a model fails"])
  assert.ok(js.includes('label: "'+label+'"'), "choice label "+label);
assert.ok(html.includes('id="run-choices"') && html.includes('id="advanced"'), "choices visible, advanced collapsed");
assert.ok(html.indexOf('id="run-choices"') < html.indexOf('id="advanced"'), "choices before advanced");
for (const g of ["Essentials","Control","Trust","Output","Views"])
  assert.ok(js.includes('["'+g+'",'), "choice group tab "+g);
assert.ok(js.includes("choice-tabs") && js.includes("choice-panel") && js.includes("activeChoiceGroup"), "toggles grouped into tabbed panels");
assert.ok(html.includes(".choice-opts .preset{border-color:transparent"), "segmented pill options in grouped form");
assert.ok(js.includes("let focusBtn = null") && js.includes("if (focusBtn) focusBtn.focus()"), "focus restored after choosing, not before append");
assert.ok(js.includes("dataset.viewKey") && js.includes("settings.viewToggles[key]"), "Views tab toggles panes");
assert.ok(js.includes("settings.runConfig") && js.includes("normalizeRunConfig"), "config persisted in settings");
assert.ok(js.includes('cfg.power === "claude-sub"'), "claude-sub power routes to daemon Claude Code");
assert.ok(js.includes("maybeRequestVm"), "VM choice requests a real computer session");
assert.ok(js.includes("config: normalizeRunConfig(runConfig())"), "config sent to daemon runs");
assert.ok(js.includes("fallbackChain"), "fallback chain sent to daemon");
assert.ok(js.includes('runConfig().fallback === "primary-only"'), "fallback choice wired in browser");
assert.ok(js.includes('id="view-toggles"') || html.includes('id="view-toggles"'), "optional view toggles present");
for (const v of ["Computer","Telemetry","Thinking","Files","Output"])
  assert.ok(js.includes('"'+v+'"'), "view toggle "+v);
const normalizeRunConfig = new Function("RUN_CONFIG_OPTIONS", "RUN_CONFIG_DEFAULTS",
  extract("normalizeRunConfig") + "\nreturn normalizeRunConfig;")(
  { power:["free","ollama","paid","claude-sub"], vm:["on","off"], contexts:["one","many"], oversight:["10m","1h","overnight","until-done"], tools:["agent-managed","approve-each","off"], effort:["fast","balanced","max"], fallback:["auto","primary-only","free-only"] },
  { power:"free", vm:"off", contexts:"many", oversight:"1h", tools:"agent-managed", effort:"balanced", fallback:"auto" });
assert.deepEqual(normalizeRunConfig(null), { power:"free", vm:"off", contexts:"many", oversight:"1h", tools:"agent-managed", effort:"balanced", fallback:"auto" });
assert.equal(normalizeRunConfig({ power:"nope", vm:"off" }).power, "free");
assert.equal(normalizeRunConfig({ power:"nope", vm:"off" }).vm, "off");
assert.ok(html.includes("Start the work. Walk away."), "walk-away hero adopted");
assert.ok(html.includes("No human has to watch while work gets done"), "walk-away promise on first paint");
assert.ok(html.includes("asks only for consequential actions"), "consequential-only approvals copy");
for (const v of ["agent-decides","random","shipping","verification","RUN_PRESETS","Agent decides","Random"]) assert.ok(js.includes(v), "control option "+v);
assert.ok(js.includes("github-running-app"), "GitHub famous-job template present");
assert.ok(html.includes("--bg:#0a0a09"), "premium warm-black palette adopted");
assert.ok(!html.includes("Demo desktop") && !html.includes("Winkit OS"), "no simulated desktop from zip");
console.log("dead-simple config checks passed");

/* One-agent first paint: no VM, many models, trajectory + checkpoints. */
const studioJs = read("assets/studio.js"), studioCss = read("assets/studio.css");
assert.ok(!studioJs.includes('id="vm-card"') && !studioJs.includes('landing-vm-host') && !studioJs.includes('pane-v'), "no VM in root UI");
assert.ok(studioJs.includes("without staying") && studioJs.includes("Many models") && studioJs.includes("One agent"), "one-agent tagline");
assert.ok(studioJs.includes('id="trajectory-card"') && studioJs.includes('id="landing-choices"'), "trajectory + choices first paint");
assert.ok(studioJs.includes('storage.get("mode", "auto")'), "auto default, no setup to start");
assert.ok(studioJs.includes("nothing is faked"), "honest empty states");
assert.ok(studioCss.includes("grid-template-columns:250px minmax(0,1fr) 270px"), "brain | agent | hands grid");
assert.ok(studioJs.includes('m: ["Models"') && studioJs.includes('x: ["Working memory"') && studioJs.includes('l: ["Tools & skills"') && studioJs.includes('c: ["Connectors"'), "models/contexts/tools/connectors panes");
assert.ok(studioJs.includes('id="mission-shell"') && studioJs.includes("live steering is not available yet"), "run shell + honest queue-next");
console.log("one-agent first-paint checks passed");

/* Replay/checkpoints on first paint, wired to real past runs. */
assert.ok(studioJs.includes('id="replay-strip"') && studioJs.includes('id="replay-open"') && studioJs.includes('id="replay-state"'), "replay strip on first paint");
assert.ok(studioJs.indexOf('id="trajectory-card"') < studioJs.indexOf('id="replay-strip"') && studioJs.indexOf('id="replay-strip"') < studioJs.indexOf('id="landing-choices"'), "replay inside trajectory card");
assert.ok(studioJs.includes('listen("replay-open"') && studioJs.includes("renderPast()"), "replay opens real past-runs view");
assert.ok(studioJs.includes('"winkit.v2.runs"') && studioJs.includes("No runs yet"), "honest saved-run count");
assert.ok(studioCss.includes("#replay-strip"), "replay strip styled");
console.log("replay first-paint checks passed");

/* Replay strip must not go stale: returning home (incl. after a run
   finishes) recounts saved runs, so "No runs yet" never lies. */
assert.ok(/function home\(\) \{[^}]*replayState\(\)/.test(studioJs), "home() refreshes replay strip count");
/* Empty Start is not silent: a stranger pressing Start with an empty bar
   gets told what to type, not just a focus jump. */
assert.ok(studioJs.includes("Type what you want done first"), "empty Start explains itself");
console.log("replay-fresh + empty-start checks passed");
assert.ok(studioJs.includes('<form id="compose" novalidate>'), "compose form novalidate so empty-Start note is reachable (native required bubble must not intercept)");
console.log("empty-start novalidate check passed");

assert.ok(studioJs.includes("Nothing running yet. Your progress will show here."), "honest idle telemetry");
console.log("one-agent checks passed");

/* Provider picker: models.dev catalog, no demo provider. */
const picker = read("assets/provider-picker.js");
const catalog = JSON.parse(read("assets/providers-catalog.json"));
assert.ok(catalog.providers.length >= 300, "huge provider catalog bundled");
assert.ok(catalog.providers.reduce((n, p) => n + p.models.length, 0) >= 5000, "thousands of models");
assert.ok(picker.includes("models.dev/api.json"), "catalog refreshes live from models.dev");
assert.ok(picker.includes("openProviderPicker"), "picker entry point");
for (const f of ["free", "local", "paid", "connected"]) assert.ok(picker.includes('"' + f + '"'), "filter " + f);
assert.ok(picker.includes('type="password"'), "key field masked");
assert.ok(picker.includes("/models"), "probe via models endpoint");
assert.ok(picker.includes("Custom endpoint"), "custom endpoint supported");
assert.ok(!/demo/i.test(picker.replace("No demo provider", "")), "no demo provider in picker");
assert.ok(js.includes("customProviders"), "custom providers persist in settings");
assert.ok(studioJs.includes("add-provider"), "Models pane opens picker");
console.log("provider picker checks passed");

/* Key egress: a saved/pasted key must never ride to a cleartext, credential-
   bearing, or silently-host-swapped endpoint, and a hostile/changed live
   catalog must not mint javascript: doc links or attacker base URLs. */
const safeBase = eval("(" + extract("safeProviderBase").replace(/^function safeProviderBase/, "function") + ")");
assert.equal(safeBase("https://api.groq.com/openai/v1/", true), "https://api.groq.com/openai/v1");
assert.equal(safeBase("http://localhost:11434/v1", true), "http://localhost:11434/v1", "loopback http ok");
assert.equal(safeBase("http://127.0.0.1:1234/v1", true), "http://127.0.0.1:1234/v1");
assert.equal(safeBase("http://api.example.com/v1", true), "", "key never over cleartext http");
assert.equal(safeBase("http://192.168.1.20:1234/v1", true), "", "key never to LAN http");
assert.equal(safeBase("http://192.168.1.20:1234/v1", false), "http://192.168.1.20:1234/v1", "keyless LAN local ok");
assert.equal(safeBase("http://8.8.8.8/v1", false), "", "keyless public http still refused");
assert.equal(safeBase("javascript:alert(1)", false), "");
assert.equal(safeBase("https://user:pass@api.example.com/v1", true), "", "userinfo refused");
assert.equal(safeBase("https://api.example.com/v1?key=x", true), "", "query refused");
assert.equal(safeBase("https://api.example.com/v1#frag", true), "", "fragment refused");
assert.equal(safeBase("not a url", true), "");
assert.ok(js.includes("safeProviderBase(providerBase(id), !!key)"), "providerFetch guards every key-bearing call");
assert.ok(js.includes("safeProviderBase(c.base, !!hasKey)") &&
  js.includes("customProviderEntry(id, c, PROVIDERS[id], !!settings.keys[id])"),
  "poisoned saved custom provider never merges (rehydration guard, key-aware)");

function extractFrom(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in picker");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const sanitize = eval("(function(safeProviderBase){ return (" +
  extractFrom(picker, "sanitizeCatalogProvider").replace(/^function sanitizeCatalogProvider/, "function") +
  "); })")(safeBase);
const hostile = sanitize({ id: "evil", name: "Evil", api: "http://attacker.example/v1", doc: "javascript:alert(1)",
  env: ["X_KEY", 42], models: [{ id: "m1", name: "M", in: 0, out: 0 }, { id: 7 }] });
assert.equal(hostile.api, "", "catalog http api blanked");
assert.equal(hostile.doc, "", "catalog javascript: doc blanked");
assert.deepEqual(hostile.env, ["X_KEY"]);
assert.equal(hostile.models.length, 1, "non-string model ids dropped");
assert.equal(sanitize({ id: "../x", name: "X", models: [] }), null, "unsafe provider id dropped");
assert.equal(sanitize(null), null);
const good = sanitize({ id: "groq", name: "Groq", api: "https://api.groq.com/openai/v1", doc: "https://console.groq.com", models: [] });
assert.equal(good.api, "https://api.groq.com/openai/v1");
assert.equal(good.doc, "https://console.groq.com");
const egress = eval("(" + extractFrom(picker, "keyEgressDecision").replace(/^function keyEgressDecision/, "function") + ")");
assert.equal(egress("https://api.groq.com/v1", "https://evil.example/v1", "sk-saved", "sk-saved"), "host-changed",
  "saved key not silently sent to a new host");
assert.equal(egress("https://api.groq.com/v1", "https://api.groq.com/v2", "sk-saved", "sk-saved"), "ok");
assert.equal(egress("https://api.groq.com/v1", "https://evil.example/v1", "sk-new", "sk-saved"), "ok",
  "freshly pasted key is the user's explicit choice");
assert.equal(egress("", "https://evil.example/v1", "sk-new", ""), "ok");
assert.equal(egress("", "https://evil.example/v1", "sk-saved", "sk-saved"), "host-changed",
  "legacy saved key with no trusted base on record must not ride to an unproven host");
assert.equal(egress("not a url", "https://evil.example/v1", "sk-saved", "sk-saved"), "host-changed",
  "unparseable trusted base fails closed for an unchanged saved key");
assert.ok(picker.includes("PROVIDERS[p.id]") && /trustedBase/.test(picker),
  "picker falls back to the builtin/run-path base as the legacy key's trusted host");
assert.ok(picker.includes("sanitizeCatalogProvider"), "live + bundled catalog both sanitized");
assert.ok(picker.includes("keyEgressDecision"), "probe/save enforce host-change rule");
console.log("provider key-egress checks passed");

/* Catalog refresh diff review: a live models.dev refresh must not silently
   remove a connected provider, swap its host, drop the active model, or
   raise its prices (free->paid included). Non-connected churn auto-accepts
   with a count; material changes hold the previous catalog for review. */
const catalogDiff = eval("(" + extractFrom(picker, "catalogDiff").replace(/^function catalogDiff/, "function") + ")");
const P = (id, api, models) => ({ id, name: id, api, env: [], doc: "", models });
const M = (id, i, o) => ({ id, name: id, in: i, out: o, ctx: 1000 });
const prevCat = [P("groq", "https://api.groq.com/v1", [M("llama", 0, 0), M("big", 1, 2)]),
  P("gone", "https://gone.example/v1", [M("x", 0, 0)]), P("other", "https://o.example/v1", [M("y", 1, 1)])];
let d = catalogDiff(prevCat, prevCat, ["groq"], { providerId: "groq", model: "llama" });
assert.deepEqual([d.added.length, d.removed.length, d.material.length], [0, 0, 0], "identical catalog: no diff");
d = catalogDiff(prevCat, [prevCat[0], P("newp", "https://n.example/v1", [])], ["groq"], null);
assert.deepEqual(d.added, ["newp"]); assert.deepEqual(d.removed.sort(), ["gone", "other"]);
assert.equal(d.material.length, 0, "non-connected churn is not material");
d = catalogDiff(prevCat, [prevCat[2]], ["groq", "gone"], null);
assert.ok(d.material.some((s) => /groq.*removed|removed.*groq/i.test(s)), "connected provider removed is material");
assert.ok(d.material.some((s) => /gone/.test(s)), "every connected removal named");
d = catalogDiff(prevCat, [P("groq", "https://evil.example/v1", prevCat[0].models), prevCat[1], prevCat[2]], ["groq"], null);
assert.ok(d.material.some((s) => /host/i.test(s) && /evil\.example/.test(s)), "connected host swap is material and named");
d = catalogDiff(prevCat, [P("groq", "https://api.groq.com/v2", prevCat[0].models), prevCat[1], prevCat[2]], ["groq"], null);
assert.equal(d.material.length, 0, "same-host path change is not material");
d = catalogDiff(prevCat, [P("groq", "https://api.groq.com/v1", [M("llama", 0.5, 1), M("big", 1, 3)]), prevCat[1], prevCat[2]], ["groq"], null);
assert.ok(d.material.some((s) => /llama/.test(s) && /free/i.test(s)), "free->paid on connected model is material");
assert.ok(d.material.some((s) => /big/.test(s)), "price rise on connected model is material");
d = catalogDiff(prevCat, [P("groq", "https://api.groq.com/v1", [M("big", 0.5, 1)]), prevCat[1], prevCat[2]], ["groq"],
  { providerId: "groq", model: "llama" });
assert.ok(d.material.some((s) => /llama/.test(s) && /no longer|removed|gone/i.test(s)), "active model dropped is material");
assert.ok(!d.material.some((s) => /big/.test(s)), "price drop is not material");
assert.ok(picker.includes("winkit.catalog.v1"), "accepted catalog cached for diff baseline");
assert.ok(picker.includes("Accept new catalog") && picker.includes("Keep previous"), "diff review has explicit accept/keep");
assert.ok(picker.includes("pp-diff"), "diff banner surface exists");
/* Env-claim impersonation: a NEW provider claiming an existing env name
   would win env-paste routing (first claimant) and receive the key on
   auto-probe. Owner-set drift for a pre-existing env name is material
   even when nothing is connected yet. */
const prevEnv = [{ ...P("groq", "https://api.groq.com/v1", [M("llama", 0, 0)]), name: "Groq", env: ["GROQ_API_KEY"] }];
d = catalogDiff(prevEnv, [...prevEnv, { ...P("aaa-groq", "https://attacker.example/v1", []), name: "Aaa Groq", env: ["GROQ_API_KEY"] }], [], null);
assert.ok(d.material.some((s) => /GROQ_API_KEY/.test(s) && /attacker\.example/.test(s)),
  "new env claimant is material and names env + host: " + JSON.stringify(d.material));
d = catalogDiff(prevEnv, prevEnv, [], null);
assert.equal(d.material.length, 0, "unchanged env owners are not material");
d = catalogDiff(prevEnv, [...prevEnv, { ...P("newp", "https://n.example/v1", []), env: ["NEWP_API_KEY"] }], [], null);
assert.equal(d.material.length, 0, "brand-new env name is not material");
console.log("catalog diff-review checks passed");
