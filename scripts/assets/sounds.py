"""Packs recordings for the game: python3 scripts/assets/sounds.py <folder of originals> <cuts.json> [--add]

cuts.json lists [name, file (add #0 or #1 for one side of a stereo recording), start seconds, length seconds, peak, low-pass Hz or 0]. Each cut is moved to begin
on its own attack, faded out, levelled, and written as 16-bit mono to client/public/sounds.bin. Needs ffmpeg, numpy.
With --add the pack keeps every sound it has that cuts.json does not name: guns.json goes in that way.
"""
import json, pathlib, struct, subprocess, sys
import numpy as np
src, cuts, out = pathlib.Path(sys.argv[1]), json.load(open(sys.argv[2])), pathlib.Path(__file__).parents[2] / "client/public/sounds.bin"
GUNS = {"shot": (0.5, 48, 0.07), "sniper": (0.85, 38, 0.13), "mini": (0.35, 62, 0.035)}  # Weight added under each: how much, how low, how long
# The other guns: weight under each as in GUNS, then how long it is held and how fast it falls, then how hard it is driven
ARMS = {"pistolShot": ((0.3, 70, 0.04), (0.045, 0.05), 1.9), "autoShot": ((0.2, 82, 0.03), (0.03, 0.03), 1.7), "revolverShot": ((0.5, 54, 0.07), (0.06, 0.07), 2.2), "heavyShot": ((0.6, 48, 0.08), (0.06, 0.08), 2.4),
    "smgShot": ((0.25, 74, 0.035), (0.035, 0.035), 1.7), "lmgShot": ((0.6, 46, 0.07), (0.05, 0.06), 2.3), "marksmanShot": ((0.6, 44, 0.09), (0.06, 0.09), 2.3),
    "shotgunShot": ((0.8, 40, 0.12), (0.07, 0.11), 2.8), "doubleShot": ((0.95, 34, 0.15), (0.08, 0.14), 3.2), "slugShot": ((0.8, 42, 0.11), (0.06, 0.1), 2.7),
    "leverShot": ((0.6, 46, 0.09), (0.06, 0.09), 2.3), "saddleShot": ((0.5, 52, 0.08), (0.055, 0.08), 2.1), "bigShot": ((1.0, 31, 0.17), (0.08, 0.16), 3), "glassShot": ((0.8, 40, 0.12), (0.07, 0.13), 2.5)}
GUNS |= {n: a[0] for n, a in ARMS.items()}
ARMS_RATE = 32000  # Enough for a shot, and a quarter less to load
def packed():
    """What the pack holds now: [name, rate, samples] and the bytes of each."""
    b = out.read_bytes(); n = struct.unpack("<I", b[:4])[0]; at = 4 + n; l = json.loads(b[4:at]); d = []
    for _, _, k in l: d.append(b[at: at + k * 2]); at += k * 2
    return l, d
index, data = [], []
if "--add" in sys.argv:
    new = {c[0] for c in cuts}; kept = [(i, d) for i, d in zip(*packed()) if i[0] not in new]; index, data = [i for i, _ in kept], [d for _, d in kept]
for name, file, start, length, peak, low in cuts:
    rate = 24000 if name == "wind" or name.endswith("Far") else ARMS_RATE if name in ARMS else 44100
    flt = ["-af", f"lowpass=f={low}"] if low else []
    file, _, side = file.partition("#"); pan = ["-af", ",".join(["pan=mono|c0=c" + side] + ([f"lowpass=f={low}"] if low else []))] if side else [*flt, "-ac", "1"]
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", src / file, *pan, "-ar", str(rate), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(raw, np.float32)[int(start * rate):].copy(); assert len(a), file
    a -= a[: rate].mean()
    if name == "wind":  # Cross-fade the end into the start so it loops
        n, f = int(length * rate), rate; b = a[:n].copy(); k = np.sqrt(np.linspace(0, 1, f)); b[:f] = b[:f] * k + a[n:n + f] * k[::-1]; a = b
    else:
        w = a[: int(length * rate * 1.5)]; on = int(np.argmax(np.abs(w) > 0.12 * np.abs(w[: int(length * rate)]).max())); on = max(0, on - rate // 2000)  # Half a millisecond before the attack
        a = a[on: on + int(length * rate)]; f = int(len(a) * 0.35); a[-f:] *= np.cos(np.linspace(0, np.pi / 2, f)) ** 2; a[:20] *= np.linspace(0, 1, 20)
    a = a / np.abs(a).max()
    if name in GUNS:  # Microphones miss the push of the blast: a short falling tone under it
        t = np.arange(len(a)) / rate; push, low, last = GUNS[name]; a = a + push * np.sin(2 * np.pi * (low * t + 7.5 * (1 - np.exp(-t * 34)))) * np.exp(-t / last) * np.minimum(1, t / 0.001)
    if name in GUNS or name.endswith("Far"):  # The range these were recorded at throws back echoes; fade them so the game's own space is the only one heard
        t = np.arange(len(a)) / rate; hold, fall = {"shot": (0.05, 0.055), "sniper": (0.07, 0.12), "mini": (0.035, 0.03)}.get(name, ARMS[name][1] if name in ARMS else (0.05, 0.17)); a = a * np.exp(-np.maximum(0, t - hold) / fall)
    k = {"shot": 2, "shotFar": 3, "sniper": 2.6, "sniperFar": 3.4, "mini": 1.8, "miniFar": 2.6, "pistolFar": 2.6, "smgFar": 2.4, "shotgunFar": 3.4, **{n: a[2] for n, a in ARMS.items()}, "step_dirt": 3.2, "step_metal": 3.2, "step_wood": 2.2, "step_concrete": 1.8, "hit_dirt": 2.6}.get(name, 0)
    if k: a = a / np.abs(a).max(); a = np.tanh(a * k) / np.tanh(k)  # Body without a higher peak; footsteps have to be heard in a fight
    index.append([name, rate, len(a)]); data.append((a * peak * 32767).astype("<i2").tobytes())
head = json.dumps(index, separators=(",", ":")).encode(); head += b" " * (-len(head) % 4)
out.write_bytes(struct.pack("<I", len(head)) + head + b"".join(data)); print(len(index), "sounds", out.stat().st_size // 1024, "KB")
