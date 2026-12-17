// WonderID server-module sandbox test harness. Reads the module, shims node:crypto,
// runs a full HTTP-like integration flow with fake req/res objects.
const fs = tools.file_system;
const src = (await fs.read_file({ path: '/home/user/repo/server/yaeger-api/wonderid.mjs' })).content;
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
let code = src
  .replace(/import \{ webcrypto as crypto, timingSafeEqual \} from "node:crypto";/, '')
  .replace('const PBKDF2_ITERATIONS = 210000;', 'const PBKDF2_ITERATIONS = 1000; // sandbox shim: full 210k only viable in Node')
  .replace(/export async function handleWonderId/, 'async function handleWonderId')
  .replace(/export \{ WONDER_APPS, WONDER_VERSION \};/, 'module.exports = { handleWonderId, WONDER_APPS, WONDER_VERSION };');
code = code
  .replace('const method = req.method || "GET";', 'const method = req.method || "GET"; __steps.push("enter:" + method + " " + path);')
  .replace('const payload = await verifyToken(token);', 'const payload = await verifyToken(token); __steps.push("post-verify");')
  .replace('if (path === "/api/wonder/me" && method === "PATCH") {', 'if (path === "/api/wonder/me" && method === "PATCH") { __steps.push("patch-route");')
  .replace('const body = await readBody(req, 16384);\n    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;\n    if (body.name !== undefined)',
           'const body = await readBody(req, 16384); __steps.push("patch-body");\n    if (!body) return json(res, 400, { error: "Invalid JSON body" }), true;\n    if (body.name !== undefined)')
  .replace('    saveState();\n    return json(res, 200, { ok: true, user: privateUser(me) }), true;',
           '    saveState(); __steps.push("patch-saved");\n    return json(res, 200, { ok: true, user: privateUser(me) }), true;');
code = 'const crypto = shimCrypto; const timingSafeEqual = shimEqual; const process = shimProcess;\n' + code;
const factory = new Function('shimCrypto', 'shimEqual', 'shimProcess', 'TextEncoder', 'TextDecoder', '__steps', '__stepFile', 'module', code + '\nreturn module.exports;');
const steps = [];
const modExports = factory(shimCrypto, shimEqual, shimProcess, TEnc, TDec, steps, (s) => fs.write_file({ path: '/home/user/repo/test/steps.json', content: JSON.stringify(s) }), {});
function fakeReq(method, url, headers = {}, body = null) {
  const data = body == null ? null : JSON.stringify(body);
  const listeners = { data: [], end: [], error: [] };
  const req = {
    method, url, headers,
    socket: { remoteAddress: '10.0.0.9' },
    on(ev, cb) { (listeners[ev] || (listeners[ev] = [])).push(cb); return req; },
  };
  req._go = async () => {
    // Deliver body events after many microtask hops (no macrotasks: the sandbox
    // replay engine tracks tool-call pauses between microtasks). By hop ~100 the
    // handler has long registered its readBody listeners.
    for (let i = 0; i < 200; i++) await Promise.resolve();
    if (data != null) for (const cb of listeners.data) cb(data);
    for (const cb of listeners.end) cb();
  };
  return req;
}
function fakeRes() {
  const res = {
    headers: {}, status: null, body: null, writableEnded: false,
    setHeader(k, v) { res.headers[k.toLowerCase()] = v; },
    writeHead(status, hdrs) { res.status = status; Object.assign(res.headers, (hdrs || {})); return res; },
    end(b) { res.writableEnded = true; res.body = b == null ? '' : String(b); },
  };
  return res;
}
const state = {};
const saveState = () => {};
async function call(method, path, token, body) {
  const req = fakeReq(method, path, token ? { authorization: 'Bearer ' + token } : {}, body);
  const res = fakeRes();
  const p = modExports.handleWonderId({ req, res, path, state, saveState });
  req._go();
  await p;
  let json = null;
  try { json = JSON.parse(res.body); } catch {}
  steps.push(method + ' ' + path + ' -> ' + res.status);
  await fs.write_file({ path: '/home/user/repo/test/steps.json', content: JSON.stringify(steps) });
  return { status: res.status, json, raw: res.body == null ? null : String(res.body).slice(0, 200) };
}
const results = [];
const t = (name, cond, extra) => { results.push({ name, pass: !!cond }); if (!cond) results.push({ name: name + ' <<DETAIL', extra: extra === undefined ? 'undefined' : JSON.stringify(extra).slice(0, 300) }); };

try {

let r = await call('POST', '/api/wonder/auth/register', null, { email: 'alice@example.com', password: 'correct-horse-1', name: 'Alice' });
t('register 201', r.status === 201 && r.json && r.json.token && r.json.user.handle, r);
const aliceTok = r.json && r.json.token; const alice = r.json && r.json.user;
r = await call('POST', '/api/wonder/auth/register', null, { email: 'alice@example.com', password: 'correct-horse-1' });
t('duplicate register 409', r.status === 409, r);
r = await call('POST', '/api/wonder/auth/register', null, { email: 'x@example.com', password: 'short' });
t('weak password 400', r.status === 400, r);
r = await call('POST', '/api/wonder/auth/login', null, { email: 'alice@example.com', password: 'wrong-password' });
t('login wrong pw 401 generic', r.status === 401 && r.json.error === 'Invalid email or password', r);
r = await call('POST', '/api/wonder/auth/login', null, { email: 'ALICE@example.com', password: 'correct-horse-1' });
t('login ok (case-insensitive email)', r.status === 200 && r.json.token, r);
t('no plaintext password in state', !JSON.stringify(state).includes('correct-horse-1'), 'state');
t('password hashed (pbkdf2)', JSON.stringify(state).includes('pbkdf2-sha256'), JSON.stringify(state.wonder && state.wonder.creds).slice(0, 200));
r = await call('GET', '/api/wonder/me', aliceTok);
t('me returns profile', r.status === 200 && r.json.user.handle === alice.handle && r.json.user.email === 'alice@example.com', r);
r = await call('GET', '/api/wonder/me', aliceTok.slice(0, -4) + 'AAAA');
t('tampered token 401', r.status === 401, r);
r = await call('PATCH', '/api/wonder/me', aliceTok, { name: 'Alice A', avatar: { emoji: '🦊', color: '#ff8800' }, handle: 'alice_a' });
t('patch profile', r.status === 200 && r.json.user.name === 'Alice A' && r.json.user.avatar.emoji === '🦊' && r.json.user.handle === 'alice_a', r);
r = await call('PATCH', '/api/wonder/me', aliceTok, { handle: 'BAD HANDLE!' });
t('bad handle 400', r.status === 400, r);
r = await call('PUT', '/api/wonder/settings/world', aliceTok, { settings: { difficulty: 'hard', volume: 0.4 } });
t('settings put', r.status === 200 && r.json.settings.difficulty === 'hard', r);
r = await call('GET', '/api/wonder/settings/world', aliceTok);
t('settings get roundtrip', r.status === 200 && r.json.settings.volume === 0.4, r);
r = await call('POST', '/api/wonder/achievements', aliceTok, { id: 'First Win', appId: 'stickshot-orig', title: 'First Win' });
t('achievement unlock', r.status === 201 && r.json.first === true, r);
r = await call('POST', '/api/wonder/achievements', aliceTok, { id: 'first-win', appId: 'stickshot-orig', title: 'First Win' });
t('achievement idempotent', r.status === 200 && r.json.first === false, r);
r = await call('POST', '/api/wonder/auth/register', null, { email: 'bob@example.com', password: 'bob-password-9', name: 'Bobby' });
const bobTok = r.json && r.json.token; const bob = r.json && r.json.user;
t('register bob', !!bobTok, r);
r = await call('POST', '/api/wonder/friends', aliceTok, { handle: bob.handle });
t('friend request pending', (r.status === 201 || r.status === 200) && r.json.status === 'pending', r);
r = await call('GET', '/api/wonder/friends', bobTok);
t('bob sees incoming request', r.json.friends.some(f => f.status === 'in' && f.user.handle === 'alice_a'), r);
r = await call('POST', '/api/wonder/friends/' + alice.id + '/accept', bobTok);
t('bob accepts', r.status === 200 && r.json.status === 'accepted', r);
r = await call('GET', '/api/wonder/friends', aliceTok);
t('alice sees accepted', r.json.friends.some(f => f.status === 'accepted' && f.user.handle === 'bobby'), r);
r = await call('POST', '/api/wonder/friends', aliceTok, { handle: 'nobody_here' });
t('friend unknown 404', r.status === 404, r);
r = await call('POST', '/api/wonder/friends', aliceTok, { handle: 'alice_a' });
t('self friend 400', r.status === 400, r);
r = await call('GET', '/api/wonder/activity?scope=me', aliceTok);
t('activity me has achievement', (r.json && r.json.items || []).some(i => i.type === 'achievement'), r);
r = await call('POST', '/api/wonder/activity', aliceTok, { type: 'score', appId: 'stickshot-orig', text: 'Scored 4200', public: true });
t('activity post', r.status === 201, r);
r = await call('GET', '/api/wonder/activity?scope=friends', bobTok);
t('bob sees alice public activity', (r.json && r.json.items || []).some(i => i.text === 'Scored 4200'), r);
r = await call('GET', '/api/wonder/users?q=ali', aliceTok);
t('users search excludes self', r.status === 200 && r.json.users.length === 0, r);
r = await call('GET', '/api/wonder/users?q=ali', bobTok);
t('users search from bob finds alice', (r.json && r.json.users || []).some(u => u.handle === 'alice_a'), r);
t('user search has no email leak', !JSON.stringify(r.json).includes('alice@example.com'), r);
r = await call('POST', '/api/wonder/presence', aliceTok, { status: 'playing', appId: 'world' });
r = await call('GET', '/api/wonder/presence', bobTok);
t('presence shows alice playing world', (r.json && r.json.online || []).some(o => o.handle === 'alice_a' && o.appId === 'world'), r);
r = await call('GET', '/api/wonder/search?q=sti', aliceTok);
t('search finds stickshot app', (r.json && r.json.apps || []).some(a => a.slug === 'stickshot-orig' && a.href === '/?app=stickshot-orig'), r);
r = await call('GET', '/api/wonder/search?q=first', aliceTok);
t('search finds own achievement', (r.json && r.json.achievements || []).some(a => a.title === 'First Win'), r);
r = await call('GET', '/api/wonder/apps', null);
t('apps registry 7 apps', r.status === 200 && r.json.apps.length === 7, r);
r = await call('GET', '/api/wonder/me/export', aliceTok);
t('export has settings+achievements', r.status === 200 && r.json.settings.world && r.json.achievements['first-win'], r);
for (const p of ['/api/wonder/me', '/api/wonder/settings/world', '/api/wonder/friends', '/api/wonder/achievements', '/api/wonder/me/export']) {
  r = await call('GET', p, null);
  t('unauth ' + p + ' 401', r.status === 401, r);
}
r = await call('GET', '/api/wonder/settings/world', bobTok);
t('no IDOR on settings', r.json.settings && Object.keys(r.json.settings).length === 0, r);
r = await call('POST', '/api/wonder/me/delete', bobTok, { password: 'wrong-wrong' });
t('delete wrong pw 401', r.status === 401, r);
r = await call('POST', '/api/wonder/me/delete', bobTok, { password: 'bob-password-9' });
t('delete account ok', r.status === 200 && r.json.deleted === true, r);
r = await call('GET', '/api/wonder/me', bobTok);
t('deleted account token rejected', r.status === 401, r);
r = await call('GET', '/api/wonder/friends', aliceTok);
t('friend edge cleaned after delete', !r.json.friends.some(f => f.user.handle === 'bobby'), r);
r = await call('POST', '/api/wonder/me/password', aliceTok, { currentPassword: 'nope' });
t('password change wrong current 401', r.status === 401, r);
r = await call('POST', '/api/wonder/me/password', aliceTok, { currentPassword: 'correct-horse-1', newPassword: 'new-password-77' });
t('password change ok', r.status === 200, r);
r = await call('POST', '/api/wonder/auth/login', null, { email: 'alice@example.com', password: 'new-password-77' });
t('login with new password', r.status === 200, r);
r = await call('GET', '/api/wonder/whatever', aliceTok);
t('unknown wonder route 404', r.status === 404, r);
const passCount = results.filter(x => x.pass === true).length;
const fails = results.filter(x => x.pass === false);
return { passCount, failCount: fails.length, fails };
} catch (e) {
  return { crashed: e.message, stack: String(e.stack).split('\n').slice(0, 4), results };
}
