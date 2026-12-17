/* WonderAuth — session tokens for REST writes.
 *
 * Pages is static, so the API issues a short-lived HMAC token from
 * POST /api/session. This helper caches it in localStorage, refreshes it a
 * minute before expiry and returns an Authorization header for fetch().
 * The API bridge already rewrites `/api/*`, so no absolute host is needed; set
 * `window.WONDER_API_BASE` only for a split deployment.
 */
(function (global) {
  "use strict";

  var KEY = "wonder:session:v1";
  var REFRESH_MARGIN_MS = 60 * 1000;
  var inflight = null;

  function apiBase() {
    return String(global.WONDER_API_BASE || "").replace(/\/$/, "") + "/api";
  }

  function read() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(KEY);
      if (!raw) return null;
      var session = JSON.parse(raw);
      return session && session.token ? session : null;
    } catch (err) {
      return null;
    }
  }

  function write(session) {
    try {
      global.localStorage && global.localStorage.setItem(KEY, JSON.stringify(session));
    } catch (err) {
      /* private mode / quota: keep the in-memory copy only */
    }
  }

  function clear() {
    try {
      global.localStorage && global.localStorage.removeItem(KEY);
    } catch (err) {}
  }

  function usable(session) {
    return Boolean(session && session.token && (session.expiresAtMs || 0) - REFRESH_MARGIN_MS > Date.now());
  }

  function request(identity) {
    return global
      .fetch(apiBase() + "/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(identity || {}),
        credentials: "omit",
      })
      .then(function (res) {
        if (!res.ok) throw new Error("session " + res.status);
        return res.json();
      })
      .then(function (body) {
        if (!body || !body.token) throw new Error("session token missing");
        var session = { token: body.token, expiresAtMs: body.expiresAtMs || 0, sub: body.sub || "" };
        write(session);
        return session;
      });
  }

  function ensure(identity) {
    var session = read();
    if (usable(session)) return Promise.resolve(session);
    if (!inflight) {
      inflight = request(identity)
        .catch(function (err) {
          if (global.console && global.console.warn) global.console.warn("[WonderAuth] session unavailable:", err && err.message);
          return null;
        })
        .then(function (result) {
          inflight = null;
          return result;
        });
    }
    return inflight;
  }

  function headers(identity) {
    return ensure(identity).then(function (session) {
      return session ? { Authorization: "Bearer " + session.token } : {};
    });
  }

  global.WonderAuth = {
    ensure: ensure,
    headers: headers,
    clear: clear,
    peek: read,
    apiBase: apiBase,
  };
})(typeof window !== "undefined" ? window : globalThis);
