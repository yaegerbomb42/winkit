// WonderID client (assets/wonder-id.js) <-> server (wonderid.mjs) integration test.
// Two fake browsers (separate localStorage), one shared server state.
const fs = tools.file_system;
const serverSrc = (await fs.read_file({ path: '/home/user/repo/server/yaeger-api/wonderid.mjs' })).content;
const clientSrc = (await fs.read_file({ path: '/home/user/repo/assets/wonder-id.js' })).content;

function utf8Encode(str) {
  const s = encodeURIComponent(str); const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%') { bytes.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    else bytes.push(s.charCodeAt(i));
  }
  return new Uint8Array(bytes);
}
function utf8Decode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += '%' + bytes[i].toString(16).padStart(2, '0');
  return decodeURIComponent(s);
}
class TEnc { encode(s) { return utf8Encode(s); } }
class TDec { decode(b) { return utf8Decode(b); } }
function sha256(bytes) {
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  let H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const l = bytes.length, bitLen = l * 8;
  const padded = new Uint8Array((((l + 8) >> 6) + 1) << 6);
  padded.set(bytes); padded[l] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296));
  dv.setUint32(padded.length - 4, bitLen >>> 0);
  const w = new Uint32Array(64);
  const rr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i-15],7) ^ rr(w[i-15],18) ^ (w[i-15] >>> 3);
      const s1 = rr(w[i-2],17) ^ rr(w[i-2],19) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
    }
    let a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rr(e,6) ^ rr(e,11) ^ rr(e,25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rr(a,2) ^ rr(a,13) ^ rr(a,22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    H = [(H[0]+a)>>>0,(H[1]+b)>>>0,(H[2]+c)>>>0,(H[3]+d)>>>0,(H[4]+e)>>>0,(H[5]+f)>>>0,(H[6]+g)>>>0,(H[7]+h)>>>0];
  }
  const out = new Uint8Array(32); const odv = new DataView(out.buffer);
  for (let i=0;i<8;i++) odv.setUint32(i*4, H[i]);
  return out;
}
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
function hmacSha256(keyBytes, msg) {
  let k = keyBytes.length > 64 ? sha256(keyBytes) : keyBytes;
  const ip = new Uint8Array(64), op = new Uint8Array(64);
  for (let i = 0; i < 64; i++) { const b = i < k.length ? k[i] : 0; ip[i] = b ^ 0x36; op[i] = b ^ 0x5c; }
  return sha256(concat(op, sha256(concat(ip, msg))));
}
function pbkdf2(passwordBytes, saltBytes, iterations, dkLen) {
  const blocks = Math.ceil(dkLen / 32);
  const out = new Uint8Array(blocks * 32);
  for (let b = 1; b <= blocks; b++) {
    const be = new Uint8Array(4); new DataView(be.buffer).setUint32(0, b);
    let u = hmacSha256(passwordBytes, concat(saltBytes, be));
    const t = u.slice();
    for (let i = 1; i < iterations; i++) { u = hmacSha256(passwordBytes, u); for (let j = 0; j < 32; j++) t[j] ^= u[j]; }
    out.set(t, (b - 1) * 32);
  }
  return out.slice(0, dkLen);
}
const shimCrypto = {
  getRandomValues: (arr) => crypto.getRandomValues(arr),
  randomUUID: () => 't-' + Math.random().toString(36).slice(2) + Date.now().toString(36),
  subtle: {
    importKey(_fmt, bytes, alg) {
      const isHmac = typeof alg === 'object' && alg.name === 'HMAC';
      const isPbkdf = alg === 'PBKDF2';
      if (!isHmac && !isPbkdf) throw new Error('unsupported alg ' + JSON.stringify(alg));
      return Promise.resolve({ bytes: new Uint8Array(bytes), type: isHmac ? 'hmac' : 'pbkdf2' });
    },
    deriveBits(params, key, bits) {
      if (params.name !== 'PBKDF2' || params.hash !== 'SHA-256') throw new Error('unsupported');
      return Promise.resolve(pbkdf2(key.bytes, new Uint8Array(params.salt), params.iterations, bits / 8).buffer);
    },
    sign(alg, key, data) {
      if (alg !== 'HMAC') throw new Error('unsupported');
      return Promise.resolve(hmacSha256(key.bytes, new Uint8Array(data)));
    },
  },
};
const shimEqual = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};
const shimProcess = { env: { WONDERID_SECRET: 'test-secret-for-sandbox-only-1234' } };
let code = serverSrc
  .replace(/import \{ webcrypto as crypto, timingSafeEqual \} from "node:crypto";/, '')
  .replace('const PBKDF2_ITERATIONS = 210000;', 'const PBKDF2_ITERATIONS = 1000;')
  .replace(/export async function handleWonderId/, 'async function handleWonderId')
  .replace(/export \{ WONDER_APPS, WONDER_VERSION \};/, 'module.exports = { handleWonderId, WONDER_APPS, WONDER_VERSION };');
code = 'const crypto = shimCrypto; const timingSafeEqual = shimEqual; const process = shimProcess;\n' + code;
const factory = new Function('shimCrypto', 'shimEqual', 'shimProcess', 'TextEncoder', 'TextDecoder', 'module', code + '\nreturn module.exports;');
const server = factory(shimCrypto, shimEqual, shimProcess, TEnc, TDec, {});
const state = {};
const saveState = () => {};
async function serverFetch(req, res) {
  const p = server.handleWonderId({ req, res, path: req.url, state, saveState });
  // deliver body events after microtask hops (real HTTP delivers async)
  (async () => {
    for (let i = 0; i < 200; i++) await Promise.resolve();
    if (req._body != null) for (const cb of req._dataCbs) cb(req._body);
    for (const cb of req._endCbs) cb();
  })();
  await p;
}
function fakeReq(method, url, headers, body) {
  const req = {
    method, url, headers,
    socket: { remoteAddress: '10.1.1.1' },
    _body: body == null ? null : JSON.stringify(body),
    _dataCbs: [], _endCbs: [],
    on(ev, cb) { if (ev === 'data') req._dataCbs.push(cb); else if (ev === 'end') req._endCbs.push(cb); return req; },
  };
  return req;
}
function fakeRes() {
  const res = {
    headers: {}, status: null, body: null, writableEnded: false,
    setHeader() {}, writeHead(s, h) { res.status = s; Object.assign(res.headers, h || {}); return res; },
    end(b) { res.writableEnded = true; res.body = b == null ? '' : String(b); },
  };
  return res;
}

/* ---------- fake browser factory ---------- */
const sharedStore = new Map(); // cross-window localStorage backing (storage events)
function makeBrowser(name) {
  const listeners = { storage: [] };
  const win = {
    name,
    location: { hostname: 'yaegerbomb42.github.io', origin: 'https://yaegerbomb42.github.io' },
    addEventListener(ev, cb) { (listeners[ev] || (listeners[ev] = [])).push(cb); },
    removeEventListener() {},
    dispatchStorage(key, newValue) {
      for (const other of browsers) {
        if (other === win) continue;
        for (const cb of other._listeners.storage) cb({ key, newValue });
      }
    },
    _listeners: listeners,
    setTimeout: () => 0, clearTimeout: () => {},
  };
  win.localStorage = {
    getItem: (k) => (sharedStore.has(name + '|' + k) ? sharedStore.get(name + '|' + k) : null),
    setItem: (k, v) => {
      sharedStore.set(name + '|' + k, String(v));
      win.dispatchStorage(k, String(v));
    },
    removeItem: (k) => { sharedStore.delete(name + '|' + k); },
  };
  win.fetch = async (url, opts) => {
    if (makeBrowser.offline) throw new TypeError('network down');
    const path = url.replace('https://147-224-158-118.sslip.io', '');
    const method = (opts && opts.method) || 'GET';
    let body = undefined;
    if (opts && typeof opts.body === 'string') { try { body = JSON.parse(opts.body); } catch { body = opts.body; } }
    const headers = {};
    if (opts && opts.headers) for (const k of Object.keys(opts.headers)) headers[k.toLowerCase()] = opts.headers[k];
    const req = fakeReq(method, path, headers, body);
    const res = fakeRes();
    await serverFetch(req, res);
    let data = null;
    try { data = JSON.parse(res.body); } catch {}
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json: async () => data };
  };
  // Load the client lib in this fake window. No BroadcastChannel -> storage fallback.
  const factory2 = new Function('window', 'setTimeout', 'clearTimeout', 'setInterval', clientSrc + '\nreturn window.WonderID;');
  win.WonderID = factory2(win, win.setTimeout, win.clearTimeout, () => 0);
  return win;
}
const browsers = [];

const results = [];
const t = (n, c, extra) => { results.push({ name: n, pass: !!c }); if (!c) results.push({ name: n + ' <<DETAIL', extra: extra === undefined ? 'undef' : JSON.stringify(extra).slice(0, 300) }); };

/* ---------- tests ---------- */
const alice = makeBrowser('alice'); browsers.push(alice);
const widA = alice.WonderID;

// 1. init signed out
let u = await widA.init({ appId: 'world', appName: 'Attribution', heartbeat: false });
t('init signed out -> null user', u === null && widA.user === null, u);

// auth listener
let authEvents = [];
widA.onAuth((user) => authEvents.push(user && user.handle));

// 2. register
u = await widA.register('alice@example.com', 'password-123', 'Alice');
t('register returns user', u && u.handle && u.email === 'alice@example.com', u);
t('auth event fired', authEvents.length === 1 && authEvents[0] === u.handle, authEvents);
t('isLoggedIn', widA.isLoggedIn() === true);

// 3. settings save + read back (server roundtrip)
await widA.saveSettings({ theme: 'dark', difficulty: 'hard' });
let s = await widA.settings();
t('settings roundtrip', s.theme === 'dark' && s.difficulty === 'hard', s);

// 4. second app, same browser: fresh init, settings scoped per app
const widA2 = (function () {
  const f = new Function('window', 'setTimeout', 'clearTimeout', 'setInterval', clientSrc + '\nreturn window.WonderID;');
  return f(alice, alice.setTimeout, alice.clearTimeout, () => 0);
})();
u = await widA2.init({ appId: 'loop', appName: 'Looper', heartbeat: false });
t('second app same session (token shared)', widA2.isLoggedIn() && widA2.user.handle === u.handle, u);
s = await widA2.settings();
t('per-app settings isolation (loop empty)', Object.keys(s).length === 0, s);
s = await widA2.settings('world');
t('second app can read shared world settings', s.theme === 'dark', s);

// 5. achievements
let a = await widA.achievement('first-win', 'First Win');
t('achievement first unlock', a && a.first === true, a);
a = await widA.achievement('first-win', 'First Win');
t('achievement dedupe local', a && a.first === false, a);
const list = await widA.achievements();
t('achievements list', list.length === 1 && list[0].id === 'first-win' && list[0].appId === 'world', list);

// 6. second browser: bob registers, alice friends bob
const bob = makeBrowser('bob'); browsers.push(bob);
const widB = bob.WonderID;
u = await widB.init({ appId: 'stickshot-orig', heartbeat: false });
u = await widB.register('bob@example.com', 'password-456', 'Bobby');
t('bob registered', u && u.handle, u);
const fr = await widA.friendRequest(u.handle);
t('alice->bob friend request', fr && fr.status === 'pending', fr);
const acc = await widB.friendRespond(widA.user.id, true);
t('bob accepts', acc && acc.status === 'accepted', acc);
const fl = await widA.friends();
t('alice friend list has bobby accepted', fl.some(f => f.status === 'accepted' && f.user.handle === u.handle), fl);

// 7. activity + presence
await widA.postActivity('Scored 9999 in Drive', { type: 'score' });
const acts = await widB.activity('friends');
t('bob sees alice activity', acts.some(i => i.text === 'Scored 9999 in Drive'), acts);
await widA.heartbeat('playing');
const pres = await widB.presence();
t('presence lists alice', pres.some(p => p.handle === widA.user.handle), pres);

// 8. cross-app search
const sr = await widB.search('ali');
t('user search returns no apps for "ali"', sr && sr.apps.length === 0, sr);
const srApp = await widB.search('sti');
t('search finds stickshot app for bob', srApp && srApp.apps.some(x => x.slug === 'stickshot-orig'), srApp);
t('search finds alice user for bob', sr && sr.users.some(x => x.handle === widA.user.handle), sr);
t('search finds own achievement only', sr && sr.achievements.length === 0, sr);
const srA = await widA.search('first');
t('alice search finds own achievement', srA && srA.achievements.some(x => x.title === 'First Win'), srA);

// 9. cross-app bus via storage fallback
let busMsg = null;
widB.bus.on('world:score', (d) => { busMsg = d; });
widA.bus.emit('world:score', { points: 42 });
for (let i = 0; i < 30; i++) await Promise.resolve();
t('bus message crossed apps', busMsg && busMsg.points === 42, busMsg);

// 10. offline mode: settings fall back to local mirror
makeBrowser.offline = true;
await widA.saveSettings({ theme: 'light' });
const sLocal = await widA.settings();
t('offline settings use local mirror', sLocal.theme === 'light', sLocal);
const aOff = await widA.achievement('offline-one', 'Offline One');
t('offline achievement degrades gracefully', aOff && aOff.offline === true, aOff);
const srOff = await widA.search('x');
t('offline search returns null', srOff === null, srOff);
makeBrowser.offline = false;

// 11. settings sync conflict resolution: server wins on next online read
const sSync = await widA.settings();
t('online read returns server copy (dark wins)', sSync.theme === 'dark', sSync);

// 12. export + delete account
const exp = await widA.exportData();
t('export contains settings and achievements', exp && exp.settings.world && exp.achievements['first-win'], exp);
const del = await widB.deleteAccount('password-456');
t('bob deleted', del === true, del);
t('bob logged out after delete', widB.isLoggedIn() === false && widB.user === null);
const meB = await widB.refreshMe();
t('deleted user refreshMe -> null', meB === null, meB);

// 13. bad login
let badErr = null;
try { await alice.WonderID.login('alice@example.com', 'wrong-password'); } catch (e) { badErr = e.message; }
t('bad login throws generic error', badErr === 'Invalid email or password', badErr);

const passCount = results.filter(x => x.pass === true).length;
const fails = results.filter(x => x.pass === false);
return { passCount, failCount: fails.length, fails, users: Object.keys(state.wonder.users).length };
