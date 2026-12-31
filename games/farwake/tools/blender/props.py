"""Machines, furniture and stores of the station, in metres, standing on z = 0 unless said. Forward is +y (the game's -z).
python props.py out.glb"""
import sys, os, math, random
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shapes import *
reset(); R = random.Random(5)
M = {k: mat(k, c, r, m, kd) for k, (c, r, m, kd) in {
 "steel": ((.16, .165, .165), .55, 1, 0), "dark": ((.05, .052, .055), .55, 1, 0), "green": ((.085, .135, .105), .55, 0, 0), "pale": ((.36, .39, .35), .5, 0, 0), "grey": ((.24, .26, .265), .5, 0, 0), "blue": ((.06, .12, .165), .5, 0, 0), "rust": ((.17, .075, .035), .9, 0, 0), "red": ((.32, .045, .025), .5, 0, 0), "orange": ((.72, .15, .035), .5, 0, 0), "ochre": ((.4, .25, .05), .55, 0, 0), "wood": ((.26, .175, .1), .75, 0, 3), "old": ((.17, .125, .085), .85, 0, 3), "rubber": ((.02, .02, .02), .9, 0, 2), "black": ((.03, .032, .034), .6, 0, 1), "white": ((.62, .62, .58), .5, 0, 0), "glass": ((.03, .05, .05), .06, 0, 5), "lamp": ((1., .78, .5), .4, 0, 6), "cloth": ((.13, .14, .095), .95, 0, 4), "tan": ((.27, .22, .15), .95, 0, 4), "stone": ((.3, .295, .28), .95, 0, 2), "porcelain": ((.25, .11, .06), .15, 0, 5), "copper": ((.45, .2, .1), .4, 1, 0), "brass": ((.5, .36, .14), .4, 1, 0)}.items()}
roots = []
def done(name, parts, reach=.45, rays=18): o = join(name + "_m", [smooth(p) for p in parts if p]); paint(o, reach=reach, rays=rays); q = o.modifiers.new("n", "WEIGHTED_NORMAL"); q.keep_sharp = True; apply(o); o.name = o.data.name = name + "_m"; root = empty(name, (0, 0, 0)); o.parent = root; roots.append(root); return root
B = lambda x, y, z, sx, sy, sz, m, w=.008, rot=None, seg=2: bevel(box(x, y, z, sx, sy, sz, M[m], rot), min(w, sx * .4, sy * .4, sz * .4), seg)
def cyl(a, b, r, m, seg=24, w=.004, r2=None):
    a, b = Vector(a), Vector(b); d = b - a; L = d.length; k = min(w, r * .3); o = lathe([(0, r - k), (k, r), (L - k, r2 or r), (L, (r2 or r) - k)], M[m], seg, axis="z"); o.data.transform(Matrix.Translation(a) @ Vector((0, 0, 1)).rotation_difference(d).to_matrix().to_4x4()); return o
def turned(p, m, seg=32, at=(0, 0, 0), axis="z", w=.004): return bevel(lathe(p, M[m], seg, at=at, axis=axis), w, 2, 28)
def beam(a, b, h, w, m, t=.012, roll=0):
    """An I-beam from a to b."""
    a, b = Vector(a), Vector(b); L = (b - a).length; p = [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, -h / 2 + t), (t / 2, -h / 2 + t), (t / 2, h / 2 - t), (w / 2, h / 2 - t), (w / 2, h / 2), (-w / 2, h / 2), (-w / 2, h / 2 - t), (-t / 2, h / 2 - t), (-t / 2, -h / 2 + t), (-w / 2, -h / 2 + t)]; o = prism(p, L, M[m], axis="y"); d = (b - a).normalized(); up = Vector((0, 0, 1)) if abs(d.z) < .95 else Vector((1, 0, 0)); x = d.cross(up).normalized(); z = x.cross(d); o.data.transform(Matrix.Translation((a + b) / 2) @ Matrix((x, d, z)).transposed().to_4x4() @ Matrix.Rotation(roll, 4, "Y")); return bevel(o, .003, 1)
def bolts(pts, axis, m="dark", r=.018): return [move(lathe([(0, r), (r * .8, r), (r, r * .8)], M[m], 6, axis=axis), *p) for p in pts]
def pipe(pts, r, m, n=6, seg=14): return tube(curve(pts, n) if len(pts) > 2 else pts, r, M[m], seg)
def wheel(at, r, m, axis="y", t=.016):
    o = [tube([(r * math.cos(a), 0, r * math.sin(a)) for a in [2 * math.pi * i / 36 for i in range(37)]], t, M[m], 10)] + [tube([(0, 0, 0), (r * math.cos(a), 0, r * math.sin(a))], t * .75, M[m], 8) for a in [math.pi * 2 * i / 5 for i in range(5)]] + [lathe([(-.03, .045), (.03, .045)], M[m], 16)]
    for q in o:
        if axis == "z": q.data.transform(Matrix.Rotation(math.pi / 2, 4, "X"))
        if axis == "x": q.data.transform(Matrix.Rotation(math.pi / 2, 4, "Z"))
        move(q, *at)
    return o
# ---- The weir
done("hoist", [beam((-1.7, 0, 0), (-1.7, 0, 1.5), .16, .14, "green"), beam((1.7, 0, 0), (1.7, 0, 1.5), .16, .14, "green"), beam((-1.85, 0, 1.58), (1.85, 0, 1.58), .2, .16, "green"), B(0, 0, 1.86, .62, .5, .36, "green", .02), B(.55, 0, 1.84, .5, .3, .28, "blue", .03), *[turned([(-.06, .16), (-.05, .19), (.05, .19), (.06, .16)], "dark", 32, (x, 0, 1.86), "x") for x in (-.42, -.95)], cyl((-1.3, 0, 1.86), (-.3, 0, 1.86), .035, "steel"), *[cyl((x, .12, -1.3), (x, .12, 1.72), .022, "steel", 10) for x in (-1.2, 1.2)], *wheel((0, -.36, 1.86), .3, "red"), *[B(x, 0, .02, .34, .34, .035, "dark", .006) for x in (-1.7, 1.7)]])
v = [turned([(0, .2), (.05, .22), (.6, .18), (.72, .26), (.8, .26), (.84, .2)], "green", 36), B(0, 0, .02, .6, .6, .04, "dark"), cyl((0, 0, .84), (0, 0, 1.12), .035, "steel"), *wheel((0, 0, 1.12), .36, "red", "z", .02), B(0, .24, .55, .22, .06, .3, "pale", .01), turned([(0, .075), (.02, .08), (.03, .07)], "white", 28, (0, .27, .6), "y"), *bolts([(x, y, .04) for x in (-.24, .24) for y in (-.24, .24)], "z")]; done("valve", v)
# ---- The broken crossing
for s, n in ((-1, "trussWest"), (1, "trussEast")):
    L = 8.2; o = []
    for y in (-.95, .95):
        o += [beam((0, y, -.12), (s * L, y, -.12), .2, .1, "green"), beam((s * .9, y, 1.05), (s * L, y, 1.05), .1, .08, "green")]
        for i in range(5): x = .9 + i * 1.8; o += [beam((s * x, y, -.1), (s * x, y, 1.05), .07, .07, "green"), *([cyl((s * x, y, -.05), (s * (x + 1.8), y, 1.02), .022, "rust", 10)] if i < 4 else [])]
        o += [pipe([(s * .9, y, 1.05), (s * .35, y * 1.03, .98), (-s * .05, y * 1.12, .72), (-s * .2, y * 1.2, .3)], .028, "rust"), *bolts([(s * x, y * 1.06, -.12) for x in (.4, .7, 2.6, 2.8)], "y")]
    for i in range(6): o.append(beam((s * (.3 + i * 1.55), -.95, -.14), (s * (.3 + i * 1.55), .95, -.14), .12, .07, "rust" if i < 2 else "green"))
    for i in range(7): y = -.8 + i * .27; k = R.uniform(.15, .6); o.append(pipe([(s * .1, y, -.03), (-s * k * .5, y + R.uniform(-.05, .05), -.04 - k * .2), (-s * k, y + R.uniform(-.1, .1), -.1 - k * .7)], .009, "rust", 4, 6))
    done(n, o)
sp = [turned([(0, .55), (.05, .6), (.06, .6), (.07, .55)], "old", 40, (-.5 + (0 if s < 0 else .93), 0, .6), "x") for s in (-1, 1)]; sp += [cyl((-.43, 0, .6), (.43, 0, .6), .2, "old", 24)] + [tube([(-.4 + .8 * t + .01 * math.sin(t * 90), math.cos(a) * r, .6 + math.sin(a) * r) for i in range(420) for t in [((i / 420) * 1)] for a in [i * .3] for r in [.36 + .02 * math.sin(i * .7)]], .02, M["rubber"], 6)] + [cyl((-.42, 0, .6), (.42, 0, .6), .35, "rubber", 28)] + [cyl((-.53, 0, .6), (-.4, 0, .6), .05, "dark"), cyl((.4, 0, .6), (.53, 0, .6), .05, "dark")]; done("spool", sp)
# ---- The hall
cr = [B(0, 0, .22, 2.6, 2.3, .12, "ochre"), *[B(x, y, .1, .5, .22, .3, "dark", .02) for x in (-1, 1) for y in (-1.0, 1.0)], turned([(-.75, .28), (-.72, .32), (.72, .32), (.75, .28)], "steel", 40, (0, 0, .62), "x"), *[turned([(x - .012, .34), (x + .012, .34)], "dark", 40, (0, 0, .62), "x", .002) for x in [-.7 + i * .07 for i in range(21)]], B(1.0, 0, .6, .5, .7, .62, "ochre", .03), B(-1.05, 0, .55, .3, .6, .5, "blue", .04), *[cyl((x, y, -2.9), (x, y * .4, .4), .012, "dark", 8) for x in (-.16, .16) for y in (-.2, .2)], B(0, 0, -3.1, .5, .2, .5, "ochre", .04), *[turned([(-.03, .16), (.03, .16)], "dark", 28, (x, 0, -2.98), "x") for x in (-.12, .12)], pipe([(0, 0, -3.35), (0, 0, -3.55), (.13, 0, -3.72), (.02, 0, -3.9), (-.13, 0, -3.8), (-.12, 0, -3.72)], .045, "steel", 6, 14)]; done("crane", cr)
W = 11.6; tr = [beam((-W, 0, -.18), (W, 0, -.18), .2, .16, "rust"), beam((-W, 0, -1.5), (W, 0, -1.5), .2, .16, "rust")]; n = 10
for i in range(n + 1): x = -W + i * 2 * W / n; tr.append(beam((x, 0, -1.45), (x, 0, -.2), .1, .09, "rust")); tr += [beam((x, 0, -1.45 if i % 2 else -.25), (x + 2 * W / n, 0, -.25 if i % 2 else -1.45), .1, .07, "rust")] if i < n else []; tr.append(B(x, 0, -1.42, .42, .03, .34, "rust", .004)); tr.append(B(x, 0, -.25, .42, .03, .3, "rust", .004))
done("roofTruss", tr)
g = [turned([(0, 3.05), (.5, 3.05), (.55, 2.95), (.56, 2.82), (1.15, 2.78), (1.2, 2.72), (2.35, 2.72), (2.42, 2.78), (2.62, 2.78), (2.7, 2.66), (2.78, 1.6), (2.86, 1.2), (3.1, 1.1), (3.62, 1.02), (3.7, .9), (3.72, .3)], "pale", 72, w=.02)]
for i in range(24): a = 2 * math.pi * i / 24; c, s = math.cos(a), math.sin(a); o = box(2.76, 0, 1.78, .12, .09, 1.1, M["green"]); bevel(o, .012, 2); o.data.transform(Matrix.Rotation(a, 4, "Z")); g.append(o); g += bolts([(c * 2.98, s * 2.98, .55)], "z", "dark", .045)
for i in range(6):
    a = 2 * math.pi * (i + .5) / 6; o = cut(box(2.75, 0, 1.76, .16, .95, .8, M["green"]), *[box(2.85, -.38 + k * .095, 1.76, .2, .045, .62, M["dark"]) for k in range(9)]); bevel(o, .006, 1); q = box(2.7, 0, 1.76, .1, .86, .7, M["dark"]); 
    for k in (o, q): k.data.transform(Matrix.Rotation(a, 4, "Z")); g.append(k)
for i in range(12): a = 2 * math.pi * i / 12; o = beam((1.15, 0, 2.9), (2.62, 0, 2.86), .16, .1, "green"); o.data.transform(Matrix.Rotation(a, 4, "Z")); g.append(o)
g += [tube([(math.cos(a) * 2.45, math.sin(a) * 2.45, 3.72) for a in [2 * math.pi * i / 64 for i in range(59)]], .024, M["ochre"], 10), tube([(math.cos(a) * 2.45, math.sin(a) * 2.45, 3.3) for a in [2 * math.pi * i / 64 for i in range(59)]], .018, M["ochre"], 8), *[cyl((math.cos(a) * 2.45, math.sin(a) * 2.45, 2.8), (math.cos(a) * 2.45, math.sin(a) * 2.45, 3.72), .022, "ochre", 10) for a in [2 * math.pi * i / 16 for i in range(15)]], turned([(3.7, .42), (3.95, .4), (4.02, .3), (4.02, .1)], "blue", 40), *[cyl((x, -.02, 3.98), (x * 1.0, .02, 4.0), .02, "dark", 8) for x in (0,)]]
for k in range(3): a = 1.1 + k * .22; g.append(pipe([(math.cos(a) * 2.7, math.sin(a) * 2.7, 1.1), (math.cos(a) * 3.1, math.sin(a) * 3.1, 1.05), (math.cos(a) * 3.22, math.sin(a) * 3.22, .5), (math.cos(a) * 3.25, math.sin(a) * 3.25, 0)], .07, "copper" if k == 1 else "dark"))
plate = text("3", .62, .006, M["white"]); move(plate, 0, 0, 0, ("X", 90)); move(plate, 0, -2.84, 1.76); done("generator", g, .9, 14)
def panel(x, k):
    o = [B(x, 0, 1.05, .98, .78, 2.08, "grey", .012), B(x, -.4, 1.05, .9, .02, 1.96, "grey", .008), B(x + .37, -.425, 1.0, .03, .03, .16, "dark", .008), B(x, .0, .04, 1.0, .8, .08, "dark", .006)]
    for i in range(2 + k % 2): o += [turned([(0, .085), (.018, .09), (.026, .078)], "black", 28, (x - .24 + i * .24, -.41 - .026, 1.72), "y"), turned([(-.004, .072), (.0, .07)], "white", 28, (x - .24 + i * .24, -.436, 1.72), "y", .001)]
    for i in range(4): o.append(turned([(0, .018), (.02, .016)], ("red", "orange", "white", "black")[(i + k) % 4], 14, (x - .25 + i * .15, -.435, 1.48), "y", .002))
    if k % 3 == 1: o += [cut(B(x, -.412, .5, .6, .02, .42, "grey", .003), *[box(x, -.42, .34 + i * .05, .5, .05, .018, M["dark"]) for i in range(7)])]
    else: o += [B(x, -.43, 1.12, .3, .05, .2, "black", .01), B(x, -.47, 1.14, .035, .1, .12, "red", .008)]
    return o
done("panelRow", [q for k in range(6) for q in panel(-2.5 + k, k)])
done("barrel", [turned([(0, .27), (.02, .285), (.28, .28), (.3, .292), (.32, .28), (.58, .28), (.6, .292), (.62, .28), (.86, .28), (.885, .286), (.88, .262), (.86, .26), (.86, .01)], "blue", 40), turned([(.86, .03), (.885, .03)], "dark", 14, (.17, 0, 0)), turned([(.86, .018), (.88, .018)], "dark", 12, (-.18, .04, 0))])
def crate(w, d, h, m="wood"):
    o = [box(0, 0, h / 2, w - .06, d - .06, h - .04, M["old"])]
    for s in (-1, 1):
        for i in range(5): z = .1 + i * (h - .2) / 4; o += [B(0, s * (d / 2 - .015), z, w - .02, .025, (h - .2) / 4 - .012, m, .003, None, 1), B(s * (w / 2 - .015), 0, z, .025, d - .02, (h - .2) / 4 - .012, m, .003, None, 1)]
        for t in (-1, 1): o += [B(t * (w / 2 - .06), s * (d / 2 + .008), h / 2, .09, .028, h, m, .004, None, 1), B(s * (w / 2 + .008), t * (d / 2 - .06), h / 2, .028, .09, h, m, .004, None, 1)]
    for i in range(6): o.append(B(-w / 2 + (i + .5) * w / 6, 0, h, w / 6 - .008, d, .025, m, .003, None, 1))
    return o
done("crate", crate(1.2, 1.0, 1.0))
rb = []
for i in range(46): 
    q = R.random() ** .6 * 1.5; a = R.uniform(0, 6.283); s = R.uniform(.07, .42) * (1.25 - q * .55); bm = bmesh.new(); bmesh.ops.create_icosphere(bm, subdivisions=1, radius=s); [setattr(vv, "co", Vector((vv.co.x * R.uniform(.7, 1.2), vv.co.y * R.uniform(.6, 1.1), vv.co.z * R.uniform(.35, .8)))) for vv in bm.verts]; bmesh.ops.translate(bm, verts=bm.verts, vec=(math.cos(a) * q, math.sin(a) * q, s * .3 + max(0, .35 - q * .3))); o = obj(bm, "r", M["stone"]); bevel(o, .008, 1, 20); rb.append(o)
for i in range(7): a = R.uniform(0, 6.28); rb.append(pipe([(math.cos(a) * .3, math.sin(a) * .3, .2), (math.cos(a) * .9, math.sin(a) * .8, .5 + R.uniform(0, .3)), (math.cos(a + .3) * 1.4, math.sin(a + .3) * 1.3, .45)], .009, "rust", 5, 6))
done("rubble", rb)
rise, run = 4.5, 7.4; sr = []
for x in (-.8, .8):
    f = lambda t: (x, run * t, rise * t); sr += [tube([(x, run * t, rise * t + 1.0) for t in (0, 1)], .022, M["ochre"], 10), tube([(x, run * t, rise * t + .52) for t in (0, 1)], .016, M["ochre"], 8), *[cyl((x, run * t, rise * t - .1), (x, run * t, rise * t + 1.0), .02, "ochre", 10) for t in (.02, .2, .4, .6, .8, .98)], beam((x, 0, -.12), (x, run, rise - .12), .24, .08, "green")]
done("stairRail", sr)
done("railUnit", [tube([(0, 0, 1.04), (1, 0, 1.04)], .022, M["ochre"], 10), tube([(0, 0, .54), (1, 0, .54)], .016, M["ochre"], 8), cyl((.5, 0, 0), (.5, 0, 1.04), .021, "ochre", 10), B(.5, 0, .06, 1, .006, .11, "ochre", .001, None, 1)])
co = [bevel(prism([(-.38, 0), (.36, 0), (.36, .78), (.3, .98), (-.3, .8), (-.4, .74)], 6, M["pale"]), .012, 2), B(0, .02, .05, 6.04, .74, .1, "dark")]
for i in range(6):
    x = -2.5 + i
    for k in range(5): co.append(turned([(0, .022), (.02, .018)], ("red", "black", "orange", "white", "black")[k], 14, (x - .3 + k * .15, -.16, .83 + .02), "z", .002))
    co += [turned([(0, .1), (.02, .105), (.03, .09)], "black", 28, (x - .2, .12, .905), "z"), turned([(.03, .085), (.031, .02)], "white", 28, (x - .2, .12, .905), "z", .0005), B(x + .22, .1, .91, .26, .2, .03, "black", .006), *[B(x + .14 + j * .08, .1, .935, .03, .12, .03, "grey", .006) for j in range(3)], B(x, -.385, .4, .86, .02, .6, "pale", .006)]
co += [B(-1.2, .02, .98, .36, .28, .012, "tan", .002, ("Z", .3)), turned([(0, .04), (.09, .042), (.095, .036), (.02, .034)], "white", 24, (.9, -.12, .84))]; done("console", co)
br = [B(0, 0, 0, 2.3, .28, 1.9, "grey", .015), *[B(x, .15, 0, .7, .03, 1.7, "grey", .01) for x in (-.74, 0, .74)]]
for i, x in enumerate((-.74, 0, .74)): br += [B(x, .2, .05, .26, .08, .42, "black", .012), B(x, .29, .12 if i else -.02, .07, .16, .16, "red", .02), turned([(0, .07), (.02, .07)], "white", 24, (x, .165, .55), "y")]
br += [B(0, .175, -.62, 1.1, .01, .2, "ochre", .002), *[pipe([(x, 0, .95), (x, .02, 1.5), (x * .8, .02, 2.2)], .035, "steel") for x in (-.8, -.6, .7)]]; done("breaker", br)
done("locker", [q for i in range(3) for q in (B(-.6 + i * .6, 0, .95, .58, .52, 1.88, "green", .01), B(-.6 + i * .6, -.265, .95, .52, .015, 1.78, "green", .006, ("Z", .0 if i != 1 else -.12)), B(-.42 + i * .6, -.285, 1.0, .025, .03, .12, "dark", .005), *[B(-.6 + i * .6, -.274, 1.6 + j * .035, .28, .01, .012, "dark", .002, None, 1) for j in range(5)])])
done("chair", [B(0, 0, .46, .44, .42, .05, "cloth", .018), B(0, .22, .82, .42, .045, .36, "cloth", .02), *[pipe([(x, -.2, 0), (x, -.18, .44), (x, .2, .46), (x, .25, 1.0)], .012, "steel", 5, 8) for x in (-.21, .21)], *[pipe([(x, .24, 0), (x, .18, .44)], .012, "steel") for x in (-.21, .21)]])
done("desk", [B(0, 0, .74, 1.5, .72, .04, "old", .006), B(-.52, 0, .37, .4, .64, .7, "green", .008), *[B(-.52, -.33, .14 + i * .22, .36, .02, .19, "green", .004) for i in range(3)], *[B(-.52, -.35, .17 + i * .22, .1, .02, .015, "steel", .004) for i in range(3)], *[beam((.7, y, 0), (.7, y, .72), .04, .04, "steel", .005) for y in (-.3, .3)], B(.2, .05, .765, .3, .22, .01, "white", .001, ("Z", .2)), B(.25, .1, .772, .3, .21, .006, "tan", .001, ("Z", -.1))])
wb = [B(0, 0, .88, 2.2, .78, .07, "wood", .008), *[beam((x, y, 0), (x, y, .85), .08, .08, "green", .008) for x in (-.98, .98) for y in (-.3, .3)], beam((-.98, 0, .22), (.98, 0, .22), .07, .06, "green"), B(0, .05, .25, 1.9, .55, .03, "old", .004), B(0, .37, 1.32, 2.1, .03, .82, "pale", .006), B(-.78, -.3, 1.0, .18, .26, .2, "blue", .015), B(-.78, -.46, 1.02, .16, .05, .12, "steel", .01), cyl((-.78, -.62, .98), (-.78, -.3, .98), .016, "steel"), cyl((-.88, -.6, .98), (-.68, -.6, .98), .009, "steel", 8)]
for i in range(9): x = -.85 + i * .2; h = R.uniform(.14, .32); wb += [B(x, .345, 1.45 - h / 2, .022, .012, h, "steel", .004), B(x, .34, 1.45 - h * .15, .05, .016, h * .28, ("red", "black", "wood")[i % 3], .008)]
wb += [cyl((.85, .3, .92), (.85, .3, 1.3), .014, "black", 10), cyl((.85, .3, 1.3), (.55, .02, 1.48), .012, "black", 10), turned([(0, .03), (.03, .05), (.1, .095), (.11, .09)], "red", 24, (.55, .02, 1.37)), turned([(-.005, .07), (.02, .03)], "lamp", 20, (.55, .02, 1.4)), B(.25, .1, .935, .34, .2, .04, "dark", .006), *[turned([(0, .035), (.1, .035), (.105, .025)], ("ochre", "steel", "red")[i], 18, (.02 + i * .09, .24, .915)) for i in range(3)], B(-.25, .02, .93, .5, .34, .012, "rubber", .003)]; done("workbench", wb)
sh = [*[beam((x, y, 0), (x, y, 2), .04, .04, "grey", .004) for x in (-1.75, 0, 1.75) for y in (-.26, .26)], *[B(0, 0, z, 3.54, .56, .03, "grey", .004) for z in (.12, .62, 1.12, 1.62)]]
for z in (.135, .635, 1.135, 1.635):
    x = -1.6
    while x < 1.5:
        w = R.uniform(.18, .5); k = R.random(); h = R.uniform(.12, .34)
        if k < .3: sh.append(B(x + w / 2, R.uniform(-.05, .05), z + h / 2, w * .9, .4, h, R.choice(("green", "blue", "grey", "tan")), .012))
        elif k < .55: sh += [turned([(0, .075), (.2, .075), (.21, .06)], R.choice(("red", "ochre", "steel", "white")), 20, (x + .09 + j * .17, R.uniform(-.1, .1), z)) for j in range(max(1, int(w / .17)))]
        elif k < .75: sh += [cyl((x, -.2 + j * .08, z + .04), (x + w, -.2 + j * .08, z + .04), .036, "steel", 12) for j in range(5)]
        x += w + R.uniform(.03, .25)
done("shelf", sh)
pn = [turned([(0, 1.0), (25.2, 1.0)], "green", 48, (0, -25.2, 0), "y")]
for i in range(10): y = -25 + i * 2.75; pn.append(turned([(-.05, 1.0), (-.045, 1.1), (.045, 1.1), (.05, 1.0)], "green", 48, (0, y, 0), "y")); pn += bolts([(math.cos(a) * 1.05, y - .05, math.sin(a) * 1.05) for a in [2 * math.pi * k / 20 for k in range(20)]], "y", "dark", .022)
done("penstock", pn, .8, 10)
cage = [turned([(0, .09), (.03, .1), (.05, .07)], "dark", 24, (0, 0, 0), "y"), turned([(.05, .055), (.13, .06), (.18, .035), (.19, .005)], "lamp", 24, (0, 0, 0), "y"), *[pipe([(math.cos(a) * .085, -.0 + .04, math.sin(a) * .085), (math.cos(a) * .09, .13, math.sin(a) * .09), (math.cos(a) * .05, .215, math.sin(a) * .05), (0, .23, 0)], .005, "steel", 4, 6) for a in [2 * math.pi * i / 6 for i in range(6)]], pipe([(0, 0, .08), (0, .01, .3), (0, .01, 1.2)], .012, "steel")]; done("cageLamp", cage, .1)
done("ventPipe", [turned([(0, .2), (1.2, .2)], "steel", 32), turned([(1.2, .2), (1.5, .24), (1.52, .22)], "steel", 32), turned([(1.62, .34), (1.66, .34), (1.8, .06)], "steel", 32), *[cyl((math.cos(a) * .2, math.sin(a) * .2, 1.4), (math.cos(a) * .26, math.sin(a) * .26, 1.66), .012, "steel", 8) for a in (0, 2.1, 4.2)]])
ct = []; W2, L2, H2 = 2.44, 6.06, 2.59
def corr(n, w, h, d): 
    pts = []; s = w / n
    for i in range(n): x = -w / 2 + i * s; pts += [(x, 0), (x + s * .3, 0), (x + s * .42, d), (x + s * .88, d)]
    return pts + [(w / 2, 0), (w / 2, -.02), (-w / 2, -.02)]
for s in (-1, 1): q = prism(corr(20, L2 - .3, H2, -.04), H2 - .3, M["blue"], axis="z"); q.data.transform(Matrix.Translation((s * (W2 / 2 - .02), 0, H2 / 2)) @ Matrix.Rotation(-s * math.pi / 2, 4, "Z")); q.data.flip_normals() if False else None; ct.append(q)
q = prism(corr(8, W2 - .3, H2, -.04), H2 - .3, M["blue"], axis="z"); move(q, 0, L2 / 2 - .02, H2 / 2); ct.append(q); q = prism(corr(20, L2 - .3, W2, -.025), W2 - .2, M["blue"], axis="z"); q.data.transform(Matrix.Translation((0, 0, H2 - .02)) @ Matrix.Rotation(math.pi / 2, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X")); ct.append(q)
for x in (-1, 1):
    for y in (-1, 1): ct.append(B(x * (W2 / 2 - .07), y * (L2 / 2 - .07), H2 / 2, .15, .15, H2, "blue", .01))
    ct += [B(x * (W2 / 2 - .05), 0, .08, .1, L2, .16, "blue", .01), B(x * (W2 / 2 - .05), 0, H2 - .06, .1, L2, .12, "blue", .01)]
ct += [B(0, y * (L2 / 2 - .06), z, W2, .12, .13, "blue", .01) for y in (-1, 1) for z in (.07, H2 - .07)] + [B(0, 0, .13, W2 - .1, L2 - .1, .04, "old", .004)]; done("container", ct, .6, 10)
tf = [B(0, 0, 1.15, 1.5, 2.2, 1.9, "grey", .03), B(0, 0, .1, 1.9, 2.6, .2, "dark", .01), *[B(s * (.78 + .16), -.95 + i * .19, 1.15, .34, .03, 1.5, "grey", .006, None, 1) for s in (-1, 1) for i in range(11)], cyl((-.5, -.9, 2.5), (-.5, .9, 2.5), .26, "grey", 32, .02), cyl((-.5, 0, 2.05), (-.5, 0, 2.3), .06, "grey")]
for i in range(3): y = -.65 + i * .65; tf += [turned([(k * .08, .11 if k % 2 == 0 else .055) for k in range(9)] + [(.72, .03), (.9, .03)], "porcelain", 28, (.28, y, 2.1)), pipe([(.28, y, 3.0), (.6, y, 3.3), (1.2, y, 3.9)], .012, "dark")]
tf += [B(-.77, -.4, 1.4, .02, .4, .3, "ochre", .002)]; done("transformer", tf)
py = []; H3 = 13; f = lambda z: .75 * (1 - z / H3 * .72)
for sx in (-1, 1):
    for sy in (-1, 1): py.append(beam((sx * f(0), sy * f(0), 0), (sx * f(H3), sy * f(H3), H3), .09, .09, "steel", .01)); py.append(B(sx * .75, sy * .75, .1, .34, .34, .3, "stone", .02))
for i in range(9):
    z0, z1 = i * H3 / 9, (i + 1) * H3 / 9; a, b = f(z0), f(z1)
    for q0, q1 in (((-a, -a), (b, -b)), ((a, -a), (b, b)), ((a, a), (-b, b)), ((-a, a), (-b, -b))): py.append(beam((*q0, z0), (*q1, z1), .045, .045, "steel", .006))
for z in (10.2, 12.4):
    py += [beam((-2.4, 0, z), (2.4, 0, z), .1, .1, "steel", .01), *[cyl((s * .3, 0, z + .8), (s * 2.3, 0, z), .02, "steel", 8) for s in (-1, 1)], *[turned([(-k * .07, .075 if k % 2 else .04) for k in range(8)], "porcelain", 18, (x, 0, z - .06)) for x in (-2.2, -1.2, 1.2, 2.2)]]
done("pylon", py, .4, 8)
ms = [cyl((0, 0, 0), (0, 0, 9), .05, "steel", 14), *[cyl((0, 0, z), (math.cos(a) * 2.4, math.sin(a) * 2.4, 0), .006, "dark", 6) for z, a in ((7, .3), (7, 2.4), (7, 4.5))], *[cyl((-.5 + 0, 0, z), (.5, 0, z), .008, "steel", 6) for z in (8.2, 8.5, 8.8)], turned([(0, .02), (.06, .3), (.14, .36), (.15, .35), (.07, .28)], "white", 32, (.1, .1, 6.2), "y"), B(0, 0, 1.3, .3, .2, .42, "grey", .012), turned([(0, .035), (.08, .035), (.1, .01)], "red", 14, (0, 0, 9))]; done("mast", ms)
# ---- Things that are found, and what somebody leaves behind
bar = [B(0, 0, .08, 1.1, .6, .1, "old", .006), *[cyl((-.55, -.2 + i * .1, .17 + (i % 2) * .05), (.6, -.2 + i * .1, .17 + (i % 2) * .05), .028, "steel", 10) for i in range(5)], *[beam((-.6, -.15 + i * .15, .3), (.5, -.13 + i * .15, .3), .08, .07, "rust", .007) for i in range(3)], B(.1, 0, .37, .5, .5, .012, "steel", .002, ("Z", .4))]; done("cache_metal", bar)
done("cache_timber", [B(0, 0, .05, .1, .7, .1, "old", .006)] + [B(R.uniform(-.05, .05), -.28 + (i % 4) * .185, .13 + (i // 4) * .07, 1.7 + R.uniform(-.2, .2), .165, .058, "wood", .004, ("Z", R.uniform(-.03, .03))) for i in range(15)] + [tube([(x, -.42, .06), (x, -.42, .42), (x, .4, .42), (x, .4, .06)], .012, M["black"], 6) for x in (-.5, .5)])
bg = []
for i in range(7): o = B(0, 0, 0, .52, .32, .15, "tan", .06, None, 4); [setattr(vv, "co", vv.co * (1 + .05 * noise.noise(vv.co * 9 + Vector((i, 0, 0))))) for vv in o.data.vertices]; bg.append(move(o, -.3 + (i % 3) * .3 + (i // 3) * .1, R.uniform(-.06, .06) + (.0 if i % 2 else .05), .08 + (i // 3) * .14, ("Z", 80 + R.uniform(-12, 12))))
done("cache_aggregate", bg)
done("cache_field", [B(0, 0, .2, .8, .42, .36, "green", .03, None, 3), B(0, 0, .395, .82, .44, .05, "green", .02, None, 3), *[B(x, -.225, .33, .06, .03, .1, "steel", .008) for x in (-.25, .25)], *[pipe([(s * .41, -.09, .27), (s * .46, -.07, .24), (s * .46, .07, .24), (s * .41, .09, .27)], .01, "black") for s in (-1, 1)], B(0, 0, .423, .16, .16, .003, "white", .001), B(0, 0, .4255, .11, .032, .003, "red", .001), B(0, 0, .4255, .032, .11, .003, "red", .001)])
done("cache_parts", [B(0, 0, .15, .56, .36, .26, "ochre", .02, None, 3), B(0, 0, .3, .58, .38, .05, "ochre", .015), pipe([(-.12, 0, .33), (-.1, 0, .4), (.1, 0, .4), (.12, 0, .33)], .012, "black"), *[B(x, -.195, .26, .05, .03, .08, "steel", .006) for x in (-.17, .17)]])
pk = B(0, 0, .3, .36, .24, .54, "cloth", .07, None, 4); pk2 = B(0, -.16, .22, .28, .12, .28, "cloth", .04, None, 3); roll = turned([(-.24, .06), (-.23, .085), (.23, .085), (.24, .06)], "tan", 24, (0, 0, .63), "x"); done("drop_pack", [move(q, 0, 0, 0, ("X", -62)) for q in (pk, pk2, roll, B(0, -.01, .56, .37, .26, .08, "cloth", .035, None, 3), *[pipe([(x, .12, .52), (x * 1.2, .24, .4), (x * 1.1, .22, .18), (x, .12, .06)], .016, "black") for x in (-.11, .11)], *[B(x, -.02, .4, .03, .29, .03, "black", .006) for x in (-.1, .1)])] and [q for q in bpy.data.objects if q.type == "MESH" and q.parent is None])
done("drop_pattern", [bevel(turned([(0, .035), (.34, .035)], "white", 24, (0, 0, .04), "x"), .001, 1), *[turned([(x, .037), (x + .02, .037)], "orange", 24, (0, 0, .04), "x", .001) for x in (.04, .27)]], .1)
gt = [B(0, 0, 1.5, 2.6, .14, 3, "steel", .012), *[beam((-1.25, s * .1, z), (1.25, s * .1, z), .14, .08, "steel", .01) for s in (-1, 1) for z in (.2, 1.0, 1.9, 2.75)], *[B(x, s * .1, 1.5, .1, .08, 2.9, "steel", .008) for s in (-1, 1) for x in (-1.2, 0, 1.2)], *[q for s in (-1, 1) for q in wheel((.45, s * .2, 1.4), .22, "red")], *[B(0, s * .085, 1.45 + k * .0, 2.3, .01, .1, "ochre", .002) for s in (-1, 1) for k in (0,)]]; done("gate", gt)
export(sys.argv[1]); print("props", len(roots), "faces", sum(len(o.data.polygons) for o in bpy.data.objects if o.type == "MESH"))
