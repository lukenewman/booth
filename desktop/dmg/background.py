"""
Draws the download window's background (BOO-281): warm off-white, a curved
arrow from booth onto Applications, and the first-launch note. Finder draws
the two icons and their names on top, at the spots settings.py gives them.

  python background.py <out-dir>   →  background.png (600×400) and background@2x.png

Drawn at build time from the system font, so no image lives in the repo.
Positions here and in settings.py are in window points; keep them in step.
"""
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 600, 400
BG = (244, 241, 234)        # #f4f1ea
ARROW = (124, 98, 214)      # #7c62d6
STRONG = (61, 58, 53)       # #3d3a35
CALLOUT_BG = (236, 231, 250)      # #ece7fa, the arrow's purple washed out
CALLOUT_BORDER = (201, 189, 240)  # #c9bdf0

# Icon centres (settings.py): booth at (150, 104), Applications at (450, 104).
# Each step is one or more lines; *stars* mark app and place names, set heavier.
STEPS = [
    ["Drag *booth* to *Applications*"],
    ["Open it from *Applications*"],
    ["macOS will flag *booth* as possibly malicious. Click *OK*, then open",
     "*System Settings  →  Privacy & Security*, scroll down,",
     "and click *Open Anyway* next to *booth*"],
]

FONT = "/System/Library/Fonts/SFNS.ttf"


def font(size: float, weight: str):
    f = ImageFont.truetype(FONT, round(size))
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass  # not a variable font here: regular weight is fine
    return f


def bezier(p0, p1, p2, p3, n=64):
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        pts.append((
            u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
            u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
        ))
    return pts


def draw(scale: int) -> Image.Image:
    s = lambda v: v * scale
    img = Image.new("RGB", (s(W), s(H)), BG)
    d = ImageDraw.Draw(img)

    # The arrow: a shallow arc over the gap between the icons, head pointing down-right at Applications.
    start, end = (232, 99), (370, 87)
    curve = bezier(start, (262, 47), (334, 41), end)
    width = s(3)
    d.line([(s(x), s(y)) for x, y in curve], fill=ARROW, width=width, joint="curve")
    for x, y in (curve[0], curve[-1]):
        r = width / 2
        d.ellipse((s(x) - r, s(y) - r, s(x) + r, s(y) + r), fill=ARROW)
    # Head: two strokes back from the tip, along the curve's last direction.
    (ax, ay), (bx, by) = curve[-6], curve[-1]
    ang = math.atan2(by - ay, bx - ax)
    for da in (2.5, -2.5):
        hx = bx - 13 * math.cos(ang + da / 5)
        hy = by - 13 * math.sin(ang + da / 5)
        d.line([(s(hx), s(hy)), (s(bx), s(by))], fill=ARROW, width=width)
        r = width / 2
        d.ellipse((s(hx) - r, s(hy) - r, s(hx) + r, s(hy) + r), fill=ARROW)

    # The steps, numbered, in a callout box under the icons' names.
    plain, heavy, num = font(s(13.5), "Regular"), font(s(13.5), "Semibold"), font(s(11), "Bold")
    parts = lambda line: [(t, heavy if i % 2 else plain) for i, t in enumerate(line.split("*")) if t]
    width_of = lambda line: sum(d.textlength(t, font=f) for t, f in parts(line)) / scale
    r, gap, step_gap, line_gap = 9, 10, 29, 21  # number disc radius, space before text, line spacing
    widest = max(width_of(l) for step in STEPS for l in step)
    left = (W - (2 * r + gap + widest)) / 2
    tx = left + 2 * r + gap
    top, pad = 222, 24
    height = pad * 2 + step_gap * (len(STEPS) - 1) + line_gap * sum(len(st) - 1 for st in STEPS)
    d.rounded_rectangle((s(70), s(top), s(530), s(top + height)), radius=s(10), fill=CALLOUT_BG, outline=CALLOUT_BORDER, width=s(1))
    y = top + pad
    for i, step in enumerate(STEPS):
        cx = left + r
        d.ellipse((s(cx - r), s(y - r), s(cx + r), s(y + r)), fill=ARROW)
        d.text((s(cx), s(y)), str(i + 1), font=num, fill=CALLOUT_BG, anchor="mm")
        for j, line in enumerate(step):
            if j:
                y += line_gap
            x = tx
            for t, f in parts(line):
                d.text((s(x), s(y)), t, font=f, fill=STRONG, anchor="lm")
                x += d.textlength(t, font=f) / scale
        y += step_gap
    return img


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    # Pillow draws lines without smoothing: draw big and shrink for clean edges.
    big = draw(8)
    big.resize((W, H), Image.LANCZOS).save(out / "background.png", dpi=(72, 72))
    big.resize((W * 2, H * 2), Image.LANCZOS).save(out / "background@2x.png", dpi=(144, 144))


if __name__ == "__main__":
    main()
