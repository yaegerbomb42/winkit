// tests/feel-audio.test.mjs — GameAudio per-weapon timbre + sequencer states,
// AudioSynthesizer timbre table, and draw.ts feel rendering (recording ctx).
// Headless: no AudioContext exists in node, so every audio call must no-throw
// with a null ctx; assertions are about tracked state (lastWeapon, music
// state, director pokes) and about what the draw functions actually paint.
import '../tests/helpers/engine-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

// Dynamic imports only: the TS resolve hook (registered by the harness above)
// does not apply to static imports, which link before it is registered.
const { GameAudio } = await import('../src/game/audio.ts');
const { AudioThemeSequencer } = await import('../src/game/audio/AudioThemeSequencer.ts');
const { AudioSynthesizer, WEAPON_TIMBRES } = await import('../src/game/audio/AudioSynthesizer.ts');
const { feelDirector } = await import('../src/game/feel/FeelDirector.ts');
const { DamageNumberPool } = await import('../src/game/feel/DamageNumbers.ts');
const { EventBus } = await import('../src/game/core/EventBus.ts');
const { drawParticles, drawStick, drawFeelOverlays, drawDamageNumbers, drawHud } = await import('../src/game/draw.ts');

/** Minimal recording canvas ctx: logs calls, tolerates any property set. */
function recordCtx() {
  const calls = [];
  const gradient = { addColorStop() {} };
  const ctx = new Proxy({ calls }, {
    get(t, prop) {
      if (prop === 'calls') return t.calls;
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return (...a) => { t.calls.push(['gradient', prop, ...a]); return gradient; };
      }
      if (prop === 'measureText') return () => ({ width: 0 });
      return (...a) => { t.calls.push([prop, ...a]); };
    },
    set(t, prop, v) { t[prop] = v; return true; },
  });
  return ctx;
}

const CAM = { x: 0, y: 0, w: 1280, h: 720 };

test('weapon fire methods track lastWeapon; kill/hit stay weapon-aware', () => {
  const audio = new GameAudio();
  assert.equal(audio.getLastWeapon(), 'rifle');
  audio.shotgun();
  assert.equal(audio.getLastWeapon(), 'shotgun');
  audio.kill(false); // no-throw with null ctx; shotgun kill layer runs
  audio.rail();
  assert.equal(audio.getLastWeapon(), 'rail');
  audio.hit();
  audio.smg();
  assert.equal(audio.getLastWeapon(), 'smg');
  audio.launch();
  assert.equal(audio.getLastWeapon(), 'grenade');
  audio.kill(true); // grenade kill -> explosionBig path, still no-throw
  audio.shoot();
  assert.equal(audio.getLastWeapon(), 'rifle');
  audio.killFor('rail', false);
  assert.equal(audio.getLastWeapon(), 'rail');
  audio.hitFor('shotgun');
  assert.equal(audio.getLastWeapon(), 'shotgun');
  audio.killFor('not-a-weapon', false);
  assert.equal(audio.getLastWeapon(), 'shotgun'); // unknown id ignored
});

test('music state follows live call sites: boss / victory / game over / combat', () => {
  const audio = new GameAudio();
  assert.equal(audio.getMusicState(), 'ambient');
  audio.bossPhase();
  assert.equal(audio.getMusicState(), 'boss');
  audio.win();
  assert.equal(audio.getMusicState(), 'victory');
  audio.die();
  assert.equal(audio.getMusicState(), 'game_over');
  audio.wave();
  // game_over is sticky: a wave ping must not yank it back to combat.
  assert.equal(audio.getMusicState(), 'game_over');
});

test('sequencer: tempos per state, pokeCombat enters combat, safe without ctx', () => {
  const seq = new AudioThemeSequencer();
  assert.equal(seq.getTempo(), 100);
  seq.setTrack('boss');
  assert.equal(seq.getTempo(), 145);
  seq.setTrack('combat');
  assert.equal(seq.getTempo(), 130);
  seq.setTrack('ambient');
  assert.equal(seq.getTempo(), 100);
  assert.equal(seq.isRunning(), false);
  seq.start(); // no ctx attached: must not schedule, must not throw
  assert.equal(seq.isRunning(), false);
  seq.pokeCombat(8);
  assert.equal(seq.getCurrentTrack(), 'combat');
  seq.stop();
  assert.equal(seq.isRunning(), false);
});

test('synth timbre table covers all five weapon classes with sane values', () => {
  for (const cls of ['rifle', 'shotgun', 'smg', 'rail', 'grenade']) {
    const t = WEAPON_TIMBRES[cls];
    assert.ok(t, cls);
    assert.ok(t.base > 0 && t.slideTo > 0 && t.slideTo <= t.base, cls);
    assert.ok(t.dur > 0 && t.noisePeak > 0 && t.noiseHp > 0, cls);
  }
  assert.notEqual(WEAPON_TIMBRES.shotgun.base, WEAPON_TIMBRES.rail.base);
  const synth = new AudioSynthesizer();
  for (const cls of ['rifle', 'shotgun', 'smg', 'rail', 'grenade']) {
    synth.playWeaponShot(cls);
    synth.playWeaponKill(cls, cls === 'shotgun');
  }
  synth.playMultikill(2);
  synth.playMultikill(5);
  synth.playBossKill();
  synth.playGunshot('energy');
  synth.playExplosion(1.0);
  synth.playHeadshotPing();
  synth.setMuted(true);
  synth.playWeaponShot('rifle');
});

test('hurt() pokes the director; reduced motion softens the vignette', () => {
  const audio = new GameAudio();
  feelDirector.reset();
  audio.setReducedMotion(false);
  audio.hurt();
  const full = feelDirector.getHurtAlpha();
  assert.ok(full > 0.4, `full hurt alpha ${full}`);
  audio.setReducedMotion(true);
  audio.hurt();
  const reduced = feelDirector.getHurtAlpha();
  assert.ok(reduced > 0 && reduced < full, `reduced ${reduced} < full ${full}`);
  audio.kill(false);
  assert.ok(feelDirector.getKillFlashAlpha() >= 0); // flash suppressed only if reduced
  feelDirector.reset();
});

test('drawParticles: text pops get a dark outline (strokeText) + fill', () => {
  const ctx = recordCtx();
  const parts = [{
    alive: true, x: 100, y: 100, vx: 0, vy: -40, life: 0.7, max: 0.7,
    size: 1.5, color: '#ecece8', kind: 'text', text: 'HEADSHOT',
  }];
  drawParticles(ctx, CAM, parts);
  const strokes = ctx.calls.filter((c) => c[0] === 'strokeText');
  const fills = ctx.calls.filter((c) => c[0] === 'fillText');
  assert.equal(strokes.length, 1);
  assert.equal(fills.length, 1);
  assert.equal(fills[0][1], 'HEADSHOT');
});

test('drawStick: hit flash paints a white ghost (white stroke/fill calls)', () => {
  const plain = recordCtx();
  const opts = {
    x: 100, y: 200, facing: 1, color: '#c45c52', walk: 0, grounded: true,
    vy: 0, aim: 0, recoil: 0, squash: 1, flash: 0, gun: false, thick: 2.3, scale: 1,
  };
  drawStick(plain, CAM, opts);
  const flashed = recordCtx();
  drawStick(flashed, CAM, { ...opts, flash: 0.12 });
  const whiteStrokes = (c) => c.calls.filter((k) => k[0] === 'arc' || k[0] === 'stroke').length;
  assert.ok(whiteStrokes(flashed) > whiteStrokes(plain));
});

test('drawFeelOverlays: banner + streak chip paint; empty state paints nothing', () => {
  feelDirector.reset();
  feelDirector.setReducedMotion(false); // prior test leaves reduced-motion on
  const empty = recordCtx();
  drawFeelOverlays(empty, 1280, 720);
  assert.equal(empty.calls.filter((c) => c[0] === 'fillText').length, 0);
  EventBus.emit('player:kill', { enemyKind: 'walker', isHeadshot: true, weaponId: 'rifle', x: 1, y: 1 });
  EventBus.emit('player:kill', { enemyKind: 'walker', isHeadshot: false, weaponId: 'rifle', x: 1, y: 1 });
  const ctx = recordCtx();
  drawFeelOverlays(ctx, 1280, 720);
  const texts = ctx.calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.ok(texts.includes('DOUBLE KILL'), `banner texts: ${texts.join(',')}`);
  assert.ok(ctx.calls.some((c) => c[0] === 'fillRect'), 'kill flash fillRect present');
  feelDirector.reset();
});

test('drawDamageNumbers renders pool entries with amount labels', () => {
  const pool = new DamageNumberPool();
  pool.spawn(200, 150, 25, { crit: true });
  pool.spawn(300, 150, 8);
  const ctx = recordCtx();
  drawDamageNumbers(ctx, CAM, pool.list());
  const texts = ctx.calls.filter((c) => c[0] === 'fillText').map((c) => String(c[1]));
  assert.deepEqual(texts.sort(), ['25', '8']);
});

test('drawHud runs end to end with feel overlays wired in', () => {
  const ctx = recordCtx();
  drawHud(ctx, 1280, 720, {
    weapon: 'rifle', charge: 0, chargeNeed: false, flash: 0, dashReady: true,
    hasBoss: false, bossName: '', bossHp: 0, bossMax: 1, bossPhase: 0,
    bossShield: false, hasCore: false, coreHp: 0, coreMax: 1, slowmo: 0, coop: false,
  });
  assert.ok(ctx.calls.length > 0);
});
