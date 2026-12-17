import * as THREE from 'three';
import { stepAvatar, type Avatar } from './sync';

const app = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x87b4e0);
app.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x9ec4ea, 40, 220);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 400);
scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x3d5a32, 1.1));
const sun = new THREE.DirectionalLight(0xfff2d0, 1.3);
sun.position.set(40, 80, 20);
scene.add(sun);

const geo = new THREE.PlaneGeometry(400, 400, 80, 80);
geo.rotateX(-Math.PI / 2);
const pos = geo.attributes.position;
for (let i = 0; i < pos.count; i++) {
  const x = pos.getX(i), z = pos.getZ(i);
  const h = Math.sin(x * 0.05) * 2.2 + Math.cos(z * 0.04) * 1.8 + Math.sin((x + z) * 0.02) * 3;
  pos.setY(i, h);
}
geo.computeVertexNormals();
scene.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x3f7d3a, roughness: 1 })));

function heightAt(x: number, z: number) {
  return Math.sin(x * 0.05) * 2.2 + Math.cos(z * 0.04) * 1.8 + Math.sin((x + z) * 0.02) * 3;
}

function makeBody(color: number) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.7, 4, 8), mat);
  torso.position.y = 1.05;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), mat);
  head.position.y = 1.75;
  g.add(torso, head);
  scene.add(g);
  return g;
}

const me = makeBody(0xffb02e);
let x = 0, z = 8, yaw = 0;
const keys: Record<string, boolean> = {};
addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'Digit1') emote = 'wave';
  if (e.code === 'Digit2') emote = 'sit';
  if (e.code === 'Digit3') emote = 'jump';
  if (e.code === 'Digit4') emote = '';
});
addEventListener('keyup', (e) => { keys[e.code] = false; });

const joy = { x: 0, y: 0 };
const stick = document.getElementById('stick')!;
stick.addEventListener('pointerdown', (e) => { stick.setPointerCapture(e.pointerId); });
stick.addEventListener('pointermove', (e) => {
  if (!stick.hasPointerCapture(e.pointerId)) return;
  const r = stick.getBoundingClientRect();
  joy.x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
  joy.y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
});
const release = () => { joy.x = 0; joy.y = 0; };
stick.addEventListener('pointerup', release);
stick.addEventListener('pointercancel', release);

let emote = '';
const remotes = new Map<string, { mesh: THREE.Group; cur: Avatar; sample: Avatar; label: THREE.Sprite }>();
const logEl = document.getElementById('log')!;
const statusEl = document.getElementById('status')!;
function log(line: string) {
  const d = document.createElement('div');
  d.textContent = line;
  logEl.appendChild(d);
  while (logEl.childElementCount > 8) logEl.firstChild?.remove();
}

declare const WonderMP: any;
let mp: any = null;
let selfId = 'local';
const name = (localStorage.getItem('wondermp_name') || 'Explorer').slice(0, 16);

function labelSprite(text: string) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(0, 8, 256, 48);
  g.fillStyle = '#fff'; g.font = '28px sans-serif'; g.textAlign = 'center';
  g.fillText(text.slice(0, 16), 128, 42);
  const tex = new THREE.CanvasTexture(c);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  s.scale.set(2.4, 0.6, 1);
  s.position.y = 2.3;
  return s;
}

function upsert(sample: Avatar) {
  let r = remotes.get(sample.id);
  if (!r) {
    const mesh = makeBody(0x4db2ff);
    const label = labelSprite(sample.name);
    mesh.add(label);
    r = { mesh, cur: { ...sample }, sample, label };
    remotes.set(sample.id, r);
  } else r.sample = sample;
}

async function connect(create = false) {
  if (typeof WonderMP === 'undefined') { statusEl.textContent = 'Solo'; return; }
  mp = await WonderMP.join({
    game: 'world', name, maxPlayers: 16, create,
    onMsg: (m: { event: string; data: any; from: string; fromName?: string }) => {
      if (!m || m.from === selfId) return;
      if (m.event === 'pose' && m.data) {
        upsert({ id: m.from, name: m.fromName || 'Guest', x: m.data.x, z: m.data.z, yaw: m.data.yaw, emote: m.data.emote || '' });
      } else if (m.event === 'chat' && m.data?.text) {
        log((m.fromName || 'Guest') + ': ' + String(m.data.text).slice(0, 140));
      }
    },
    onRoom: (room: { players?: { id: string }[] }) => {
      const live = new Set((room.players || []).map(p => p.id));
      for (const id of [...remotes.keys()]) if (!live.has(id)) {
        scene.remove(remotes.get(id)!.mesh);
        remotes.delete(id);
      }
    },
  });
  selfId = mp.playerId || 'local';
  statusEl.textContent = mp.online ? `Room ${mp.code}` : 'Solo (offline)';
  if (mp.online && WonderMP.mountPill) WonderMP.mountPill(mp, { label: 'World' });
  const codeEl = document.getElementById('code') as HTMLInputElement;
  if (mp.code) codeEl.value = mp.code;
}

document.getElementById('go')!.addEventListener('click', () => connect(false));
document.getElementById('host')!.addEventListener('click', () => connect(true));
const chat = document.getElementById('chat') as HTMLInputElement;
chat.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const text = chat.value.trim();
  chat.value = '';
  if (!text) return;
  log(name + ': ' + text);
  mp?.send?.('chat', { text });
});
document.querySelectorAll('[data-emote]').forEach(b => b.addEventListener('click', () => { emote = (b as HTMLElement).dataset.emote || ''; }));

let lastSend = 0;
let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  let ix = (keys['KeyA'] || keys['ArrowLeft'] ? -1 : 0) + (keys['KeyD'] || keys['ArrowRight'] ? 1 : 0) + joy.x;
  let iz = (keys['KeyW'] || keys['ArrowUp'] ? -1 : 0) + (keys['KeyS'] || keys['ArrowDown'] ? 1 : 0) + joy.y;
  const mag = Math.hypot(ix, iz);
  if (mag > 1) { ix /= mag; iz /= mag; }
  const speed = 7.5 * (emote === 'sit' ? 0 : 1);
  const camYaw = 0.6;
  const wx = ix * Math.cos(camYaw) - iz * Math.sin(camYaw);
  const wz = ix * Math.sin(camYaw) + iz * Math.cos(camYaw);
  x = Math.max(-180, Math.min(180, x + wx * speed * dt));
  z = Math.max(-180, Math.min(180, z + wz * speed * dt));
  if (mag > 0.1) yaw = Math.atan2(wx, wz);
  const y = heightAt(x, z);
  const hop = emote === 'jump' ? Math.abs(Math.sin(now * 0.01)) * 0.6 : 0;
  me.position.set(x, y + hop, z);
  me.rotation.y = yaw;
  me.scale.y = emote === 'sit' ? 0.65 : 1;
  camera.position.set(x + 8, y + 6, z + 10);
  camera.lookAt(x, y + 1.2, z);
  for (const r of remotes.values()) {
    r.cur = stepAvatar(r.cur, r.sample, dt);
    const hy = heightAt(r.cur.x, r.cur.z);
    r.mesh.position.set(r.cur.x, hy + (r.cur.emote === 'jump' ? 0.4 : 0), r.cur.z);
    r.mesh.rotation.y = r.cur.yaw;
    r.mesh.scale.y = r.cur.emote === 'sit' ? 0.65 : 1;
  }
  if (mp?.online && now - lastSend > 80) {
    lastSend = now;
    mp.send('pose', { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, yaw: Math.round(yaw * 100) / 100, emote });
  }
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
if (new URLSearchParams(location.search).get('room')) {
  connect(false).catch(() => { statusEl.textContent = 'Solo (offline)'; });
}
else statusEl.textContent = 'Solo — tap Play to share a room';
