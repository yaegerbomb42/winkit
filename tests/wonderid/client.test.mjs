// assets/wonder-id.js — loaded in a node:vm sandbox with fake
// window/localStorage/fetch/BroadcastChannel/location. No network, no DOM
// except in the two built-in-UI tests at the end (minimal fake DOM).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkSyntax,
  jsonResponse,
  loadWonderID,
  makeBroadcastChannelHub,
  makeDocument,
  makeFetch,
  offlineFetch,
} from "./lib/harness.mjs";

const plain = (x) => JSON.parse(JSON.stringify(x));

const SAMPLE_USER = {
  id: "u-abc123",
  email: "player@example.com",
  handle: "player1",
  name: "Player One",
  bio: "hello",
  avatar: { emoji: "🚀", color: "#7dd3fc" },
  role: "member",
};

test("node --check passes for assets/wonder-id.js", () => {
  const r = checkSyntax("assets/wonder-id.js");
  assert.ok(r.ok, `node --check failed:\n${r.stderr}`);
});

test("window.WonderID exposes the documented API surface", () => {
  const { WonderID } = loadWonderID();
  assert.ok(WonderID, "WonderID global must exist after load");
  assert.equal(WonderID.VERSION, 1);
  assert.equal(typeof WonderID.ORIGIN, "string");
  assert.equal(WonderID.API, WonderID.ORIGIN + "/api/wonder");
  const fns = [
    "init", "isLoggedIn", "register", "login", "logout", "refreshMe",
    "updateProfile", "changePassword", "exportData", "deleteAccount",
    "settings", "saveSettings", "achievement", "achievements", "friends",
    "friendRequest", "friendRespond", "friendRemove", "findUsers",
    "presence", "heartbeat", "activity", "postActivity", "search",
    "platformApps", "onAuth", "mountProfilePill", "openAuthModal",
  ];
  for (const name of fns) {
    assert.equal(typeof WonderID[name], "function", `WonderID.${name} must be a function`);
  }
  assert.equal(WonderID.user, null, "user must start null when signed out");
  assert.equal(WonderID.appId, null, "appId must start null before init");
  assert.equal(WonderID.isLoggedIn(), false);
  assert.equal(typeof WonderID.bus.emit, "function", "bus.emit must be a function");
  assert.equal(typeof WonderID.bus.on, "function", "bus.on must be a function");
  assert.equal(typeof WonderID._internal.request, "function");
  assert.equal(typeof WonderID._internal.storedToken, "function");
  assert.equal(typeof WonderID._internal.localSettings, "function");
});

test("ORIGIN selection: local pages use location.origin, everything else uses the VPS origin", () => {
  const VPS = "https://147-224-158-118.sslip.io";
  const cases = [
    { hostname: "localhost", origin: "http://localhost:3000", expected: "http://localhost:3000" },
    { hostname: "127.0.0.1", origin: "http://127.0.0.1:8000", expected: "http://127.0.0.1:8000" },
    { hostname: "yaegerbomb42.github.io", origin: "https://yaegerbomb42.github.io", expected: VPS },
    { hostname: "147-224-158-118.sslip.io", origin: VPS, expected: VPS },
    { hostname: "example.com", origin: "https://example.com", expected: VPS },
  ];
  for (const c of cases) {
    const { WonderID } = loadWonderID({ hostname: c.hostname, origin: c.origin });
    assert.equal(WonderID.ORIGIN, c.expected, `hostname ${c.hostname} must select origin ${c.expected}`);
    assert.equal(WonderID.API, c.expected + "/api/wonder");
  }
});

test("ORIGIN selection: WONDER_ID_ORIGIN override wins over hostname rules", () => {
  const { WonderID } = loadWonderID({
    hostname: "yaegerbomb42.github.io",
    origin: "https://yaegerbomb42.github.io",
    wonderIdOrigin: "https://custom.example",
  });
  assert.equal(WonderID.ORIGIN, "https://custom.example");
});

test("init({appId}) normalizes appId (lowercase, strip invalid chars, cap 32)", async () => {
  const cases = [
    ["MyApp", "myapp"],
    ["DRIVE", "drive"],
    ["my_app!!", "myapp"],
    ["a".repeat(40), "a".repeat(32)],
  ];
  for (const [input, expected] of cases) {
    const { WonderID, calls } = loadWonderID();
    const result = await WonderID.init({ appId: input });
    assert.equal(result, null, "init with no stored token must resolve null");
    assert.equal(WonderID.appId, expected, `appId ${JSON.stringify(input)} must normalize to ${expected}`);
    assert.equal(calls.length, 0, "init without a stored token must not call fetch");
  }
});

test("init with a stored user but failing fetch resolves the cached user (offline-safe)", async () => {
  const { WonderID, calls } = loadWonderID({
    storageSeed: {
      wonderid_token: "tok-cached",
      wonderid_user: JSON.stringify(SAMPLE_USER),
    },
  });
  const user = await WonderID.init({ appId: "drive", heartbeat: false });
  assert.equal(user && user.handle, "player1", "offline refreshMe must keep the cached user");
  assert.equal(WonderID.isLoggedIn(), true);
  assert.equal(calls.length, 1, "init with token must attempt exactly one /me refresh");
  assert.match(calls[0].url, /\/api\/wonder\/me$/, `refresh must hit /me, got ${calls[0].url}`);
  assert.equal(calls[0].headers.Authorization, "Bearer tok-cached");
});

test("settings/saveSettings before init reject; invalid settings object rejects", async () => {
  const { WonderID } = loadWonderID();
  await assert.rejects(() => WonderID.settings(), /init\(\{appId\}\) required/);
  await assert.rejects(() => WonderID.saveSettings({ a: 1 }), /init\(\{appId\}\) required/);
  await WonderID.init({ appId: "drive" });
  await assert.rejects(() => WonderID.saveSettings(null), /plain object/);
  await assert.rejects(() => WonderID.saveSettings([1, 2]), /plain object/);
  assert.deepEqual(plain(await WonderID.settings()), {});
});

test("offline signed-in: a rejecting fetch never rejects settings/achievement/search/etc.", async () => {
  const { WonderID, store } = loadWonderID({
    storageSeed: {
      wonderid_token: "tok-offline",
      wonderid_user: JSON.stringify(SAMPLE_USER),
    },
  });
  const user = await WonderID.init({ appId: "drive", heartbeat: false });
  assert.equal(user.handle, "player1");
  assert.equal(WonderID.isLoggedIn(), true);

  const saved = await WonderID.saveSettings({ level: 3 });
  assert.deepEqual(plain(saved), { level: 3 }, "saveSettings must resolve the object offline");
  assert.deepEqual(
    JSON.parse(store.get("wonderid:settings:drive")),
    { level: 3 },
    "saveSettings must write the localStorage mirror"
  );

  assert.deepEqual(plain(await WonderID.settings()), { level: 3 }, "settings() must read the mirror offline");

  const ach = await WonderID.achievement("first-win", "First Win");
  assert.equal(ach.offline, true, "achievement offline must resolve {offline:true}");
  assert.equal(ach.first, false);

  assert.equal(await WonderID.search("drive"), null, "search must resolve null offline");
  assert.equal(await WonderID.platformApps(), null, "platformApps must resolve null offline");
  assert.deepEqual(plain(await WonderID.friends()), []);
  assert.deepEqual(plain(await WonderID.achievements()), []);
  assert.deepEqual(plain(await WonderID.presence()), []);
  assert.deepEqual(plain(await WonderID.activity()), []);
  assert.equal(await WonderID.heartbeat(), false, "heartbeat must resolve false offline");
  assert.deepEqual(plain(await WonderID.findUsers("ab")), []);
  assert.equal(await WonderID.postActivity("hi"), false);
});

test("offline signed-out: settings mirror round-trips locally with no fetch at all", async () => {
  const { WonderID, calls, store } = loadWonderID({
    storageSeed: { "wonderid:settings:drive": JSON.stringify({ theme: "dark" }) },
  });
  assert.equal(await WonderID.init({ appId: "drive" }), null);
  assert.deepEqual(plain(await WonderID.settings()), { theme: "dark" }, "settings() must read the seeded mirror");
  const saved = await WonderID.saveSettings({ theme: "light", level: 2 });
  assert.deepEqual(plain(saved), { theme: "light", level: 2 });
  assert.deepEqual(JSON.parse(store.get("wonderid:settings:drive")), { theme: "light", level: 2 });
  assert.deepEqual(plain(await WonderID.settings()), { theme: "light", level: 2 }, "settings() must read what saveSettings wrote");
  assert.equal(calls.length, 0, "signed-out settings flows must not call fetch");

  // Explicit appId argument reads another app's mirror.
  assert.deepEqual(plain(await WonderID.settings("puckoff")), {});
});

test("signed-out achievement resolves {offline:true} first, then {local:true} for repeats", async () => {
  const { WonderID, calls } = loadWonderID();
  await WonderID.init({ appId: "drive" });
  const first = await WonderID.achievement("first-win", "First Win");
  assert.equal(first.offline, true);
  assert.equal(first.first, false);
  const second = await WonderID.achievement("first-win", "First Win");
  assert.equal(second.local, true, "repeat achievement in-session must be a local no-op");
  assert.equal(second.first, false);
  const other = await WonderID.achievement("second-win", "Second Win");
  assert.equal(other.offline, true, "a different achievement id is a fresh offline grant");
  assert.equal(calls.length, 0, "signed-out achievement must not call fetch");
});

test("signed-out guards: friends/achievements/findUsers/heartbeat/postActivity resolve empty without fetch", async () => {
  const { WonderID, calls } = loadWonderID();
  await WonderID.init({ appId: "drive" });
  assert.deepEqual(plain(await WonderID.friends()), []);
  assert.deepEqual(plain(await WonderID.achievements()), []);
  assert.deepEqual(plain(await WonderID.findUsers("ab")), []);
  assert.equal(await WonderID.heartbeat(), false);
  assert.equal(await WonderID.postActivity("hello"), false);
  assert.equal(calls.length, 0, "signed-out guarded calls must not fetch");
});

test("signed-out activity() forces scope=public; presence() still fetches but resolves [] offline", async () => {
  const { WonderID, calls } = loadWonderID();
  await WonderID.init({ appId: "drive" });
  assert.deepEqual(plain(await WonderID.activity()), []);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/activity\?scope=public$/, "signed-out activity must request public scope");
  assert.ok(!("Authorization" in calls[0].headers), "signed-out requests must not send Authorization");

  assert.deepEqual(plain(await WonderID.presence()), []);
  assert.match(calls[1].url, /\/presence$/, "presence() always attempts the endpoint (no token guard in client)");
});

test("login success stores token+user, notifies onAuth, and later requests send the Bearer token", async () => {
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/auth/login")) return jsonResponse(200, { ok: true, token: "tok-abc", user: SAMPLE_USER });
    if (url.includes("/settings/")) return jsonResponse(200, { ok: true, settings: { theme: "dark" } });
    if (url.endsWith("/apps")) return jsonResponse(200, { ok: true, apps: [{ slug: "drive" }] });
    return jsonResponse(404, {});
  });
  const { WonderID, store, calls } = loadWonderID({ fetchFn });
  await WonderID.init({ appId: "drive", heartbeat: false });
  const seen = [];
  WonderID.onAuth((u) => seen.push(u ? u.handle : null));

  const user = await WonderID.login("player@example.com", "correct-horse-1");
  assert.equal(user.handle, "player1");
  assert.equal(store.get("wonderid_token"), "tok-abc", "token must be persisted to localStorage");
  assert.deepEqual(JSON.parse(store.get("wonderid_user")), SAMPLE_USER, "user must be persisted to localStorage");
  assert.equal(WonderID.isLoggedIn(), true);
  assert.deepEqual(seen, ["player1"], "onAuth listeners must fire with the new user");
  assert.deepEqual(plain(calls[0].body), { email: "player@example.com", password: "correct-horse-1" });
  assert.ok(!("Authorization" in calls[0].headers), "login request itself is unauthenticated");

  const settings = await WonderID.settings();
  assert.deepEqual(plain(settings), { theme: "dark" }, "online settings() must return the server copy");
  const settingsCall = calls.find((c) => c.url.includes("/settings/"));
  assert.equal(settingsCall.headers.Authorization, "Bearer tok-abc", "authenticated requests must send the Bearer token");

  const apps = await WonderID.platformApps();
  assert.deepEqual(plain(apps), [{ slug: "drive" }]);
});

test("login broadcasts wonderid:auth to other contexts with the email stripped", async () => {
  const hub = makeBroadcastChannelHub();
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/auth/login")) return jsonResponse(200, { ok: true, token: "tok-abc", user: SAMPLE_USER });
    return jsonResponse(404, {});
  });
  const a = loadWonderID({ fetchFn, broadcastHub: hub });
  const b = loadWonderID({ broadcastHub: hub });
  const authEvents = [];
  b.WonderID.bus.on("wonderid:auth", (data) => authEvents.push(data));
  await a.WonderID.init({ appId: "drive", heartbeat: false });
  await a.WonderID.login("player@example.com", "correct-horse-1");
  assert.equal(authEvents.length, 1, "other context must receive exactly one wonderid:auth event");
  assert.equal(authEvents[0].user.handle, "player1");
  assert.ok(!("email" in authEvents[0].user), "broadcast public view must strip email");
  assert.ok(!("role" in authEvents[0].user), "broadcast public view must strip role");
});

test("login 401 rejects with the server message and stores nothing", async () => {
  const fetchFn = makeFetch(() => jsonResponse(401, { ok: false, error: "Invalid email or password" }));
  const { WonderID, store } = loadWonderID({ fetchFn });
  await WonderID.init({ appId: "drive", heartbeat: false });
  let notified = 0;
  WonderID.onAuth(() => {
    notified += 1;
  });
  await assert.rejects(
    () => WonderID.login("player@example.com", "wrong-password"),
    /Invalid email or password/,
    "login failure must surface the server error"
  );
  assert.equal(store.has("wonderid_token"), false);
  assert.equal(WonderID.isLoggedIn(), false);
  assert.equal(notified, 0, "failed login must not notify auth listeners");
});

test("register posts to /auth/register and establishes the session", async () => {
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/auth/register")) return jsonResponse(201, { ok: true, token: "tok-reg", user: SAMPLE_USER });
    return jsonResponse(404, {});
  });
  const { WonderID, calls, store } = loadWonderID({ fetchFn });
  await WonderID.init({ appId: "drive", heartbeat: false });
  const user = await WonderID.register("player@example.com", "correct-horse-1", "Player One");
  assert.equal(user.handle, "player1");
  assert.equal(store.get("wonderid_token"), "tok-reg");
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, /\/api\/wonder\/auth\/register$/);
  assert.deepEqual(plain(calls[0].body), {
    email: "player@example.com",
    password: "correct-horse-1",
    name: "Player One",
  });
});

test("401 during init /refreshMe clears the stored token and user", async () => {
  const fetchFn = makeFetch(() => jsonResponse(401, { error: "Sign in required" }));
  const { WonderID, store } = loadWonderID({
    fetchFn,
    storageSeed: {
      wonderid_token: "tok-dead",
      wonderid_user: JSON.stringify(SAMPLE_USER),
    },
  });
  const result = await WonderID.init({ appId: "drive", heartbeat: false });
  assert.equal(result, null, "init must resolve null after a 401");
  assert.equal(store.has("wonderid_token"), false, "401 must clear the stored token");
  assert.equal(store.has("wonderid_user"), false, "401 must clear the stored user");
  assert.equal(WonderID.user, null);
  assert.equal(WonderID.isLoggedIn(), false);
});

test("401 on settings fetch returns the local mirror and clears the token", async () => {
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/me")) return jsonResponse(200, { ok: true, user: SAMPLE_USER });
    if (url.includes("/settings/")) return jsonResponse(401, { error: "Sign in required" });
    return jsonResponse(404, {});
  });
  const { WonderID, store } = loadWonderID({
    fetchFn,
    storageSeed: {
      wonderid_token: "tok-abc",
      wonderid_user: JSON.stringify(SAMPLE_USER),
      "wonderid:settings:drive": JSON.stringify({ theme: "local" }),
    },
  });
  await WonderID.init({ appId: "drive", heartbeat: false });
  assert.equal(WonderID.isLoggedIn(), true);
  const settings = await WonderID.settings();
  assert.deepEqual(plain(settings), { theme: "local" }, "401 on settings must fall back to the local mirror");
  assert.equal(store.has("wonderid_token"), false, "401 must clear the stored token");
  assert.equal(WonderID.isLoggedIn(), false);
});

test("updateProfile, exportData and deleteAccount follow the documented flows", async () => {
  const updated = { ...SAMPLE_USER, name: "Renamed Player" };
  let deleteCalls = 0;
  const fetchFn = makeFetch((url, opts) => {
    if (url.endsWith("/auth/login")) return jsonResponse(200, { ok: true, token: "tok-abc", user: SAMPLE_USER });
    if (opts.method === "PATCH" && url.endsWith("/me")) return jsonResponse(200, { ok: true, user: updated });
    if (url.endsWith("/me/export")) return jsonResponse(200, { ok: true, exportedAt: "t", user: updated });
    if (url.endsWith("/me/delete")) {
      deleteCalls += 1;
      return deleteCalls === 1
        ? jsonResponse(401, { error: "Password confirmation failed" })
        : jsonResponse(200, { ok: true, deleted: true });
    }
    return jsonResponse(404, {});
  });
  const { WonderID, store } = loadWonderID({ fetchFn });
  await WonderID.init({ appId: "drive", heartbeat: false });
  await WonderID.login("player@example.com", "correct-horse-1");

  const after = await WonderID.updateProfile({ name: "Renamed Player" });
  assert.equal(after.name, "Renamed Player");
  assert.equal(JSON.parse(store.get("wonderid_user")).name, "Renamed Player");

  const exported = await WonderID.exportData();
  assert.equal(exported.ok, true);
  assert.equal(exported.user.name, "Renamed Player");

  await assert.rejects(() => WonderID.deleteAccount("wrong-password"), /Password confirmation failed/);
  assert.equal(store.get("wonderid_token"), "tok-abc", "wrong-password delete must not log out");

  assert.equal(await WonderID.deleteAccount("correct-horse-1"), true);
  assert.equal(store.has("wonderid_token"), false, "successful delete must clear the session");
  assert.equal(WonderID.user, null);
});

test("logout clears storage and notifies listeners with null; a throwing listener does not break others", async () => {
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/auth/login")) return jsonResponse(200, { ok: true, token: "tok-abc", user: SAMPLE_USER });
    return jsonResponse(404, {});
  });
  const { WonderID, store } = loadWonderID({ fetchFn });
  await WonderID.init({ appId: "drive", heartbeat: false });
  await WonderID.login("player@example.com", "correct-horse-1");
  const seen = [];
  WonderID.onAuth(() => {
    throw new Error("listener exploded");
  });
  WonderID.onAuth((u) => seen.push(u ? u.handle : null));
  assert.doesNotThrow(() => WonderID.logout(), "logout must survive a throwing listener");
  assert.deepEqual(seen, [null], "later listeners must still be notified");
  assert.equal(store.has("wonderid_token"), false);
  assert.equal(WonderID.isLoggedIn(), false);
});

test("bus over BroadcastChannel: sender does not receive its own event, other contexts do", async () => {
  const hub = makeBroadcastChannelHub();
  const a = loadWonderID({ broadcastHub: hub, fetchFn: offlineFetch() });
  const b = loadWonderID({ broadcastHub: hub, fetchFn: offlineFetch() });
  await a.WonderID.init({ appId: "drive" });
  await b.WonderID.init({ appId: "puckoff" });
  const aGot = [];
  const bGot = [];
  a.WonderID.bus.on("score", (d) => aGot.push(d));
  b.WonderID.bus.on("score", (d) => bGot.push(d));

  a.WonderID.bus.emit("score", { points: 42 });
  assert.deepEqual(bGot, [{ points: 42 }], "other context must receive the bus event payload");
  assert.deepEqual(aGot, [], "BroadcastChannel semantics: the sender context must not receive its own event");
  assert.equal(hub.posted.length, 1);
  assert.deepEqual(plain(hub.posted[0].data), { type: "score", data: { points: 42 } });

  b.WonderID.bus.emit("score", { points: 7 });
  assert.deepEqual(aGot, [{ points: 7 }]);
});

test("bus without BroadcastChannel falls back to a wonderid:bus: storage write + storage event", async () => {
  const a = loadWonderID({ noBroadcastChannel: true, fetchFn: offlineFetch() });
  await a.WonderID.init({ appId: "drive" });
  const storageListeners = a.windowListeners.storage || [];
  assert.equal(storageListeners.length, 1, "fallback mode must register exactly one storage listener");

  const got = [];
  a.WonderID.bus.on("score", (d) => got.push(d));
  a.WonderID.bus.emit("score", { points: 1 });
  assert.deepEqual(got, [], "fallback emit must not loop back into the same window");

  const busKey = [...a.store.keys()].find((k) => k.startsWith("wonderid:bus:score:"));
  assert.ok(busKey, `emit must write a wonderid:bus:score: key, keys: ${[...a.store.keys()].join(", ")}`);
  assert.deepEqual(JSON.parse(a.store.get(busKey)), { type: "score", data: { points: 1 } });

  // Simulate another tab's storage event arriving in this window.
  storageListeners[0]({ key: busKey, newValue: a.store.get(busKey) });
  assert.deepEqual(plain(got), [{ points: 1 }], "storage event must deliver the payload to listeners");

  // Unrelated keys are ignored.
  storageListeners[0]({ key: "wonderid_token", newValue: "x" });
  assert.deepEqual(plain(got), [{ points: 1 }]);
});

test("_internal helpers: storedToken and localSettings read storage; request returns {status, ok, data}", async () => {
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/apps")) return jsonResponse(200, { ok: true, apps: [{ slug: "drive" }] });
    return jsonResponse(404, {});
  });
  const { WonderID } = loadWonderID({
    fetchFn,
    storageSeed: {
      wonderid_token: "tok-internal",
      "wonderid:settings:drive": JSON.stringify({ volume: 5 }),
      "wonderid:settings:puckoff": "not json",
    },
  });
  assert.equal(WonderID._internal.storedToken(), "tok-internal");
  assert.deepEqual(plain(WonderID._internal.localSettings("drive")), { volume: 5 });
  assert.deepEqual(plain(WonderID._internal.localSettings("puckoff")), {}, "corrupt mirror JSON must read as {}");
  await WonderID.init({ appId: "drive", heartbeat: false });
  const res = await WonderID._internal.request("GET", "/apps");
  assert.equal(res.status, 200);
  assert.equal(res.ok, true);
  assert.deepEqual(plain(res.data), { ok: true, apps: [{ slug: "drive" }] });
});

test("mountProfilePill renders sign-in state, then the escaped user name after login", async () => {
  const tricky = { ...SAMPLE_USER, name: "A<B" };
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/auth/login")) return jsonResponse(200, { ok: true, token: "tok-abc", user: tricky });
    return jsonResponse(404, {});
  });
  const document = makeDocument();
  const { WonderID } = loadWonderID({ fetchFn, document });
  await WonderID.init({ appId: "drive", heartbeat: false });

  const pill = WonderID.mountProfilePill();
  assert.ok(document.body.children.includes(pill), "pill must be appended to document.body");
  assert.match(pill.innerHTML, /Sign in/, "signed-out pill must offer Sign in");
  assert.ok(document.head.children.some((c) => c.id === "wonderid-css"), "mount must inject the wonderid CSS");

  await WonderID.login("player@example.com", "correct-horse-1");
  assert.match(pill.innerHTML, /Sign out/, "signed-in pill must offer Sign out");
  assert.ok(pill.innerHTML.includes("A&lt;B"), "user name must be HTML-escaped in the pill");
  assert.ok(!pill.innerHTML.includes("A<B"), "raw HTML from the user name must not reach innerHTML");
});

test("openAuthModal builds the modal, toggles login/register modes, and logs in on submit", async () => {
  const fetchFn = makeFetch((url) => {
    if (url.endsWith("/auth/login")) return jsonResponse(200, { ok: true, token: "tok-abc", user: SAMPLE_USER });
    return jsonResponse(404, {});
  });
  const document = makeDocument();
  const { WonderID, store } = loadWonderID({ fetchFn, document });
  await WonderID.init({ appId: "drive", heartbeat: false });

  let doneUser = null;
  WonderID.openAuthModal((u) => {
    doneUser = u;
  });
  const modal = document.body.children.find((c) => c.id === "wonderid-modal");
  assert.ok(modal, "openAuthModal must append #wonderid-modal to the body");
  assert.match(modal.innerHTML, /data-email/, "modal must contain the email input");

  const q = (sel) => modal.querySelector(sel);
  q("[data-switch]").click();
  assert.equal(q("[data-title]").textContent, "Create your Wonderments account", "switch must enter register mode");
  assert.equal(q("[data-name]").style.display, "block", "register mode must reveal the name field");
  q("[data-switch]").click();
  assert.equal(q("[data-title]").textContent, "Sign in to Wonderments", "switching back must restore login mode");

  q("[data-email]").value = "player@example.com";
  q("[data-password]").value = "correct-horse-1";
  q("[data-go]").click();
  // The click handler is async (login fetch); let microtasks drain.
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(doneUser && doneUser.handle, "player1", "onDone must fire with the logged-in user");
  assert.equal(modal.removed, true, "modal must remove itself after successful login");
  assert.equal(store.get("wonderid_token"), "tok-abc");

  // Reopening replaces any existing modal instead of stacking.
  WonderID.openAuthModal();
  WonderID.openAuthModal();
  const modals = document.body.children.filter((c) => c.id === "wonderid-modal");
  assert.equal(modals.length, 1, "reopening the auth modal must not stack duplicates");
});
