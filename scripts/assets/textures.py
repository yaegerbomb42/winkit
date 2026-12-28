"""Packs scanned surfaces for the game: python3 scripts/assets/textures.py <folder of Poly Haven 1k jpgs>

Expects <material>_diff.jpg, _nor_gl.jpg and _rough.jpg. Colours are balanced to a neutral mean so the
map's tints keep working, then everything is written as WebP to client/public/tex.
"""
import sys, pathlib
import numpy as np
from PIL import Image
src, out = pathlib.Path(sys.argv[1]), pathlib.Path(__file__).parents[2] / "client/public/tex"
MEAN = {"concrete": (.56, .55, .53), "plaster": (.76, .745, .71), "asphalt": (.33, .325, .32), "dirt": (.6, .525, .42), "wood": (.66, .62, .55), "metal": (.76, .76, .75), "sandbag": (.7, .65, .53), "grass": (.42, .45, .27), "brick": (.62, .5, .44), "rock": (.56, .54, .5)}
NEUTRAL = {"plaster": .75, "metal": .85, "concrete": .4}  # How far to pull the scan's own hue out
for name, mean in MEAN.items():
    a = np.asarray(Image.open(src / f"{name}_diff.jpg").convert("RGB"), np.float32) / 255
    grey = a.mean(2, keepdims=True); a = a + (grey - a) * NEUTRAL.get(name, 0)
    a = np.clip(a * (np.array(mean) / a.mean((0, 1))), 0, 1)
    im = Image.fromarray((a * 255).astype(np.uint8))
    for n in (1024, 512): im.resize((n, n), Image.LANCZOS).save(out / f"{name}_{n}.webp", quality=80, method=6)
    nor = Image.open(src / f"{name}_nor_gl.jpg").convert("RGB")
    for n in (1024, 512): nor.resize((n, n), Image.LANCZOS).save(out / f"{name}_n_{n}.webp", quality=82, method=6)
    Image.open(src / f"{name}_rough.jpg").convert("L").convert("RGB").resize((512, 512), Image.LANCZOS).save(out / f"{name}_r.webp", quality=75, method=6)
c = np.asarray(Image.open(src / "cloth_diff.jpg").convert("L").resize((512, 512), Image.LANCZOS), np.float32); c = np.clip((c - c.mean()) * 1.5 / 255 + .5, 0, 1)
Image.fromarray((c * 255).astype(np.uint8)).convert("RGB").save(out / "cloth.webp", quality=80, method=6)
