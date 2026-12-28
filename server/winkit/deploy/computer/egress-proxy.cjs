#!/usr/bin/env node
// The desktop's only way out to the internet when its policy is "web".
//
// Any public site is reachable; nothing private is. Names are resolved here,
// every answer is checked, and the socket goes to the checked address, so a
// public name that points (or later re-points) at the host, another container
// or a cloud metadata address is refused. The desktop itself sits on an
// internal network with no other route, so software that ignores the proxy
// setting reaches nothing.
"use strict";
const dns = require("dns").promises;
const http = require("http");
const net = require("net");

const PORTS = new Set([80, 443, 8080, 8443]);
const MAX_TUNNELS = 256;
const blocked = new net.BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]]) blocked.addSubnet(a, p, "ipv4");
const publicV6 = new net.BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
// Ranges inside 2000::/3 that wrap an IPv4 address or are not real destinations.
for (const [a, p] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) blocked.addSubnet(a, p, "ipv6");

function isPublic(ip) {
  const v = net.isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  return v === 6 && publicV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

async function resolvePublic(host, lookup = dns.lookup) {
  const name = String(host || "").replace(/^\[|\]$/g, "");
  if (!name || name.length > 253 || /[^A-Za-z0-9.:_-]/.test(name)) throw new Error("bad host");
  let found;
  try { found = net.isIP(name) ? [{ address: name }] : await lookup(name, { all: true, verbatim: false }); }
  catch { throw Object.assign(new Error("no such site"), { status: 502 }); }
  if (!found.length || !found.every((r) => isPublic(r.address))) throw new Error("private address");
  return found[0].address;
}

function parseTarget(authority, fallback) {
  const m = String(authority || "").match(/^(\[[0-9a-fA-F:.]+\]|[^:/@\s]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  const port = Number(m[2] || fallback);
  return PORTS.has(port) ? { host: m[1], port } : null;
}

function createProxy({ lookup, connect = net.connect } = {}) {
  const tunnels = new Set();
  const server = http.createServer(async (req, res) => {
    const refuse = (code, why) => { res.writeHead(code, { "content-type": "text/plain", connection: "close" }); res.end("Winkit blocked this address: " + why + "\n"); };
    let url;
    try { url = new URL(req.url); } catch { return refuse(400, "not a web address"); }
    const t = url.protocol === "http:" && !url.username ? parseTarget(url.host, 80) : null;
    if (!t) return refuse(403, "only web ports are open");
    let address;
    try { address = await resolvePublic(t.host, lookup); } catch (e) { return refuse(e.status || 403, e.message); }
    const headers = { ...req.headers, host: url.host };
    for (const h of ["proxy-connection", "proxy-authorization", "connection", "keep-alive"]) delete headers[h];
    const up = http.request({ host: address, port: t.port, method: req.method, path: url.pathname + url.search, headers, createConnection: (o) => connect({ host: o.host, port: o.port }) },
      // A forward proxy passes a site's own redirect to the browser, whose next request comes back through resolvePublic.
      (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }); // NOSONAR jssecurity:S5146
    up.setTimeout(120000, () => up.destroy());
    up.on("error", () => { if (res.headersSent) res.destroy(); else refuse(502, "the site did not answer"); });
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  server.on("connect", async (req, client, head) => {
    client.on("error", () => client.destroy());
    const refuse = (code) => client.end(`HTTP/1.1 ${code} Blocked\r\nConnection: close\r\n\r\n`);
    const t = parseTarget(req.url, 443);
    if (!t || tunnels.size >= MAX_TUNNELS) return refuse(t ? 503 : 403);
    let address;
    try { address = await resolvePublic(t.host, lookup); } catch (e) { return refuse(e.status || 403); }
    const up = connect({ host: address, port: t.port });
    tunnels.add(up);
    let open = false;
    const timer = setTimeout(() => up.destroy(), 15000);
    up.on("connect", () => { open = true; clearTimeout(timer); client.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head.length) up.write(head); up.pipe(client); client.pipe(up); });
    up.on("error", () => { if (!open) refuse(502); else client.destroy(); });
    up.on("close", () => { clearTimeout(timer); tunnels.delete(up); if (open) client.destroy(); else if (!client.writableEnded) refuse(502); });
    client.on("close", () => up.destroy());
  });
  return server;
}

module.exports = { isPublic, resolvePublic, parseTarget, createProxy };
if (require.main === module) {
  const port = Number(process.env.PORT) || 8888;
  createProxy().listen(port, "0.0.0.0", () => console.log("egress proxy: public web only, port " + port));
}
