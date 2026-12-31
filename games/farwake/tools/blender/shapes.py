"""Small modelling kit for bpy. Blender's +y is forward, +z up, +x right; glTF turns that into -z, +y, +x."""
import bpy, bmesh, math, random
from mathutils import Vector, Matrix, noise
from mathutils.bvhtree import BVHTree

MATS = {}
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True); MATS.clear()
INFO = {}  # name: colour, rough, metal, kind (0 metal or paint, 1 polymer, 2 rubber, 3 wood, 4 cloth, 5 lens, 6 lamp)
def mat(name, color=(0.1, 0.1, 0.1), rough=0.5, metal=0.0, kind=0):
    INFO.setdefault(name, (color, rough, metal, kind))
    if name in MATS: return MATS[name]
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes["Principled BSDF"]; b.inputs["Base Color"].default_value = (*color, 1); b.inputs["Roughness"].default_value = rough; b.inputs["Metallic"].default_value = metal; MATS[name] = m; return m
def obj(bm, name="o", m=None):
    me = bpy.data.meshes.new(name); bm.normal_update(); bm.to_mesh(me); bm.free(); o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    if m: me.materials.append(m)
    return o
def prism(points, width, m, at=(0, 0, 0), axis="x", taper=0.0):
    """A side view, (y, z) points, given a thickness across. taper pinches the far sides."""
    bm = bmesh.new(); h = width / 2; cy = sum(p[0] for p in points) / len(points); cz = sum(p[1] for p in points) / len(points)
    def ring(s): return [bm.verts.new((s, cy + (y - cy) * (1 - taper), cz + (z - cz) * (1 - taper)) if axis == "x" else ((y, s, z) if axis == "y" else (y, z, s))) for y, z in points]
    a, b = ring(-h), ring(h); n = len(points); bm.faces.new(a); bm.faces.new(list(reversed(b)))
    for i in range(n): bm.faces.new((a[i], b[i], b[(i + 1) % n], a[(i + 1) % n])) if True else None
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bmesh.ops.translate(bm, verts=bm.verts, vec=at); return obj(bm, "prism", m)
def box(x, y, z, sx, sy, sz, m, rot=None):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1); bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    if rot: bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(rot[1], 3, rot[0]), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(x, y, z), verts=bm.verts); return obj(bm, "box", m)
def lathe(profile, m, seg=40, at=(0, 0, 0), axis="y", caps=True):
    """(along, radius) pairs turned round an axis."""
    bm = bmesh.new(); rings = []
    for t, r in profile:
        ring = []
        for i in range(seg):
            a = 2 * math.pi * i / seg; c, s = math.cos(a) * r, math.sin(a) * r; ring.append(bm.verts.new({"y": (c, t, s), "x": (t, c, s), "z": (c, s, t)}[axis]))
        rings.append(ring)
    for p, q in zip(rings, rings[1:]):
        for i in range(seg): bm.faces.new((p[i], p[(i + 1) % seg], q[(i + 1) % seg], q[i]))
    if caps: bm.faces.new(rings[0]); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bmesh.ops.translate(bm, vec=at, verts=bm.verts); return obj(bm, "lathe", m)
def tube(path, r, m, seg=12):
    """A round bar along points."""
    bm = bmesh.new(); pts = [Vector(p) for p in path]; rings = []; up = Vector((1, 0, 0.01)).normalized()
    for i, p in enumerate(pts):
        d = ((pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)])).normalized(); u = (up - d * up.dot(d)).normalized(); v = d.cross(u); rings.append([bm.verts.new(p + (u * math.cos(2 * math.pi * k / seg) + v * math.sin(2 * math.pi * k / seg)) * r) for k in range(seg)])
    for p, q in zip(rings, rings[1:]):
        for i in range(seg): bm.faces.new((p[i], p[(i + 1) % seg], q[(i + 1) % seg], q[i]))
    bm.faces.new(rings[0]); bm.faces.new(rings[-1]); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); return obj(bm, "tube", m)
def curve(pts, n=8):
    """Rounds a chain of points (Catmull-Rom)."""
    P = [Vector(p) for p in pts]; out = []
    for i in range(len(P) - 1):
        a, b, c, d = P[max(i - 1, 0)], P[i], P[i + 1], P[min(i + 2, len(P) - 1)]
        for k in range(n): t = k / n; out.append(0.5 * ((2 * b) + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    out.append(P[-1]); return out
def apply(o):
    dg = bpy.context.evaluated_depsgraph_get(); me = bpy.data.meshes.new_from_object(o.evaluated_get(dg)); o.modifiers.clear(); o.data = me; return o
def cut(o, *tools, op="DIFFERENCE"):
    for t in tools:
        q = o.modifiers.new("b", "BOOLEAN"); q.operation = op; q.solver = "EXACT"; q.object = t; apply(o); bpy.data.objects.remove(t, do_unlink=True)
    return o
def bevel(o, w=0.0012, seg=2, angle=32):
    """Every edge gets a small round, remembered as worn."""
    n = len(o.data.materials); 
    q = o.modifiers.new("v", "BEVEL"); q.width = w; q.segments = seg; q.limit_method = "ANGLE"; q.angle_limit = math.radians(angle); q.harden_normals = False; q.use_clamp_overlap = True; q.material = n; o.data.materials.append(mat("_edge")); apply(o); me = o.data
    at = me.attributes.new("worn", "FLOAT", "POINT"); w_ = [0.0] * len(me.vertices)
    for f in me.polygons:
        if f.material_index >= n:
            for v in f.vertices: w_[v] = 1.0
            f.material_index = 0
    at.data.foreach_set("value", w_); me.materials.pop(index=n); return o
def smooth(o, angle=38):
    for p in o.data.polygons: p.use_smooth = True
    o.data.set_sharp_from_angle(angle=math.radians(angle)); return o
def move(o, x=0, y=0, z=0, rot=None):
    if rot: o.data.transform(Matrix.Rotation(math.radians(rot[1]), 4, rot[0]))
    o.data.transform(Matrix.Translation((x, y, z))); return o
def mirror(o):
    c = o.copy(); c.data = o.data.copy(); bpy.context.scene.collection.objects.link(c); c.data.transform(Matrix.Scale(-1, 4, (1, 0, 0))); c.data.flip_normals(); return c
def join(name, parts):
    parts = [p for p in parts if p]
    for p in parts:
        if "worn" not in p.data.attributes: p.data.attributes.new("worn", "FLOAT", "POINT")
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts: p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1: bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active; o.name = name; o.data.name = name; return o
def text(s, size, depth, m):
    c = bpy.data.curves.new("t", "FONT"); c.body = s; c.size = size; c.extrude = depth; c.resolution_u = 2; c.align_x = "CENTER"; c.align_y = "CENTER"; o = bpy.data.objects.new("t", c); bpy.context.scene.collection.objects.link(o); dg = bpy.context.evaluated_depsgraph_get(); me = bpy.data.meshes.new_from_object(o.evaluated_get(dg)); bpy.data.objects.remove(o, do_unlink=True); o = bpy.data.objects.new("t", me); bpy.context.scene.collection.objects.link(o); me.materials.clear(); me.materials.append(m); return o
def paint(o, tree=None, reach=0.05, rays=24, clear=("clear",)):
    """Writes the look of every face into the mesh, so that a whole thing is one material and one call to draw it.
    Colour: the plain colour. uv0: how worn, how open to the sky. uv1: rough, metal. uv2: kind, slow variation."""
    me = o.data; bm = bmesh.new(); bm.from_mesh(me); t = tree or BVHTree.FromBMesh(bm, epsilon=0.0); bm.free(); n = len(me.vertices); w = [0.0] * n; rnd = random.Random(4); dirs = []
    if "worn" in me.attributes: me.attributes["worn"].data.foreach_get("value", w)
    while len(dirs) < rays:
        v = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)))
        if 0.1 < v.length < 1: dirs.append(v.normalized())
    ao = []; var = []
    for v in me.vertices:
        m = v.normal; p = v.co + m * reach * 0.012; hit = tot = 0.0
        for d in dirs:
            k = d.dot(m)
            if k <= 0.05: continue
            tot += k; q = t.ray_cast(p, d, reach)
            if q[0] is not None: hit += k * (1 - q[3] / reach) ** 0.5
        ao.append(1 - hit / tot if tot else 1); var.append(0.5 + 0.5 * noise.noise(v.co * (0.9 / reach)))
    info = [INFO[m.name] if m and m.name in INFO else ((0.1, 0.1, 0.1), 0.5, 0, 0) for m in me.materials] or [((0.1, 0.1, 0.1), 0.5, 0, 0)]
    for u in list(me.uv_layers): me.uv_layers.remove(u)
    col = me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER"); L = [me.uv_layers.new(name=f"u{k}") for k in range(3)]; c = [0.0] * (len(me.loops) * 4); u = [[0.0] * (len(me.loops) * 2) for _ in range(3)]
    for f in me.polygons:
        (r, g, b), ro, mt, kd = info[min(f.material_index, len(info) - 1)]
        for l in f.loop_indices:
            v = me.loops[l].vertex_index; c[l * 4:l * 4 + 4] = (r, g, b, 1); u[0][l * 2:l * 2 + 2] = (w[v], 1 - ao[v]); u[1][l * 2:l * 2 + 2] = (ro, 1 - mt); u[2][l * 2:l * 2 + 2] = (kd / 8, 1 - var[v])  # the exporter turns v over
    col.data.foreach_set("color", c); me.color_attributes.active_color = col
    for k in range(3): me.uv_layers[f"u{k}"].data.foreach_set("uv", u[k])
    keep = [i for i, m in enumerate(me.materials) if m and m.name in clear]; pi = [0] * len(me.polygons)
    for i, f in enumerate(me.polygons): pi[i] = 1 if f.material_index in keep else 0
    names = [me.materials[k] for k in keep]; me.materials.clear(); me.materials.append(mat("work"));
    if names: me.materials.append(names[0])
    me.polygons.foreach_set("material_index", pi)
    if "worn" in me.attributes: me.attributes.remove(me.attributes["worn"])
    return o
def empty(name, at, parent=None):
    e = bpy.data.objects.new(name, None); e.location = at; bpy.context.scene.collection.objects.link(e); e.parent = parent; return e
def boxuv(o, scale=1.0):
    """Flat projections by the way each face looks, in metres times scale."""
    me = o.data; uv = me.uv_layers.new(name="UVMap") if not me.uv_layers else me.uv_layers[0]
    for f in me.polygons:
        n = f.normal; a = max(range(3), key=lambda k: abs(n[k])); i, j = ((1, 2), (0, 2), (0, 1))[a]
        for l in f.loop_indices: p = me.vertices[me.loops[l].vertex_index].co; uv.data[l].uv = (p[i] * scale, p[j] * scale)
def export(path, objs=None):
    if objs:
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs: o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=bool(objs), export_apply=False, export_yup=True, export_texcoords=True, export_normals=True, export_vertex_color="ACTIVE", export_all_vertex_colors=False, export_materials="EXPORT", export_animations=False)
