// Thin, dependency-free driver for the agent-browser CLI (or any command with
// the same interface via WINKIT_BROWSER_CMD). Each call is one CLI process
// against a named session, so a "fresh browser" is just a fresh session name.
import { spawnSync } from "node:child_process";

export function browserCmd(env = process.env) {
  return env.WINKIT_BROWSER_CMD || "agent-browser";
}

export function browserAvailable(cmd = browserCmd()) {
  const r = spawnSync(cmd, ["--version"], { encoding: "utf8", timeout: 15000 });
  return { ok: r.status === 0, version: (r.stdout || "").trim(), error: r.error ? String(r.error.message || r.error) : null };
}

export function freshSessionName(prefix = "winkit-proof") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createBrowser({ cmd = browserCmd(), session, timeoutMs = 60000 } = {}) {
  if (!session) throw new Error("createBrowser needs a session name");
  const run = (args, { timeout = timeoutMs } = {}) => {
    const r = spawnSync(cmd, ["--session", session, ...args], { encoding: "utf8", timeout, maxBuffer: 32 * 1024 * 1024 });
    return { ok: r.status === 0, status: r.status, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim(), error: r.error ? String(r.error.message || r.error) : null };
  };
  const must = (args, why, opts) => {
    const r = run(args, opts);
    if (!r.ok) throw new Error(`${why} failed: ${r.stderr || r.stdout || r.error || "exit " + r.status}`);
    return r;
  };
  return {
    session,
    run,
    open: (url) => must(["open", url], `open ${url}`, { timeout: Math.max(timeoutMs, 90000) }),
    click: (sel) => must(["click", sel], `click ${sel}`),
    fill: (sel, text) => must(["fill", sel, text], `fill ${sel}`),
    press: (key) => must(["press", key], `press ${key}`),
    wait: (selOrMs) => must(["wait", String(selOrMs)], `wait ${selOrMs}`),
    screenshot: (file) => must(["screenshot", file], `screenshot ${file}`),
    // Evaluate an expression and return its JSON value. The CLI prints the
    // expression result as a string, so we stringify inside the page and
    // parse the outer JSON string, then the inner one.
    evalJson: (expr) => {
      const r = must(["eval", `JSON.stringify(${expr})`], "eval");
      let outer;
      try { outer = JSON.parse(r.stdout); } catch { throw new Error(`eval returned non-JSON: ${r.stdout.slice(0, 200)}`); }
      if (typeof outer === "string") { try { return JSON.parse(outer); } catch { return outer; } }
      return outer;
    },
    close: () => run(["close"], { timeout: 30000 }),
  };
}
