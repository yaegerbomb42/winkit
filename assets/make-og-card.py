#!/usr/bin/env python3
"""Render assets/og-card.png (1200x630) — PNG twin of og-card.svg.

Social platforms ignore SVG og:images, so the card ships as PNG too.
Hand-built drawing (Pillow), palette matched to index.html. Re-run after
editing og-card.svg so the twins stay in sync; tests/growth-assets.test.mjs
guards dimensions and the shared copy.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BG, SURFACE, INK, MUTED, LINE, GREEN = (
    "#faf8f3", "#fffdf8", "#1c1a17", "#716b5f", "#e2dccc", "#177245",
)
FONT_DIRS = ["/usr/share/fonts/truetype/liberation", "/usr/share/fonts/truetype/dejavu"]


def font(size, bold=False):
    names = ["LiberationSans-Bold.ttf" if bold else "LiberationSans-Regular.ttf",
             "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"]
    for d in FONT_DIRS:
        for n in names:
            p = Path(d) / n
            if p.exists():
                return ImageFont.truetype(str(p), size)
    return ImageFont.load_default(size=size)


def main():
    img = Image.new("RGB", (1200, 630), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 1200, 10], fill=GREEN)
    d.text((84, 78), "Winkit", font=font(34, True), fill=INK)
    w = d.textlength("Winkit", font=font(34, True))
    d.text((84 + w, 78), ".", font=font(34, True), fill=GREEN)
    d.text((84, 158), "Give it a deadline,", font=font(76, True), fill=INK)
    d.text((84, 244), "not a dial.", font=font(76, True), fill=INK)
    d.text((84, 348), "One task, one trajectory, one output — 10m to 24h on free",
           font=font(29), fill=MUTED)
    d.text((84, 390), "providers or your own compute.", font=font(29), fill=MUTED)
    d.rounded_rectangle([84, 456, 1116, 532], radius=18, fill=SURFACE, outline=LINE, width=2)
    d.ellipse([117, 485, 135, 503], fill=GREEN)
    d.text((152, 480), "Type a task…", font=font(26), fill=MUTED)
    x = 700
    for label, active in [("10m", False), ("30m", False), ("1h", True), ("4h", False), ("24h", False)]:
        f = font(22, True)
        tw = d.textlength(label, font=f)
        pw = max(52, int(tw) + 30)
        d.rounded_rectangle([x, 474, x + pw, 514], radius=20,
                            fill=GREEN if active else SURFACE,
                            outline=GREEN if active else LINE, width=2)
        d.text((x + (pw - tw) / 2, 482), label, font=f, fill="#ffffff" if active else MUTED)
        x += pw + 12
    d.text((84, 564), "yaegerbomb42.github.io", font=font(23), fill=MUTED)
    right = "No account · Keys stay in your browser"
    d.text((1116 - d.textlength(right, font=font(23)), 564), right, font=font(23), fill=MUTED)
    out = Path(__file__).with_name("og-card.png")
    img.save(out, optimize=True)
    print(f"wrote {out} {img.size} {out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
