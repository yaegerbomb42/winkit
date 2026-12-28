"""Packs the radio chatter and the announcer: python3 scripts/assets/voices.py <folder of radioN.wav and a_name.wav>

The lines were spoken by Kokoro, an Apache-licensed speech model; the script is in this file's LINES so they can be
made again. Radio gets a hand-set's narrow band, a crushed signal, static and a squelch tail. Written to client/public/voices.bin
in the same layout as sounds.bin. Needs ffmpeg, numpy.
"""
import json, pathlib, struct, subprocess, sys
import numpy as np
LINES = ["Overlord, this is Bravo two. We are taking fire from the north road. Over.", "Bravo two, Overlord. Hold your position. Air support is ten minutes out.", "Contact, contact! Two on the roof, moving left.", "Man down, man down. We need a medic at the bunker, now.",
    "All stations, all stations. Be advised, enemy sniper reported near the water tower.", "Copy that. Moving to checkpoint seven. Stay off the main road.", "Say again, Overlord? You are breaking up. Say again.", "Reloading! Cover me, cover me!",
    "This is Overlord. Radiation levels are rising in your sector. Keep moving.", "Eyes on. Something big just went over that wall. I say again, something big.", "Supply drop is on the ground. Go get it before they do.", "Any station, any station, this is Meridian control. Is anybody still out there?"]
src, out = pathlib.Path(sys.argv[1]), pathlib.Path(__file__).parents[2] / "client/public/voices.bin"
rng, index, data = np.random.default_rng(4), [], []
def read(f, rate, flt): return np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-af", flt, "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32).copy()
def add(name, rate, a, peak): a = a / np.abs(a).max() * peak; index.append([name, rate, len(a) + len(a) % 2]); data.append((np.pad(a, (0, len(a) % 2)) * 32767).astype("<i2").tobytes())
for i in range(len(LINES)):
    R = 8000; v = read(src / f"radio{i}.wav", R, "highpass=f=420,highpass=f=420,lowpass=f=2900,lowpass=f=2900"); v = np.tanh(v / np.abs(v).max() * 5) * .8
    v = np.round(v * 22) / 22  # Coarse steps, like a cheap codec
    n = len(v); fade = np.convolve(rng.standard_normal(n // 400 + 3), np.ones(3) / 3, "same"); drop = np.clip(np.interp(np.arange(n) / 400, np.arange(len(fade)), fade) * .5 + .95, .35, 1)
    head, tail = int(.16 * R), int(.3 * R); s = rng.standard_normal(head + n + tail); s = np.convolve(s, [.25, .5, .25], "same") - np.convolve(s, np.ones(9) / 9, "same"); level = np.full(len(s), .05); level[:head] = .16; level[-tail:] = .34 * np.exp(-np.arange(tail) / (.09 * R)); level[head: head + n] += (1 - drop) * .22
    a = s * level; a[head: head + n] += v * drop; add("radio", R, a, .8)
for f in sorted(src.glob("a_*.wav")):
    R = 22050; a = read(f, R, "rubberband=pitch=0.88" if "rubberband" in subprocess.run(["ffmpeg", "-v", "quiet", "-filters"], capture_output=True, text=True).stdout else "asetrate=21600,aresample=24000"); a = np.tanh(a / np.abs(a).max() * 2.2)  # Deeper, denser, and in a big room
    e = np.concatenate([a, np.zeros(int(.35 * R))]); wet = e.copy()
    for d, g in ((.031, .3), (.047, .24), (.083, .17), (.131, .11), (.197, .06)): k = int(d * R); wet[k:] += e[:-k] * g
    add("a_" + f.stem[2:], R, wet, .9)
head = json.dumps(index, separators=(",", ":")).encode(); head += b" " * (-len(head) % 4)
out.write_bytes(struct.pack("<I", len(head)) + head + b"".join(data)); print(len(index), "voices", out.stat().st_size // 1024, "KB")
