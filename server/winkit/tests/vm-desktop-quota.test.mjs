import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
import { quotaBytes, MAX_QUOTA_BYTES, DEFAULT_QUOTA_BYTES } from "../daemon/computer/quota.mjs";
import { buildContainerSpec } from "../daemon/computer/container-spec.mjs";
import { computerSetupCard } from "../daemon/computer/byoc-setup.mjs";
test("quota cap 5GiB default 2 clamp env",()=>{assert.equal(MAX_QUOTA_BYTES,5*1024**3);assert.equal(quotaBytes({}),DEFAULT_QUOTA_BYTES);assert.equal(quotaBytes({WINKIT_COMPUTER_DISK_GIB:"20"}),5*1024**3);});
test("entrypoint WS_PID websockify, fluxbox logged, wallpaper",()=>{const e=fs.readFileSync(new URL("../deploy/computer/entrypoint.sh",import.meta.url),"utf8");assert.match(e,/websockify[^\n]*&\nWS_PID=\$!/);assert.doesNotMatch(e,/chromium about:blank[^\n]*\nWS_PID/);assert.match(e,/\.fluxbox/);assert.match(e,/xsetroot -solid/);assert.match(e,/fluxbox\.log/);});
test("spec fluxbox tmpfs + VM label contract",()=>{const s=buildContainerSpec({sessionId:"s1",userId:"op",workspaceDir:"/tmp/ws",envFile:"/tmp/e"});assert.ok(s.argv.some(a=>a.includes("/home/winkit/.fluxbox")));const c=computerSetupCard({isAdmin:true,adminOnly:true});assert.equal(c.label,"VM");assert.ok(c.choices.every(x=>x.label==="VM"));assert.match(c.honestLabel,/not a VM/);});
test("dockerfile healthcheck X+VNC frame",()=>{const d=fs.readFileSync(new URL("../deploy/computer/Dockerfile",import.meta.url),"utf8");assert.match(d,/\.X11-unix\/X99/);assert.match(d,/5900/);assert.match(d,/RFB/);});
