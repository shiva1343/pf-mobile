"""Draw the app icons (a passbook page with a double rule). Run: python3 tools/make_icons.py"""
from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(__file__), '..', 'icons')
PAPER, INK, RULE, RED, GREEN = (230, 238, 231), (28, 45, 90), (188, 205, 191), (168, 38, 29), (28, 107, 69)

def draw(size, pad_frac):
    s = 4 * size  # supersample
    im = Image.new('RGB', (s, s), INK)
    d = ImageDraw.Draw(im)
    p = int(s * pad_frac)
    w = s - 2 * p
    # page
    d.rounded_rectangle([p, p + w * .04, s - p, s - p - w * .04], radius=w * .06, fill=PAPER)
    # ruled lines + column rules
    top, bot = p + w * .26, s - p - w * .14
    for i in range(5):
        y = top + i * (bot - top) / 4.6
        d.line([p + w * .08, y, s - p - w * .08, y], fill=RULE, width=max(2, int(w * .012)))
    for x in (p + w * .62, p + w * .80):
        d.line([x, top - w * .06, x, bot], fill=RULE, width=max(2, int(w * .012)))
    # entries: red Dr, green Cr bars
    bh = w * .045
    for i, (col, x0) in enumerate([(RED, .64), (GREEN, .82), (RED, .64)]):
        y = top + (i + .5) * (bot - top) / 4.6 - bh / 2
        d.rounded_rectangle([p + w * x0, y, p + w * (x0 + .1), y + bh], radius=bh / 2, fill=col)
        d.rounded_rectangle([p + w * .12, y, p + w * (.42 + .06 * (i % 2)), y + bh], radius=bh / 2, fill=INK)
    # double rule under the total
    y = bot + w * .015
    for dy in (0, w * .035):
        d.line([p + w * .55, y + dy, s - p - w * .08, y + dy], fill=INK, width=max(3, int(w * .018)))
    # header band
    d.rounded_rectangle([p + w * .12, p + w * .12, p + w * .5, p + w * .17], radius=w * .025, fill=INK)
    return im.resize((size, size), Image.LANCZOS)

os.makedirs(OUT, exist_ok=True)
draw(192, .08).save(os.path.join(OUT, 'icon-192.png'))
draw(512, .08).save(os.path.join(OUT, 'icon-512.png'))
draw(512, .18).save(os.path.join(OUT, 'icon-maskable-512.png'))
draw(180, .08).save(os.path.join(OUT, 'apple-touch-icon.png'))
print('icons written')
