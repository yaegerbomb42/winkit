// Winkit-only VPS audit grading + deploy-automation workflow guard.
// Pure fixtures + file assertions, no SSH, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { auditVps, evaluateContainers, evaluateImagesVolumes, evaluateListeners, evaluateProxyConfs } from "../../ops/scripts/lib/vps-audit-core.mjs";
import { VERDICT } from "../../ops/scripts/lib/proof-core.mjs";

const CLEAN = {
  containers: "winkit-runner\ntraffic-controller\nlitellm-pool",
  listeners: "0.0.0.0:22\n0.0.0.0:80\n0.0.0.0:443\n172.17.0.1:7777\n127.0.0.1:81",
  cron: "17 4 * * 0 ~/services/backup.sh\n17 3 * * * certbot renew",
  proxyConfs: "55.conf\n60.conf\n61.conf\n62.conf",
  diskPct: "27%",
  images: "winkit-runner\njc21/nginx-proxy-manager\nghcr.io/berriai/litellm",
  volumes: "winkit-data",
};

test("clean sanctioned VPS (incl. LiteLLM pool) passes", () => {
  const r = auditVps(CLEAN);
  assert.equal(r.verdict, VERDICT.PASS, JSON.stringify(r.checks));
});

test("extra container or public NPM admin fails, never silently passes", () => {
  assert.equal(evaluateContainers("winkit-runner\ntraffic-controller\nlitellm-pool\nold-game").verdict, VERDICT.FAIL);
  assert.equal(evaluateContainers("winkit-runner").verdict, VERDICT.FAIL);
  assert.equal(evaluateListeners("0.0.0.0:81").verdict, VERDICT.FAIL);
  assert.equal(evaluateListeners("0.0.0.0:7777").verdict, VERDICT.FAIL);
  assert.equal(auditVps({}).verdict, VERDICT.UNCERTAIN);
  assert.equal(auditVps({ ...CLEAN, diskPct: "95%" }).verdict, VERDICT.FAIL);
  assert.equal(auditVps({ ...CLEAN, proxyConfs: "60.conf\n61.conf" }).verdict, VERDICT.FAIL);
});

test("a numbered LiteLLM pool passes and is named; look-alikes still fail", () => {
  const base = "winkit-runner\ntraffic-controller\nlitellm-pool";
  const r = evaluateContainers(base + "\nlitellm-pool-2");
  assert.equal(r.verdict, VERDICT.PASS);
  assert.match(r.detail, /litellm-pool-2/);
  assert.equal(evaluateContainers(base + "\nlitellm-pool-evil").verdict, VERDICT.FAIL);
  assert.equal(evaluateContainers("winkit-runner\ntraffic-controller\nlitellm-pool-2").verdict, VERDICT.FAIL);
});

test("persistent admin computer containers sanctioned; two sessions fail", () => {
  const base = "winkit-runner\ntraffic-controller\nlitellm-pool";
  assert.equal(evaluateContainers(base + "\nwinkit-computer-cs-1-abc\nwinkit-egress-proxy").verdict, VERDICT.PASS);
  assert.equal(evaluateContainers(base + "\nwinkit-computer-cs-1-abc\nwinkit-computer-cs-2-def\nwinkit-egress-proxy").verdict, VERDICT.FAIL);
  assert.equal(evaluateContainers(base + "\nwinkit-computer-evil").verdict, VERDICT.FAIL);
});

test("deploy workflow: main push, pinned host, auto-rollback, no fake green", () => {
  const wf = readFileSync(new URL("../../.github/workflows/deploy-vps.yml", import.meta.url), "utf8");
  assert.match(wf, /push:\s*\n\s+branches: \[main\]/);
  assert.match(wf, /environment: production/);
  assert.match(wf, /concurrency:/);
  assert.match(wf, /VPS_HOST_KEY/);
  assert.match(wf, /VPS_SSH_KNOWN_HOSTS/);
  assert.match(wf, /release --mode repo --auto-rollback --expect-commit "\$GITHUB_SHA"/);
  assert.match(wf, /verify --expect-commit "\$GITHUB_SHA"/);
  assert.match(wf, /vps\.mjs audit/);
  assert.match(wf, /deploy NOT run/);
  assert.doesNotMatch(wf, /55\.conf/);
  assert.doesNotMatch(wf, /StrictHostKeyChecking=no|accept-new/);
});

test("vps.mjs pins host key when VPS_SSH_KNOWN_HOSTS is set", () => {
  const src = readFileSync(new URL("../../ops/scripts/vps.mjs", import.meta.url), "utf8");
  assert.match(src, /UserKnownHostsFile=\$\{SSH_KNOWN_HOSTS\}/);
  assert.match(src, /StrictHostKeyChecking=yes/);
  assert.match(src, /case "audit":/);
});

test("listeners: 127.0.0.53/54 loopback stubs pass, public :81 still fails", () => {
  assert.equal(evaluateListeners("127.0.0.53%lo:53\n127.0.0.54:53\n0.0.0.0:443").verdict, VERDICT.PASS);
  assert.equal(evaluateListeners("127.0.0.53:53\n0.0.0.0:81").verdict, VERDICT.FAIL);
});

test("LiteLLM pool is required sanctioned infra; unknown extras still flagged", () => {
  // Pool container/conf missing = FAIL (dead default test endpoint must turn
  // deploy red, not rot silently); unknown extras stay UNCERTAIN/FAIL.
  assert.equal(evaluateContainers("winkit-runner\ntraffic-controller").verdict, VERDICT.FAIL);
  assert.equal(evaluateProxyConfs("55.conf\n60.conf\n61.conf").verdict, VERDICT.FAIL);
  assert.equal(evaluateProxyConfs("55.conf\n60.conf\n61.conf\n62.conf\n99.conf").verdict, VERDICT.UNCERTAIN);
  assert.equal(evaluateImagesVolumes({ images: "ghcr.io/berriai/litellm", volumes: "winkit-data" }).verdict, VERDICT.PASS);
  assert.equal(evaluateImagesVolumes({ images: "some-random/miner", volumes: "" }).verdict, VERDICT.UNCERTAIN);
});
