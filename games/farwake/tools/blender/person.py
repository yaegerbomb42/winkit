"""Turns a Microsoft Rocketbox avatar (MIT) and Rocketbox motion capture into one Farwake person.
python person.py <folder with Assets/…> <avatar> <m|f> out.glb out_prefix
The camouflage is dyed into plain field cloth, the badges and the knife go, four sheets become one, and the face keeps still."""
import bpy, sys, os, math, glob
from mathutils import Matrix, Vector, Quaternion
import numpy as np
from PIL import Image
root, name, sex, out, pic = sys.argv[1:6]
def load(p):
    n = set(bpy.data.objects); bpy.ops.import_scene.fbx(filepath=p); return [o for o in bpy.data.objects if o not in n]
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.context.scene.render.fps = 30
av = f"{root}/Assets/Avatars/Professions/{name}"; new = load(f"{av}/Export/{name}.fbx"); arm = next(o for o in new if o.type == "ARMATURE"); mesh = next(o for o in new if o.type == "MESH")
for o in new:
    if o not in (arm, mesh): bpy.data.objects.remove(o)
arm.animation_data_clear(); 
for pb in arm.pose.bones: pb.matrix_basis = Matrix()
# One sheet: body top left, head top right, helmet bottom left, equipment bottom right
me = mesh.data; uv = me.uv_layers[0]; part = [("body", 0, .5, .5), ("head", .5, .5, .5), ("helmet", 0, 0, .5), ("equipment", .5, 0, .5), ("knife", 0, 0, 0)]; where = [next(p for p in part if p[0] in m.name) for m in me.materials]
import bmesh
bm = bmesh.new(); bm.from_mesh(me); L = bm.loops.layers.uv[0]; bmesh.ops.delete(bm, geom=[f for f in bm.faces if where[f.material_index][0] == "knife"], context="FACES")
for f in bm.faces:
    _, ox, oy, s = where[f.material_index]
    for l in f.loops: u = l[L].uv; l[L].uv = (ox + min(max(u.x, .001), .999) * s, oy + min(max(u.y, .001), .999) * s)
    f.material_index = 0; f.smooth = True
bm.to_mesh(me); bm.free(); me.materials.clear(); m = bpy.data.materials.new("person"); me.materials.append(m)
from PIL import ImageFilter
blur = lambda x, r: np.asarray(Image.fromarray((np.clip(x, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)), np.float32) / 255
def sheet(kind, what, S):
    f = glob.glob(f"{av}/Textures/*_{kind}_{what}*.tga"); return np.asarray(Image.open(f[0]).convert("RGB").resize((S, S), Image.LANCZOS), np.float32) / 255 if f else None
def dyeable(k, S):
    c, n, sp = sheet(k, "color", S), sheet(k, "normal", S), sheet(k, "specular", S); l = (c * (.3, .59, .11)).sum(2); mask = np.zeros_like(l); z = S / 1024
    if k != "head":
        # Folds and dirt are broad, the camouflage is not: keep the first, drop the second, put a little weave back
        soft = blur(l, 14 * z); fine = l - blur(l, 3 * z); cloth = np.clip((l - .1) / .1, 0, 1); shade = np.clip(soft / .48, .25, 1.35) * .5; new_ = np.stack([shade] * 3, 2) * (1 + fine[..., None] * .9); boot = np.clip((c[..., 0] - c[..., 2] - .1) / .08, 0, 1) * cloth if k == "body" else np.zeros_like(l); mask = cloth * (1 - boot); c = c * (1 - cloth[..., None]) * .8 + new_ * cloth[..., None]; c = c * (1 - boot[..., None]) + (np.array([.21, .165, .125]) * (l[..., None] / .62)) * boot[..., None]
    if k == "body": # The badges on the sleeves
        fl = np.zeros_like(l)
        for bx, by in ((.137, .553), (.843, .555)): r = int(.045 * S); cx, cy = int(bx * S), int(by * S); fl[cy - r:cy + r, cx - r:cx + r] = 1
        fl = blur(fl, 6 * z)[..., None]; c = c * (1 - fl) + blur(c, 26 * z) * fl; mask = mask * (1 - fl[..., 0]) + fl[..., 0]
    if k == "helmet": c = c * .8 + .2 * c.mean((0, 1))
    g = sp.mean(2) if sp is not None else l * 0 + .2; return np.clip(c, 0, 1), mask, np.dstack([n[..., 0], n[..., 1], np.clip(.93 - g * (.75 if k == "head" else .7), .2, 1)])
def write(x, f, q): Image.fromarray((np.clip(x, 0, 1) * 255).astype(np.uint8)).save(f, quality=q)
S = 1024; col = np.zeros((S * 2, S * 2, 3), np.float32); dye = np.zeros((S * 2, S * 2), np.float32); nor = np.zeros((S * 2, S * 2, 3), np.float32)
for k, (x, y) in {"body": (0, 0), "head": (S, 0), "helmet": (0, S), "equipment": (S, S)}.items(): col[y:y + S, x:x + S], dye[y:y + S, x:x + S], nor[y:y + S, x:x + S] = dyeable(k, S)
write(col, f"{pic}_color.webp", 86); write(dye[::4, ::4], f"{pic}_dye.webp", 80); write(nor, f"{pic}_nr.webp", 88)
if sex == "m": c, d, n = dyeable("body", 2048); write(c, f"{pic}_arms_color.webp", 84); write(d[::4, ::4], f"{pic}_arms_dye.webp", 80); write(n, f"{pic}_arms_nr.webp", 86)
# Metres, standing on the ground, facing +y
bpy.ops.object.select_all(action="DESELECT")
for o in (mesh, arm): o.select_set(True)
bpy.context.view_layer.objects.active = arm; mw = mesh.matrix_world.copy(); mesh.parent = None; mesh.matrix_world = mw; bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
def facing(a, b): d = b - a; f = Vector((0, 0, 1)).cross(d); return math.atan2(f.x, f.y)   # from left hip to right hip
bones = arm.data.bones; h = facing(bones["Bip01 L Thigh"].head_local, bones["Bip01 R Thigh"].head_local); R = Matrix.Rotation(h, 4, "Z")
probe = R @ (bones["Bip01 L Toe0"].head_local - bones["Bip01 L Foot"].head_local)
if probe.y < 0: R = Matrix.Rotation(math.pi, 4, "Z") @ R
c = R @ ((bones["Bip01 L Thigh"].head_local + bones["Bip01 R Thigh"].head_local) / 2); low = min((R @ v.co).z for v in me.vertices); R = Matrix.Translation((-c.x, -c.y, -low)) @ R
arm.data.transform(R); me.transform(R); bpy.context.view_layer.update()
# The face does not move: its bones give their skin to the head
KEEP = [b.name for b in bones if not any(k in b.name for k in ("Eye", "Jaw", "Lip", "Tongue", "Mouth", "Masseter", "Caninus", "Cheek", "Nose", "brow"))]
hg = mesh.vertex_groups["Bip01 Head"].index
for v in me.vertices:
    extra = sum(g.weight for g in v.groups if mesh.vertex_groups[g.group].name not in KEEP); 
    if extra > 0: mesh.vertex_groups[hg].add([v.index], extra, "ADD")
for g in [g for g in mesh.vertex_groups if g.name not in KEEP]: mesh.vertex_groups.remove(g)
bpy.context.view_layer.objects.active = arm; bpy.ops.object.mode_set(mode="EDIT")
for b in [b for b in arm.data.edit_bones if b.name not in KEEP]: arm.data.edit_bones.remove(b)
bpy.ops.object.mode_set(mode="OBJECT"); bones = arm.data.bones; order = [b.name for b in bones]
md = next((x for x in mesh.modifiers if x.type == "ARMATURE"), None) or mesh.modifiers.new("a", "ARMATURE"); md.object = arm; mesh.parent = arm; bpy.context.view_layer.update()
rest = {b.name: b.matrix_local.copy() for b in bones}; up = {b.name: b.parent.name if b.parent else None for b in bones}
def bake(clip, file, loop):
    src = next(o for o in load(file) if o.type == "ARMATURE"); act = src.animation_data.action; n = int(act.frame_range[1]); fr = []
    for f in range(1, n + 1):
        bpy.context.scene.frame_set(f); mw = src.matrix_world.copy(); fr.append({b: mw @ src.pose.bones[b].matrix for b in order if b in src.pose.bones})
    hip = lambda q: (q["Bip01 L Thigh"].translation + q["Bip01 R Thigh"].translation) / 2; go = hip(fr[-1]) - hip(fr[0]); speed = 0
    if loop and go.xy.length > .5: turn = math.atan2(go.x, go.y); speed = go.xy.length / (n - 1) * 30
    else: turn = facing(fr[0]["Bip01 L Thigh"].translation, fr[0]["Bip01 R Thigh"].translation); d = Matrix.Rotation(turn, 3, "Z") @ (fr[0]["Bip01 L Toe0"].translation - fr[0]["Bip01 L Foot"].translation); turn += math.pi if d.y < 0 else 0
    T = Matrix.Rotation(turn, 4, "Z"); a, b = 0, n - 1
    if loop: # The stretch whose end is most like its start
        def diff(i, j): return sum((((fr[i][k].translation - hip(fr[i])) - (fr[j][k].translation - hip(fr[j]))).length) for k in ("Bip01 L Foot", "Bip01 R Foot", "Bip01 L Hand", "Bip01 R Hand", "Bip01 L Calf", "Bip01 R Calf"))
        lo = 14 if "run" in clip or "sprint" in clip else 24 if "walk" in clip else 60; best = min(((diff(i, j) / (1 if "walk" in clip or "run" in clip or "sprint" in clip else 1), i, j) for i in range(0, max(1, n - lo)) for j in range(i + lo, min(n, i + (44 if lo < 60 else 210)))), default=(0, 0, n - 1)); a, b = best[1], best[2]
    base = (hip(fr[a]) - T.inverted().to_3x3() @ Vector((0, 0, 0))); H = (rest["Bip01 L Thigh"].translation.z); hs = sum(hip(q).z for q in fr[a:b + 1]) / (b - a + 1); acts = bpy.data.actions.new(clip); arm.animation_data_create(); arm.animation_data.action = acts; N = b - a; floor = min(min(q["Bip01 L Toe0"].translation.z, q["Bip01 R Toe0"].translation.z) for q in fr[a:b + 1]); foot = min(rest["Bip01 L Toe0"].translation.z, rest["Bip01 R Toe0"].translation.z); prev = {}
    leg = (fr[a]["Bip01 L Thigh"].translation - fr[a]["Bip01 L Calf"].translation).length + (fr[a]["Bip01 L Calf"].translation - fr[a]["Bip01 L Foot"].translation).length; mine = (rest["Bip01 L Thigh"].translation - rest["Bip01 L Calf"].translation).length + (rest["Bip01 L Calf"].translation - rest["Bip01 L Foot"].translation).length; k = mine / leg
    for f in range(N + 1):
        # Near the end of a loop the pose slides over into the one before its start
        w = max(0, (f - (N - 6)) / 6) if loop else 0; q = fr[a + f]; q2 = fr[a + f - N] if w and a + f - N >= 0 else fr[a] if w and f == N else None; pose = {}
        for bn in order:
            rot = (T @ q[bn]).to_quaternion() if bn in q else None
            if rot is None: continue
            if q2: rot = rot.slerp((T @ q2[bn]).to_quaternion(), w)
            p = up[bn]
            if p is None or p not in pose:
                off = T.to_3x3() @ (q["Bip01 Pelvis"].translation - hip(fr[a])); drift = go.xy.length / max(1, n - 1) * f if speed else 0; z = (q["Bip01 Pelvis"].translation.z - floor) * k + foot; pos = Vector((off.x * k if speed else off.x * k, (off.y - drift) * k, z)); 
                if loop and speed: pos.x = off.x * k * .6
            else: pos = pose[p] @ (rest[p].inverted() @ rest[bn]).translation
            M = Matrix.Translation(pos) @ rot.to_matrix().to_4x4(); pose[bn] = M; loc = (pose[p] @ rest[p].inverted() @ rest[bn]) if p and p in pose else rest[bn]; B = loc.inverted() @ M; pb = arm.pose.bones[bn]; pb.rotation_mode = "QUATERNION"; r = B.to_quaternion()
            if bn in prev and prev[bn].dot(r) < 0: r.negate()
            prev[bn] = r; pb.rotation_quaternion = r; pb.keyframe_insert("rotation_quaternion", frame=f + 1)
            if p is None: pb.location = B.translation; pb.keyframe_insert("location", frame=f + 1)
    for o in [o for o in bpy.data.objects if o not in (arm, mesh)]: bpy.data.objects.remove(o)
    tr = arm.animation_data.nla_tracks.new(); tr.name = clip; tr.strips.new(clip, 1, acts); tr.mute = True; arm.animation_data.action = None; print("clip", clip, "frames", N, "speed", round(speed * k, 2), "looks", a, b)
A = f"{root}/Assets/Animations/all_animations_max_motextr"; X = sex
bake("idle", f"{A}_static/{X}_idle_neutral_01.max.fbx", True); bake("crouch", f"{A}_static/{X}_crouch_idle.max.fbx", True); bake("walk", f"{A}_xy/{X}_walk_neutral_01.max.fbx", True); bake("run", f"{A}_xy/{X}_run_neutral_01.max.fbx", True); bake("sprint", f"{A}_xy/m_run_fast_01.max.fbx", True)
for b in arm.data.bones: b.name = b.name.replace("Bip01 ", "").replace(" ", "_")
arm.name = "person"; mesh.name = "skin"
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_yup=True, export_animations=True, export_animation_mode="NLA_TRACKS", export_force_sampling=False, export_optimize_animation_size=True, export_materials="EXPORT", export_skins=True, export_influence_nb=4, export_tangents=False)
print("height", round(max(v.co.z for v in me.vertices), 2), "faces", len(me.polygons), "bones", len(bones))
