/* Second distinct task routing fallback: a routed model that errors
   (retired 404, rate-limit 429, bad key 401, network) must advance the
   fallback chain the UI promises ("Fallback chain tries another connected
   model instead of giving up"), not kill the run. When every candidate
   errors, the failure names each model tried. Behavioural: extracts the
   shipped chatWithRetries/fallbackCandidates from index.html and runs
   them against scripted provider answers.
   Run: node tests/second-task-fallback.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const html = readFileSync(new URL("landing/index.html", root), "utf8");
const js = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];

function extract(marker) {
  const start = js.indexOf(marker);
  assert.ok(start >= 0, marker + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + marker);
}

class ProviderError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const PROVIDERS = {
  openrouter: { name: "OpenRouter", notFree: false, local: false, paceMs: 1, freeModels: ["dead/model:free", "good/model:free"], defaultModel: "openrouter/free" },
  groq: { name: "Groq", notFree: false, local: false, paceMs: 1, freeModels: ["groq-good"], defaultModel: "groq-good" },
  ollama: { name: "Ollama", notFree: false, local: true, paceMs: 1, freeModels: [], defaultModel: "" },
};

/* Build a fresh chatWithRetries wired to scripted chatOnce answers.
   script: model -> array of outcomes (string = answer, ProviderError = throw). */
function harness({ script, fallback = "auto", validated, keys }) {
  const settings = {
    providerId: "openrouter", model: "dead/model:free",
    keys: keys ?? { openrouter: "k1", groq: "k2" },
    validated: validated ?? { openrouter: ["dead/model:free", "good/model:free"], groq: ["groq-good"] },
    health: {},
  };
  const calls = [], journalLog = [], waits = [];
  const active = { run: { model: settings.model }, killed: false, paused: false, elapsedMs: 0, abort: { signal: undefined }, inFlight: false };
  const chatOnce = async (id, key, model) => {
    calls.push(id + ":" + model);
    const queue = script[model];
    assert.ok(queue && queue.length, "unexpected call to " + model);
    const outcome = queue.length > 1 ? queue.shift() : queue[0];
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  chatOnce.lastUsage = null;
  const deps = {
    settings, PROVIDERS, ProviderError, active, chatOnce,
    providerCallTimeoutMs: eval("(" + extract("function providerCallTimeoutMs(") + ")"),
    runConfig: () => ({ fallback, effort: "balanced", power: "free" }),
    sortOffered: (id, offered) => offered,
    preferredModel: (id, offered) => offered[0],
    journal: (kind, text) => journalLog.push(kind + ": " + text),
    setStep: () => {},
    recordUsage: () => {},
    recordHealth: (id, ok, ms, err) => { settings.health[id] = { ok, err: err || "" }; },
    saveSettings: () => {},
    refreshModelLink: () => {},
    fmtDuration: (ms) => Math.round(ms / 1000) + "s",
    paceWait: async (ms) => { waits.push(ms); },
    waitWhilePaused: async () => {},
  };
  const src = extract("function fallbackCandidates(") + "\n" + extract("async function chatWithRetries(");
  const factory = new Function(...Object.keys(deps), src + "\nreturn chatWithRetries;");
  return { chatWithRetries: factory(...Object.values(deps)), settings, calls, journalLog, waits, active };
}

/* 1. Second task, routed model retired (404): alt model on the same
      provider answers, and the working model is saved so the next task
      does not start on the dead route again. */
{
  const h = harness({ script: {
    "dead/model:free": [new ProviderError(404, "OpenRouter could not find that model (404).")],
    "good/model:free": ["STEP: ok\nWORK: done\nSTATUS: done\nOUTPUT: hi"],
  }});
  const out = await h.chatWithRetries("openrouter", "k1", "dead/model:free", [], null);
  assert.match(out, /OUTPUT: hi/);
  assert.deepEqual(h.calls, ["openrouter:dead/model:free", "openrouter:good/model:free"]);
  assert.ok(h.journalLog.some((l) => /fallback/.test(l) && /404/.test(l)), "fallback journaled with the error: " + h.journalLog);
  assert.equal(h.settings.model, "good/model:free", "working fallback saved for the next task");
  /* Next distinct task starts on the saved model: no dead-route call. */
  const h2calls = h.calls.length;
  await h.chatWithRetries("openrouter", "k1", h.settings.model, [], null);
  assert.deepEqual(h.calls.slice(h2calls), ["openrouter:good/model:free"]);
  console.log("second-task-fallback: 404 routed model falls back + persists ok");
}

/* 2. Rate-limited primary (first task burned the free quota): fall back
      to another connected provider instead of waiting out backoff. */
{
  const h = harness({
    validated: { openrouter: ["dead/model:free"], groq: ["groq-good"] },
    script: {
      "dead/model:free": [new ProviderError(429, "OpenRouter rate limited (429).")],
      "groq-good": ["answer from groq"],
    }});
  const out = await h.chatWithRetries("openrouter", "k1", "dead/model:free", [], null);
  assert.equal(out, "answer from groq");
  assert.deepEqual(h.calls, ["openrouter:dead/model:free", "groq:groq-good"]);
  assert.ok(!h.waits.some((ms) => ms >= 15000), "no long rate-limit wait when a fallback exists: " + h.waits);
  console.log("second-task-fallback: 429 falls back without long wait ok");
}

/* 3. Bad key (401): same-provider alt model shares the key, so it is
      skipped; another connected provider answers. */
{
  const h = harness({ script: {
    "dead/model:free": [new ProviderError(401, "OpenRouter rejected the key (401).")],
    "good/model:free": ["must not be called"],
    "groq-good": ["answer from groq"],
  }});
  const out = await h.chatWithRetries("openrouter", "k1", "dead/model:free", [], null);
  assert.equal(out, "answer from groq");
  assert.deepEqual(h.calls, ["openrouter:dead/model:free", "groq:groq-good"], "same-key alt skipped on auth error");
  console.log("second-task-fallback: 401 skips same-provider alt ok");
}

/* 4. Every candidate errors: honest aggregate naming each model tried,
      no invented answer. */
{
  const h = harness({ script: {
    "dead/model:free": [new ProviderError(404, "OpenRouter could not find that model (404).")],
    "good/model:free": [new ProviderError(500, "OpenRouter had a server error (500).")],
    "groq-good": [new ProviderError(0, "Could not reach Groq from the browser.")],
  }});
  await assert.rejects(
    h.chatWithRetries("openrouter", "k1", "dead/model:free", [], null),
    (err) => {
      assert.match(err.message, /dead\/model:free/, "names first model");
      assert.match(err.message, /good\/model:free/, "names fallback model");
      assert.match(err.message, /groq-good/, "names fallback provider model");
      assert.match(err.message, /404/);
      assert.match(err.message, /no other connected/i, "says the chain is exhausted");
      return true;
    });
  console.log("second-task-fallback: exhausted chain honest error ok");
}

/* 5. Primary-only config: no fallback is attempted, error stays honest. */
{
  const h = harness({ fallback: "primary-only", script: {
    "dead/model:free": [new ProviderError(404, "OpenRouter could not find that model (404).")],
    "good/model:free": ["must not be called"],
  }});
  await assert.rejects(h.chatWithRetries("openrouter", "k1", "dead/model:free", [], null), /404/);
  assert.deepEqual(h.calls, ["openrouter:dead/model:free"]);
  console.log("second-task-fallback: primary-only respected ok");
}

/* 6. Empty-answer regression: retries, then fallback, as before. */
{
  const empty = () => { const e = new ProviderError(0, "OpenRouter returned an empty answer."); e.emptyAnswer = true; return e; };
  const h = harness({ script: {
    "dead/model:free": [empty(), empty(), empty()],
    "good/model:free": ["real answer"],
  }});
  const out = await h.chatWithRetries("openrouter", "k1", "dead/model:free", [], null);
  assert.equal(out, "real answer");
  assert.ok(h.journalLog.some((l) => /empty-answer retry/.test(l)), "empty retries journaled");
  console.log("second-task-fallback: empty-answer path unchanged ok");
}

/* Demo script documents the second distinct task + fallback honesty. */
const demo = readFileSync(new URL("docs/demo-script.md", root), "utf8");
assert.match(demo, /second distinct task/i, "demo script covers the second distinct task");
assert.match(demo, /fall(s|ing)? back/i, "demo script names the fallback beat");
assert.match(demo, /without reconnecting|no reconnect/i, "second task needs no reconnect");
console.log("second-task-fallback: demo script ok");
