/*
 * Draws the pictures for the shops: three covers and the link preview. The game's own figures, posed.
 *   E2E_CHANNEL=chrome npx tsx scripts/promo-cover.mjs     writes to portal/
 */
import { mkdirSync } from "node:fs";
import { player, server, sleep, until } from "../tests/e2e/lib.mjs";

const OUT = process.env.OUT ?? "portal", SHOTS = [
  { file: "cover-1920x1080.png", w: 1920, h: 1080, fov: 44, cam: [0.25, 0.55, 4.5], look: 1.6, title: "font-size:350px;left:0;right:0;top:6px" },
  { file: "cover-800x1200.png", tight: true, w: 800, h: 1200, fov: 60, cam: [0.1, 0.55, 4.9], look: 1.85, title: "font-size:262px;left:0;right:0;top:60px" },
  { file: "cover-800x800.png", w: 800, h: 800, fov: 50, cam: [0.1, 0.55, 4.9], look: 1.75, title: "font-size:255px;left:0;right:0;top:6px" },
  { file: "../client/public/cover.jpg", w: 1200, h: 630, fov: 44, cam: [0.25, 0.55, 4.5], look: 1.6, title: "font-size:215px;left:0;right:0;top:2px" },
];
/** Who stands where: skin, weapon, metres sideways, up and back, turn, what they are doing, and how many wins the crown shows. */
const CAST = [
  { skin: 2, weapon: 4, x: 0, y: 0, z: 0, yaw: Math.PI, wins: 14, flags: 1 },
  { skin: 5, weapon: 7, x: -1.45, y: 0, z: -1.1, yaw: Math.PI - 0.35, flags: 1 | 64, run: 1 }, { skin: 4, weapon: 8, x: 1.5, y: 0, z: -0.9, yaw: Math.PI + 0.3, flags: 1 | 64, run: 1 },
  { skin: 6, weapon: 0, x: -3.5, y: 1.55, z: -2.9, yaw: Math.PI, flags: 65536, roll: 0.7 }, { skin: 3, weapon: 0, x: 3.6, y: 1.5, z: -2.8, yaw: Math.PI, flags: 65536, roll: -0.9 },
];
mkdirSync(OUT, { recursive: true }); await server();
const p = await player("Cam", { preset: "high", w: 1920, h: 1080, args: ["--enable-gpu", "--use-angle=metal"], extra: { lens: false } });
try {
  await p.click(".practice"); await until(() => p.g((g) => g.me && g.state?.code), "room", 60000); await sleep(1500); console.log(await p.g((g) => { window.requestAnimationFrame = () => 0; return JSON.stringify(g.lobby.stage); })); await sleep(300);
  for (const s of SHOTS.filter((s) => !process.env.ONLY || s.file.includes(process.env.ONLY))) {
    await p.page.setViewportSize({ width: s.w, height: s.h }); await sleep(400);
    await p.g((g, { s, cast, at, turn }) => {
      const v = g.view, cam = v.camera, C = Math.cos(turn), S = Math.sin(turn), put = (x, z) => [at[0] + C * x + S * z, at[1] - S * x + C * z];
      document.querySelectorAll("#hud,#screens,#fx,.promo").forEach((e) => (e.className === "promo" ? e.remove() : (e.style.display = "none"))); g.lobby.clear(); v.clearPeople(); v.effects.reset(); v.setSky(0); v.machines?.reset?.();
      cast.forEach((c, i) => { const a = v.actor(200 + i, c.weapon), near = s.tight && c.roll ? 0.62 : 1, up = s.tight && c.roll ? 1.0 : 0, [x, z] = put(c.x * near, c.z), o = a.soldier; o.setSkin(c.skin); o.setCrown(!!c.wins, c.wins); o.root.visible = true;
        for (let k = 0; k < 47; k++) o.update({ id: 200 + i, flags: c.flags, x: x + (c.run ? Math.sin(c.yaw) * (47 - k) * 0.08 : 0), y: c.y + up, z: z + (c.run ? Math.cos(c.yaw) * (47 - k) * 0.08 : 0), yaw: c.yaw + turn, pitch: 0.05, eye: 1.64, weapon: c.weapon, size: 1 }, 1 / 60);
        if (c.roll) o.root.rotation.z += c.roll; });
      cam.aspect = s.w / s.h; const [cx, cz] = put(s.cam[0], s.cam[2]); cam.position.set(cx, s.cam[1], cz); cam.up.set(0, 1, 0); cam.lookAt(at[0], s.look, at[1]); cam.fov = s.fov; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
      const boom = (x, y, z, r) => { const [bx, bz] = put(x, z); v.effects.blast({ x: bx, y, z: bz }, r); }; for (const [x, y, z, r] of [[-4.5, 0.6, -9, 17], [-6.5, 1.5, -11, 14], [4.4, 0.6, -9, 17], [6.4, 1.8, -11, 14], [0, 0.4, -14, 20]]) boom(x, y, z, r);
      for (let i = 0; i < 7; i++) v.effects.update(1 / 60); for (const r of v.effects.rings) (r.mesh ?? r.m ?? r).visible = false; if (v.effects.light) v.effects.light.intensity = 0; for (let i = 0; i < 8; i++) v.render(0.0001, g.phys, null, 0, 0);
      const t = document.createElement("div"); t.className = "promo"; t.textContent = "WINKIT"; t.style.cssText = `position:fixed;z-index:99;text-align:center;font-family:"Barlow Condensed";font-weight:700;line-height:.95;letter-spacing:.01em;color:#ffd23c;transform:rotate(-2.5deg);-webkit-text-stroke:.09em #1b1410;paint-order:stroke fill;text-shadow:0 .05em 0 #1b1410;${s.title}`; document.body.append(t);
    }, { s, cast: CAST, at: [Number(process.env.X ?? -60), Number(process.env.Z ?? 50)], turn: Number(process.env.TURN ?? -0.9) });
    await sleep(200); await p.page.screenshot({ path: `${OUT}/${s.file}`, ...(s.file.endsWith("jpg") ? { type: "jpeg", quality: 86 } : {}) });
  }
  console.log("errors", p.errors.slice(0, 3));
} catch (e) { console.log(String(e.stack).slice(0, 600)); } finally { await p.close(); process.exit(0); }
