import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSecurityPolicy, validateRequest } from '../public/winkit.mjs';

// Mirror audit 2026-12-23 (queued slice after operator-token #745 /
// pair-mirror #748): server handleUpgrade lets the sandboxed Live Preview
// iframe (opaque Origin: null) reach the ticket-gated preview WS relay via
// validateRequest allowOpaqueOrigin, scoped to preview ws routes only. The
// apps daemon never got that parity: its validateRequest has no
// allowOpaqueOrigin and handleUpgrade validates before routing preview, so
// local preview HMR from the sandboxed iframe is rejected 403 before the
// ticket check ever runs. Separately, the VNC header-forwarding loop in
// both mirrors lacks the CRLF guard the server computer-screen loop has.
const apps = readFileSync(new URL('../../../apps/winkit/public/winkit.mjs', import.meta.url), 'utf8');
const server = readFileSync(new URL('../public/winkit.mjs', import.meta.url), 'utf8');

function upgradeHead(src) {
  const i = src.indexOf('async function handleUpgrade');
  assert.ok(i >= 0, 'handleUpgrade present');
  return src.slice(i, i + 900);
}

test('apps validateRequest supports ticket-scoped opaque origin (server parity)', () => {
  assert.match(apps, /export function validateRequest\(policy, req, \{ websocket = false, allowOpaqueOrigin = false \} = \{\}\)/);
  assert.match(apps, /if \(origin === "null" && allowOpaqueOrigin\) return \{ ok: true, origin \};/);
});

test('apps handleUpgrade routes preview before validating, opaque only for preview ws', () => {
  const head = upgradeHead(apps);
  assert.ok(head.indexOf('previewRoute(url.pathname)') < head.indexOf('validateRequest(policy, req'), 'preview routed first');
  assert.match(head, /allowOpaqueOrigin: preview\?\.kind === "ws"/);
});

test('opaque origin stays rejected without the preview opt-in (behavioral, server)', () => {
  const policy = createSecurityPolicy({ port: 7777, appOrigin: "http://localhost:3000", bindHost: "127.0.0.1" });
  const req = { headers: { host: '127.0.0.1:7777', origin: 'null' } };
  assert.equal(validateRequest(policy, req, { websocket: true }).ok, false);
  assert.equal(validateRequest(policy, req, { websocket: true, allowOpaqueOrigin: true }).ok, true);
});

test('VNC header forwarding drops CRLF-bearing headers in both mirrors', () => {
  const guard = '[\\r\\n]/.test(k)';
  assert.ok(server.split(guard).length - 1 >= 2, 'server: computer-screen + VNC loops guarded');
  assert.ok(apps.split(guard).length - 1 >= 1, 'apps: VNC loop guarded');
});
