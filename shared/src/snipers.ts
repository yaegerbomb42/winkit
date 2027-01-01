import type { WeaponDef } from "./constants";

/*
 * Ten one-off snipers, each a mash of a sniper and another gun. They follow the later weapons in WEAPONS.
 * Two of them drop a person with one round to the chest, like the bolt-action; the rest pay for their trick
 * with a second shot, a slower follow-up, or a shorter reach. Their bullets fall on the way; see ballistics.ts.
 */
export const SNIPER_WEAPONS: readonly WeaponDef[] = [
  {
    id: "skyglass", name: "Observatory Glass", verb: "picked out", summary: "A marksman action under glass meant for stars. The zoom is absurd, and so is the wait to settle it.",
    magazine: 4, interval: 1.32, reload: 2.7, reloadEmpty: 3.2, adsTime: 0.42, sprintOut: 0.26, zoom: 0.07,
    range: 700, falloffStart: 480, falloffEnd: 700, falloffMin: 0.92, damage: { head: 250, chest: 120, stomach: 90, arms: 70, legs: 60 },
    recoil: [[0.038, 0.005], [0.038, -0.005]], recoilHip: 1.35, recoilCrouch: 0.72, recoilRecover: 6,
    hipSpreadFirst: 0.062, hipSpreadStep: 0, hipSpreadMax: 0.062, moveSpread: 0.036, airSpread: 0.055, adsSpread: 0, sway: 0.0024,
    speed: 0.9, spin: 0, flight: null, bullet: { speed: 430, gravity: 12 }, sound: 250,
  },
  {
    id: "sixfoot", name: "Six-Foot Rifle", verb: "reached out and dropped", summary: "A light-machine receiver with a barrel six feet long. One hit ends it, and nothing falls less on the way. Turning a corner with it does not.",
    magazine: 3, interval: 1.46, reload: 3.1, reloadEmpty: 3.6, adsTime: 0.38, sprintOut: 0.28, zoom: 0.2,
    range: 820, falloffStart: 560, falloffEnd: 820, falloffMin: 0.94, damage: { head: 260, chest: 140, stomach: 100, arms: 78, legs: 66 },
    recoil: [[0.046, 0.006], [0.046, -0.006]], recoilHip: 1.4, recoilCrouch: 0.7, recoilRecover: 5.5,
    hipSpreadFirst: 0.07, hipSpreadStep: 0, hipSpreadMax: 0.07, moveSpread: 0.04, airSpread: 0.06, adsSpread: 0, sway: 0.002,
    speed: 0.8, spin: 0, flight: null, bullet: { speed: 540, gravity: 12 }, sound: 280,
  },
  {
    id: "desert", name: "Desert Scope", verb: "scoped", summary: "A desert-eagle pistol with a barrel screwed on and a scope over the slide. Two to the body, one to the head, and it still fits a long coat.",
    magazine: 7, interval: 0.48, reload: 1.9, reloadEmpty: 2.2, adsTime: 0.2, sprintOut: 0.1, zoom: 0.32,
    range: 280, falloffStart: 70, falloffEnd: 160, falloffMin: 0.7, damage: { head: 112, chest: 58, stomach: 52, arms: 40, legs: 36 },
    recoil: [[0.03, 0.004], [0.032, -0.005]], recoilHip: 1.25, recoilCrouch: 0.8, recoilRecover: 8,
    hipSpreadFirst: 0.018, hipSpreadStep: 0.006, hipSpreadMax: 0.04, moveSpread: 0.016, airSpread: 0.034, adsSpread: 0.0005, sway: 0.0015,
    speed: 1.04, spin: 0, flight: null, bullet: { speed: 240, gravity: 12 }, sound: 200,
  },
  {
    id: "slug", name: "Slug Lance", verb: "slugged", summary: "A pump gun bored for one heavy slug and given a hunting scope. Deadly down a street, heavy enough to fall early, useless as a spray.",
    magazine: 4, interval: 0.52, reload: 2.5, reloadEmpty: 2.9, adsTime: 0.22, sprintOut: 0.14, zoom: 0.26,
    range: 220, falloffStart: 55, falloffEnd: 130, falloffMin: 0.62, damage: { head: 130, chest: 72, stomach: 66, arms: 50, legs: 44 },
    recoil: [[0.036, 0.005], [0.038, -0.006]], recoilHip: 1.2, recoilCrouch: 0.78, recoilRecover: 7,
    hipSpreadFirst: 0.03, hipSpreadStep: 0, hipSpreadMax: 0.03, moveSpread: 0.02, airSpread: 0.04, adsSpread: 0.0003, sway: 0.0016,
    speed: 0.96, spin: 0, flight: null, bullet: { speed: 190, gravity: 12 }, sound: 210, oneByOne: 0.5,
  },
  {
    id: "whisper", name: "Whisper Needle", verb: "hushed", summary: "A silenced carbine stretched into a sniper. Heard a short way off, and it never marks the map. The round tires sooner than a bolt gun.",
    magazine: 6, interval: 0.55, reload: 2.2, reloadEmpty: 2.6, adsTime: 0.21, sprintOut: 0.12, zoom: 0.28,
    range: 340, falloffStart: 90, falloffEnd: 200, falloffMin: 0.68, damage: { head: 108, chest: 54, stomach: 50, arms: 38, legs: 34 },
    recoil: [[0.016, 0.002], [0.017, -0.0024]], recoilHip: 1.15, recoilCrouch: 0.8, recoilRecover: 9,
    hipSpreadFirst: 0.022, hipSpreadStep: 0.004, hipSpreadMax: 0.036, moveSpread: 0.014, airSpread: 0.03, adsSpread: 0.0004, sway: 0.0013,
    speed: 1, spin: 0, flight: null, bullet: { speed: 220, gravity: 12 }, sound: 38,
  },
  {
    id: "saddle", name: "Saddle Glass", verb: "dropped from the saddle", summary: "A lever-action with a long octagon barrel and a glass on top. Thumb rounds in whenever there is a breath.",
    magazine: 8, interval: 0.54, reload: 3.3, reloadEmpty: 3.7, adsTime: 0.2, sprintOut: 0.12, zoom: 0.3,
    range: 380, falloffStart: 80, falloffEnd: 190, falloffMin: 0.7, damage: { head: 118, chest: 64, stomach: 58, arms: 44, legs: 40 },
    recoil: [[0.024, 0.003], [0.025, -0.004]], recoilHip: 1.15, recoilCrouch: 0.78, recoilRecover: 8,
    hipSpreadFirst: 0.02, hipSpreadStep: 0.003, hipSpreadMax: 0.034, moveSpread: 0.014, airSpread: 0.032, adsSpread: 0.0004, sway: 0.0014,
    speed: 0.98, spin: 0, flight: null, bullet: { speed: 280, gravity: 12 }, sound: 210, oneByOne: 0.5,
  },
  {
    id: "coil", name: "Coil Eye", verb: "bored through", summary: "A charge rifle with a sniper's glass. Hold, then it goes exactly where you look, and never drops. Two to the body, and the coils take their time.",
    magazine: 4, interval: 0.32, reload: 2.5, reloadEmpty: 2.9, adsTime: 0.26, sprintOut: 0.18, zoom: 0.22,
    range: 640, falloffStart: 420, falloffEnd: 640, falloffMin: 0.9, damage: { head: 160, chest: 88, stomach: 80, arms: 60, legs: 52 },
    recoil: [[0.028, 0.004], [0.028, -0.004]], recoilHip: 1.3, recoilCrouch: 0.78, recoilRecover: 7,
    hipSpreadFirst: 0.04, hipSpreadStep: 0, hipSpreadMax: 0.04, moveSpread: 0.026, airSpread: 0.048, adsSpread: 0, sway: 0.0016,
    speed: 0.92, spin: 0.26, flight: null, sound: 245, charges: true, breach: 2,
  },
  {
    id: "stitch", name: "Stitch Scope", verb: "stitched from afar", summary: "A burst rifle under a short sniper glass. Three rounds leave together; the wait after them is the price of the group.",
    magazine: 15, interval: 0.07, reload: 2.1, reloadEmpty: 2.5, adsTime: 0.22, sprintOut: 0.14, zoom: 0.34,
    range: 420, falloffStart: 90, falloffEnd: 210, falloffMin: 0.72, damage: { head: 48, chest: 30, stomach: 28, arms: 22, legs: 20 },
    recoil: [[0.008, 0.001], [0.009, -0.0014], [0.01, 0.0018]], recoilHip: 1.35, recoilCrouch: 0.78, recoilRecover: 9,
    hipSpreadFirst: 0.02, hipSpreadStep: 0.006, hipSpreadMax: 0.04, moveSpread: 0.016, airSpread: 0.036, adsSpread: 0.0006, sway: 0.0014,
    speed: 0.97, spin: 0, flight: null, bullet: { speed: 320, gravity: 12 }, sound: 200, salvo: { count: 3, wait: 0.42, aimed: false },
  },
  {
    id: "quarrel", name: "Quarrel Glass", verb: "pinned from afar", summary: "A crossbow with a hunting glass. The bolt drops, then goes off where it sticks. Quiet, slow, and one shot at a time.",
    magazine: 1, interval: 0.52, reload: 1.6, reloadEmpty: 1.6, adsTime: 0.22, sprintOut: 0.14, zoom: 0.3,
    range: 280, falloffStart: 279, falloffEnd: 280, falloffMin: 1, damage: { head: 96, chest: 58, stomach: 52, arms: 40, legs: 36 },
    recoil: [[0.014, 0.002], [0.014, -0.002]], recoilHip: 1.1, recoilCrouch: 0.8, recoilRecover: 10,
    hipSpreadFirst: 0.014, hipSpreadStep: 0, hipSpreadMax: 0.014, moveSpread: 0.012, airSpread: 0.024, adsSpread: 0, sway: 0.0013,
    speed: 0.99, spin: 0, flight: { speed: 118, gravity: 8.4, radius: 0.06 }, sound: 24, blast: { radius: 2.2, damage: 36 },
  },
  {
    id: "needle", name: "Needle Drum", verb: "needled", summary: "A machine-pistol action stretched onto a scoped carbine. Fast follow-up shots, lighter hits, and a drum that runs dry in a hurry.",
    magazine: 18, interval: 0.22, reload: 2.3, reloadEmpty: 2.7, adsTime: 0.18, sprintOut: 0.08, zoom: 0.34,
    range: 260, falloffStart: 40, falloffEnd: 110, falloffMin: 0.58, damage: { head: 64, chest: 34, stomach: 31, arms: 24, legs: 21 },
    recoil: [[0.011, 0.002], [0.012, -0.0024], [0.011, 0.0028], [0.01, -0.002]], recoilHip: 1.2, recoilCrouch: 0.82, recoilRecover: 10,
    hipSpreadFirst: 0.016, hipSpreadStep: 0.003, hipSpreadMax: 0.032, moveSpread: 0.012, airSpread: 0.028, adsSpread: 0.001, sway: 0.0013,
    speed: 1.02, spin: 0, flight: null, bullet: { speed: 260, gravity: 12 }, sound: 150,
  },
];
