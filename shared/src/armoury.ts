import type { WeaponDef } from "./constants";

/*
 * The second dozen: weapons with a job none of the first twelve have. They follow the others in WEAPONS, in this order.
 * Each pays for its one strength somewhere the others do not; tests/unit/balance.test.ts holds them to it.
 */
export const LATER_WEAPONS: readonly WeaponDef[] = [
  {
    id: "lmg", name: "Light Machine Gun", verb: "mowed down", summary: "Seventy-five rounds on a belt, and steadier the longer it runs. Slow to raise, slow to feed, slow to carry.",
    magazine: 75, interval: 0.1, reload: 4.4, reloadEmpty: 5, adsTime: 0.33, sprintOut: 0.24, zoom: 0.74,
    range: 380, falloffStart: 60, falloffEnd: 150, falloffMin: 0.76, damage: { head: 49, chest: 24, stomach: 23, arms: 20, legs: 18 },
    recoil: [[0.014, 0.002], [0.013, -0.003], [0.011, 0.003], [0.009, -0.002], [0.007, 0.0024], [0.0052, -0.0022], [0.004, 0.0018], [0.0034, -0.0016], [0.003, 0.0014], [0.003, -0.0014], [0.003, 0.0012], [0.003, -0.0012]],
    recoilHip: 1.5, recoilCrouch: 0.55, recoilRecover: 7,
    hipSpreadFirst: 0.026, hipSpreadStep: 0.0006, hipSpreadMax: 0.04, moveSpread: 0.022, airSpread: 0.05, adsSpread: 0.002, sway: 0.0017,
    speed: 0.88, spin: 0, flight: null, sound: 220,
  },
  {
    id: "burst", name: "Burst Rifle", verb: "stitched", summary: "Three rounds to a pull, almost on top of each other. Place the burst well: the wait for the next one is long.",
    magazine: 27, interval: 0.066, reload: 1.9, reloadEmpty: 2.3, adsTime: 0.2, sprintOut: 0.12, zoom: 0.66,
    range: 320, falloffStart: 52, falloffEnd: 125, falloffMin: 0.7, damage: { head: 46, chest: 27, stomach: 25, arms: 20, legs: 18 },
    recoil: [[0.0052, 0.0006], [0.0058, -0.001], [0.0064, 0.0014], [0.0052, -0.0008], [0.0058, 0.0012], [0.0064, -0.0014]], recoilHip: 1.4, recoilCrouch: 0.8, recoilRecover: 11,
    hipSpreadFirst: 0.012, hipSpreadStep: 0.004, hipSpreadMax: 0.03, moveSpread: 0.014, airSpread: 0.034, adsSpread: 0.0009, sway: 0.0013,
    speed: 0.99, spin: 0, flight: null, sound: 185, salvo: { count: 3, wait: 0.34, aimed: false },
  },
  {
    id: "double", name: "Double Barrel", verb: "gave both barrels to", summary: "Two shells, as fast as you can pull twice. Then you had better be out of sight.",
    magazine: 2, interval: 0.22, reload: 1.5, reloadEmpty: 1.75, adsTime: 0.13, sprintOut: 0.06, zoom: 0.9,
    range: 40, falloffStart: 5.5, falloffEnd: 15, falloffMin: 0.15, damage: { head: 13, chest: 10, stomach: 10, arms: 8, legs: 7 },
    recoil: [[0.042, 0.008], [0.046, -0.009]], recoilHip: 1.1, recoilCrouch: 0.85, recoilRecover: 7,
    hipSpreadFirst: 0.006, hipSpreadStep: 0, hipSpreadMax: 0.006, moveSpread: 0.006, airSpread: 0.016, adsSpread: 0, sway: 0.0012,
    speed: 1.08, spin: 0, flight: null, sound: 190, pellets: { count: 12, cone: 0.075 },
  },
  {
    id: "crossbow", name: "Crossbow", verb: "skewered", summary: "One quiet bolt that goes off where it sticks. To the head it kills, to the body it nearly does, and then you crank.",
    magazine: 1, interval: 0.5, reload: 1.75, reloadEmpty: 1.75, adsTime: 0.19, sprintOut: 0.12, zoom: 0.6,
    range: 260, falloffStart: 259, falloffEnd: 260, falloffMin: 1, damage: { head: 90, chest: 52, stomach: 48, arms: 36, legs: 32 },
    recoil: [[0.012, 0.002], [0.012, -0.002]], recoilHip: 1.1, recoilCrouch: 0.8, recoilRecover: 10,
    hipSpreadFirst: 0.012, hipSpreadStep: 0, hipSpreadMax: 0.012, moveSpread: 0.01, airSpread: 0.02, adsSpread: 0, sway: 0.0012,
    speed: 1.02, spin: 0, flight: { speed: 105, gravity: 9, radius: 0.06 }, sound: 26, blast: { radius: 2.6, damage: 42 },
  },
  {
    id: "carbine", name: "Silenced Carbine", verb: "silenced", summary: "Heard at a stone's throw and no further, and it never marks you on a map. Slow rounds: they tire early.",
    magazine: 25, interval: 60 / 720, reload: 1.6, reloadEmpty: 2, adsTime: 0.155, sprintOut: 0.09, zoom: 0.76,
    range: 200, falloffStart: 27, falloffEnd: 62, falloffMin: 0.55, damage: { head: 40, chest: 19, stomach: 18, arms: 15, legs: 14 },
    recoil: [[0.0056, 0.0004], [0.006, -0.0008], [0.006, 0.001], [0.0054, 0.0016], [0.0048, -0.0018], [0.0042, 0.002], [0.004, -0.002], [0.004, 0.0018]], recoilHip: 1.15, recoilCrouch: 0.8, recoilRecover: 10,
    hipSpreadFirst: 0.006, hipSpreadStep: 0.0024, hipSpreadMax: 0.022, moveSpread: 0.008, airSpread: 0.024, adsSpread: 0.0016, sway: 0.0012,
    speed: 1.04, spin: 0, flight: null, sound: 34,
  },
  {
    id: "lever", name: "Lever-Action", verb: "put down", summary: "Two to the body, straight from the hip if need be. Work the lever, and thumb rounds in whenever there is a moment.",
    magazine: 8, interval: 0.46, reload: 3.3, reloadEmpty: 3.7, adsTime: 0.15, sprintOut: 0.09, zoom: 0.72,
    range: 260, falloffStart: 42, falloffEnd: 100, falloffMin: 0.62, damage: { head: 97, chest: 58, stomach: 53, arms: 42, legs: 37 },
    recoil: [[0.023, 0.003], [0.024, -0.004]], recoilHip: 1.1, recoilCrouch: 0.8, recoilRecover: 8,
    hipSpreadFirst: 0.007, hipSpreadStep: 0.002, hipSpreadMax: 0.014, moveSpread: 0.01, airSpread: 0.03, adsSpread: 0.0004, sway: 0.0013,
    speed: 1.03, spin: 0, flight: null, sound: 200, oneByOne: 0.5,
  },
  {
    id: "machine", name: "Machine Pistol", verb: "hosed down", summary: "From the hip it empties itself in a second. Aimed, it holds back to three at a time. Nothing leaves the holster faster.",
    magazine: 20, interval: 0.056, reload: 1.25, reloadEmpty: 1.55, adsTime: 0.11, sprintOut: 0.03, zoom: 0.84,
    range: 80, falloffStart: 10, falloffEnd: 28, falloffMin: 0.42, damage: { head: 28, chest: 15, stomach: 14, arms: 11, legs: 10 },
    recoil: [[0.008, 0.002], [0.009, -0.003], [0.0095, 0.004], [0.009, 0.0036], [0.008, -0.005], [0.0075, 0.0052], [0.007, -0.0055]], recoilHip: 1, recoilCrouch: 0.85, recoilRecover: 13,
    hipSpreadFirst: 0.01, hipSpreadStep: 0.0022, hipSpreadMax: 0.036, moveSpread: 0.004, airSpread: 0.018, adsSpread: 0.003, sway: 0.0012,
    speed: 1.12, spin: 0, flight: null, sound: 100, salvo: { count: 3, wait: 0.14, aimed: true },
  },
  {
    id: "rail", name: "Charge Rifle", verb: "put a hole in", summary: "Hold to charge, and it goes exactly where you point it at any distance. Tears through what people build. Two to the body.",
    magazine: 5, interval: 0.32, reload: 2.3, reloadEmpty: 2.6, adsTime: 0.22, sprintOut: 0.16, zoom: 0.4,
    range: 600, falloffStart: 400, falloffEnd: 600, falloffMin: 0.9, damage: { head: 170, chest: 88, stomach: 80, arms: 60, legs: 52 },
    recoil: [[0.026, 0.004], [0.026, -0.004]], recoilHip: 1.3, recoilCrouch: 0.8, recoilRecover: 7,
    hipSpreadFirst: 0.036, hipSpreadStep: 0, hipSpreadMax: 0.036, moveSpread: 0.024, airSpread: 0.045, adsSpread: 0, sway: 0.0015,
    speed: 0.94, spin: 0.28, flight: null, sound: 240, charges: true, breach: 3,
  },
  {
    id: "stars", name: "Ninja Stars", verb: "starred", summary: "Quick, silent, three to the body. They drop with distance.",
    magazine: 8, interval: 0.31, reload: 1.1, reloadEmpty: 1.3, adsTime: 0.12, sprintOut: 0.03, zoom: 0.86,
    range: 90, falloffStart: 88, falloffEnd: 90, falloffMin: 1, damage: { head: 62, chest: 36, stomach: 34, arms: 26, legs: 24 },
    recoil: [[0.006, 0.003], [0.006, -0.003]], recoilHip: 1, recoilCrouch: 0.9, recoilRecover: 14,
    hipSpreadFirst: 0.006, hipSpreadStep: 0.003, hipSpreadMax: 0.02, moveSpread: 0.003, airSpread: 0.008, adsSpread: 0.001, sway: 0.0012,
    speed: 1.14, spin: 0, flight: { speed: 64, gravity: 11, radius: 0.1 }, sound: 10,
  },
  {
    id: "smoker", name: "Smoke Machine", verb: "smoked out", summary: "Hold to pour out thick smoke nobody sees through. Hardly hurts.",
    magazine: 10, interval: 0.24, reload: 2.4, reloadEmpty: 2.6, adsTime: 0.16, sprintOut: 0.08, zoom: 0.88,
    range: 40, falloffStart: 38, falloffEnd: 40, falloffMin: 1, damage: { head: 6, chest: 5, stomach: 5, arms: 4, legs: 4 },
    recoil: [[0.004, 0.001], [0.004, -0.001]], recoilHip: 1, recoilCrouch: 0.9, recoilRecover: 12,
    hipSpreadFirst: 0.03, hipSpreadStep: 0.004, hipSpreadMax: 0.05, moveSpread: 0.004, airSpread: 0.01, adsSpread: 0.012, sway: 0.0014,
    speed: 1.05, spin: 0, flight: { speed: 17, gravity: 8, radius: 0.12 }, sound: 28, smoke: { radius: 3.4, seconds: 9 },
  },
  {
    id: "blowdart", name: "Blowgun", verb: "poisoned", summary: "Silent poison dart. One leaves them barely standing, two finish it.",
    magazine: 5, interval: 0.95, reload: 1.9, reloadEmpty: 2.1, adsTime: 0.15, sprintOut: 0.08, zoom: 0.62,
    range: 160, falloffStart: 158, falloffEnd: 160, falloffMin: 1, damage: { head: 52, chest: 26, stomach: 26, arms: 22, legs: 20 },
    recoil: [[0.004, 0.001], [0.004, -0.001]], recoilHip: 1, recoilCrouch: 0.8, recoilRecover: 12,
    hipSpreadFirst: 0.012, hipSpreadStep: 0, hipSpreadMax: 0.012, moveSpread: 0.006, airSpread: 0.02, adsSpread: 0, sway: 0.001,
    speed: 1.08, spin: 0, flight: { speed: 88, gravity: 8, radius: 0.05 }, sound: 8, poison: { perSecond: 11, seconds: 5 },
  },
];
/** Tools that found a second job. They follow every other weapon in WEAPONS. */
export const TOOL_WEAPONS: readonly WeaponDef[] = [
  {
    id: "rivet", name: "Rivet Gun", verb: "riveted", summary: "Two rivets open a wall, and car doors might as well be paper. On foot, in the open, bring something else.",
    magazine: 16, interval: 0.18, reload: 2.3, reloadEmpty: 2.8, adsTime: 0.2, sprintOut: 0.15, zoom: 0.82,
    range: 70, falloffStart: 14, falloffEnd: 40, falloffMin: 0.5, damage: { head: 38, chest: 22, stomach: 21, arms: 17, legs: 15 },
    recoil: [[0.011, 0.002], [0.012, -0.002], [0.011, 0.003], [0.01, -0.003]], recoilHip: 1.15, recoilCrouch: 0.82, recoilRecover: 10,
    hipSpreadFirst: 0.012, hipSpreadStep: 0.003, hipSpreadMax: 0.028, moveSpread: 0.01, airSpread: 0.028, adsSpread: 0.003, sway: 0.0014,
    speed: 0.96, spin: 0, flight: null, sound: 110, breach: 4, pierces: true,
  },
];
