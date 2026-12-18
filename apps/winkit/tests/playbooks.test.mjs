import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const pb = await import("../src/lib/playbooks.ts");

const AUTHORITIES = ["safe-read", "workspace-auto", "vm-full"];
const FIELD_TYPES = ["text", "url", "number", "select", "textarea", "boolean"];

const SAMPLE_VALUES = {
  "ship-micro-app": {
    appName: "habit-tracker",
    idea: "Track daily habits and show a streak per habit.",
    stack: "node-express",
    port: 4310,
    dataStorage: "sqlite",
    addTests: true,
    exposeOnLan: false,
    notes: "Keep the UI to one screen.",
  },
  "scrape-to-csv": {
    targetUrl: "https://example.com/products",
    itemSelector: "article.product",
    fieldsToExtract: "title, price, link",
    maxPages: 3,
    paginationMode: "next-link",
    delayMs: 500,
    dedupe: true,
    outputFile: "products.csv",
    respectRobots: true,
  },
  "repo-bug-hunt": {
    repoSource: ".",
    issue: "Checkout total ignores percentage coupons.",
    failingCommand: "npm test",
    branchName: "fix/coupon-total",
    baseBranch: "main",
    maxFiles: 4,
    openPullRequest: false,
  },
  "research-dossier": {
    topic: "On-device small language models",
    questions: "What runs on a phone?\nWhat are the latency limits?",
    depth: "standard",
    minSources: 8,
    includeRecent: true,
    outputFormat: "markdown-with-bib",
    audience: "engineering lead",
  },
  "price-monitor": {
    urls: "https://example.com/product/1\nhttps://example.com/status",
    intervalMinutes: 30,
    priceSelector: "#price",
    alertBelow: 99.5,
    changeThresholdPct: 5,
    notify: "webhook",
    webhookUrl: "https://hooks.example.com/monitor",
    runDurationHours: 24,
    stopOnAlert: true,
  },
  "media-pipeline": {
    sourceDir: "./inbox",
    outputDir: "./outbox",
    operation: "images-web",
    targetWidth: 1600,
    quality: 82,
    recursive: true,
    dryRun: true,
    keepOriginals: true,
    manifestFile: "manifest.json",
  },
};

const sampleFor = (id) => ({ ...SAMPLE_VALUES[id] });

/* ───────────────────────────── catalog schema ───────────────────────────── */

test("catalog: exactly the six flagship playbooks, with unique slug ids", () => {
  assert.equal(pb.PLAYBOOK_COUNT, 6);
  assert.equal(pb.PLAYBOOKS.length, 6);
  const ids = pb.PLAYBOOKS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "playbook ids are unique");
  for (const id of ids) assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `id ${id} is a slug`);
  assert.deepEqual(ids, ["ship-micro-app", "scrape-to-csv", "repo-bug-hunt", "research-dossier", "price-monitor", "media-pipeline"]);
});

test("catalog: every playbook declares a complete, self-consistent descriptor", () => {
  const categoryIds = pb.PLAYBOOK_CATEGORIES.map((c) => c.id);
  assert.equal(new Set(categoryIds).size, categoryIds.length, "category ids are unique");
  for (const playbook of pb.PLAYBOOKS) {
    assert.ok(playbook.title.trim(), `${playbook.id} has a title`);
    assert.ok(playbook.description.trim(), `${playbook.id} has a description`);
    assert.ok(categoryIds.includes(playbook.category), `${playbook.id} uses a declared category`);
    assert.ok(Number.isInteger(playbook.estimatedMinutes) && playbook.estimatedMinutes > 0 && playbook.estimatedMinutes <= 480, `${playbook.id} has a sane estimate`);
    assert.ok(AUTHORITIES.includes(playbook.recommendedAuthority), `${playbook.id} has a known authority`);
    assert.equal(typeof playbook.brief, "function");
    assert.ok(playbook.fields.length >= 3, `${playbook.id} has real parameters`);
    assert.ok(playbook.fields.some((f) => f.required), `${playbook.id} has at least one required field`);
  }
});

test("catalog: field schemas are well formed (keys, types, bounds, options, defaults)", () => {
  for (const playbook of pb.PLAYBOOKS) {
    const keys = playbook.fields.map((f) => f.key);
    assert.equal(new Set(keys).size, keys.length, `${playbook.id} field keys are unique`);
    for (const field of playbook.fields) {
      const where = `${playbook.id}.${field.key}`;
      assert.match(field.key, /^[a-zA-Z][a-zA-Z0-9]*$/, `${where} is a camelCase key`);
      assert.ok(field.label.trim(), `${where} has a label`);
      assert.ok(FIELD_TYPES.includes(field.type), `${where} has a known type`);
      if (field.type === "select") {
        assert.ok(Array.isArray(field.options) && field.options.length >= 2, `${where} select has options`);
        const values = field.options.map((o) => o.value);
        assert.equal(new Set(values).size, values.length, `${where} option values are unique`);
        for (const option of field.options) assert.ok(option.label.trim(), `${where} option ${option.value} has a label`);
      }
      if (field.type === "number") {
        if (field.min !== undefined && field.max !== undefined) assert.ok(field.min < field.max, `${where} min < max`);
        if (field.integer) assert.equal(field.integer, true);
      }
      if (field.type === "url") assert.equal(field.options, undefined, `${where} url has no options`);
      if (field.pattern) assert.doesNotThrow(() => new RegExp(field.pattern), `${where} pattern compiles`);
      if (field.default !== undefined) {
        if (field.type === "select") assert.ok(field.options.some((o) => o.value === field.default), `${where} default is an option`);
        if (field.type === "number") {
          assert.equal(typeof field.default, "number", `${where} numeric default`);
          if (field.min !== undefined) assert.ok(field.default >= field.min, `${where} default >= min`);
          if (field.max !== undefined) assert.ok(field.default <= field.max, `${where} default <= max`);
          if (field.integer) assert.ok(Number.isInteger(field.default), `${where} integer default`);
        }
        if (field.type === "boolean") assert.equal(typeof field.default, "boolean", `${where} boolean default`);
        if (field.type === "text" || field.type === "textarea") assert.equal(typeof field.default, "string", `${where} text default`);
      }
    }
  }
});

/* ───────────────────────────── catalog access ───────────────────────────── */

test("access: find/get/list behave (unknown ids throw only where documented)", () => {
  assert.equal(pb.findPlaybook("research-dossier").title, "Deep Research Dossier");
  assert.equal(pb.findPlaybook("nope"), null);
  assert.throws(() => pb.getPlaybook("nope"), /Unknown playbook "nope"/);
  assert.throws(() => pb.getPlaybook("nope"), /research-dossier/, "the error lists known ids");

  assert.deepEqual(pb.listPlaybooks({ category: "research" }).map((p) => p.id), ["research-dossier"]);
  assert.equal(pb.listPlaybooks({ category: "all" }).length, 6);
  assert.deepEqual(pb.listPlaybooks({ query: "CSV" }).map((p) => p.id), ["scrape-to-csv"], "search is case-insensitive");
  assert.ok(pb.listPlaybooks({ query: "webhook" }).some((p) => p.id === "price-monitor"), "search covers field labels");
  assert.equal(pb.listPlaybooks({ query: "zzz-no-match" }).length, 0);
  assert.equal(pb.listPlaybooks({ category: "media", query: "images" }).length, 1);
});

test("access: defaults are complete and every defaulted field resolves", () => {
  for (const playbook of pb.PLAYBOOKS) {
    const defaults = pb.defaultPlaybookValues(playbook.id);
    const expected = playbook.fields.filter((f) => f.default !== undefined).map((f) => f.key).sort();
    assert.deepEqual(Object.keys(defaults).sort(), expected, `${playbook.id} defaults match the schema`);
  }
  const ship = pb.defaultPlaybookValues("ship-micro-app");
  assert.equal(ship.appName, "micro-app");
  assert.equal(ship.port, 3000);
  assert.equal(ship.addTests, true);
  assert.equal(ship.idea, undefined, "fields without defaults stay unset");
});

/* ───────────────────────────── validation ───────────────────────────── */

test("validation: the full valid sample of every playbook passes", () => {
  for (const playbook of pb.PLAYBOOKS) {
    const errors = pb.validatePlaybookValues(playbook.id, sampleFor(playbook.id));
    assert.deepEqual(errors, {}, `${playbook.id} sample is valid`);
    assert.equal(pb.playbookIsValid(playbook.id, sampleFor(playbook.id)), true);
  }
});

test("validation: unknown ids throw, unknown value keys are ignored", () => {
  assert.throws(() => pb.validatePlaybookValues("nope", {}), /Unknown playbook/);
  assert.deepEqual(pb.validatePlaybookValues("research-dossier", { topic: "x", madeUp: "y" }), {});
});

test("validation: defaults satisfy required fields", () => {
  assert.deepEqual(pb.validatePlaybookValues("repo-bug-hunt", { issue: "It breaks on save." }), {}, "repoSource/branches come from defaults");
  const errors = pb.validatePlaybookValues("repo-bug-hunt", {});
  assert.ok(errors.issue?.length, "the issue text has no default and is required");
  assert.equal(errors.repoSource, undefined, "a defaulted required field is satisfied");
});

test("validation: errors are per-field for required, pattern, bounds, type, options and url", () => {
  const errors = pb.validatePlaybookValues("ship-micro-app", { appName: "Bad Name!", idea: "", port: 80 });
  assert.ok(errors.appName?.[0].includes("lowercase slug"), "pattern hint is surfaced");
  assert.ok(errors.idea?.[0].includes("required"));
  assert.ok(errors.port?.[0].includes("at least 1024"));
  assert.equal(errors.stack, undefined, "untouched fields are silent");

  const scrape = pb.validatePlaybookValues("scrape-to-csv", {
    targetUrl: "ftp://example.com",
    itemSelector: "article",
    fieldsToExtract: "title",
    maxPages: 2.5,
    paginationMode: "sideways",
    outputFile: "report.txt",
    delayMs: "abc",
  });
  assert.ok(scrape.targetUrl?.[0].includes("http:// or https://"));
  assert.ok(scrape.maxPages?.[0].includes("whole number"));
  assert.ok(scrape.paginationMode?.[0].includes("must be one of"));
  assert.ok(scrape.outputFile?.[0].includes(".csv path"));
  assert.ok(scrape.delayMs?.[0].includes("must be a number"));

  assert.ok(pb.validatePlaybookValues("scrape-to-csv", { targetUrl: "https://x.example", itemSelector: "a", fieldsToExtract: "t", maxPages: 51 }).maxPages?.[0].includes("at most 50"));
  assert.ok(pb.validatePlaybookValues("scrape-to-csv", { targetUrl: "https://x.example", itemSelector: "a", fieldsToExtract: "t", dedupe: "yes" }).dedupe?.[0].includes("true or false"));
});

test("validation: url-lines fields check every line and the item cap", () => {
  const base = { intervalMinutes: 30 };
  const badLine = pb.validatePlaybookValues("price-monitor", { ...base, urls: "https://ok.example/\nnot-a-url" });
  assert.ok(badLine.urls.some((m) => m.includes("line 2")), "the failing line is named");

  const tooMany = Array.from({ length: 13 }, (_, i) => `https://example.com/${i}`).join("\n");
  const capped = pb.validatePlaybookValues("price-monitor", { ...base, urls: tooMany });
  assert.ok(capped.urls.some((m) => m.includes("at most 12")));

  assert.deepEqual(pb.validatePlaybookValues("price-monitor", { ...base, urls: "https://a.example\nhttps://b.example" }), {});
});

test("validation: cross-field rules (webhook, threshold, output dir, PR branch)", () => {
  const webhook = pb.validatePlaybookValues("price-monitor", { urls: "https://example.com/x", notify: "webhook" });
  assert.ok(webhook.webhookUrl?.[0].includes("required"), "webhook notify needs a URL");

  const threshold = pb.validatePlaybookValues("price-monitor", { urls: "https://example.com/x", alertBelow: 10 });
  assert.ok(threshold.priceSelector?.[0].includes("price selector"), "a threshold needs a selector");

  const sameDir = pb.validatePlaybookValues("media-pipeline", { sourceDir: "./inbox", outputDir: "inbox/" });
  assert.ok(sameDir.outputDir?.[0].includes("differ"), "normalized paths are compared");

  const sameBranch = pb.validatePlaybookValues("repo-bug-hunt", { issue: "x", openPullRequest: true, branchName: "main", baseBranch: "main" });
  assert.ok(sameBranch.branchName?.[0].includes("differ"), "a PR needs a branch distinct from the base");

  assert.deepEqual(pb.validatePlaybookValues("repo-bug-hunt", { issue: "x", openPullRequest: true, branchName: "fix/x", baseBranch: "main" }), {});
});

test("validation: resolve coerces form strings, trims, applies defaults and drops unknown keys", () => {
  const resolved = pb.resolvePlaybookValues("ship-micro-app", {
    appName: "  demo  ",
    port: "8080",
    addTests: "false",
    unknownKey: "ignored",
  });
  assert.equal(resolved.appName, "demo");
  assert.equal(resolved.port, 8080);
  assert.equal(typeof resolved.port, "number");
  assert.equal(resolved.addTests, false);
  assert.equal(resolved.stack, "static-html", "default applied");
  assert.equal(resolved.idea, undefined, "no default and no value");
  assert.equal("unknownKey" in resolved, false);

  const invalid = pb.resolvePlaybookValues("ship-micro-app", { port: "eighty" });
  assert.equal(invalid.port, "eighty", "an unparseable number is preserved for the error message");
});

/* ───────────────────────────── prompt compilation ───────────────────────────── */

test("compile: every playbook compiles its sample into a complete mission brief", () => {
  for (const playbook of pb.PLAYBOOKS) {
    const prompt = pb.compilePlaybookPrompt(playbook.id, sampleFor(playbook.id));
    for (const section of ["# Playbook: " + playbook.title, "## Objective", "## Inputs", "## Execution plan", "## Tooling", "## Verification", "## Deliverables", "## Safety constraints"]) {
      assert.ok(prompt.includes(section), `${playbook.id} brief has ${section}`);
    }
    assert.ok(prompt.includes(`Authority: ${playbook.recommendedAuthority}`), `${playbook.id} declares its authority`);
    assert.ok(prompt.includes(`~${playbook.estimatedMinutes} min`));
    assert.ok(prompt.endsWith("\n"), `${playbook.id} brief ends with a newline`);
    assert.ok(!prompt.includes("undefined"), `${playbook.id} brief has no undefined`);
    assert.ok(!prompt.includes("NaN"), `${playbook.id} brief has no NaN`);
    assert.ok(!prompt.includes("{{"), `${playbook.id} brief has no unresolved placeholder`);
  }
});

test("compile: parameter values are really bound into the brief", () => {
  const prompt = pb.compilePlaybookPrompt("scrape-to-csv", sampleFor("scrape-to-csv"));
  assert.ok(prompt.includes("https://example.com/products"));
  assert.ok(prompt.includes("article.product"));
  assert.ok(prompt.includes("products.csv"));
  assert.ok(prompt.includes("title, price, link"));
  assert.ok(prompt.includes("500ms"));

  const media = pb.compilePlaybookPrompt("media-pipeline", sampleFor("media-pipeline"));
  assert.ok(media.includes("./inbox"));
  assert.ok(media.includes("./outbox"));
  assert.ok(media.includes("manifest.json"));
});

test("compile: multi-line values are indented and stay one input", () => {
  const prompt = pb.compilePlaybookPrompt("research-dossier", sampleFor("research-dossier"));
  assert.ok(prompt.includes("- Specific questions (`questions`):\n  What runs on a phone?\n  What are the latency limits?"));
});

test("compile: deterministic and accepts numeric strings from forms", () => {
  const first = pb.compilePlaybookPrompt("ship-micro-app", sampleFor("ship-micro-app"));
  const second = pb.compilePlaybookPrompt("ship-micro-app", sampleFor("ship-micro-app"));
  assert.equal(first, second);
  const fromForm = pb.compilePlaybookPrompt("ship-micro-app", { idea: "A tiny counter.", port: "8088" });
  assert.ok(fromForm.includes("(`port`): 8088"), "numeric strings are bound as numbers");
  assert.equal(fromForm, pb.compilePlaybookPrompt("ship-micro-app", { idea: "A tiny counter.", port: 8088 }));
});

test("compile: refuses unknown ids and invalid values with clear errors", () => {
  assert.throws(() => pb.compilePlaybookPrompt("nope"), /Unknown playbook "nope"/);
  assert.throws(
    () => pb.compilePlaybookPrompt("ship-micro-app", { appName: "Bad Name!", idea: "" }),
    (error) => error instanceof Error && /Invalid values for playbook "ship-micro-app"/.test(error.message) && /appName/.test(error.message) && /idea/.test(error.message),
  );
});

/* ───────────────────────────── authority mapping ───────────────────────────── */

test("authority: the three levels are complete, ordered and mapped per playbook", () => {
  assert.deepEqual(pb.PLAYBOOK_AUTHORITIES, AUTHORITIES);
  const ranks = AUTHORITIES.map((authority) => {
    const meta = pb.PLAYBOOK_AUTHORITY_META[authority];
    assert.ok(meta.label.trim() && meta.short.trim() && meta.description.trim(), `${authority} meta is complete`);
    assert.equal(pb.authorityRank(authority), meta.rank);
    return meta.rank;
  });
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "ranks ascend with authority");
  assert.equal(new Set(ranks).size, ranks.length, "ranks are unique");

  const byId = Object.fromEntries(pb.PLAYBOOKS.map((p) => [p.id, p.recommendedAuthority]));
  assert.deepEqual(byId, {
    "ship-micro-app": "vm-full",
    "scrape-to-csv": "workspace-auto",
    "repo-bug-hunt": "workspace-auto",
    "research-dossier": "workspace-auto",
    "price-monitor": "workspace-auto",
    "media-pipeline": "vm-full",
  });
  for (const playbook of pb.PLAYBOOKS) {
    assert.ok(pb.PLAYBOOK_AUTHORITY_META[playbook.recommendedAuthority], `${playbook.id} authority has metadata`);
  }
});

test("authority: a brief that writes files or fetches the web is never recommended safe-read", () => {
  // safe-read allows reads and safe inspection only: no file writes, no curl/wget,
  // no installs. A playbook promising those under safe-read cannot be completed.
  const mutating = /\b(?:curl|wget|nohup|install)\b|\b(?:write|save|create)\b[^.\n]{0,60}(?:\.\/|\.md\b|\.json\b|\.csv\b|\.html\b|file|directory)/i;
  for (const playbook of pb.PLAYBOOKS) {
    const prompt = pb.compilePlaybookPrompt(playbook.id, sampleFor(playbook.id));
    if (mutating.test(prompt)) {
      assert.notEqual(playbook.recommendedAuthority, "safe-read", `${playbook.id} needs writes/network but recommends safe-read`);
    }
  }
  assert.equal(pb.getPlaybook("research-dossier").recommendedAuthority, "workspace-auto", "the dossier writes its sources and output");
});

/* ───────────────────────── invariants over the new sources ───────────────────────── */

test("sources: no forbidden lane terms anywhere in the new files", () => {
  const lane = ["sw", "arm"].join("");
  const forbidden = [lane + "connect", lane + "agents"];
  const files = ["../src/lib/playbooks.ts", "../src/components/PlaybookLauncher.tsx", "./playbooks.test.mjs"];
  for (const rel of files) {
    const source = fs.readFileSync(new URL(rel, import.meta.url), "utf8").toLowerCase();
    for (const term of forbidden) {
      assert.equal(source.includes(term), false, `${rel} must not contain the forbidden term`);
    }
  }
});

test("sources: the launcher renders every field type the catalog declares", () => {
  const launcher = fs.readFileSync(new URL("../src/components/PlaybookLauncher.tsx", import.meta.url), "utf8");
  const declared = new Set(pb.PLAYBOOKS.flatMap((p) => p.fields.map((f) => f.type)));
  assert.deepEqual([...declared].sort(), [...FIELD_TYPES].sort(), "the catalog exercises every field type");
  for (const type of declared) {
    const control =
      type === "boolean"
        ? /field\.type === "boolean"/
        : type === "select"
          ? /field\.type === "select"/
          : type === "textarea"
            ? /field\.type === "textarea"/
            : type === "number"
              ? /field\.type === "number" \? "number"/
              : type === "url"
                ? /field\.type === "url" \? "url"/
                : /: "text"/;
    assert.match(launcher, control, `${type} fields have an input control`);
  }
});

test("sources: the engine is dependency-free and the launcher is a client component", () => {
  const engine = fs.readFileSync(new URL("../src/lib/playbooks.ts", import.meta.url), "utf8");
  assert.equal(/^\s*import\s/m.test(engine), false, "playbooks.ts imports nothing");

  const launcher = fs.readFileSync(new URL("../src/components/PlaybookLauncher.tsx", import.meta.url), "utf8");
  assert.ok(launcher.startsWith('"use client";'), "PlaybookLauncher is a client component");
  assert.ok(launcher.includes('from "@/lib/playbooks"'), "the launcher uses the engine");
  assert.ok(launcher.includes("onLaunch"), "the launcher exposes the launch callback");
  const launcherCode = launcher.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.ok(!/:\s*any\b|\bas\s+any\b|<any>/.test(launcherCode), "no explicit any in the launcher");
});
