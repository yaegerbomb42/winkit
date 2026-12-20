"""Blender template proof task for the Winkit computer image.

Run headless inside the blender variant:
  blender -b --python blender-proof.py -- <output-dir>

Builds a tiny scene (cube + camera + light) entirely by script, renders
a 320x240 PNG with the Workbench engine (software-friendly on 1-2 vCPU),
and writes proof.json with measured facts. Exits non-zero if the render
is missing or trivially small, so CI can gate on it. This is the design
for the user-facing "make a 3D thing" template task: agent writes a
Blender Python script in the session workspace, runs it headless, and
the PNG + .blend land in the workspace as artifacts. Interactive GUI
Blender over noVNC is for inspection/tweaks, not sculpting (no GPU).
"""
import json
import os
import sys
import time

import bpy

_raw_out = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "."
out_dir = os.path.realpath(_raw_out)
_allowed_roots = [os.path.realpath(os.getcwd()), "/proof/out"]
if not any(os.path.commonpath([out_dir, root]) == root for root in _allowed_roots):
    raise SystemExit(f"output dir must be under cwd or /proof/out: {out_dir}")
os.makedirs(out_dir, exist_ok=True)
started = time.time()

# Clean scene, then build from scratch (no default-file assumptions).
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, 1))
cube = bpy.context.active_object
cube.name = "WinkitProofCube"
bpy.ops.object.camera_add(location=(6, -6, 4))
camera = bpy.context.active_object
camera.rotation_euler = (1.1, 0, 0.785)
bpy.context.scene.camera = camera
bpy.ops.object.light_add(type="SUN", location=(4, -4, 8))

scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.render.resolution_x = 320
scene.render.resolution_y = 240
scene.render.filepath = os.path.join(out_dir, "proof.png")
bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, "proof.blend"))

png = os.path.join(out_dir, "proof.png")
size = os.path.getsize(png) if os.path.exists(png) else 0
proof = {
    "task": "blender-template-proof",
    "blender_version": bpy.app.version_string,
    "render_engine": scene.render.engine,
    "resolution": [scene.render.resolution_x, scene.render.resolution_y],
    "png_bytes": size,
    "objects": sorted(obj.name for obj in bpy.data.objects),
    "elapsed_s": round(time.time() - started, 2),
}
with open(os.path.join(out_dir, "proof.json"), "w", encoding="utf-8") as fh:
    json.dump(proof, fh, indent=2)
print("WINKIT_BLENDER_PROOF", json.dumps(proof))
if size < 1024:
    raise SystemExit(f"proof render too small: {size} bytes")
