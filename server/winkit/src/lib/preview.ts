import { apiPath } from "./apiBase";
/**
 * Live Preview + Interactive Artifacts — pure, shared logic.
 *
 * Transport (see src/app/api/preview/**): the browser only ever talks to
 * same-origin /api/preview/* for HTTP. The app server forwards to the
 * daemon's preview bridge (public/winkit.mjs), which detects listening
 * dev-server ports inside the workspace VM and reverse-proxies via an
 * in-VM TCP relay — a real byte stream, so WebSocket/HMR upgrades pass
 * through the daemon with a short-lived workspace+port ticket (injected
 * below). If the daemon bridge is unreachable, the app server falls back
 * to the older docker-exec shim (HTTP only, no HMR).
 *
 * Security boundaries enforced here:
 * - Only TCP ports actually LISTENing inside the caller's own workspace
 *   container can be proxied, and known VM-infrastructure ports (VNC, noVNC,
 *   Chromium CDP, daemon helpers) are never previewable.
 * - Proxy paths are rebuilt segment-by-segment; traversal/encoded separators
 *   are refused, and no host is ever taken from user input (the target is
 *   always 127.0.0.1:<detected-port> inside the container).
 * - Previewed/artifact HTML runs in an opaque-origin sandboxed iframe
 *   (allow-scripts, never allow-same-origin), so agent-generated code cannot
 *   reach the app origin, its cookies, or its storage.
 * - The same opaque origin also means no Web Storage: browsers throw on
 *   localStorage/sessionStorage/indexedDB access from an opaque origin.
 *   Previewed apps must not rely on client-side storage (use the dev
 *   server's own backend instead). This is inherent to keeping the sandbox
 *   (adding allow-same-origin would expose the app origin), so it is
 *   documented here rather than worked around.
 */

/** Ports that are VM infrastructure, never a user dev server. */
export const INFRA_PORTS = new Set([5900, 6080, 9222, 8787, 22, 53]);

/** Well-known dev-server ports, with a friendly framework guess. */
export const KNOWN_DEV_PORTS: Record<number, string> = {
  3000: "Next.js / Node",
  3001: "Node",
  4173: "Vite preview",
  4200: "Angular",
  4321: "Astro",
  5000: "Flask / Node",
  5173: "Vite",
  5174: "Vite",
  8000: "Python / Django",
  8080: "HTTP server",
  8888: "Jupyter",
  9000: "PHP / Node",
};

export type PreviewPort = { port: number; label: string; known: boolean };

/** A port is previewable when it is a plausible user dev-server port. */
export function isPreviewablePort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1024 &&
    port <= 65535 &&
    !INFRA_PORTS.has(port)
  );
}

/**
 * Parses /proc/net/tcp{,6} contents and returns the set of LISTENing ports.
 * Rows are `sl local_address rem_address st ...` with the local port in hex
 * and state 0A = LISTEN. Malformed rows are ignored, never thrown on.
 */
export function parseListeningPorts(procNetTcp: string): number[] {
  const ports = new Set<number>();
  for (const line of String(procNetTcp || "").split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[3] !== "0A") continue;
    const local = cols[1] || "";
    const hex = local.slice(local.lastIndexOf(":") + 1);
    if (!/^[0-9A-Fa-f]{1,4}$/.test(hex)) continue;
    const port = parseInt(hex, 16);
    if (port > 0 && port <= 65535) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

/**
 * Filters raw listening ports down to previewable dev servers: known dev
 * ports first (in numeric order), then any other previewable port. Infra
 * ports and privileged ports are dropped.
 */
export function detectDevPorts(listening: readonly number[]): PreviewPort[] {
  const usable = [...new Set(listening)].filter(isPreviewablePort);
  const known = usable.filter((p) => p in KNOWN_DEV_PORTS).sort((a, b) => a - b);
  const rest = usable.filter((p) => !(p in KNOWN_DEV_PORTS)).sort((a, b) => a - b);
  return [...known, ...rest].map((port) => ({
    port,
    label: KNOWN_DEV_PORTS[port] ?? `port ${port}`,
    known: port in KNOWN_DEV_PORTS,
  }));
}

/**
 * Validates a proxy target. `segments` are the already-decoded catch-all route
 * segments after /api/preview/proxy/<port>/; the returned path is rebuilt with
 * each segment re-encoded exactly once. Returns null for anything unsafe:
 * non-previewable port, traversal, encoded separators, backslashes, NULs, or
 * a port that is not in the detected listening set (when provided).
 */
export function validateProxyTarget(
  portRaw: unknown,
  segments: readonly string[] | undefined,
  detected?: readonly number[],
): { port: number; path: string } | null {
  const port = typeof portRaw === "string" && /^\d{1,5}$/.test(portRaw) ? Number(portRaw) : NaN;
  if (!isPreviewablePort(port)) return null;
  if (detected && !detected.includes(port)) return null;
  const out: string[] = [];
  for (const seg of segments ?? []) {
    if (typeof seg !== "string") return null;
    if (seg === "") continue; // trailing slash
    if (seg === "." || seg === ".." || /[\\/\\0]/.test(seg)) return null;
    if (/%2e|%2f|%5c|%00/i.test(seg)) return null;
    out.push(encodeURIComponent(seg));
  }
  return { port, path: "/" + out.join("/") };
}

/**
 * Same-origin URL the preview iframe loads for a dev-server port + path.
 * The workspace id rides in the path (not the query) so subresource requests
 * resolved against the injected <base> stay scoped to the same workspace.
 */
export function previewProxyUrl(workspaceId: string, port: number, path = "/"): string {
  const clean = path.startsWith("/") ? path : "/" + path;
  return apiPath(`/api/preview/proxy/${encodeURIComponent(workspaceId)}/${port}${clean === "/" ? "/" : clean}`);
}

/**
 * Script injected into proxied HTML (and artifact HTML) before app code runs.
 * It (1) rewrites root-absolute fetch/XHR URLs onto the proxy prefix so SPA
 * API calls reach the dev server, (2) forwards console errors, uncaught
 * exceptions, and unhandled rejections to the parent frame, and (3) when a
 * daemon WS target is provided, rewrites dev-server WebSocket URLs (HMR
 * clients dialing the page host or localhost:<devport>) onto the daemon's
 * ticket-gated preview WS relay. The parent only accepts messages from its
 * own preview iframe carrying this marker.
 */
export const PREVIEW_MESSAGE_MARKER = "winkit-preview-console";

/** Daemon preview WS relay endpoint + ticket, injected for HMR pass-through. */
export type PreviewWsTarget = { url: string; ticket: string };

export function consoleCaptureScript(proxyPrefix: string, wsTarget?: PreviewWsTarget | null): string {
  const prefix = JSON.stringify(proxyPrefix);
  const marker = JSON.stringify(PREVIEW_MESSAGE_MARKER);
  const ws = wsTarget ? JSON.stringify(wsTarget) : "null";
  return `<script>(function(){
var PREFIX=${prefix},MARKER=${marker},WS=${ws};
function send(kind,message,stack){try{parent.postMessage({marker:MARKER,kind:kind,message:String(message==null?"":message).slice(0,2000),stack:stack?String(stack).slice(0,4000):undefined,url:location.href,at:Date.now()},"*");}catch(e){}}
function rewrite(u){try{if(!PREFIX)return u;if(typeof u!=="string")return u;if(u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u.indexOf(PREFIX)!==0)return PREFIX+u.slice(1);}catch(e){}return u;}
if(window.fetch){var of=window.fetch;window.fetch=function(input,init){try{if(typeof input==="string")input=rewrite(input);else if(input&&typeof input.url==="string"&&input.url.charAt(0)==="/")input=new Request(rewrite(input.url),input);}catch(e){}return of.call(this,input,init);};}
if(window.XMLHttpRequest){var oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{arguments[1]=rewrite(u);}catch(e){}return oo.apply(this,arguments);};}
if(WS&&window.WebSocket){var OW=window.WebSocket;var WSRewrite=function(url,protocols){try{var u=new URL(url,location.href);if((u.protocol==="ws:"||u.protocol==="wss:")&&(u.host===location.host||u.hostname==="localhost"||u.hostname==="127.0.0.1")){var sep=u.search?"&":"?";url=WS.url+u.pathname+u.search+sep+"ticket="+encodeURIComponent(WS.ticket);}}catch(e){}return protocols!==undefined?new OW(url,protocols):new OW(url);};WSRewrite.prototype=OW.prototype;["CONNECTING","OPEN","CLOSING","CLOSED"].forEach(function(k){WSRewrite[k]=OW[k];});window.WebSocket=WSRewrite;}
["error","warn"].forEach(function(level){var orig=console[level];console[level]=function(){try{send("console."+level,Array.prototype.map.call(arguments,function(a){try{return typeof a==="string"?a:JSON.stringify(a);}catch(e){return String(a);}}).join(" "));}catch(e){}return orig.apply(console,arguments);};});
window.addEventListener("error",function(ev){send("exception",ev.message||"uncaught error",ev.error&&ev.error.stack);});
window.addEventListener("unhandledrejection",function(ev){var r=ev.reason;send("unhandledrejection",(r&&r.message)||String(r),r&&r.stack);});
})();</script>`;
}

/**
 * Prepares proxied HTML for the sandboxed iframe: injects a <base> pointing
 * at the proxy prefix (so relative/root-absolute assets resolve through the
 * proxy) plus the console-capture script, as early in <head> as possible.
 * Non-HTML bodies must not be passed here.
 */
export function rewriteHtmlForPreview(html: string, proxyPrefix: string, wsTarget?: PreviewWsTarget | null): string {
  const inject = `<base href="${proxyPrefix}">${consoleCaptureScript(proxyPrefix, wsTarget)}`;
  const head = html.match(/<head[^>]*>/i);
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + inject + html.slice(at);
  }
  const htmlTag = html.match(/<html[^>]*>/i);
  if (htmlTag && htmlTag.index !== undefined) {
    const at = htmlTag.index + htmlTag[0].length;
    return html.slice(0, at) + `<head>${inject}</head>` + html.slice(at);
  }
  return inject + html;
}

export type PreviewConsoleError = {
  kind: string;
  message: string;
  stack?: string;
  url?: string;
  at: number;
};

/** Validates + normalizes a postMessage payload from the preview iframe. */
export function shapeConsoleError(data: unknown): PreviewConsoleError | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.marker !== PREVIEW_MESSAGE_MARKER) return null;
  const kind = typeof d.kind === "string" ? d.kind.slice(0, 40) : "error";
  const message = typeof d.message === "string" ? d.message.slice(0, 2000) : "";
  if (!message) return null;
  return {
    kind,
    message,
    stack: typeof d.stack === "string" ? d.stack.slice(0, 4000) : undefined,
    url: typeof d.url === "string" ? d.url.slice(0, 500) : undefined,
    at: typeof d.at === "number" && Number.isFinite(d.at) ? d.at : Date.now(),
  };
}

/** Prompt sent to the agent when the user clicks "Send error to agent". */
export function buildErrorPrompt(errors: readonly PreviewConsoleError[], port: number | null): string {
  const where = port ? `the live preview (dev server on VM port ${port})` : "the live preview";
  const lines = errors.slice(-5).map((e, i) => {
    const head = `${i + 1}. [${e.kind}] ${e.message}`;
    return e.stack ? `${head}\n${e.stack.split("\n").slice(0, 8).join("\n")}` : head;
  });
  return [
    `The app in ${where} reported browser console errors. Please find the root cause in the workspace code, fix it, and verify the page loads cleanly.`,
    "",
    ...lines,
  ].join("\n");
}

/* ───────────────────────── artifacts ───────────────────────── */

export type ArtifactKind = "html" | "svg" | "markdown" | null;

/** Standalone outputs the Render Artifact viewer can display. */
export function artifactKind(path: string): ArtifactKind {
  const name = String(path || "").split("/").pop()?.toLowerCase() ?? "";
  if (name.endsWith(".html") || name.endsWith(".htm")) return "html";
  if (name.endsWith(".svg")) return "svg";
  if (name.endsWith(".md") || name.endsWith(".markdown")) return "markdown";
  return null;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function renderInlineMd(text: string): string {
  // Escape first, then apply inline markup on the escaped text — raw HTML in
  // the source can never become live markup.
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
}

/**
 * Minimal, escape-first Markdown → HTML for artifact rendering (headings,
 * lists, code fences, quotes, paragraphs, inline code/bold/italic/links).
 * The result is only ever shown inside a scriptless sandboxed iframe.
 */
export function markdownToHtml(md: string): string {
  const lines = String(md || "").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${escapeHtml(buf.join("\n"))}</code></pre>`);
    } else if (/^#{1,6}\s/.test(line)) {
      const level = Math.min(6, line.match(/^#+/)![0].length);
      out.push(`<h${level}>${renderInlineMd(line.replace(/^#+\s*/, ""))}</h${level}>`);
      i++;
    } else if (/^\s*[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s*/, ""));
      out.push(`<ul>${items.map((it) => `<li>${renderInlineMd(it)}</li>`).join("")}</ul>`);
    } else if (/^\s*\d+[.)]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s*/, ""));
      out.push(`<ol>${items.map((it) => `<li>${renderInlineMd(it)}</li>`).join("")}</ol>`);
    } else if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${renderInlineMd(buf.join(" "))}</blockquote>`);
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push("<hr>");
      i++;
    } else if (line.trim()) {
      out.push(`<p>${renderInlineMd(line)}</p>`);
      i++;
    } else {
      i++;
    }
  }
  return out.join("\n");
}

/** Full srcDoc document for a markdown artifact (dark, readable, scriptless). */
export function markdownArtifactDoc(md: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:24px;background:#101014;color:rgba(255,255,255,.85);font:14px/1.65 -apple-system,system-ui,sans-serif}
h1,h2,h3{color:#fff;line-height:1.3}code{background:rgba(255,255,255,.08);padding:1px 5px;border-radius:4px;font-size:12.5px}
pre{background:rgba(0,0,0,.45);padding:12px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
a{color:#7dd3fc}blockquote{border-left:3px solid rgba(255,255,255,.15);margin:0;padding-left:12px;color:rgba(255,255,255,.6)}
hr{border:0;border-top:1px solid rgba(255,255,255,.1)}
</style></head><body>${markdownToHtml(md)}</body></html>`;
}
