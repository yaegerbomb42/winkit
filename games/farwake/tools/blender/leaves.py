"""Draws the plant sheet: every needle, leaf and frond is modelled, then photographed from above as colour, cover and slope.
python leaves.py out_prefix      -> _color.webp (with cover in alpha), _nt.webp (normal xy, how much light passes, shade)"""
import bpy, sys, math, random, os
import numpy as np
from mathutils import Vector, Matrix
from PIL import Image
from scipy.ndimage import uniform_filter
out = sys.argv[1]; R = random.Random(11); C = 1024
class Bag:
    def __init__(s): s.v = []; s.f = []; s.c = []; s.t = []
    def quad(s, p, d, w, up, col, thru, bend=0.0, taper=0.15, seg=2, fold=0.0):
        """A blade from p along d, w wide, facing up."""
        side = d.cross(up).normalized(); n = len(s.v); L = d.length
        for i in range(seg + 1):
            t = i / seg; k = math.sin(math.pi * min(1, .12 + t * .88)) ** .6 * (1 - t * (1 - taper)) if taper < .5 else 1; q = p + d * t + up * (-bend * t * t * L); s.v += [q - side * w * k / 2, q + up * fold * w, q + side * w * k / 2]; s.c += [tuple(x * (.82 + .3 * t) for x in col)] * 3; s.t += [thru] * 3
        for i in range(seg): a = n + i * 3; s.f += [(a, a + 1, a + 4, a + 3), (a + 1, a + 2, a + 5, a + 4)]
    def rod(s, a, b, r0, r1, col):
        d = (b - a).normalized(); u = d.orthogonal().normalized(); w = d.cross(u); n = len(s.v)
        for p, r in ((a, r0), (b, r1)):
            for k in range(5): q = 2 * math.pi * k / 5; s.v.append(p + (u * math.cos(q) + w * math.sin(q)) * r); s.c.append(col); s.t.append(0)
        for k in range(5): s.f.append((n + k, n + (k + 1) % 5, n + 5 + (k + 1) % 5, n + 5 + k))
UP = Vector((0, 0, 1)); hue = lambda c, a=.12: tuple(max(.002, x * (1 + R.uniform(-a, a))) for x in c)
def twig(b, a, d, r, needles, col, bark, nl=.05, nw=.0065, droop=.0):
    L = d.length; n = max(1, int(L * needles)); prev = a
    for i in range(1, 7): t = i / 6; q = a + d * t + Vector((0, 0, -droop * t * t * L)); b.rod(prev, q, r * (1 - (t - 1 / 6) * .8), r * (1 - t * .8), hue(bark)); prev = q
    dn = d.normalized(); side = dn.cross(UP).normalized()
    for i in range(n):
        t = (i + R.random()) / n; p = a + d * t + Vector((0, 0, -droop * t * t * L)); s = -1 if i % 2 else 1; out_ = (dn * R.uniform(.45, .95) + side * s * R.uniform(.5, 1) + UP * R.uniform(-.25, .75)).normalized(); l = nl * R.uniform(.7, 1.1) * (1 - t * .3); young = t > .8; c = tuple(x * (1.45 if young else R.uniform(.62, 1.12)) for x in col); b.quad(p, out_ * l, nw, UP.lerp(out_.cross(side), .3).normalized(), hue(c), .35, .12, .25, 2)
def brush(b, a, d, r, needles, col, bark, nl=.021, nw=.0026, droop=.0):
    """A shoot with needles all the way round it, the way a spruce has them."""
    L = d.length; prev = a
    for i in range(1, 6): t = i / 5; q = a + d * t + Vector((0, 0, -droop * t * t * L)); b.rod(prev, q, r * (1 - (t - .2) * .7), r * (1 - t * .7), hue(bark)); prev = q
    dn = d.normalized(); side = dn.cross(UP).normalized(); tone = R.uniform(.72, 1.18)
    for i in range(max(3, int(L * needles))):
        t = (i + R.random()) / (L * needles); g = R.uniform(0, 2 * math.pi); u = side * math.cos(g) + UP * abs(math.sin(g)) * .8; o = (dn * R.uniform(.55, 1.05) + u).normalized(); p = a + d * min(1, t) + Vector((0, 0, -droop * t * t * L)); l = nl * R.uniform(.75, 1.12) * (1 - .35 * max(0, t - .8) / .2); young = 1.7 if t > .86 else 1; c = tuple(x * tone * young * R.uniform(.7, 1.15) for x in col); b.quad(p, o * l, nw, UP.lerp(o.cross(side), .25).normalized(), hue(c), .35, .1, .3, 2)
def spruce(b, col, L=.92, thin=1.0):
    bark = (.082, .056, .038); base = Vector((-.47, 0, 0)); d = Vector((L, 0, 0)); w = 1 / thin ** .5; brush(b, base, d, .008, 620 * thin, col, bark, nw=.0026 * w, droop=.02); n = 20
    for i in range(n):
        t = .06 + .9 * i / n
        for s in (-1, 1):
            if R.random() < .05: continue
            l = (.36 * (1 - t) ** .7 + .05) * R.uniform(.7, 1.12); a = math.radians(R.uniform(40, 58)); q = base + d * (t + R.uniform(-.014, .014)); v = Vector((math.cos(a), s * math.sin(a), R.uniform(-.1, .06))) * l; brush(b, q, v, .0036, 900 * thin, col, bark, nw=.0026 * w, droop=.1); m = int(l / .038)
            for k in range(m):
                tt = .2 + .72 * k / max(1, m); s2 = 1 if k % 2 else -1; a2 = a * s + s2 * math.radians(R.uniform(34, 50)); brush(b, q + v * tt + Vector((0, 0, -.1 * tt * tt * l)), Vector((math.cos(a2), math.sin(a2), R.uniform(-.25, .05))) * (l * .36 * (1 - tt * .55) + .012), .002, 950 * thin, col, bark, nl=.019, nw=.0026 * w)
def bough(b, col):
    """A whole old branch, four metres of it, made of thirty sprays."""
    one = [Bag() for _ in range(3)]; [spruce(o, col, thin=.36) for o in one]; bark = (.075, .052, .036); base = Vector((-.48, 0, 0)); b.rod(base, base + Vector((.9, 0, 0)), .008, .002, bark); n = 21
    for i in range(n):
        t = i / (n - 1)
        for s in ((-1, 1) if i < n - 1 else (0,)):
            a = math.radians(R.uniform(34, 58)) * s; k = (.12 + .17 * (1 - t) ** .7) * R.uniform(.75, 1.15); o = R.choice(one); m = Matrix.Translation(base + Vector((.06 + .74 * t, 0, R.uniform(-.02, .02)))) @ Matrix.Rotation(a, 4, "Z") @ Matrix.Rotation(R.uniform(-.5, .5), 4, "X") @ Matrix.Scale(k, 4) @ Matrix.Translation((.47, 0, 0)); j = len(b.v); b.v += [m @ v for v in o.v]; b.c += [tuple(x * R.uniform(.8, 1.2) for x in c) for c in o.c]; b.t += o.t; b.f += [tuple(q + j for q in f) for f in o.f]
def leafy(b, col, n=46, lw=.05, L=.9):
    bark = (.09, .07, .055); base = Vector((-.47, 0, 0)); d = Vector((L, 0, 0)); prev = base
    for i in range(1, 9): q = base + d * (i / 8) + Vector((0, math.sin(i * 1.1) * .012, 0)); b.rod(prev, q, .008 * (1 - i / 10), .008 * (1 - (i + 1) / 10), bark); prev = q
    for i in range(19):
        t = .1 + .85 * i / 19; s = 1 if i % 2 else -1; l = .36 * (1 - t * .7) * R.uniform(.75, 1.1); a = s * math.radians(R.uniform(35, 58)); q = base + d * t; v = Vector((math.cos(a), math.sin(a), 0)) * l; b.rod(q, q + v, .004, .0015, bark)
        for k in range(13):
            tt = (k + .6) / 13; s2 = 1 if k % 2 else -1; a2 = a + s2 * math.radians(R.uniform(30, 75)); p = q + v * tt; ll = lw * R.uniform(.7, 1.15); o = Vector((math.cos(a2), math.sin(a2), R.uniform(-.35, .35))).normalized(); b.quad(p + o * .012, o * ll, ll * .72, (UP + Vector((R.uniform(-.5, .5), R.uniform(-.5, .5), 0))).normalized(), hue(col, .22), .6, .18, .02, 4, .06)
def fern(b, col):
    base = Vector((-.48, 0, 0)); L = .95; prev = base
    for i in range(1, 17): t = i / 16; q = base + Vector((L * t, 0, 0)); b.rod(prev, q, .006 * (1 - t * .85), .006 * (1 - t * .85), (.12, .12, .05)); prev = q
    for i in range(24):
        t = .1 + .9 * i / 24; w = R.uniform(.88, 1.06) * .27 * math.sin(math.pi * min(1, .2 + t * .8)) ** .8 * (1 - t * .25)
        for s in (-1, 1):
            a = math.radians(66 - 22 * t) * s; o = Vector((math.cos(a), math.sin(a), 0)); q = base + Vector((L * t, 0, 0)); b.quad(q, o * w, .006, UP, (.12, .13, .05), .4, 0, .3, 2); m = max(3, int(w / .0115))
            for k in range(m):
                tt = (k + .5) / m; ll = .037 * (1 - tt) ** .8 * (.5 + w * 2)
                for s2 in (-1, 1): a2 = a + s2 * math.radians(62); o2 = Vector((math.cos(a2), math.sin(a2), R.uniform(-.1, .1))); b.quad(q + o * w * tt, o2 * ll, .0125, UP, hue(col, .16), .6, .1, .2, 2)
def heath(b, col, flower):
    for i in range(20):
        a = R.uniform(-.62, .62); l = R.uniform(.45, .93); base = Vector((-.47, R.uniform(-.04, .04), 0)); d = Vector((math.cos(a), math.sin(a), 0)) * l; twig(b, base, d, .0035, 150, col, (.1, .06, .045), nl=.022, nw=.008)
        for k in range(26): t = R.uniform(.55, 1); p = base + d * t + Vector((R.uniform(-.014, .014), R.uniform(-.014, .014), .015)); b.quad(p, Vector((R.uniform(-1, 1), R.uniform(-1, 1), .4)).normalized() * .015, .012, UP, hue(flower, .25), .5, 0, .5, 1)
def blades(b, col, tip):
    for i in range(95):
        x = R.gauss(0, .11); l = R.uniform(.35, .95); a = R.gauss(0, .2) + x * 1.4; base = Vector((-.49, x * .55, 0)); prev = base; n = 7; pts = [base]
        for k in range(1, n + 1): t = k / n; an = a * (.4 + t * 1.5); pts.append(pts[-1] + Vector((math.cos(an), math.sin(an), 0)) * l / n)
        m = R.random() ** 1.6; c = tuple(p * (1 - m) + q * m for p, q in zip(col, tip)); w = R.uniform(.006, .0115); z = R.uniform(0, .05)
        for k in range(n):
            t0, t1 = k / n, (k + 1) / n; s = (pts[k + 1] - pts[k]).cross(UP).normalized(); j = len(b.v); w0, w1 = w * (1 - t0 ** 2 * .95), w * (1 - t1 ** 2 * .95); h = Vector((0, 0, z)); b.v += [pts[k] - s * w0 + h, pts[k] + s * w0 + h, pts[k + 1] + s * w1 + h, pts[k + 1] - s * w1 + h]; b.c += [tuple(x_ * (.5 + .75 * t) for x_ in hue(c, .05)) for t in (t0, t0, t1, t1)]; b.t += [.5] * 4; b.f.append((j, j + 1, j + 2, j + 3))
G = (.035, .062, .026); jobs = [lambda b: spruce(b, G), lambda b: bough(b, (.038, .064, .026)), lambda b: leafy(b, (.085, .125, .03)), lambda b: leafy(b, (.16, .13, .03), lw=.044), lambda b: fern(b, (.075, .115, .028)), lambda b: fern(b, (.15, .085, .034)), lambda b: heath(b, (.06, .075, .035), (.2, .07, .13)), lambda b: blades(b, (.075, .105, .03), (.32, .25, .12))]
def shoot(bag, kind):
    bpy.ops.wm.read_factory_settings(use_empty=True); s = bpy.context.scene; s.render.engine = "CYCLES"; s.cycles.samples = 12; s.cycles.use_denoising = False; s.render.resolution_x = s.render.resolution_y = C; s.render.film_transparent = True; s.view_settings.view_transform = "Raw"; s.render.image_settings.file_format = "OPEN_EXR"; s.render.image_settings.color_mode = "RGBA"
    me = bpy.data.meshes.new("m"); me.from_pydata([tuple(v) for v in bag.v], [], bag.f); a = me.color_attributes.new("c", "FLOAT_COLOR", "POINT"); a.data.foreach_set("color", [x for c, t in zip(bag.c, bag.t) for x in ((*c, 1) if kind == "c" else (t, t, t, 1))]); o = bpy.data.objects.new("o", me); s.collection.objects.link(o); m = bpy.data.materials.new("m"); m.use_nodes = True; nt = m.node_tree; nt.nodes.clear(); e = nt.nodes.new("ShaderNodeEmission"); q = nt.nodes.new("ShaderNodeOutputMaterial"); nt.links.new(e.outputs[0], q.inputs[0])
    if kind == "n": g = nt.nodes.new("ShaderNodeNewGeometry"); ma = nt.nodes.new("ShaderNodeVectorMath"); ma.operation = "MULTIPLY_ADD"; ma.inputs[1].default_value = ma.inputs[2].default_value = (.5, .5, .5); nt.links.new(g.outputs["Normal"], ma.inputs[0]); nt.links.new(ma.outputs[0], e.inputs[0])
    elif kind == "a": g = nt.nodes.new("ShaderNodeAmbientOcclusion"); g.inputs["Distance"].default_value = .05; g.samples = 6; nt.links.new(g.outputs["AO"], e.inputs[0])
    else: g = nt.nodes.new("ShaderNodeVertexColor"); g.layer_name = "c"; nt.links.new(g.outputs[0], e.inputs[0])
    me.materials.append(m); cam = bpy.data.cameras.new("c"); cam.type = "ORTHO"; cam.ortho_scale = 1; co = bpy.data.objects.new("c", cam); co.location = (0, 0, 5); s.collection.objects.link(co); s.camera = co; p = f"/tmp/leaf_{os.getpid()}.exr"; s.render.filepath = p; bpy.ops.render.render(write_still=True); im = bpy.data.images.load(p); x = np.array(im.pixels[:], np.float32).reshape(C, C, 4)[::-1]; os.remove(p); return x
sheet = np.zeros((C * 2, C * 4, 4), np.float32); nt_ = np.zeros((C * 2, C * 4, 4), np.float32)
for i, j in enumerate(jobs):
    b = Bag(); j(b); c = shoot(b, "c"); n = shoot(b, "n"); t = shoot(b, "t"); a = shoot(b, "a"); y, x = (i // 4) * C, (i % 4) * C; al = c[..., 3:4]; rgb = np.where(al > .02, c[..., :3] / np.maximum(al, .02), 0); full = rgb.copy(); m = (al > .3).astype(np.float32)
    # Colour runs on past the edges, so that small sizes do not turn dark
    acc = rgb * m; w = m.copy()
    for r in (2, 4, 8, 16, 32, 64, 128): 
        bl = lambda q: uniform_filter(q, (2 * r + 1, 2 * r + 1, 1), mode="constant")
        A, W = bl(acc), bl(w); full = np.where((w < .5) & (W > 1e-4), A / np.maximum(W, 1e-4), np.where(w < .5, full, rgb)); acc = np.where(w > .5, acc, np.where(W > 1e-4, full, 0)); w = np.where(W > 1e-4, 1, w)
    nn = n[..., :3] / np.maximum(n[..., 3:4], .02); nn = np.where(nn[..., 2:3] < .5, 1 - nn, nn); nn = np.where(al > .1, nn, .5); sheet[y:y + C, x:x + C] = np.dstack([np.clip(full, 0, 1) ** (1 / 2.2), al]); nt_[y:y + C, x:x + C] = np.dstack([nn[..., 0], nn[..., 1], np.where(al[..., 0] > .1, t[..., 0], .4), np.where(al[..., 0] > .1, a[..., 0] / np.maximum(a[..., 3], .02), 1)]); print("leaf", i, "faces", len(b.f), "cover", round(float((al > .5).mean()), 2), flush=True)
Image.fromarray((np.clip(sheet, 0, 1) * 255).astype(np.uint8)).save(f"{out}_color.webp", quality=84, alpha_quality=90, exact=True); Image.fromarray((np.clip(nt_, 0, 1) * 255).astype(np.uint8)).save(f"{out}_nt.webp", quality=80, exact=True)
bg = Image.new("RGB", (C * 4, C * 2), (120, 130, 140)); im = Image.open(f"{out}_color.webp"); bg.paste(im, (0, 0), im); bg.resize((1400, 700)).save("/home/claude/shots/leaves.jpg")
