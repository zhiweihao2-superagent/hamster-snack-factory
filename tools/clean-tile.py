# -*- coding: utf-8 -*-
"""
Turn a Codex-generated tile into a *sprite only* PNG:
keep the snack shape (its outline + body), drop the generated tile background/artifacts,
then fit into a square canvas on transparent.

usage: python clean-tile.py <src> <dst> [size] [bgmode]
"""
import sys, os
from collections import Counter
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
SIZE = int(sys.argv[3]) if len(sys.argv) > 3 else 128

im = Image.open(src).convert('RGBA')
bbox = im.getbbox()
if bbox:
    im = im.crop(bbox)
w, h = im.size
px = im.load()

# 统计主色（4bit 量化），用来判断"底色"
cnt = Counter()
for y in range(0, h, 3):
    for x in range(0, w, 3):
        p = px[x, y]
        if p[3] > 128:
            cnt[(p[0] // 12 * 12, p[1] // 12 * 12, p[2] // 12 * 12)] += 1
bg = cnt.most_common(1)[0][0]
print('bg color guess:', bg)


def far(p, q, t):
    return abs(p[0] - q[0]) + abs(p[1] - q[1]) + abs(p[2] - q[2]) > t


# 逐行找"有内容"的像素：离底色足够远 = 属于零食或描边
rows = []
for y in range(h):
    n = 0
    for x in range(w):
        p = px[x, y]
        if p[3] > 128 and far(p, bg, 90):
            n += 1
    rows.append(n)

# 内容带：连续且宽度足够大的行（去掉顶部/底部的噪声带）
thr = max(8, w // 12)
keep = [n >= thr for n in rows]
# 取最长连续段
best, cur_start = (0, 0), None
for y in range(h):
    if keep[y] and cur_start is None:
        cur_start = y
    if (not keep[y] or y == h - 1) and cur_start is not None:
        end = y if not keep[y] else y + 1
        if end - cur_start > best[1] - best[0]:
            best = (cur_start, end)
        cur_start = None
y0, y1 = best
print('content rows:', y0, y1, 'of', h)

# 横向同理
cols = [0] * w
for y in range(y0, y1):
    for x in range(w):
        p = px[x, y]
        if p[3] > 128 and far(p, bg, 90):
            cols[x] += 1
thr2 = max(4, (y1 - y0) // 14)
xs = [x for x in range(w) if cols[x] >= thr2]
x0, x1 = (min(xs), max(xs) + 1) if xs else (0, w)
print('content cols:', x0, x1, 'of', w)

crop = im.crop((x0, y0, x1, y1))

# 把"底色"变透明：与 bg 接近且不贴内容的像素清掉
cw, ch = crop.size
cpx = crop.load()
for y in range(ch):
    for x in range(cw):
        p = cpx[x, y]
        if p[3] > 128 and not far(p, bg, 70):
            cpx[x, y] = (0, 0, 0, 0)

# 方形画布 + 等比缩放
side = max(cw, ch)
canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
canvas.paste(crop, ((side - cw) // 2, (side - ch) // 2), crop)
out = canvas.resize((SIZE, SIZE), Image.NEAREST)
out.quantize(colors=16, method=Image.FASTOCTREE).save(dst, optimize=True)
print('saved', dst, os.path.getsize(dst), 'bytes', out.size)
